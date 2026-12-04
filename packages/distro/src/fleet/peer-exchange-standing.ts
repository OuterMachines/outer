import type { PairedComputerExchange } from "@outer/gate/contracts/computer-pairing"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { peerProtocolGap } from "#outer/fleet/peer-protocol"
import { PAIRING_SETTLES_WITHIN_MILLIS } from "#outer/computers/pairing-settles"

const EXCHANGE_CATCHING_UP_SHOWN_AFTER_MILLIS = 5_000
const EXCHANGE_RECEIVING_TOO_LONG_MILLIS = 900_000

type StreamStanding = {
  readonly peerComputerId: string
  readonly since: number
  readonly recordsBehindSince: number | null
  readonly refusal: string | null
  readonly refusedSince: number | null
}

type StreamStatus =
  | "converged"
  | "lagging"
  | "quarantined"
  | "refused"
  | "unavailable"
  | "unpaired"

const RECEIVING_REASONS: ReadonlySet<string> = new Set([
  "batch_bound_reached",
  "awaiting_causal_predecessor",
])

const DISAGREEING_RECORDS =
  "Two different records were signed for one place in a stream, so that stream is set aside."

const standings = new WeakMap<object, Map<string, StreamStanding>>()

function standingsOn(database: SqliteGatewayDatabaseService) {
  const known = standings.get(database.db)
  if (known !== undefined) return known
  const created = new Map<string, StreamStanding>()
  standings.set(database.db, created)
  return created
}

function refusalOf(status: StreamStatus, reason: string | null) {
  if (status === "quarantined") return DISAGREEING_RECORDS
  if (status === "refused")
    return reason ?? "The paired computer's answer was refused."
  return reason === null || RECEIVING_REASONS.has(reason) ? null : reason
}

export function noteStreamExchange(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly key: string
    readonly peerComputerId: string
    readonly status: StreamStatus
    readonly reason: string | null
    readonly contentPending: boolean
    readonly at: number
  },
) {
  const held = standingsOn(database)
  if (input.status === "unavailable" || input.status === "unpaired") return
  if (input.status === "converged" && !input.contentPending) {
    held.delete(input.key)
    return
  }
  const prior = held.get(input.key)
  const refusal =
    input.status === "converged" ? null : refusalOf(input.status, input.reason)
  held.set(input.key, {
    peerComputerId: input.peerComputerId,
    since: prior?.since ?? input.at,
    recordsBehindSince:
      input.status === "converged"
        ? null
        : (prior?.recordsBehindSince ?? input.at),
    refusal,
    refusedSince: refusal === null ? null : (prior?.refusedSince ?? input.at),
  })
}

export function dropStreamExchanges(
  database: SqliteGatewayDatabaseService,
  keys: Iterable<string>,
) {
  const held = standingsOn(database)
  for (const key of keys) held.delete(key)
}

export function pairedComputerExchange(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly peer: { readonly computerId: string; readonly displayName: string }
  readonly now: number
}): PairedComputerExchange | undefined {
  if (peerProtocolGap(input.database, input.peer.computerId) !== "none")
    return undefined
  const streams = [...standingsOn(input.database).values()].filter(
    (stream) => stream.peerComputerId === input.peer.computerId,
  )
  const refused = streams
    .flatMap((stream) =>
      stream.refusal !== null &&
      stream.refusedSince !== null &&
      input.now - stream.refusedSince >= PAIRING_SETTLES_WITHIN_MILLIS
        ? [{ refusal: stream.refusal, since: stream.refusedSince }]
        : [],
    )
    .toSorted((left, right) => left.since - right.since)[0]
  if (refused !== undefined)
    return {
      state: "out_of_step",
      message: `This computer cannot take some of ${input.peer.displayName}'s records: ${refused.refusal}`,
      reason: refused.refusal,
      since: new Date(refused.since).toISOString(),
    }
  const since = streams.reduce(
    (earliest, stream) => Math.min(earliest, stream.since),
    Number.POSITIVE_INFINITY,
  )
  if (!Number.isFinite(since)) return undefined
  const recordsBehindSince = streams.reduce(
    (earliest, stream) =>
      Math.min(earliest, stream.recordsBehindSince ?? earliest),
    Number.POSITIVE_INFINITY,
  )
  if (input.now - recordsBehindSince >= EXCHANGE_RECEIVING_TOO_LONG_MILLIS)
    return {
      state: "out_of_step",
      message: `This computer has been receiving ${input.peer.displayName}'s records for more than fifteen minutes without finishing.`,
      since: new Date(recordsBehindSince).toISOString(),
    }
  if (input.now - since >= EXCHANGE_CATCHING_UP_SHOWN_AFTER_MILLIS)
    return {
      state: "catching_up",
      message: `This computer is still receiving ${input.peer.displayName}'s records.`,
      since: new Date(since).toISOString(),
    }
  return undefined
}
