import { PhysicalExecutionReceiptSchema } from "@outer/gate/contracts/execution-host"
import { journalDisclosureRestriction } from "@outer/gate/contracts/journal"
import {
  DeclaredJobRequestSchema,
  DeclaredJobReceiptSchema,
} from "@outer/gate/contracts/space-resources"
import {
  JobCommandResultSchema,
  JobFileAccessSchema,
} from "@outer/gate/contracts/space-resources/job-peer"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { readJournalContent } from "#outer/journal/content"
import {
  journalPersistence,
  journalRefusal,
  JournalRefusal,
  type JournalEntry,
} from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import {
  markJobStop,
  forgetJobIndex,
  jobLookup,
  originalJob,
  rememberJob,
  recordJobReceipt,
} from "#outer/execution-host/declared-job-store"

export const JOB_STARTED = "task.job.started"
export const JOB_STOP_REQUESTED = "task.job.stop_requested"
export const JOB_RECEIPT = "task.job.receipt"

const key = {
  receiptId: DeclaredJobReceiptSchema.fields.receiptId,
  requestDigest: DeclaredJobReceiptSchema.fields.requestDigest,
  attemptId: Schema.NonEmptyString,
}
export const JobStartValue = Schema.Struct(key)
export const JobStopValue = Schema.Struct({
  ...key,
  startEntry: Schema.NonEmptyString,
})
export const JobReceiptValue = Schema.Struct({
  ...key,
  startEntry: Schema.NonEmptyString,
  revision: DeclaredJobReceiptSchema.fields.revision,
})
export const JobStartContent = Schema.Struct({
  programExecutionId: Schema.optionalKey(Schema.NonEmptyString),
  request: DeclaredJobRequestSchema,
  access: JobFileAccessSchema,
})
export const JobReceiptContent = Schema.Struct({
  receipt: DeclaredJobReceiptSchema,
  physical: Schema.NullOr(PhysicalExecutionReceiptSchema),
  result: Schema.NullOr(JobCommandResultSchema),
})

const refuse = () =>
  journalRefusal(
    "invalid_entry",
    "A job must match the original Task, Attempt, operation and worker receipt.",
  )
const restricted = (entry: JournalEntry) =>
  journalDisclosureRestriction(entry.disclosure).length !== 0

function readBody<T, E>(
  database: SqliteGatewayDatabaseService,
  entry: JournalEntry,
  schema: Schema.Codec<T, E>,
) {
  return Effect.gen(function* () {
    const address = entry.content[0]
    if (!address) return yield* Effect.fail(refuse())
    const body = (yield* readJournalContent({
      database,
      digests: [address],
    })).get(address)
    if (body === undefined)
      return yield* Effect.fail(
        journalRefusal(
          "content_missing",
          "The computer still needs this Task job’s private content.",
        ),
      )
    return yield* Schema.decodeUnknownEffect(schema, {
      onExcessProperty: "error",
    })(body).pipe(Effect.mapError(refuse))
  })
}

const taskJob = {
  group: "conversation",
  scope: "space",
  version: 1,
  streams: ["task"],
  disclosure: "private",
  replayContent: (entry: JournalEntry) =>
    restricted(entry) ? [] : entry.content,
  validate: ({ entry }: { entry: JournalEntry }) =>
    entry.content.length === (entry.kind === JOB_STOP_REQUESTED ? 0 : 1) &&
    entry.changes.length === 0 &&
    entry.author.kind === "runtime" &&
    entry.author.for.kind === "context_identity"
      ? Effect.void
      : Effect.fail(refuse()),
} as const

export const taskJobStarted = defineJournalKind({
  ...taskJob,
  kind: JOB_STARTED,
  schema: JobStartValue,
  consumer:
    "The Task holder can find a command by operation or receipt without launching it again.",
  continuity: {
    reader: "seat-successor",
    why: "The next holder knows the original operation and worker even if the previous holder lost the reply.",
  },
  summary: () => "Started a compute job.",
  fold: ({ database, entry, value }) =>
    Effect.gen(function* () {
      if (restricted(entry)) return yield* Effect.void
      if (
        entry.scope.kind !== "space" ||
        entry.author.kind !== "runtime" ||
        entry.author.for.kind !== "context_identity"
      )
        return yield* Effect.fail(refuse())
      const { request, access } = yield* readBody(
        database,
        entry,
        JobStartContent,
      )
      const lookup = jobLookup(request)
      if (
        request.spaceId !== entry.scope.space.spaceId ||
        request.attempt.operationRef.taskId !== entry.subject ||
        request.attempt.operationRef.attemptId !== value.attemptId ||
        lookup.receiptId !== value.receiptId ||
        lookup.requestDigest !== value.requestDigest
      )
        return yield* Effect.fail(refuse())
      yield* rememberJob({
        side: "holder",
        startEntry: entry.entryId,
        startedAt: Date.parse(entry.authoredAt),
        actorId: entry.author.for.contextIdentityId,
        request,
        access,
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError(refuse),
      )
      return yield* announceTaskCommit(database, entry.subject)
    }),
  resetFold: (database) =>
    forgetJobIndex().pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.mapError(
        journalPersistence("The Task job index could not be reset."),
      ),
    ),
})

export const taskJobStopRequested = defineJournalKind({
  ...taskJob,
  kind: JOB_STOP_REQUESTED,
  schema: JobStopValue,
  consumer:
    "The Task holder retries a requested stop until the worker confirms its outcome.",
  continuity: {
    reader: "seat-successor",
    why: "An unconfirmed stop follows the original job when a different computer holds the Task.",
  },
  summary: () => "Requested a compute job stop.",
  fold: ({ database, entry, value }) =>
    Effect.gen(function* () {
      if (restricted(entry)) return yield* Effect.void
      if (
        entry.scope.kind !== "space" ||
        entry.author.kind !== "runtime" ||
        entry.author.for.kind !== "context_identity"
      )
        return yield* Effect.fail(refuse())
      yield* markJobStop({
        ...value,
        taskId: entry.subject,
        spaceId: entry.scope.space.spaceId,
        actorId: entry.author.for.contextIdentityId,
        at: Date.parse(entry.authoredAt),
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError((error) =>
          error.code === "not_found"
            ? new JournalRefusal({
                code: "awaits_record",
                awaitedEntryId: value.startEntry,
                message: "The Task job’s start has not arrived.",
              })
            : refuse(),
        ),
      )
      return yield* announceTaskCommit(database, entry.subject)
    }),
  resetFold: () => Effect.void,
})

export const taskJobReceipt = defineJournalKind({
  ...taskJob,
  kind: JOB_RECEIPT,
  schema: JobReceiptValue,
  consumer:
    "The Task thread and the next Attempt can read the verified worker outcome and its bounded output.",
  continuity: {
    reader: "seat-successor",
    why: "The next holder can recover the original receipt, cancel a live job or accept staged outputs without repeating the command.",
  },
  summary: () => "Recorded the worker’s job receipt.",
  fold: ({ database, entry, value }) =>
    Effect.gen(function* () {
      if (restricted(entry)) return yield* Effect.void
      const { receipt, physical, result } = yield* readBody(
        database,
        entry,
        JobReceiptContent,
      )
      if (
        entry.scope.kind !== "space" ||
        receipt.spaceId !== entry.scope.space.spaceId ||
        receipt.attempt.operationRef.taskId !== entry.subject ||
        receipt.attempt.operationRef.attemptId !== value.attemptId ||
        receipt.receiptId !== value.receiptId ||
        receipt.requestDigest !== value.requestDigest ||
        receipt.revision !== value.revision
      )
        return yield* Effect.fail(refuse())
      const prior = yield* originalJob("holder", {
        kind: "origin",
        ...receipt,
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError((error) =>
          error.code === "not_found"
            ? new JournalRefusal({
                code: "awaits_record",
                awaitedEntryId: value.startEntry,
                message: "The Task job’s start has not arrived.",
              })
            : refuse(),
        ),
      )
      if (prior.startEntry !== value.startEntry)
        return yield* Effect.fail(refuse())
      if (prior.receipt && prior.receipt.revision >= value.revision) {
        if (
          prior.receipt.revision === value.revision &&
          canonicalJson(prior.receipt) !== canonicalJson(receipt)
        )
          return yield* Effect.fail(refuse())
        return yield* Effect.void
      }
      if (
        physical &&
        (physical.executionIdentity.identityClass !== "task" ||
          physical.executionIdentity.attemptId !== value.attemptId ||
          physical.executionIdentity.taskId !== entry.subject ||
          physical.ranIn.placeId !== receipt.executor.placeId)
      )
        return yield* Effect.fail(refuse())
      if (receipt.outcome.state === "completed" && !physical)
        return yield* Effect.fail(refuse())
      yield* recordJobReceipt(
        prior,
        receipt,
        physical ?? undefined,
        result ?? undefined,
      ).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError(refuse),
      )
      return yield* announceTaskCommit(database, entry.subject)
    }),
  resetFold: () => Effect.void,
})
