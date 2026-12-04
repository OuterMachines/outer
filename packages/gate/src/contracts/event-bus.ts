import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  Data,
  type Effect,
  Context as EffectContext,
  Option,
  Schema,
  type Stream,
} from "effect"
import {
  GatewayNonEmptyStringSchema,
  GatewayOptionalRecordSchema,
  GatewayRecordSchema,
} from "./common.js"
import { type TaskEvidenceRef, TaskEvidenceRefSchema } from "./task.js"

const RuntimeTenantIdSchema = GatewayNonEmptyStringSchema
const RuntimeAttemptIdSchema = GatewayNonEmptyStringSchema
const EventBusEventIdSchema = Schema.String
const EventBusOptionalConnectionIdSchema = Schema.optional(Schema.String)
const EventBusOptionalRunIdSchema = Schema.optional(Schema.String)
const EventBusOptionalSpaceIdSchema = Schema.optional(Schema.String)
const EventBusOptionalThreadIdSchema = Schema.optional(Schema.String)
const EventBusRequestIdSchema = Schema.String
const EventBusPersonIdSchema = Schema.String

/**
 * Canonical runtime event bus envelope.
 *
 * Runtime events are the kernel bus for product behavior. Downstream streams
 * such as thread-live may project these events for clients, but they should
 * not introduce competing runtime semantics.
 */
export const RuntimeEventEnvelopeSchema = Schema.Struct({
  eventId: EventBusEventIdSchema,
  occurredAt: Schema.String,
  type: Schema.String,
  personId: EventBusPersonIdSchema,
  tenantId: Schema.optional(Schema.NullOr(RuntimeTenantIdSchema)),
  source: Schema.String,
  requestId: EventBusRequestIdSchema,
  runId: EventBusOptionalRunIdSchema,
  spaceId: EventBusOptionalSpaceIdSchema,
  threadId: EventBusOptionalThreadIdSchema,
  chatJid: Schema.optional(Schema.String),
  connectionId: EventBusOptionalConnectionIdSchema,
  properties: GatewayOptionalRecordSchema,
})

export type RuntimeEventEnvelope = Schema.Schema.Type<
  typeof RuntimeEventEnvelopeSchema
>

export const RUNTIME_EVIDENCE_BACKED_EVENT_SCHEMA_VERSION =
  "runtime_event.v2" as const
const EventBusOptionalReceiptIdsSchema = Schema.optional(
  Schema.Array(GatewayNonEmptyStringSchema),
)
const EventBusTaskIdSchema = GatewayNonEmptyStringSchema

export const RuntimeEvidenceBackedEventPropertiesSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_EVIDENCE_BACKED_EVENT_SCHEMA_VERSION),
  eventKind: Schema.Literals(["task", "attempt", "evidence"]),
  taskId: EventBusTaskIdSchema,
  attemptId: Schema.optional(RuntimeAttemptIdSchema),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  receiptIds: EventBusOptionalReceiptIdsSchema,
  status: Schema.optional(GatewayNonEmptyStringSchema),
  diagnosticCode: Schema.optional(GatewayNonEmptyStringSchema),
})
export type RuntimeEvidenceBackedEventProperties = Schema.Schema.Type<
  typeof RuntimeEvidenceBackedEventPropertiesSchema
>

const runtimeV2ForbiddenRootKeys = new Set([
  "runId",
  "sessionId",
  "threadId",
  "threadLiveCursor",
])

const RuntimeEvidenceBackedEventEnvelopeBaseSchema = Schema.StructWithRest(
  Schema.Struct({
    eventId: EventBusEventIdSchema,
    occurredAt: Schema.String,
    type: Schema.String,
    personId: EventBusPersonIdSchema,
    source: Schema.String,
    requestId: EventBusRequestIdSchema,
    spaceId: EventBusOptionalSpaceIdSchema,
    chatJid: Schema.optional(Schema.String),
    connectionId: EventBusOptionalConnectionIdSchema,
    properties: RuntimeEvidenceBackedEventPropertiesSchema,
  }),
  [GatewayRecordSchema],
)

export const RuntimeEvidenceBackedEventEnvelopeSchema =
  RuntimeEvidenceBackedEventEnvelopeBaseSchema.check(
    Schema.makeFilter((event) => {
      const forbiddenRootKeys = Object.keys(event).filter((key) =>
        runtimeV2ForbiddenRootKeys.has(key),
      )
      return forbiddenRootKeys.length > 0
        ? `Runtime evidence-backed events are v2 Task events and must not carry old root keys: ${forbiddenRootKeys.join(
            ", ",
          )}`
        : undefined
    }),
  )
export type RuntimeEvidenceBackedEventEnvelope = Schema.Schema.Type<
  typeof RuntimeEvidenceBackedEventEnvelopeSchema
>

const runtimeEvidenceBackedPropertyKeys = new Set([
  "schemaVersion",
  "eventKind",
  "taskId",
  "attemptId",
  "evidenceRefs",
  "receiptIds",
  "status",
  "attempt",
  "diagnosticCode",
])

const runtimeDecisionContentKeys = new Set([
  "answer",
  "answers",
  "content",
  "decision",
  "decisions",
  "message",
  "messages",
  "output",
  "outputs",
  "prompt",
  "response",
  "responses",
  "result",
  "results",
  "text",
  "transcript",
])

function asRecord(value: GatewayUnknownValue): GatewayRecord | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
  )
}

function decisionContentPaths(
  value: GatewayUnknownValue,
  path: ReadonlyArray<string> = [],
): ReadonlyArray<string> {
  const record = asRecord(value)
  if (!record) {
    if (!Array.isArray(value)) {
      return []
    }
    return value.flatMap((item, index) =>
      decisionContentPaths(item, [...path, String(index)]),
    )
  }

  return Object.entries(record).flatMap(([key, child]) => {
    const childPath = [...path, key]
    const paths = runtimeDecisionContentKeys.has(key)
      ? [childPath.join(".")]
      : []
    return [...paths, ...decisionContentPaths(child, childPath)]
  })
}

function validateRuntimeEvidenceBackedEventProperties(
  input: GatewayUnknownValue,
) {
  const event = asRecord(input)
  const forbiddenRootKeys = event
    ? Object.keys(event).filter((key) => runtimeV2ForbiddenRootKeys.has(key))
    : []
  if (forbiddenRootKeys.length > 0) {
    throw new Error(
      `Runtime evidence-backed events are v2 Task events and must not carry old root keys: ${forbiddenRootKeys.join(
        ", ",
      )}`,
    )
  }
  const properties = asRecord(event?.properties)
  if (!properties) {
    return
  }

  const decisionPaths = decisionContentPaths(properties)
  if (decisionPaths.length > 0) {
    throw new Error(
      `Runtime evidence-backed events must not carry decision content at ${decisionPaths.join(
        ", ",
      )}`,
    )
  }

  const unexpectedKeys = Object.keys(properties).filter(
    (key) => !runtimeEvidenceBackedPropertyKeys.has(key),
  )
  if (unexpectedKeys.length > 0) {
    throw new Error(
      `Runtime evidence-backed events only carry operational refs; unexpected properties: ${unexpectedKeys.join(
        ", ",
      )}`,
    )
  }
}

export function decodeRuntimeEvidenceBackedEvent(
  input: GatewayUnknownValue,
): RuntimeEvidenceBackedEventEnvelope {
  validateRuntimeEvidenceBackedEventProperties(input)
  return Schema.decodeUnknownSync(RuntimeEvidenceBackedEventEnvelopeSchema)(
    input,
  )
}

export function runtimeEvidenceRefIds(
  event: RuntimeEvidenceBackedEventEnvelope,
): ReadonlyArray<TaskEvidenceRef["evidenceId"]> {
  return event.properties.evidenceRefs.map((ref) => ref.evidenceId)
}

export const RuntimeRunTerminalStatusSchema = Schema.Literals([
  "ok",
  "error",
  "aborted",
])
export type RuntimeRunTerminalStatus = Schema.Schema.Type<
  typeof RuntimeRunTerminalStatusSchema
>

export const RuntimeRunTerminalEventTypeSchema = Schema.Literals([
  "runtime.invocation.finished",
  "runtime.invocation.failed",
])
export type RuntimeRunTerminalEventType = Schema.Schema.Type<
  typeof RuntimeRunTerminalEventTypeSchema
>
const EventBusRunIdSchema = GatewayNonEmptyStringSchema
const EventBusVariant2SpaceIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)
const EventBusVariant2ThreadIdSchema = Schema.optional(
  GatewayNonEmptyStringSchema,
)

export const RuntimeRunTerminalPropertiesSchema = Schema.StructWithRest(
  Schema.Struct({
    runId: EventBusRunIdSchema,
    threadId: EventBusVariant2ThreadIdSchema,
    spaceId: EventBusVariant2SpaceIdSchema,
    status: RuntimeRunTerminalStatusSchema,
    error: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
    completedAt: Schema.optional(GatewayNonEmptyStringSchema),
    durationMs: Schema.optional(
      Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
    ),
    cause: Schema.optional(GatewayRecordSchema),
  }),
  [GatewayRecordSchema],
)
export type RuntimeRunTerminalProperties = Schema.Schema.Type<
  typeof RuntimeRunTerminalPropertiesSchema
>
const EventBusVariant2RunIdSchema = Schema.optional(GatewayNonEmptyStringSchema)

export const RuntimeRunTerminalEventSchema = Schema.StructWithRest(
  Schema.Struct({
    eventId: EventBusEventIdSchema,
    occurredAt: Schema.String,
    type: RuntimeRunTerminalEventTypeSchema,
    personId: EventBusPersonIdSchema,
    source: Schema.String,
    requestId: EventBusRequestIdSchema,
    runId: EventBusVariant2RunIdSchema,
    spaceId: EventBusVariant2SpaceIdSchema,
    threadId: EventBusVariant2ThreadIdSchema,
    chatJid: Schema.optional(Schema.String),
    connectionId: EventBusOptionalConnectionIdSchema,
    properties: RuntimeRunTerminalPropertiesSchema,
  }),
  [GatewayRecordSchema],
)
export type RuntimeRunTerminalEvent = Schema.Schema.Type<
  typeof RuntimeRunTerminalEventSchema
>

export type GatewayEventBusApi = {
  readonly publish: (
    event: RuntimeEventEnvelope,
  ) => Effect.Effect<void, GatewayEventBusPublishError>
  /**
   * Publish bounded transport-only telemetry. These frames are never appended
   * to the runtime event repository or a thread journal. Implementations may
   * replay only a bounded in-memory lane to bridge brief reconnects.
   */
  readonly publishTransient?: (
    event: RuntimeEventEnvelope,
  ) => Effect.Effect<void, GatewayUnknownValue>
  /**
   * Project a canonical runtime event into the thread-live transport stream.
   *
   * Thread-live is a client projection/transport plane. This hook should stay
   * subordinate to the runtime event bus and transcript state.
   */
  readonly publishThreadLive?: (input: {
    readonly event: RuntimeEventEnvelope
    readonly threadId: string
    readonly spaceId: string
    readonly projected?: boolean
  }) => Effect.Effect<void, GatewayUnknownValue>
  readonly subscribe: (input: {
    readonly personId: string
    readonly topic?: string
  }) => Stream.Stream<RuntimeEventEnvelope, GatewayUnknownValue>
  readonly replay: (input: {
    readonly personId: string
    readonly topic?: string
  }) => Effect.Effect<ReadonlyArray<RuntimeEventEnvelope>, GatewayUnknownValue>
}

export class GatewayEventBusReplayCollisionError extends Data.TaggedError(
  "GatewayEventBusReplayCollisionError",
)<{
  readonly eventId: string
  readonly message: string
}> {}

export type GatewayEventBusPublishError =
  | Schema.SchemaError
  | GatewayEventBusReplayCollisionError

export class GatewayEventBus extends EffectContext.Service<
  GatewayEventBus,
  GatewayEventBusApi
>()("@outer/gate/GatewayEventBus") {}
