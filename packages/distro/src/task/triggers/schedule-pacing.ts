import { Cause, Clock, Context, Effect, Option } from "effect"
import { AuthorizedModelEgressService } from "#outer/model-egress/service"

export const SCHEDULED_RUN_LATEST_MS = 5_000
const NEXT_OCCURRENCE_MARGIN_MS = 1_000
const SCHEDULED_RUN_SPACING_MS = 1_500
const SCHEDULED_RUN_RECHECK_MS = 200
const PACING_FORGETS_MS = 60_000

const monotonicMillis = Effect.sync(() => performance.now())

type PersonStartsApi = { readonly noted: Map<string, number> }

const PersonStarts = Context.Reference<PersonStartsApi>(
  "@outer/distro/PersonStarts",
  { defaultValue: () => ({ noted: new Map() }) },
)

export const notePersonStart = (taskIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const at = yield* monotonicMillis
    const { noted } = yield* PersonStarts
    for (const [taskId, notedAt] of noted)
      if (notedAt < at - PACING_FORGETS_MS) noted.delete(taskId)
    for (const taskId of taskIds) noted.set(taskId, at)
  })

const calledModelSince = (taskId: string, at: number) =>
  AuthorizedModelEgressService.use((egress) =>
    egress
      .lastModelCallAt(taskId)
      .pipe(Effect.map(Option.exists((calledAt) => calledAt >= at))),
  )

const personStartWaiting = (now: number) =>
  Effect.gen(function* () {
    const { noted } = yield* PersonStarts
    for (const [taskId, at] of noted)
      if (
        now - at < SCHEDULED_RUN_LATEST_MS &&
        !(yield* calledModelSince(taskId, at))
      )
        return true
    return false
  })

type HeldRun = {
  readonly taskId: string
  readonly seen: number
  readonly deadline: number
  released: boolean
}

type NeedsEgress<A> = Effect.Effect<A, never, AuthorizedModelEgressService>

export type SchedulePacing = {
  readonly round: (dueTasks: ReadonlySet<string>) => NeedsEgress<void>
  readonly due: (scheduled: number) => Effect.Effect<void>
  readonly held: Effect.Effect<ReadonlySet<string>>
  readonly recheckInMs: Effect.Effect<Option.Option<number>>
  readonly mayStart: (run: {
    readonly key: string
    readonly taskId: string
    readonly nextAt: string | null
  }) => NeedsEgress<boolean>
  readonly settled: (run: {
    readonly key: string
    readonly taskId: string
    readonly started: boolean
  }) => Effect.Effect<void>
}

export const makeSchedulePacing = (): SchedulePacing => {
  const held = new Map<string, HeldRun>()
  let dueTogether = 1
  let last: { readonly taskId: string; readonly at: number } | undefined
  const waiting = () => [...held.values()].filter((run) => !run.released)
  const spacing = () =>
    Math.min(SCHEDULED_RUN_SPACING_MS, SCHEDULED_RUN_LATEST_MS / dueTogether)
  const gateOpen = (now: number) =>
    Effect.gen(function* () {
      if (
        last !== undefined &&
        now < last.at + spacing() &&
        !(yield* calledModelSince(last.taskId, last.at))
      )
        return false
      return !(yield* personStartWaiting(now))
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logDebug(
              "Whether an Attempt a person started has reached the model is unreadable, so a scheduled run starts.",
              { cause },
            ).pipe(Effect.as(true)),
      ),
    )
  return {
    round: (dueTasks) =>
      Effect.gen(function* () {
        const now = yield* monotonicMillis
        for (const [key, run] of held)
          if (run.seen < now - PACING_FORGETS_MS || !dueTasks.has(run.taskId))
            held.delete(key)
        let open = yield* gateOpen(now)
        for (const run of held.values()) {
          if (run.released) continue
          if (now >= run.deadline) run.released = true
          else if (open) {
            run.released = true
            open = false
          }
        }
      }),
    due: (scheduled) =>
      Effect.sync(() => {
        dueTogether = Math.max(1, scheduled + waiting().length)
      }),
    held: Effect.sync(() => new Set(waiting().map((run) => run.taskId))),
    recheckInMs: Effect.sync(() =>
      waiting().length > 0
        ? Option.some(SCHEDULED_RUN_RECHECK_MS)
        : Option.none(),
    ),
    mayStart: (run) =>
      Effect.gen(function* () {
        const known = held.get(run.key)
        if (known !== undefined) return known.released
        const now = yield* monotonicMillis
        const untilNext =
          run.nextAt === null
            ? Infinity
            : Date.parse(run.nextAt) -
              (yield* Clock.currentTimeMillis) -
              NEXT_OCCURRENCE_MARGIN_MS
        if (untilNext <= 0) return true
        const queued = waiting()
        if (
          queued.length === 0 &&
          ![...held.values()].some((other) => other.released) &&
          (yield* gateOpen(now))
        )
          return true
        const latest = Math.min(SCHEDULED_RUN_LATEST_MS, untilNext)
        const after = Math.max(now, ...queued.map((other) => other.deadline))
        const behind = Math.max(0, dueTogether - queued.length - 1)
        held.set(run.key, {
          taskId: run.taskId,
          seen: now,
          deadline: Math.min(
            now + latest,
            Math.max(after + spacing(), now + latest - behind * spacing()),
          ),
          released: false,
        })
        return false
      }),
    settled: (run) =>
      Effect.gen(function* () {
        held.delete(run.key)
        if (run.started)
          last = { taskId: run.taskId, at: yield* monotonicMillis }
      }),
  }
}
