import { sha256 } from "@noble/hashes/sha2.js"
import { utf8ToBytes } from "@noble/hashes/utils.js"
import { Option, Schema, type Types } from "effect"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import {
  SpaceThreadGroupConversationSchema,
  SpaceThreadRowSchema,
  SpaceThreadTaskFactsSchema,
  SpaceThreadTaskIndexSchema,
  SpaceThreadWindowedSchema,
  type SpaceThreadGroupConversation,
  type SpaceThreadRow,
  type SpaceThreadTaskFacts,
  type SpaceThreadTaskIndex,
  type SpaceThreadWindowed,
} from "@outer/gate/contracts/space-thread"
import {
  SpaceViewTaskSchema,
  type SpaceViewRowMove,
  type SpaceViewTask,
} from "@outer/gate/contracts/runtime-rpc"
import { SpaceMessageProjectionSchema } from "@outer/gate/contracts/space-messages"
import {
  SpaceListResultSchema,
  SpacePersonalTreeResultSchema,
} from "@outer/gate/contracts/spaces"
import {
  TaskAttemptWaitingSchema,
  TaskAwaySchema,
  TaskContentProjectionSchema,
  TaskLineageRefSchema,
  TaskStatusSchema,
} from "@outer/gate/contracts/task"
import {
  TaskEvidenceRefSchema,
  TaskRefSchema,
} from "@outer/gate/contracts/task-refs"
import {
  TaskTranscriptSchema,
  type TaskTranscript,
} from "@outer/gate/contracts/task-transcript"
import * as Base64Url from "effect/encoding/Base64Url"

const SpaceViewOutcomeSourceSchema = Schema.Struct({
  kind: GatewayNonEmptyStringSchema,
  summary: Schema.String,
  recordedAt: GatewayNonEmptyStringSchema,
})

const SpaceViewAttemptSourceSchema = Schema.Struct({
  phase: Schema.optional(Schema.String),
  waiting: Schema.optional(
    Schema.Struct({
      reason: TaskAttemptWaitingSchema.fields.reason,
      statement: Schema.optional(TaskAttemptWaitingSchema.fields.statement),
    }),
  ),
  place: Schema.optional(
    Schema.Struct({
      placeId: GatewayNonEmptyStringSchema,
      host: Schema.optional(ComputerIdentityRefSchema),
    }),
  ),
  placeHost: Schema.optional(ComputerIdentityRefSchema),
  settlement: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        terminalOutcome: Schema.optional(
          Schema.NullOr(SpaceViewOutcomeSourceSchema),
        ),
      }),
    ),
  ),
})

export const SpaceViewTaskSourceSchema = Schema.Struct({
  taskId: GatewayNonEmptyStringSchema,
  shortId: GatewayNonEmptyStringSchema,
  title: Schema.optional(Schema.String),
  status: TaskStatusSchema,
  statusLine: Schema.optional(Schema.String),
  waitingOn: Schema.optional(Schema.Array(GatewayNonEmptyStringSchema)),
  away: Schema.optional(TaskAwaySchema),
  external: Schema.optional(
    Schema.Struct({
      kind: GatewayNonEmptyStringSchema,
      at: Schema.optional(Schema.NullOr(Schema.String)),
      requestId: Schema.optional(GatewayNonEmptyStringSchema),
    }),
  ),
  standing: Schema.optional(Schema.Boolean),
  triggers: Schema.optional(
    Schema.Array(
      Schema.Struct({
        key: Schema.String,
        label: Schema.optional(Schema.String),
        nextAt: Schema.optional(Schema.NullOr(Schema.String)),
        expiresAt: Schema.optional(Schema.String),
        source: Schema.Struct({ kind: Schema.String }),
      }),
    ),
  ),
  attempts: Schema.Array(SpaceViewAttemptSourceSchema),
  settlement: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        externalResult: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              kind: GatewayNonEmptyStringSchema,
              outcome: Schema.optional(Schema.String),
            }),
          ),
        ),
      }),
    ),
  ),
  createdAt: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
  lineage: Schema.optional(Schema.Array(TaskLineageRefSchema)),
  rootRef: TaskRefSchema,
  spaceRef: Schema.Struct({ spaceId: GatewayNonEmptyStringSchema }),
  evidenceRefs: Schema.Array(
    Schema.Struct({ kind: Schema.String, evidenceId: Schema.String }),
  ),
  dependsOn: Schema.Array(
    Schema.Struct({ taskId: GatewayNonEmptyStringSchema }),
  ),
  executor: Schema.optional(
    Schema.Struct({
      kind: GatewayNonEmptyStringSchema,
      plugin: Schema.optional(GatewayNonEmptyStringSchema),
      person: Schema.optional(
        Schema.Struct({ contextIdentityId: GatewayNonEmptyStringSchema }),
      ),
    }),
  ),
  declaration: Schema.optional(
    Schema.Struct({ plugin: Schema.optional(GatewayNonEmptyStringSchema) }),
  ),
  content: Schema.Struct({
    messages: Schema.optional(Schema.Array(SpaceMessageProjectionSchema)),
  }),
}).annotate({
  description:
    "The parts of a Task's view that its Space view record is made from, as task.get and the Space view both read them.",
})
export type SpaceViewTaskSource = typeof SpaceViewTaskSourceSchema.Type

export const TaskSpaceViewSchema = Schema.Struct({
  ...SpaceViewTaskSourceSchema.fields,
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  content: TaskContentProjectionSchema,
}).annotate({
  identifier: "TaskSpaceView",
  description:
    "The parts of a Task's view that a Space view reads, as task.get answers them: the parts its Space view record is made from and its content.",
})

type SpaceViewOutcomeSource = typeof SpaceViewOutcomeSourceSchema.Type
type SpaceViewAttemptSource = typeof SpaceViewAttemptSourceSchema.Type

const outcomeOf = (
  outcome: SpaceViewOutcomeSource | null | undefined,
): SpaceViewTask["lastOutcome"] =>
  outcome === undefined || outcome === null
    ? undefined
    : {
        kind: outcome.kind,
        summary: outcome.summary,
        recordedAt: outcome.recordedAt,
      }

const endedOutcome = (attempt: SpaceViewAttemptSource) =>
  attempt.settlement?.terminalOutcome

const executorOf = (
  executor: NonNullable<SpaceViewTaskSource["executor"]>,
): NonNullable<SpaceViewTask["executor"]> => {
  const shown: Types.Mutable<NonNullable<SpaceViewTask["executor"]>> = {
    kind: executor.kind,
  }
  if (executor.plugin !== undefined) shown.plugin = executor.plugin
  if (executor.person !== undefined)
    shown.person = { contextIdentityId: executor.person.contextIdentityId }
  return shown
}

const placeOf = (
  place: NonNullable<SpaceViewAttemptSource["place"]>,
  placeHost: SpaceViewAttemptSource["placeHost"],
): NonNullable<NonNullable<SpaceViewTask["attempt"]>["place"]> => {
  const host = placeHost ?? place.host
  return host === undefined
    ? { placeId: place.placeId }
    : {
        placeId: place.placeId,
        host: { computerId: host.computerId },
      }
}

const attemptOf = (
  attempt: SpaceViewAttemptSource,
): NonNullable<SpaceViewTask["attempt"]> => ({
  phase: attempt.phase,
  waiting:
    attempt.waiting === undefined
      ? undefined
      : attempt.waiting.statement === undefined
        ? { reason: attempt.waiting.reason }
        : {
            reason: attempt.waiting.reason,
            statement: attempt.waiting.statement,
          },
  place:
    attempt.place === undefined
      ? undefined
      : placeOf(attempt.place, attempt.placeHost),
  outcome: outcomeOf(endedOutcome(attempt)),
})

export const spaceViewTaskExpired = (
  view: Pick<SpaceViewTaskSource, "settlement">,
) =>
  view.settlement?.externalResult?.kind === "request" &&
  view.settlement.externalResult.outcome === "expired"

export const spaceViewTaskOf = (view: SpaceViewTaskSource): SpaceViewTask => {
  const latest = view.attempts.at(-1)
  const ended = view.attempts.reduce<SpaceViewAttemptSource | undefined>(
    (found, attempt) =>
      endedOutcome(attempt) === undefined || endedOutcome(attempt) === null
        ? found
        : attempt,
    undefined,
  )
  return {
    taskId: view.taskId,
    shortId: view.shortId,
    title: view.title,
    status: view.status,
    statusLine: view.statusLine,
    waitingOn: view.waitingOn,
    away: view.away,
    requestId:
      view.external?.kind === "request" ? view.external.requestId : undefined,
    standing: view.standing,
    triggers: view.triggers?.map((trigger) => ({
      key: trigger.key,
      label: trigger.label,
      nextAt: trigger.nextAt,
      expiresAt: trigger.expiresAt,
      source: { kind: trigger.source.kind },
    })),
    attempt: latest === undefined ? undefined : attemptOf(latest),
    lastOutcome:
      ended === undefined ? undefined : outcomeOf(endedOutcome(ended)),
    attempted: view.attempts.length > 0,
    expired: spaceViewTaskExpired(view) ? true : undefined,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
    lineage: view.lineage,
    rootRef: view.rootRef,
    spaceRef: { spaceId: view.spaceRef.spaceId },
    receipts: view.evidenceRefs.flatMap((ref) =>
      ref.kind === "receipt" ? [ref.evidenceId] : [],
    ),
    dependsOn: view.dependsOn.map((dependency) => ({
      taskId: dependency.taskId,
    })),
    executor:
      view.executor === undefined ? undefined : executorOf(view.executor),
    declaration:
      view.declaration === undefined
        ? undefined
        : { plugin: view.declaration.plugin },
    messages: view.content.messages ?? [],
  }
}

export const spaceViewRowOf = (row: SpaceThreadRow): SpaceThreadRow => {
  const newest = row.evidenceRefs.at(-1)
  return {
    ...row,
    evidenceRefs: newest === undefined ? row.evidenceRefs : [newest],
    authoringAddressRef:
      row.reply.kind === "none" ? null : row.authoringAddressRef,
  }
}

export const spaceViewHeldOrder = (
  held: ReadonlyArray<string>,
  removed: ReadonlyArray<string>,
  changed: ReadonlyArray<string>,
) => {
  const gone = new Set(removed)
  const known = new Set(held)
  return [
    ...held.filter((rowId) => !gone.has(rowId)),
    ...changed.filter((rowId) => !known.has(rowId)),
  ]
}

export const spaceViewRowMoves = (
  from: ReadonlyArray<string>,
  to: ReadonlyArray<string>,
): ReadonlyArray<SpaceViewRowMove> => {
  const position = new Map(from.map((rowId, index) => [rowId, index] as const))
  const tails: Array<number> = []
  const tailIndex: Array<number> = []
  const previous = to.map(() => -1)
  to.forEach((rowId, index) => {
    const at = position.get(rowId) ?? -1
    const reach = tails.findIndex((tail) => tail >= at)
    const length = reach === -1 ? tails.length : reach
    tails[length] = at
    tailIndex[length] = index
    previous[index] = length === 0 ? -1 : (tailIndex[length - 1] ?? -1)
  })
  const staying = new Set<number>()
  for (
    let index = tailIndex[tails.length - 1] ?? -1;
    index !== -1;
    index = previous[index] ?? -1
  )
    staying.add(index)
  return to.flatMap((rowId, index) =>
    staying.has(index) ? [] : [{ rowId, after: to[index - 1] ?? null }],
  )
}

export const spaceViewMovedOrder = (
  order: ReadonlyArray<string>,
  moves: ReadonlyArray<SpaceViewRowMove>,
) =>
  moves.reduce((current, move) => {
    const without = current.filter((rowId) => rowId !== move.rowId)
    const at = move.after === null ? 0 : without.indexOf(move.after) + 1
    return [...without.slice(0, at), move.rowId, ...without.slice(at)]
  }, order)

const unencodedDigestPrefix = "unencoded:"

const nativeSha256Bytes = (text: string): Uint8Array => {
  if (typeof Bun !== "undefined" && typeof Bun.CryptoHasher === "function") {
    const hasher = new Bun.CryptoHasher("sha256")
    hasher.update(text)
    return hasher.digest()
  }
  return sha256(utf8ToBytes(text))
}

const digestOfText = (text: string) =>
  Base64Url.encode(nativeSha256Bytes(text).subarray(0, 16))

const makeDigest = <A, I>(schema: Schema.Codec<A, I>) => {
  const encode = Schema.encodeOption(schema)
  return (value: A): string =>
    Option.match(encode(value), {
      onNone: () =>
        `${unencodedDigestPrefix}${digestOfText(JSON.stringify(value))}`,
      onSome: (encoded) => digestOfText(JSON.stringify(encoded)),
    })
}

const ThreadSummarySchema = Schema.Struct({
  anchor: TaskTranscriptSchema.fields.anchor,
  tasks: TaskTranscriptSchema.fields.tasks,
  resolved: TaskTranscriptSchema.fields.resolved,
  threads: TaskTranscriptSchema.fields.threads,
})

const GroupHeldSchema = Schema.NullOr(SpaceThreadGroupConversationSchema)
const IndexHeldSchema = Schema.NullOr(SpaceThreadTaskIndexSchema)
const WindowHeldSchema = Schema.NullOr(SpaceThreadWindowedSchema)

const digestSpaceViewTask = makeDigest(SpaceViewTaskSchema)
const digestTaskContentProjection = makeDigest(TaskContentProjectionSchema)
const digestSpaceThreadRow = makeDigest(SpaceThreadRowSchema)
const digestGroupHeld = makeDigest(GroupHeldSchema)
const digestSpaceThreadTaskFacts = makeDigest(SpaceThreadTaskFactsSchema)
const digestIndexHeld = makeDigest(IndexHeldSchema)
const digestWindowHeld = makeDigest(WindowHeldSchema)
const digestThreadSummary = makeDigest(ThreadSummarySchema)
const digestSpaceList = makeDigest(SpaceListResultSchema)
const decodeSpacePersonalTree = Schema.decodeUnknownOption(
  SpacePersonalTreeResultSchema,
)

export const spaceViewRecordDigest = (record: SpaceViewTask) =>
  digestSpaceViewTask({ ...record, content: undefined })

export const spaceViewContentDigest = (
  content: typeof TaskContentProjectionSchema.Type,
) => digestTaskContentProjection(content)

export const spaceViewRowDigest = (row: SpaceThreadRow) =>
  digestSpaceThreadRow(spaceViewRowOf(row))

export const spaceViewGroupDigest = (
  group: SpaceThreadGroupConversation | undefined,
) => digestGroupHeld(group ?? null)

export const spaceViewStartedDigest = (facts: SpaceThreadTaskFacts) =>
  digestSpaceThreadTaskFacts(facts)

export const spaceViewIndexDigest = (index: SpaceThreadTaskIndex | undefined) =>
  digestIndexHeld(index ?? null)

export const spaceViewWindowDigest = (
  window: SpaceThreadWindowed | undefined,
) => digestWindowHeld(window ?? null)

export const spaceViewThreadSummaryDigest = (transcript: TaskTranscript) =>
  digestThreadSummary({
    anchor: transcript.anchor,
    tasks: transcript.tasks,
    resolved: transcript.resolved,
    threads: transcript.threads,
  })

const treeDigest = (tree: typeof SpacePersonalTreeResultSchema.Type) =>
  Option.match(decodeSpacePersonalTree(tree), {
    onNone: () =>
      `${unencodedDigestPrefix}${digestOfText(JSON.stringify(tree))}`,
    onSome: (decoded) => digestOfText(JSON.stringify(decoded)),
  })

export const spaceViewCatalogDigest = (
  spaces: typeof SpaceListResultSchema.Type,
  tree: typeof SpacePersonalTreeResultSchema.Type,
) => digestOfText(JSON.stringify([digestSpaceList(spaces), treeDigest(tree)]))
