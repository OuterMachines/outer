import type { FleetFactScope, FleetSeatEnvelope } from "@outer/gate/contracts"
import { fleetSeatLease } from "@outer/gate/contracts/fleet-seat"
import type { TaskView } from "@outer/gate/contracts/task"
import { leaseRenewalDueAt } from "@outer/fencing/lease"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  PubSub,
  Stream,
} from "effect"
import { makeParkedOutboxTargetDue } from "#outer/journal/command-outbox"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"

export const SEAT_RENEWAL = { renewWithinMs: 120_000 }

const SEAT_RENEWAL_JOINS_WITHIN_MS = 120_000

export const SEAT_RENEWAL_TOGETHER = {
  renewWithinMs: SEAT_RENEWAL.renewWithinMs + SEAT_RENEWAL_JOINS_WITHIN_MS,
}

export function seatsRenewedTogether<
  A extends { readonly maintainAfter: number; readonly renews: boolean },
>(held: Iterable<readonly [string, A]>, at: number, together: boolean) {
  const seats = [...held]
  return seats.some(([, seat]) => seat.maintainAfter < at)
    ? seats.filter(
        ([, seat]) =>
          seat.maintainAfter < at ||
          (together &&
            seat.renews &&
            seat.maintainAfter < at + SEAT_RENEWAL_JOINS_WITHIN_MS),
      )
    : []
}

export class HeldTaskSeats extends Context.Service<
  HeldTaskSeats,
  Map<string, HeldTaskSeat>
>()("@outer/distro/HeldTaskSeats") {}

export const heldTaskSeatsLayer = Layer.sync(HeldTaskSeats, () => new Map())

export type HeldTaskSeat = {
  readonly scope: FleetFactScope
  readonly maintainAfter: number
  readonly renews: boolean
  readonly leaseNotAfter: number
  readonly horizon: number
}

export function heldTaskSeat(
  scope: FleetFactScope,
  seat: FleetSeatEnvelope,
): HeldTaskSeat {
  return {
    scope,
    maintainAfter: taskSeatMaintainAfter(seat),
    renews: seat.leaseNotAfter < seat.maxRenewableUntil,
    leaseNotAfter: Date.parse(seat.leaseNotAfter),
    horizon: Date.parse(seat.maxRenewableUntil),
  }
}

export type TaskSeatHold =
  | { readonly kind: "held" }
  | { readonly kind: "refused" }
  | { readonly kind: "fenced"; readonly until: string }

export type TaskSeatResume = (input: {
  readonly taskId: string
  readonly scope: FleetFactScope
}) => Effect.Effect<TaskSeatHold>

type TaskSeatUsed = (taskId: string) => Effect.Effect<void>

type TaskSeatsServed = {
  readonly resume: TaskSeatResume
  readonly used: TaskSeatUsed
}

export class TaskSeatsOnDemand extends Context.Service<
  TaskSeatsOnDemand,
  {
    readonly resume: TaskSeatResume
    readonly used: TaskSeatUsed
    readonly serve: (served: TaskSeatsServed) => Effect.Effect<void>
  }
>()("@outer/distro/TaskSeatsOnDemand") {}

export const taskSeatsOnDemandLayer = Layer.sync(TaskSeatsOnDemand, () => {
  let served: TaskSeatsServed | undefined
  return TaskSeatsOnDemand.of({
    resume: (input) =>
      Effect.suspend(() =>
        served === undefined
          ? Effect.succeed<TaskSeatHold>({ kind: "refused" })
          : served.resume(input),
      ),
    used: (taskId) =>
      Effect.suspend(() =>
        served === undefined ? Effect.void : served.used(taskId),
      ),
    serve: (next) =>
      Effect.sync(() => {
        served = next
      }),
  })
})

export class TurnsWaitingForSeat extends Context.Service<
  TurnsWaitingForSeat,
  {
    readonly wait: (taskId: string, until: string) => Effect.Effect<void>
    readonly until: (taskId: string) => Effect.Effect<Option.Option<string>>
    readonly changed: Stream.Stream<string>
  }
>()("@outer/distro/TurnsWaitingForSeat") {}

export const turnsWaitingForSeatLayer = Layer.effect(
  TurnsWaitingForSeat,
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    const waiting = new Map<string, string>()
    const changes = yield* PubSub.unbounded<string>()
    const ended = (taskId: string, until: string) =>
      Effect.gen(function* () {
        if (waiting.get(taskId) !== until) return
        waiting.delete(taskId)
        yield* PubSub.publish(changes, taskId)
      })
    return TurnsWaitingForSeat.of({
      wait: (taskId, until) =>
        Effect.gen(function* () {
          const held = waiting.get(taskId)
          if (held !== undefined && held >= until) return
          waiting.set(taskId, until)
          yield* PubSub.publish(changes, taskId)
          const now = yield* Clock.currentTimeMillis
          yield* Effect.sleep(
            Duration.millis(Math.max(0, Date.parse(until) - now)),
          ).pipe(Effect.andThen(ended(taskId, until)), Effect.forkIn(scope))
        }),
      until: (taskId) =>
        Effect.gen(function* () {
          const until = waiting.get(taskId)
          if (until === undefined) return Option.none<string>()
          const now = new Date(yield* Clock.currentTimeMillis).toISOString()
          return until > now ? Option.some(until) : Option.none<string>()
        }),
      changed: Stream.fromPubSub(changes),
    })
  }),
)

const WAITS_FOR_SEAT_FROM = new Set<TaskView["status"]>([
  "done",
  "up_to_date",
  "stopped",
  "watching",
  "waiting",
])

export const withTurnWaitingForSeat = (task: TaskView) =>
  Effect.gen(function* () {
    const turns = yield* Effect.serviceOption(TurnsWaitingForSeat)
    if (Option.isNone(turns) || !WAITS_FOR_SEAT_FROM.has(task.status))
      return task
    const until = yield* turns.value.until(task.taskId)
    if (Option.isNone(until)) return task
    return {
      ...task,
      status: "waiting" as const,
      waitingReasons: [
        `A message to this Task waits until ${until.value}: this computer was off or asleep when its hold on the Task ran out, so it takes the Task back then, once no other computer can still be deciding for it.`,
        ...(task.waitingReasons ?? []),
      ],
    } satisfies TaskView
  })

function taskSeatMaintainAfter(seat: FleetSeatEnvelope) {
  return seat.leaseNotAfter < seat.maxRenewableUntil
    ? leaseRenewalDueAt(fleetSeatLease(seat), SEAT_RENEWAL)
    : Date.parse(seat.maxRenewableUntil) +
        seat.leasePolicy.clockUncertaintyMs +
        seat.leasePolicy.safeRecoveryWaitMs
}

export function makeParkedReturnsDue(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return afterSqliteTransactionCommit(
    makeParkedOutboxTargetDue(database, {
      kind: "task.return",
      target: taskId,
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "The returns waiting for a Task's seat could not be made due; they are tried when its seat next changes here.",
          { taskId, cause },
        ),
      ),
    ),
    database,
    `parked-returns-due:${taskId}`,
  )
}
