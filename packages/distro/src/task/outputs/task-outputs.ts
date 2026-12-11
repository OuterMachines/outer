import { personRef } from "@outer/gate/contracts/context-identity"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import { MODEL_SCHEMA_VERSION } from "@outer/gate/contracts/model"
import {
  type TaskAttemptOutput,
  type TaskAttemptRef,
  type TaskEvidenceRef,
  type TaskOutput,
  type TaskRecord,
  TaskOutputSchema,
} from "@outer/gate/contracts/task"
import type { FleetFactJsonValue } from "@outer/gate/contracts/fleet-fact"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Data, Effect, Option, Schema } from "effect"
import { CONVERSATION_MODEL_CALL } from "#outer/conversation/conversation-kinds"
import { ConversationModelCallSchema } from "#outer/conversation/conversation-values"
import {
  journalEntryEvidenceRef,
  ModelCallResponseSchema,
  restoredConversationOf,
} from "#outer/conversation/conversation-reader"
import { taskRows } from "#outer/execution-core/task-row-schema"
import type { JournalContent } from "#outer/journal/content"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import {
  fetchLazyJournalContent,
  type LazyContentHint,
} from "#outer/lead/lead-sync-signals"
import {
  type JournalEntry,
  journalSpaceScope,
  journalReadableRecordSchemaVersions,
} from "#outer/journal/entry"
import {
  directJournalReads,
  type JournalReads,
} from "#outer/journal/journal-reads"
import {
  journalKindChannel,
  journalScopeCollections,
  journalSnapshotBehind,
  journalSubjectCounts,
} from "#outer/journal/journal-read-cache"
import { readJournalEntries } from "#outer/journal/record-reads"
import { attemptOutputFromFinalMessage } from "#outer/task/invocation/output-stream"
import { TASK_KIND_VERSION } from "#outer/task/persistence/task-admission-author"
import { taskWithAttempts } from "#outer/task/persistence/task-attempts"

const TASK_ATTEMPTED = "task.attempted"

export function taskAttemptedRecordSchemaVersions() {
  return journalReadableRecordSchemaVersions(TASK_ATTEMPTED, TASK_KIND_VERSION)
}

export class TaskOutputReadError extends Data.TaggedError(
  "TaskOutputReadError",
)<{
  readonly taskId: string
  readonly message: string
  readonly cause?: unknown
}> {}

type TaskOutputSource = Pick<
  TaskRecord,
  "taskId" | "identity" | "attempts" | "currentOutputId" | "metadata"
>

export type ListedTaskOutput = {
  readonly output: TaskOutput
  readonly ref: TaskEvidenceRef
}

export type TaskOutputReads = {
  readonly journal: JournalReads
  readonly source: (taskId: string) => Option.Option<TaskRecord | undefined>
}

export const ForkedOutputSchema = Schema.Struct({
  outputId: Schema.String,
  turnId: Schema.String,
  recordedAt: Schema.String,
  sourceTaskId: Schema.String,
  sourceOutputId: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})
export type ForkedOutput = Schema.Schema.Type<typeof ForkedOutputSchema>

const decodeForkedOutput = Schema.decodeUnknownOption(
  Schema.Struct({ forkedOutput: ForkedOutputSchema }),
)

export function forkedOutputOf(metadata: TaskRecord["metadata"]) {
  return Option.getOrUndefined(decodeForkedOutput(metadata))?.forkedOutput
}

function decodeModelCall(value: unknown) {
  return Schema.decodeUnknownOption(ConversationModelCallSchema)(value)
}
function decodeModelCallResponse(value: unknown) {
  return Schema.decodeUnknownOption(ModelCallResponseSchema)(value)
}
const decodeAttempted = Schema.decodeUnknownOption(
  Schema.Struct({
    attemptId: Schema.String,
    ended: Schema.NullOr(Schema.String),
  }),
)
const decodeOutput = Schema.decodeUnknownEffect(TaskOutputSchema)

const listedOutputs = new WeakMap<
  TaskAttemptRef,
  {
    readonly listing: TaskAttemptOutput
    readonly taskId: string
    readonly entryId: string
    readonly bodyValue: FleetFactJsonValue | undefined
    readonly collections: string
    readonly shown: Map<string, ListedTaskOutput>
  }
>()

const attemptedEntries = new WeakMap<
  JournalEntry,
  ReturnType<typeof decodeAttempted>
>()

function attemptedOf(entry: JournalEntry) {
  const known = attemptedEntries.get(entry)
  if (known !== undefined) return known
  const decoded = decodeAttempted(entry.value)
  attemptedEntries.set(entry, decoded)
  return decoded
}

function unreadable(taskId: string, message: string) {
  return (cause: unknown) => new TaskOutputReadError({ taskId, message, cause })
}

export function taskOutputIds(task: Pick<TaskRecord, "attempts" | "metadata">) {
  const forked = forkedOutputOf(task.metadata)
  return [
    ...(restoredConversationOf(task.metadata)?.outputs ?? []).map(
      (output) => output.outputId,
    ),
    ...[
      ...(forked === undefined ? [] : [forked]),
      ...task.attempts.flatMap((attempt) =>
        attempt.output === undefined ? [] : [attempt.output],
      ),
    ]
      .toSorted((left, right) =>
        left.recordedAt.localeCompare(right.recordedAt),
      )
      .map((output) => output.outputId),
  ]
}

export function producingAttemptOf(
  task: Pick<TaskRecord, "attempts">,
  outputId: string,
) {
  return task.attempts.find((attempt) => attempt.output?.outputId === outputId)
}

const modelCallBodies = new WeakMap<
  JournalEntry,
  { readonly response: unknown; readonly body: string | undefined }
>()

function modelCallBody(input: {
  readonly journal: JournalReads
  readonly entryId: string
}) {
  return Effect.gen(function* () {
    const entry = yield* input.journal.entry(input.entryId)
    if (entry === null || entry.kind !== CONVERSATION_MODEL_CALL)
      return undefined
    const digest = entry.content[0]
    if (digest === undefined) return undefined
    const stored = (yield* input.journal.content([digest])).get(digest)
    const known = modelCallBodies.get(entry)
    if (
      known !== undefined &&
      stored !== undefined &&
      known.response === stored
    )
      return known.body
    const value = decodeModelCall(entry.value)
    if (Option.isNone(value)) return undefined
    const response = decodeModelCallResponse(stored)
    if (Option.isNone(response)) return undefined
    const body = attemptOutputFromFinalMessage({
      schemaVersion: MODEL_SCHEMA_VERSION,
      content: response.value.content,
      toolCalls: response.value.toolCalls,
      stopReason: response.value.stopReason,
      usage: value.value.usage,
    })?.body
    if (stored !== undefined)
      modelCallBodies.set(entry, { response: stored, body })
    return body
  })
}

function attemptOutputBody(input: {
  readonly journal: JournalReads
  readonly attempt: Pick<TaskAttemptRef, "settlement">
  readonly listing: TaskAttemptOutput
  readonly bodies: JournalContent
}) {
  if (input.listing.bodyRef !== undefined)
    return Effect.succeed(
      Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.String)(
          input.bodies.get(input.listing.bodyRef),
        ),
      ),
    )
  if (input.listing.bodyEntryRef !== undefined)
    return modelCallBody({
      journal: input.journal,
      entryId: input.listing.bodyEntryRef,
    })
  return Effect.succeed(
    input.attempt.settlement?.programBody ??
      input.attempt.settlement?.terminalOutcome?.summary ??
      undefined,
  )
}

type AttemptEntry = { readonly entryId: string; readonly ended: boolean }

type KeptAttemptEntries = {
  readonly incarnation: number
  readonly appends: number
  readonly rolledBack: number
  readonly collections: string
  readonly last: string | undefined
  readonly latest: ReadonlyMap<string, AttemptEntry>
}

const ATTEMPT_ENTRIES_KEPT = 256

const keptAttemptEntries = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  Map<string, KeptAttemptEntries>
>()

function latestAttemptEntries(
  entries: ReadonlyArray<JournalEntry>,
  earlier: ReadonlyMap<string, AttemptEntry> = new Map(),
) {
  const latest = new Map(earlier)
  for (const entry of entries) {
    const value = attemptedOf(entry)
    if (Option.isNone(value)) continue
    const ended = value.value.ended !== null
    if (ended || latest.get(value.value.attemptId)?.ended !== true)
      latest.set(value.value.attemptId, { entryId: entry.entryId, ended })
  }
  return latest
}

function attemptEntryIds(input: {
  readonly journal: JournalReads
  readonly spaceId: string
  readonly taskId: string
}) {
  return input.journal
    .entries({
      scope: journalSpaceScope(input.spaceId),
      groups: ["conversation"],
      subject: input.taskId,
      recordSchemaVersions: taskAttemptedRecordSchemaVersions(),
    })
    .pipe(Effect.map((entries) => latestAttemptEntries(entries)))
}

function keptAttemptEntryIds(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const recordSchemaVersions = taskAttemptedRecordSchemaVersions()
    const counts = journalSubjectCounts(
      input.database,
      "space",
      input.spaceId,
      journalKindChannel(input.taskId, recordSchemaVersions) ?? input.taskId,
    )
    const collections = journalScopeCollections(
      input.database,
      "space",
      input.spaceId,
    )
    const behind = yield* journalSnapshotBehind(input.database)
    const reads =
      keptAttemptEntries.get(input.database.db) ??
      new Map<string, KeptAttemptEntries>()
    keptAttemptEntries.set(input.database.db, reads)
    const key = JSON.stringify([input.spaceId, input.taskId])
    const held = behind ? undefined : reads.get(key)
    const entriesAfter = (afterEntryId: string | undefined) =>
      readJournalEntries({
        database: input.database,
        scope: journalSpaceScope(input.spaceId),
        groups: ["conversation"],
        subject: input.taskId,
        recordSchemaVersions,
        afterEntryId,
      })
    const usable =
      held !== undefined &&
      held.incarnation === counts.incarnation &&
      held.rolledBack === counts.rolledBack &&
      held.appends <= counts.appends &&
      held.collections === collections
    const value = !usable
      ? yield* entriesAfter(undefined).pipe(
          Effect.map((entries) => ({
            last: entries.at(-1)?.entryId,
            latest: latestAttemptEntries(entries),
          })),
        )
      : held.appends === counts.appends
        ? held
        : yield* entriesAfter(held.last).pipe(
            Effect.map((entries) => ({
              last: entries.at(-1)?.entryId ?? held.last,
              latest:
                entries.length === 0
                  ? held.latest
                  : latestAttemptEntries(entries, held.latest),
            })),
          )
    if (!behind && !counts.unsettled) {
      reads.delete(key)
      reads.set(key, {
        incarnation: counts.incarnation,
        appends: counts.appends,
        rolledBack: counts.rolledBack,
        collections,
        last: value.last,
        latest: value.latest,
      })
      if (reads.size > ATTEMPT_ENTRIES_KEPT) {
        const oldest = reads.keys().next()
        if (oldest.done !== true) reads.delete(oldest.value)
      }
    }
    return value.latest
  })
}

function statusOf(task: TaskOutputSource, outputId: string) {
  return outputId === task.currentOutputId
    ? ("current" as const)
    : ("superseded" as const)
}

function readStoredTask(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.gen(function* () {
    const row = yield* database.db
      .select()
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
    if (row === undefined) return undefined
    return yield* taskWithAttempts({
      database,
      task: yield* storedTaskOfRow(database, row),
    })
  })
}

function listOutputs(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: TaskOutputSource
  readonly seen: ReadonlySet<string>
  readonly reads?: TaskOutputReads | undefined
  readonly only?: ReadonlySet<string> | undefined
}): Effect.Effect<ReadonlyArray<ListedTaskOutput>, TaskOutputReadError> {
  return Effect.gen(function* () {
    if (input.only !== undefined && input.only.size === 0) return []
    const { task, database } = input
    const wanted = (outputId: string) =>
      input.only === undefined || input.only.has(outputId)
    const journal = input.reads?.journal ?? directJournalReads(database)
    const listed: Array<ListedTaskOutput> = []
    const outputs = task.attempts.flatMap((attempt) =>
      attempt.output === undefined || !wanted(attempt.output.outputId)
        ? []
        : [{ attempt, listing: attempt.output }],
    )
    const bodies = yield* journal.content(
      outputs.flatMap(({ listing }) =>
        listing.bodyRef === undefined ? [] : [listing.bodyRef],
      ),
    )
    let entries: ReadonlyMap<string, { readonly entryId: string }> | undefined
    const collections = journalScopeCollections(
      database,
      "space",
      task.identity.spaceId,
    )
    for (const { attempt, listing } of outputs) {
      if (listing.bodyEntryRef === undefined && entries === undefined)
        entries =
          input.reads === undefined
            ? yield* keptAttemptEntryIds({
                database,
                spaceId: task.identity.spaceId,
                taskId: task.taskId,
              })
            : yield* attemptEntryIds({
                journal,
                spaceId: task.identity.spaceId,
                taskId: task.taskId,
              })
      const entryId =
        listing.bodyEntryRef ?? entries?.get(attempt.attemptId)?.entryId
      if (entryId === undefined) continue
      const status = statusOf(task, listing.outputId)
      const bodyValue =
        listing.bodyRef === undefined ? undefined : bodies.get(listing.bodyRef)
      const known = listedOutputs.get(attempt)
      const same =
        known !== undefined &&
        known.listing === listing &&
        known.taskId === task.taskId &&
        known.entryId === entryId &&
        known.bodyValue === bodyValue &&
        known.collections === collections
      const shownBefore = same ? known.shown.get(status) : undefined
      if (shownBefore !== undefined) {
        listed.push(shownBefore)
        continue
      }
      const body = yield* attemptOutputBody({
        journal,
        attempt,
        listing,
        bodies,
      })
      const { bodyEntryRef: _bodyEntryRef, ...held } = listing
      const shown: ListedTaskOutput = {
        output: yield* decodeOutput({
          ...held,
          taskId: task.taskId,
          attemptId: attempt.attemptId,
          status,
          ...(body === undefined ? {} : { body }),
        }),
        ref: journalEntryEvidenceRef({ taskId: task.taskId, entryId }),
      }
      const kept = same ? known.shown : new Map<string, ListedTaskOutput>()
      kept.set(status, shown)
      listedOutputs.set(attempt, {
        listing,
        taskId: task.taskId,
        entryId,
        bodyValue,
        collections,
        shown: kept,
      })
      listed.push(shown)
    }
    const sourceOutputs = (sourceTaskId: string) =>
      Effect.gen(function* () {
        if (input.seen.has(sourceTaskId)) return []
        const held = input.reads?.source(sourceTaskId) ?? Option.none()
        const source = Option.isSome(held)
          ? held.value
          : yield* readStoredTask(database, sourceTaskId)
        if (source === undefined) return []
        return yield* listOutputs({
          database,
          task: source,
          seen: new Set([...input.seen, sourceTaskId]),
          reads: input.reads,
        })
      })
    const restored = restoredConversationOf(task.metadata)
    const restoredOutputs = (restored?.outputs ?? []).filter((item) =>
      wanted(item.outputId),
    )
    if (restored !== undefined && restoredOutputs.length > 0) {
      const parents = yield* sourceOutputs(restored.parentTaskId)
      for (const item of restoredOutputs) {
        const parent = parents.find(
          (candidate) => candidate.output.outputId === item.parentOutputId,
        )
        if (parent === undefined) continue
        listed.push({
          output: yield* decodeOutput({
            ...parent.output,
            outputId: item.outputId,
            taskId: task.taskId,
            turnId: item.turnId,
            status: statusOf(task, item.outputId),
            metadata: {
              ...parent.output.metadata,
              parentTaskId: restored.parentTaskId,
              rewindId: restored.rewindId,
              parentOutputId: item.parentOutputId,
            },
          }),
          ref: { ...parent.ref, taskId: task.taskId },
        })
      }
    }
    const forked = forkedOutputOf(task.metadata)
    if (forked !== undefined && wanted(forked.outputId)) {
      const source = (yield* sourceOutputs(forked.sourceTaskId)).find(
        (candidate) => candidate.output.outputId === forked.sourceOutputId,
      )
      if (source !== undefined) {
        const { attemptId: _attemptId, ...copied } = source.output
        listed.push({
          output: yield* decodeOutput({
            ...copied,
            outputId: forked.outputId,
            taskId: task.taskId,
            turnId: forked.turnId,
            status: statusOf(task, forked.outputId),
            recordedAt: forked.recordedAt,
            metadata: { ...source.output.metadata, ...forked.metadata },
          }),
          ref: { ...source.ref, taskId: task.taskId },
        })
      }
    }
    return listed.sort((left, right) =>
      left.output.recordedAt.localeCompare(right.output.recordedAt),
    )
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskOutputReadError
        ? cause
        : new TaskOutputReadError({
            taskId: input.task.taskId,
            message: "The Task's outputs are unreadable.",
            cause,
          }),
    ),
  )
}

export function readTaskOutputs(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: TaskOutputSource
  readonly reads?: TaskOutputReads | undefined
  readonly only?: ReadonlySet<string> | undefined
}): Effect.Effect<ReadonlyArray<ListedTaskOutput>, TaskOutputReadError> {
  return listOutputs({
    database: input.database,
    task: input.task,
    seen: new Set([input.task.taskId]),
    reads: input.reads,
    only: input.only,
  })
}

// A snapshotted Task can name an output whose bytes were deferred at join.
// Fetch only the actual current body after the read transaction has ended.
export function hydrateCurrentOutput(
  database: SqliteGatewayDatabaseService,
  outputs: ReadonlyArray<ListedTaskOutput>,
  task?: Pick<TaskRecord, "taskId" | "identity">,
) {
  const current = outputs.find(({ output }) => output.status === "current")
  const digest = current?.output.bodyRef
  if (
    current === undefined ||
    digest === undefined ||
    current.output.body !== undefined
  )
    return Effect.succeed(outputs)
  return Effect.gen(function* () {
    if (Option.isSome(yield* SqliteTransactionContext)) return outputs
    const hints: ReadonlyMap<string, LazyContentHint> | undefined =
      task === undefined
        ? undefined
        : new Map([
            [
              digest,
              {
                owner: leadOwnerId(personRef(task.identity.personId)),
                scope: journalSpaceScope(task.identity.spaceId),
                subject: task.taskId,
              },
            ],
          ])
    const body = (yield* fetchLazyJournalContent(
      database,
      [digest],
      hints,
    )).get(digest)
    if (typeof body !== "string") return outputs
    const hydrated = Schema.decodeUnknownOption(TaskOutputSchema)({
      ...current.output,
      body,
    })
    if (Option.isNone(hydrated)) return outputs
    return outputs.map((listed) =>
      listed === current ? { ...listed, output: hydrated.value } : listed,
    )
  })
}

export function newestTaskOutputIds(
  task: Pick<TaskRecord, "attempts" | "metadata" | "currentOutputId">,
  newest: number,
): ReadonlySet<string> {
  if (newest === 0) return new Set()
  const outputIds = taskOutputIds(task)
  return new Set([
    ...outputIds.slice(Math.max(0, outputIds.length - newest)),
    ...(task.currentOutputId === null ? [] : [task.currentOutputId]),
  ])
}

export function taskOutputPage(input: {
  readonly task: Pick<TaskRecord, "attempts" | "metadata">
  readonly before: string | undefined
  readonly limit: number
}) {
  const outputIds = taskOutputIds(input.task)
  const end =
    input.before === undefined
      ? outputIds.length
      : outputIds.indexOf(input.before)
  if (end < 0) return undefined
  const start = Math.max(0, end - input.limit)
  return {
    outputIds: new Set(outputIds.slice(start, end)),
    outputCount: outputIds.length,
    earlier: start > 0 ? outputIds[start] : undefined,
  }
}

export function readTaskOutputsOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}) {
  return readStoredTask(input.database, input.taskId).pipe(
    Effect.mapError(
      unreadable(input.taskId, "The Task's record is unreadable."),
    ),
    Effect.flatMap((stored) =>
      stored === undefined
        ? Effect.succeed<ReadonlyArray<ListedTaskOutput>>([])
        : readTaskOutputs({ database: input.database, task: stored }).pipe(
            Effect.flatMap((outputs) =>
              hydrateCurrentOutput(input.database, outputs, stored),
            ),
          ),
    ),
  )
}

export function currentTaskOutput(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: TaskOutputSource &
    Pick<TaskRecord, "currentRevision" | "settlement">
}) {
  const outputId =
    input.task.settlement === null
      ? (input.task.currentRevision?.outputId ?? input.task.currentOutputId)
      : input.task.currentOutputId
  if (outputId === null || outputId === undefined)
    return Effect.succeed<ListedTaskOutput | undefined>(undefined)
  return readTaskOutputs(input).pipe(
    Effect.map((outputs) =>
      outputs.find((listed) => listed.output.outputId === outputId),
    ),
  )
}
