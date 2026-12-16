import { Effect, Option } from "effect"
import { endTasksWithin, type EndedTasks } from "#outer/execution-core/end"
import {
  ExecutionCoreCommit,
  ExecutionCorePlaces,
  ExecutionCoreComputer,
  ExecutionCoreStoreError,
  ExecutionCoreTaskError,
  ExecutionCoreTasks,
  type AttemptRow,
  type ConsumedInput,
  type EndedBy,
  type GrantRow,
} from "#outer/execution-core/ports"
import type { AttemptPlan } from "#outer/execution-core/plan"
import {
  afterRelease,
  ExecutionCoreReleasing,
  releaseWithin,
  startWithin,
  type Released,
} from "#outer/execution-core/release"
import {
  acceptRows,
  consumeInputs,
  inputRecorded,
  insertAttempt,
  insertGrant,
  latestAttemptOf,
  liveAttemptOf,
  liveAttemptsOf,
  nowIso,
  queueInput,
  queuedEventRefs,
  readAttempt,
  unconsumedInputs,
  type AcceptRead,
} from "#outer/execution-core/rows"
import { interrupted, runInBackground } from "#outer/execution-core/run"

type PreparedStart<P> = {
  readonly plan: AttemptPlan
  readonly folded?: ReadonlyArray<ConsumedInput>
  readonly value: P
}

export type AcceptDecision<P> =
  | {
      readonly kind: "started"
      readonly attempt: AttemptRow
      readonly value: P
    }
  | { readonly kind: "replayed"; readonly attempt: AttemptRow }
  | { readonly kind: "live"; readonly attempt: AttemptRow }
  | { readonly kind: "consumed"; readonly attemptId: string }
  | {
      readonly kind: "held"
      readonly taskId: string
      readonly by: string
      readonly closed: boolean
      readonly budget?: true
    }

type Decided =
  | { readonly kind: "replayed"; readonly attempt: AttemptRow }
  | { readonly kind: "consumed"; readonly attemptId: string }
  | { readonly kind: "live"; readonly attempt: AttemptRow }

function decided(read: AcceptRead): Option.Option<Decided> {
  if (read.existing !== null)
    return Option.some({ kind: "replayed", attempt: read.existing })
  if (read.consumedBy !== null)
    return Option.some({ kind: "consumed", attemptId: read.consumedBy })
  if (read.live !== null)
    return Option.some({ kind: "live", attempt: read.live })
  return Option.none()
}

function interruptedFirst(attempts: ReadonlyArray<AttemptRow>) {
  return Effect.gen(function* () {
    const places = yield* ExecutionCorePlaces
    const computer = yield* ExecutionCoreComputer
    return interrupted(attempts).pipe(
      Effect.provideService(ExecutionCorePlaces, places),
      Effect.provideService(ExecutionCoreComputer, computer),
    )
  })
}

function backstopRefused(attemptId: string, index: string) {
  return new ExecutionCoreStoreError({
    message: `The ${index} index refused Attempt ${attemptId} after its commit read the Task as free.`,
  })
}

function releasedBelow(taskId: string, at: string) {
  return Effect.gen(function* () {
    const tasks = yield* ExecutionCoreTasks
    return yield* releaseWithin({
      sources: (yield* tasks.subtree(taskId)).map((below) => below.taskId),
      at,
    }).pipe(Effect.provideService(ExecutionCoreReleasing, true))
  })
}

export function accept<P, E0, R0, E1, R1>(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly consumed: ReadonlyArray<ConsumedInput>
  readonly prepare: Effect.Effect<PreparedStart<P>, E0, R0>
  readonly within: (
    attempt: AttemptRow,
    value: P,
  ) => Effect.Effect<{ readonly resumes: boolean }, E1, R1>
}) {
  return Effect.gen(function* () {
    const store = yield* ExecutionCoreCommit
    const computer = yield* ExecutionCoreComputer
    const tasks = yield* ExecutionCoreTasks
    const prepared = yield* input.prepare
    const at = yield* nowIso
    const committed = yield* store
      .commit(
        [input.taskId],
        Effect.gen(function* () {
          const read = decided(
            yield* acceptRows({
              taskId: input.taskId,
              attemptId: input.attemptId,
              inputs: input.consumed,
            }),
          )
          if (Option.isSome(read)) return read.value
          const under = yield* tasks.heldBy(input.taskId)
          if (under !== null) {
            const held: AcceptDecision<P> = {
              kind: "held",
              taskId: input.taskId,
              by: under.taskId,
              closed: under.closed,
              ...(under.budget === true ? { budget: true as const } : {}),
            }
            return held
          }
          yield* tasks.closeEndedWaits({
            taskId: input.taskId,
            excludeAttemptId: input.attemptId,
            at,
          })
          const attempt = yield* insertAttempt({
            attempt: {
              attemptId: input.attemptId,
              taskId: input.taskId,
              placeId: prepared.plan.placeId,
              executorId: prepared.plan.executorId,
              modelId: prepared.plan.modelId,
              effort: prepared.plan.effort,
              speed: prepared.plan.speed,
              goalRevision: prepared.plan.goalRevision,
              account: prepared.plan.account,
              computerId: computer.computerId,
              promptRef: prepared.plan.promptRef,
              grantId: prepared.plan.grant.grantId,
              startedAt: at,
            },
          })
          if (Option.isNone(attempt))
            return yield* backstopRefused(input.attemptId, "one-live")
          if (
            (yield* consumeInputs({
              taskId: input.taskId,
              attemptId: input.attemptId,
              named: input.consumed,
              folded: prepared.folded ?? [],
              everyQueued: false,
            })) === null
          )
            return yield* backstopRefused(input.attemptId, "consume-once")
          const grant = yield* insertGrant({
            attemptId: input.attemptId,
            grant: prepared.plan.grant,
            at,
          })
          const { resumes } = yield* input.within(attempt.value, prepared.value)
          return {
            kind: "started" as const,
            attempt: attempt.value,
            grant,
            value: prepared.value,
            released: resumes ? yield* releasedBelow(input.taskId, at) : null,
          }
        }),
      )
      .pipe(Effect.withSpan("execution-core.accept.commit"))
    if (committed.kind !== "started") return committed
    yield* runInBackground(committed)
    if (committed.released !== null) yield* afterRelease(committed.released)
    const started: AcceptDecision<P> = {
      kind: "started",
      attempt: committed.attempt,
      value: committed.value,
    }
    return started
  }).pipe(
    Effect.withSpan("execution-core.accept", {
      attributes: { taskId: input.taskId, attemptId: input.attemptId },
    }),
  )
}

type TurnWhenBusy = "steer" | "followUp" | "reject"

export type TurnAccepted =
  | { readonly kind: "replayed" }
  | { readonly kind: "dropped" }
  | {
      readonly kind: "refused"
      readonly reason: "task_settled" | "task_busy"
    }
  | { readonly kind: "archived"; readonly spaceId: string }
  | { readonly kind: "queued" }
  | {
      readonly kind: "held"
      readonly by: string
      readonly closed: boolean
    }
  | { readonly kind: "steered"; readonly attempt: AttemptRow }
  | { readonly kind: "handed"; readonly attempt: AttemptRow }
  | {
      readonly kind: "started"
      readonly attempt: AttemptRow
      readonly resumes: boolean
    }

type TurnCommitted =
  | Exclude<TurnAccepted, { readonly kind: "started" }>
  | {
      readonly kind: "started"
      readonly attempt: AttemptRow
      readonly grant: GrantRow
      readonly resumes: boolean
      readonly ended: EndedTasks | null
      readonly released: Released | null
    }

function done(committed: TurnCommitted) {
  return committed
}

export type TurnPlaced = {
  readonly handedTo: string | null
  readonly followsUp: string | null
}

export function acceptTurn<E, R>(input: {
  readonly taskId: string
  readonly turnId: string
  readonly whenBusy: TurnWhenBusy
  readonly only: string | null
  readonly heldWhileStopped: boolean
  readonly by: EndedBy
  readonly reason: string
  readonly record: (placed: TurnPlaced) => Effect.Effect<void, E, R>
}) {
  return Effect.gen(function* () {
    const store = yield* ExecutionCoreCommit
    const tasks = yield* ExecutionCoreTasks
    const at = yield* nowIso
    const turn: ConsumedInput = { kind: "turn", ref: input.turnId }
    const queue = (placed: TurnPlaced) =>
      Effect.gen(function* () {
        yield* queueInput({
          taskId: input.taskId,
          input: turn,
          meantFor: placed.handedTo,
        })
        yield* input.record(placed)
      })
    const unplaced: TurnPlaced = { handedTo: null, followsUp: null }
    const start = (ended: EndedTasks | null) =>
      Effect.gen(function* () {
        const started = yield* startWithin({
          taskId: input.taskId,
          inputs: [turn],
          at,
        })
        yield* input.record({
          handedTo: started.attempt.attemptId,
          followsUp: null,
        })
        const committed: TurnCommitted = {
          kind: "started",
          attempt: started.attempt,
          grant: started.grant,
          resumes: started.resumes,
          ended,
          released: started.resumes
            ? yield* releasedBelow(input.taskId, at)
            : null,
        }
        return committed
      })
    const committed = yield* store
      .commit(
        [input.taskId],
        Effect.gen(function* () {
          if (
            input.only === null &&
            (yield* inputRecorded({ taskId: input.taskId, input: turn }))
          )
            return done({ kind: "replayed" })
          const admission = yield* tasks.admits(input.taskId)
          if (admission === null)
            return yield* new ExecutionCoreTaskError({
              message: `Task ${input.taskId} is not held here, so it takes no turn.`,
            })
          if (admission.closed)
            return done({ kind: "refused", reason: "task_settled" })
          if (admission.archived)
            return done({ kind: "archived", spaceId: admission.spaceId })
          const live = yield* liveAttemptOf(input.taskId)
          if (input.only !== null) {
            if (live?.attemptId !== input.only) return done({ kind: "dropped" })
            yield* input.record({ handedTo: live.attemptId, followsUp: null })
            return done({ kind: "handed", attempt: live })
          }
          if (live !== undefined) {
            if (input.whenBusy === "reject")
              return done({ kind: "refused", reason: "task_busy" })
            if (input.whenBusy === "followUp") {
              yield* queue({ handedTo: null, followsUp: live.attemptId })
              return done({ kind: "queued" })
            }
            if (admission.takesSteers) {
              yield* queue({ handedTo: live.attemptId, followsUp: null })
              return done({ kind: "steered", attempt: live })
            }
            return yield* start(
              yield* endTasksWithin({
                taskIds: [input.taskId],
                writes: [input.taskId],
                outcome: "stopped",
                reason: input.reason,
                by: input.by,
                at,
              }),
            )
          }
          if (yield* tasks.heldElsewhere(input.taskId)) {
            yield* queue(unplaced)
            return done({ kind: "queued" })
          }
          const latest = yield* latestAttemptOf(input.taskId)
          const stopped =
            latest?.outcome === "stopped" || latest?.outcome === "crashed"
          if (input.heldWhileStopped && stopped) {
            yield* queue({ handedTo: null, followsUp: latest.attemptId })
            return done({ kind: "queued" })
          }
          const under = yield* tasks.heldBy(input.taskId)
          if (under !== null) {
            yield* queue(unplaced)
            return done({
              kind: "held",
              by: under.taskId,
              closed: under.closed,
            })
          }
          if ((yield* admission.gates).askRefused) {
            yield* queue(unplaced)
            return done({ kind: "queued" })
          }
          return yield* start(null)
        }),
      )
      .pipe(Effect.withSpan("execution-core.accept.commit"))
    if (committed.kind !== "started") return committed
    yield* runInBackground(
      committed,
      yield* interruptedFirst(committed.ended?.attempts ?? []),
    )
    if (committed.released !== null) yield* afterRelease(committed.released)
    const accepted: TurnAccepted = {
      kind: "started",
      attempt: committed.attempt,
      resumes: committed.resumes,
    }
    return accepted
  }).pipe(
    Effect.withSpan("execution-core.accept", {
      attributes: { taskId: input.taskId, turnId: input.turnId },
    }),
  )
}

export type EventAccepted =
  | { readonly kind: "replayed" }
  | { readonly kind: "dropped" }
  | { readonly kind: "refused"; readonly reason: "task_settled" }
  | { readonly kind: "queued" }
  | { readonly kind: "started"; readonly attempt: AttemptRow }

type EventCommitted =
  | Exclude<EventAccepted, { readonly kind: "started" }>
  | {
      readonly kind: "started"
      readonly attempt: AttemptRow
      readonly grant: GrantRow
      readonly released: Released | null
    }

export function acceptEvent<E, R>(input: {
  readonly taskId: string
  readonly event: string
  readonly wakesItsWait?: boolean
  readonly record: Effect.Effect<void, E, R>
}) {
  return Effect.gen(function* () {
    const store = yield* ExecutionCoreCommit
    const tasks = yield* ExecutionCoreTasks
    const at = yield* nowIso
    const event: ConsumedInput = { kind: "event", ref: input.event }
    const committed = yield* store
      .commit(
        [input.taskId],
        Effect.gen(function* () {
          const decided = (value: EventCommitted) => value
          if (yield* inputRecorded({ taskId: input.taskId, input: event }))
            return decided({ kind: "replayed" })
          const admission = yield* tasks.admits(input.taskId)
          if (admission === null)
            return yield* new ExecutionCoreTaskError({
              message: `Task ${input.taskId} is not held here, so it takes no event.`,
            })
          if (admission.closed)
            return decided({ kind: "refused", reason: "task_settled" })
          const live = yield* liveAttemptOf(input.taskId)
          const latest =
            live === undefined
              ? yield* latestAttemptOf(input.taskId)
              : undefined
          const under = yield* tasks.heldBy(input.taskId)
          if (latest?.outcome === "stopped" || under !== null)
            return decided({ kind: "dropped" })
          yield* input.record
          const overDependencies =
            input.wakesItsWait === true && latest !== undefined
          const waits =
            live !== undefined ||
            admission.archived ||
            (latest?.outcome === "crashed" &&
              !(yield* tasks.crashHoldGivesWay(input.taskId))) ||
            (yield* admission.gates.pipe(
              Effect.map(
                (gates) =>
                  gates.askRefused || (gates.gatesWait && !overDependencies),
              ),
            ))
          if (waits) {
            yield* queueInput({
              taskId: input.taskId,
              input: event,
              meantFor: null,
            })
            return decided({ kind: "queued" })
          }
          const started = yield* startWithin({
            taskId: input.taskId,
            inputs: [event],
            at,
          })
          return decided({
            kind: "started",
            attempt: started.attempt,
            grant: started.grant,
            released: started.resumes
              ? yield* releasedBelow(input.taskId, at)
              : null,
          })
        }),
      )
      .pipe(Effect.withSpan("execution-core.accept.commit"))
    if (committed.kind !== "started") return committed
    yield* runInBackground(committed)
    if (committed.released !== null) yield* afterRelease(committed.released)
    const accepted: EventAccepted = {
      kind: "started",
      attempt: committed.attempt,
    }
    return accepted
  }).pipe(
    Effect.withSpan("execution-core.accept", {
      attributes: { taskId: input.taskId, event: input.event },
    }),
  )
}

export function startHeldByCrash(taskId: string) {
  return Effect.gen(function* () {
    const store = yield* ExecutionCoreCommit
    const tasks = yield* ExecutionCoreTasks
    const at = yield* nowIso
    const committed = yield* store.commit(
      [taskId],
      Effect.gen(function* () {
        const admission = yield* tasks.admits(taskId)
        if (admission === null || admission.closed || admission.archived)
          return null
        if ((yield* liveAttemptOf(taskId)) !== undefined) return null
        if ((yield* latestAttemptOf(taskId))?.outcome !== "crashed") return null
        if ((yield* tasks.heldBy(taskId)) !== null) return null
        if (!(yield* tasks.crashHoldGivesWay(taskId))) return null
        if ((yield* queuedEventRefs(taskId)).length === 0) return null
        if (
          yield* admission.gates.pipe(
            Effect.map((gates) => gates.askRefused || gates.gatesWait),
          )
        )
          return null
        const started = yield* startWithin({ taskId, inputs: [], at })
        return {
          attempt: started.attempt,
          grant: started.grant,
          released: started.resumes ? yield* releasedBelow(taskId, at) : null,
        }
      }),
    )
    if (committed === null) return false
    yield* runInBackground(committed)
    if (committed.released !== null) yield* afterRelease(committed.released)
    return true
  }).pipe(Effect.withSpan("execution-core.accept.held-by-crash"))
}

export function acceptAnswer<E, R>(input: {
  readonly taskId: string
  readonly turnId: string
  readonly record: Effect.Effect<void, E, R>
}) {
  return Effect.gen(function* () {
    const answer: ConsumedInput = { kind: "answer", ref: input.turnId }
    if (yield* inputRecorded({ taskId: input.taskId, input: answer })) return
    yield* input.record
    yield* queueInput({ taskId: input.taskId, input: answer, meantFor: null })
  })
}

function queueUnrecorded(input: {
  readonly taskId: string
  readonly inputs: ReadonlyArray<ConsumedInput>
}) {
  return Effect.gen(function* () {
    for (const refused of input.inputs)
      if (!(yield* inputRecorded({ taskId: input.taskId, input: refused })))
        yield* queueInput({
          taskId: input.taskId,
          input: refused,
          meantFor: null,
        })
  })
}

export function steerUntaken(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly inputs: ReadonlyArray<ConsumedInput>
}) {
  return Effect.gen(function* () {
    if (input.inputs.length === 0) return
    const store = yield* ExecutionCoreCommit
    const tasks = yield* ExecutionCoreTasks
    yield* store.commit(
      [input.taskId],
      Effect.gen(function* () {
        const admission = yield* tasks.admits(input.taskId)
        if (admission === null || admission.closed) return
        const attempt = yield* readAttempt(input.attemptId)
        if (Option.isSome(attempt) && attempt.value.outcome === "stopped")
          yield* queueUnrecorded(input)
      }),
    )
  })
}

export function steerRefused(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly inputs: ReadonlyArray<ConsumedInput>
  readonly by: EndedBy
  readonly reason: string
}) {
  return Effect.gen(function* () {
    const store = yield* ExecutionCoreCommit
    const tasks = yield* ExecutionCoreTasks
    const at = yield* nowIso
    const committed = yield* store.commit(
      [input.taskId],
      Effect.gen(function* () {
        const admission = yield* tasks.admits(input.taskId)
        if (admission === null || admission.closed) return null
        const [live] = yield* liveAttemptsOf([input.taskId])
        if (live?.attemptId !== input.attemptId) {
          yield* queueUnrecorded(input)
          return null
        }
        const pending = yield* unconsumedInputs({
          taskId: input.taskId,
          inputs: input.inputs,
        })
        if (input.inputs.length > 0 && pending.length === 0) return null
        const ended = yield* endTasksWithin({
          taskIds: [input.taskId],
          writes: [input.taskId],
          outcome: "stopped",
          reason: input.reason,
          by: input.by,
          at,
        })
        const started = yield* startWithin({
          taskId: input.taskId,
          inputs: pending,
          at,
        })
        return {
          ended,
          started,
          released: started.resumes
            ? yield* releasedBelow(input.taskId, at)
            : null,
        }
      }),
    )
    if (committed === null) return
    yield* runInBackground(
      committed.started,
      yield* interruptedFirst(committed.ended.attempts),
    )
    if (committed.released !== null) yield* afterRelease(committed.released)
  })
}
