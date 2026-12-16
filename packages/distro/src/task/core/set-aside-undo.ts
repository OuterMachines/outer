import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { eq, sql } from "drizzle-orm"
import { Effect, Option } from "effect"
import { announceHistoryStale } from "#outer/history/history-stale"
import { forgetJournalSubjectReads } from "#outer/journal/journal-read-cache"
import { forgetKeptTreeFrontiers } from "#outer/journal/tree-frontier"
import {
  outerRecords,
  recordEntryValuePath,
  recordJsonValue,
  REFUSED_BY_ITS_STREAM,
  TAKEN_AFTER_SET_ASIDE,
} from "#outer/lead/records-schema"
import { TaskHolders } from "#outer/lead/task-holders"
import { forgetLastMessages } from "#outer/spaces/services/space-last-message"
import {
  dropSetAsideAttempts,
  dropSetAsideQueuedEvents,
} from "#outer/execution-core/rows"
import {
  attemptIdsInStreamOrder,
  clearRejectedAttemptInputs,
  restoreSetAsideAttempt,
} from "#outer/execution-core/task-row-fold"
import { leadOwnerOfId } from "#outer/lead/lead-owner-of-id"
import { answerKeptTurns } from "#outer/task/core/kept-turns"
import { refoldReturnsOfSource } from "#outer/task/core/return-kinds"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import {
  keepGraphWithoutSetAside,
  recordsForTaskRefold,
  refoldTaskFromRecordsInEffect,
  taskTriggeredKind,
  taskAttemptedKind,
} from "#outer/task/persistence/task-stream"
import { forwardSetAsideSourceEvent } from "#outer/task/triggers/set-aside-event-forward"

const endSetAsideWork = (taskId: string, live: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (live.length === 0) return 0
    const scheduler = yield* Effect.serviceOption(AttemptSchedulerService)
    return Option.isSome(scheduler)
      ? yield* scheduler.value.endWorkTakenOver([taskId], new Set(live))
      : 0
  })

const dropStaleClaim = (input: {
  readonly owner: string
  readonly taskId: string
  readonly claim: string | null
  readonly reason: string
}) =>
  Effect.gen(function* () {
    if (input.claim === null || input.reason !== "claim_not_current") return
    const holders = yield* Effect.serviceOption(TaskHolders)
    const owner = leadOwnerOfId(input.owner)
    if (Option.isSome(holders) && Option.isSome(owner))
      yield* holders.value.forget({
        owner: owner.value,
        taskId: input.taskId,
        version: input.claim,
      })
  })

type SetAsideRecord = {
  readonly recordId: string
  readonly reason: string
}

export type UndoneInCommit = {
  readonly recordId: string
  readonly reason: string
  readonly owner: string
  readonly taskId: string
  readonly spaceId: string
  readonly claim: string | null
  readonly dropped: ReadonlyArray<string>
  readonly turns: ReadonlyArray<string>
  readonly live: ReadonlyArray<string>
}

const setAsideRow = (
  database: SqliteGatewayDatabaseService,
  input: SetAsideRecord,
) =>
  database.db
    .select({
      owner: outerRecords.owner,
      scopeKind: outerRecords.scopeKind,
      scopeIdentityId: outerRecords.scopeIdentityId,
      recordRef: outerRecords.recordRef,
      stream: outerRecords.stream,
      claim: outerRecords.claim,
      recordSchemaVersion: outerRecords.recordSchemaVersion,
      graphRevisionId: sql<
        string | null
      >`${recordJsonValue(outerRecords.recordJson, recordEntryValuePath("$.revision.revisionId"))}`,
      graphContentAddress: sql<
        string | null
      >`${recordJsonValue(outerRecords.recordJson, recordEntryValuePath("$.revision.contentAddress"))}`,
    })
    .from(outerRecords)
    .where(eq(outerRecords.recordId, input.recordId))
    .get()

const refoldAfterSetAside = (
  database: SqliteGatewayDatabaseService,
  row: NonNullable<Effect.Success<ReturnType<typeof setAsideRow>>>,
) =>
  Effect.gen(function* () {
    const taskId = row.recordRef
    const spaceId = row.scopeIdentityId
    const task = { database, taskId, spaceId }
    const entries = yield* recordsForTaskRefold(task)
    // Remove rejected consumers before folding accepted ones: a Task can have
    // one live Attempt, and each Turn or other input has only one consumer.
    const prune = (standing: ReadonlyArray<string>) =>
      dropSetAsideAttempts({
        database,
        taskId,
        standing,
        attemptVersions: taskAttemptedKind.recordSchemaVersions,
      })
    const prior = yield* prune(yield* attemptIdsInStreamOrder(entries))
    const losingTurns = yield* clearRejectedAttemptInputs({
      database,
      entries,
      rejectedEnds: prior.rejectedEnds,
    })
    yield* restoreSetAsideAttempt({
      database,
      entries,
      affected: prior.affected,
    })
    const { stream, refused } = yield* refoldTaskFromRecordsInEffect({
      ...task,
      stream: entries,
    })
    const graph = yield* keepGraphWithoutSetAside({
      database,
      rootId: taskId,
      setAside: {
        recordSchemaVersion: row.recordSchemaVersion,
        revisionId: row.graphRevisionId,
        contentAddress: row.graphContentAddress,
      },
      entries: stream,
    })
    const later =
      refused.length === 0
        ? undefined
        : yield* prune(yield* attemptIdsInStreamOrder(stream))
    yield* dropSetAsideQueuedEvents({
      database,
      taskId,
      triggerVersions: taskTriggeredKind.recordSchemaVersions,
    })
    yield* announceHistoryStale(database, {
      taskIds: [taskId],
      content: [],
    })
    yield* announceTaskCommit(database, taskId)
    return {
      graph,
      dropped: [...prior.dropped, ...(later?.dropped ?? [])],
      turns: [...prior.turns, ...losingTurns, ...(later?.turns ?? [])],
      live: [...prior.live, ...(later?.live ?? [])],
    }
  })

export const undoSetAsideInCommit = (
  database: SqliteGatewayDatabaseService,
  input: SetAsideRecord,
  refolded: Set<string>,
) =>
  Effect.gen(function* () {
    const row = yield* setAsideRow(database, input)
    if (row === undefined || row.stream !== "task" || row.scopeKind !== "space")
      return Option.none<UndoneInCommit>()
    const taskId = row.recordRef
    const spaceId = row.scopeIdentityId
    yield* refoldReturnsOfSource(
      database,
      { taskId, entryId: input.recordId },
      input.reason === TAKEN_AFTER_SET_ASIDE,
    )
    if (
      input.reason === "claim_not_current" &&
      taskTriggeredKind.recordSchemaVersions.includes(row.recordSchemaVersion)
    )
      yield* forwardSetAsideSourceEvent({
        recordId: input.recordId,
        taskId,
        spaceId,
      })
    if (refolded.has(taskId) && row.graphRevisionId === null)
      return Option.some<UndoneInCommit>({
        ...input,
        owner: row.owner,
        taskId,
        spaceId,
        claim: row.claim,
        dropped: [],
        turns: [],
        live: [],
      })
    refolded.add(taskId)
    const out = yield* refoldAfterSetAside(database, row)
    return Option.some<UndoneInCommit>({
      ...input,
      owner: row.owner,
      taskId,
      spaceId,
      claim: row.claim,
      dropped: out.dropped,
      turns: out.turns,
      live: out.live,
    })
  })

export const refoldRefusingInFeedOrder = (
  database: SqliteGatewayDatabaseService,
  input: { readonly taskId: string; readonly spaceId: string },
) =>
  Effect.gen(function* () {
    const { refused } = yield* refoldTaskFromRecordsInEffect({
      database,
      ...input,
    })
    const refolded = new Set<string>()
    const undone: Array<UndoneInCommit> = []
    for (const one of refused) {
      const undoing = yield* undoSetAsideInCommit(
        database,
        { recordId: one.recordId, reason: REFUSED_BY_ITS_STREAM },
        refolded,
      )
      if (Option.isSome(undoing)) undone.push(undoing.value)
    }
    return { refused, undone }
  })

export const afterSetAsideUndone = (undone: UndoneInCommit) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* dropStaleClaim({
      owner: undone.owner,
      taskId: undone.taskId,
      claim: undone.claim,
      reason: undone.reason,
    })
    const turnsEnded = yield* endSetAsideWork(undone.taskId, undone.live)
    yield* forgetJournalSubjectReads(database, undone.taskId)
    yield* forgetKeptTreeFrontiers(database)
    yield* forgetLastMessages(database)
    const owner = leadOwnerOfId(undone.owner)
    if (undone.turns.length > 0 && Option.isSome(owner))
      yield* answerKeptTurns({
        owner: owner.value,
        taskId: undone.taskId,
        spaceId: undone.spaceId,
        candidates: undone.turns,
      }).pipe(Effect.forkDetach)
    yield* Effect.logInfo(
      "The lead set aside a record this computer had already applied; this computer refolded its Task from the records that take effect in the same commit.",
      {
        code: "set_aside_undone",
        recordId: undone.recordId,
        taskId: undone.taskId,
        reason: undone.reason,
        turnsEnded,
        attemptsDropped: undone.dropped,
        attemptsStopped: undone.live,
        displacedTurns: undone.turns,
      },
    )
  })
