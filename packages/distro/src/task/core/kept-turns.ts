import { personRef } from "@outer/gate/contracts/context-identity"
import { fleetOwnerFactScope } from "@outer/gate/contracts/fleet-fact"
import type { LeadOwner } from "@outer/gate/contracts/lead"
import type { TaskView } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, ne, sql } from "drizzle-orm"
import { Cause, Duration, Effect, Option, Schema } from "effect"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { conversationTurnKind } from "#outer/conversation/conversation-kinds"
import { executionInputs } from "#outer/execution-core/schema"
import { resolveJournalEntry } from "#outer/journal/content"
import { journalSpaceScope } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { readJournalSubjectRecords } from "#outer/journal/read"
import { readJournalEntries } from "#outer/journal/record-reads"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import {
  personTurnRefusedKind,
  RefusedTurnSchema,
} from "#outer/journal/person-turn-refused-kind"
import { outerRecords } from "#outer/lead/records-schema"
import { TaskHolders } from "#outer/lead/task-holders"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { TaskQueryService } from "#outer/task/queries/service"

const KEPT_TURN_SETTLES = Duration.seconds(2)

const takenTurns = (
  taskId: string,
  turnIds: ReadonlyArray<string>,
  queued: "taken" | "waiting" = "taken",
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({ ref: executionInputs.ref })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, taskId),
          inArray(executionInputs.kind, ["turn", "answer"]),
          inArray(executionInputs.ref, [...turnIds]),
          queued === "waiting"
            ? ne(executionInputs.state, "queued")
            : undefined,
        ),
      )
      .all()
    return new Set(rows.map((row) => row.ref))
  })

const SteeringSchema = Schema.Struct({
  steering: Schema.Struct({ commandKey: Schema.NonEmptyString }),
})

const FollowsUpSchema = Schema.Struct({
  steering: Schema.Struct({ followsUp: Schema.NonEmptyString }),
})

const placedAs = (task: TaskView, turnId: string) =>
  Option.isSome(
    Schema.decodeUnknownOption(FollowsUpSchema)(
      task.content.turns.find((turn) => turn.turnId === turnId)?.metadata,
    ),
  )
    ? ("followUp" as const)
    : ("steer" as const)

const setAsideHere = (input: {
  readonly spaceId: string
  readonly taskId: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ recordId: outerRecords.recordId })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.scopeKind, "space"),
          eq(outerRecords.scopeIdentityId, input.spaceId),
          eq(outerRecords.recordRef, input.taskId),
          sql`${outerRecords.state} = 'set_aside'`,
        ),
      )
      .limit(1)
      .get()
    return row !== undefined
  })

const closedOnName = (personId: string, computerId: string | undefined) =>
  Effect.gen(function* () {
    if (computerId === undefined) return "another computer"
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    if (Option.isNone(pairings)) return "another computer"
    const pair = yield* pairings.value
      .getPairedComputerByPeer({ personId, peerComputerId: computerId })
      .pipe(Effect.orElseSucceed(() => null))
    return pair?.peer.displayName ?? "another computer"
  })

const settledOn = (task: TaskView) =>
  Effect.gen(function* () {
    const entryRef = task.settlement?.entryRef
    if (entryRef !== undefined) {
      const database = yield* SqliteGatewayDatabase
      const row = yield* database.db
        .select({ author: outerRecords.authorComputerId })
        .from(outerRecords)
        .where(eq(outerRecords.recordId, entryRef))
        .get()
      if (row !== undefined) return row.author
    }
    return task.attempts.at(-1)?.place?.host?.computerId
  })

const recordNotTaken = (input: {
  readonly taskId: string
  readonly turnIds: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const found = yield* queries.getTask(input.taskId)
    if (Option.isNone(found)) return
    const task = found.value
    if (task.settlement?.lifecycle !== "terminal") return
    const closedBy = yield* settledOn(task)
    const journal = yield* Journal
    for (const turnId of input.turnIds) {
      const turn = task.content.turns.find((one) => one.turnId === turnId)
      const personId = turn?.origin.personId
      if (turn === undefined || personId === undefined) continue
      const person = personRef(personId)
      const where = yield* closedOnName(personId, closedBy)
      const commandId = Option.match(
        Schema.decodeUnknownOption(SteeringSchema)(turn.metadata),
        {
          onNone: () => turnId,
          onSome: (metadata) => metadata.steering.commandKey,
        },
      )
      const value = yield* personTurnRefusedKind.encode(
        Schema.decodeUnknownSync(RefusedTurnSchema)({
          commandId,
          target: input.taskId,
          turnId,
          message: `This Task was closed on ${where} before this message reached it, so the message was not taken.`,
          requestedAt: turn.origin.occurredAt,
          submission: turn.submission,
        }),
      )
      yield* journal.commit({
        owner: person,
        kind: personTurnRefusedKind.kind,
        subject: input.taskId,
        idempotencyKey: `${commandId}:kept-turn-not-taken`,
        input: value,
        author: { kind: "runtime", for: person },
        decide: Effect.succeed([
          {
            kind: personTurnRefusedKind,
            value,
            changes: [],
            causes: [],
            content: [],
          },
        ]),
      })
      yield* Effect.logInfo(
        "A kept turn reached a Task another computer closed before it; it is shown as not taken.",
        {
          code: "kept_turn_not_taken",
          taskId: input.taskId,
          turnId,
          closedOn: closedBy,
        },
      )
    }
  })

const takeKeptTurns = (input: {
  readonly owner: LeadOwner
  readonly taskId: string
  readonly spaceId: string
  readonly turnIds: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const holders = yield* Effect.serviceOption(TaskHolders)
    const scheduler = yield* Effect.serviceOption(AttemptSchedulerService)
    if (Option.isNone(holders) || Option.isNone(scheduler)) return
    const self = yield* holders.value.computer
    const heldElsewhere = holders.value
      .holder({ owner: input.owner, taskId: input.taskId })
      .pipe(
        Effect.map(
          Option.match({
            onNone: () => Option.none<boolean>(),
            onSome: (holder) => Option.some(holder.computer !== self),
          }),
        ),
      )
    const held = yield* heldElsewhere
    if (Option.isSome(held) && held.value) return
    if (Option.isNone(held)) {
      const free = yield* holders.value.freeClaimIn({
        owner: input.owner,
        spaceId: input.spaceId,
      })
      if (free.kind === "after") {
        yield* Effect.sleep(Duration.millis(free.ms))
        const after = yield* heldElsewhere
        if (Option.isSome(after) && after.value) return
      }
    }
    const taken = yield* takenTurns(input.taskId, input.turnIds)
    const kept = input.turnIds.filter((turnId) => !taken.has(turnId))
    if (kept.length === 0) return
    const task = yield* (yield* TaskQueryService).getTask(input.taskId)
    if (Option.isNone(task)) return
    yield* scheduler.value.acceptLateEntries({
      taskId: input.taskId,
      unanswered: kept.map((turnId) => ({
        turnId,
        whenBusy: placedAs(task.value, turnId),
      })),
      record: () => Effect.void,
    })
    const takenNow = yield* takenTurns(input.taskId, kept)
    const notTaken = kept.filter((turnId) => !takenNow.has(turnId))
    yield* Effect.logInfo(
      "This computer took the kept turns of a Task that no standing Attempt took.",
      {
        code: "kept_turns_taken",
        taskId: input.taskId,
        taken: kept.filter((turnId) => takenNow.has(turnId)),
        notTaken,
      },
    )
    if (notTaken.length > 0)
      yield* recordNotTaken({ taskId: input.taskId, turnIds: notTaken })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "This computer could not take the kept turns of a Task.",
            { taskId: input.taskId, cause: Cause.pretty(cause) },
          ),
    ),
  )

const turnsThatMayBeKept = (input: {
  readonly taskId: string
  readonly spaceId: string
  readonly turnIds: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const task = yield* (yield* TaskQueryService).getTask(input.taskId)
    if (Option.isNone(task)) return []
    if (yield* setAsideHere(input))
      return (yield* keptTurnsOfTask(task.value, "taken", input.turnIds)).map(
        (turn) => turn.turnId,
      )
    const channel = new Set(
      task.value.content.turns.flatMap((turn) =>
        turn.origin.from.kind === "channel" ? [turn.turnId] : [],
      ),
    )
    return input.turnIds.filter((turnId) => channel.has(turnId))
  })

export const takeKeptTurnsWhenSettled = (input: {
  readonly owner: LeadOwner
  readonly taskId: string
  readonly spaceId: string
  readonly turnIds: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    yield* Effect.sleep(KEPT_TURN_SETTLES)
    const turnIds = yield* turnsThatMayBeKept(input)
    if (turnIds.length === 0) return
    yield* takeKeptTurns({ ...input, turnIds })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "This computer could not look at the turns that reached a Task from another computer.",
            { taskId: input.taskId, cause: Cause.pretty(cause) },
          ),
    ),
  )

const refusedTurnIds = (personId: string, taskId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* readJournalSubjectRecords({
      database,
      scope: fleetOwnerFactScope(personRef(personId)),
      groups: [personTurnRefusedKind.group],
      subject: taskId,
    })
    const refused = new Set<string>()
    for (const row of rows) {
      const entry = yield* decodeStoredRecord(row.recordJson).pipe(
        Effect.flatMap((record) =>
          resolveJournalEntry({ record, revision: row.revision }, database),
        ),
      )
      if (entry.kind !== personTurnRefusedKind.kind) continue
      const value = yield* Schema.decodeUnknownEffect(RefusedTurnSchema)(
        entry.value,
      )
      if (value.target === taskId) refused.add(value.turnId)
    }
    return refused
  })

const keptTurnsOfTask = (
  task: TaskView,
  queued: "taken" | "waiting" = "taken",
  candidates?: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const wanted = candidates === undefined ? undefined : new Set(candidates)
    const taskId = task.taskId
    const initial = task.turnRefs[0]
    const turns = task.content.turns.filter(
      (turn) =>
        (wanted === undefined || wanted.has(turn.turnId)) &&
        (turn.origin.from.kind === "person" ||
          turn.origin.from.kind === "channel") &&
        !(
          initial?.kind === "task_turn" &&
          initial.taskId === turn.taskId &&
          initial.turnId === turn.turnId
        ),
    )
    if (turns.length === 0) return []
    const taken = yield* takenTurns(
      taskId,
      turns.map((turn) => turn.turnId),
      queued,
    )
    const untaken = turns.filter((turn) => !taken.has(turn.turnId))
    if (untaken.length === 0) return []
    const refused = new Set<string>()
    for (const personId of new Set(
      untaken.flatMap((turn) =>
        turn.origin.personId === undefined ? [] : [turn.origin.personId],
      ),
    ))
      for (const turnId of yield* refusedTurnIds(personId, taskId))
        refused.add(turnId)
    return untaken.filter((turn) => !refused.has(turn.turnId))
  })

export const turnsToCarryOn = (task: TaskView, followUps: boolean) =>
  keptTurnsOfTask(task, "waiting").pipe(
    Effect.map((turns) =>
      turns.flatMap((turn) =>
        followUps ||
        Option.isNone(
          Schema.decodeUnknownOption(FollowsUpSchema)(turn.metadata),
        )
          ? [turn.turnId]
          : [],
      ),
    ),
  )

export const keptTurnsOf = (
  taskId: string,
  candidates?: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const found = yield* queries.getTask(taskId)
    if (Option.isNone(found)) return []
    return (yield* keptTurnsOfTask(found.value, "taken", candidates)).map(
      (turn) => turn.turnId,
    )
  })

const decodeTurnOfEntry = Schema.decodeUnknownOption(
  Schema.Struct({ turnId: Schema.NonEmptyString }),
)

export const channelTurnWaitsFrom = (input: {
  readonly taskId: string
  readonly spaceId: string
  readonly computerId: string
}) =>
  Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const found = yield* queries.getTask(input.taskId)
    if (Option.isNone(found)) return false
    const kept = new Set(
      (yield* keptTurnsOfTask(found.value, "waiting")).flatMap((turn) =>
        turn.origin.from.kind === "channel" ? [turn.turnId] : [],
      ),
    )
    if (kept.size === 0) return false
    const entries = yield* readJournalEntries({
      database: yield* SqliteGatewayDatabase,
      scope: journalSpaceScope(input.spaceId),
      groups: [conversationTurnKind.group],
      subject: input.taskId,
      recordSchemaVersions: conversationTurnKind.recordSchemaVersions,
    })
    return entries.some(
      (entry) =>
        entry.kind === conversationTurnKind.kind &&
        entry.writtenBy.computer.computerId === input.computerId &&
        Option.exists(decodeTurnOfEntry(entry.value), (value) =>
          kept.has(value.turnId),
        ),
    )
  })

export const answerKeptTurns = (input: {
  readonly owner: LeadOwner
  readonly taskId: string
  readonly spaceId: string
  readonly candidates?: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const turnIds = yield* keptTurnsOf(input.taskId, input.candidates)
    if (turnIds.length === 0) return
    yield* takeKeptTurns({ ...input, turnIds })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "This computer could not look for the kept turns of a Task.",
            { taskId: input.taskId, cause: Cause.pretty(cause) },
          ),
    ),
  )

export const answerKeptTurnsWhenSettled = (input: {
  readonly owner: LeadOwner
  readonly taskId: string
  readonly spaceId: string
}) =>
  Effect.sleep(KEPT_TURN_SETTLES).pipe(Effect.andThen(answerKeptTurns(input)))
