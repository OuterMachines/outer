import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  TaskTriggerSourceSchema,
  TASK_WEBHOOK_SOURCE,
} from "@outer/gate/contracts/task-trigger"
import { SecretNameSchema } from "@outer/gate/contracts/account-settings"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Effect, Option, Redacted, Schema, Semaphore } from "effect"
import { eq } from "drizzle-orm"
import {
  outerTaskWebhookSubscriptions,
  outerWebhookEndpoints,
} from "#outer/database/webhook-schema"
import { outerTaskTriggerSources } from "#outer/database/task-schema"
import { SpaceSecrets } from "#outer/credentials/space-secrets"
import { sha256Hex } from "#outer/crypto/hash"
import {
  OuterWebhookRepository,
  hashWebhookSecret,
} from "#outer/webhooks/repository"
import { staticPreparedTriggerSourceCatalog } from "#outer/spaces/services/trigger-sources"
import { TaskQueryService } from "#outer/task/queries/service"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  publishTaskWebhookStatus,
  taskWebhookStatusOf,
} from "#outer/webhooks/task-status"
import { taskSeatedHere } from "#outer/task/triggers/task-triggers"
import * as Crypto from "@outer/utils/crypto"

export type TaskWebhookRow = typeof outerTaskWebhookSubscriptions.$inferSelect
const SourceSchema = Schema.fromJsonString(TaskTriggerSourceSchema)
export const TaskWebhookSecretsSchema = Schema.fromJsonString(
  Schema.Struct({
    token: Schema.String,
    signingSecret: Schema.String,
    rotationId: Schema.optional(Schema.String),
  }),
)
export const taskWebhookSecretName = (id: string) =>
  Schema.decodeUnknownSync(SecretNameSchema)(`webhook-${id}`)
export const taskWebhookGate = Semaphore.makeUnsafe(1)

export const taskWebhookDefinition = (row: TaskWebhookRow) =>
  Effect.gen(function* () {
    const source = yield* Schema.decodeUnknownEffect(SourceSchema)(
      row.sourceJson,
    )
    if (
      source.kind !== "source" ||
      source.webhook === undefined ||
      source.bundle !== TASK_WEBHOOK_SOURCE.bundle ||
      source.event !== TASK_WEBHOOK_SOURCE.event
    )
      return yield* Effect.fail(
        new Error("The Task has no generic webhook source."),
      )
    const catalog = yield* staticPreparedTriggerSourceCatalog()
    const offered = catalog.sources.find(
      (entry) =>
        entry.publisher.kind === "host" &&
        entry.source.bundle === source.bundle &&
        entry.source.event === source.event,
    )
    if (offered === undefined)
      return yield* Effect.fail(
        new Error("The built-in webhook source is unavailable."),
      )
    return { source, webhook: source.webhook, offered }
  })

export const withTaskWebhookSecrets = <A, E, R>(
  row: TaskWebhookRow,
  use: (
    secrets: typeof TaskWebhookSecretsSchema.Type,
  ) => Effect.Effect<A, E, R>,
) =>
  SpaceSecrets.use((custody) =>
    custody.use({
      spaceId: row.spaceId,
      name: taskWebhookSecretName(row.id),
      use: (secret) =>
        Schema.decodeUnknownEffect(TaskWebhookSecretsSchema)(
          Redacted.value(secret),
        ).pipe(Effect.flatMap(use)),
    }),
  )

export const taskWebhookCallbackUrl = (row: TaskWebhookRow) =>
  row.publicUrl === null
    ? null
    : `${row.publicUrl}/gateway/v1/webhooks/${encodeURIComponent(row.endpointId)}`

export const newTaskWebhookSecrets = (rotationId?: string) =>
  Effect.gen(function* () {
    const random = () => Crypto.Crypto.use((crypto) => crypto.randomUUIDv4)
    return {
      token: `${yield* random()}${yield* random()}`,
      signingSecret: `${yield* random()}${yield* random()}`,
      ...(rotationId === undefined ? {} : { rotationId }),
    }
  })

const setStatus = (
  row: TaskWebhookRow,
  status: TaskWebhookRow["status"],
  message: string | null,
  publicUrl: string | null = row.publicUrl,
) =>
  row.status === status &&
  row.message === message &&
  row.publicUrl === publicUrl
    ? Effect.void
    : SqliteGatewayDatabase.use(({ db }) =>
        db
          .update(outerTaskWebhookSubscriptions)
          .set({ status, message, publicUrl })
          .where(eq(outerTaskWebhookSubscriptions.id, row.id)),
      )

export const taskWebhookReceiverAvailable = (row: TaskWebhookRow) =>
  Effect.gen(function* () {
    const { webhook } = yield* taskWebhookDefinition(row)
    const local = yield* (yield* LocalComputerIdentity).current()
    if (
      webhook.enabled === false ||
      local.computerId !== webhook.computer ||
      !(yield* taskSeatedHere(row.taskId))
    )
      return null
    return webhook.route.url
  })

const prepareEndpoint = (row: TaskWebhookRow) =>
  Effect.gen(function* () {
    const custody = yield* SpaceSecrets
    const name = taskWebhookSecretName(row.id)
    if (!(yield* custody.names(row.spaceId)).includes(name)) {
      if (row.publicUrl !== null)
        return yield* Effect.fail(
          new Error(
            "The webhook's credentials are unavailable. Restore credential custody before retrying.",
          ),
        )
      yield* custody.hold({
        spaceId: row.spaceId,
        name,
        value: Redacted.make(canonicalJson(yield* newTaskWebhookSecrets())),
      })
    }
    const now = new Date(yield* Clock.currentTimeMillis).toISOString()
    const { webhook } = yield* taskWebhookDefinition(row)
    yield* withTaskWebhookSecrets(row, (secrets) =>
      SqliteGatewayDatabase.use(({ db }) =>
        db
          .insert(outerWebhookEndpoints)
          .values({
            id: row.endpointId,
            personId: row.personId,
            tenantId: null,
            displayName: `${row.taskId}:${row.triggerKey}`,
            spaceId: row.spaceId,
            eventType: TASK_WEBHOOK_SOURCE.event,
            providerKind: "task",
            secretHash: hashWebhookSecret(secrets.token),
            signingSecret: null,
            enabled: webhook.enabled === false ? "false" : "true",
            createdAt: now,
            updatedAt: now,
            rotatedAt: now,
            lastTriggeredAt: null,
          })
          .onConflictDoUpdate({
            target: outerWebhookEndpoints.id,
            set: {
              enabled: webhook.enabled === false ? "false" : "true",
              secretHash: hashWebhookSecret(secrets.token),
            },
          }),
      ),
    )
    if (webhook.enabled === false)
      return yield* setStatus(
        row,
        "disabled",
        "Reception is disabled on this Task trigger.",
      )
    const origin = yield* taskWebhookReceiverAvailable(row)
    if (origin === null)
      return yield* setStatus(
        row,
        "pending",
        "The Task must be seated on its receiving computer, which receives the events at its route.",
        null,
      )
    const changedOrigin = row.publicUrl !== origin
    if (changedOrigin)
      yield* SqliteGatewayDatabase.use(({ db }) =>
        db
          .update(outerTaskWebhookSubscriptions)
          .set({ lastReceivedAt: null })
          .where(eq(outerTaskWebhookSubscriptions.id, row.id)),
      )
    yield* setStatus(
      row,
      changedOrigin || row.lastReceivedAt === null ? "available" : "ready",
      changedOrigin || row.lastReceivedAt === null
        ? "Endpoint available; configure the sender and send an authenticated request."
        : null,
      origin,
    )
    return yield* Effect.void
  })

const release = (row: TaskWebhookRow) =>
  Effect.gen(function* () {
    yield* setStatus(row, "disabled", "The Task no longer owns this webhook.")
    yield* (yield* OuterWebhookRepository).updateEndpoint({
      personId: row.personId,
      endpointId: row.endpointId,
      enabled: false,
    })
    yield* (yield* SpaceSecrets).release({
      spaceId: row.spaceId,
      name: taskWebhookSecretName(row.id),
    })
    yield* (yield* OuterWebhookRepository).deleteEndpoint({
      personId: row.personId,
      endpointId: row.endpointId,
    })
    yield* SqliteGatewayDatabase.use(({ db }) =>
      db
        .delete(outerTaskWebhookSubscriptions)
        .where(eq(outerTaskWebhookSubscriptions.id, row.id)),
    )
  })

export const reconcileTaskWebhooks = taskWebhookGate.withPermits(1)(
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const tasks = yield* TaskQueryService
    const local = yield* (yield* LocalComputerIdentity).current()
    const subscriptions = yield* db
      .select()
      .from(outerTaskTriggerSources)
      .where(eq(outerTaskTriggerSources.sourceKind, "source"))
    const live = new Set<string>()
    let retry = false
    for (const taskId of new Set(subscriptions.map((row) => row.taskId))) {
      const found = yield* tasks.getTaskRecord(taskId)
      if (Option.isNone(found)) continue
      const task = found.value
      if (task.standing !== true || task.settlement?.lifecycle === "terminal")
        continue
      for (const trigger of task.triggers ?? []) {
        const source = trigger.source
        if (
          source.kind !== "source" ||
          source.webhook === undefined ||
          source.webhook.computer !== local.computerId
        )
          continue
        const id = yield* sha256Hex([taskId, trigger.key, local.computerId])
        live.add(id)
        let row = yield* db
          .select()
          .from(outerTaskWebhookSubscriptions)
          .where(eq(outerTaskWebhookSubscriptions.id, id))
          .get()
        const sourceJson = canonicalJson(source)
        if (row === undefined) {
          row = {
            id,
            taskId,
            triggerKey: trigger.key,
            spaceId: task.identity.spaceId,
            personId: task.identity.personId,
            sourceJson,
            endpointId: `whk_task_${id}`,
            publicUrl: null,
            status: "pending",
            message: null,
            lastReceivedAt: null,
          }
          yield* db.insert(outerTaskWebhookSubscriptions).values(row)
        } else if (row.sourceJson !== sourceJson) {
          row = { ...row, sourceJson, status: "pending", lastReceivedAt: null }
          yield* db
            .update(outerTaskWebhookSubscriptions)
            .set({ sourceJson, status: "pending", lastReceivedAt: null })
            .where(eq(outerTaskWebhookSubscriptions.id, id))
        }
        yield* prepareEndpoint(row).pipe(
          Effect.catch(() =>
            Effect.sync(() => {
              retry = true
            }).pipe(
              Effect.andThen(
                setStatus(
                  row,
                  "failed",
                  "Webhook setup failed. Check receiver availability and credential custody; setup will retry.",
                ),
              ),
            ),
          ),
        )
        const current = yield* db
          .select()
          .from(outerTaskWebhookSubscriptions)
          .where(eq(outerTaskWebhookSubscriptions.id, id))
          .get()
        if (
          current !== undefined &&
          canonicalJson(taskWebhookStatusOf(row)) !==
            canonicalJson(taskWebhookStatusOf(current))
        )
          yield* publishTaskWebhookStatus(current)
      }
    }
    for (const row of yield* db.select().from(outerTaskWebhookSubscriptions)) {
      if (live.has(row.id)) continue
      yield* release(row).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            retry = true
          }).pipe(
            Effect.andThen(
              setStatus(
                row,
                "disabled",
                "Reception is disabled; local cleanup will retry.",
              ),
            ),
          ),
        ),
      )
    }
    return { retry }
  }),
)
