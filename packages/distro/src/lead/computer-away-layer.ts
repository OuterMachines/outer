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
import { and, eq, inArray, max } from "drizzle-orm"
import { Clock, Effect, Layer, Option, Schema } from "effect"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  ENDED_AWAY_AFTER_MILLIS,
  GOING_NOTICE_AFTER_MILLIS,
  GOING_NOTICE_BEFORE_MILLIS,
  SLEEP_AWAY_AFTER_MILLIS,
  STOPPING_NOT_AWAY_MILLIS,
} from "#outer/lead/away-rule"
import {
  ComputerAway,
  type AwayJudgement,
  type PairedComputer,
} from "#outer/lead/computer-away"
import { LeadConnections } from "#outer/lead/lead-connections"
import {
  outerLeadFeed,
  outerLeadObjects,
  outerLeadTerms,
} from "#outer/lead/lead-schema"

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
  readonly statedTerm: number | undefined
  readonly currentTerm: number | undefined
  readonly going: LeadComputerGoing | undefined
  readonly goingStampedAt: number | undefined
  readonly goingTerm: number | undefined
  readonly ready: boolean
}

const goingMatchesEnding = (said: Presence) => {
  const { going, goingStampedAt } = said
  if (going === undefined || goingStampedAt === undefined) return undefined
  if (said.endedAt !== undefined) {
    if (
      said.statedTerm !== undefined &&
      said.goingTerm !== undefined &&
      said.goingTerm !== said.statedTerm
    )
      return undefined
    return goingStampedAt >= said.endedAt - GOING_NOTICE_BEFORE_MILLIS &&
      goingStampedAt <= said.endedAt + GOING_NOTICE_AFTER_MILLIS
      ? going.kind
      : undefined
  }
  if (
    said.currentTerm !== undefined &&
    said.goingTerm !== undefined &&
    said.goingTerm !== said.currentTerm
  )
    return undefined
  return going.kind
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
    const presentAt = new Map<string, number>()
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
            term: outerLeadFeed.term,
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
        const terms = yield* database.db
          .select({ term: max(outerLeadTerms.term) })
          .from(outerLeadTerms)
          .where(eq(outerLeadTerms.owner, owner))
          .all()
          .pipe(Effect.orElseSucceed(() => []))
        const currentTerm = terms[0]?.term ?? undefined
        const statementRow = rows.find(
          (row) => row.key === leadConnectionKey(computerId),
        )
        const statedTerm = statementRow?.term ?? undefined
        const statement =
          statementRow === undefined ||
          (statedTerm !== undefined &&
            currentTerm !== undefined &&
            statedTerm !== currentTerm)
            ? Option.none()
            : decodeStatement(statementRow.valueJson)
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
          endedAt:
            Option.isSome(statement) && statement.value.state === "ended"
              ? Date.parse(statement.value.at)
              : undefined,
          statedTerm,
          currentTerm,
          going: Option.isSome(status) ? status.value.going : undefined,
          ready: Option.isSome(status) && status.value.state === "ready",
          goingStampedAt: Option.match(statusRow, {
            onNone: () => undefined,
            onSome: (row) =>
              row.stampedAt === null ? undefined : Date.parse(row.stampedAt),
          }),
          goingTerm: Option.match(statusRow, {
            onNone: () => undefined,
            onSome: (row) => row.term ?? undefined,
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
      return presence.connected ? found : Math.min(found, termSince)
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
          goingMatchesEnding(said) === "stopping" &&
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
        const ownerId = leadOwnerId(owner)
        const key = `${ownerId}|${computerId}`
        const presence = yield* presenceOf(ownerId, computerId)
        if (
          standing.state === "leading" &&
          (yield* connections.present(owner)).some(
            (present) => present.computer === computerId,
          )
        ) {
          unstatedSince.delete(key)
          presentAt.set(key, now)
          return {
            ...unjudged,
            heard: true,
            ready: presence.ready,
            state: presence.state ?? "starting",
            since: presence.since ?? standing.since,
          }
        }
        if (
          standing.state === "following" &&
          (standing.lead === computerId || presence.connected)
        ) {
          unstatedSince.delete(key)
          return {
            ...unjudged,
            heard: true,
            ready: presence.ready,
            state: presence.state ?? "starting",
            since: presence.since ?? standing.since,
          }
        }
        const ended = endedSince(
          ownerId,
          computerId,
          presence,
          standing.since,
          now,
        )
        const endedAt =
          standing.state === "leading"
            ? Math.max(ended, presentAt.get(key) ?? Number.NEGATIVE_INFINITY)
            : ended
        const endedFor = now - endedAt
        const going = goingMatchesEnding(presence)
        if (stopping(presence))
          return {
            ...unjudged,
            since: endedAt,
            ...(presence.state === "updating"
              ? { state: "updating" as const }
              : {}),
          } satisfies AwayJudgement
        return {
          ...unjudged,
          since: endedAt,
          away:
            going === "sleep"
              ? endedFor >= SLEEP_AWAY_AFTER_MILLIS
              : endedFor >= ENDED_AWAY_AFTER_MILLIS,
        }
      })
    return ComputerAway.of({ pairs, judged })
  }),
)
