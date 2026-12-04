import type {
  OuterRelease,
  PairedComputerUpdateState,
} from "@outer/gate/contracts/computer-pairing"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import { outerComputerUpdateAsks } from "#outer/database/computer-update-ask-schema"
import { heardPeerRangeSinceMillis } from "#outer/fleet/peer-protocol"

export const UPDATE_ASK_PATH = "/gateway/v1/computers/pair/update"
export const UPDATE_ASK_UNDERWAY_MILLIS = 20 * 60_000
const OFFERED_RELEASE_READ_AGAIN_MILLIS = 5 * 60_000

const UNANSWERED_ASKED_AGAIN_FIRST_MILLIS = 60_000
const UNANSWERED_ASKED_AGAIN_LAST_MILLIS = 60 * 60_000
const REFUSED_ASKED_AGAIN_FIRST_MILLIS = 15 * 60_000
const REFUSED_ASKED_AGAIN_LAST_MILLIS = 6 * 60 * 60_000
export const SOONEST_CHECK_MILLIS = 1_000

export type UpdateAskOutcome = "accepted" | "refused" | "unanswered"

type UpdateAsk = {
  readonly offered: string | null
  readonly outcome: UpdateAskOutcome
  readonly askedAtMillis: number
  readonly tries: number
  readonly nextAskAtMillis: number | null
}

type HeldAsks = {
  readonly asks: Map<string, UpdateAsk>
  loaded: boolean
}

const heldOn = new WeakMap<object, HeldAsks>()

function heldAsks(database: SqliteGatewayDatabaseService) {
  const known = heldOn.get(database.db)
  if (known !== undefined) return known
  const created: HeldAsks = { asks: new Map(), loaded: false }
  heldOn.set(database.db, created)
  return created
}

function askSinceRangeHeard(
  database: SqliteGatewayDatabaseService,
  computerId: string,
) {
  const last = heldAsks(database).asks.get(computerId)
  const since = heardPeerRangeSinceMillis(database, computerId)
  return last === undefined ||
    since === undefined ||
    last.askedAtMillis >= since
    ? last
    : undefined
}

const UNDERWAY_THERE: ReadonlySet<string> = new Set([
  "downloading",
  "downloaded",
])

export function offeredRelease(release: OuterRelease | undefined) {
  return release?.update?.availableVersion ?? release?.version ?? null
}

export function updateUnderwayThere(release: OuterRelease | undefined) {
  return (
    release?.updateRequested === true ||
    UNDERWAY_THERE.has(release?.update?.status ?? "")
  )
}

const backedOff = (first: number, last: number, tries: number) =>
  Math.min(first * 2 ** Math.max(0, tries - 1), last)

function nextAskAt(
  outcome: UpdateAskOutcome,
  askedAtMillis: number,
  tries: number,
) {
  switch (outcome) {
    case "accepted":
      return null
    case "refused":
      return (
        askedAtMillis +
        backedOff(
          REFUSED_ASKED_AGAIN_FIRST_MILLIS,
          REFUSED_ASKED_AGAIN_LAST_MILLIS,
          tries,
        )
      )
    case "unanswered":
      return (
        askedAtMillis +
        backedOff(
          UNANSWERED_ASKED_AGAIN_FIRST_MILLIS,
          UNANSWERED_ASKED_AGAIN_LAST_MILLIS,
          tries,
        )
      )
    default:
      return outcome satisfies never
  }
}

export function loadUpdateAsks(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const held = heldAsks(database)
    if (held.loaded) return
    const rows = yield* database.db.select().from(outerComputerUpdateAsks).all()
    for (const row of rows)
      if (!held.asks.has(row.computerId))
        held.asks.set(row.computerId, {
          offered: row.offered,
          outcome: row.outcome,
          askedAtMillis: row.askedAtMillis,
          tries: row.tries,
          nextAskAtMillis: row.nextAskAtMillis,
        })
    held.loaded = true
  })
}

function keepUpdateAsk(
  database: SqliteGatewayDatabaseService,
  computerId: string,
  ask: UpdateAsk,
) {
  heldAsks(database).asks.set(computerId, ask)
  return database.db
    .insert(outerComputerUpdateAsks)
    .values({ computerId, ...ask })
    .onConflictDoUpdate({
      target: outerComputerUpdateAsks.computerId,
      set: ask,
    })
    .run()
}

export function recordUpdateAsk(
  database: SqliteGatewayDatabaseService,
  computerId: string,
  ask: {
    readonly offered: string | null
    readonly outcome: UpdateAskOutcome
    readonly askedAtMillis: number
  },
) {
  return Effect.gen(function* () {
    yield* loadUpdateAsks(database)
    const last = askSinceRangeHeard(database, computerId)
    const tries =
      last !== undefined &&
      last.outcome === ask.outcome &&
      last.offered === ask.offered
        ? last.tries + 1
        : 1
    yield* keepUpdateAsk(database, computerId, {
      ...ask,
      tries,
      nextAskAtMillis: nextAskAt(ask.outcome, ask.askedAtMillis, tries),
    })
  })
}

export function unansweredAskDueAt(
  database: SqliteGatewayDatabaseService,
  computerId: string,
  at: number,
) {
  return Effect.gen(function* () {
    yield* loadUpdateAsks(database)
    const last = heldAsks(database).asks.get(computerId)
    if (last?.outcome === "unanswered")
      yield* keepUpdateAsk(database, computerId, {
        ...last,
        nextAskAtMillis: at,
      })
  })
}

export function heardOfferedRelease(
  database: SqliteGatewayDatabaseService,
  computerId: string,
  offered: string | null,
) {
  const last = askSinceRangeHeard(database, computerId)
  return last !== undefined && last.offered === null && offered !== null
    ? keepUpdateAsk(database, computerId, { ...last, offered })
    : Effect.void
}

export function updateAskDue(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly computerId: string
  readonly offered: string | null
  readonly now: number
}) {
  const last = askSinceRangeHeard(input.database, input.computerId)
  if (last === undefined) return true
  if (input.offered !== null && input.offered !== last.offered) return true
  return last.nextAskAtMillis !== null && input.now >= last.nextAskAtMillis
}

export function updateAskUnderway(
  database: SqliteGatewayDatabaseService,
  computerId: string,
  now: number,
) {
  const last = askSinceRangeHeard(database, computerId)
  return last?.outcome === "accepted" &&
    now - last.askedAtMillis < UPDATE_ASK_UNDERWAY_MILLIS
    ? Option.some(last.askedAtMillis)
    : Option.none<number>()
}

export function olderComputerUpdateState(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly computerId: string
  readonly release: OuterRelease | undefined
  readonly answering: boolean
  readonly now: number
}): PairedComputerUpdateState {
  if (
    updateUnderwayThere(input.release) ||
    Option.isSome(
      updateAskUnderway(input.database, input.computerId, input.now),
    )
  )
    return "updating"
  if (!input.answering) return "unanswered"
  const last = askSinceRangeHeard(input.database, input.computerId)
  return last === undefined || last.outcome === "unanswered"
    ? "unanswered"
    : "refused"
}

export function olderComputerCheckedAgainIn(
  database: SqliteGatewayDatabaseService,
  computerId: string,
  now: number,
) {
  const readAgainAt = now + OFFERED_RELEASE_READ_AGAIN_MILLIS
  const last = askSinceRangeHeard(database, computerId)
  const at = Option.match(updateAskUnderway(database, computerId, now), {
    onSome: (askedAtMillis) => askedAtMillis + UPDATE_ASK_UNDERWAY_MILLIS,
    onNone: () => Math.min(last?.nextAskAtMillis ?? readAgainAt, readAgainAt),
  })
  return Math.max(at - now, SOONEST_CHECK_MILLIS)
}
