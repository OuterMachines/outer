import { Cause, Effect, Exit, Option } from "effect"
import { crashAndWake, crashedTwiceInARow } from "#outer/execution-core/crash"
import {
  ExecutionCoreCommit,
  ExecutionCorePlaces,
  ExecutionCoreComputer,
  ExecutionCoreTasks,
} from "#outer/execution-core/ports"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  crashedLatestAttemptsFor,
  dropInstance,
  endAttemptsLeftOpenOnCanceledTasks,
  insertAttempt,
  liveAttemptsRecordedFor,
  readAttempt,
  readInstances,
  readsRunning,
  returnCutOffInputs,
} from "#outer/execution-core/rows"
import { recoverAttempt, takenOnOnceRecorded } from "#outer/execution-core/run"
import { diskIsFull } from "#outer/database/disk-full"

type Recovered = {
  readonly ran: ReadonlyArray<string>
  readonly resumed: ReadonlyArray<string>
  readonly crashed: ReadonlyArray<string>
  readonly woke: ReadonlyArray<string>
  readonly held: ReadonlyArray<string>
  readonly faulted: ReadonlyArray<string>
}

export function editsLostWithRemovedComputer(computer: string) {
  return `The changes this Task made in its copies of its folders on ${computer} that were not merged are lost with that computer: its copies here start from the folders' merged heads, so check the files it wrote or changed there before relying on them.`
}

function takenOverBecause(from: { computer: string; removed: boolean }) {
  return from.removed
    ? `This computer took the Task over because ${from.computer} was removed from your computers while it ran this Attempt. ${editsLostWithRemovedComputer(from.computer)}`
    : `This computer took the Task over because ${from.computer} stopped answering while it ran this Attempt, so the Attempt cannot pick up where it left off. The changes this Task made in its copies of its folders on ${from.computer} that were not merged stay there: its copies here start from the folders' merged heads, so check the files it wrote or changed there before relying on them.`
}

export function cutOffByTakeOver(
  attempt: Parameters<typeof insertAttempt>[0]["attempt"],
  from: { readonly computer: string; readonly removed: boolean },
) {
  return Effect.gen(function* () {
    const store = yield* ExecutionCoreCommit
    yield* store.commit([attempt.taskId], insertAttempt({ attempt }))
    const row = yield* readAttempt(attempt.attemptId)
    if (Option.isNone(row) || row.value.outcome !== null) return "none"
    const because = takenOverBecause(from)
    return yield* crashAndWake(row.value, because, because)
  })
}

function wakeLostRoot(taskId: string) {
  return Effect.gen(function* () {
    const tasks = yield* ExecutionCoreTasks
    if (!(yield* readsRunning(taskId))) {
      if ((yield* tasks.parent(taskId)) !== null) return false
      if (yield* crashedTwiceInARow(taskId)) return false
    }
    yield* tasks.restart(taskId)
    return true
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logError(
            "A crashed root whose wake was lost could not be woken at computer start; the next computer start tries it again.",
            { code: "crash_wake_failed", taskId, cause: Cause.pretty(cause) },
          ).pipe(Effect.as(false)),
    ),
  )
}

function wakeLostRoots(computerId: string) {
  return Effect.gen(function* () {
    const woke: Array<string> = []
    for (const attempt of yield* crashedLatestAttemptsFor(computerId))
      if (yield* wakeLostRoot(attempt.taskId)) woke.push(attempt.taskId)
    return woke
  })
}

function endAttemptsCanceledElsewhere() {
  return Effect.gen(function* () {
    const ended = yield* endAttemptsLeftOpenOnCanceledTasks(
      yield* SqliteGatewayDatabase,
    )
    if (ended.length > 0)
      yield* Effect.logInfo(
        "Attempts of canceled Tasks that ran on another computer were still listed as running here, since their end never reached this computer; they are ended here as canceled.",
        {
          code: "attempts_canceled_elsewhere_ended",
          attempts: ended.map((row) => row.attemptId),
          taskIds: [...new Set(ended.map((row) => row.taskId))],
        },
      )
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "The Attempts of canceled Tasks that ran on another computer could not be ended here; they still count as running until the next computer start.",
            { cause: Cause.pretty(cause) },
          ),
    ),
  )
}

export function recover() {
  return Effect.gen(function* () {
    const computer = yield* ExecutionCoreComputer
    const places = yield* ExecutionCorePlaces
    yield* endAttemptsCanceledElsewhere()
    yield* returnCutOffInputs(computer.computerId)
    const woke = [...(yield* wakeLostRoots(computer.computerId))]
    const live = yield* liveAttemptsRecordedFor(computer.computerId)
    const liveIds = new Set(live.map((attempt) => attempt.attemptId))
    const instances = [
      ...(yield* readInstances({ live: true })),
      ...(yield* readInstances({ live: false })),
    ]
    for (const instance of instances) {
      yield* places.endProcesses(instance.processes)
      yield* dropInstance(instance.instanceId)
    }
    const cutOff = new Map(
      instances.flatMap((instance) =>
        instance.liveAttemptId !== null && liveIds.has(instance.liveAttemptId)
          ? [[instance.liveAttemptId, instance] as const]
          : [],
      ),
    )
    const ran: Array<string> = []
    const resumed: Array<string> = []
    const crashed: Array<string> = []
    const held: Array<string> = []
    const faulted: Array<string> = []
    const tasks = yield* ExecutionCoreTasks
    for (const attempt of live) {
      const recovering = recoverAttempt(
        attempt,
        cutOff.get(attempt.attemptId),
      ).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : diskIsFull(Cause.squash(cause))
              ? takenOnOnceRecorded(
                  attempt.attemptId,
                  cause,
                  cutOff.get(attempt.attemptId),
                ).pipe(Effect.forkIn(computer.background), Effect.as(null))
              : Effect.logError(
                  "An Attempt could not be recovered at computer start; it stays live and the next computer start tries it again.",
                  {
                    code: "attempt_recovery_failed",
                    taskId: attempt.taskId,
                    attemptId: attempt.attemptId,
                    cause: Cause.pretty(cause),
                  },
                ).pipe(Effect.as(null)),
        ),
      )
      if (yield* tasks.mayBeTakenOver(attempt.taskId)) {
        yield* tasks
          .peersHeard(attempt.taskId)
          .pipe(Effect.andThen(recovering), Effect.forkIn(computer.background))
        continue
      }
      if (yield* tasks.keptCallsRunning(attempt.taskId)) {
        yield* tasks
          .keptCallsEnded(attempt.taskId)
          .pipe(Effect.andThen(recovering), Effect.forkIn(computer.background))
        continue
      }
      const recovered = yield* recovering
      if (recovered === null) faulted.push(attempt.attemptId)
      else if (recovered.kind === "ran") ran.push(attempt.attemptId)
      else if (recovered.kind === "resumed") resumed.push(attempt.attemptId)
      else if (recovered.kind === "crashed") {
        crashed.push(attempt.attemptId)
        if (recovered.woke) woke.push(attempt.taskId)
        if (recovered.held) held.push(attempt.taskId)
      }
    }
    const done: Recovered = { ran, resumed, crashed, woke, held, faulted }
    return done
  })
}

export function closeIdleInstances() {
  return Effect.gen(function* () {
    const places = yield* ExecutionCorePlaces
    const closed = yield* Effect.forEach(
      yield* readInstances({ live: false }),
      (instance) =>
        places
          .release(instance.instanceId)
          .pipe(
            Effect.andThen(
              instance.keptForTaskId === null
                ? dropInstance(instance.instanceId)
                : Effect.void,
            ),
            Effect.exit,
          ),
      { concurrency: "unbounded" },
    )
    const failed = closed.find(Exit.isFailure)
    if (failed !== undefined) return yield* failed
    return yield* Effect.void
  })
}
