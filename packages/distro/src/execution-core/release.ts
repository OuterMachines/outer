import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Context, Effect, Option } from "effect"
import {
  beforeOtherSqliteCommitHooks,
  withoutSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { dependentsOf } from "#outer/execution-core/dependencies"
import { UNPLACED_PLACE } from "#outer/execution-core/plan"
import {
  ExecutionCoreCommit,
  ExecutionCoreComputer,
  ExecutionCoreStoreError,
  ExecutionCoreTasks,
  type AttemptRow,
  type CommittedAttempt,
  type ConsumedInput,
  type HandIn,
  type ReleasedResult,
  type ReleaseView,
  type SubtreeTask,
} from "#outer/execution-core/ports"
import {
  consumeInputs,
  insertAttempt,
  insertGrant,
  liveAttemptOf,
  nowIso,
  withdrawQueued,
} from "#outer/execution-core/rows"
import {
  type ExecutionCoreRunServices,
  interruptInBackground,
  runInBackground,
} from "#outer/execution-core/run"
import {
  endTasksWithin,
  endUnplacedOfClosedTask,
} from "#outer/execution-core/end"

export const ExecutionCoreReleasing = Context.Reference<boolean>(
  "@outer/distro/ExecutionCoreReleasing",
  { defaultValue: () => false },
)

export type Released = {
  readonly started: ReadonlyArray<CommittedAttempt>
  readonly ended: ReadonlyArray<AttemptRow>
  readonly canceled: ReadonlyArray<string>
  readonly handIns: ReadonlyArray<HandIn>
  readonly touched: ReadonlyArray<string>
}

function resultInputs(results: ReadonlyArray<ReleasedResult>) {
  return results.map(
    (result): ConsumedInput => ({ kind: "result", ref: result.ref }),
  )
}

function mergeInputs(
  first: ReadonlyArray<ConsumedInput>,
  second: ReadonlyArray<ConsumedInput>,
): ReadonlyArray<ConsumedInput> {
  if (second.length === 0) return first
  if (first.length === 0) return second
  const seen = new Set(first.map((entry) => `${entry.kind}:${entry.ref}`))
  const merged = [...first]
  for (const entry of second) {
    const key = `${entry.kind}:${entry.ref}`
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(entry)
  }
  return merged
}

export function startWithin(input: {
  readonly taskId: string
  readonly inputs: ReadonlyArray<ConsumedInput>
  readonly at: string
}) {
  return Effect.gen(function* () {
    const tasks = yield* ExecutionCoreTasks
    const computer = yield* ExecutionCoreComputer
    const { attemptId, plan, results } = yield* tasks.released(
      input.taskId,
      input.at,
    )
    yield* tasks.closeEndedWaits({
      taskId: input.taskId,
      excludeAttemptId: attemptId,
      at: input.at,
    })
    const inserted = yield* insertAttempt({
      attempt: {
        attemptId,
        taskId: input.taskId,
        placeId: UNPLACED_PLACE,
        executorId: plan.executorId,
        modelId: plan.modelId,
        effort: plan.effort,
        speed: plan.speed,
        goalRevision: plan.goalRevision,
        account: plan.account,
        computerId: computer.computerId,
        promptRef: plan.promptRef,
        grantId: plan.grant.grantId,
        startedAt: input.at,
      },
    })
    if (Option.isNone(inserted))
      return yield* new ExecutionCoreStoreError({
        message: `The one-live index refused released Attempt ${attemptId} after its commit read Task ${input.taskId} as free.`,
      })
    const taken = yield* consumeInputs({
      taskId: input.taskId,
      attemptId,
      named: mergeInputs(input.inputs, results),
      folded: [],
      everyQueued: true,
    })
    if (taken === null)
      return yield* new ExecutionCoreStoreError({
        message: `The consume-once index refused released Attempt ${attemptId} after its commit read its inputs as unread.`,
      })
    const grant = yield* insertGrant({
      attemptId,
      grant: plan.grant,
      at: input.at,
    })
    const { resumes } = yield* tasks.recordStarted({
      attempt: inserted.value,
      executorId: plan.executorId,
      grantId: grant.grantId,
      inputs: taken,
    })
    return { attempt: inserted.value, grant, resumes }
  })
}

function startReleased(input: Parameters<typeof startWithin>[0]) {
  return startWithin(input).pipe(
    Effect.tap((started) =>
      Effect.annotateCurrentSpan({ attemptId: started.attempt.attemptId }),
    ),
    Effect.withSpan("execution-core.accept", {
      attributes: { taskId: input.taskId, released: true },
    }),
  )
}

function releasesNow(view: ReleaseView) {
  const pending = view.gates.flatMap((gate) =>
    gate.result !== null && !gate.consumed ? [gate.result] : [],
  )
  const waiting = view.gates.some(
    (gate) => gate.result === null && !gate.commandChild,
  )
  const returning = view.gates.some(
    (gate) => gate.result === null && gate.returnQueued,
  )
  const now =
    pending.length > 0 &&
    !returning &&
    (!waiting ||
      view.wakesEach ||
      view.gates.some(
        (gate) => gate.wakesOwn && gate.result !== null && !gate.consumed,
      ) ||
      (view.attempted &&
        pending.some((result) => result.outcome !== "succeeded")))
  return { pending, now }
}

export function releaseWithin(input: {
  readonly sources: ReadonlyArray<string>
  readonly at: string
}) {
  return Effect.gen(function* () {
    const tasks = yield* ExecutionCoreTasks
    const started: Array<CommittedAttempt> = []
    const ended: Array<AttemptRow> = []
    const canceled: Array<string> = []
    const cancelsChildren = new Set<string>()
    const handIns = new Map<string, HandIn>()
    const queue: Array<string> = []
    const seen = new Set<string>()
    const moved = new Set<string>()
    const touched = new Set<string>()
    const revisit = (taskId: string) => {
      seen.delete(taskId)
      queue.push(taskId)
    }
    const followers = (taskId: string, view: ReleaseView) =>
      Effect.gen(function* () {
        const rows = yield* dependentsOf([taskId])
        for (const row of rows) revisit(row.dependentTaskId)
        if (view.parentTaskId !== null) revisit(view.parentTaskId)
      })
    const cancelChildren = (
      taskId: string,
      reason: (child: SubtreeTask) => string,
      key: string,
      reaches: (child: SubtreeTask) => boolean,
    ) =>
      Effect.gen(function* () {
        if (cancelsChildren.has(taskId)) return
        cancelsChildren.add(taskId)
        const reached = (yield* tasks.subtree(taskId)).filter(reaches)
        const open = yield* Effect.filter(
          reached.map((child) => child.taskId),
          (childTaskId) =>
            Effect.map(
              tasks.heldElsewhere(childTaskId),
              (elsewhere) => !elsewhere,
            ),
        )
        if (open.length === 0) return
        const reasons = new Map(
          reached.map((child) => [child.taskId, reason(child)]),
        )
        for (const childReason of new Set(
          open.map((childTaskId) => reasons.get(childTaskId) ?? ""),
        )) {
          const childTaskIds = open.filter(
            (childTaskId) => reasons.get(childTaskId) === childReason,
          )
          const done = yield* endTasksWithin({
            taskIds: childTaskIds,
            writes: childTaskIds,
            outcome: "canceled",
            reason: childReason,
            by: { taskId, key },
            at: input.at,
          })
          ended.push(...done.attempts)
        }
        canceled.push(...open)
        for (const childTaskId of open) {
          moved.add(childTaskId)
          touched.add(childTaskId)
          revisit(childTaskId)
        }
      })
    const settleDoneChildren = (taskId: string) =>
      Effect.gen(function* () {
        const done = (yield* tasks.subtree(taskId)).filter(
          (child) =>
            child.done && !child.detached && child.parentTaskId === taskId,
        )
        for (const child of done) {
          if (yield* tasks.heldElsewhere(child.taskId)) continue
          yield* tasks.settleDone({
            taskId: child.taskId,
            reason: `Its parent Task ${taskId} settled.`,
          })
          moved.add(child.taskId)
          touched.add(child.taskId)
          revisit(child.taskId)
        }
      })
    for (const source of input.sources) {
      moved.add(source)
      queue.push(source)
    }
    while (queue.length > 0) {
      const taskId = queue.shift()
      if (taskId === undefined || seen.has(taskId)) continue
      seen.add(taskId)
      const changed = moved.delete(taskId)
      const view = yield* tasks.view(taskId)
      if (view === null) {
        if (changed)
          for (const row of yield* dependentsOf([taskId]))
            revisit(row.dependentTaskId)
        continue
      }
      touched.add(taskId)
      if (view.closedAs !== null) {
        if (!changed) continue
        ended.push(
          ...(yield* endUnplacedOfClosedTask({ taskId, at: input.at })),
        )
        yield* withdrawQueued(taskId)
        yield* followers(taskId, view)
        if (view.closedAs === "succeeded") yield* settleDoneChildren(taskId)
        yield* view.closedAs === "succeeded"
          ? cancelChildren(
              taskId,
              (child) =>
                child.crashed
                  ? `Its parent Task ${taskId} settled while this Task was held by a crash.`
                  : `Its parent Task ${taskId} settled, and this Task ran in its workspace.`,
              `parent-succeeded:${taskId}`,
              (child) =>
                !child.detached &&
                child.parentTaskId === taskId &&
                (child.crashed || (child.inParentWorkspace && !child.done)),
            )
          : cancelChildren(
              taskId,
              () =>
                `Its parent Task ${taskId} ${view.closedAs === "failed" ? "failed" : "was canceled"}.`,
              `parent-${view.closedAs}:${taskId}`,
              (child) => view.closedAs === "canceled" || !child.detached,
            )
        continue
      }
      if (changed) yield* followers(taskId, view)
      if (view.held) continue
      if (yield* tasks.heldElsewhere(taskId)) continue
      const live = yield* liveAttemptOf(taskId)
      const release = releasesNow(view)
      if (live !== undefined) {
        if (release.pending.length > 0 && view.startsFromGates) {
          const previous = handIns.get(live.attemptId)
          handIns.set(live.attemptId, {
            attempt: live,
            results: [
              ...new Map(
                [...(previous?.results ?? []), ...release.pending].map(
                  (result) => [result.ref, result],
                ),
              ).values(),
            ],
          })
        }
        continue
      }
      if (release.now && view.startsFromGates) {
        started.push(
          yield* startReleased({
            taskId,
            inputs: resultInputs(release.pending),
            at: input.at,
          }),
        )
        continue
      }
      const step = yield* tasks.decide(taskId)
      switch (step.kind) {
        case "none":
          break
        case "closed":
          moved.add(taskId)
          revisit(taskId)
          break
        case "start":
          started.push(
            yield* startReleased({
              taskId,
              inputs: step.inputs,
              at: input.at,
            }),
          )
          break
        case "cancel-children":
          if (cancelsChildren.has(taskId)) break
          yield* cancelChildren(
            taskId,
            () => step.reason,
            `parent-finishing:${taskId}`,
            (child) => !child.detached,
          )
          revisit(taskId)
          break
      }
    }
    const released: Released = {
      started,
      ended,
      canceled,
      handIns: [...handIns.values()],
      touched: [...touched],
    }
    return released
  })
}

export function afterRelease(
  released: Released,
): Effect.Effect<void, never, ExecutionCoreRunServices> {
  return Effect.gen(function* () {
    const tasks = yield* ExecutionCoreTasks
    for (const attempt of released.started) yield* runInBackground(attempt)
    yield* interruptInBackground(released.ended)
    yield* tasks
      .afterRelease({
        handIns: released.handIns,
        touched: released.touched,
      })
      .pipe(
        Effect.catchTag("ExecutionCoreTaskError", (cause) =>
          Effect.logError(
            "What a release hands on after its commit could not all be handed on; the next computer start releases it again.",
            { code: "release_after_commit_failed", cause },
          ),
        ),
      )
  })
}

type CommittedRelease<A> = {
  readonly value: A
  readonly released: Released
}

export function commitReleasing<A, E, R, R2 = never>(input: {
  readonly taskIds: ReadonlyArray<string>
  readonly sources: (value: A) => ReadonlyArray<string>
  readonly body: (at: string) => Effect.Effect<A, E, R>
  readonly committed?: (value: A) => Effect.Effect<void, never, R2>
}) {
  return Effect.gen(function* () {
    const store = yield* ExecutionCoreCommit
    const at = yield* nowIso
    const committed = yield* store.commit(
      input.taskIds,
      Effect.gen(function* () {
        const value = yield* input.body(at)
        const released = yield* releaseWithin({
          sources: input.sources(value),
          at,
        })
        const done: CommittedRelease<A> = { value, released }
        return done
      }).pipe(Effect.provideService(ExecutionCoreReleasing, true)),
    )
    if (input.committed !== undefined) yield* input.committed(committed.value)
    yield* afterRelease(committed.released)
    return committed
  })
}

export function releaseHandingOn<R>(input: {
  readonly sources: ReadonlyArray<string>
  readonly handOn: (after: Effect.Effect<void>) => Effect.Effect<void, never, R>
}) {
  return Effect.gen(function* () {
    const store = yield* ExecutionCoreCommit
    const after = yield* Effect.context<ExecutionCoreRunServices>()
    const at = yield* nowIso
    const released = yield* store.commit(
      input.sources,
      releaseWithin({ sources: input.sources, at }).pipe(
        Effect.provideService(ExecutionCoreReleasing, true),
      ),
    )
    yield* input.handOn(afterRelease(released).pipe(Effect.provide(after)))
  })
}

export function release(sources: ReadonlyArray<string>) {
  return commitReleasing({
    taskIds: sources,
    sources: () => sources,
    body: () => Effect.void,
  }).pipe(Effect.map((done) => done.released))
}

export function releaseInCommit(input: {
  readonly sources: ReadonlyArray<string>
  readonly database: SqliteGatewayDatabaseService
  readonly key: string
  readonly afterCommit: <R>(
    after: Effect.Effect<void, never, R>,
  ) => Effect.Effect<void, never, R>
}) {
  return Effect.gen(function* () {
    if (yield* ExecutionCoreReleasing) return
    const released = yield* releaseWithin({
      sources: input.sources,
      at: yield* nowIso,
    }).pipe(Effect.provideService(ExecutionCoreReleasing, true))
    const after = yield* Effect.context<ExecutionCoreRunServices>()
    yield* beforeOtherSqliteCommitHooks(
      input
        .afterCommit(afterRelease(released))
        .pipe(Effect.provide(withoutSqliteTransaction(after, input.database))),
      input.database,
      input.key,
    )
  })
}
