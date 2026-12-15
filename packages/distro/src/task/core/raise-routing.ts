import {
  heldTurnDueAt,
  heldTurnOutcome,
} from "#outer/task/core/held-turn-outcome"
import {
  type RaiseClosedReason,
  RaiseClosedReasonSchema,
  RaiseKindSchema,
  type RaiseOrigin,
  RaiseOriginSchema,
  type RaisePayload,
  type RaiseRecord,
  type RaiseRoute,
  type RaiseRouteOutcome,
  RaiseRouteSchema,
  type RaiseState,
  RaiseStateSchema,
  type RaiseText,
  type TaskRaised,
  type TaskRaiseStep,
} from "@outer/gate/contracts/raise"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { tableReadFamily } from "#outer/database/table-read-cache"
import type { FleetFactJsonValue } from "@outer/gate/contracts/fleet-fact"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { Journal } from "#outer/journal/journal"
import {
  journalHeldElsewhereIn,
  journalSeatRefusedIn,
} from "#outer/journal/commit-refusal"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import { commitTaskEntry } from "#outer/task/persistence/task-stream"
import {
  taskRaiseClosedKind,
  taskRaiseCountedKind,
  taskRaisedKind,
  taskRaiseSteppedKind,
} from "#outer/task/persistence/raise-stream"
import type { TaskRecord, TaskView } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, asc, desc, eq, inArray } from "drizzle-orm"
import { Data, Effect, Option, Schema, type Types } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { outerTaskRaises } from "#outer/database/task-raise-schema"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import {
  questionTakerAbove,
  takesQuestionTurn,
} from "#outer/task/core/question-rise"
import { receiverCouldNotReceive } from "#outer/task/core/channel-receiver"
import { startedFromTaskIdOf } from "#outer/task/core/started-from"
import { executionInputs } from "#outer/execution-core/schema"
import { withdrawStaleTaskRaiseInputs } from "#outer/task/core/raise-turn-status"
import type * as Crypto from "@outer/utils/crypto"

const withdrawQueuedRaiseTurns = Effect.gen(function* () {
  const conversations = yield* Effect.serviceOption(ConversationReader)
  if (Option.isNone(conversations)) return
  const database = yield* SqliteGatewayDatabase
  const queued = yield* database.db
    .select({ taskId: executionInputs.taskId, ref: executionInputs.ref })
    .from(executionInputs)
    .where(
      and(
        eq(executionInputs.kind, "turn"),
        eq(executionInputs.state, "queued"),
      ),
    )
    .all()
  if (queued.length === 0) return
  const byTask = new Map<string, Array<string>>()
  for (const row of queued) {
    const existing = byTask.get(row.taskId)
    if (existing === undefined) byTask.set(row.taskId, [row.ref])
    else existing.push(row.ref)
  }
  for (const [taskId, turnIds] of byTask) {
    const turns = yield* conversations.value.turns({ taskId, turnIds }).pipe(
      Effect.map((items) =>
        [...items.values()].flatMap((item) =>
          item.turn === null ? [] : [item.turn],
        ),
      ),
      Effect.orElseSucceed(() => []),
    )
    if (turns.length === 0) continue
    yield* withdrawStaleTaskRaiseInputs({ database, taskId, turns })
  }
}).pipe(Effect.orDie)

type RaiseRow = typeof outerTaskRaises.$inferSelect

const OPEN_STATES: ReadonlyArray<RaiseState> = ["open", "with_person"]

export class RaiseRefused extends Data.TaggedError("RaiseRefused")<{
  readonly code: string
  readonly message: string
}> {}

const RaiseRowValuesSchema = Schema.Struct({
  kind: RaiseKindSchema,
  origin: RaiseOriginSchema,
  state: RaiseStateSchema,
  closedReason: Schema.NullOr(RaiseClosedReasonSchema),
  route: Schema.fromJsonString(RaiseRouteSchema),
})

function raiseRecordOf(row: RaiseRow) {
  return Effect.gen(function* () {
    const values = yield* Schema.decodeUnknownEffect(RaiseRowValuesSchema)({
      kind: row.kind,
      origin: row.origin,
      state: row.state,
      closedReason: row.closedReason,
      route: row.routeJson,
    }).pipe(Effect.orDie)
    const record: Types.Mutable<RaiseRecord> = {
      raiseId: row.raiseId,
      kind: values.kind,
      origin: values.origin,
      raiser: {
        taskId: row.raiserTaskId,
        attemptId: row.raiserAttemptId,
        personId: row.raiserPersonId,
        spaceId: row.spaceId,
      },
      addresseePersonId: row.addresseePersonId,
      summary: row.summary,
      count: row.count,
      firstAt: row.firstAt,
      lastAt: row.lastAt,
      state: values.state,
      route: values.route,
      requestTaskId: row.requestTaskId,
      expiresAt: row.expiresAt,
    }
    if (row.failedAttemptId !== null)
      record.failedAttemptId = row.failedAttemptId
    if (row.detail !== null) record.detail = row.detail
    if (values.closedReason !== null) record.closedReason = values.closedReason
    return record
  })
}

export function raisePayloadOf(record: RaiseRecord): RaisePayload {
  const payload: Types.Mutable<RaisePayload> = {
    kind: record.kind,
    origin: record.origin,
    raiser: record.raiser,
    raiseId: record.raiseId,
  }
  if (record.failedAttemptId !== undefined)
    payload.failedAttemptId = record.failedAttemptId
  return payload
}

function readRaise(raiseId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select()
      .from(outerTaskRaises)
      .where(eq(outerTaskRaises.raiseId, raiseId))
      .get()
    return row === undefined
      ? Option.none<RaiseRecord>()
      : Option.some(yield* raiseRecordOf(row))
  })
}

type Raiser = { readonly taskId: string; readonly personId: string }

type RaiseLedgerServices = Journal | ConversationReader | Crypto.Crypto

export class RaiseCommitFailed extends Data.TaggedError("RaiseCommitFailed")<{
  readonly message: string
  readonly cause: unknown
}> {}

export class RaiseHeldElsewhere extends Data.TaggedError("RaiseHeldElsewhere")<{
  readonly record: RaiseRecord
  readonly index: number
  readonly closesCard: boolean
}> {}

function commitRaise<V>(input: {
  readonly raiser: Raiser
  readonly kind: Parameters<typeof commitTaskEntry<V>>[0]["kind"]
  readonly value: V
  readonly content?: ReadonlyArray<FleetFactJsonValue>
  readonly key: ReadonlyArray<string>
}): Effect.Effect<void, RaiseCommitFailed, RaiseLedgerServices> {
  return Effect.gen(function* () {
    const journal = yield* Journal
    const place = yield* (yield* ConversationReader).placeOfTask(
      input.raiser.taskId,
    )
    yield* commitTaskEntry({
      journal,
      place,
      taskId: input.raiser.taskId,
      kind: input.kind,
      value: input.value,
      content: input.content ?? [],
      idempotencyKey: [input.kind.kind, ...input.key],
      author: { kind: "runtime", personId: input.raiser.personId },
    })
  }).pipe(
    Effect.mapError(
      (cause) =>
        new RaiseCommitFailed({
          message: `A raise of Task ${input.raiser.taskId} could not be recorded.`,
          cause,
        }),
    ),
  )
}

function raiserOf(record: RaiseRecord): Raiser {
  return { taskId: record.raiser.taskId, personId: record.raiser.personId }
}

function stepRaise(input: {
  readonly record: RaiseRecord
  readonly step: TaskRaiseStep
  readonly at: string
  readonly key: ReadonlyArray<string>
}) {
  return commitRaise({
    raiser: raiserOf(input.record),
    kind: taskRaiseSteppedKind,
    value: { raiseId: input.record.raiseId, step: input.step, at: input.at },
    key: [input.record.raiseId, input.step.kind, ...input.key],
  })
}

function closeRaise(input: {
  readonly record: Pick<RaiseRecord, "raiseId" | "raiser">
  readonly reason: RaiseClosedReason
  readonly at: string
}) {
  return commitRaise({
    raiser: {
      taskId: input.record.raiser.taskId,
      personId: input.record.raiser.personId,
    },
    kind: taskRaiseClosedKind,
    value: {
      raiseId: input.record.raiseId,
      reason: input.reason,
      at: input.at,
    },
    key: [input.record.raiseId],
  })
}

function openRaiseOf(input: {
  readonly raiserTaskId: string
  readonly origin: RaiseOrigin
  readonly summary?: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(outerTaskRaises)
      .where(
        and(
          eq(outerTaskRaises.raiserTaskId, input.raiserTaskId),
          eq(outerTaskRaises.origin, input.origin),
          eq(outerTaskRaises.kind, "problem"),
          inArray(outerTaskRaises.state, [...OPEN_STATES]),
        ),
      )
      .orderBy(desc(outerTaskRaises.lastAt))
      .all()
      .pipe(Effect.orDie)
    return Option.fromUndefinedOr(
      rows.find(
        (row) => input.summary === undefined || row.summary === input.summary,
      ),
    )
  })
}

function countRaise(row: RaiseRow, at: string) {
  return commitRaise({
    raiser: { taskId: row.raiserTaskId, personId: row.raiserPersonId },
    kind: taskRaiseCountedKind,
    value: { raiseId: row.raiseId, count: row.count + 1, at },
    key: [row.raiseId, String(row.count + 1)],
  }).pipe(Effect.as({ raiseId: row.raiseId, repeated: true }))
}

export function raiseProblem(input: {
  readonly raiser: Pick<TaskView, "taskId" | "identity">
  readonly attemptId: string | null
  readonly origin: RaiseOrigin
  readonly summary: string
  readonly detail?: string
  readonly failedAttemptId?: string
  readonly key: string
  readonly at: string
}): Effect.Effect<
  { readonly raiseId: string; readonly repeated: boolean },
  RaiseCommitFailed,
  SqliteGatewayDatabase | RaiseLedgerServices
> {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const open = yield* openRaiseOf({
      raiserTaskId: input.raiser.taskId,
      origin: input.origin,
      summary: input.summary,
    })
    if (Option.isSome(open)) return yield* countRaise(open.value, input.at)
    const raiseId = `raise:${yield* durableIdentityDigest(
      "outer.task.raise.v1",
      [
        canonicalJson({
          raiser: input.raiser.taskId,
          origin: input.origin,
          key: input.key,
        }),
      ],
    ).pipe(Effect.orDie)}`
    const existing = yield* database.db
      .select({ raiseId: outerTaskRaises.raiseId })
      .from(outerTaskRaises)
      .where(eq(outerTaskRaises.raiseId, raiseId))
      .get()
      .pipe(Effect.orDie)
    if (existing !== undefined) return { raiseId, repeated: true }
    const value: Types.Mutable<TaskRaised> = {
      raiseId,
      kind: "problem",
      origin: input.origin,
      raiserAttemptId: input.attemptId,
      personId: input.raiser.identity.personId,
      at: input.at,
    }
    if (input.failedAttemptId !== undefined)
      value.failedAttemptId = input.failedAttemptId
    const text: Types.Mutable<RaiseText> = { summary: input.summary }
    if (input.detail !== undefined) text.detail = input.detail
    yield* commitRaise({
      raiser: {
        taskId: input.raiser.taskId,
        personId: input.raiser.identity.personId,
      },
      kind: taskRaisedKind,
      value,
      content: [text],
      key: [raiseId],
    })
    return { raiseId, repeated: false }
  })
}

export function raiseToConversation(input: {
  readonly raiser: Pick<TaskView, "taskId" | "identity">
  readonly attemptId: string | null
  readonly summary: string
  readonly key: string
  readonly at: string
}) {
  return SqliteGatewayDatabase.pipe(
    Effect.flatMap((database) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const raised = yield* raiseProblem({ ...input, origin: "task" })
          if (raised.repeated) return
          const record = yield* readRaise(raised.raiseId).pipe(Effect.orDie)
          if (Option.isSome(record) && record.value.state === "open")
            yield* stepRaise({
              record: record.value,
              step: { kind: "with_person" },
              at: input.at,
              key: [],
            })
          yield* announceTaskCommit(database, input.raiser.taskId)
        }),
        database,
      ),
    ),
  )
}

const NO_COMPUTER_CAN_RECEIVE = "No computer can receive for"

export function closeReceiverCannotReceive(input: {
  readonly taskId: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(outerTaskRaises)
      .where(
        and(
          eq(outerTaskRaises.raiserTaskId, input.taskId),
          eq(outerTaskRaises.origin, "system"),
          eq(outerTaskRaises.kind, "problem"),
          inArray(outerTaskRaises.state, [...OPEN_STATES]),
        ),
      )
      .all()
      .pipe(Effect.orDie)
    const closing = rows.filter((candidate) =>
      candidate.summary.startsWith(NO_COMPUTER_CAN_RECEIVE),
    )
    for (const row of closing)
      yield* closeRaise({
        record: yield* raiseRecordOf(row),
        reason: "recovered",
        at: input.at,
      })
    if (closing.length > 0) yield* withdrawQueuedRaiseTurns
  })
}

export function raiseReceiverCannotReceive(input: {
  readonly task: Pick<
    TaskView,
    "taskId" | "identity" | "attempts" | "title" | "shortId"
  >
  readonly attempt: TaskView["attempts"][number]
  readonly detail: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const summary = `${NO_COMPUTER_CAN_RECEIVE} "${input.task.title ?? `Task ${input.task.shortId}`}"`
    const open = yield* openRaiseOf({
      raiserTaskId: input.task.taskId,
      origin: "system",
      summary,
    })
    const endedAt =
      input.attempt.metrics.time.completedAt ??
      input.attempt.metrics.time.startedAt
    if (
      Option.isSome(open) &&
      Date.parse(open.value.lastAt) >= Date.parse(endedAt)
    )
      return { raiseId: open.value.raiseId, repeated: true }
    return yield* raiseProblem({
      raiser: input.task,
      attemptId: input.attempt.attemptId,
      origin: "system",
      summary,
      detail: input.detail,
      failedAttemptId: input.attempt.attemptId,
      key: input.attempt.attemptId,
      at: input.at,
    })
  })
}

export function raiseFromRun(input: {
  readonly task: Pick<
    TaskRecord,
    "taskId" | "identity" | "attempts" | "title" | "metadata"
  >
  readonly shortId: Effect.Effect<string>
  readonly attemptId: string
  readonly waitedOn: boolean
  readonly asking: boolean
  readonly at: string
}): Effect.Effect<
  Option.Option<{ readonly raiseId: string; readonly repeated: boolean }>,
  RaiseCommitFailed,
  SqliteGatewayDatabase | RaiseLedgerServices
> {
  return Effect.gen(function* () {
    const { task } = input
    const ended = task.attempts.find(
      (attempt) => attempt.attemptId === input.attemptId,
    )?.settlement?.terminalOutcome
    if (ended === undefined || ended === null)
      return Option.none<{
        readonly raiseId: string
        readonly repeated: boolean
      }>()
    const outcome = ended.kind
    if (outcome === "succeeded") {
      yield* closeRaises({
        raiserTaskId: task.taskId,
        origin: "system",
        reason: "recovered",
        at: input.at,
      })
      return Option.none()
    }
    if (
      outcome !== "failed" ||
      input.waitedOn ||
      input.asking ||
      receiverCouldNotReceive(task, ended.summary)
    )
      return Option.none()
    const previous = task.attempts
      .filter(
        (attempt) =>
          attempt.attemptId !== input.attemptId &&
          attempt.settlement?.lifecycle === "terminal",
      )
      .at(-1)?.settlement?.terminalOutcome
    if (
      previous?.kind === "failed" &&
      !receiverCouldNotReceive(task, previous.summary)
    ) {
      const database = yield* SqliteGatewayDatabase
      const latest = yield* database.db
        .select()
        .from(outerTaskRaises)
        .where(
          and(
            eq(outerTaskRaises.raiserTaskId, task.taskId),
            eq(outerTaskRaises.origin, "system"),
          ),
        )
        .orderBy(desc(outerTaskRaises.lastAt))
        .limit(1)
        .get()
        .pipe(Effect.orDie)
      return latest === undefined
        ? Option.none()
        : Option.some(yield* countRaise(latest, input.at))
    }
    const summary = ended.summary?.trim()
    const problem: Types.Mutable<Parameters<typeof raiseProblem>[0]> = {
      raiser: task,
      attemptId: input.attemptId,
      origin: "system",
      summary: `A run of "${task.title ?? `Task ${yield* input.shortId}`}" failed`,
      failedAttemptId: input.attemptId,
      key: input.attemptId,
      at: input.at,
    }
    if (summary !== undefined && summary !== "") problem.detail = summary
    return Option.some(yield* raiseProblem(problem))
  })
}

const keptRaises =
  tableReadFamily<ReadonlyArray<typeof outerTaskRaises.$inferSelect>>(64)

function closeRaises(input: {
  readonly raiserTaskId: string
  readonly origin: RaiseOrigin
  readonly reason: RaiseClosedReason
  readonly at: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* keptRaises(database)
      .read(
        JSON.stringify(["raised-by", input.raiserTaskId, input.origin]),
        "",
        database.db
          .select()
          .from(outerTaskRaises)
          .where(
            and(
              eq(outerTaskRaises.raiserTaskId, input.raiserTaskId),
              eq(outerTaskRaises.origin, input.origin),
              inArray(outerTaskRaises.state, [...OPEN_STATES]),
            ),
          )
          .all(),
      )
      .pipe(Effect.orDie)
    for (const row of rows)
      yield* closeRaise({
        record: yield* raiseRecordOf(row),
        reason: input.reason,
        at: input.at,
      })
    if (rows.length > 0) yield* withdrawQueuedRaiseTurns
  })
}

function heldStep(route: RaiseRoute) {
  const last = route.at(-1)
  return last !== undefined && last.outcome === undefined ? last : undefined
}

function raiseIdsCardedTo(holderTaskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({ raiseId: outerTaskRaises.raiseId })
      .from(outerTaskRaises)
      .innerJoin(
        outerRequestTaskProjection,
        eq(
          outerTaskRaises.requestTaskId,
          outerRequestTaskProjection.requestTaskId,
        ),
      )
      .where(
        and(
          eq(outerTaskRaises.state, "with_person"),
          eq(outerTaskRaises.cardOpen, true),
          eq(outerRequestTaskProjection.taskId, holderTaskId),
          eq(outerRequestTaskProjection.status, "pending"),
        ),
      )
      .all()
      .pipe(Effect.orDie)
    return rows.map((row) => row.raiseId)
  })
}

function heldRaiseIdOf(catcherTaskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(outerTaskRaises)
      .where(inArray(outerTaskRaises.state, [...OPEN_STATES]))
      .all()
      .pipe(Effect.orDie)
    const held = yield* raiseIdsCardedTo(catcherTaskId)
    for (const row of rows) {
      const record = yield* raiseRecordOf(row)
      if (heldStep(record.route)?.catcherTaskId === catcherTaskId)
        held.push(record.raiseId)
    }
    if (held.length === 1 && held[0] !== undefined) return held[0]
    return yield* new RaiseRefused({
      code: held.length === 0 ? "raise_none_held" : "raise_ambiguous",
      message:
        held.length === 0
          ? "You hold no raise now, so nothing was decided."
          : `You hold ${held.length} raises: name the one you mean by raiseId (${held.join(", ")}).`,
    })
  })
}

export function decideRaise(input: {
  readonly raiseId: string | undefined
  readonly catcherTaskId: string
  readonly outcome: Extract<RaiseRouteOutcome, "handled" | "passed_on">
  readonly reason?: string
  readonly to?: string
  readonly at: string
  readonly relayWhenHeldElsewhere?: boolean
}): Effect.Effect<
  { readonly record: RaiseRecord; readonly closesCard: boolean },
  RaiseRefused | RaiseCommitFailed | RaiseHeldElsewhere,
  SqliteGatewayDatabase | RaiseLedgerServices
> {
  return Effect.gen(function* () {
    const raiseId = input.raiseId ?? (yield* heldRaiseIdOf(input.catcherTaskId))
    const found = yield* readRaise(raiseId).pipe(Effect.orDie)
    if (Option.isNone(found))
      return yield* new RaiseRefused({
        code: "raise_unknown",
        message: `${raiseId} is not a raise, so nothing was decided.`,
      })
    const record = found.value
    if (record.state === "handled" || record.state === "closed")
      return yield* new RaiseRefused({
        code: "raise_settled",
        message: `Raise ${raiseId} already ended${record.state === "handled" ? ": someone handled it" : record.closedReason === "recovered" ? ": the Task that raised it recovered" : ""}, so nothing more is needed.`,
      })
    const heldHere =
      heldStep(record.route)?.catcherTaskId === input.catcherTaskId
    const cardHere =
      input.outcome === "handled" &&
      (yield* raiseIdsCardedTo(input.catcherTaskId)).includes(raiseId)
    if (!heldHere && !cardHere)
      return yield* new RaiseRefused({
        code: "raise_not_yours",
        message: `Raise ${raiseId} is not waiting on you: only the Task it was last given handles it or passes it on, and once it reached a person, only their conversation marks it handled.`,
      })
    if (record.state === "with_person" && input.outcome === "passed_on")
      return yield* new RaiseRefused({
        code: "raise_at_person",
        message: `Raise ${raiseId} already reached the person through you, so it goes no further: tell them what they need to know, then call tools.tasks.raise with handled once it is dealt with.`,
      })
    const index = heldHere ? record.route.length - 1 : record.route.length
    const closesCard = !heldHere
    const recordSteps = Effect.gen(function* () {
      if (!heldHere)
        yield* stepRaise({
          record,
          step: { kind: "told", index, catcherTaskId: input.catcherTaskId },
          at: input.at,
          key: [String(index)],
        })
      const step: Types.Mutable<Extract<TaskRaiseStep, { kind: "decided" }>> = {
        kind: "decided",
        index,
        outcome: input.outcome,
      }
      if (input.reason !== undefined) step.reason = input.reason
      if (input.to !== undefined) step.to = input.to
      yield* stepRaise({ record, step, at: input.at, key: [String(index)] })
    })
    yield* input.relayWhenHeldElsewhere === true
      ? recordSteps.pipe(
          Effect.catchIf(
            (failure) =>
              journalSeatRefusedIn(failure.cause) ||
              journalHeldElsewhereIn(failure.cause),
            () =>
              Effect.fail(
                new RaiseHeldElsewhere({ record, index, closesCard }),
              ),
          ),
        )
      : recordSteps
    yield* withdrawQueuedRaiseTurns
    return {
      record: Option.getOrElse(
        yield* readRaise(raiseId).pipe(Effect.orDie),
        () => record,
      ),
      closesCard,
    }
  })
}

export type RaiseRoutingPorts<E, R> = {
  readonly taskOf: (taskId: string) => Effect.Effect<TaskView | undefined, E, R>
  readonly catchersOf: (
    spaceId: string,
    personId?: string,
  ) => Effect.Effect<ReadonlyArray<TaskView>, E, R>
  readonly conversationOf: (input: {
    readonly spaceId: string
    readonly personId: string
  }) => Effect.Effect<TaskView | undefined, E, R>
  readonly tell: (input: {
    readonly catcher: TaskView
    readonly raise: RaiseRecord
    readonly raiser: TaskView | undefined
    readonly step: number
  }) => Effect.Effect<boolean, E, R>
  readonly tellConversation: (input: {
    readonly conversation: TaskView
    readonly raise: RaiseRecord
    readonly raiser: TaskView | undefined
    readonly recipient: string
    readonly step: number
  }) => Effect.Effect<boolean, E, R>
  readonly toPerson: (input: {
    readonly raise: RaiseRecord
    readonly raiser: TaskView | undefined
    readonly holder: TaskView
    readonly recipient: string
  }) => Effect.Effect<string, E, R>
  readonly requestOpen: (requestTaskId: string) => Effect.Effect<boolean, E, R>
  readonly seatedHere: (taskId: string) => Effect.Effect<boolean, E, R>
  readonly closeRequest: (requestTaskId: string) => Effect.Effect<void, E, R>
}

function takerAboveOrItsCreator<E, R>(input: {
  readonly task: TaskView
  readonly taskOf: (taskId: string) => Effect.Effect<TaskView | undefined, E, R>
  readonly except: ReadonlySet<string>
}): Effect.Effect<TaskView | undefined, E, R> {
  return Effect.gen(function* () {
    const seen = new Set<string>()
    let current: TaskView | undefined = input.task
    while (current !== undefined && !seen.has(current.taskId)) {
      seen.add(current.taskId)
      const above = yield* questionTakerAbove({
        task: current,
        taskOf: input.taskOf,
        except: input.except,
      })
      if (above !== undefined) return above
      const root: TaskView | undefined =
        current.rootRef.taskId === current.taskId
          ? current
          : yield* input.taskOf(current.rootRef.taskId)
      const creatorId: string | undefined =
        root === undefined ? undefined : startedFromTaskIdOf(root)
      if (creatorId === undefined) return undefined
      const creator: TaskView | undefined = yield* input.taskOf(creatorId)
      if (
        creator !== undefined &&
        takesQuestionTurn(creator) &&
        !input.except.has(creatorId)
      )
        return creator
      current = creator
    }
    return undefined
  })
}

function advanceRaise<E, R>(input: {
  readonly ports: RaiseRoutingPorts<E, R>
  readonly record: RaiseRecord
  readonly now: number
}): Effect.Effect<
  Option.Option<RaiseRecord>,
  E | RaiseCommitFailed,
  R | SqliteGatewayDatabase | RaiseLedgerServices
> {
  return Effect.gen(function* () {
    const { ports, now } = input
    const at = new Date(now).toISOString()
    let record = input.record
    const raiser = yield* ports.taskOf(record.raiser.taskId)
    const held = heldStep(record.route)
    if (held !== undefined) {
      const outcome = heldTurnOutcome({
        holder: yield* ports.taskOf(held.catcherTaskId),
        toldAt: Date.parse(held.toldAt),
        now,
      })
      if (outcome === undefined) return Option.none()
      const index = record.route.length - 1
      yield* stepRaise({
        record,
        step: { kind: "decided", index, outcome },
        at,
        key: [String(index)],
      })
      yield* withdrawQueuedRaiseTurns
      record = {
        ...record,
        route: [
          ...record.route.slice(0, -1),
          { ...held, outcome, decidedAt: at },
        ],
      }
    }
    const reached = new Set([
      record.raiser.taskId,
      ...record.route.map((step) => step.catcherTaskId),
    ])
    const candidates: Array<TaskView> = []
    if (raiser !== undefined) {
      const above = yield* takerAboveOrItsCreator({
        task: raiser,
        taskOf: ports.taskOf,
        except: reached,
      })
      if (above !== undefined) candidates.push(above)
    }
    for (const catcher of yield* ports.catchersOf(
      record.raiser.spaceId,
      record.raiser.personId,
    ))
      if (!reached.has(catcher.taskId) && takesQuestionTurn(catcher))
        candidates.push(catcher)
    for (const catcher of candidates) {
      const index = record.route.length
      yield* stepRaise({
        record,
        step: { kind: "told", index, catcherTaskId: catcher.taskId },
        at,
        key: [String(index)],
      })
      const told = yield* ports.tell({
        catcher,
        raise: record,
        raiser,
        step: index,
      })
      if (told) return Option.none()
      yield* stepRaise({
        record,
        step: { kind: "decided", index, outcome: "crashed" },
        at,
        key: [String(index)],
      })
      record = {
        ...record,
        route: [
          ...record.route,
          {
            catcherTaskId: catcher.taskId,
            toldAt: at,
            outcome: "crashed",
            decidedAt: at,
          },
        ],
      }
    }
    yield* stepRaise({ record, step: { kind: "with_person" }, at, key: [] })
    return Option.some({ ...record, state: "with_person" as const })
  })
}

function toldConversation<E, R>(input: {
  readonly ports: RaiseRoutingPorts<E, R>
  readonly record: RaiseRecord
  readonly raiser: TaskView | undefined
  readonly conversation: TaskView
  readonly recipient: string
  readonly at: string
}): Effect.Effect<
  boolean,
  E | RaiseCommitFailed,
  R | SqliteGatewayDatabase | RaiseLedgerServices
> {
  return Effect.gen(function* () {
    const { ports, record, conversation, at } = input
    const holding =
      heldStep(record.route)?.catcherTaskId === conversation.taskId
    const index = holding ? record.route.length - 1 : record.route.length
    if (!holding)
      yield* stepRaise({
        record,
        step: { kind: "told", index, catcherTaskId: conversation.taskId },
        at,
        key: [String(index)],
      })
    const told = yield* ports.tellConversation({
      conversation,
      raise: record,
      raiser: input.raiser,
      recipient: input.recipient,
      step: index,
    })
    if (!told)
      yield* stepRaise({
        record,
        step: { kind: "decided", index, outcome: "crashed" },
        at,
        key: [String(index)],
      })
    return told
  })
}

function deliverToPerson<E, R>(input: {
  readonly ports: RaiseRoutingPorts<E, R>
  readonly record: RaiseRecord
  readonly now: number
}): Effect.Effect<
  void,
  E | RaiseCommitFailed,
  R | SqliteGatewayDatabase | RaiseLedgerServices
> {
  return Effect.gen(function* () {
    const { ports, record } = input
    const at = new Date(input.now).toISOString()
    const recipient = record.addresseePersonId ?? record.raiser.personId
    const raiser = yield* ports.taskOf(record.raiser.taskId)
    const conversation = yield* ports.conversationOf({
      spaceId: record.raiser.spaceId,
      personId: recipient,
    })
    if (
      conversation !== undefined &&
      conversation.taskId !== record.raiser.taskId &&
      conversation.settlement?.lifecycle !== "terminal" &&
      (yield* toldConversation({
        ports,
        record,
        raiser,
        conversation,
        recipient,
        at,
      }))
    ) {
      yield* stepRaise({
        record,
        step: { kind: "carded", recipient, requestTaskId: null },
        at,
        key: [],
      })
      return
    }
    const holder =
      conversation ??
      (raiser !== undefined &&
      raiser.settlement?.lifecycle !== "terminal" &&
      raiser.identity.personId === recipient
        ? raiser
        : undefined)
    if (holder === undefined)
      yield* Effect.logWarning(
        `Raise ${record.raiseId} reached a person, but the Space has no conversation of theirs to show it in.`,
      )
    const requestTaskId =
      holder === undefined
        ? null
        : yield* ports.toPerson({ raise: record, raiser, holder, recipient })
    yield* stepRaise({
      record,
      step: { kind: "carded", recipient, requestTaskId },
      at,
      key: [],
    })
  })
}

export function routeRaises<E, R>(input: {
  readonly ports: RaiseRoutingPorts<E, R>
  readonly now: number
}): Effect.Effect<
  {
    readonly open: number
    readonly waiting: number
    readonly dueAt: number | undefined
  },
  E | RaiseCommitFailed,
  R | SqliteGatewayDatabase | RaiseLedgerServices
> {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const at = new Date(input.now).toISOString()
    let dueAt: number | undefined
    const rows = yield* keptRaises(database)
      .read(
        "open",
        "",
        database.db
          .select()
          .from(outerTaskRaises)
          .where(inArray(outerTaskRaises.state, [...OPEN_STATES]))
          .orderBy(asc(outerTaskRaises.firstAt))
          .all(),
      )
      .pipe(Effect.orDie)
    let open = 0
    for (const row of rows) {
      if (!(yield* input.ports.seatedHere(row.raiserTaskId))) continue
      open += 1
      const record = yield* raiseRecordOf(row)
      const held = heldStep(record.route)
      if (record.state === "open" && held !== undefined) {
        const lateAt = heldTurnDueAt(Date.parse(held.toldAt))
        dueAt = dueAt === undefined ? lateAt : Math.min(dueAt, lateAt)
      }
      if (record.state === "open") {
        const withPerson = yield* advanceRaise({
          ports: input.ports,
          record,
          now: input.now,
        })
        if (Option.isSome(withPerson))
          yield* deliverToPerson({
            ports: input.ports,
            record: withPerson.value,
            now: input.now,
          })
      } else if (record.requestTaskId === null)
        yield* deliverToPerson({ ports: input.ports, record, now: input.now })
      else if (
        row.cardOpen &&
        !(yield* input.ports.requestOpen(record.requestTaskId))
      ) {
        yield* closeRaise({ record, reason: "dismissed", at })
        yield* stepRaise({ record, step: { kind: "card_closed" }, at, key: [] })
        yield* withdrawQueuedRaiseTurns
      }
    }
    const settled = yield* keptRaises(database)
      .read(
        "settled-with-open-card",
        "",
        database.db
          .select()
          .from(outerTaskRaises)
          .where(
            and(
              inArray(outerTaskRaises.state, ["handled", "closed"]),
              eq(outerTaskRaises.cardOpen, true),
            ),
          )
          .all(),
      )
      .pipe(Effect.orDie)
    for (const row of settled) {
      if (!(yield* input.ports.seatedHere(row.raiserTaskId))) continue
      if (row.requestTaskId !== null)
        yield* input.ports.closeRequest(row.requestTaskId)
      yield* stepRaise({
        record: yield* raiseRecordOf(row),
        step: { kind: "card_closed" },
        at,
        key: [],
      })
    }
    return { open, waiting: rows.length, dueAt }
  })
}
