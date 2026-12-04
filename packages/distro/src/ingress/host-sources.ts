import {
  TASK_MCP_EVENT_SOURCE,
  TASK_WEBHOOK_SOURCE,
} from "@outer/gate/contracts/task-trigger"
import {
  INGRESS_ARRIVAL_SCHEMA_VERSION,
  type IngressArrivalAdmissionInput,
} from "@outer/gate/contracts/ingress-arrival"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  prepareTriggerSurfaceContribution,
  TRIGGER_SURFACE_SCHEMA_VERSION,
} from "@outer/services/trigger"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq } from "drizzle-orm"
import { Clock, Context, Effect, PubSub } from "effect"
import { outerIngressArrivals } from "#outer/database/ingress-arrival-schema"
import { sha256Hex } from "#outer/crypto/hash"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { IngressArrivalRepository } from "#outer/ingress/arrival-repository"

export const HOST_SOURCE_PUBLISHER = "outer"
export const SPACE_CREATED_SOURCE = {
  bundle: HOST_SOURCE_PUBLISHER,
  event: "space.created",
} as const
export const MODEL_CONNECTED_SOURCE = {
  bundle: HOST_SOURCE_PUBLISHER,
  event: "model.connected",
} as const

export const SPACE_STARTED_SOURCE = {
  bundle: HOST_SOURCE_PUBLISHER,
  event: "space.started",
} as const
const SPACE_STARTED_NAMESPACE = "outer.space.started"

type HostSource =
  | typeof SPACE_CREATED_SOURCE
  | typeof MODEL_CONNECTED_SOURCE
  | typeof SPACE_STARTED_SOURCE

const text = { type: "string", minLength: 1, maxLength: 512 }

const hostSourceFields = {
  shape: "event",
  payloadLimits: { maxInlineBytes: 4_096, maxBytes: 4_096 },
  subscriptionSchema: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  delivery: [
    {
      mode: "host",
      sourceService: "outer.host-sources",
      upstream: "host_transactional_emit",
    },
  ],
  causation: { mode: "none" },
  egress: [],
}

const hostSources = {
  schemaVersion: TRIGGER_SURFACE_SCHEMA_VERSION,
  sources: [
    {
      ...SPACE_STARTED_SOURCE,
      ...hostSourceFields,
      displayName: "Space started",
      description:
        "A Space finished starting on this computer, after the visiting person's default conversation was prepared. first is true the first time the Space ever started in this computer's store, and again on a later start, or when that person connects a model account, while that conversation has never taken a turn that did not fail.",
      payloadSchema: {
        type: "object",
        properties: {
          spaceId: text,
          rootId: text,
          startup: text,
          first: { type: "boolean" },
        },
        required: ["spaceId", "rootId", "startup", "first"],
        additionalProperties: false,
      },
      subject: { path: "spaceId", type: "string" },
      identity: {
        namespace: SPACE_STARTED_NAMESPACE,
        externalEventId: { path: "startup", type: "string" },
      },
      matchable: [
        {
          path: "spaceId",
          type: "string",
          cardinality: "one",
          operators: ["eq", "in"],
        },
        {
          path: "first",
          type: "boolean",
          cardinality: "one",
          operators: ["eq"],
        },
      ],
      examples: [
        {
          name: "first",
          payload: {
            spaceId: "space-1",
            rootId: "task-1",
            startup: "space-1:1",
            first: true,
          },
          expected: {
            externalEventId: "space-1:1",
            revisionId: "space-1:1",
            subject: "space-1",
          },
        },
        {
          name: "later",
          payload: {
            spaceId: "space-2",
            rootId: "task-2",
            startup: "space-2:7",
            first: false,
          },
          expected: {
            externalEventId: "space-2:7",
            revisionId: "space-2:7",
            subject: "space-2",
          },
        },
      ],
    },
    {
      ...TASK_WEBHOOK_SOURCE,
      displayName: "Task webhook",
      description: "Authenticated JSON sent to one standing Task's endpoint.",
      shape: "event",
      payloadSchema: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, maxLength: 512 },
          subject: { type: "string", minLength: 1, maxLength: 512 },
          body: { "x-outer-json": { maxDepth: 32, maxNodes: 16_384 } },
          headers: { "x-outer-json": { maxDepth: 2, maxNodes: 33 } },
        },
        required: ["id", "subject", "body", "headers"],
        additionalProperties: false,
      },
      payloadLimits: { maxInlineBytes: 32_768, maxBytes: 1_196_032 },
      subscriptionSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      subject: { path: "subject", type: "string" },
      identity: {
        namespace: "outer.webhook",
        externalEventId: { path: "id", type: "string" },
      },
      matchable: [],
      delivery: [{ mode: "webhook", upstream: "ack_after_arrival_commit" }],
      causation: { mode: "none" },
      egress: [],
      examples: ["one", "two"].map((id) => ({
        name: id,
        payload: { id, subject: id, body: { status: "failed" }, headers: {} },
        expected: { externalEventId: id, revisionId: id, subject: id },
      })),
    },
    {
      ...TASK_MCP_EVENT_SOURCE,
      ...hostSourceFields,
      displayName: "MCP event",
      description:
        "An event one of the Space's remote MCP servers offers by poll or push, for the one Task whose trigger subscribes to it with its mcp server, event and arguments. gap is true when the server skipped events before this one.",
      payloadSchema: {
        type: "object",
        properties: {
          server: text,
          event: text,
          arguments: { "x-outer-json": { maxDepth: 16, maxNodes: 1_024 } },
          eventId: text,
          timestamp: text,
          data: { "x-outer-json": { maxDepth: 32, maxNodes: 16_384 } },
          cursor: { type: "string", minLength: 1, maxLength: 4_096 },
          gap: { type: "boolean" },
        },
        required: [
          "server",
          "event",
          "arguments",
          "eventId",
          "timestamp",
          "data",
        ],
        additionalProperties: false,
      },
      payloadLimits: { maxInlineBytes: 32_768, maxBytes: 1_196_032 },
      subject: { path: "eventId", type: "string" },
      identity: {
        namespace: "outer.mcp.event",
        externalEventId: { path: "eventId", type: "string" },
      },
      matchable: [
        {
          path: "server",
          type: "string",
          cardinality: "one",
          operators: ["eq", "in"],
        },
        {
          path: "event",
          type: "string",
          cardinality: "one",
          operators: ["eq", "in"],
        },
      ],
      examples: [
        {
          name: "first",
          payload: {
            server: "github",
            event: "pull_request.merged",
            arguments: { repository: "acme/app" },
            eventId: "evt-1",
            timestamp: "2026-11-25T12:00:00.000Z",
            data: { number: 1 },
            cursor: "c-1",
          },
          expected: {
            externalEventId: "evt-1",
            revisionId: "evt-1",
            subject: "evt-1",
          },
        },
        {
          name: "gap",
          payload: {
            server: "github",
            event: "pull_request.merged",
            arguments: {},
            eventId: "evt-2",
            timestamp: "2026-11-25T12:05:00.000Z",
            data: { number: 2 },
            gap: true,
          },
          expected: {
            externalEventId: "evt-2",
            revisionId: "evt-2",
            subject: "evt-2",
          },
        },
      ],
    },
    {
      ...MODEL_CONNECTED_SOURCE,
      ...hostSourceFields,
      displayName: "Model connected",
      description:
        "A person connected a model account. first is true when they had none connected before it.",
      payloadSchema: {
        type: "object",
        properties: {
          connection: text,
          providerId: text,
          first: { type: "boolean" },
        },
        required: ["connection", "providerId", "first"],
        additionalProperties: false,
      },
      subject: { path: "providerId", type: "string" },
      identity: {
        namespace: "outer.model.connected",
        externalEventId: { path: "connection", type: "string" },
      },
      matchable: [
        {
          path: "first",
          type: "boolean",
          cardinality: "one",
          operators: ["eq"],
        },
        {
          path: "providerId",
          type: "string",
          cardinality: "one",
          operators: ["eq", "in"],
        },
      ],
      examples: [
        {
          name: "first",
          payload: { connection: "c1:1", providerId: "anthropic", first: true },
          expected: {
            externalEventId: "c1:1",
            revisionId: "c1:1",
            subject: "anthropic",
          },
        },
        {
          name: "later",
          payload: { connection: "c2:1", providerId: "openai", first: false },
          expected: {
            externalEventId: "c2:1",
            revisionId: "c2:1",
            subject: "openai",
          },
        },
      ],
    },
    {
      ...SPACE_CREATED_SOURCE,
      ...hostSourceFields,
      displayName: "Space created",
      description:
        "A person's Space was created. modelConnected is true when they had a model account connected at that moment.",
      payloadSchema: {
        type: "object",
        properties: { spaceId: text, modelConnected: { type: "boolean" } },
        required: ["spaceId", "modelConnected"],
        additionalProperties: false,
      },
      subject: { path: "spaceId", type: "string" },
      identity: {
        namespace: "outer.space.created",
        externalEventId: { path: "spaceId", type: "string" },
      },
      matchable: [
        {
          path: "spaceId",
          type: "string",
          cardinality: "one",
          operators: ["eq", "in"],
        },
        {
          path: "modelConnected",
          type: "boolean",
          cardinality: "one",
          operators: ["eq"],
        },
      ],
      examples: [
        {
          name: "first",
          payload: { spaceId: "space-1", modelConnected: false },
          expected: {
            externalEventId: "space-1",
            revisionId: "space-1",
            subject: "space-1",
          },
        },
        {
          name: "second",
          payload: { spaceId: "space-2", modelConnected: true },
          expected: {
            externalEventId: "space-2",
            revisionId: "space-2",
            subject: "space-2",
          },
        },
      ],
    },
  ],
}

export const preparedHostSources =
  prepareTriggerSurfaceContribution(hostSources)

const publishedHostArrivals = new WeakMap<object, PubSub.PubSub<string>>()

export function openHostArrivalHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const hub =
      publishedHostArrivals.get(database.db) ??
      (yield* PubSub.unbounded<string>())
    const raced = publishedHostArrivals.get(database.db) ?? hub
    publishedHostArrivals.set(database.db, raced)
    return raced
  })
}

function admitHostSourceEvent<E, R>(input: {
  readonly source: HostSource
  readonly personId: string
  readonly happening: string
  readonly subject: string
  readonly payload: Effect.Effect<
    Readonly<Record<string, string | boolean>>,
    E,
    R
  >
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const prepared = (yield* preparedHostSources).sourceFingerprints.find(
      (source) => source.event === input.source.event,
    )
    if (prepared === undefined)
      return yield* Effect.die(`No host source ${input.source.event}.`)
    const owner = `principal:person:${input.personId}`
    const namespace = `outer.${input.source.event}`
    const published = yield* database.db
      .select({ arrivalId: outerIngressArrivals.arrivalId })
      .from(outerIngressArrivals)
      .where(
        and(
          eq(outerIngressArrivals.ownerPrincipalRef, owner),
          eq(outerIngressArrivals.identityNamespace, namespace),
          eq(outerIngressArrivals.externalEventId, input.happening),
        ),
      )
      .limit(1)
      .get()
    if (published !== undefined) return yield* Effect.void
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const payload = yield* input.payload
    const body = canonicalJson(payload)
    const arrival: IngressArrivalAdmissionInput = {
      schemaVersion: INGRESS_ARRIVAL_SCHEMA_VERSION,
      ownerPrincipalRef: owner,
      sourceInstanceRef: HOST_SOURCE_PUBLISHER,
      connectionRef: null,
      artifact: {
        publisher: HOST_SOURCE_PUBLISHER,
        publisherGeneration: 1,
        artifactFingerprint: null,
      },
      source: {
        ...input.source,
        surfaceFingerprint: prepared.surfaceFingerprint,
        payloadSchemaFingerprint: prepared.payloadSchemaFingerprint,
      },
      identity: {
        namespace,
        externalEventId: input.happening,
        revisionId: input.happening,
      },
      occurredAt: at,
      receivedAt: at,
      subject: input.subject,
      exchange: null,
      actor: null,
      payload: {
        kind: "inline_json",
        digest: `sha256:${yield* sha256Hex([body])}`,
        sizeBytes: new TextEncoder().encode(body).byteLength,
        value: { ...payload },
      },
      trust: {
        sourceAuthenticationRef: HOST_SOURCE_PUBLISHER,
        providerProofRef: null,
        taint: "host",
      },
      configuration: {
        artifactGeneration: 1,
        runtimeGeneration: 1,
        subscription: { kind: "host" },
      },
      causation: { kind: "external_root", depth: 0 },
    }
    const admitted = yield* (yield* IngressArrivalRepository).admitArrival(
      arrival,
    )
    if (admitted.status !== "inserted") return yield* Effect.void
    const hub = yield* openHostArrivalHub(database)
    yield* afterSqliteTransactionCommit(
      PubSub.publish(hub, admitted.arrival.arrivalId).pipe(Effect.asVoid),
      database,
      `host-source:${admitted.arrival.arrivalId}`,
    )
    return yield* Effect.void
  })
}

export function spaceEverStarted(spaceId: string) {
  return Effect.gen(function* () {
    const earlier = yield* (yield* SqliteGatewayDatabase).db
      .select({ arrivalId: outerIngressArrivals.arrivalId })
      .from(outerIngressArrivals)
      .where(
        and(
          eq(outerIngressArrivals.identityNamespace, SPACE_STARTED_NAMESPACE),
          eq(outerIngressArrivals.subject, spaceId),
        ),
      )
      .limit(1)
      .get()
    return earlier !== undefined
  })
}

export const HostSourceEvents = Context.Reference<{
  readonly publish: typeof admitHostSourceEvent
}>("@outer/distro/HostSourceEvents", {
  defaultValue: () => ({ publish: admitHostSourceEvent }),
})
