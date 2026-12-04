import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Predicate } from "effect"
import {
  admittedInSpace,
  retryOnAdmission,
} from "#outer/journal/records-admitted"

const SEAT_MOVE_LANDS_WITHIN = "30 seconds"

const SEAT_MOVING_CODES: ReadonlySet<unknown> = new Set([
  "seat_busy",
  "seat_not_held",
  "seat_not_active",
  "seat_unavailable",
  "handoff_pending",
  "folder_writer_unavailable",
])

const SEAT_CAUSE_DEPTH = 8

function seatMovingAt(cause: unknown, depth: number): boolean {
  if (depth >= SEAT_CAUSE_DEPTH) return false
  if (Predicate.hasProperty(cause, "code") && SEAT_MOVING_CODES.has(cause.code))
    return true
  return (
    Predicate.hasProperty(cause, "cause") &&
    seatMovingAt(cause.cause, depth + 1)
  )
}

const seatMoving = (cause: unknown) => seatMovingAt(cause, 0)

export const waitingOutSeatMove = <A, E, R>(
  spaceId: string,
  attempt: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    return yield* retryOnAdmission({
      database: yield* SqliteGatewayDatabase,
      attempt,
      while: seatMoving,
      wakes: admittedInSpace(spaceId),
      within: SEAT_MOVE_LANDS_WITHIN,
    })
  })
