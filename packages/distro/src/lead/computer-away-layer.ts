import { personRef } from "@outer/gate/contracts/context-identity"
import {
  leadConnectionKey,
  LeadConnectionStatementSchema,
  leadOwnerId,
} from "@outer/gate/contracts/lead"
import {
  leadComputerStatusKey,
  LeadComputerStatusValueSchema,
  type LeadComputerGoing,
  type LeadComputerState,
} from "@outer/gate/contracts/lead-computer-status"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { Clock, Effect, Layer, Option, Schema } from "effect"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  ENDED_AWAY_AFTER_MILLIS,
  SLEEP_AWAY_AFTER_MILLIS,
  STOPPING_NOT_AWAY_MILLIS,
} from "#outer/lead/away-rule"
import {
  ComputerAway,
  type AwayJudgement,
  type PairedComputer,
} from "#outer/lead/computer-away"
import { LeadConnections } from "#outer/lead/lead-connections"
import { outerLeadFeed, outerLeadObjects } from "#outer/lead/lead-schema"

const PRESENCE_READ_FOR_MILLIS = 500
const PAIRS_READ_FOR_MILLIS = 5_000

type PairsRead = {
  at: number
  pairs: ReadonlyArray<PairedComputer>
}

type Presence = {
  readonly state: LeadComputerState | undefined
  readonly since: number | undefined
  readonly connected: boolean
  readonly endedAt: number | undefined
  readonly going: LeadComputerGoing | undefined
  readonly goingStampedAt: number | undefined
  readonly ready: boolean
}

const decodeStatement = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadConnectionStatementSchema),
)
const decodeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadComputerStatusValueSchema),
)

const unjudged: AwayJudgement = {
  away: false,
  heard: false,
  ready: false,
  leadLost: false,
  leadComing: false,
}

export const computerAwayLayer = Layer.effect(
  ComputerAway,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const connections = yield* LeadConnections
    const pairings = yield* OuterComputerPairingRepository
    const pairsRead: PairsRead = {
      at: Number.NEGATIVE_INFINITY,
      pairs: [],
    }
    const pairs = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      if (now - pairsRead.at < PAIRS_READ_FOR_MILLIS) return pairsRead.pairs
      const listed = yield* pairings
        .listActivePairedComputers()
        .pipe(Effect.orElseSucceed(() => []))
      pairsRead.at = now
      pairsRead.pairs = listed
        .filter((pair) => pair.status === "active" && pair.revokedAt === null)
        .map((pair) => ({
          personId: pair.personId,
          computerId: pair.peer.computerId,
        }))
      return pairsRead.pairs
    })
    const presenceRead = new Map<
      string,
      { readonly presence: Presence; readonly at: number }
    >()
    const presenceOf = (owner: string, computerId: string) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const key = `${owner}|${computerId}`
        const known = presenceRead.get(key)
        if (known !== undefined && now - known.at < PRESENCE_READ_FOR_MILLIS)
          return known.presence
        const rows = yield* database.db
          .select({
            key: outerLeadObjects.key,
            valueJson: outerLeadObjects.valueJson,
            stampedAt: outerLeadFeed.at,
          })
          .from(outerLeadObjects)
          .leftJoin(
            outerLeadFeed,
            and(
              eq(outerLeadFeed.owner, outerLeadObjects.owner),
              eq(outerLeadFeed.revision, outerLeadObjects.revision),
            ),
          )
          .where(
            and(
              eq(outerLeadObjects.owner, owner),
              inArray(outerLeadObjects.key, [
                leadConnectionKey(computerId),
                leadComputerStatusKey(computerId),
              ]),
            ),
          )
          .all()
          .pipe(Effect.orElseSucceed(() => []))
        const statement = Option.flatMap(
          Option.fromUndefinedOr(
            rows.find((row) => row.key === leadConnectionKey(computerId)),
          ),
          (row) => decodeStatement(row.valueJson),
        )
        const statusRow = Option.fromUndefinedOr(
          rows.find((row) => row.key === leadComputerStatusKey(computerId)),
        )
        const status = Option.flatMap(statusRow, (row) =>
          decodeStatus(row.valueJson),
        )
        const presence: Presence = {
          state: Option.isSome(status) ? status.value.state : undefined,
          since: Option.isSome(status)
            ? Date.parse(status.value.since)
            : undefined,
          connected:
            Option.isSome(statement) && statement.value.state === "connected",
          endedAt: Option.match(statement, {
            onNone: () => undefined,
            onSome: (said) => Date.parse(said.at),
          }),
          going: Option.isSome(status) ? status.value.going : undefined,
          ready: Option.isSome(status) && status.value.state === "ready",
          goingStampedAt: Option.match(statusRow, {
            onNone: () => undefined,
            onSome: (row) =>
              row.stampedAt === null ? undefined : Date.parse(row.stampedAt),
          }),
        }
        presenceRead.set(key, { presence, at: now })
        return presence
      })
    const unstatedSince = new Map<string, number>()
    const endedSince = (
      owner: string,
      computerId: string,
      presence: Presence,
      termSince: number,
      now: number,
    ) => {
      const key = `${owner}|${computerId}`
      if (presence.endedAt !== undefined) {
        unstatedSince.delete(key)
        return presence.endedAt
      }
      const found = unstatedSince.get(key) ?? now
      unstatedSince.set(key, found)
      return Math.min(found, termSince)
    }
    const judged = (computerId: string, personId?: string) =>
      Effect.gen(function* () {
        const pair =
          personId === undefined
            ? (yield* pairs).find(
                (candidate) => candidate.computerId === computerId,
              )
            : { personId }
        if (pair === undefined) return unjudged
        const owner = personRef(pair.personId)
        const standing = yield* connections.standingOf(owner)
        const now = yield* Clock.currentTimeMillis
        const stopping = (said: Presence) =>
          said.going?.kind === "stopping" &&
          said.goingStampedAt !== undefined &&
          now - said.goingStampedAt < STOPPING_NOT_AWAY_MILLIS
        if (standing.state !== "leading" && standing.state !== "following") {
          if (standing.lead === null)
            return { ...unjudged, since: standing.since, leadLost: true }
          if (standing.state === "connecting")
            return { ...unjudged, since: standing.since, leadComing: true }
          const lead = yield* presenceOf(leadOwnerId(owner), standing.lead)
          return stopping(lead)
            ? { ...unjudged, since: standing.since, leadComing: true }
            : { ...unjudged, since: standing.since, leadLost: true }
        }
        const presence = yield* presenceOf(leadOwnerId(owner), computerId)
        if (standing.lead === computerId || presence.connected)
          return {
            ...unjudged,
            heard: true,
            ready: presence.ready,
            state: presence.state ?? "starting",
            since: presence.since ?? standing.since,
          }
        const endedFor =
          now -
          endedSince(
            leadOwnerId(owner),
            computerId,
            presence,
            standing.since,
            now,
          )
        const going = presence.going
        if (stopping(presence))
          return {
            ...unjudged,
            since: now - endedFor,
            state: presence.state === "updating" ? "updating" : "starting",
          } satisfies AwayJudgement
        return {
          ...unjudged,
          since: now - endedFor,
          away:
            going?.kind === "sleep"
              ? endedFor >= SLEEP_AWAY_AFTER_MILLIS
              : endedFor >= ENDED_AWAY_AFTER_MILLIS,
        }
      })
    return ComputerAway.of({ pairs, judged })
  }),
)
