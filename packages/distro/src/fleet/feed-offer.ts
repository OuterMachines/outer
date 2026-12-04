import {
  FLEET_FACT_SYNC_FEED_MAX_OFFER_AUTHORS,
  FLEET_FACT_SYNC_FEED_MAX_OFFER_RANGES,
  FLEET_FACT_SYNC_FEED_MAX_OFFERED,
  FleetFeedOfferSchema,
  type FleetFeedOffer,
  type FleetFeedOfferAuthor,
  type FleetFeedOfferStream,
  fleetFeedOfferDigest,
  fleetFeedOfferSequences,
} from "@outer/gate/contracts/fleet-fact-sync"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, gte, inArray, lte } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"

const HELD_STREAMS_READ = 200

type OfferedRow = {
  readonly position: number
  readonly factId: string
  readonly contextIdentityId: string
  readonly authorPrincipalId: string
  readonly authorComputerId: string
  readonly streamId: string
  readonly streamSequence: number
}

export type PlannedOffer = {
  readonly offer: FleetFeedOffer
  readonly positions: ReadonlyArray<ReadonlyArray<number>>
}

const authorKeyOf = (author: FleetFeedOfferAuthor) =>
  [
    author.contextIdentityId,
    author.authorPrincipalId,
    author.authorComputerId,
  ].join("\u0000")

const rangesOf = (sequences: ReadonlyArray<number>) => {
  const ranges: Array<[number, number]> = []
  for (const sequence of sequences) {
    const last = ranges.at(-1)
    if (last !== undefined && last[1] + 1 === sequence) last[1] = sequence
    else ranges.push([sequence, sequence])
  }
  return ranges
}

const decodeOffer = Schema.decodeUnknownOption(FleetFeedOfferSchema)

const offersOf = (
  rows: ReadonlyArray<OfferedRow>,
  offeredApart: (row: OfferedRow) => string,
): ReadonlyArray<PlannedOffer> => {
  const streams = new Map<
    string,
    { readonly author: FleetFeedOfferAuthor; rows: Array<OfferedRow> }
  >()
  for (const row of rows) {
    const author = {
      contextIdentityId: row.contextIdentityId,
      authorPrincipalId: row.authorPrincipalId,
      authorComputerId: row.authorComputerId,
    }
    const key = `${authorKeyOf(author)}\u0000${offeredApart(row)}`
    const held = streams.get(key)
    if (held === undefined) streams.set(key, { author, rows: [row] })
    else held.rows.push(row)
  }
  const offers: Array<PlannedOffer> = []
  let authors: Array<FleetFeedOfferAuthor> = []
  let authorIndex = new Map<string, number>()
  let offered: Array<FleetFeedOfferStream> = []
  let positions: Array<ReadonlyArray<number>> = []
  const close = () => {
    if (offered.length > 0) {
      const offer = decodeOffer({ authors, streams: offered })
      if (Option.isSome(offer)) offers.push({ offer: offer.value, positions })
    }
    authors = []
    authorIndex = new Map()
    offered = []
    positions = []
  }
  for (const stream of streams.values()) {
    const ordered = stream.rows.toSorted(
      (left, right) => left.streamSequence - right.streamSequence,
    )
    const ranges = rangesOf(ordered.map((row) => row.streamSequence))
    if (ranges.length > FLEET_FACT_SYNC_FEED_MAX_OFFER_RANGES) continue
    const key = authorKeyOf(stream.author)
    if (
      offered.length >= FLEET_FACT_SYNC_FEED_MAX_OFFERED ||
      (!authorIndex.has(key) &&
        authors.length >= FLEET_FACT_SYNC_FEED_MAX_OFFER_AUTHORS)
    )
      close()
    const author = authorIndex.get(key) ?? authors.length
    if (author === authors.length) {
      authors.push(stream.author)
      authorIndex.set(key, author)
    }
    const first = ordered[0]
    if (first === undefined) continue
    offered.push({
      author,
      streamId: first.streamId,
      ranges,
      digest: fleetFeedOfferDigest(ordered.map((row) => row.factId)),
    })
    positions.push(ordered.map((row) => row.position))
  }
  close()
  return offers
}

export const feedOffersOf = (rows: ReadonlyArray<OfferedRow>) =>
  offersOf(rows, (row) => row.streamId)

export const feedOffersOfRecords = (rows: ReadonlyArray<OfferedRow>) =>
  offersOf(rows, (row) => row.factId)

export const heldOffered = (
  database: SqliteGatewayDatabaseService,
  offer: FleetFeedOffer,
) =>
  Effect.gen(function* () {
    const holds: Array<number> = []
    const byAuthor = new Map<number, Array<number>>()
    for (const [index, stream] of offer.streams.entries())
      byAuthor.set(stream.author, [
        ...(byAuthor.get(stream.author) ?? []),
        index,
      ])
    for (const [authorAt, indices] of byAuthor) {
      const author = offer.authors[authorAt]
      if (author === undefined) continue
      for (let start = 0; start < indices.length; start += HELD_STREAMS_READ) {
        const batch = indices.slice(start, start + HELD_STREAMS_READ)
        const streamIds = [
          ...new Set(
            batch.flatMap((index) => {
              const stream = offer.streams[index]
              return stream === undefined ? [] : [stream.streamId]
            }),
          ),
        ]
        const sequences = batch.flatMap((index) =>
          (offer.streams[index]?.ranges ?? []).flat(),
        )
        const rows = yield* database.db
          .select({
            streamId: outerFleetFacts.streamId,
            streamSequence: outerFleetFacts.streamSequence,
            factId: outerFleetFacts.factId,
          })
          .from(outerFleetFacts)
          .where(
            and(
              eq(outerFleetFacts.contextIdentityId, author.contextIdentityId),
              eq(outerFleetFacts.authorPrincipalId, author.authorPrincipalId),
              eq(outerFleetFacts.authorComputerId, author.authorComputerId),
              inArray(outerFleetFacts.streamId, streamIds),
              gte(outerFleetFacts.streamSequence, Math.min(...sequences)),
              lte(outerFleetFacts.streamSequence, Math.max(...sequences)),
            ),
          )
        const held = new Map<string, Map<number, string>>()
        for (const row of rows) {
          const inStream = held.get(row.streamId) ?? new Map<number, string>()
          inStream.set(row.streamSequence, row.factId)
          held.set(row.streamId, inStream)
        }
        for (const index of batch) {
          const stream = offer.streams[index]
          if (stream === undefined) continue
          const inStream = held.get(stream.streamId)
          if (inStream === undefined) continue
          const factIds: Array<string> = []
          for (const sequence of fleetFeedOfferSequences(stream)) {
            const factId = inStream.get(sequence)
            if (factId === undefined) break
            factIds.push(factId)
          }
          const wanted = stream.ranges.reduce(
            (sum, [from, through]) => sum + through - from + 1,
            0,
          )
          if (
            factIds.length === wanted &&
            fleetFeedOfferDigest(factIds) === stream.digest
          )
            holds.push(index)
        }
      }
    }
    return holds.toSorted((left, right) => left - right)
  })
