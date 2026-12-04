import type { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Option,
  Predicate,
  Schedule,
} from "effect"
import { crashAndWake, crashed } from "#outer/execution-core/crash"
import { taskStartBegan } from "#outer/execution-core/task-starts"
import { endUnplacedOfClosedTask } from "#outer/execution-core/end"
import {
  DISK_FULL_DETAIL,
  DISK_FULL_UNRECORDED_END,
  diskIsFull,
} from "#outer/database/disk-full"
import { executionCoreFaultAt } from "#outer/execution-core/fault-probe"
import { cutOffTurn, type CutOffBecause } from "#outer/execution-core/cut-off"
import { whileInterrupting } from "#outer/execution-core/interrupting"
import { interruptionTrace } from "#outer/execution-core/interruption-trace"
import {
  ExecutionCoreCommit,
  ExecutionCorePlaceError,
  ExecutionCorePlaces,
  ExecutionCoreExecutorRefused,
  ExecutionCoreComputer,
  ExecutionCoreStoreError,
  ExecutionCoreTasks,
  type AttemptKey,
  type AttemptRecorder,
  type AttemptRow,
  type CommittedAttempt,
  type ExecutionCoreRefusal,
  type ExecutionCoreTaskError,
  type ExecutorOutcome,
  type ExecutorTurn,
  type GrantRow,
  type Settled,
  type TurnResult,
  type WaitingAttempt,
  type WaitingReason,
} from "#outer/execution-core/ports"
import { record } from "#outer/execution-core/record"
import { resumedWhereLapsed, seatUsed } from "#outer/execution-core/lapsed-seat"
import {
  clearInstanceAttempt,
  dropInstance,
  endAttempt,
  holdInstance,
  markResumed,
  nowIso,
  readAttempt,
  readGrant,
  readInstances,
  returnUnplacedResults,
  taskIsRecorded,
} from "#outer/execution-core/rows"
import { settle, type SettleInput } from "#outer/execution-core/settle"

type RunResult =
  | { readonly kind: "settled"; readonly attempt: AttemptRow }
  | { readonly kind: "late"; readonly attemptId: string }
  | { readonly kind: "skipped"; readonly attemptId: string }
  | { readonly kind: "crashed"; readonly attemptId: string }
  | { readonly kind: "waiting"; readonly attemptId: string }

const SETTLE_AGAIN = {
  schedule: Schedule.spaced("200 millis"),
  times: 3,
}

export const TAKE_ON_AGAIN = Schedule.min([
  Schedule.exponential("1 second"),
  Schedule.spaced("30 seconds"),
])

function settled(input: SettleInput) {
  return settle(input).pipe(
    Effect.map(
      (done): RunResult => ({ kind: "settled", attempt: done.attempt }),
    ),
    Effect.catchTag("ExecutionCoreRefusal", (refusal) =>
      refusal.reason === "attempt_ended"
        ? Effect.succeed<RunResult>({
            kind: "late",
            attemptId: input.attemptId,
          })
        : Effect.fail(refusal),
    ),
  )
}

const SEAT_RESUMES_IN_ONE_PLACEMENT = 3

function seatUnavailable(
  failure: ExecutionCoreExecutorRefused | ExecutionCorePlaceError,
) {
  const causes: Array<unknown> = [failure]
  while (causes.length < 8) {
    const last = causes[causes.length - 1]
    if (!Predicate.hasProperty(last, "cause")) break
    causes.push(last.cause)
  }
  return causes.some(
    (cause) =>
      Predicate.hasProperty(cause, "code") && cause.code === "seat_unavailable",
  )
}

function onceCaughtUp<A, E, R>(
  attempt: AttemptKey,
  recording: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R | ExecutionCoreComputer | ExecutionCoreTasks> {
  return resumedWhereLapsed(attempt.taskId).pipe(
    Effect.andThen(recording),
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        const computer = yield* ExecutionCoreComputer
        const tasks = yield* ExecutionCoreTasks
        if (
          Cause.hasInterruptsOnly(cause) ||
          !(yield* tasks.mayBeTakenOver(attempt.taskId))
        )
          return yield* Effect.failCause(cause)
        yield* Effect.logInfo(
          "The Attempt's outcome waits until this computer has heard from its paired computers and holds its Task again, and is recorded then.",
          { code: "attempt_outcome_waits", attemptId: attempt.attemptId },
        )
        yield* tasks.peersHeard(attempt.taskId)
        const before = yield* computer.refusedWhileCatchingUp
        if (yield* tasks.resumeSeat(attempt.taskId)) return yield* recording
        if ((yield* computer.refusedWhileCatchingUp) === before)
          return yield* Effect.failCause(cause)
        yield* computer.caughtUp
        return yield* onceCaughtUp(attempt, recording)
      }),
    ),
  )
}

function settledOnceCaughtUp(input: SettleInput) {
  return onceCaughtUp(input, settled(input))
}

function crashedOnceCaughtUp(attempt: AttemptRow, reason: string) {
  return onceCaughtUp(attempt, crashAndWake(attempt, reason))
}

function endedByCore(input: {
  readonly attempt: AttemptKey
  readonly outcome: Extract<ExecutorOutcome, "failed" | "could-not-start">
  readonly reason: string
  readonly neverPlaced?: true
}) {
  return Effect.gen(function* () {
    const tasks = yield* ExecutionCoreTasks
    return yield* settledOnceCaughtUp({
      taskId: input.attempt.taskId,
      attemptId: input.attempt.attemptId,
      outcome: input.outcome,
      resultRef: null,
      gather: Effect.succeed({ changed: false }),
      aggregate: (done: Settled) =>
        Effect.gen(function* () {
          if (input.neverPlaced === true)
            yield* returnUnplacedResults(input.attempt)
          yield* tasks.ended({
            taskId: done.attempt.taskId,
            attempt: done.attempt,
            outcome: input.outcome,
            reason: input.reason,
            by: { taskId: done.attempt.taskId, key: done.attempt.attemptId },
            at: done.at,
          })
        }),
    })
  })
}

type RunFailure =
  | ExecutionCorePlaceError
  | ExecutionCoreRefusal
  | ExecutionCoreStoreError
  | ExecutionCoreTaskError

export type ExecutionCoreRunServices =
  | ExecutionCoreTasks
  | ExecutionCorePlaces
  | ExecutionCoreComputer
  | ExecutionCoreCommit
  | SqliteGatewayDatabase

export function interrupted(
  attempts: ReadonlyArray<AttemptRow>,
): Effect.Effect<void, never, ExecutionCorePlaces | ExecutionCoreComputer> {
  return Effect.gen(function* () {
    const places = yield* ExecutionCorePlaces
    const computer = yield* ExecutionCoreComputer
    for (const attempt of attempts) computer.waiting.delete(attempt.attemptId)
    const ending = yield* Effect.forEach(attempts, (attempt) =>
      Effect.map(Deferred.make<void>(), (ended) => {
        const held = computer.endingTurns.get(attempt.taskId) ?? new Set()
        held.add(ended)
        computer.endingTurns.set(attempt.taskId, held)
        return { attempt, ended }
      }),
    )
    yield* Effect.forEach(
      ending,
      ({ attempt, ended }) =>
        whileInterrupting(
          attempt.attemptId,
          places
            .interrupt(attempt)
            .pipe(Effect.timeoutOption(computer.interruptBound)),
        ).pipe(
          Effect.flatMap((done) =>
            Option.isSome(done) ? Effect.void : places.endTurn(attempt),
          ),
          Effect.ensuring(
            Effect.suspend(() => {
              const held = computer.endingTurns.get(attempt.taskId)
              held?.delete(ended)
              if (held?.size === 0) computer.endingTurns.delete(attempt.taskId)
              return Deferred.succeed(ended, undefined)
            }),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    )
  })
}

function afterEndedTurns(taskId: string) {
  return Effect.gen(function* () {
    const computer = yield* ExecutionCoreComputer
    const ending = [...(computer.endingTurns.get(taskId) ?? [])]
    if (ending.length === 0) return
    yield* Effect.forEach(ending, Deferred.await, { discard: true }).pipe(
      Effect.timeoutOption(
        Duration.times(Duration.fromInputUnsafe(computer.interruptBound), 2),
      ),
    )
  })
}

export function interruptInBackground(
  attempts: ReadonlyArray<AttemptRow>,
): Effect.Effect<void, never, ExecutionCorePlaces | ExecutionCoreComputer> {
  return Effect.gen(function* () {
    const computer = yield* ExecutionCoreComputer
    yield* interrupted(attempts).pipe(Effect.forkIn(computer.background))
  })
}

function endedLive(input: {
  readonly attempt: AttemptKey
  readonly outcome: Extract<ExecutorOutcome, "failed" | "could-not-start">
  readonly reason: string
  readonly neverPlaced?: true
}) {
  return Effect.gen(function* () {
    const ended = yield* endedByCore(input)
    if (ended.kind === "settled") yield* interruptInBackground([ended.attempt])
    return ended
  })
}

export function failLive(attempt: AttemptKey, reason: string) {
  return endedLive({ attempt, outcome: "failed", reason })
}

function endedOrDeleted(attempt: AttemptKey) {
  return Effect.gen(function* () {
    if (Option.isNone(yield* liveRow(attempt.attemptId))) return true
    return !(yield* taskIsRecorded(attempt.taskId))
  }).pipe(Effect.orElseSucceed(() => false))
}

function failedOnItsOwn(attempt: AttemptKey) {
  return <E, R>(effect: Effect.Effect<RunResult, E, R>) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (Cause.hasInterruptsOnly(cause))
            return yield* Effect.failCause(cause)
          const failure = Cause.squash(cause)
          if (diskIsFull(failure)) return yield* Effect.failCause(cause)
          if (yield* endedOrDeleted(attempt)) {
            yield* Effect.logInfo(
              "The Attempt's run stopped after the Attempt ended or its Task was deleted, so it records nothing more.",
              {
                attemptId: attempt.attemptId,
                reason:
                  failure instanceof Error ? failure.message : String(failure),
              },
            )
            const late: RunResult = {
              kind: "late",
              attemptId: attempt.attemptId,
            }
            return late
          }
          yield* Effect.logError(
            "The Attempt's run failed, so it ends failed.",
            { attemptId: attempt.attemptId, cause: Cause.pretty(cause) },
          )
          return yield* endedLive({
            attempt,
            outcome: "failed",
            reason:
              failure instanceof Error ? failure.message : String(failure),
          }).pipe(Effect.retry(SETTLE_AGAIN))
        }),
      ),
    )
}

function pickedUp(attempt: AttemptRow) {
  return Effect.gen(function* () {
    const store = yield* ExecutionCoreCommit
    const at = yield* nowIso
    return yield* store.commit(
      [attempt.taskId],
      markResumed(attempt.attemptId, at),
    )
  })
}

function resumeAfterLoss(
  attempt: AttemptRow,
  sessionOpened: boolean,
  lost: string | null,
): Effect.Effect<RunResult, RunFailure, ExecutionCoreRunServices> {
  return Effect.gen(function* () {
    const computer = yield* ExecutionCoreComputer
    const live = yield* liveRow(attempt.attemptId)
    if (Option.isNone(live)) {
      const skipped: RunResult = {
        kind: "skipped",
        attemptId: attempt.attemptId,
      }
      return skipped
    }
    if (!computer.resumedByInstance.has(attempt.attemptId)) {
      computer.resumedByInstance.add(attempt.attemptId)
      return yield* resume(live.value, sessionOpened)
    }
    if (live.value.resumedAt === null && (yield* pickedUp(live.value)))
      return yield* resume(live.value, sessionOpened)
    yield* crashedOnceCaughtUp(
      live.value,
      lost === null
        ? "The worker or harness process running this Attempt was lost again while it was picking up where it left off."
        : `The worker or harness process running this Attempt was lost again while it was picking up where it left off. ${lost}`,
    )
    const crashed: RunResult = {
      kind: "crashed",
      attemptId: attempt.attemptId,
    }
    return crashed
  }).pipe(failedOnItsOwn(attempt))
}

function liveRow(attemptId: string) {
  return Effect.gen(function* () {
    const found = yield* readAttempt(attemptId)
    if (Option.isNone(found) || found.value.outcome !== null)
      return Option.none<AttemptRow>()
    return found
  })
}

type Refused = {
  readonly placeId: string
  readonly reason: string
}

function withRefusals(message: string, refused: ReadonlyArray<Refused>) {
  return refused.length === 0
    ? message
    : `${message} ${refused.map((each) => `${each.placeId}: ${each.reason}`).join("; ")}`
}

function onInstance<E1, R1, E2, R2, E3, R3, E4>(input: {
  readonly attempt: AttemptRow
  readonly grant: GrantRow | null
  readonly pinned: string | null
  readonly placed: Deferred.Deferred<WaitingReason | null> | null
  readonly resumes: { readonly waitingSince: number } | null
  readonly unplaced: (
    failure: ExecutionCoreExecutorRefused | ExecutionCorePlaceError,
    refused: ReadonlyArray<Refused>,
  ) => Effect.Effect<RunResult, E1, R1>
  readonly waiting: (reason: WaitingReason) => Effect.Effect<RunResult, E2, R2>
  readonly elsewhere: (computerId: string) => Effect.Effect<RunResult, E3, R3>
  readonly turn: (
    turn: ExecutorTurn,
  ) => Effect.Effect<TurnResult, E4 | ExecutionCorePlaceError>
}) {
  const heldInstances = new Set<string>()
  return Effect.gen(function* () {
    const places = yield* ExecutionCorePlaces
    const computer = yield* ExecutionCoreComputer
    const attempt = input.attempt
    yield* taskStartBegan
    yield* afterEndedTurns(attempt.taskId)
    const subject = { taskId: attempt.taskId, attemptId: attempt.attemptId }
    const placed = (reason: WaitingReason | null) =>
      input.placed === null
        ? Effect.void
        : Deferred.succeed(input.placed, reason).pipe(Effect.asVoid)
    const read =
      input.grant === null
        ? yield* readGrant(attempt.attemptId)
        : Option.some(input.grant)
    if (Option.isNone(read))
      return yield* new ExecutionCoreStoreError({
        message: `Attempt ${attempt.attemptId} has no grant row.`,
      })
    const grant = read.value
    const services = yield* Effect.context<
      SqliteGatewayDatabase | ExecutionCoreCommit
    >()
    const refused: Array<Refused> = []
    let fromCommit = input.grant !== null
    let seatResumes = 0
    const refuse = (placeId: string, reason: string) =>
      Effect.gen(function* () {
        yield* executionCoreFaultAt("run.refused", {
          ...subject,
          placeId,
        })
        refused.push({ placeId, reason })
      })
    for (;;) {
      const woken = new Map(computer.woken)
      const acquired = yield* places
        .acquire(attempt, grant, {
          refused: [...refused],
          pinned: input.pinned,
          fromCommit,
        })
        .pipe(Effect.withSpan("execution-core.run.acquire"), Effect.result)
      if (
        acquired._tag === "Failure" &&
        acquired.failure._tag === "ExecutionCorePlaceError" &&
        diskIsFull(acquired.failure)
      )
        return yield* acquired.failure
      if (
        acquired._tag === "Failure" &&
        seatResumes < SEAT_RESUMES_IN_ONE_PLACEMENT &&
        seatUnavailable(acquired.failure) &&
        (yield* resumedWhereLapsed(attempt.taskId))
      ) {
        seatResumes += 1
        continue
      }
      if (
        acquired._tag === "Failure" &&
        acquired.failure._tag === "ExecutionCorePlaceError" &&
        (yield* places.stopping)
      ) {
        const atNextStart: RunResult = {
          kind: "skipped",
          attemptId: attempt.attemptId,
        }
        return atNextStart
      }
      if (acquired._tag === "Failure")
        return yield* input.unplaced(acquired.failure, refused)
      computer.waiting.delete(attempt.attemptId)
      if (acquired.success.kind === "refused") {
        yield* refuse(acquired.success.placeId, acquired.success.reason)
        continue
      }
      if (acquired.success.kind === "elsewhere") {
        yield* placed(null)
        return yield* input.elsewhere(acquired.success.computerId)
      }
      if (acquired.success.kind === "waiting") {
        if (
          computer.woken.get(acquired.success.reason) !==
          woken.get(acquired.success.reason)
        ) {
          fromCommit = false
          continue
        }
        computer.waiting.set(attempt.attemptId, {
          ...subject,
          reason: acquired.success.reason,
          acceptedAt: attempt.startedAt,
          ...(input.resumes === null ? {} : { resumes: input.resumes }),
        })
        yield* placed(acquired.success.reason)
        return yield* input.waiting(acquired.success.reason)
      }
      yield* placed(null)
      const instance = acquired.success.instance
      const plan = acquired.success.plan
      heldInstances.add(instance.instanceId)
      if (
        !(yield* holdInstance({
          instance,
          attemptId: attempt.attemptId,
          at: yield* nowIso,
          place: { computerId: acquired.success.computerId, plan },
        }).pipe(Effect.withSpan("execution-core.run.hold")))
      ) {
        const late: RunResult = { kind: "late", attemptId: attempt.attemptId }
        return late
      }
      const recorder: AttemptRecorder = (append) =>
        record({
          taskId: attempt.taskId,
          attemptId: attempt.attemptId,
          append,
        }).pipe(Effect.provide(services))
      const opened = executionCoreFaultAt("run.acquired", {
        ...subject,
        placeId: instance.placeId,
        reused: instance.reused,
      })
      yield* seatUsed(attempt.taskId)
      const result = yield* input
        .turn({
          attempt,
          grant:
            plan === null
              ? Option.getOrElse(
                  yield* readGrant(attempt.attemptId),
                  () => grant,
                )
              : {
                  ...plan.grant,
                  attemptId: attempt.attemptId,
                  issuedAt: grant.issuedAt,
                },
          instance,
          record: recorder,
          opened,
        })
        .pipe(Effect.withSpan("execution-core.run.turn"))
      if (result.outcome === "cut-off") {
        if (yield* places.stopping) {
          const atNextStart: RunResult = {
            kind: "skipped",
            attemptId: attempt.attemptId,
          }
          return atNextStart
        }
        yield* places.release(instance.instanceId)
        yield* dropInstance(instance.instanceId)
        if (result.repeats === true) {
          computer.resumedByInstance.delete(attempt.attemptId)
          yield* crashedOnceCaughtUp(
            attempt,
            `${result.reason ?? "The worker running this Attempt was lost."} It is not run again in a new VM of the same size, where it would run out of memory the same way.`,
          )
          const ranOutOfMemory: RunResult = {
            kind: "crashed",
            attemptId: attempt.attemptId,
          }
          return ranOutOfMemory
        }
        return yield* resumeAfterLoss(
          attempt,
          instance.configurationDigest !== null,
          result.reason,
        )
      }
      if (result.outcome === "start-again") {
        if (result.keepsInstance !== true) {
          yield* places.release(instance.instanceId)
          yield* dropInstance(instance.instanceId)
        }
        yield* onceCaughtUp(
          attempt,
          crashed(attempt, result.reason ?? "The harness did not start.", {
            startsAgain: true,
          }),
        )
        yield* Effect.sleep(Duration.millis(result.startAgainInMs ?? 0))
        yield* (yield* ExecutionCoreTasks).restart(attempt.taskId)
        const endedForRetry: RunResult = {
          kind: "crashed",
          attemptId: attempt.attemptId,
        }
        return endedForRetry
      }
      computer.resumedByInstance.delete(attempt.attemptId)
      if (result.outcome === "could-not-start") {
        const reason = result.reason ?? "its executor could not start."
        yield* places.release(instance.instanceId)
        yield* dropInstance(instance.instanceId)
        if (input.pinned !== null)
          return yield* input.unplaced(
            new ExecutionCoreExecutorRefused({
              code: "could_not_start",
              message: reason,
            }),
            refused,
          )
        yield* refuse(instance.placeId, reason)
        continue
      }
      return yield* settledOnceCaughtUp({
        taskId: attempt.taskId,
        attemptId: attempt.attemptId,
        outcome: result.outcome,
        resultRef: result.resultRef,
        gather: result.gather,
        aggregate: result.aggregate,
      })
    }
  }).pipe(
    Effect.ensuring(
      Effect.gen(function* () {
        const places = yield* ExecutionCorePlaces
        for (const instanceId of heldInstances)
          yield* places.dropIfPlaceGone(instanceId)
      }),
    ),
    Effect.ensuring(
      input.placed === null
        ? Effect.void
        : Deferred.succeed(input.placed, null),
    ),
  )
}

function keyOf(start: AttemptKey | CommittedAttempt): AttemptKey {
  return "grant" in start
    ? { taskId: start.attempt.taskId, attemptId: start.attempt.attemptId }
    : start
}

function endedUnderClosedTask(attempt: AttemptKey) {
  return Effect.gen(function* () {
    const tasks = yield* ExecutionCoreTasks
    const view = yield* tasks.view(attempt.taskId)
    if (view === null || view.closedAs === null) return false
    const computer = yield* ExecutionCoreComputer
    const store = yield* ExecutionCoreCommit
    const at = yield* nowIso
    const ended = yield* store.commit(
      [attempt.taskId],
      endUnplacedOfClosedTask({ taskId: attempt.taskId, at }),
    )
    if (!ended.some((row) => row.attemptId === attempt.attemptId)) return false
    computer.waiting.delete(attempt.attemptId)
    yield* Effect.logInfo(
      "An Attempt whose Task had already settled ended without running.",
      {
        code: "attempt_task_settled",
        taskId: attempt.taskId,
        attemptId: attempt.attemptId,
        settledAs: view.closedAs,
      },
    )
    return true
  })
}

function run(
  start: AttemptKey | CommittedAttempt,
  placed: Deferred.Deferred<WaitingReason | null> | null = null,
) {
  const attempt = keyOf(start)
  return Effect.gen(function* () {
    const places = yield* ExecutionCorePlaces
    const live =
      "grant" in start
        ? Option.some(start.attempt)
        : yield* liveRow(attempt.attemptId)
    if (
      Option.isNone(live) ||
      (!("grant" in start) && (yield* endedUnderClosedTask(attempt)))
    ) {
      const skipped: RunResult = {
        kind: "skipped",
        attemptId: attempt.attemptId,
      }
      return skipped
    }
    return yield* onInstance({
      attempt: live.value,
      grant: "grant" in start ? start.grant : null,
      pinned: null,
      placed,
      resumes: null,
      unplaced: (failure, refused) =>
        endedLive({
          attempt,
          outcome:
            failure._tag === "ExecutionCoreExecutorRefused"
              ? "could-not-start"
              : "failed",
          reason: withRefusals(failure.message, refused),
          neverPlaced: true,
        }),
      waiting: () =>
        Effect.succeed<RunResult>({
          kind: "waiting",
          attemptId: attempt.attemptId,
        }),
      elsewhere: () =>
        Effect.succeed<RunResult>({
          kind: "skipped",
          attemptId: attempt.attemptId,
        }),
      turn: places.turn,
    })
  }).pipe(
    failedOnItsOwn(attempt),
    Effect.ensuring(
      placed === null ? Effect.void : Deferred.succeed(placed, null),
    ),
    Effect.withSpan("execution-core.run", {
      attributes: { taskId: attempt.taskId, attemptId: attempt.attemptId },
    }),
  )
}

function resume(
  attempt: AttemptRow,
  sessionOpened: boolean,
  because: CutOffBecause = "stopped",
  placed: Deferred.Deferred<WaitingReason | null> | null = null,
  waitedSince: number | null = null,
): Effect.Effect<RunResult, RunFailure, ExecutionCoreRunServices> {
  return Effect.gen(function* () {
    const places = yield* ExecutionCorePlaces
    const tasks = yield* ExecutionCoreTasks
    const computer = yield* ExecutionCoreComputer
    const crash = (reason: string) =>
      crashedOnceCaughtUp(attempt, reason).pipe(
        Effect.as<RunResult>({ kind: "crashed", attemptId: attempt.attemptId }),
      )
    const live = yield* liveRow(attempt.attemptId)
    if (Option.isNone(live)) {
      const skipped: RunResult = {
        kind: "skipped",
        attemptId: attempt.attemptId,
      }
      return skipped
    }
    if (!sessionOpened)
      return yield* crash(
        "The computer running this Attempt stopped before it opened a harness session, so there is none to pick up where it left off.",
      )
    const calls = yield* tasks.cutOff(live.value).pipe(Effect.result)
    if (calls._tag === "Failure" && diskIsFull(calls.failure))
      return yield* calls.failure
    if (calls._tag === "Failure")
      return yield* crash(
        `The calls this Attempt had in flight could not be read, so it cannot pick up where it left off: ${calls.failure.message}`,
      )
    const continuation = cutOffTurn(calls.success, because)
    const stillHeld: RunResult = {
      kind: "waiting",
      attemptId: attempt.attemptId,
    }
    const waitingSince = waitedSince ?? (yield* Clock.currentTimeMillis)
    const waitsForItsPlace = Effect.gen(function* () {
      if (
        (yield* Clock.currentTimeMillis) - waitingSince >=
        Duration.toMillis(PLACE_RETURN_LIMIT)
      ) {
        computer.waiting.delete(attempt.attemptId)
        return yield* crash(PLACE_DID_NOT_RETURN)
      }
      if (waitedSince === null)
        yield* resumedAgainAtTheLimit(attempt.attemptId, waitingSince)
      return stillHeld
    })
    return yield* onInstance({
      attempt: live.value,
      grant: null,
      pinned: live.value.placeId,
      placed,
      resumes: because === "stopped" ? { waitingSince } : null,
      unplaced: (failure, refused) =>
        because === "held"
          ? Effect.logWarning(
              "The place of an Attempt held for a full disk cannot take it yet; it stays held.",
              {
                attemptId: attempt.attemptId,
                reason: withRefusals(failure.message, refused),
              },
            ).pipe(Effect.as(stillHeld))
          : crash(
              withRefusals(
                `The place this Attempt ran in cannot take it again, so it cannot pick up where it left off: ${failure.message}`,
                refused,
              ),
            ),
      waiting: () =>
        because === "held" ? Effect.succeed(stillHeld) : waitsForItsPlace,
      elsewhere: () =>
        crash(
          "The place this Attempt ran in is on another computer now, so it cannot pick up where it left off.",
        ),
      turn: (turn) => places.resume({ ...turn, continuation }),
    }).pipe(
      Effect.catchTag("ExecutionCoreCannotResume", (refusal) =>
        crash(
          `The computer running this Attempt stopped while it ran, and it cannot pick up where it left off: ${refusal.message}`,
        ),
      ),
    )
  }).pipe(
    failedOnItsOwn(attempt),
    Effect.ensuring(
      placed === null ? Effect.void : Deferred.succeed(placed, null),
    ),
  )
}

export const attemptsLeftWithoutOutcome = new Set<string>()

function outcomeFault(attemptId: string) {
  return (cause: Cause.Cause<unknown>) =>
    Effect.sync(() => attemptsLeftWithoutOutcome.add(attemptId)).pipe(
      Effect.andThen(
        Effect.logError(
          "The Attempt could not be given its outcome; it holds its Task until recover ends it at the next computer start.",
          { code: "attempt_outcome_fault", attemptId, cause },
        ),
      ),
    )
}

function cutOffWithoutOutcome(input: {
  readonly attemptId: string
  readonly cause: Cause.Cause<unknown>
  readonly launchedAt: number
  readonly runFiber: number
}) {
  const { attemptId } = input
  return Effect.gen(function* () {
    const computer = yield* ExecutionCoreComputer
    const phase = computer.phases.of(attemptId) ?? null
    const ranMs = (yield* Clock.currentTimeMillis) - input.launchedAt
    yield* Effect.gen(function* () {
      const attempt = yield* readAttempt(attemptId)
      if (
        Option.isNone(attempt) ||
        attempt.value.endedAt !== null ||
        computer.waiting.has(attemptId)
      )
        return
      yield* Effect.logError(
        "An Attempt's run was interrupted before core gave it an outcome, so it ends crashed and its Task is woken.",
        { code: "attempt_cut_off", attemptId, taskId: attempt.value.taskId },
      )
      yield* Effect.logError(
        "This is what interrupted the Attempt's run before core gave it an outcome: the fiber that interrupted, its spans and calls, where the interrupted fiber was (the run or a fiber it waited on), and how long the run had gone.",
        {
          code: "attempt_cut_off_by",
          attemptId,
          taskId: attempt.value.taskId,
          runFiber: input.runFiber,
          ranMs,
          phase,
          interruptions: interruptionTrace(input.cause),
        },
      )
      yield* crashedOnceCaughtUp(
        attempt.value,
        "This Attempt's run was cut off before it had an outcome.",
      )
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : outcomeFault(attemptId)(cause),
      ),
      Effect.forkIn(computer.background),
    )
  })
}

type CutOffInstance = { readonly configurationDigest: string | null }

function openedASession(
  attempt: AttemptRow,
  cutOff: CutOffInstance | undefined,
) {
  return cutOff === undefined
    ? attempt.resumedAt !== null
    : cutOff.configurationDigest !== null
}

const WAITING_PLACE =
  "The place this Attempt ran in cannot take it now, so it cannot pick up where it left off."

const PLACE_RETURN_LIMIT = Duration.minutes(5)

const PLACE_DID_NOT_RETURN =
  "The place this Attempt ran in did not take it back within 5 minutes, so it cannot pick up where it left off."

const STILL_HELD_TRIES = 12

function goesOnAfterHold(
  attempt: AttemptRow,
  cutOff: CutOffInstance | undefined,
  waited: () => number,
) {
  return Effect.gen(function* () {
    if (yield* letGoWhenMoved(attempt)) return
    const computer = yield* ExecutionCoreComputer
    if (!openedASession(attempt, cutOff)) {
      const ran = yield* run(attempt)
      if (
        ran.kind !== "waiting" ||
        !(yield* (yield* ExecutionCorePlaces).dataDiskIsNearlyFull)
      )
        return
      computer.waiting.delete(attempt.attemptId)
      yield* new ExecutionCorePlaceError({
        message: "This Attempt cannot be placed while the disk is full.",
        cause: DISK_FULL_DETAIL,
      })
      return
    }
    const went = yield* resume(attempt, true, "held")
    if (went.kind !== "waiting") return
    computer.waiting.delete(attempt.attemptId)
    if (
      !(yield* (yield* ExecutionCorePlaces).dataDiskIsNearlyFull) &&
      waited() >= STILL_HELD_TRIES
    ) {
      yield* crashedOnceCaughtUp(attempt, WAITING_PLACE)
      return
    }
    yield* new ExecutionCorePlaceError({
      message: "The place this Attempt ran in cannot take it yet.",
      cause: DISK_FULL_DETAIL,
    })
  })
}

export function takenOnOnceRecorded(
  attemptId: string,
  cause: Cause.Cause<unknown>,
  cutOff?: CutOffInstance,
): Effect.Effect<void, never, ExecutionCoreRunServices> {
  return Effect.gen(function* () {
    const computer = yield* ExecutionCoreComputer
    const places = yield* ExecutionCorePlaces
    yield* Effect.logWarning(
      "The Attempt's end could not be recorded because the disk is full; it is taken on as at a computer start once the store takes writes again.",
      { code: "attempt_end_unrecorded", attemptId, cause: Cause.pretty(cause) },
    )
    let wasOn = cutOff
    let waited = 0
    yield* Effect.gen(function* () {
      yield* places.recordHeldAccounts
      const live = yield* liveRow(attemptId)
      if (Option.isNone(live)) return
      for (const held of yield* readInstances({ live: true })) {
        if (held.liveAttemptId !== attemptId) continue
        yield* places.release(held.instanceId)
        wasOn = held
      }
      yield* places.finishReleases(live.value.taskId)
      computer.phases.launching(attemptId)
      yield* goesOnAfterHold(live.value, wasOn, () => waited++).pipe(
        Effect.ensuring(Effect.sync(() => computer.phases.ended(attemptId))),
      )
    }).pipe(
      Effect.sandbox,
      Effect.tapError((failed) =>
        Effect.sync(() => {
          if (diskIsFull(Cause.squash(failed)))
            computer.phases.unrecorded(attemptId, DISK_FULL_UNRECORDED_END)
        }),
      ),
      Effect.retry({
        schedule: TAKE_ON_AGAIN,
        while: (failed) =>
          !Cause.hasInterruptsOnly(failed) && diskIsFull(Cause.squash(failed)),
      }),
      Effect.catch((failed) =>
        Cause.hasInterruptsOnly(failed)
          ? Effect.interrupt
          : outcomeFault(attemptId)(failed),
      ),
      (takingOn) =>
        Effect.acquireUseRelease(
          Effect.sync(() =>
            computer.phases.unrecorded(attemptId, DISK_FULL_UNRECORDED_END),
          ),
          () => takingOn,
          () => Effect.sync(() => computer.phases.unrecorded(attemptId, null)),
        ),
    )
  })
}

function inBackground<E, R>(
  attemptId: string,
  effect: Effect.Effect<RunResult, E, R>,
  cutOff?: CutOffInstance,
) {
  return Effect.gen(function* () {
    const computer = yield* ExecutionCoreComputer
    computer.phases.launching(attemptId)
    const launchedAt = yield* Clock.currentTimeMillis
    yield* effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.fiberId.pipe(
              Effect.flatMap((runFiber) =>
                cutOffWithoutOutcome({
                  attemptId,
                  cause,
                  launchedAt,
                  runFiber,
                }),
              ),
            )
          : Effect.failCause(cause),
      ),
      Effect.ensuring(Effect.sync(() => computer.phases.ended(attemptId))),
      Effect.catchCause((cause) =>
        diskIsFull(Cause.squash(cause))
          ? takenOnOnceRecorded(attemptId, cause, cutOff)
          : outcomeFault(attemptId)(cause),
      ),
      Effect.forkIn(computer.background),
    )
  })
}

export function runInBackground(
  start: AttemptKey | CommittedAttempt,
  first: Effect.Effect<void> = Effect.void,
  placed: Deferred.Deferred<WaitingReason | null> | null = null,
): Effect.Effect<void, never, ExecutionCoreRunServices> {
  return inBackground(
    keyOf(start).attemptId,
    first.pipe(Effect.andThen(run(start, placed))),
  )
}

function acceptKey(attempt: WaitingAttempt) {
  return `${attempt.acceptedAt}\u0000${attempt.attemptId}`
}

function inAcceptOrder(left: WaitingAttempt, right: WaitingAttempt) {
  const leftKey = acceptKey(left)
  const rightKey = acceptKey(right)
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0
}

const PLACED_TOGETHER = 8

export function runWaiting(reasons: ReadonlySet<WaitingReason>) {
  return Effect.gen(function* () {
    const computer = yield* ExecutionCoreComputer
    for (const reason of reasons)
      computer.woken.set(reason, (computer.woken.get(reason) ?? 0) + 1)
    const waiting = [...computer.waiting.values()]
      .filter((entry) => reasons.has(entry.reason))
      .sort(inAcceptOrder)
    for (const entry of waiting) computer.waiting.delete(entry.attemptId)
    for (let from = 0; from < waiting.length; from += PLACED_TOGETHER) {
      const placements = yield* Effect.forEach(
        waiting.slice(from, from + PLACED_TOGETHER),
        (entry) =>
          Effect.gen(function* () {
            const placed = yield* Deferred.make<WaitingReason | null>()
            yield* entry.resumes === undefined
              ? runInBackground(entry, Effect.void, placed)
              : resumeOnceWoken({ ...entry, resumes: entry.resumes }, placed)
            return yield* Deferred.await(placed)
          }),
        { concurrency: "unbounded" },
      )
      if (!placements.includes("room")) continue
      for (const rest of waiting.slice(from + PLACED_TOGETHER))
        if (!computer.waiting.has(rest.attemptId))
          computer.waiting.set(rest.attemptId, rest)
      return
    }
  })
}

function resumeOnceWoken(
  waited: WaitingAttempt & {
    readonly resumes: { readonly waitingSince: number }
  },
  placed: Deferred.Deferred<WaitingReason | null> | null,
) {
  return inBackground(
    waited.attemptId,
    Effect.gen(function* () {
      const live = yield* liveRow(waited.attemptId)
      if (Option.isNone(live)) {
        const skipped: RunResult = {
          kind: "skipped",
          attemptId: waited.attemptId,
        }
        return skipped
      }
      return yield* resume(
        live.value,
        true,
        "stopped",
        placed,
        waited.resumes.waitingSince,
      )
    }).pipe(
      Effect.ensuring(
        placed === null ? Effect.void : Deferred.succeed(placed, null),
      ),
    ),
  )
}

function resumedAgainAtTheLimit(attemptId: string, waitingSince: number) {
  return Effect.gen(function* () {
    const computer = yield* ExecutionCoreComputer
    const services = yield* Effect.context<ExecutionCoreRunServices>()
    yield* Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* Effect.sleep(
        Duration.millis(
          Math.max(
            0,
            waitingSince + Duration.toMillis(PLACE_RETURN_LIMIT) - now,
          ),
        ),
      )
      const waited = computer.waiting.get(attemptId)
      if (waited?.resumes === undefined) return
      computer.waiting.delete(attemptId)
      yield* resumeOnceWoken({ ...waited, resumes: waited.resumes }, null)
    }).pipe(Effect.provide(services), Effect.forkIn(computer.background))
  })
}

function resumeInBackground(
  attempt: AttemptRow,
  cutOff: CutOffInstance | undefined,
) {
  return inBackground(
    attempt.attemptId,
    resume(attempt, openedASession(attempt, cutOff)),
    cutOff,
  )
}

type RecoveredAttempt =
  | { readonly kind: "ran" | "resumed" | "skipped" }
  | { readonly kind: "crashed"; readonly woke: boolean; readonly held: boolean }

function letGo(attempt: AttemptRow) {
  return Effect.gen(function* () {
    const store = yield* ExecutionCoreCommit
    const at = yield* nowIso
    yield* store.commit(
      [attempt.taskId],
      Effect.gen(function* () {
        yield* endAttempt({
          attemptId: attempt.attemptId,
          outcome: "crashed",
          at,
          resultRef: null,
        })
        yield* clearInstanceAttempt(attempt.attemptId, at)
      }),
    )
  })
}

function letGoWhenMoved(attempt: AttemptRow) {
  return Effect.gen(function* () {
    if (!(yield* (yield* ExecutionCoreTasks).heldElsewhere(attempt.taskId)))
      return false
    yield* letGo(attempt)
    return true
  })
}

export function recoverAttempt(
  attempt: AttemptRow,
  cutOff: CutOffInstance | undefined,
) {
  return Effect.gen(function* () {
    if (yield* letGoWhenMoved(attempt)) {
      const skipped: RecoveredAttempt = { kind: "skipped" }
      return skipped
    }
    if (cutOff === undefined && attempt.resumedAt === null) {
      yield* runInBackground(attempt)
      const ran: RecoveredAttempt = { kind: "ran" }
      return ran
    }
    if (
      cutOff === undefined ||
      (attempt.resumedAt === null && (yield* pickedUp(attempt)))
    ) {
      yield* resumeInBackground(attempt, cutOff)
      const resumed: RecoveredAttempt = { kind: "resumed" }
      return resumed
    }
    const woken = yield* crashAndWake(
      attempt,
      "The computer running this Attempt stopped again while it was picking up where it left off.",
    )
    const crashed: RecoveredAttempt =
      woken === "none"
        ? { kind: "skipped" }
        : { kind: "crashed", woke: woken === "woke", held: woken === "held" }
    return crashed
  })
}
