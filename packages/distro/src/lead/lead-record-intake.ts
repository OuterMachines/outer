import {
  type FleetFactJsonValue,
  type FleetFactScope,
  FleetEd25519Verifier,
} from "@outer/gate/contracts/fleet-fact"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  LeadFeedEntrySchema,
  leadOwnerId,
  type LeadFeedEntry,
  type LeadOwner,
  type LeadRecord,
  type LeadSetAsideReason,
} from "@outer/gate/contracts/lead"
import {
  LEAD_MAX_WATCH_ENTRIES,
  type LeadWatchFrame,
} from "@outer/gate/contracts/lead-verbs"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  max,
  min,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm"
import {
  Cause,
  Clock,
  Data,
  Duration,
  Effect,
  Exit,
  Option,
  PubSub,
  Queue,
  Result,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OwnOuterUpdater } from "#outer/fleet/own-outer-updater"
import {
  outerSpaceFolderHeads,
  outerSpaceFolders,
} from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import type { WaitingReason } from "#outer/execution-core/ports"
import { AttemptWakes } from "#outer/execution-host/attempt-wakes"
import type { JournalContentObject } from "@outer/gate/contracts/journal"
import { heldJournalContent, storeJournalContent } from "#outer/journal/content"
import {
  journalContentFromBytes,
  type JournalValueBinding,
} from "#outer/journal/content-transfer"
import {
  decodeJournalEntryHeader,
  journalScopeIdentityId,
  type JournalEntry,
} from "#outer/journal/entry"
import {
  insertRecordRow,
  settleRecordRow,
  streamRecordApplied,
} from "#outer/journal/record-rows"
import {
  afterSetAsideUndone,
  refoldRefusingInFeedOrder,
  undoSetAsideInCommit,
  type UndoneInCommit,
} from "#outer/task/core/set-aside-undo"
import {
  leadLinkedHub,
  leadResyncHub,
  setIntakeBehind,
  setIntakeLookedThrough,
} from "#outer/lead/lead-intake-signals"
import {
  backfillArrivedHub,
  isConnectionFollowingUnsynced,
  pullTaskOnDemand,
  registerLazyContentFetcher,
  setTipIntakeReady,
  takeInlineContent,
} from "#outer/lead/lead-sync-signals"
import {
  answerKeptTurns,
  answerKeptTurnsWhenSettled,
  takeKeptTurnsWhenSettled,
} from "#outer/task/core/kept-turns"
import { conversationTurnKind } from "#outer/conversation/conversation-kinds"
import { ConversationTurnSchema } from "#outer/conversation/conversation-values"
import {
  holderOnlyKind,
  JournalKinds,
  type JournalKind,
} from "#outer/journal/registry"
import { LeadClients } from "#outer/lead/lead-client"
import { LeadContent } from "#outer/lead/lead-content"
import { LeadRecordSender } from "#outer/lead/lead-record-sender"
import { LeadReplica } from "#outer/lead/lead-replica"
import { outerLeadBackfill, outerLeadFeed } from "#outer/lead/lead-schema"
import { taskTakenThrough, previousTaskRevision } from "#outer/lead/task-heads"
import { localComputerSyncFaults } from "#outer/lead/task-sync-faults"
import {
  outerJournalContent,
  outerJournalHolds,
  outerRecords,
  recordTakesEffect,
  REFUSED_BY_ITS_KIND,
  REFUSED_BY_ITS_STREAM,
} from "#outer/lead/records-schema"
import { spaceRulesDerived } from "#outer/spaces/space-rules-derived"
import { SpaceRulesDerivation } from "#outer/spaces/space-rules-derivation-service"
import { SpaceConverge } from "#outer/spaces/space-converge-service"
import { SpaceStartup } from "#outer/spaces/space-startup"
import { recoverNewSourceDisposition } from "#outer/task/triggers/set-aside-event-forward"
import { TASK_TRIGGERED } from "#outer/task/persistence/task-row-kinds"
import { TASK_ADMITTED } from "#outer/task/persistence/task-admission-author"

const TRY_AGAIN_AFTER = Duration.seconds(2)
const RETRY_UNTAKEN_AFTER = Duration.seconds(5)
const RETRY_UNTAKEN_LONGEST_MILLIS = 60_000
const LAZY_FETCH_BACKOFF_INITIAL_MILLIS = 60_000
const LAZY_FETCH_BACKOFF_LONGEST_MILLIS = 10 * 60_000
const LAZY_FETCH_TRANSIENT_BACKOFF_INITIAL_MILLIS = 2_000
const LAZY_FETCH_TRANSIENT_BACKOFF_LONGEST_MILLIS = 30_000
const TAKE_AT_ONCE = 32
const FETCH_CONTENT_CONCURRENCY = 6

const chunksOf = <A>(items: ReadonlyArray<A>, size: number) => {
  const chunks: Array<ReadonlyArray<A>> = []
  for (let at = 0; at < items.length; at += size)
    chunks.push(items.slice(at, at + size))
  return chunks
}

const decodeFeedEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadFeedEntrySchema),
)
const CONTENT_PIECE_BYTES = 131_072

const decodeRootId = Schema.decodeUnknownOption(
  Schema.Struct({ rootId: Schema.String }),
)

class IntakeStopped extends Data.TaggedError("IntakeStopped")<{
  readonly message: string
}> {}

type LocalRefusal = {
  readonly reason: typeof REFUSED_BY_ITS_KIND | typeof REFUSED_BY_ITS_STREAM
  readonly message: string
}

type Arrived = {
  readonly record: LeadRecord
  readonly revision: number
  readonly setAside: LeadSetAsideReason | null
}

const arrivedOf = (entries: ReadonlyArray<LeadFeedEntry>) =>
  entries.flatMap((entry): ReadonlyArray<Arrived> => {
    const { item } = entry
    if (item.kind === "record")
      return [{ record: item.record, revision: entry.revision, setAside: null }]
    if (item.kind === "set_aside")
      return [
        {
          record: item.record,
          revision: entry.revision,
          setAside: item.reason,
        },
      ]
    return []
  })

const recordSchemaVersionOf = (record: LeadRecord) => {
  const at = record.body.kind.indexOf("/")
  return at < 0
    ? { group: record.body.kind, recordSchemaVersion: "" }
    : {
        group: record.body.kind.slice(0, at),
        recordSchemaVersion: record.body.kind.slice(at + 1),
      }
}

type Fetched = {
  readonly object: JournalContentObject
  readonly binding: JournalValueBinding | undefined
  readonly bytes: Uint8Array
}

const intakeLaneOf = (record: LeadRecord) =>
  record.body.task !== null
    ? `task:${record.body.task}`
    : record.body.space !== null
      ? `space:${record.body.space}`
      : "owner"

const intakeBlockedBy = (
  record: LeadRecord,
  blockedLanes: ReadonlySet<string>,
  blockedRecords: ReadonlySet<string>,
) =>
  blockedLanes.has(intakeLaneOf(record)) ||
  (record.body.space !== null &&
    blockedLanes.has(`space:${record.body.space}`)) ||
  record.body.cites.some((cited) => blockedRecords.has(cited))

class RecordFailed extends Data.TaggedError("RecordFailed")<{
  readonly recordId: string
  readonly reason: string
  readonly code?: string
  readonly updateRequired?: boolean
}> {}

const reasonOf = (cause: Cause.Cause<unknown>) => {
  const failure = Cause.squash(cause)
  return failure instanceof Error
    ? failure.message
    : (Cause.pretty(cause).split("\n")[0] ?? "")
}

class RecordNotTaken extends Data.TaggedError("RecordNotTaken")<{
  readonly updateRequired?: boolean
  readonly code?: string
  readonly message: string
}> {}

type DeferredContentEntry = {
  readonly address: string
  readonly scope: FleetFactScope
  readonly subject: string
}

type TakenOne =
  | {
      readonly kind: "set_aside"
      readonly task: Option.Option<{
        readonly spaceId: string
        readonly taskId: string
      }>
    }
  | {
      readonly kind: "owner"
      readonly deferredContent: ReadonlyArray<DeferredContentEntry>
    }
  | {
      readonly kind: "reordered"
      readonly spaceId: string
      readonly taskId: string
      readonly deferredContent: ReadonlyArray<DeferredContentEntry>
    }
  | {
      readonly kind: "space"
      readonly spaceId: string
      readonly ruled: boolean
      readonly admitted: boolean
      readonly turn: Option.Option<{
        readonly taskId: string
        readonly turnId: string
      }>
      readonly deferredContent: ReadonlyArray<DeferredContentEntry>
    }

const decodeTurnOf = Schema.decodeUnknownOption(ConversationTurnSchema)

const groupTurns = (
  turns: ReadonlyArray<{
    readonly spaceId: string
    readonly taskId: string
    readonly turnId: string
  }>,
) => {
  const grouped = new Map<
    string,
    { spaceId: string; taskId: string; turnIds: Array<string> }
  >()
  for (const turn of turns) {
    const held = grouped.get(turn.taskId)
    if (held === undefined)
      grouped.set(turn.taskId, {
        spaceId: turn.spaceId,
        taskId: turn.taskId,
        turnIds: [turn.turnId],
      })
    else held.turnIds.push(turn.turnId)
  }
  return [...grouped.values()]
}

const notTaken = (cause: { readonly message: string }) =>
  new RecordNotTaken({ message: cause.message })

// Every signed value and revision metadata object is necessary to apply its
// record. A revision's independently addressed output may already be collected.
function requiredContent(
  kind: JournalKind,
  entry: JournalEntry,
  lazy: boolean,
) {
  const named = entry.record.body.content
  if (lazy && entry.task !== null && entry.group !== "folder") {
    const required = kind.replayContent?.(entry) ?? []
    return entry.valueRef === undefined
      ? required
      : [...required, entry.valueRef]
  }
  if (kind.collectibleBody === undefined) return named
  const collectible = kind.collectibleBody(entry)
  return named.filter(
    (address) => address === entry.valueRef || address !== collectible,
  )
}

const takeOne = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly self: string
  readonly one: Arrived
  readonly content: ReadonlyArray<Fetched>
  readonly lazyAttachments: boolean
  readonly refusal?: LocalRefusal
  readonly reordered: boolean
}) =>
  Effect.gen(function* () {
    const { database, self, one } = input
    const registry = yield* JournalKinds
    const { group, recordSchemaVersion } = recordSchemaVersionOf(one.record)
    const kind = registry.find(group, recordSchemaVersion)
    if (kind === undefined)
      return yield* new RecordNotTaken({
        message:
          "Update Outer on this computer to read this record. This build does not know its kind.",
        updateRequired: true,
      })
    const entry = yield* decodeJournalEntryHeader({
      record: one.record,
      revision: one.revision,
    }).pipe(Effect.mapError(notTaken))
    const setAside =
      one.setAside ??
      input.refusal?.reason ??
      (holderOnlyKind(kind) &&
      entry.stream?.family === "task" &&
      entry.claim === null
        ? "claim_not_current"
        : null)
    yield* insertRecordRow(database, {
      recordId: one.record.id,
      owner: leadOwnerId(one.record.body.owner),
      scopeKind: entry.scope.kind,
      scopeIdentityId: journalScopeIdentityId(entry.scope),
      recordFamily: group,
      recordSchemaVersion,
      recordRef: entry.subject,
      authorComputerId: one.record.body.author,
      logSequence: one.record.body.log.sequence,
      revision: one.revision,
      position: one.revision,
      state: setAside === null ? "confirmed" : "set_aside",
      setAsideReason: setAside,
      stream: entry.stream?.family ?? null,
      streamPosition: entry.stream?.position ?? null,
      claim: one.record.body.claim,
      commandId: entry.command.commandId,
      rootId: Option.getOrUndefined(decodeRootId(entry.value))?.rootId ?? null,
      valueRef: entry.valueRef ?? null,
      writtenAt: one.record.body.writtenAt,
      recordJson: JSON.stringify(one.record),
    }).pipe(Effect.mapError(notTaken))
    if (entry.stream !== null)
      yield* streamRecordApplied(database, entry.scope, entry.subject)
    const missing = one.record.body.content.filter(
      (address) =>
        !input.content.some((piece) => piece.object.digest === address),
    )
    const plain = input.content.filter((piece) => piece.binding === undefined)
    if (plain.length > 0)
      yield* storeJournalContent({
        database,
        scope: entry.scope,
        subject: entry.subject,
        objects: plain.map((piece) => piece.object),
      }).pipe(Effect.mapError(notTaken))
    for (const piece of input.content)
      if (piece.binding !== undefined)
        yield* storeJournalContent({
          database,
          scope: piece.binding.scope,
          subject: piece.binding.subject,
          objects: [piece.object],
          valueRef: piece.object.digest,
        }).pipe(Effect.mapError(notTaken))
    if (setAside !== null) {
      const task =
        entry.stream?.family === "task" && entry.scope.kind === "space"
          ? Option.some({
              spaceId: entry.scope.space.spaceId,
              taskId: entry.subject,
            })
          : Option.none()
      if (
        one.setAside === "claim_not_current" &&
        one.record.body.author === self &&
        entry.kind === TASK_TRIGGERED &&
        Option.isSome(task)
      )
        yield* recoverNewSourceDisposition(database, entry, {
          recordId: one.record.id,
          ...task.value,
        })
      return { kind: "set_aside", task } satisfies TakenOne
    }
    let deferredContent: ReadonlyArray<DeferredContentEntry> = []
    if (missing.length > 0) {
      const held = new Set(
        yield* heldJournalContent({ database, digests: missing }).pipe(
          Effect.mapError(notTaken),
        ),
      )
      const absent = missing.filter((address) => !held.has(address))
      if (absent.length > 0) {
        const required = requiredContent(
          kind,
          entry,
          input.lazyAttachments,
        ).filter((address) => absent.includes(address))
        if (required.length > 0)
          return yield* new RecordNotTaken({
            code: "content_missing",
            message: "its content has not reached this computer yet",
          })
        deferredContent = absent.map((address) => ({
          address,
          scope: entry.scope,
          subject: entry.subject,
        }))
      }
    }
    if (
      input.reordered &&
      entry.stream?.family === "task" &&
      entry.scope.kind === "space"
    )
      return {
        kind: "reordered",
        spaceId: entry.scope.space.spaceId,
        taskId: entry.subject,
        deferredContent,
      } satisfies TakenOne
    yield* registry
      .admitReceived({
        stored: { record: one.record, revision: one.revision },
        database,
        localComputerId: self,
      })
      .pipe(
        Effect.mapError((failure) =>
          failure._tag === "JournalRefusal"
            ? new RecordNotTaken({
                code:
                  failure.rejectedEntryId === one.record.id
                    ? "entry_refused"
                    : failure.code === "domain_refused" &&
                        failure.cause !== undefined
                      ? undefined
                      : failure.code,
                message: failure.message,
              })
            : notTaken(failure),
        ),
      )
    if (entry.scope.kind !== "space")
      return { kind: "owner", deferredContent } satisfies TakenOne
    return {
      kind: "space",
      spaceId: entry.scope.space.spaceId,
      ruled: group === "folder",
      admitted: kind.kind === TASK_ADMITTED,
      turn:
        kind.kind === conversationTurnKind.kind &&
        one.record.body.author !== self
          ? Option.map(decodeTurnOf(entry.value), (turn) => ({
              taskId: turn.taskId,
              turnId: turn.turnId,
            }))
          : Option.none(),
      deferredContent,
    } satisfies TakenOne
  })

type RefusedHere = {
  readonly recordId: string
  readonly taskId: string | null
  readonly kind: string
  readonly message: string
}

type DeferredRefold = {
  readonly spaceId: string
  readonly recordId: string
}

const take = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly self: string
  readonly arrived: ReadonlyArray<Arrived>
  readonly fetched: ReadonlyMap<string, ReadonlyArray<Fetched>>
  readonly skipped: ReadonlyMap<string, RecordFailed>
  readonly lazyAttachments: boolean
  readonly refusals: ReadonlyMap<string, LocalRefusal>
  readonly reordered: ReadonlySet<string>
  readonly deferredRefoldTasks?: ReadonlySet<string>
  readonly deferReorderedRefolds?: boolean
  readonly onDeferredBeforeCommit?: (
    entries: ReadonlyArray<DeferredContentEntry>,
  ) => void
  readonly blocked: {
    readonly lanes: ReadonlySet<string>
    readonly records: ReadonlySet<string>
  }
}) =>
  Effect.gen(function* () {
    const { database, self, arrived } = input
    const known = yield* database.db
      .select({ recordId: outerRecords.recordId })
      .from(outerRecords)
      .where(
        inArray(
          outerRecords.recordId,
          arrived.map((one) => one.record.id),
        ),
      )
      .all()
    const held = new Set(known.map((row) => row.recordId))
    const undone: Array<UndoneInCommit> = []
    const unfolded: Array<{
      readonly recordId: string
      readonly reason: string
    }> = []
    const setAsideTasks = new Map<
      string,
      { readonly spaceId: string; readonly taskId: string }
    >()
    const reorderedTasks = new Map<string, DeferredRefold>()
    const refusedHere: Array<RefusedHere> = []
    const ruled = new Set<string>()
    const admitted = new Set<string>()
    const woken = new Set<WaitingReason>()
    const stored: Array<string> = []
    const fetchedDigests: Array<string> = []
    const deferredContent: Array<DeferredContentEntry> = []
    const deferred = new Set<string>()
    const blockedLanes = new Set(input.blocked.lanes)
    const blockedRecords = new Set(input.blocked.records)
    const turns: Array<{
      readonly spaceId: string
      readonly taskId: string
      readonly turnId: string
    }> = []
    for (const one of arrived) {
      if (input.skipped.has(one.record.id)) {
        blockedLanes.add(intakeLaneOf(one.record))
        blockedRecords.add(one.record.id)
        continue
      }
      if (held.has(one.record.id)) {
        if (
          one.setAside !== null &&
          intakeBlockedBy(one.record, blockedLanes, blockedRecords)
        ) {
          deferred.add(one.record.id)
          blockedLanes.add(intakeLaneOf(one.record))
          blockedRecords.add(one.record.id)
          continue
        }
        const settled = yield* settleRecordRow(database, {
          recordId: one.record.id,
          revision: one.revision,
          setAside: one.setAside,
        })
        if (settled !== null) unfolded.push(settled)
        continue
      }
      if (intakeBlockedBy(one.record, blockedLanes, blockedRecords)) {
        deferred.add(one.record.id)
        blockedLanes.add(intakeLaneOf(one.record))
        blockedRecords.add(one.record.id)
        continue
      }
      const taskAlreadyReordered =
        one.record.body.task !== null &&
        (reorderedTasks.has(one.record.body.task) ||
          input.deferredRefoldTasks?.has(one.record.body.task) === true)
      const exit = yield* Effect.exit(
        takeOne({
          database,
          self,
          one,
          content: input.fetched.get(one.record.id) ?? [],
          lazyAttachments: input.lazyAttachments,
          refusal: input.refusals.get(one.record.id),
          reordered: input.reordered.has(one.record.id) || taskAlreadyReordered,
        }),
      )
      if (Exit.isFailure(exit)) {
        if (Cause.hasInterruptsOnly(exit.cause))
          return yield* Effect.failCause(exit.cause)
        const failure = Cause.squash(exit.cause)
        return yield* new RecordFailed({
          recordId: one.record.id,
          ...(failure instanceof RecordNotTaken && failure.code !== undefined
            ? { code: failure.code }
            : {}),
          updateRequired:
            failure instanceof RecordNotTaken &&
            failure.updateRequired === true,
          reason: `${one.record.body.kind}: ${reasonOf(exit.cause)}`,
        })
      }
      const taken = exit.value
      if (one.setAside === null) {
        stored.push(...one.record.body.content)
        for (const piece of input.fetched.get(one.record.id) ?? [])
          fetchedDigests.push(piece.object.digest)
      }
      if (taken.kind !== "set_aside" && taken.deferredContent.length > 0)
        deferredContent.push(...taken.deferredContent)
      if (taken.kind === "reordered") {
        reorderedTasks.set(taken.taskId, {
          spaceId: taken.spaceId,
          recordId: one.record.id,
        })
        continue
      }
      if (taken.kind === "set_aside") {
        if (Option.isSome(taken.task))
          setAsideTasks.set(taken.task.value.taskId, taken.task.value)
        const refusal = input.refusals.get(one.record.id)
        if (refusal !== undefined)
          refusedHere.push({
            recordId: one.record.id,
            taskId: one.record.body.task,
            kind: one.record.body.kind,
            message: refusal.message,
          })
        continue
      }
      if (taken.kind === "owner") {
        woken.add("owner")
        continue
      }
      woken.add("space")
      if (taken.ruled) ruled.add(taken.spaceId)
      if (taken.admitted) admitted.add(taken.spaceId)
      if (Option.isSome(taken.turn))
        turns.push({ spaceId: taken.spaceId, ...taken.turn.value })
    }
    const refolded = new Set<string>()
    for (const one of unfolded) {
      const undoing = yield* Effect.exit(
        undoSetAsideInCommit(database, one, refolded),
      )
      if (Exit.isFailure(undoing)) {
        if (Cause.hasInterruptsOnly(undoing.cause))
          return yield* Effect.failCause(undoing.cause)
        return yield* new RecordFailed({
          recordId: one.recordId,
          reason: `the undo of a set-aside record: ${reasonOf(undoing.cause)}`,
        })
      }
      if (Option.isSome(undoing.value)) undone.push(undoing.value.value)
    }
    const deferredReorderedTasks = new Map<string, DeferredRefold>()
    if (input.deferReorderedRefolds === true) {
      for (const [taskId, reordered] of reorderedTasks)
        deferredReorderedTasks.set(taskId, reordered)
    } else {
      for (const [taskId, reordered] of reorderedTasks) {
        const refolding = yield* Effect.exit(
          refoldRefusingInFeedOrder(database, {
            taskId,
            spaceId: reordered.spaceId,
          }),
        )
        if (Exit.isFailure(refolding)) {
          if (Cause.hasInterruptsOnly(refolding.cause))
            return yield* Effect.failCause(refolding.cause)
          return yield* new RecordFailed({
            recordId: reordered.recordId,
            reason: `the refold of its Task in the lead's order: ${reasonOf(refolding.cause)}`,
          })
        }
        undone.push(...refolding.value.undone)
        for (const refused of refolding.value.refused)
          refusedHere.push({ ...refused, taskId })
        if (refolding.value.refused.length > 0)
          setAsideTasks.set(taskId, { spaceId: reordered.spaceId, taskId })
      }
    }
    if (deferredContent.length > 0)
      input.onDeferredBeforeCommit?.(deferredContent)
    return {
      admitted,
      refusedHere,
      undone,
      setAsideTasks: [...setAsideTasks.values()],
      ruled,
      woken,
      stored,
      fetchedDigests,
      deferredContent,
      deferred,
      turns,
      deferredReorderedTasks,
    }
  })

const hasEarlierUntakenOrHeld = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  beforeRevision: number,
) =>
  Effect.gen(function* () {
    if (yield* isConnectionFollowingUnsynced(database, owner)) return true
    const backfill = yield* database.db
      .select({ state: outerLeadBackfill.state })
      .from(outerLeadBackfill)
      .where(
        and(
          eq(outerLeadBackfill.owner, owner),
          eq(outerLeadBackfill.state, "running"),
        ),
      )
      .limit(1)
      .get()
    if (backfill !== undefined) return true
    const earlierUntaken = yield* database.db
      .select({ revision: outerLeadFeed.revision })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, owner),
          lt(outerLeadFeed.revision, beforeRevision),
          inArray(outerLeadFeed.kind, ["record", "set_aside"]),
          notExists(
            database.db
              .select({ recordId: outerRecords.recordId })
              .from(outerRecords)
              .where(
                and(
                  eq(outerRecords.recordId, outerLeadFeed.itemId),
                  eq(outerRecords.revision, outerLeadFeed.revision),
                ),
              ),
          ),
        ),
      )
      .limit(1)
      .get()
    if (earlierUntaken !== undefined) return true
    const held = yield* database.db
      .select({ heldRecordId: outerJournalHolds.heldRecordId })
      .from(outerJournalHolds)
      .limit(1)
      .get()
    if (held !== undefined) return true
    const pending = yield* database.db
      .select({ recordId: outerRecords.recordId })
      .from(outerRecords)
      .where(
        and(eq(outerRecords.owner, owner), eq(outerRecords.state, "pending")),
      )
      .limit(1)
      .get()
    return pending !== undefined
  })

const untakenEntries = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  after: number,
  through: number,
) =>
  database.db
    .select({
      revision: outerLeadFeed.revision,
      entryJson: outerLeadFeed.entryJson,
    })
    .from(outerLeadFeed)
    .where(
      and(
        eq(outerLeadFeed.owner, owner),
        gt(outerLeadFeed.revision, after),
        lte(outerLeadFeed.revision, through),
        inArray(outerLeadFeed.kind, ["record", "set_aside"]),
        notExists(
          database.db
            .select({ recordId: outerRecords.recordId })
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.recordId, outerLeadFeed.itemId),
                eq(outerRecords.revision, outerLeadFeed.revision),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(outerLeadFeed.revision))
    .limit(LEAD_MAX_WATCH_ENTRIES)
    .all()

const spaceFolderNeedsDerivation = (
  database: SqliteGatewayDatabaseService,
  owner: LeadOwner,
  spaceId: string,
  folderId: string,
  versionId: string,
) =>
  database.db
    .select({ folderId: outerSpaceFolders.folderId })
    .from(outerSpaceFolders)
    .innerJoin(
      outerUserSpaces,
      eq(outerUserSpaces.id, outerSpaceFolders.spaceId),
    )
    .where(
      and(
        eq(outerSpaceFolders.folderId, folderId),
        eq(outerSpaceFolders.spaceId, spaceId),
        eq(outerSpaceFolders.role, "space_folder"),
        eq(outerSpaceFolders.status, "active"),
        eq(outerUserSpaces.ownerPrincipalKind, owner.kind),
        eq(outerUserSpaces.ownerPrincipalId, leadOwnerId(owner)),
        or(
          isNull(outerUserSpaces.derivedRulesVersionId),
          ne(outerUserSpaces.derivedRulesVersionId, versionId),
        ),
      ),
    )
    .limit(1)
    .get()
    .pipe(Effect.map((row) => row !== undefined))

const underivedSpaceIds = (
  database: SqliteGatewayDatabaseService,
  owner: LeadOwner,
) =>
  database.db
    .select({ spaceId: outerUserSpaces.id })
    .from(outerUserSpaces)
    .innerJoin(
      outerSpaceFolders,
      and(
        eq(outerSpaceFolders.spaceId, outerUserSpaces.id),
        eq(outerSpaceFolders.role, "space_folder"),
        eq(outerSpaceFolders.status, "active"),
      ),
    )
    .innerJoin(
      outerSpaceFolderHeads,
      eq(outerSpaceFolderHeads.folderId, outerSpaceFolders.folderId),
    )
    .where(
      and(
        eq(outerUserSpaces.ownerPrincipalKind, owner.kind),
        eq(outerUserSpaces.ownerPrincipalId, leadOwnerId(owner)),
        or(
          isNull(outerUserSpaces.derivedRulesVersionId),
          ne(
            outerUserSpaces.derivedRulesVersionId,
            outerSpaceFolderHeads.versionId,
          ),
        ),
      ),
    )
    .all()
    .pipe(Effect.map((rows) => rows.map((row) => row.spaceId)))

const newestTaken = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  self: string,
) =>
  database.db
    .select({ revision: max(outerRecords.revision) })
    .from(outerRecords)
    .where(
      and(
        eq(outerRecords.owner, owner),
        ne(outerRecords.authorComputerId, self),
      ),
    )
    .get()
    .pipe(Effect.map((row) => row?.revision ?? 0))

const rolledBackFor = (rollbacks: PubSub.Subscription<string>, owner: string) =>
  Effect.gen(function* () {
    for (;;) if ((yield* PubSub.take(rollbacks)) === owner) return
  })

export const runLeadRecordIntake = (owner: LeadOwner) =>
  Effect.scoped(
    Effect.gen(function* () {
      const database = yield* SqliteGatewayDatabase
      const replica = yield* LeadReplica
      const journalKinds = yield* JournalKinds
      const sender = yield* LeadRecordSender
      const client = (yield* LeadClients).of(owner)
      const verifier = yield* FleetEd25519Verifier
      const self = (yield* (yield* LocalComputerIdentity).current()).computerId
      const id = leadOwnerId(owner)
      const rollbacks = yield* replica.rolledBack
      const wakes = yield* Effect.serviceOption(AttemptWakes)
      const derivation = yield* Effect.serviceOption(SpaceRulesDerivation)
      const converge = yield* Effect.serviceOption(SpaceConverge)
      const startup = yield* Effect.serviceOption(SpaceStartup)
      const toDerive = yield* Queue.unbounded<string>()
      const rulesDerived = yield* spaceRulesDerived(database)
      const queued = new Set<string>()
      yield* Effect.forkScoped(
        Effect.gen(function* () {
          const tasks = yield* database.db
            .selectDistinct({
              taskId: outerRecords.recordRef,
              spaceId: outerRecords.scopeIdentityId,
            })
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.owner, id),
                eq(outerRecords.state, "set_aside"),
                eq(outerRecords.stream, "task"),
                eq(outerRecords.scopeKind, "space"),
              ),
            )
            .all()
          for (const task of tasks)
            yield* Effect.forkScoped(
              answerKeptTurns({
                owner,
                taskId: task.taskId,
                spaceId: task.spaceId,
              }),
            )
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning(
                  "This computer could not look for kept turns at start.",
                  { owner: id, cause: Cause.pretty(cause) },
                ),
          ),
        ),
      )
      if (Option.isSome(derivation))
        yield* Effect.forkScoped(
          Effect.forever(
            Queue.take(toDerive).pipe(
              Effect.flatMap((spaceId) => {
                queued.delete(spaceId)
                return derivation.value.derive(spaceId).pipe(
                  Effect.tap(() => PubSub.publish(rulesDerived, spaceId)),
                  Effect.flatMap((declaring) =>
                    declaring && Option.isSome(converge)
                      ? converge.value.convergeInBackground(spaceId)
                      : Effect.void,
                  ),
                )
              }),
            ),
          ),
        )
      let localCaughtUp = false
      const deferredRuled = new Set<string>()
      const deferredAdmitted = new Set<string>()
      const enqueueDerive = (spaceId: string) =>
        Effect.gen(function* () {
          if (queued.has(spaceId)) return
          queued.add(spaceId)
          yield* Queue.offer(toDerive, spaceId)
        })
      const flushDeferred = Effect.gen(function* () {
        if (Option.isSome(startup)) {
          for (const spaceId of deferredAdmitted)
            yield* startup.value.rootsDeclared(spaceId)
          deferredAdmitted.clear()
        }
        const underived = yield* underivedSpaceIds(database, owner).pipe(
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        )
        for (const spaceId of underived) deferredRuled.add(spaceId)
        for (const spaceId of deferredRuled) yield* enqueueDerive(spaceId)
        deferredRuled.clear()
        yield* setTipIntakeReady(database, id, true)
      })
      if (Option.isSome(derivation)) {
        const heads = yield* openFolderHeadHub(database)
        yield* Stream.fromPubSub(heads).pipe(
          Stream.runForEach((change) =>
            Effect.gen(function* () {
              if (
                !(yield* spaceFolderNeedsDerivation(
                  database,
                  owner,
                  change.spaceId,
                  change.folderId,
                  change.versionId,
                ))
              )
                return
              const deferring =
                !localCaughtUp ||
                (yield* isConnectionFollowingUnsynced(database, id))
              if (deferring) {
                deferredRuled.add(change.spaceId)
                return
              }
              yield* enqueueDerive(change.spaceId)
            }).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.failCause(cause)
                  : Effect.logWarning(
                      "This computer could not schedule Space rules derivation after a Folder head moved; it catches up on the next sync.",
                      { owner: id, spaceId: change.spaceId, cause },
                    ),
              ),
            ),
          ),
          Effect.forkScoped,
        )
      }
      const applied = (taken: {
        readonly ruled: ReadonlySet<string>
        readonly admitted: ReadonlySet<string>
        readonly woken: ReadonlySet<WaitingReason>
      }) =>
        Effect.gen(function* () {
          if (taken.woken.size > 0 && Option.isSome(wakes))
            yield* wakes.value.wake([...taken.woken])
          const deferring =
            !localCaughtUp ||
            (yield* isConnectionFollowingUnsynced(database, id))
          if (deferring) {
            for (const spaceId of taken.admitted) deferredAdmitted.add(spaceId)
            for (const spaceId of taken.ruled) deferredRuled.add(spaceId)
            return
          }
          if (Option.isSome(startup))
            for (const spaceId of taken.admitted)
              yield* startup.value.rootsDeclared(spaceId)
          for (const spaceId of taken.ruled) yield* enqueueDerive(spaceId)
        })
      const fetchOne = (address: string) =>
        Effect.gen(function* () {
          const inlined = takeInlineContent(database, address)
          if (Option.isSome(inlined))
            return Option.map(
              journalContentFromBytes(address, inlined.value),
              (fetched): Fetched => ({ ...fetched, bytes: inlined.value }),
            )
          const pieces: Array<Uint8Array> = []
          let offset = 0
          for (;;) {
            const answer = yield* client.get({
              address,
              offset,
              length: CONTENT_PIECE_BYTES,
            })
            if (answer.outcome !== "content") return Option.none<Fetched>()
            pieces.push(answer.bytes)
            offset += answer.bytes.length
            if (offset >= answer.size || answer.bytes.length === 0) break
          }
          const bytes = new Uint8Array(offset)
          let at = 0
          for (const piece of pieces) {
            bytes.set(piece, at)
            at += piece.length
          }
          return Option.map(
            journalContentFromBytes(address, bytes),
            (fetched): Fetched => ({ ...fetched, bytes }),
          )
        })
      const fetchContent = (
        arrived: ReadonlyArray<Arrived>,
        lazyAttachments: boolean,
        forceFetch?: ReadonlySet<string>,
      ) =>
        Effect.gen(function* () {
          const fetched = new Map<string, Array<Fetched>>()
          const neededByRecord = new Map<string, Array<string>>()
          const allAddresses = new Set<string>()
          const authored = arrived.filter(
            (one) =>
              one.record.body.author === self &&
              one.record.body.content.length > 0 &&
              one.setAside === null,
          )
          const ownReceipts = new Set(
            authored.length === 0
              ? []
              : (yield* database.db
                  .select({ recordId: outerRecords.recordId })
                  .from(outerRecords)
                  .where(
                    inArray(
                      outerRecords.recordId,
                      authored.map((one) => one.record.id),
                    ),
                  )
                  .all()).map((row) => row.recordId),
          )
          for (const one of arrived) {
            if (one.setAside !== null) continue
            const named = one.record.body.content
            if (named.length === 0 || ownReceipts.has(one.record.id)) continue
            const { group, recordSchemaVersion } = recordSchemaVersionOf(
              one.record,
            )
            const lazyRecord =
              lazyAttachments &&
              one.record.body.task !== null &&
              group !== "folder" &&
              !(forceFetch?.has(one.record.id) ?? false)
            let required: ReadonlyArray<string> = named
            if (lazyRecord) {
              const kind = journalKinds.find(group, recordSchemaVersion)
              const header = yield* decodeJournalEntryHeader(one).pipe(
                Effect.option,
              )
              required =
                kind === undefined || Option.isNone(header)
                  ? []
                  : requiredContent(kind, header.value, true)
            }
            const wanted: Array<string> = []
            for (const address of named) {
              if (!lazyRecord) {
                wanted.push(address)
                allAddresses.add(address)
                continue
              }
              const inlined = takeInlineContent(database, address)
              if (Option.isSome(inlined)) {
                const decoded = journalContentFromBytes(address, inlined.value)
                if (Option.isSome(decoded)) {
                  const existing = fetched.get(one.record.id) ?? []
                  existing.push({ ...decoded.value, bytes: inlined.value })
                  fetched.set(one.record.id, existing)
                }
                continue
              }
              if (required.includes(address)) {
                wanted.push(address)
                allAddresses.add(address)
              }
            }
            if (wanted.length > 0) neededByRecord.set(one.record.id, wanted)
          }
          if (allAddresses.size === 0) return fetched
          const held = new Set(
            yield* heldJournalContent({
              database,
              digests: [...allAddresses],
            }),
          )
          const toFetch = [...allAddresses].filter(
            (address) => !held.has(address),
          )
          const byAddress = new Map<string, Fetched>()
          if (toFetch.length > 0) {
            const results = yield* Effect.forEach(
              toFetch,
              (address) =>
                fetchOne(address).pipe(
                  Effect.map((piece) => [address, piece] as const),
                ),
              { concurrency: FETCH_CONTENT_CONCURRENCY },
            )
            for (const [address, piece] of results)
              if (Option.isSome(piece)) byAddress.set(address, piece.value)
          }
          for (const [recordId, addresses] of neededByRecord) {
            const pieces = fetched.get(recordId) ?? []
            for (const address of addresses) {
              const piece = byAddress.get(address)
              if (piece !== undefined) pieces.push(piece)
            }
            if (pieces.length > 0) fetched.set(recordId, pieces)
          }
          return fetched
        })
      const ownerScopeOf = (row: {
        readonly scopeKind: "context" | "space" | "collective"
        readonly scopeIdentityId: string
      }): FleetFactScope =>
        row.scopeKind === "space"
          ? {
              kind: "space",
              space: { kind: "space", spaceId: row.scopeIdentityId },
            }
          : row.scopeKind === "collective"
            ? {
                kind: "collective",
                collective: {
                  kind: "collective",
                  collectiveContextId: row.scopeIdentityId,
                },
              }
            : { kind: "context", context: personRef(row.scopeIdentityId) }
      const deferredContent = new Map<
        string,
        { readonly scope: FleetFactScope; readonly subject: string }
      >()
      const lazyBackoff = new Map<
        string,
        { readonly until: number; readonly attempts: number }
      >()
      const deferredSeedGate = yield* Semaphore.make(1)
      let deferredSeeded = false
      const ensureDeferredSeeded = Effect.suspend(() =>
        deferredSeeded
          ? Effect.void
          : deferredSeedGate.withPermits(1)(
              Effect.gen(function* () {
                if (deferredSeeded) return
                const rows = yield* database.db.all<{
                  readonly scopeKind: "context" | "space" | "collective"
                  readonly scopeIdentityId: string
                  readonly recordRef: string
                  readonly address: string
                }>(
                  sql`select r.scope_kind as scopeKind, r.scope_identity_id as scopeIdentityId, r.record_ref as recordRef, c.value as address from ${outerRecords} r, json_each(r.record_json, '$.body.content') c where r.owner = ${id} and r.state <> 'set_aside' and not exists (select 1 from ${outerJournalContent} jc where jc.digest = c.value)`,
                )
                for (const row of rows) {
                  if (
                    typeof row.address === "string" &&
                    row.address.startsWith("sha256:") &&
                    !deferredContent.has(row.address)
                  )
                    deferredContent.set(row.address, {
                      scope: ownerScopeOf(row),
                      subject: row.recordRef,
                    })
                }
                deferredSeeded = true
              }),
            ),
      )
      yield* registerLazyContentFetcher(database, id, (digests, hints) =>
        Effect.gen(function* () {
          const out = new Map<string, FleetFactJsonValue>()
          if (yield* client.inProcess) return out
          const candidates = digests.filter((address) =>
            address.startsWith("sha256:"),
          )
          if (candidates.length === 0) return out
          yield* ensureDeferredSeeded
          const now = yield* Clock.currentTimeMillis
          const toFetch: Array<{
            readonly address: string
            readonly fallback: {
              readonly scope: FleetFactScope
              readonly subject: string
            }
          }> = []
          for (const address of candidates) {
            const held = deferredContent.get(address)
            const hint = hints?.get(address)
            const fallback =
              held ??
              (hint !== undefined && hint.owner === id
                ? { scope: hint.scope, subject: hint.subject }
                : undefined)
            if (fallback === undefined) continue
            const failed = lazyBackoff.get(address)
            if (failed !== undefined && failed.until > now) continue
            toFetch.push({ address, fallback })
          }
          if (toFetch.length === 0) return out
          const results = yield* Effect.forEach(
            toFetch,
            ({ address, fallback }) =>
              Effect.gen(function* () {
                const pieceResult = yield* fetchOne(address).pipe(Effect.result)
                const piece = Result.isSuccess(pieceResult)
                  ? pieceResult.success
                  : Option.none<Fetched>()
                if (Option.isNone(piece)) {
                  const transient = Result.isFailure(pieceResult)
                  const attempts = (lazyBackoff.get(address)?.attempts ?? 0) + 1
                  const baseWait = transient
                    ? LAZY_FETCH_TRANSIENT_BACKOFF_INITIAL_MILLIS
                    : LAZY_FETCH_BACKOFF_INITIAL_MILLIS
                  const maxWait = transient
                    ? LAZY_FETCH_TRANSIENT_BACKOFF_LONGEST_MILLIS
                    : LAZY_FETCH_BACKOFF_LONGEST_MILLIS
                  const wait = Math.min(
                    baseWait * 2 ** Math.min(attempts - 1, 4),
                    maxWait,
                  )
                  lazyBackoff.set(address, {
                    until: (yield* Clock.currentTimeMillis) + wait,
                    attempts,
                  })
                  return
                }
                const target = piece.value.binding
                const stored = yield* withSqliteTransaction(
                  storeJournalContent({
                    database,
                    scope: target !== undefined ? target.scope : fallback.scope,
                    subject:
                      target !== undefined ? target.subject : fallback.subject,
                    objects: [piece.value.object],
                    ...(target !== undefined
                      ? { valueRef: piece.value.object.digest }
                      : {}),
                  }),
                  database,
                ).pipe(Effect.result)
                if (Result.isSuccess(stored)) {
                  deferredContent.delete(address)
                  lazyBackoff.delete(address)
                  out.set(address, piece.value.object.value)
                }
              }),
            { concurrency: 4 },
          )
          void results
          return out
        }).pipe(
          Effect.provideService(FleetEd25519Verifier, verifier),
          Effect.orElseSucceed(() => new Map<string, FleetFactJsonValue>()),
        ),
      )
      const leadContent = yield* Effect.serviceOption(LeadContent)
      const keepUntakenContent = (
        fetched: ReadonlyMap<string, ReadonlyArray<Fetched>>,
        skipped: ReadonlyMap<string, RecordFailed>,
      ) =>
        Option.isNone(leadContent)
          ? Effect.void
          : Effect.forEach(
              [...skipped.keys()].flatMap((recordId) => [
                ...(fetched.get(recordId) ?? []),
              ]),
              (piece) =>
                Effect.gen(function* () {
                  let offset = 0
                  for (;;) {
                    yield* leadContent.value.put(id, {
                      address: piece.object.digest,
                      size: piece.bytes.length,
                      offset,
                      bytes: piece.bytes.slice(
                        offset,
                        offset + CONTENT_PIECE_BYTES,
                      ),
                    })
                    offset += CONTENT_PIECE_BYTES
                    if (offset >= piece.bytes.length) return
                  }
                }).pipe(
                  Effect.catch((failure) =>
                    Effect.logWarning(
                      "This computer could not keep the content of a record it leaves untaken.",
                      {
                        owner: id,
                        address: piece.object.digest,
                        why: failure.message,
                      },
                    ),
                  ),
                ),
              { discard: true },
            )
      const taking = yield* Semaphore.make(1)
      const leftUntaken = yield* Queue.sliding<void>(1)
      const retryNow = yield* Queue.sliding<void>(1)
      let watched = 0
      const lookedThrough = Effect.suspend(() =>
        setIntakeLookedThrough(database, id, watched),
      )
      const updater = yield* Effect.serviceOption(OwnOuterUpdater)
      const untakenWhy = new Map<
        string,
        Pick<RecordFailed, "reason" | "updateRequired" | "code"> & {
          readonly space: string | null
          readonly revision: number
          readonly lane: string
        }
      >()
      const backoff = new Map<
        string,
        { readonly tries: number; readonly due: number }
      >()
      const behindSince = { at: 0 }
      const noteUntaken = (
        chunk: ReadonlyArray<Arrived>,
        skipped: ReadonlyMap<string, RecordFailed>,
        deferred: ReadonlySet<string>,
      ) =>
        Effect.gen(function* () {
          const progressed = new Set<string | null>()
          for (const one of chunk) {
            if (deferred.has(one.record.id)) continue
            const why = skipped.get(one.record.id)
            if (why === undefined) {
              progressed.add(one.record.body.space)
              untakenWhy.delete(one.record.id)
            } else
              untakenWhy.set(one.record.id, {
                space: one.record.body.space,
                reason: why.reason,
                updateRequired: why.updateRequired === true,
                ...(why.code === undefined ? {} : { code: why.code }),
                revision: one.revision,
                lane: intakeLaneOf(one.record),
              })
          }
          // A predecessor can arrive on watch or backfill, outside a retry
          // pass. Reconsider the blocked folds in its Space immediately.
          let wake = false
          for (const [recordId, why] of untakenWhy) {
            if (why.code !== "awaits_record" || !progressed.has(why.space))
              continue
            backoff.delete(recordId)
            wake = true
          }
          if (wake) yield* Queue.offer(retryNow, undefined)
          if (untakenWhy.size === 0) {
            behindSince.at = 0
            yield* setIntakeBehind(database, id, undefined)
            return
          }
          if (behindSince.at === 0)
            behindSince.at = yield* Clock.currentTimeMillis
          const counted = new Map<string, number>()
          let updateRequired = false
          for (const held of untakenWhy.values()) {
            counted.set(held.reason, (counted.get(held.reason) ?? 0) + 1)
            if (held.updateRequired) updateRequired = true
          }
          const [why] = [...counted].toSorted(
            (left, right) => right[1] - left[1],
          )[0] ?? ["", 0]
          yield* setIntakeBehind(database, id, {
            records: untakenWhy.size,
            updateRequired,
            why,
            since: new Date(behindSince.at).toISOString(),
          })
          if (updateRequired && Option.isSome(updater))
            yield* updater.value
              .heardNewer({
                kind: "unknown_record",
                why: "This build of Outer does not know a record kind on the lead’s feed.",
              })
              .pipe(Effect.forkDetach)
        })
      const refusalClass = (
        one: Arrived,
        chunk: ReadonlyArray<Arrived>,
        skipped: ReadonlyMap<string, RecordFailed>,
      ) =>
        Effect.gen(function* () {
          const entry = yield* decodeJournalEntryHeader({
            record: one.record,
            revision: one.revision,
          }).pipe(Effect.option)
          if (Option.isNone(entry)) return "gap" as const
          if (
            entry.value.stream?.family !== "task" ||
            entry.value.scope.kind !== "space"
          )
            return (yield* hasEarlierUntakenOrHeld(database, id, one.revision))
              ? ("gap" as const)
              : ("final" as const)
          const taskId = entry.value.subject
          const spaceId = journalScopeIdentityId(entry.value.scope)
          const backfill = yield* replica.backfillOf(owner)
          if (Option.isSome(backfill) && backfill.value.state === "running")
            return "gap" as const
          // The current transaction rolled back the chunk on refusal. Earlier
          // entries in it can commit on this pass and unlock the next retry.
          const takenThrough = yield* taskTakenThrough(database, id, taskId)
          const previous = yield* previousTaskRevision(
            database,
            id,
            taskId,
            one.revision,
          )
          if (
            previous === null ||
            takenThrough === null ||
            takenThrough < previous
          )
            return "gap" as const
          const comingInChunk = new Set(
            chunk
              .filter(
                (other) =>
                  other.revision < one.revision &&
                  !skipped.has(other.record.id),
              )
              .map((other) => other.record.id),
          )
          const earlierUntaken = yield* database.db
            .select({ itemId: outerLeadFeed.itemId })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, id),
                one.record.body.space === null
                  ? eq(outerLeadFeed.task, taskId)
                  : eq(outerLeadFeed.space, one.record.body.space),
                lt(outerLeadFeed.revision, one.revision),
                inArray(outerLeadFeed.kind, ["record", "set_aside"]),
                notExists(
                  database.db
                    .select({ recordId: outerRecords.recordId })
                    .from(outerRecords)
                    .where(
                      and(
                        eq(outerRecords.recordId, outerLeadFeed.itemId),
                        eq(outerRecords.revision, outerLeadFeed.revision),
                      ),
                    ),
                ),
              ),
            )
            .all()
          if (
            earlierUntaken.some(
              (row) => row.itemId === null || !comingInChunk.has(row.itemId),
            )
          )
            return "gap" as const
          const ahead = yield* database.db
            .select({ recordId: outerRecords.recordId })
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.scopeKind, "space"),
                eq(outerRecords.scopeIdentityId, spaceId),
                eq(outerRecords.recordRef, taskId),
                eq(outerRecords.stream, "task"),
                recordTakesEffect,
                gt(outerRecords.position, one.revision),
              ),
            )
            .limit(1)
            .all()
          if (ahead.length > 0) return "ahead" as const
          return (yield* hasEarlierUntakenOrHeld(database, id, one.revision))
            ? ("gap" as const)
            : ("final" as const)
        }).pipe(Effect.orElseSucceed(() => "gap" as const))
      const flushDeferredRefoldEntry = (
        taskId: string,
        reordered: DeferredRefold,
        lock: boolean,
      ) =>
        Effect.gen(function* () {
          const run = withSqliteTransaction(
            refoldRefusingInFeedOrder(database, {
              taskId,
              spaceId: reordered.spaceId,
            }),
            database,
          ).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
            Effect.result,
          )
          const result = yield* lock ? taking.withPermits(1)(run) : run
          if (Result.isFailure(result)) {
            yield* Effect.logWarning(
              "This computer could not refold a reordered Task in feed order after catch-up; it will retry shortly.",
              {
                owner: id,
                taskId,
                recordId: reordered.recordId,
                cause: reasonOf(Cause.fail(result.failure)),
              },
            )
            return
          }
          const { undone, refused } = result.success
          yield* Effect.forEach(
            refused,
            (entry) =>
              Effect.logInfo(
                "This computer set aside a record refused by its Journal kind or stream.",
                {
                  code: "record_refused_by_its_stream",
                  owner: id,
                  recordId: entry.recordId,
                  taskId,
                  kind: entry.kind,
                  message: entry.message,
                },
              ),
            { discard: true },
          )
          yield* Effect.forEach(undone, afterSetAsideUndone, { discard: true })
          if (refused.length > 0)
            yield* Effect.forkDetach(
              answerKeptTurnsWhenSettled({
                owner,
                spaceId: reordered.spaceId,
                taskId,
              }),
            )
          yield* applied({
            ruled: new Set(),
            admitted: new Set(),
            woken: new Set(["space"]),
          })
          if (
            (undone.length > 0 || refused.length > 0) &&
            untakenWhy.size > 0
          ) {
            backoff.clear()
            yield* Queue.offer(retryNow, undefined)
          }
        })
      const flushDeferredRefolds = (
        deferredRefolds: Map<string, DeferredRefold>,
        lock = true,
      ) =>
        Effect.gen(function* () {
          if (deferredRefolds.size === 0) return
          const pending = [...deferredRefolds.entries()]
          deferredRefolds.clear()
          for (const [taskId, reordered] of pending)
            yield* flushDeferredRefoldEntry(taskId, reordered, lock)
        })
      const takeChunkOnce = (
        chunk: ReadonlyArray<Arrived>,
        lazyAttachments: boolean,
        blocked: {
          readonly lanes: Set<string>
          readonly records: Set<string>
        },
        onPullTask?: (
          taskId: string,
        ) => Effect.Effect<
          boolean,
          never,
          Exclude<
            | Effect.Services<ReturnType<typeof take>>
            | Effect.Services<ReturnType<typeof answerKeptTurnsWhenSettled>>,
            FleetEd25519Verifier
          >
        >,
        deferredRefolds?: Map<string, DeferredRefold>,
      ) =>
        Effect.gen(function* () {
          const forceFetch = new Set<string>()
          const pulledTasks = new Set<string>()
          const toFetch = chunk.filter(
            (one) =>
              !intakeBlockedBy(one.record, blocked.lanes, blocked.records),
          )
          let fetched = yield* fetchContent(
            toFetch,
            lazyAttachments,
            forceFetch,
          )
          const skipped = new Map<string, RecordFailed>()
          const refusals = new Map<string, LocalRefusal>()
          const reordered = new Set<string>()
          for (;;) {
            const attempt = yield* withSqliteTransaction(
              take({
                database,
                self,
                arrived: chunk,
                fetched,
                skipped,
                lazyAttachments,
                refusals,
                reordered,
                ...(deferredRefolds === undefined
                  ? {}
                  : {
                      deferredRefoldTasks: new Set(deferredRefolds.keys()),
                      deferReorderedRefolds: true,
                    }),
                onDeferredBeforeCommit: (entries) => {
                  for (const entry of entries) {
                    deferredContent.set(entry.address, {
                      scope: entry.scope,
                      subject: entry.subject,
                    })
                    lazyBackoff.delete(entry.address)
                  }
                },
                blocked,
              }),
              database,
            ).pipe(
              Effect.provideService(FleetEd25519Verifier, verifier),
              Effect.result,
            )
            if (Result.isFailure(attempt)) {
              const failure = attempt.failure
              if (failure._tag !== "RecordFailed")
                return yield* Effect.fail(failure)
              const failedRecord = chunk.find(
                (one) => one.record.id === failure.recordId,
              )
              if (
                lazyAttachments &&
                failure.code === "content_missing" &&
                failedRecord !== undefined &&
                !forceFetch.has(failedRecord.record.id)
              ) {
                forceFetch.add(failedRecord.record.id)
                const extra = yield* fetchContent(
                  [failedRecord],
                  false,
                  forceFetch,
                )
                const merged = new Map(fetched)
                for (const [recId, pieces] of extra) merged.set(recId, pieces)
                fetched = merged
                continue
              }
              if (
                failure.code === "entry_refused" &&
                !refusals.has(failure.recordId)
              ) {
                refusals.set(failure.recordId, {
                  reason: REFUSED_BY_ITS_KIND,
                  message: failure.reason,
                })
                continue
              }
              if (
                onPullTask !== undefined &&
                !lazyAttachments &&
                failedRecord !== undefined &&
                failedRecord.record.body.task !== null &&
                !pulledTasks.has(failedRecord.record.body.task)
              ) {
                const taskId = failedRecord.record.body.task
                pulledTasks.add(taskId)
                if (yield* onPullTask(taskId)) continue
              }
              if (
                (failure.code === "domain_refused" ||
                  failure.code === undefined) &&
                failedRecord !== undefined &&
                !refusals.has(failure.recordId) &&
                !reordered.has(failure.recordId)
              ) {
                const decided = yield* refusalClass(
                  failedRecord,
                  chunk,
                  skipped,
                )
                if (decided === "final" && failure.code === "domain_refused") {
                  refusals.set(failure.recordId, {
                    reason: REFUSED_BY_ITS_STREAM,
                    message: failure.reason,
                  })
                  continue
                }
                if (decided === "ahead") {
                  reordered.add(failure.recordId)
                  continue
                }
              }
              if (skipped.has(failure.recordId))
                return yield* Effect.fail(failure)
              skipped.set(failure.recordId, failure)
              continue
            }
            const taken = attempt.success
            for (const address of taken.fetchedDigests) {
              deferredContent.delete(address)
              lazyBackoff.delete(address)
            }
            for (const entry of taken.deferredContent) {
              deferredContent.set(entry.address, {
                scope: entry.scope,
                subject: entry.subject,
              })
              lazyBackoff.delete(entry.address)
            }
            if (deferredRefolds !== undefined)
              for (const [taskId, entry] of taken.deferredReorderedTasks)
                deferredRefolds.set(taskId, entry)
            yield* Effect.forEach(
              taken.refusedHere,
              (refused) =>
                Effect.logInfo(
                  "This computer set aside a record refused by its Journal kind or stream.",
                  {
                    code: "record_refused_by_its_stream",
                    owner: id,
                    recordId: refused.recordId,
                    taskId: refused.taskId,
                    kind: refused.kind,
                    message: refused.message,
                  },
                ),
              { discard: true },
            )
            yield* Effect.forEach(taken.undone, afterSetAsideUndone, {
              discard: true,
            })
            yield* Effect.forEach(
              taken.setAsideTasks,
              ({ spaceId, taskId }) =>
                Effect.forkDetach(
                  answerKeptTurnsWhenSettled({ owner, spaceId, taskId }),
                ),
              { discard: true },
            )
            if (skipped.size > 0) {
              yield* keepUntakenContent(fetched, skipped)
              const kinds = new Map<string, number>()
              for (const { reason } of skipped.values())
                kinds.set(reason, (kinds.get(reason) ?? 0) + 1)
              yield* Effect.logInfo(
                "This computer leaves records from its lead untaken that it cannot read or fold yet, and takes them again later.",
                {
                  from: chunk[0]?.revision,
                  to: chunk.at(-1)?.revision,
                  kinds: Object.fromEntries(kinds),
                },
              )
              yield* Queue.offer(leftUntaken, undefined)
            } else if (taken.deferred.size > 0)
              yield* Queue.offer(leftUntaken, undefined)
            const stored = taken.stored
            if (Option.isSome(leadContent) && stored.length > 0)
              yield* leadContent.value
                .journalTook(id, stored)
                .pipe(
                  Effect.catch((failure) =>
                    Effect.logWarning(failure.message, { owner: id }),
                  ),
                )
            yield* applied(taken)
            yield* Effect.forEach(
              groupTurns(taken.turns),
              ({ spaceId, taskId, turnIds }) =>
                Effect.forkDetach(
                  takeKeptTurnsWhenSettled({
                    owner,
                    spaceId,
                    taskId,
                    turnIds,
                  }),
                ),
              { discard: true },
            )
            yield* noteUntaken(chunk, skipped, taken.deferred)
            for (const one of chunk) {
              if (
                !skipped.has(one.record.id) &&
                !taken.deferred.has(one.record.id)
              )
                continue
              blocked.lanes.add(intakeLaneOf(one.record))
              blocked.records.add(one.record.id)
            }
            if (
              (taken.undone.length > 0 || taken.refusedHere.length > 0) &&
              untakenWhy.size > 0
            ) {
              backoff.clear()
              yield* Queue.offer(retryNow, undefined)
            }
            return {
              skipped: new Set(skipped.keys()),
              deferred: taken.deferred,
            }
          }
        })
      const pullMissingTaskHistory = (taskId: string) =>
        Effect.gen(function* () {
          const bf = yield* replica
            .backfillOf(owner)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isNone(bf) || bf.value.state !== "running") return false
          const pulled = yield* pullTaskOnDemand(database, id, taskId)
          if (!pulled.inserted) return false
          const taskRowsUntaken = yield* database.db
            .select({
              revision: outerLeadFeed.revision,
              entryJson: outerLeadFeed.entryJson,
            })
            .from(outerLeadFeed)
            .where(
              and(
                eq(outerLeadFeed.owner, id),
                lte(outerLeadFeed.revision, bf.value.cutRevision),
                eq(outerLeadFeed.task, taskId),
                inArray(outerLeadFeed.kind, ["record", "set_aside"]),
                notExists(
                  database.db
                    .select({ recordId: outerRecords.recordId })
                    .from(outerRecords)
                    .where(
                      and(
                        eq(outerRecords.recordId, outerLeadFeed.itemId),
                        eq(outerRecords.revision, outerLeadFeed.revision),
                      ),
                    ),
                ),
              ),
            )
            .orderBy(asc(outerLeadFeed.revision))
            .all()
          const taskEntries = taskRowsUntaken.flatMap((row) =>
            Option.toArray(decodeFeedEntry(row.entryJson)),
          )
          if (taskEntries.length === 0) return false
          const taskBlocked = {
            lanes: new Set<string>(),
            records: new Set<string>(),
          }
          const taskArrived = arrivedOf(taskEntries)
          const taskDeferredRefolds =
            taskArrived.length > TAKE_AT_ONCE
              ? new Map<string, DeferredRefold>()
              : undefined
          yield* Effect.gen(function* () {
            for (const sub of chunksOf(taskArrived, TAKE_AT_ONCE))
              yield* takeChunkOnce(
                sub,
                true,
                taskBlocked,
                undefined,
                taskDeferredRefolds,
              )
          }).pipe(
            Effect.onExit((exit) =>
              taskDeferredRefolds === undefined ||
              (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
                ? Effect.void
                : flushDeferredRefolds(taskDeferredRefolds, false),
            ),
          )
          return true
        }).pipe(Effect.orElseSucceed(() => false))
      const takeChunk = (
        chunk: ReadonlyArray<Arrived>,
        lazyAttachments: boolean,
        blocked: {
          readonly lanes: Set<string>
          readonly records: Set<string>
        },
        deferredRefolds?: Map<string, DeferredRefold>,
      ) =>
        takeChunkOnce(
          chunk,
          lazyAttachments,
          blocked,
          lazyAttachments ? undefined : pullMissingTaskHistory,
          deferredRefolds,
        )
      const blockEarlierUntaken = (
        chunk: ReadonlyArray<Arrived>,
        blocked: {
          readonly lanes: Set<string>
          readonly records: Set<string>
        },
      ) =>
        Effect.gen(function* () {
          const inChunk = new Set(chunk.map((one) => one.record.id))
          const earliestInChunk = chunk[0]?.revision ?? Number.POSITIVE_INFINITY
          if (untakenWhy.size > 0) {
            for (const [recordId, held] of untakenWhy) {
              if (inChunk.has(recordId) || held.revision >= earliestInChunk)
                continue
              blocked.lanes.add(held.lane)
              blocked.records.add(recordId)
            }
          }
          const firstTaskRev = new Map<string, number>()
          const firstSpaceRev = new Map<string, number>()
          const firstCitedRev = new Map<string, number>()
          let firstOwnerRev: number | undefined
          let maxTaskRev = 0
          let maxSpaceRev = 0
          const seenInChunk = new Set<string>()
          for (const one of chunk) {
            const { record, revision } = one
            if (!intakeBlockedBy(record, blocked.lanes, blocked.records)) {
              if (record.body.task !== null) {
                const known = firstTaskRev.get(record.body.task)
                if (known === undefined || revision < known)
                  firstTaskRev.set(record.body.task, revision)
                if (revision > maxTaskRev) maxTaskRev = revision
              } else if (record.body.space === null) {
                if (firstOwnerRev === undefined || revision < firstOwnerRev)
                  firstOwnerRev = revision
              }
              if (record.body.space !== null) {
                const known = firstSpaceRev.get(record.body.space)
                if (known === undefined || revision < known)
                  firstSpaceRev.set(record.body.space, revision)
                if (revision > maxSpaceRev) maxSpaceRev = revision
              }
              for (const cited of record.body.cites) {
                if (seenInChunk.has(cited)) continue
                const known = firstCitedRev.get(cited)
                if (known === undefined || revision < known)
                  firstCitedRev.set(cited, revision)
              }
            }
            seenInChunk.add(record.id)
          }
          const notTaken = notExists(
            database.db
              .select({ recordId: outerRecords.recordId })
              .from(outerRecords)
              .where(
                and(
                  eq(outerRecords.recordId, outerLeadFeed.itemId),
                  eq(outerRecords.revision, outerLeadFeed.revision),
                ),
              ),
          )
          if (firstTaskRev.size > 0) {
            const rows = yield* database.db
              .select({
                task: outerLeadFeed.task,
                revision: min(outerLeadFeed.revision),
              })
              .from(outerLeadFeed)
              .where(
                and(
                  eq(outerLeadFeed.owner, id),
                  inArray(outerLeadFeed.task, [...firstTaskRev.keys()]),
                  lt(outerLeadFeed.revision, maxTaskRev),
                  inArray(outerLeadFeed.kind, ["record", "set_aside"]),
                  notTaken,
                ),
              )
              .groupBy(outerLeadFeed.task)
              .all()
            for (const row of rows) {
              if (row.task === null || row.revision === null) continue
              const first = firstTaskRev.get(row.task)
              if (first !== undefined && row.revision < first)
                blocked.lanes.add(`task:${row.task}`)
            }
          }
          if (firstSpaceRev.size > 0) {
            const rows = yield* database.db
              .select({
                space: outerLeadFeed.space,
                revision: min(outerLeadFeed.revision),
              })
              .from(outerLeadFeed)
              .where(
                and(
                  eq(outerLeadFeed.owner, id),
                  inArray(outerLeadFeed.space, [...firstSpaceRev.keys()]),
                  isNull(outerLeadFeed.task),
                  lt(outerLeadFeed.revision, maxSpaceRev),
                  inArray(outerLeadFeed.kind, ["record", "set_aside"]),
                  notTaken,
                ),
              )
              .groupBy(outerLeadFeed.space)
              .all()
            for (const row of rows) {
              if (row.space === null || row.revision === null) continue
              const first = firstSpaceRev.get(row.space)
              if (first !== undefined && row.revision < first)
                blocked.lanes.add(`space:${row.space}`)
            }
          }
          if (firstOwnerRev !== undefined) {
            const row = yield* database.db
              .select({ revision: outerLeadFeed.revision })
              .from(outerLeadFeed)
              .where(
                and(
                  eq(outerLeadFeed.owner, id),
                  isNull(outerLeadFeed.space),
                  isNull(outerLeadFeed.task),
                  lt(outerLeadFeed.revision, firstOwnerRev),
                  inArray(outerLeadFeed.kind, ["record", "set_aside"]),
                  notTaken,
                ),
              )
              .limit(1)
              .get()
            if (row !== undefined) blocked.lanes.add("owner")
          }
          if (firstCitedRev.size > 0) {
            const rows = yield* database.db
              .select({
                itemId: outerLeadFeed.itemId,
                revision: outerLeadFeed.revision,
              })
              .from(outerLeadFeed)
              .where(
                and(
                  eq(outerLeadFeed.owner, id),
                  inArray(outerLeadFeed.itemId, [...firstCitedRev.keys()]),
                  inArray(outerLeadFeed.kind, ["record", "set_aside"]),
                  notTaken,
                ),
              )
              .all()
            for (const row of rows) {
              if (row.itemId === null) continue
              const first = firstCitedRev.get(row.itemId)
              if (first !== undefined && row.revision < first)
                blocked.records.add(row.itemId)
            }
          }
        })
      const takeAll = (
        arrived: ReadonlyArray<Arrived>,
        options?: {
          readonly lazyAttachments?: boolean
          readonly respectUntaken?: boolean
          readonly deferredRefolds?: Map<string, DeferredRefold>
          readonly blocked?: {
            readonly lanes: Set<string>
            readonly records: Set<string>
          }
        },
      ) =>
        Effect.gen(function* () {
          const lazyAttachments = options?.lazyAttachments === true
          const skipped = new Set<string>()
          const deferred = new Set<string>()
          const blocked = options?.blocked ?? {
            lanes: new Set<string>(),
            records: new Set<string>(),
          }
          const localDeferredRefolds =
            options?.deferredRefolds === undefined &&
            arrived.length > TAKE_AT_ONCE
              ? new Map<string, DeferredRefold>()
              : undefined
          const deferredRefolds =
            options?.deferredRefolds ?? localDeferredRefolds
          yield* Effect.gen(function* () {
            for (const chunk of chunksOf(arrived, TAKE_AT_ONCE)) {
              const result = yield* taking.withPermits(1)(
                Effect.gen(function* () {
                  const existingRows = yield* database.db
                    .select({
                      recordId: outerRecords.recordId,
                      revision: outerRecords.revision,
                      state: outerRecords.state,
                    })
                    .from(outerRecords)
                    .where(
                      inArray(
                        outerRecords.recordId,
                        chunk.map((one) => one.record.id),
                      ),
                    )
                    .all()
                  const existingById = new Map(
                    existingRows.map((row) => [row.recordId, row]),
                  )
                  const pending = chunk.filter((one) => {
                    const existing = existingById.get(one.record.id)
                    if (existing === undefined) return true
                    const alreadyApplied =
                      existing.revision === one.revision &&
                      (one.setAside === null
                        ? existing.state === "confirmed"
                        : existing.state === "set_aside")
                    if (!alreadyApplied) return true
                    untakenWhy.delete(one.record.id)
                    backoff.delete(one.record.id)
                    return false
                  })
                  if (pending.length === 0)
                    return {
                      skipped: new Set<string>(),
                      deferred: new Set<string>(),
                    }
                  if (options?.respectUntaken === true)
                    yield* blockEarlierUntaken(pending, blocked)
                  return yield* takeChunk(
                    pending,
                    lazyAttachments,
                    blocked,
                    deferredRefolds,
                  )
                }),
              )
              for (const recordId of result.skipped) skipped.add(recordId)
              for (const recordId of result.deferred) deferred.add(recordId)
            }
          }).pipe(
            Effect.onExit((exit) =>
              localDeferredRefolds === undefined ||
              (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
                ? Effect.void
                : flushDeferredRefolds(localDeferredRefolds),
            ),
          )
          return { skipped, deferred }
        })
      const handle = (frame: LeadWatchFrame) =>
        Effect.gen(function* () {
          if (frame.kind === "refused" || frame.kind === "snapshot")
            return yield* new IntakeStopped({
              message:
                frame.kind === "refused"
                  ? `This computer's own copy of the feed refused the watch: ${frame.message}`
                  : "This computer's own copy of the feed answered with a snapshot.",
            })
          if (frame.kind === "caught_up") {
            watched = Math.max(watched, frame.revision)
            localCaughtUp = true
            if (!(yield* isConnectionFollowingUnsynced(database, id)))
              yield* flushDeferred
            return yield* lookedThrough
          }
          if (frame.kind !== "entries") return yield* lookedThrough
          const arrived = arrivedOf(frame.entries)
          if (arrived.length > 0) {
            // The local watch also delivers newly installed tip and backfill records.
            // They have the same attachment policy as the history worker, even if
            // the last page finished before this watch frame was handled.
            const backfill = yield* replica.backfillOf(owner)
            const cut = Option.isSome(backfill) ? backfill.value.cutRevision : 0
            const history = arrived.filter((one) => one.revision <= cut)
            const live = arrived.filter((one) => one.revision > cut)
            const blocked = {
              lanes: new Set<string>(),
              records: new Set<string>(),
            }
            const deferredRefolds =
              arrived.length > TAKE_AT_ONCE
                ? new Map<string, DeferredRefold>()
                : undefined
            yield* Effect.gen(function* () {
              if (history.length > 0)
                yield* takeAll(history, {
                  lazyAttachments: true,
                  respectUntaken: true,
                  blocked,
                  ...(deferredRefolds === undefined ? {} : { deferredRefolds }),
                })
              if (live.length > 0)
                yield* takeAll(live, {
                  respectUntaken: true,
                  blocked,
                  ...(deferredRefolds === undefined ? {} : { deferredRefolds }),
                })
            }).pipe(
              Effect.onExit((exit) =>
                deferredRefolds === undefined ||
                (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
                  ? Effect.void
                  : flushDeferredRefolds(deferredRefolds),
              ),
            )
          }
          watched = Math.max(watched, frame.entries.at(-1)?.revision ?? watched)
          return yield* lookedThrough
        })
      const backfillIntakePass = Effect.gen(function* () {
        const bf = yield* replica
          .backfillOf(owner)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(bf)) return
        const deferredRefolds = new Map<string, DeferredRefold>()
        yield* Effect.gen(function* () {
          let after = 0
          for (;;) {
            const rows = yield* untakenEntries(
              database,
              id,
              after,
              bf.value.cutRevision,
            )
            if (rows.length === 0) break
            const entries: Array<LeadFeedEntry> = []
            for (const row of rows) {
              after = Math.max(after, row.revision)
              for (const entry of Option.toArray(
                decodeFeedEntry(row.entryJson),
              ))
                entries.push(entry)
            }
            if (entries.length > 0)
              yield* takeAll(arrivedOf(entries), {
                lazyAttachments: true,
                respectUntaken: true,
                deferredRefolds,
              })
            if (rows.length < LEAD_MAX_WATCH_ENTRIES) break
          }
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
              ? Effect.void
              : flushDeferredRefolds(deferredRefolds),
          ),
        )
      })
      const retryPassOnce = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const seen = new Set<string>()
        const blockedLanes = new Set<string>()
        const blockedRecords = new Set<string>()
        const deferredRefolds = new Map<string, DeferredRefold>()
        let progressed = false
        let after = 0
        const bf = yield* replica
          .backfillOf(owner)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        const backfillCut = Option.isSome(bf) ? bf.value.cutRevision : 0
        yield* Effect.gen(function* () {
          for (;;) {
            const rows = yield* untakenEntries(database, id, after, watched)
            const dueBackfill: Array<LeadFeedEntry> = []
            const dueLive: Array<LeadFeedEntry> = []
            // A later backed-off entry in this page cannot block an earlier due one.
            const pageBlocked = {
              lanes: new Set(blockedLanes),
              records: new Set(blockedRecords),
            }
            for (const row of rows) {
              after = Math.max(after, row.revision)
              for (const entry of Option.toArray(
                decodeFeedEntry(row.entryJson),
              )) {
                if (
                  entry.item.kind !== "record" &&
                  entry.item.kind !== "set_aside"
                )
                  continue
                const record = entry.item.record
                seen.add(record.id)
                if (
                  intakeBlockedBy(record, blockedLanes, blockedRecords) ||
                  (untakenWhy.get(record.id)?.code === "awaits_record" &&
                    record.body.cites.some(
                      (parent) => (backoff.get(parent)?.due ?? 0) > now,
                    ))
                ) {
                  blockedLanes.add(intakeLaneOf(record))
                  blockedRecords.add(record.id)
                  continue
                }
                if ((backoff.get(record.id)?.due ?? 0) > now) {
                  blockedLanes.add(intakeLaneOf(record))
                  blockedRecords.add(record.id)
                  continue
                }
                if (backfillCut > 0 && entry.revision <= backfillCut)
                  dueBackfill.push(entry)
                else dueLive.push(entry)
              }
            }
            const due = [...dueBackfill, ...dueLive]
            if (due.length > 0) {
              const leftBackfill =
                dueBackfill.length > 0
                  ? yield* takeAll(arrivedOf(dueBackfill), {
                      lazyAttachments: true,
                      blocked: pageBlocked,
                      deferredRefolds,
                    })
                  : { skipped: new Set<string>(), deferred: new Set<string>() }
              const leftLive =
                dueLive.length > 0
                  ? yield* takeAll(arrivedOf(dueLive), {
                      lazyAttachments: false,
                      blocked: pageBlocked,
                      deferredRefolds,
                    })
                  : { skipped: new Set<string>(), deferred: new Set<string>() }
              const left = {
                skipped: new Set([
                  ...leftBackfill.skipped,
                  ...leftLive.skipped,
                ]),
                deferred: new Set([
                  ...leftBackfill.deferred,
                  ...leftLive.deferred,
                ]),
              }
              if (left.skipped.size + left.deferred.size < due.length)
                progressed = true
              for (const entry of due) {
                if (
                  entry.item.kind !== "record" &&
                  entry.item.kind !== "set_aside"
                )
                  continue
                const record = entry.item.record
                if (left.deferred.has(record.id)) {
                  blockedLanes.add(intakeLaneOf(record))
                  blockedRecords.add(record.id)
                  continue
                }
                if (!left.skipped.has(record.id)) {
                  backoff.delete(record.id)
                  continue
                }
                blockedLanes.add(intakeLaneOf(record))
                blockedRecords.add(record.id)
                const tries = (backoff.get(record.id)?.tries ?? 0) + 1
                backoff.set(record.id, {
                  tries,
                  due:
                    now +
                    Math.min(
                      Duration.toMillis(RETRY_UNTAKEN_AFTER) * 2 ** (tries - 1),
                      RETRY_UNTAKEN_LONGEST_MILLIS,
                    ),
                })
              }
            }
            if (rows.length < LEAD_MAX_WATCH_ENTRIES) break
          }
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
              ? Effect.void
              : flushDeferredRefolds(deferredRefolds),
          ),
        )
        for (const recordId of backoff.keys())
          if (!seen.has(recordId)) backoff.delete(recordId)
        return progressed
      })
      const retryPass = Effect.gen(function* () {
        for (;;) {
          if (!(yield* retryPassOnce)) return
          if (backoff.size === 0) return
          backoff.clear()
        }
      })
      const retry = Effect.gen(function* () {
        for (;;) {
          const passed = yield* retryPass.pipe(
            Effect.as(true),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning(
                    "This computer could not take again the records it left untaken this time; it tries again shortly.",
                    { owner: id, cause: Cause.pretty(cause) },
                  ).pipe(Effect.as(false)),
            ),
          )
          const askedAgain = yield* Effect.raceFirst(
            Effect.sleep(RETRY_UNTAKEN_AFTER).pipe(Effect.as(false)),
            Queue.take(retryNow).pipe(Effect.as(true)),
          )
          if (!askedAgain && passed && backoff.size === 0)
            yield* Effect.raceFirst(
              Queue.take(leftUntaken),
              Queue.take(retryNow),
            )
        }
      })
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.gen(function* () {
            yield* sender.nextSetAsideUndone(owner)
            backoff.clear()
            yield* Queue.offer(retryNow, undefined)
          }),
        ),
      )
      const linked = yield* PubSub.subscribe(yield* leadLinkedHub(database))
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.gen(function* () {
            if ((yield* PubSub.take(linked)) !== id) return
            lazyBackoff.clear()
            for (const recordId of backoff.keys()) {
              const why = untakenWhy.get(recordId)
              if (why === undefined || why.code === "content_missing")
                backoff.delete(recordId)
            }
            yield* Queue.offer(retryNow, undefined)
            if (
              localCaughtUp &&
              !(yield* isConnectionFollowingUnsynced(database, id))
            )
              yield* flushDeferred
          }),
        ),
      )
      const resync = yield* PubSub.subscribe(yield* leadResyncHub(database))
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.gen(function* () {
            if ((yield* PubSub.take(resync)) !== id) return
            backoff.clear()
            const faults = localComputerSyncFaults(database, id) ?? []
            const stalledTasks = [
              ...new Set(faults.flatMap((fault) => fault.tasks)),
            ]
            if (stalledTasks.length > 0) {
              const rows = yield* database.db
                .select({
                  recordRef: outerRecords.recordRef,
                  scopeIdentityId: outerRecords.scopeIdentityId,
                  recordId: outerRecords.recordId,
                })
                .from(outerRecords)
                .where(
                  and(
                    eq(outerRecords.owner, id),
                    eq(outerRecords.scopeKind, "space"),
                    eq(outerRecords.stream, "task"),
                    inArray(outerRecords.recordRef, stalledTasks),
                  ),
                )
                .all()
              const toRefold = new Map<string, DeferredRefold>()
              for (const row of rows)
                if (!toRefold.has(row.recordRef))
                  toRefold.set(row.recordRef, {
                    spaceId: row.scopeIdentityId,
                    recordId: row.recordId,
                  })
              if (toRefold.size > 0) yield* flushDeferredRefolds(toRefold)
            }
            yield* Queue.offer(retryNow, undefined)
            if (
              localCaughtUp &&
              !(yield* isConnectionFollowingUnsynced(database, id))
            )
              yield* flushDeferred
          }),
        ),
      )
      const backfilled = yield* PubSub.subscribe(
        yield* backfillArrivedHub(database),
      )
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.gen(function* () {
            if ((yield* PubSub.take(backfilled)) !== id) return
            yield* backfillIntakePass.pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.failCause(cause)
                  : Effect.logWarning(
                      "This computer could not fold a backfilled batch yet; it tries again shortly.",
                      { owner: id, cause: Cause.pretty(cause) },
                    ),
              ),
            )
          }),
        ),
      )
      yield* Effect.forkScoped(retry)
      for (;;) {
        const pass = Effect.gen(function* () {
          const start = yield* newestTaken(database, id, self)
          watched = start
          yield* lookedThrough
          yield* Queue.offer(leftUntaken, undefined)
          const after = yield* replica.cursorAt(owner, start)
          return yield* Stream.runForEach(client.watch({ after }), handle)
        })
        const ended = yield* Effect.raceFirst(
          pass.pipe(
            Effect.as({
              rolledBack: false,
              why: "the watch of this computer's copy of the feed ended",
            }),
          ),
          rolledBackFor(rollbacks, id).pipe(
            Effect.as({
              rolledBack: true,
              why: "this computer's copy of the feed was rolled back",
            }),
          ),
        ).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.succeed({
                  rolledBack: false,
                  why: Cause.pretty(cause).split("\n")[0] ?? "",
                }),
          ),
        )
        yield* Effect.logInfo(
          "This computer takes its owner's records from the feed again.",
          { owner: id, why: ended.why },
        )
        if (ended.rolledBack) {
          yield* taking.withPermits(1)(
            Effect.gen(function* () {
              localCaughtUp = false
              deferredRuled.clear()
              deferredAdmitted.clear()
              yield* setTipIntakeReady(database, id, false)
              backoff.clear()
              untakenWhy.clear()
              behindSince.at = 0
              yield* setIntakeLookedThrough(database, id, 0)
              yield* setIntakeBehind(database, id, undefined)
            }),
          )
          yield* Queue.offer(retryNow, undefined)
        } else yield* Effect.sleep(TRY_AGAIN_AFTER)
      }
    }),
  )
