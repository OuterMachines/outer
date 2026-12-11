import { Schema } from "effect"
import {
  McpToolAnnotationHintsSchema,
  SpaceCallableReconciliationResultSchema,
} from "@outer/gate/contracts/callable-admission"
import {
  AppChannelOutboundAckSchema,
  AppChannelOutboundDraftSchema,
  AppChannelOutboundMessageSchema,
  AppChannelOutboundTypingSchema,
  AppEventTypeSchema,
  AppIngestEventResultSchema,
  AppSocketConnectionSchema,
} from "@outer/gate/contracts/apps"
import { TaskIdSchema } from "@outer/gate/contracts/task-refs"
import { TaskSnapshotSchema } from "@outer/gate/contracts/task-commands"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const OptionalUnknownRecord = Schema.optional(UnknownRecord)
const OptionalNonEmptyTrimmedString = Schema.optional(NonEmptyTrimmedString)
const NullableOptionalNonEmptyTrimmedString = Schema.optional(
  Schema.NullOr(NonEmptyTrimmedString),
)

export const appSocketEventSubmitPayloadSchema = Schema.Struct({
  type: OptionalNonEmptyTrimmedString,
  content: NonEmptyTrimmedString,
  externalEventId: OptionalNonEmptyTrimmedString,
  metadata: OptionalUnknownRecord,
  spaceSlug: OptionalNonEmptyTrimmedString,
  space: OptionalNonEmptyTrimmedString,
})

export const appSocketEventSubscribePayloadSchema = Schema.optional(
  Schema.Struct({
    ingressEventId: OptionalNonEmptyTrimmedString,
  }),
)

const AppSocketEventTypeSchema = Schema.Struct({
  type: NonEmptyTrimmedString,
  displayName: NullableOptionalNonEmptyTrimmedString,
  description: NullableOptionalNonEmptyTrimmedString,
  schema: OptionalUnknownRecord,
})

export const appSocketChannelRegisterPayloadSchema = Schema.Struct({
  channelId: NonEmptyTrimmedString,
  displayName: OptionalNonEmptyTrimmedString,
  jidPrefixes: Schema.optional(Schema.Array(NonEmptyTrimmedString)),
  capabilities: Schema.Array(NonEmptyTrimmedString),
  eventTypes: Schema.optional(Schema.Array(AppSocketEventTypeSchema)),
})

const AppSocketMessageAttachmentSchema = Schema.Struct({
  id: OptionalNonEmptyTrimmedString,
  kind: Schema.optional(
    Schema.Literals([
      "audio",
      "image",
      "video",
      "document",
      "sticker",
      "location",
      "contact",
      "other",
    ]),
  ),
  placeholder: OptionalNonEmptyTrimmedString,
  fileName: OptionalNonEmptyTrimmedString,
  contentType: OptionalNonEmptyTrimmedString,
  sizeBytes: Schema.optional(NonNegativeInteger),
  path: OptionalNonEmptyTrimmedString,
})

export const appSocketChannelInboundSubmitPayloadSchema = Schema.Struct({
  channelId: NonEmptyTrimmedString,
  chatJid: NonEmptyTrimmedString,
  chatType: Schema.Literals(["direct", "group", "channel"]),
  channelName: OptionalNonEmptyTrimmedString,
  metadata: OptionalUnknownRecord,
  message: Schema.Struct({
    id: NonEmptyTrimmedString,
    revisionId: OptionalNonEmptyTrimmedString,
    replyToMessageId: OptionalNonEmptyTrimmedString,
    content: NonEmptyTrimmedString,
    timestamp: NonEmptyTrimmedString,
    sender: OptionalNonEmptyTrimmedString,
    senderName: OptionalNonEmptyTrimmedString,
    attachments: Schema.optional(
      Schema.Array(AppSocketMessageAttachmentSchema),
    ),
  }),
})

export const appSocketChannelOutboundAckPayloadSchema = Schema.Struct({
  id: NonEmptyTrimmedString,
  platformMessageId: Schema.optional(NonEmptyTrimmedString),
})

const mcpContentItemSchema = Schema.StructWithRest(
  Schema.Struct({
    type: NonEmptyTrimmedString,
    text: Schema.optional(Schema.String),
    data: Schema.optional(Schema.String),
    mimeType: Schema.optional(Schema.String),
    resource: OptionalUnknownRecord,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

export const appSocketToolDefinitionSchema = Schema.Struct({
  name: NonEmptyTrimmedString,
  description: OptionalNonEmptyTrimmedString,
  inputSchema: OptionalUnknownRecord,
  outputSchema: OptionalUnknownRecord,
  effects: Schema.optional(Schema.Literals(["read_only", "mutating"])),
  annotations: Schema.optional(McpToolAnnotationHintsSchema),
  metadata: OptionalUnknownRecord,
})

export const appSocketToolsRegisterProviderPayloadSchema = Schema.Struct({
  providerId: NonEmptyTrimmedString,
  displayName: OptionalNonEmptyTrimmedString,
  tools: Schema.Array(appSocketToolDefinitionSchema).pipe(
    Schema.check(Schema.isMinLength(1)),
  ),
})

export const appSocketToolProviderRegistrationResultSchema = Schema.Struct({
  callableAdmission: Schema.optional(SpaceCallableReconciliationResultSchema),
  providerId: NonEmptyTrimmedString,
  serverId: NonEmptyTrimmedString,
  serverName: NonEmptyTrimmedString,
  tools: Schema.Array(appSocketToolDefinitionSchema),
  socketInstanceId: OptionalNonEmptyTrimmedString,
})

export type AppSocketToolProviderRegistrationResult = Schema.Schema.Type<
  typeof appSocketToolProviderRegistrationResultSchema
>

export const appSocketToolResultPayloadSchema = Schema.Struct({
  callId: NonEmptyTrimmedString,
  ok: Schema.Boolean,
  content: Schema.optional(Schema.Array(mcpContentItemSchema)),
  structuredContent: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  isError: Schema.optional(Schema.Boolean),
  error: Schema.optional(
    Schema.Struct({
      code: OptionalNonEmptyTrimmedString,
      message: NonEmptyTrimmedString,
      details: Schema.optional(Schema.Unknown),
    }),
  ),
})

export const appSocketTaskSubscribePayloadSchema = Schema.Struct({
  rootId: TaskIdSchema,
})

export const AppSocketEventsSubscribeResultSchema = Schema.Struct({
  subscribed: Schema.Literal(true),
  replayed: NonNegativeInteger,
  ingressEventId: OptionalNonEmptyTrimmedString,
})

export const AppSocketChannelsOutboundSubscribeParamsSchema = Schema.optional(
  Schema.Struct({}),
)

export const AppSocketChannelsOutboundSubscribeResultSchema = Schema.Struct({
  subscribed: Schema.Literal(true),
  replayed: NonNegativeInteger,
})

export const AppSocketChannelsOutboundAckResultSchema =
  AppChannelOutboundAckSchema

export const AppSocketEventsSubmitResultSchema = AppIngestEventResultSchema

export const AppSocketRegisteredEventTypesSchema =
  Schema.Array(AppEventTypeSchema)

export const AppSocketToolResultReceivedSchema = Schema.Struct({
  received: Schema.Literal(true),
})

export const AppSocketTaskFollowResultSchema = Schema.Struct({
  followed: Schema.Literal(true),
  rootId: TaskIdSchema,
})

export const AppSocketTaskUnfollowResultSchema = Schema.Struct({
  unfollowed: Schema.Literal(true),
  rootId: TaskIdSchema,
})

const AppSocketTaskScopeSchema = Schema.Struct({
  taskId: NonEmptyTrimmedString,
  attemptId: Schema.optional(NonEmptyTrimmedString),
})

export const AppSocketReadyParamsSchema = Schema.Struct({
  connection: AppSocketConnectionSchema,
})

export const AppSocketChannelsOutboundMessageParamsSchema = Schema.Struct({
  message: AppChannelOutboundMessageSchema,
})

export const AppSocketChannelsOutboundTypingParamsSchema = Schema.Struct({
  typing: AppChannelOutboundTypingSchema,
})

export const AppSocketChannelsOutboundDraftParamsSchema = Schema.Struct({
  draft: AppChannelOutboundDraftSchema,
})

export const AppSocketInteractionRequestParamsSchema = Schema.Struct({
  request: Schema.Unknown,
  scope: Schema.optional(AppSocketTaskScopeSchema),
})

export const AppSocketInteractionResolvedParamsSchema = Schema.Struct({
  requestId: NonEmptyTrimmedString,
  kind: NonEmptyTrimmedString,
  reply: UnknownRecord,
  chatJid: NonEmptyTrimmedString,
  runId: Schema.optional(NonEmptyTrimmedString),
  threadId: Schema.optional(NonEmptyTrimmedString),
  scope: Schema.optional(AppSocketTaskScopeSchema),
})

export const AppSocketToolCallParamsSchema = Schema.Struct({
  callId: NonEmptyTrimmedString,
  providerId: NonEmptyTrimmedString,
  toolName: NonEmptyTrimmedString,
  arguments: UnknownRecord,
  runId: Schema.optional(NonEmptyTrimmedString),
  threadId: Schema.optional(NonEmptyTrimmedString),
  chatJid: Schema.optional(NonEmptyTrimmedString),
  spaceSlug: Schema.optional(NonEmptyTrimmedString),
})

export const AppSocketChannelReceiveStartParamsSchema = Schema.Struct({
  receiveId: NonEmptyTrimmedString,
  channelId: NonEmptyTrimmedString,
  spaceId: NonEmptyTrimmedString,
  windowMs: NonNegativeInteger,
  since: OptionalNonEmptyTrimmedString,
}).annotate({
  description:
    "The Gateway asks the app to receive for one Space's channel binding on this computer for at most windowMs, catching up from since when the channel can; the app answers with channels.receive.ended.",
})
export type AppSocketChannelReceiveStartParams = Schema.Schema.Type<
  typeof AppSocketChannelReceiveStartParamsSchema
>

export const AppSocketChannelReceiveStopParamsSchema = Schema.Struct({
  receiveId: NonEmptyTrimmedString,
})

export const AppSocketChannelReceiveOutcomeSchema = Schema.Literals([
  "elapsed",
  "stopped",
  "conflict",
  "failed",
])
export type AppSocketChannelReceiveOutcome = Schema.Schema.Type<
  typeof AppSocketChannelReceiveOutcomeSchema
>

export const appSocketChannelReceiveEndedPayloadSchema = Schema.Struct({
  receiveId: NonEmptyTrimmedString,
  outcome: AppSocketChannelReceiveOutcomeSchema,
  received: NonNegativeInteger,
  message: OptionalNonEmptyTrimmedString,
})
export type AppSocketChannelReceiveEndedPayload = Schema.Schema.Type<
  typeof appSocketChannelReceiveEndedPayloadSchema
>

export const AppSocketChannelReceiveEndedResultSchema = Schema.Struct({
  received: Schema.Literal(true),
})

export type TreePatch =
  | { readonly value: Schema.Json }
  | {
      readonly fields: { readonly [key: string]: TreePatch }
      readonly removed?: ReadonlyArray<string>
    }
  | {
      readonly length: number
      readonly items: { readonly [index: string]: TreePatch }
    }

const TREE_PATCH_MAX_LIST_LENGTH = 100_000
const TREE_PATCH_MAX_DEPTH = 64
const CANONICAL_ARRAY_INDEX = /^(?:0|[1-9][0-9]*)$/u

function validTreePatchDepth(patch: TreePatch, depth = 0): boolean {
  if (depth > TREE_PATCH_MAX_DEPTH) return false
  if ("value" in patch) return true
  if ("fields" in patch) {
    return Object.values(patch.fields).every((child) =>
      validTreePatchDepth(child, depth + 1),
    )
  }
  if (patch.length > TREE_PATCH_MAX_LIST_LENGTH) return false
  for (const [key, child] of Object.entries(patch.items)) {
    if (!CANONICAL_ARRAY_INDEX.test(key)) return false
    const index = Number(key)
    if (!Number.isSafeInteger(index) || index < 0 || index >= patch.length) {
      return false
    }
    if (!validTreePatchDepth(child, depth + 1)) return false
  }
  return true
}

export const TreePatchSchema: Schema.Codec<TreePatch> = Schema.Union([
  Schema.Struct({ value: Schema.Json }),
  Schema.Struct({
    fields: Schema.Record(
      Schema.String,
      Schema.suspend((): Schema.Codec<TreePatch> => TreePatchSchema),
    ),
    removed: Schema.optional(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    length: NonNegativeInteger.check(
      Schema.isLessThanOrEqualTo(TREE_PATCH_MAX_LIST_LENGTH),
    ),
    items: Schema.Record(
      Schema.String,
      Schema.suspend((): Schema.Codec<TreePatch> => TreePatchSchema),
    ),
  }).check(
    Schema.makeFilter((patch) => {
      for (const key of Object.keys(patch.items)) {
        if (!CANONICAL_ARRAY_INDEX.test(key)) {
          return "List patch keys must be canonical non-negative integer indices."
        }
        const index = Number(key)
        if (
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= patch.length
        ) {
          return "List patch indices must be within the declared list length."
        }
      }
      return undefined
    }),
  ),
])
  .check(
    Schema.makeFilter((patch) =>
      validTreePatchDepth(patch)
        ? undefined
        : "Tree patch exceeds maximum allowed nesting depth.",
    ),
  )
  .annotate({
    identifier: "TreePatch",
    description:
      "What changed in a JSON value since the copy the client holds: value replaces it, fields edits an object by the fields that changed and the ones removed, and length with items edits a list, where an item at or past the length the client holds is a new item given whole.",
  })

export const AppSocketTaskViewChangeParamsSchema = Schema.Struct({
  rootId: TaskIdSchema,
  seq: NonNegativeInteger,
  tree: Schema.optional(TaskSnapshotSchema),
  patch: Schema.optional(TreePatchSchema),
}).annotate({
  description:
    "One change to a followed root Task's view, numbered by seq from 1 for each follow on a socket: tree, the whole view, when the follow starts or the client must take it again because changes were dropped, and otherwise patch, what changed since the view the client holds, so a change costs what changed and not the size of the tree.",
})
export type AppSocketTaskViewChangeParams =
  typeof AppSocketTaskViewChangeParamsSchema.Type

type JsonRecord = { readonly [key: string]: Schema.Json }

const isJsonRecord = (value: Schema.Json): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isJsonList = (value: Schema.Json): value is ReadonlyArray<Schema.Json> =>
  Array.isArray(value)

const setOwnField = <V>(target: Record<string, V>, key: string, value: V) => {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

export function treePatch(
  before: Schema.Json,
  after: Schema.Json,
): TreePatch | null {
  return diffTree(before, after, 0)
}

function diffTree(
  before: Schema.Json,
  after: Schema.Json,
  depth: number,
): TreePatch | null {
  if (before === after) return null
  if (
    depth < TREE_PATCH_MAX_DEPTH &&
    isJsonList(before) &&
    isJsonList(after) &&
    after.length <= TREE_PATCH_MAX_LIST_LENGTH
  ) {
    const items: Record<string, TreePatch> = {}
    for (const [index, item] of after.entries()) {
      const held = before[index]
      const patch =
        held === undefined ? { value: item } : diffTree(held, item, depth + 1)
      if (patch !== null) items[String(index)] = patch
    }
    return Object.keys(items).length === 0 && before.length === after.length
      ? null
      : { length: after.length, items }
  }
  if (
    depth < TREE_PATCH_MAX_DEPTH &&
    isJsonRecord(before) &&
    isJsonRecord(after)
  ) {
    const fields: Record<string, TreePatch> = {}
    for (const [key, value] of Object.entries(after)) {
      const held = Object.hasOwn(before, key) ? before[key] : undefined
      const patch =
        held === undefined ? { value } : diffTree(held, value, depth + 1)
      if (patch !== null) setOwnField(fields, key, patch)
    }
    const removed = Object.keys(before).filter(
      (key) => !Object.hasOwn(after, key),
    )
    if (Object.keys(fields).length === 0 && removed.length === 0) return null
    return removed.length === 0 ? { fields } : { fields, removed }
  }
  return JSON.stringify(before) === JSON.stringify(after)
    ? null
    : { value: after }
}

export function applyTreePatch(
  held: Schema.Json,
  patch: TreePatch,
  depth = 0,
): Schema.Json {
  if (depth > TREE_PATCH_MAX_DEPTH) {
    throw new RangeError("Tree patch exceeds maximum allowed nesting depth.")
  }
  if ("value" in patch) return patch.value
  if ("fields" in patch) {
    const base: Record<string, Schema.Json> = isJsonRecord(held)
      ? Object.fromEntries(Object.entries(held))
      : {}
    for (const key of patch.removed ?? []) delete base[key]
    for (const [key, field] of Object.entries(patch.fields))
      setOwnField(
        base,
        key,
        applyTreePatch(
          Object.hasOwn(base, key) ? (base[key] ?? null) : null,
          field,
          depth + 1,
        ),
      )
    return base
  }
  if (
    !Number.isSafeInteger(patch.length) ||
    patch.length < 0 ||
    patch.length > TREE_PATCH_MAX_LIST_LENGTH
  ) {
    throw new RangeError("Tree patch list length is out of bounds.")
  }
  const list = isJsonList(held) ? held.slice(0, patch.length) : []
  const next: Array<Schema.Json> = [...list]
  for (const [key, item] of Object.entries(patch.items)) {
    if (!CANONICAL_ARRAY_INDEX.test(key)) {
      throw new RangeError(`Invalid tree patch list index: ${key}`)
    }
    const index = Number(key)
    if (!Number.isSafeInteger(index) || index < 0 || index >= patch.length) {
      throw new RangeError(
        `Tree patch list index ${key} is outside declared length ${patch.length}.`,
      )
    }
    next[index] = applyTreePatch(next[index] ?? null, item, depth + 1)
  }
  return next
}
