import { outerIngressArrivals } from "#outer/database/ingress-arrival-schema"
import {
  IngressArrivalSchema,
  INGRESS_ARRIVAL_SCHEMA_VERSION,
} from "@outer/gate/contracts/ingress-arrival"
import {
  normalizeTriggerCandidatePayload,
  PROVIDER_TRIGGER_CANDIDATE_SCHEMA_VERSION,
} from "@outer/services/trigger"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Effect, Option, Schema } from "effect"
import { and, eq } from "drizzle-orm"
import { outerTaskWebhookSubscriptions } from "#outer/database/webhook-schema"
import {
  taskWebhookDefinition,
  taskWebhookGate,
  taskWebhookReceiverAvailable,
  withTaskWebhookSecrets,
  type TaskWebhookRow,
} from "#outer/webhooks/task-subscriptions"
import { authenticateTaskWebhook } from "#outer/webhooks/task-authentication"
import { TaskQueryService } from "#outer/task/queries/service"
import { publishTaskWebhookStatus } from "#outer/webhooks/task-status"
import {
  admitSourceArrival,
  deliverSourceArrival,
} from "#outer/ingress/source-intake"

export const taskWebhookForEndpoint = (endpointId: string) =>
  SqliteGatewayDatabase.use(({ db }) =>
    db
      .select()
      .from(outerTaskWebhookSubscriptions)
      .where(eq(outerTaskWebhookSubscriptions.endpointId, endpointId))
      .get(),
  )

export const receiveTaskWebhook = (input: {
  readonly row: TaskWebhookRow
  readonly body: string
  readonly headers: Readonly<Record<string, string>>
}) =>
  taskWebhookGate.withPermits(1)(
    Effect.gen(function* () {
      const { row } = input
      const task = yield* (yield* TaskQueryService).getTask(row.taskId)
      if (
        Option.isNone(task) ||
        task.value.identity.personId !== row.personId ||
        task.value.spaceRef.spaceId !== row.spaceId ||
        task.value.settlement?.lifecycle === "terminal" ||
        row.status === "disabled"
      )
        return { status: 410, body: { accepted: false } }
      const trigger = task.value.triggers?.find(
        (candidate) => candidate.key === row.triggerKey,
      )
      if (
        trigger === undefined ||
        canonicalJson(trigger.source) !== row.sourceJson
      )
        return { status: 410, body: { accepted: false } }
      const { source, webhook, offered } = yield* taskWebhookDefinition(row)
      if (webhook.enabled === false)
        return { status: 410, body: { accepted: false } }
      if (
        (yield* taskWebhookReceiverAvailable(row)) !== row.publicUrl ||
        row.publicUrl === null
      )
        return { status: 503, body: { accepted: false } }
      const custody = yield* withTaskWebhookSecrets(row, (secrets) =>
        authenticateTaskWebhook({
          webhook,
          secrets,
          body: input.body,
          headers: input.headers,
        }).pipe(Effect.result),
      ).pipe(Effect.result)
      if (custody._tag === "Failure")
        return { status: 503, body: { accepted: false } }
      const verified = custody.success
      if (verified._tag === "Failure")
        return {
          status:
            verified.failure._tag === "TaskWebhookRequestRefused"
              ? verified.failure.status
              : 503,
          body: { accepted: false },
        }
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      {
        const event = verified.success
        const fingerprint =
          `sha256:${offered.contributionFingerprint.replace(/^sha256:/u, "")}` as const
        const candidate = {
          schemaVersion: PROVIDER_TRIGGER_CANDIDATE_SCHEMA_VERSION,
          source: {
            bundle: source.bundle,
            event: source.event,
            surfaceFingerprint: offered.surfaceFingerprint,
          },
          artifactFingerprint: fingerprint,
          runtimeGeneration: 1,
          identity: { externalEventId: event.eventId },
          payload: { kind: "inline_json" as const, value: event.payload },
        }
        const normalized = yield* normalizeTriggerCandidatePayload({
          candidate,
          source: offered.source,
          readUpload: () =>
            Effect.fail(new Error("Webhook uploads are not supported.")),
        }).pipe(Effect.result)
        if (normalized._tag === "Failure")
          return { status: 400, body: { accepted: false } }
        const payload = normalized.success
        const prior = yield* (yield* SqliteGatewayDatabase).db
          .select({ arrivalJson: outerIngressArrivals.arrivalJson })
          .from(outerIngressArrivals)
          .where(
            and(
              eq(
                outerIngressArrivals.ownerPrincipalRef,
                `principal:person:${row.personId}`,
              ),
              eq(
                outerIngressArrivals.bindingScopeRef,
                `source:task-webhook:${row.id}`,
              ),
              eq(
                outerIngressArrivals.identityNamespace,
                `task-webhook:${row.id}`,
              ),
              eq(outerIngressArrivals.externalEventId, event.eventId),
            ),
          )
          .get()
        if (prior !== undefined) {
          const arrival = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(IngressArrivalSchema),
          )(prior.arrivalJson)
          if (
            arrival.payload.digest !== payload.digest ||
            arrival.subject !== event.subject
          )
            return { status: 409, body: { accepted: false } }
          yield* deliverSourceArrival(arrival).pipe(
            Effect.catch(() =>
              Effect.logWarning(
                "A committed webhook arrival will retry delivery.",
                { arrivalId: arrival.arrivalId },
              ),
            ),
          )
        } else {
          const arrival = yield* admitSourceArrival({
            schemaVersion: INGRESS_ARRIVAL_SCHEMA_VERSION,
            taskWebhook: {
              taskId: row.taskId,
              triggerKey: row.triggerKey,
              spaceId: row.spaceId,
              sourceJson: row.sourceJson,
            },
            ownerPrincipalRef: `principal:person:${row.personId}`,
            sourceInstanceRef: `task-webhook:${row.id}`,
            connectionRef: row.endpointId,
            artifact: {
              publisher: offered.publisher.id,
              publisherGeneration: 1,
              artifactFingerprint: null,
            },
            source: {
              bundle: source.bundle,
              event: source.event,
              surfaceFingerprint: offered.surfaceFingerprint,
              payloadSchemaFingerprint: offered.payloadSchemaFingerprint,
            },
            identity: {
              namespace: `task-webhook:${row.id}`,
              externalEventId: event.eventId,
              revisionId: event.eventId,
            },
            occurredAt: at,
            receivedAt: at,
            subject: event.subject,
            exchange: null,
            actor: { endpoint: row.endpointId, subject: event.subject },
            payload,
            trust: {
              sourceAuthenticationRef: `webhook:${row.id}`,
              providerProofRef:
                webhook.authentication.kind === "hmac_sha256"
                  ? `webhook-signature:${row.id}`
                  : null,
              taint: "external",
            },
            configuration: {
              artifactGeneration: 1,
              runtimeGeneration: 1,
              subscription: { kind: "host" },
            },
            causation: { kind: "external_root", depth: 0 },
          })
          if (arrival.status === "identity_conflict")
            return { status: 409, body: { accepted: false } }
        }
      }
      yield* (yield* SqliteGatewayDatabase).db
        .update(outerTaskWebhookSubscriptions)
        .set({ status: "ready", message: null, lastReceivedAt: at })
        .where(eq(outerTaskWebhookSubscriptions.id, row.id))
      yield* publishTaskWebhookStatus({
        ...row,
        status: "ready",
        message: null,
        lastReceivedAt: at,
      })
      return { status: 202, body: { accepted: true } }
    }),
  )
