import type { TaskView } from "@outer/gate/contracts/task"
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Option,
  Predicate,
  PubSub,
} from "effect"
import { raiseProblem } from "#outer/task/core/raise-routing"
import { TaskQueryService } from "#outer/task/queries/service"

const FIRST_RETRY_MS = 1_000
const LONGEST_RETRY_MS = 60_000

type Unreleased = {
  readonly taskId: string
  readonly cause: Cause.Cause<unknown>
}

function failureText(cause: Cause.Cause<unknown>) {
  const failure = Cause.squash(cause)
  const text =
    Predicate.hasProperty(failure, "message") &&
    Predicate.isString(failure.message)
      ? failure.message
      : ""
  return (
    text
      .split("\n")[0]
      ?.trim()
      .replace(/[.\s]+$/u, "") || "an unknown failure"
  )
}

export function releaseUntilStarted<E, R, R2, R3>(input: {
  readonly taskIds: ReadonlyArray<string>
  readonly release: (taskId: string) => Effect.Effect<void, E, R>
  readonly awaitsStart: (taskId: string) => Effect.Effect<boolean, never, R3>
  readonly stillUnstarted: (
    unreleased: ReadonlyArray<Unreleased>,
  ) => Effect.Effect<void, never, R2>
  readonly erasures: PubSub.PubSub<ReadonlyArray<string>>
}) {
  return Effect.gen(function* () {
    let pending = input.taskIds
    let waitMs = FIRST_RETRY_MS
    let told = false
    const erased = new Set<string>()
    const allErased = yield* Deferred.make<void>()
    const erasures = yield* PubSub.subscribe(input.erasures)
    yield* PubSub.take(erasures).pipe(
      Effect.flatMap((taskIds) => {
        for (const taskId of taskIds)
          if (pending.includes(taskId)) erased.add(taskId)
        return pending.every((taskId) => erased.has(taskId))
          ? Deferred.succeed(allErased, undefined)
          : Effect.void
      }),
      Effect.forever,
      Effect.forkScoped,
    )
    while (pending.length > 0) {
      yield* Effect.sleep(Duration.millis(waitMs)).pipe(
        Effect.raceFirst(Deferred.await(allErased)),
      )
      const present = pending.filter((taskId) => !erased.has(taskId))
      if (present.length < pending.length)
        yield* Effect.logInfo(
          `The admitted Tasks ${pending.filter((taskId) => erased.has(taskId)).join(", ")} were deleted; Outer stops trying to start them.`,
          { code: "release_abandoned" },
        )
      pending = present
      if (pending.length === 0) return
      const awaiting = yield* Effect.filter(pending, input.awaitsStart)
      if (awaiting.length < pending.length)
        yield* Effect.logInfo(
          `The admitted Tasks ${pending.filter((taskId) => !awaiting.includes(taskId)).join(", ")} no longer wait to start; Outer stops trying to start them.`,
          { code: "release_abandoned" },
        )
      pending = awaiting
      const unreleased: Array<Unreleased> = []
      for (const taskId of pending) {
        const exit = yield* Effect.exit(input.release(taskId))
        if (Exit.isFailure(exit)) unreleased.push({ taskId, cause: exit.cause })
      }
      pending = unreleased.map((entry) => entry.taskId)
      if (unreleased.length > 0 && !told && waitMs >= LONGEST_RETRY_MS) {
        told = true
        yield* input.stillUnstarted(unreleased)
      }
      const latest = unreleased.at(-1)
      if (latest !== undefined)
        yield* Effect.logWarning(
          `The admitted Tasks ${pending.join(", ")} still could not start; Outer tries again in ${Math.min(waitMs * 2, LONGEST_RETRY_MS) / 1_000} s.`,
          { code: "release_failed", cause: Cause.pretty(latest.cause) },
        )
      waitMs = Math.min(waitMs * 2, LONGEST_RETRY_MS)
    }
  }).pipe(Effect.scoped)
}

function titleOf(task: TaskView) {
  return task.title ?? `Task ${task.shortId}`
}

export function raiseUnstarted(unreleased: ReadonlyArray<Unreleased>) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const read = (taskId: string) =>
      queries.getTask(taskId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      )
    const byRoot = new Map<
      string,
      {
        readonly root: TaskView
        readonly titles: Array<string>
        readonly taskIds: Array<string>
        readonly cause: Cause.Cause<unknown>
      }
    >()
    for (const entry of unreleased) {
      const task = yield* read(entry.taskId)
      if (task === undefined) continue
      const rootId = task.rootRef.taskId
      const known = byRoot.get(rootId)
      if (known !== undefined) {
        known.titles.push(titleOf(task))
        known.taskIds.push(task.taskId)
        continue
      }
      const root = rootId === task.taskId ? task : yield* read(rootId)
      if (root === undefined) continue
      byRoot.set(rootId, {
        root,
        titles: [titleOf(task)],
        taskIds: [task.taskId],
        cause: entry.cause,
      })
    }
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    for (const group of byRoot.values()) {
      const many = group.titles.length > 1
      yield* raiseProblem({
        raiser: group.root,
        attemptId: null,
        origin: "system",
        summary: many
          ? `${group.titles.length} Tasks under "${titleOf(group.root)}" could not start`
          : `"${group.titles[0]}" could not start`,
        detail: `Outer created ${group.titles.map((title) => `"${title}"`).join(", ")} but could not start ${many ? "them" : "it"}: ${failureText(group.cause)}. It keeps trying every minute.`,
        key: `release:${[...group.taskIds].sort().join(",")}`,
        at,
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            `Tasks under ${group.root.taskId} that could not start could not be raised either.`,
            { code: "release_failed", cause: Cause.pretty(cause) },
          ),
        ),
      )
    }
  })
}
