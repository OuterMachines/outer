import { withoutExchangeOnUpdateProbation } from "#outer/gateway/update-probation"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  FleetOwnerRefSchema,
  fleetOwnerRefId,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  FLEET_FACT_SYNC_FEED_MAX_OWNERS,
  FLEET_FACT_SYNC_FEED_MAX_SPACES,
  FLEET_FACT_SYNC_FEED_MAX_WANTED,
  FLEET_FACT_SYNC_FEED_ORIGIN,
  FLEET_FACT_SYNC_MAX_RECORD_REFS,
  FLEET_FACT_SYNC_MAX_LISTINGS,
  FLEET_FEED_SOCKET_PING_EVERY_MILLIS,
  FLEET_FACT_SYNC_PROTOCOL_VERSION,
  FleetFactSyncFeedRequestSchema,
  type FleetFactSyncFeedRequest,
  type FleetFactSyncFeedResponse,
  type FleetOwnerCursor,
} from "@outer/gate/contracts/fleet-fact-sync"
import {
  FLEET_FACT_SYNC_MAX_BATCH_FACTS,
  type FleetFactEnvelope,
} from "@outer/gate/contracts/fleet-fact"
import type { FleetSpaceReplicationRule } from "@outer/gate/contracts/fleet-replication-law"
import { SpaceRefSchema } from "@outer/gate/contracts/space-refs"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray, isNotNull, ne } from "drizzle-orm"
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Option,
  PubSub,
  Queue,
  Ref,
  Result,
  Schema,
} from "effect"
import {
  outerFleetFacts,
  outerJournalContent,
  outerJournalWithheldAsks,
} from "#outer/database/fleet-fact-schema"
import { decodeJournalEntryHeader } from "#outer/journal/entry"
import { journalEntryContentDigests } from "#outer/journal/content"
import { factScopesAdmittedHubOf } from "#outer/journal/records-admitted"
import { outerFleetFeedCursors } from "#outer/database/fleet-feed-cursor-schema"
import {
  outerSpaceFolderHeads,
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { NO_DUE_TIME, watchTableWrites } from "#outer/database/table-writes"
import { leadDecisionForPerson } from "#outer/fleet/computer-lead"
import { feedContentCopier } from "#outer/fleet/feed-content"
import { heldOffered } from "#outer/fleet/feed-offer"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import {
  dialFeedSocket,
  type FeedConnection,
  feedConnectionAnnounced,
  feedSocketWaitsUntil,
  followedAsStandIn,
  recordsUntakenBy,
  unreachedOnDial,
  liveFeedConnection,
  FeedSocketUnavailable,
} from "#outer/fleet/feed-socket"
import { feedRoundEnded } from "#outer/fleet/feed-rounds"
import { openFleetChanges, recordsWantedNow } from "#outer/fleet/fleet-changes"
import { carryMemberRefusals } from "#outer/fleet/member-refusal-carry"
import { ownersOfPerson } from "#outer/fleet/feed-owners"
import { FleetFactAdmissionRegistry } from "#outer/fleet/fact-admission-registry"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { readableRulesHere } from "#outer/fleet/named-record-pull"
import {
  dropStreamExchanges,
  noteStreamExchange,
} from "#outer/fleet/peer-exchange-standing"
import {
  type FedStreamOutcome,
  FleetPeerSyncClient,
} from "#outer/fleet/peer-sync-client"
import { FleetReplicaPolicyRefresh } from "#outer/fleet/replica-policy-refresh"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { refusedPerson } from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { heardSpaceDeletedByOwner } from "#outer/spaces/space-gone"
import * as Crypto from "@outer/utils/crypto"

const FEED_SUPERVISE_FAILED_MILLIS = 10_000
const FEED_SUPERVISE_SETTLE = "100 millis"
const FEED_LEAD_SILENT_MILLIS = FLEET_FEED_SOCKET_PING_EVERY_MILLIS + 10_000
const FEED_STUCK_TRIES = 3
const FEED_WAITING_FIRST_MILLIS = 2_000
const FEED_WAITING_LAST_MILLIS = 60_000
const FEED_WAITING_KEPT_MILLIS = 600_000
const FEED_REREAD_LAST_MILLIS = 21_600_000
const waitingStreamKey = (envelope: FleetFactEnvelope) =>
  `${
    envelope.payload.author.computer.computerId
  }\u0000${envelope.payload.stream.streamId}`
const reasonCounts = (reasons: ReadonlyArray<string>) => {
  const counts = new Map<string, number>()
  for (const reason of reasons)
    counts.set(reason, (counts.get(reason) ?? 0) + 1)
  return Object.fromEntries(counts)
}
const FEED_WAITING_MOST = 512
const FEED_WAITING_SETTLE = "250 millis"
const FEED_RECONNECT_MILLIS = [500, 1_000, 2_000, 3_000]
const FEED_NUDGED_RECONNECT = "250 millis"
const FEED_KEEPER_DIALS_WITHIN = "1500 millis"
const FEED_RESCOPE_SETTLE = "100 millis"
const FEED_SPACED_RESCOPE_MILLIS = 2_000
const FEED_ROUND_EVERY_MILLIS = 30_000
const FEED_WITHHELD_EVERY_MILLIS = 10_000

type WithheldStream = {
  readonly spaceId: string
  readonly recordFamily: string
  readonly recordSchemaVersion: string
  readonly authorComputerId: string
  readonly streamId: string
}

const withheldStreamKey = (stream: WithheldStream) =>
  JSON.stringify([
    stream.spaceId,
    stream.recordFamily,
    stream.recordSchemaVersion,
    stream.authorComputerId,
    stream.streamId,
  ])

const FEED_SCOPE_TABLES = ["outer_space_folders", "outer_space_folder_heads"]

const ORIGIN: FleetOwnerCursor = {
  run: FLEET_FACT_SYNC_FEED_ORIGIN,
  position: 0,
}

const heldFacts = (factIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const held = new Set<string>()
    for (let index = 0; index < factIds.length; index += 500) {
      const rows = yield* database.db
        .select({ factId: outerFleetFacts.factId })
        .from(outerFleetFacts)
        .where(
          inArray(outerFleetFacts.factId, factIds.slice(index, index + 500)),
        )
      for (const row of rows) held.add(row.factId)
    }
    return held
  })

const followedDirectly = new WeakMap<object, ReadonlySet<string>>()

const alsoFollowed = (
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
) =>
  [...(followedDirectly.get(database.db) ?? [])]
    .filter((computerId) => computerId !== peerComputerId)
    .toSorted()
    .slice(0, FLEET_FACT_SYNC_FEED_MAX_OWNERS)
    .map((computerId) => ({ computerId }))

const decodeOwner = Schema.decodeUnknownEffect(FleetOwnerRefSchema)
const decodeSpace = Schema.decodeUnknownEffect(SpaceRefSchema)

type FedRule = {
  readonly ruleId: string
  readonly recordFamily: FleetSpaceReplicationRule["recordFamily"]
  readonly recordSchemaVersion: string
}

type FeedSpace = FleetFactSyncFeedRequest["spaces"][number]

type FeedScopes = {
  readonly owners: ReadonlyMap<string, FleetOwnerRef>
  readonly spaces: ReadonlyMap<string, FeedSpace>
  readonly rules: ReadonlyMap<
    string,
    { readonly owner: FleetOwnerRef; readonly rules: ReadonlyArray<FedRule> }
  >
  readonly changesAt: number
}

const CatchUpSchema = Schema.Struct({
  scopes: Schema.Array(Schema.String),
  run: Schema.String,
  position: Schema.Int,
  untilRun: Schema.String,
  untilPosition: Schema.Int,
})
type CatchUp = Schema.Schema.Type<typeof CatchUpSchema>
type FeedFloor = {
  readonly cursor: FleetOwnerCursor
  readonly catchUp: CatchUp | null
}
const earlierCatchUp = (
  left: CatchUp | null,
  right: CatchUp | null,
): CatchUp | null => {
  if (left === null) return right
  if (right === null) return left
  const from = left.position <= right.position ? left : right
  const until = left.untilPosition >= right.untilPosition ? left : right
  return {
    scopes: [...new Set([...left.scopes, ...right.scopes])],
    run: from.run,
    position: from.position,
    untilRun: until.untilRun,
    untilPosition: until.untilPosition,
  }
}
const earlierFloor = (
  left: FeedFloor | null,
  right: FeedFloor | null,
): FeedFloor | null => {
  if (left === null) return right
  if (right === null) return left
  return {
    cursor:
      left.cursor.position <= right.cursor.position
        ? left.cursor
        : right.cursor,
    catchUp: earlierCatchUp(left.catchUp, right.catchUp),
  }
}
const decodeCatchUp = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.NullOr(CatchUpSchema)),
)
const decodeAsked = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)

type FeedSubscription = {
  readonly connectionId: number
  readonly exchangeId: string
  readonly key: string
  readonly implied: FleetOwnerCursor
  readonly acked: boolean
  readonly askedAt: number
}

type FeedState = {
  cursor: FleetOwnerCursor
  asked: Set<string>
  catchUp: CatchUp | null
}

const ownerKey = (owner: FleetOwnerRef) =>
  `owner\u0000${fleetOwnerRefId(owner)}`
const spaceKey = (space: FeedSpace) =>
  [
    "space",
    space.space.spaceId,
    fleetOwnerRefId(space.owner),
    ...space.rules
      .map(
        (rule) =>
          `${rule.family.recordFamily}:${rule.family.recordSchemaVersion}`,
      )
      .sort(),
  ].join("\u0000")

const scopeKeys = (scopes: FeedScopes) =>
  new Map<
    string,
    { readonly owner?: FleetOwnerRef; readonly space?: FeedSpace }
  >([
    ...[...scopes.owners.values()].map(
      (owner) => [ownerKey(owner), { owner }] as const,
    ),
    ...[...scopes.spaces.values()].map(
      (space) => [spaceKey(space), { space }] as const,
    ),
  ])

const loadState = (pairId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select()
      .from(outerFleetFeedCursors)
      .where(eq(outerFleetFeedCursors.pairId, pairId))
      .get()
    if (row === undefined)
      return { cursor: ORIGIN, asked: new Set<string>(), catchUp: null }
    const asked = yield* decodeAsked(row.askedJson).pipe(
      Effect.orElseSucceed(() => []),
    )
    const catchUp = yield* decodeCatchUp(row.catchUpJson ?? "null").pipe(
      Effect.orElseSucceed(() => null),
    )
    return {
      cursor: { run: row.run, position: row.position },
      asked: new Set(asked),
      catchUp,
    } satisfies FeedState
  })

const saveState = (input: {
  readonly pairId: string
  readonly peerComputerId: string
  readonly state: FeedState
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const values = {
      peerComputerId: input.peerComputerId,
      run: input.state.cursor.run,
      position: input.state.cursor.position,
      askedJson: JSON.stringify([...input.state.asked].sort()),
      catchUpJson:
        input.state.catchUp === null
          ? null
          : JSON.stringify(input.state.catchUp),
      updatedAtMillis: yield* Clock.currentTimeMillis,
    }
    yield* database.db
      .insert(outerFleetFeedCursors)
      .values({ pairId: input.pairId, ...values })
      .onConflictDoUpdate({ target: outerFleetFeedCursors.pairId, set: values })
  })

const feedScopesFor = (input: {
  readonly personId: string
  readonly peerComputerId: string
  readonly computerId: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const policies = yield* SpaceRepository
    const admissions = yield* FleetFactAdmissionRegistry
    const now = yield* Clock.currentTimeMillis
    const at = new Date(now).toISOString()
    let changesAt = Number.POSITIVE_INFINITY
    const owners = new Map(
      (yield* ownersOfPerson(database, input.personId))
        .slice(0, FLEET_FACT_SYNC_FEED_MAX_OWNERS)
        .map((owner) => [fleetOwnerRefId(owner), owner] as const),
    )
    const held = yield* database.db
      .selectDistinct({ spaceId: outerSpaceFolders.spaceId })
      .from(outerSpaceFolders)
      .where(
        and(
          eq(outerSpaceFolders.role, "space_folder"),
          eq(outerSpaceFolders.status, "active"),
        ),
      )
      .orderBy(asc(outerSpaceFolders.spaceId))
    const spaces = new Map<string, FeedSpace>()
    const rules = new Map<
      string,
      { readonly owner: FleetOwnerRef; readonly rules: ReadonlyArray<FedRule> }
    >()
    for (const { spaceId } of held) {
      if (spaces.size >= FLEET_FACT_SYNC_FEED_MAX_SPACES) break
      const law = yield* policies.loadCurrentLaw(spaceId).pipe(Effect.option)
      if (Option.isNone(law) || law.value.replication.length === 0) continue
      const replication = law.value.replication
      for (const rule of replication) {
        const expires = Date.parse(rule.expiresAt)
        if (Number.isFinite(expires) && expires > now)
          changesAt = Math.min(changesAt, expires)
      }
      const local = yield* readableRulesHere(admissions, {
        replication,
        computerId: input.computerId,
        at,
      })
      const shared = local.filter((rule) =>
        replication.some(
          (peer) =>
            peer.subject.computer.computerId === input.peerComputerId &&
            ownerPrincipalRefsEqual(peer.subject.owner, rule.subject.owner) &&
            peer.recordFamily === rule.recordFamily &&
            peer.recordSchemaVersion === rule.recordSchemaVersion &&
            peer.actions.includes("read") &&
            peer.expiresAt > at,
        ),
      )
      const first = shared[0]
      if (first === undefined) continue
      const owner = yield* decodeOwner(first.subject.owner).pipe(Effect.option)
      if (Option.isNone(owner)) continue
      const owned = shared.filter((rule) =>
        ownerPrincipalRefsEqual(rule.subject.owner, first.subject.owner),
      )
      const asked = [
        ...new Map(owned.map((rule) => [rule.recordFamily, rule])).values(),
      ].slice(0, FLEET_FACT_SYNC_MAX_LISTINGS)
      rules.set(spaceId, {
        owner: owner.value,
        rules: owned.map((rule) => ({
          ruleId: rule.ruleId,
          recordFamily: rule.recordFamily,
          recordSchemaVersion: rule.recordSchemaVersion,
        })),
      })
      spaces.set(spaceId, {
        space: yield* decodeSpace({ spaceId }),
        owner: owner.value,
        expectedPolicyRevision: law.value.revision,
        rules: asked.map((rule) => ({
          ruleId: rule.ruleId,
          family: {
            recordFamily: rule.recordFamily,
            recordSchemaVersion: rule.recordSchemaVersion,
          },
        })),
      })
    }
    return { owners, spaces, rules, changesAt } satisfies FeedScopes
  })

const feedExchangeStanding = (
  database: SqliteGatewayDatabaseService,
  source: { readonly pairId: string; readonly peerComputerId: string },
) => {
  const noted = new Set<string>()
  const refused = new Map<
    string,
    {
      readonly status: "refused" | "quarantined"
      readonly reason: string | null
    }
  >()
  const refusedSpaceIds = new Set<string>()
  const keyOf = (...parts: ReadonlyArray<string>) =>
    ["feed", source.pairId, ...parts].join("\u0000")
  const note = (
    key: string,
    status: "converged" | "lagging" | "refused" | "quarantined",
    reason: string | null,
    at: number,
  ) => {
    noted.add(key)
    noteStreamExchange(database, {
      key,
      peerComputerId: source.peerComputerId,
      status,
      reason,
      contentPending: false,
      at,
    })
  }
  return {
    answered: (input: {
      readonly streams: ReadonlyArray<FedStreamOutcome>
      readonly askedSpaceIds: ReadonlyArray<string>
      readonly followedSpaceIds: ReadonlyArray<string>
      readonly refusedSpaces: FleetFactSyncFeedResponse["refused"]
      readonly caughtUp: boolean
      readonly at: number
    }) => {
      for (const { stream, outcome } of input.streams) {
        const key = keyOf("stream", stream)
        if (outcome.status === "refused")
          refused.set(key, { status: "refused", reason: outcome.reason })
        else if (outcome.status === "quarantined")
          refused.set(key, { status: "quarantined", reason: null })
        else if (
          (outcome.status === "converged" || outcome.status === "continued") &&
          refused.delete(key)
        )
          note(key, "converged", null, input.at)
      }
      const refusedSpaces = new Map<string, string>(
        input.refusedSpaces.flatMap((each) =>
          each.deleted === true ? [] : [[each.space.spaceId, each.message]],
        ),
      )
      const askedSpaceIds = new Set(input.askedSpaceIds)
      const followedSpaceIds = new Set(input.followedSpaceIds)
      for (const spaceId of refusedSpaceIds)
        if (
          !followedSpaceIds.has(spaceId) ||
          (askedSpaceIds.has(spaceId) && !refusedSpaces.has(spaceId))
        ) {
          const key = keyOf("space", spaceId)
          refusedSpaceIds.delete(spaceId)
          refused.delete(key)
          note(key, "converged", null, input.at)
        }
      for (const [spaceId, message] of refusedSpaces) {
        if (!askedSpaceIds.has(spaceId)) continue
        refusedSpaceIds.add(spaceId)
        refused.set(keyOf("space", spaceId), {
          status: "refused",
          reason: message,
        })
      }
      for (const [key, each] of refused)
        note(key, each.status, each.reason, input.at)
      note(
        keyOf("records"),
        input.caughtUp ? "converged" : "lagging",
        null,
        input.at,
      )
    },
    ended: () => dropStreamExchanges(database, noted),
  }
}

type FeedSource = {
  readonly pairId: string
  readonly personId: string
  readonly peerComputerId: string
  readonly standIn: Ref.Ref<boolean>
  readonly poked: Queue.Queue<true>
}

const followFeed = (source: FeedSource) =>
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const client = yield* FleetPeerSyncClient
    const local = yield* (yield* LocalComputerIdentity).current()
    const owner = personRef(source.personId)
    const database = yield* SqliteGatewayDatabase
    const pairings = yield* OuterComputerPairingRepository
    const state: FeedState = yield* loadState(source.pairId)
    const standing = feedExchangeStanding(database, source)
    const content = yield* feedContentCopier({
      pairId: source.pairId,
      peerComputerId: source.peerComputerId,
      localComputerId: local.computerId,
    })
    const askContent = (
      spaceId: string,
      scopes: FeedScopes,
      families: ReadonlyArray<string> | null,
    ) => {
      const fed = scopes.rules.get(spaceId)
      return fed === undefined
        ? Effect.void
        : content.ask({ spaceId, owner: fed.owner, families })
    }
    yield* Effect.addFinalizer(() => Effect.sync(standing.ended))
    let failures = 0
    let headsAfter: FleetOwnerCursor | null = null
    let headsWanted = false
    let mismatches = 0
    let lost = true
    let live = false
    const passed = new Set<string>()
    type WaitingPage = {
      readonly owners: ReadonlyArray<FleetOwnerRef>
      readonly spaces: ReadonlyMap<
        string,
        {
          readonly owner: FleetOwnerRef
          readonly rules: ReadonlyArray<FedRule>
        }
      >
      readonly scopes: FeedScopes
    }
    const waiting = new Map<
      string,
      {
        readonly entry: FleetFactSyncFeedResponse["entries"][number]
        readonly page: WaitingPage
      }
    >()
    let waitingFloor: FeedFloor | null = null
    let passedFloor: FeedFloor | null = null
    let rereadAt = 0
    let rereadGap = FEED_WAITING_KEPT_MILLIS
    let waitingSince = 0
    let waitingTries = 0
    let waitingDueAt = Number.POSITIVE_INFINITY
    let waitingFailed = false
    const waitingWhy = new Map<string, string>()
    const withheldAt = new Map<string, number>()
    const withheldLooked = new Set<string>()
    const withheldFlagged = new Map<string, Map<string, WithheldStream>>()
    const withheldOpen = new Map<
      string,
      ReadonlyArray<{
        readonly ruleId: string
        readonly authorComputerId: string
        readonly streamId: string
      }>
    >()
    const flagWithheld = (
      admitted: ReadonlyArray<FleetFactSyncFeedResponse["entries"][number]>,
    ) =>
      Effect.gen(function* () {
        const unsent = new Map<string, Array<WithheldStream>>()
        for (const entry of admitted) {
          const { payload } = entry.envelope
          if (payload.scope.kind !== "space") continue
          if (!client.withholdsContent(payload.recordFamily)) continue
          if (!("computer" in payload.author)) continue
          const authorComputerId = payload.author.computer.computerId
          if (authorComputerId === local.computerId) continue
          const header = yield* decodeJournalEntryHeader(entry.envelope).pipe(
            Effect.option,
          )
          if (Option.isNone(header)) continue
          const inline = new Set(
            (entry.content ?? []).map((object) => object.digest),
          )
          for (const digest of journalEntryContentDigests(header.value))
            if (!inline.has(digest))
              unsent.set(digest, [
                ...(unsent.get(digest) ?? []),
                {
                  spaceId: payload.scope.space.spaceId,
                  recordFamily: payload.recordFamily,
                  recordSchemaVersion: payload.recordSchemaVersion,
                  authorComputerId,
                  streamId: payload.stream.streamId,
                },
              ])
        }
        if (unsent.size === 0) return
        const held = new Set(
          (yield* database.db
            .select({ digest: outerJournalContent.digest })
            .from(outerJournalContent)
            .where(
              inArray(outerJournalContent.digest, [...unsent.keys()]),
            )).map((row) => row.digest),
        )
        for (const [digest, streams] of unsent) {
          if (held.has(digest)) continue
          for (const stream of streams) {
            const flagged = withheldFlagged.get(stream.spaceId) ?? new Map()
            flagged.set(withheldStreamKey(stream), stream)
            withheldFlagged.set(stream.spaceId, flagged)
          }
        }
      })
    const scannedStreams = (spaceId: string, rule: FedRule) =>
      database.db
        .selectDistinct({
          authorComputerId: outerFleetFacts.authorComputerId,
          streamId: outerFleetFacts.streamId,
        })
        .from(outerFleetFacts)
        .where(
          and(
            eq(outerFleetFacts.scopeKind, "space"),
            eq(outerFleetFacts.scopeIdentityId, spaceId),
            eq(outerFleetFacts.recordFamily, rule.recordFamily),
            eq(outerFleetFacts.recordSchemaVersion, rule.recordSchemaVersion),
            ne(outerFleetFacts.authorComputerId, local.computerId),
          ),
        )
    const openWithheld = (spaceId: string) =>
      database.db
        .select({
          ruleId: outerJournalWithheldAsks.ruleId,
          authorComputerId: outerJournalWithheldAsks.authorComputerId,
          streamId: outerJournalWithheldAsks.streamId,
        })
        .from(outerJournalWithheldAsks)
        .where(
          and(
            eq(outerJournalWithheldAsks.pairId, source.pairId),
            eq(outerJournalWithheldAsks.spaceId, spaceId),
            isNotNull(outerJournalWithheldAsks.missingFromSequence),
          ),
        )
    const withheldFor = (spaceId: string, scopes: FeedScopes) =>
      Effect.gen(function* () {
        const fed = scopes.rules.get(spaceId)
        if (fed === undefined) return
        const scanning = !withheldLooked.has(spaceId)
        const flagged =
          withheldFlagged.get(spaceId) ?? new Map<string, WithheldStream>()
        withheldFlagged.delete(spaceId)
        const open = withheldOpen.get(spaceId) ?? []
        if (!scanning && flagged.size === 0 && open.length === 0) return
        for (const rule of fed.rules) {
          if (!client.withholdsContent(rule.recordFamily)) continue
          const streams = scanning
            ? yield* scannedStreams(spaceId, rule)
            : [
                ...[...flagged.values()].filter(
                  (stream) =>
                    stream.recordFamily === rule.recordFamily &&
                    stream.recordSchemaVersion === rule.recordSchemaVersion,
                ),
                ...open.filter((stream) => stream.ruleId === rule.ruleId),
              ]
          const byAuthor = new Map<string, Set<string>>()
          for (const row of streams)
            byAuthor.set(
              row.authorComputerId,
              new Set([
                ...(byAuthor.get(row.authorComputerId) ?? []),
                row.streamId,
              ]),
            )
          for (const [authorComputerId, streamIds] of byAuthor) {
            const asked = {
              pairId: source.pairId,
              owner: fed.owner,
              spaceId,
              ruleId: rule.ruleId,
              authorComputerId,
            }
            const settled = scanning
              ? yield* client
                  .settledWithheld({ ...asked, streamIds: [...streamIds] })
                  .pipe(Effect.orElseSucceed(() => new Set<string>()))
              : new Set<string>()
            for (const streamId of streamIds)
              if (!settled.has(streamId))
                yield* client
                  .withheldContent({ ...asked, streamId })
                  .pipe(
                    Effect.catch((cause) =>
                      Effect.logInfo(
                        "Withheld content this computer may now read could not be fetched over the feed; it asks again after the next records.",
                        { spaceId, streamId, cause },
                      ),
                    ),
                  )
          }
        }
        withheldLooked.add(spaceId)
        withheldOpen.set(spaceId, yield* openWithheld(spaceId))
      })
    const nudges = yield* Queue.sliding<true>(1)
    const socketsAnnounced = yield* feedConnectionAnnounced(database)
    const retryWanted = yield* Queue.sliding<true>(1)
    const rescoped = yield* Queue.sliding<true>(1)
    const spacedRescope = yield* Queue.sliding<true>(1)
    const changes = yield* PubSub.subscribe(yield* openFleetChanges(database))
    yield* PubSub.take(changes).pipe(
      Effect.flatMap((change) =>
        change === "pull" || change === "records-wanted"
          ? Queue.offer(nudges, true)
          : change === "paired" ||
              change === "certified" ||
              change === "owner-members"
            ? Queue.offer(retryWanted, true).pipe(
                Effect.andThen(Queue.offer(spacedRescope, true)),
              )
            : Effect.void,
      ),
      Effect.forever,
      Effect.forkScoped,
    )
    const policyRefresh = yield* Effect.serviceOption(FleetReplicaPolicyRefresh)
    const followedSpaces = new Set<string>()
    let spacedRescopeAt = 0
    yield* Queue.take(spacedRescope).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const wait =
            spacedRescopeAt +
            FEED_SPACED_RESCOPE_MILLIS -
            (yield* Clock.currentTimeMillis)
          if (wait > 0) yield* Effect.sleep(Duration.millis(wait))
          spacedRescopeAt = yield* Clock.currentTimeMillis
          yield* Effect.sleep(FEED_RESCOPE_SETTLE)
          yield* Queue.offer(rescoped, true)
        }),
      ),
      Effect.forever,
      Effect.forkScoped,
    )
    const heldSpaceRules = database.db
      .select({
        spaceId: outerSpaceFolders.spaceId,
        rulesDigest: outerSpaceFolderVersions.rulesDigest,
      })
      .from(outerSpaceFolders)
      .innerJoin(
        outerSpaceFolderHeads,
        eq(outerSpaceFolderHeads.folderId, outerSpaceFolders.folderId),
      )
      .innerJoin(
        outerSpaceFolderVersions,
        eq(outerSpaceFolderVersions.versionId, outerSpaceFolderHeads.versionId),
      )
      .where(
        and(
          eq(outerSpaceFolders.role, "space_folder"),
          eq(outerSpaceFolders.status, "active"),
        ),
      )
      .orderBy(asc(outerSpaceFolders.spaceId))
      .all()
      .pipe(
        Effect.map((rows) => ({
          rules: JSON.stringify(
            rows.map((row) => [row.spaceId, row.rulesDigest]),
          ),
          spaceIds: new Set(rows.map((row) => row.spaceId)),
        })),
        Effect.orElseSucceed(() => null),
      )
    const scopeTables = yield* watchTableWrites(database, FEED_SCOPE_TABLES)
    let spaceRulesSeen = yield* heldSpaceRules
    yield* Effect.gen(function* () {
      yield* scopeTables.wait(NO_DUE_TIME)
      if (waiting.size > 0) yield* Queue.offer(retryWanted, true)
      const held = yield* heldSpaceRules
      const seen = spaceRulesSeen
      if (held !== null && held.rules === seen?.rules) return
      spaceRulesSeen = held
      const gained =
        held !== null &&
        seen !== null &&
        [...held.spaceIds].some((spaceId) => !seen.spaceIds.has(spaceId))
      if (gained) {
        yield* Effect.sleep(FEED_RESCOPE_SETTLE)
        yield* Queue.offer(rescoped, true)
        return
      }
      yield* Queue.offer(spacedRescope, true)
    }).pipe(Effect.forever, Effect.forkScoped)
    const admittedScopes = yield* PubSub.subscribe(
      yield* factScopesAdmittedHubOf(database),
    )
    yield* PubSub.take(admittedScopes).pipe(
      Effect.flatMap((change) =>
        Effect.gen(function* () {
          if (waiting.size > 0) yield* Queue.offer(retryWanted, true)
          if (
            change.scopeKind === "space" &&
            !followedSpaces.has(change.scopeIdentityId)
          ) {
            yield* Effect.sleep(FEED_RESCOPE_SETTLE)
            yield* Queue.offer(rescoped, true)
            return
          }
          if (change.scopeKind === "context")
            yield* Queue.offer(spacedRescope, true)
        }),
      ),
      Effect.forever,
      Effect.forkScoped,
    )
    yield* Queue.take(source.poked).pipe(
      Effect.andThen(Queue.offer(rescoped, true)),
      Effect.forever,
      Effect.forkScoped,
    )
    let connection: FeedConnection | null = null
    let active: FeedSubscription | null = null
    const activeSubscription = (): FeedSubscription | null => active
    let refollow = false
    const wantsAsked = new Set<string>()
    let wantsInFlight: ReadonlyArray<string> = []
    const roundAt = new Map<string, number>()
    let scopesRead: {
      readonly at: number
      readonly scopes: FeedScopes
    } | null = null
    const save = Effect.suspend(() => {
      const floor = earlierFloor(waitingFloor, passedFloor)
      return saveState({
        pairId: source.pairId,
        peerComputerId: source.peerComputerId,
        state:
          floor === null || floor.cursor.position > state.cursor.position
            ? state
            : {
                ...state,
                cursor: floor.cursor,
                catchUp: floor.catchUp,
              },
      })
    })
    const restartFromOrigin = (keys: ReadonlyArray<string>) => {
      waitingFloor = null
      passedFloor = null
      passed.clear()
      state.cursor = ORIGIN
      state.asked = new Set(keys)
      state.catchUp = null
      headsAfter = null
    }
    const caughtUp = (input: {
      readonly answer: FleetFactSyncFeedResponse
      readonly spaceIds: ReadonlyArray<string>
      readonly scopes: FeedScopes
      readonly sentAt: number
      readonly nudgedRound: boolean
      readonly admittedIn: ReadonlyMap<string, number>
    }) =>
      Effect.gen(function* () {
        const { answer, spaceIds, scopes, sentAt, nudgedRound, admittedIn } =
          input
        const returned = lost
        lost = false
        const current = spaceIds.filter(
          (spaceId) =>
            !answer.refused.some((each) => each.space.spaceId === spaceId),
        )
        const at = yield* Clock.currentTimeMillis
        const due = current.filter(
          (spaceId) =>
            nudgedRound ||
            (admittedIn.get(spaceId) ?? 0) > 0 ||
            at - (roundAt.get(spaceId) ?? 0) >= FEED_ROUND_EVERY_MILLIS,
        )
        if (due.length > 0) {
          const decision = yield* leadDecisionForPerson(source.personId)
          const relayed =
            decision.kind === "follower" &&
            decision.lead === source.peerComputerId
              ? (yield* pairings.listActivePairedComputers({
                  personId: source.personId,
                })).map((pair) => pair.peer.computerId)
              : []
          const computers = [...new Set([source.peerComputerId, ...relayed])]
          for (const spaceId of due) roundAt.set(spaceId, at)
          yield* feedRoundEnded(database, {
            startedAt: sentAt,
            ownerAdmitted: [],
            returned,
            results: [
              ...due.map((spaceId) => ({
                spaceId,
                status: "checked" as const,
                peers: computers.flatMap((computerId) =>
                  (scopes.rules.get(spaceId)?.rules ?? []).map((rule) => ({
                    computerId,
                    authorComputerId: computerId,
                    recordFamily: rule.recordFamily,
                    recordSchemaVersion: rule.recordSchemaVersion,
                    status: "converged" as const,
                    streams: 0,
                    admitted:
                      computerId === source.peerComputerId
                        ? (admittedIn.get(
                            `${spaceId}\u0000${rule.recordFamily}`,
                          ) ?? 0)
                        : 0,
                  })),
                ),
              })),
              ...answer.refused.map((each) => ({
                spaceId: each.space.spaceId,
                status: "refused" as const,
              })),
            ],
          })
        } else if (returned)
          yield* feedRoundEnded(database, {
            startedAt: sentAt,
            ownerAdmitted: [],
            returned,
            results: [],
          })
        const heads = answer.heads
        if (heads === undefined) return
        const checkedFrom = headsAfter
        headsAfter = answer.cursor
        headsWanted = false
        const held = yield* heldFacts(heads.factIds)
        const missed = heads.factIds.filter(
          (factId) =>
            !held.has(factId) && !passed.has(factId) && !waiting.has(factId),
        )
        if (missed.length === 0 && !heads.cut) {
          yield* Effect.logDebug(
            "A feed checked the other computer's newest records; this computer holds every one.",
            {
              peerComputerId: source.peerComputerId,
              checked: heads.factIds.length,
            },
          )
          return
        }
        if (missed.length > 0) mismatches += 1
        yield* Effect.logWarning(
          "A feed missed records the other computer holds; it reads them again from its last check.",
          {
            peerComputerId: source.peerComputerId,
            checked: heads.factIds.length,
            missed: missed.length,
            cut: heads.cut,
            mismatches,
          },
        )
        state.cursor = heads.cut || checkedFrom === null ? ORIGIN : checkedFrom
        yield* save
      })
    const tookRecords = (input: {
      readonly admitted: ReadonlyArray<
        FleetFactSyncFeedResponse["entries"][number]
      >
      readonly scopes: FeedScopes
      readonly startedAt: number
    }) =>
      Effect.gen(function* () {
        const admittedIn = new Map<string, number>()
        for (const entry of input.admitted) {
          const { scope, recordFamily } = entry.envelope.payload
          if (scope.kind !== "space") continue
          for (const key of [
            scope.space.spaceId,
            `${scope.space.spaceId}\u0000${recordFamily}`,
          ])
            admittedIn.set(key, (admittedIn.get(key) ?? 0) + 1)
        }
        const admittedFamilies = new Map<string, Set<string>>()
        for (const entry of input.admitted) {
          const { scope, recordFamily } = entry.envelope.payload
          if (scope.kind !== "space") continue
          const families =
            admittedFamilies.get(scope.space.spaceId) ?? new Set()
          families.add(recordFamily)
          admittedFamilies.set(scope.space.spaceId, families)
        }
        for (const [spaceId, families] of admittedFamilies)
          yield* askContent(spaceId, input.scopes, [...families].sort())
        yield* flagWithheld(input.admitted).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logInfo(
                  "Records that came over a feed could not be checked for withheld content; their Space is looked through again.",
                  { cause: Cause.pretty(cause) },
                ).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      for (const spaceId of admittedFamilies.keys())
                        withheldLooked.delete(spaceId)
                    }),
                  ),
                ),
          ),
        )
        const withheldNow = yield* Clock.currentTimeMillis
        for (const spaceId of admittedIn.keys()) {
          if (spaceId.includes("\u0000")) continue
          if (
            withheldNow - (withheldAt.get(spaceId) ?? 0) <
            FEED_WITHHELD_EVERY_MILLIS
          )
            continue
          withheldAt.set(spaceId, withheldNow)
          yield* withheldFor(spaceId, input.scopes).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logInfo(
                    "Withheld content could not be looked for after records came over a feed.",
                    { spaceId, cause: Cause.pretty(cause) },
                  ),
            ),
            Effect.forkScoped,
          )
        }
        const ownerAdmitted = input.admitted
          .filter((entry) => entry.envelope.payload.scope.kind !== "space")
          .map((entry) => entry.envelope)
        if (ownerAdmitted.length > 0)
          yield* feedRoundEnded(database, {
            startedAt: input.startedAt,
            ownerAdmitted,
            returned: false,
            results: [],
          })
        return admittedIn
      })
    const admittedResults = (input: {
      readonly admittedIn: ReadonlyMap<string, number>
      readonly scopes: FeedScopes
      readonly status: "lagging" | "converged"
    }) =>
      [...input.admittedIn.keys()]
        .filter((key) => !key.includes("\u0000"))
        .map((spaceId) => ({
          spaceId,
          status: "checked" as const,
          peers: (input.scopes.rules.get(spaceId)?.rules ?? []).map((rule) => ({
            computerId: source.peerComputerId,
            authorComputerId: source.peerComputerId,
            recordFamily: rule.recordFamily,
            recordSchemaVersion: rule.recordSchemaVersion,
            status: input.status,
            streams: 0,
            admitted:
              input.admittedIn.get(`${spaceId}\u0000${rule.recordFamily}`) ?? 0,
          })),
        }))
    const rereadPassed = Effect.gen(function* () {
      const floor = passedFloor
      if (floor === null || waiting.size > 0) return
      const at = yield* Clock.currentTimeMillis
      if (at < rereadAt) return
      passedFloor = null
      passed.clear()
      rereadAt = at + rereadGap
      rereadGap = Math.min(rereadGap * 2, FEED_REREAD_LAST_MILLIS)
      if (floor.cursor.position < state.cursor.position)
        state.cursor = floor.cursor
      state.catchUp = earlierCatchUp(state.catchUp, floor.catchUp)
      refollow = true
      yield* Effect.logInfo(
        "A feed reads again from before the records it passed, to take them now.",
        {
          peerComputerId: source.peerComputerId,
          position: floor.cursor.position,
          catchUpPosition: floor.catchUp?.position ?? null,
          nextAfterMillis: rereadGap,
        },
      )
      yield* save
    })
    const retryWaiting = Effect.gen(function* () {
      if (waiting.size === 0) return
      const startedAt = yield* Clock.currentTimeMillis
      const byPage = new Map<
        WaitingPage,
        Array<FleetFactSyncFeedResponse["entries"][number]>
      >()
      for (const each of [...waiting.values()].toSorted(
        (left, right) => left.entry.position - right.entry.position,
      ))
        byPage.set(each.page, [...(byPage.get(each.page) ?? []), each.entry])
      const tryEntries = (
        page: WaitingPage,
        entries: ReadonlyArray<FleetFactSyncFeedResponse["entries"][number]>,
      ) =>
        client
          .admitFedPage({
            pairId: source.pairId,
            owners: [
              ...new Map(
                [
                  ...page.owners,
                  ...(scopesRead?.scopes.owners.values() ?? []),
                ].map((each) => [fleetOwnerRefId(each), each] as const),
              ).values(),
            ],
            spaces: new Map([
              ...page.spaces,
              ...(scopesRead?.scopes.rules ?? new Map()),
            ]),
            entries,
          })
          .pipe(
            Effect.map((admission) => {
              for (const [factId, reason] of admission.why)
                waitingWhy.set(factId, reason)
              return admission.admitted
            }),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.sync(() => {
                    waitingFailed = true
                    return Array<FleetFactSyncFeedResponse["entries"][number]>()
                  }),
            ),
          )
      waitingFailed = false
      let admittedCount = 0
      for (const [page, entries] of byPage) {
        const admitted = [...(yield* tryEntries(page, entries))]
        const took = new Set(admitted.map((entry) => entry.envelope.factId))
        const left = entries.filter((entry) => !took.has(entry.envelope.factId))
        const byStream = new Map<string, Array<(typeof left)[number]>>()
        for (const entry of left) {
          const key = waitingStreamKey(entry.envelope)
          byStream.set(key, [...(byStream.get(key) ?? []), entry])
        }
        if (left.length > 1)
          for (const streamEntries of byStream.values()) {
            const alone =
              byStream.size > 1
                ? yield* tryEntries(page, streamEntries)
                : Array<(typeof left)[number]>()
            if (alone.length > 0 || streamEntries.length === 1) {
              admitted.push(...alone)
              continue
            }
            const [first, ...rest] = streamEntries
            if (first === undefined) continue
            const head = yield* tryEntries(page, [first])
            admitted.push(...head)
            if (head.length > 0 && rest.length > 0)
              admitted.push(...(yield* tryEntries(page, rest)))
          }
        admittedCount += admitted.length
        if (admitted.length === 0) continue
        const admittedIn = yield* tookRecords({
          admitted,
          scopes: page.scopes,
          startedAt,
        })
        if (admittedIn.size > 0)
          yield* feedRoundEnded(database, {
            startedAt,
            ownerAdmitted: [],
            returned: false,
            results: admittedResults({
              admittedIn,
              scopes: page.scopes,
              status: "converged",
            }),
          })
      }
      const nowHeld = yield* heldFacts([...waiting.keys()])
      for (const factId of nowHeld) waiting.delete(factId)
      const at = yield* Clock.currentTimeMillis
      for (const factId of waitingWhy.keys())
        if (!waiting.has(factId)) waitingWhy.delete(factId)
      if (waiting.size === 0) {
        waitingFloor = null
        waitingTries = 0
        waitingDueAt = Number.POSITIVE_INFINITY
        yield* Effect.logInfo(
          "Records a feed held until this computer could admit them are admitted now.",
          {
            peerComputerId: source.peerComputerId,
            admitted: nowHeld.size,
            heldMillis: at - waitingSince,
          },
        )
        if (passedFloor === null) rereadGap = FEED_WAITING_KEPT_MILLIS
        yield* save
        yield* rereadPassed
        return
      }
      waitingTries += 1
      if (at - waitingSince >= FEED_WAITING_KEPT_MILLIS) {
        for (const factId of waiting.keys()) passed.add(factId)
        passedFloor = earlierFloor(passedFloor, waitingFloor)
        yield* Effect.logWarning("A feed passed records it could not admit.", {
          peerComputerId: source.peerComputerId,
          factId: [...waiting.keys()][0] ?? "",
          passed: waiting.size,
          heldMillis: at - waitingSince,
          reasons: reasonCounts(
            [...waiting.keys()].map((factId) => waitingWhy.get(factId) ?? ""),
          ),
        })
        waiting.clear()
        waitingWhy.clear()
        waitingFloor = null
        waitingTries = 0
        waitingDueAt = Number.POSITIVE_INFINITY
        headsWanted = true
        yield* save
        yield* rereadPassed
        return
      }
      if (admittedCount > 0) yield* save
      waitingDueAt = waitingFailed
        ? at +
          Math.min(
            FEED_WAITING_LAST_MILLIS,
            FEED_WAITING_FIRST_MILLIS * 2 ** waitingTries,
          )
        : waitingSince + FEED_WAITING_KEPT_MILLIS
    })
    let nudgedRound = false
    const withheld = new Set<string>()
    let pageUnderway = false
    yield* Effect.addFinalizer(() =>
      Effect.suspend(() => {
        const left = connection
        if (left === null || (!pageUnderway && waiting.size === 0))
          return Effect.void
        return Effect.logInfo(
          "A feed stopped with records it had not finished taking; this computer closes its socket, so the computer it follows plans again from what this computer holds.",
          { peerComputerId: source.peerComputerId, held: waiting.size },
        ).pipe(Effect.andThen(left.close))
      }),
    )
    for (;;) {
      pageUnderway = false
      if (Option.isSome(yield* Queue.poll(nudges))) {
        nudgedRound = true
        refollow = true
      }
      const now = yield* Clock.currentTimeMillis
      if (scopesRead === null || now >= scopesRead.scopes.changesAt)
        scopesRead = {
          at: now,
          scopes: yield* feedScopesFor({
            personId: source.personId,
            peerComputerId: source.peerComputerId,
            computerId: local.computerId,
          }),
        }
      const scopes = scopesRead.scopes
      followedSpaces.clear()
      for (const spaceId of scopes.spaces.keys()) followedSpaces.add(spaceId)
      const keyed = scopeKeys(scopes)
      if (keyed.size === 0) {
        yield* Queue.take(rescoped)
        scopesRead = null
        continue
      }
      for (const key of withheld) if (!keyed.has(key)) withheld.delete(key)
      if (state.cursor.position === 0) {
        state.asked = new Set(
          [...keyed.keys()].filter((key) => !withheld.has(key)),
        )
        state.catchUp = null
      } else {
        for (const key of state.asked)
          if (!keyed.has(key)) state.asked.delete(key)
        const fresh = [...keyed.keys()].filter(
          (key) =>
            !state.asked.has(key) &&
            !withheld.has(key) &&
            state.catchUp?.scopes.includes(key) !== true,
        )
        if (fresh.length > 0) {
          state.catchUp = {
            scopes: [
              ...(state.catchUp?.scopes.filter((key) => keyed.has(key)) ?? []),
              ...fresh,
            ],
            run: ORIGIN.run,
            position: 0,
            untilRun: state.catchUp?.untilRun ?? state.cursor.run,
            untilPosition:
              state.catchUp?.untilPosition ?? state.cursor.position,
          }
          yield* Effect.logInfo(
            "A feed reads the earlier records of scopes it now follows.",
            { peerComputerId: source.peerComputerId, scopes: fresh.length },
          )
        } else if (state.catchUp !== null) {
          const kept = state.catchUp.scopes.filter((key) => keyed.has(key))
          state.catchUp =
            kept.length === 0 ? null : { ...state.catchUp, scopes: kept }
        }
      }
      const catchUp = state.catchUp
      const askedKeys =
        catchUp === null ? [...state.asked, ...withheld] : catchUp.scopes
      const askedOwners = askedKeys.flatMap((key) => {
        const owner = keyed.get(key)?.owner
        return owner === undefined ? [] : [owner]
      })
      const askedSpaces = askedKeys.flatMap((key) => {
        const space = keyed.get(key)?.space
        return space === undefined ? [] : [space]
      })
      const spaceIds = askedSpaces.map((each) => each.space.spaceId)
      const checkHeads =
        catchUp === null && live && headsAfter !== null && headsWanted
      const pair = yield* pairings.getPairedComputerByPairId(source.pairId)
      if (pair === null || pair.status !== "active" || pair.revokedAt !== null)
        return
      if (connection === null || (yield* Deferred.isDone(connection.closed))) {
        if (connection !== null) {
          lost = true
          live = false
          roundAt.clear()
        }
        connection = null
        active = null
        const held = yield* liveFeedConnection(database, source.pairId)
        if (Option.isNone(held)) {
          failures += 1
          lost = true
          live = false
          roundAt.clear()
          if (failures === FEED_STUCK_TRIES)
            yield* Effect.logInfo(
              "This computer has no socket to the computer it follows yet; it follows once the socket opens.",
              { peerComputerId: source.peerComputerId },
            )
          yield* Effect.raceFirst(
            PubSub.take(socketsAnnounced).pipe(
              Effect.repeat({ until: (pairId) => pairId === source.pairId }),
            ),
            Queue.take(nudges),
          )
          continue
        }
        connection = held.value
        failures = 0
      }
      const channel = connection
      const after =
        catchUp === null
          ? state.cursor
          : { run: catchUp.run, position: catchUp.position }
      const wantsNow = yield* recordsWantedNow(database)
      const wantKey = (want: (typeof wantsNow)[number]) =>
        `${want.spaceId}\u0000${want.recordRef}`
      const stillWanted = new Set(wantsNow.map(wantKey))
      for (const key of wantsAsked)
        if (!stillWanted.has(key)) wantsAsked.delete(key)
      const askedById = new Map<string, FeedSpace["space"]>(
        askedSpaces.map((each) => [each.space.spaceId, each.space]),
      )
      const wantedBySpace = new Map<
        string,
        { space: FeedSpace["space"]; recordRefs: Array<string> }
      >()
      for (const want of wantsNow) {
        const space = askedById.get(want.spaceId)
        if (space === undefined || wantsAsked.has(wantKey(want))) continue
        const held = wantedBySpace.get(want.spaceId) ?? {
          space,
          recordRefs: [],
        }
        held.recordRefs.push(want.recordRef)
        wantedBySpace.set(want.spaceId, held)
      }
      const wanted = [...wantedBySpace.values()]
        .flatMap(({ space, recordRefs }) =>
          Array.from(
            {
              length: Math.ceil(
                recordRefs.length / FLEET_FACT_SYNC_MAX_RECORD_REFS,
              ),
            },
            (_, index) => ({
              space,
              recordRefs: recordRefs.slice(
                index * FLEET_FACT_SYNC_MAX_RECORD_REFS,
                (index + 1) * FLEET_FACT_SYNC_MAX_RECORD_REFS,
              ),
            }),
          ),
        )
        .slice(0, FLEET_FACT_SYNC_FEED_MAX_WANTED)
      const plain = {
        protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
        exchangeId: yield* crypto.randomUUIDv4,
        sourceComputer: { computerId: local.computerId },
        targetComputer: { computerId: source.peerComputerId },
        owner,
        owners: askedOwners,
        spaces: askedSpaces,
        after,
        maximumFacts: FLEET_FACT_SYNC_MAX_BATCH_FACTS,
      }
      const ownersHeld =
        catchUp === null
          ? []
          : [...state.asked].flatMap((key) => {
              const held = keyed.get(key)?.owner
              return held === undefined || withheld.has(key) ? [] : [held]
            })
      const told = ownersHeld.length > 0 ? { ...plain, ownersHeld } : plain
      const authorsFollowed = alsoFollowed(database, source.peerComputerId)
      const followed =
        authorsFollowed.length > 0 ? { ...told, authorsFollowed } : told
      const asStandIn = (yield* Ref.get(source.standIn))
        ? { ...followed, standIn: true as const }
        : followed
      const base = wanted.length === 0 ? asStandIn : { ...asStandIn, wanted }
      const bounded =
        catchUp === null
          ? base
          : {
              ...base,
              until: { run: catchUp.untilRun, position: catchUp.untilPosition },
            }
      const asking =
        checkHeads && headsAfter !== null
          ? { ...bounded, headsAfter: headsAfter.position }
          : bounded
      const request: FleetFactSyncFeedRequest =
        yield* Schema.decodeUnknownEffect(FleetFactSyncFeedRequestSchema)(
          asking,
        )
      const {
        exchangeId: _exchangeId,
        after: _after,
        wanted: _wanted,
        ...kept
      } = request
      const key = JSON.stringify(kept)
      const following = activeSubscription()
      if (
        following === null ||
        following.connectionId !== channel.id ||
        following.key !== key ||
        following.implied.run !== after.run ||
        following.implied.position !== after.position ||
        (refollow && catchUp === null) ||
        wanted.length > 0
      ) {
        refollow = false
        yield* channel.follow(request)
        wantsInFlight = wanted.flatMap((each) =>
          each.recordRefs.map(
            (recordRef) => `${each.space.spaceId}\u0000${recordRef}`,
          ),
        )
        active = {
          connectionId: channel.id,
          exchangeId: request.exchangeId,
          key,
          implied: after,
          acked: true,
          askedAt: yield* Clock.currentTimeMillis,
        }
      } else if (!following.acked) {
        yield* channel.ack(following.exchangeId, following.implied)
        active = {
          ...following,
          acked: true,
          askedAt: yield* Clock.currentTimeMillis,
        }
      }
      const subscription = activeSubscription()
      if (subscription === null) continue
      const sentAt = subscription.askedAt
      const nextPage = Effect.gen(function* () {
        for (;;) {
          const page = yield* Queue.take(channel.pages)
          if (page.exchangeId === subscription.exchangeId) return page
        }
      })
      const scopesWait = Number.isFinite(scopes.changesAt)
        ? Effect.sleep(
            Duration.millis(
              Math.max(0, scopes.changesAt - (yield* Clock.currentTimeMillis)),
            ),
          )
        : Effect.never
      const retryWait =
        waiting.size === 0
          ? passedFloor === null
            ? Effect.never
            : Effect.sleep(
                Duration.millis(
                  Math.max(0, rereadAt - (yield* Clock.currentTimeMillis)),
                ),
              )
          : Effect.raceFirst(
              Queue.take(retryWanted).pipe(
                Effect.andThen(Effect.sleep(FEED_WAITING_SETTLE)),
              ),
              Effect.sleep(
                Duration.millis(
                  Math.max(0, waitingDueAt - (yield* Clock.currentTimeMillis)),
                ),
              ),
            )
      type Woke =
        | { readonly kind: "page"; readonly page: FleetFactSyncFeedResponse }
        | {
            readonly kind: "nudged" | "rescoped" | "closed" | "retry"
          }
      const woke: Woke = yield* Effect.raceFirst(
        nextPage.pipe(Effect.map((page) => ({ kind: "page", page }) as const)),
        Effect.raceFirst(
          Queue.take(nudges).pipe(Effect.as({ kind: "nudged" } as const)),
          Effect.raceFirst(
            Queue.take(rescoped).pipe(Effect.as({ kind: "rescoped" } as const)),
            Effect.raceFirst(
              Deferred.await(channel.closed).pipe(
                Effect.as({ kind: "closed" } as const),
              ),
              Effect.raceFirst(
                scopesWait.pipe(Effect.as({ kind: "rescoped" } as const)),
                retryWait.pipe(Effect.as({ kind: "retry" } as const)),
              ),
            ),
          ),
        ),
      )
      if (woke.kind === "retry") {
        yield* retryWaiting
        yield* rereadPassed
        continue
      }
      if (woke.kind === "nudged") {
        nudgedRound = true
        refollow = true
        continue
      }
      if (woke.kind === "rescoped") {
        scopesRead = null
        if (waiting.size > 0) yield* Queue.offer(retryWanted, true)
        continue
      }
      if (woke.kind !== "page") continue
      for (const key of wantsInFlight) wantsAsked.add(key)
      wantsInFlight = []
      const offer = woke.page.offer
      if (offer !== undefined) {
        const holds = yield* heldOffered(database, offer).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logInfo(
                  "This computer could not look up which offered records it holds; it takes them all.",
                  {
                    peerComputerId: source.peerComputerId,
                    cause: Cause.pretty(cause),
                  },
                ).pipe(Effect.as(Array<number>())),
          ),
        )
        if (active !== null) {
          yield* channel.ack(active.exchangeId, woke.page.cursor, holds)
          active = { ...active, implied: woke.page.cursor, acked: true }
        }
        continue
      }
      const page = woke.page
      pageUnderway = true
      if (active !== null)
        active =
          page.restarted === true
            ? { ...active, acked: false }
            : { ...active, implied: page.cursor, acked: false }
      if (
        active !== null &&
        page.restarted !== true &&
        !page.complete &&
        page.entries.length > 0
      ) {
        yield* channel.ack(active.exchangeId, page.cursor)
        active = { ...active, acked: true }
      }
      const roundNudged = catchUp === null && nudgedRound
      if (catchUp === null) nudgedRound = false
      const answer: FleetFactSyncFeedResponse = woke.page
      if (answer.restarted === true) {
        yield* Effect.logInfo(
          "The computer this feed follows numbers its records differently now, as after a restore; the feed reads them again from the start.",
          { peerComputerId: source.peerComputerId },
        )
        restartFromOrigin([...keyed.keys()])
        live = false
        yield* save
        continue
      }
      const refusedKeys = new Set([
        ...answer.refusedOwners.map((each) => ownerKey(each.owner)),
        ...askedKeys.filter((key) =>
          answer.refused.some(
            (each) =>
              each.space.spaceId === keyed.get(key)?.space?.space.spaceId,
          ),
        ),
      ])
      let withheldMoved = false
      for (const key of askedKeys) {
        if (refusedKeys.has(key)) {
          withheldMoved ||= !withheld.has(key) || state.asked.has(key)
          withheld.add(key)
          state.asked.delete(key)
        } else if (withheld.delete(key)) withheldMoved = true
      }
      if (withheldMoved) {
        headsWanted = true
        yield* save
      }
      for (const refusal of answer.refused) {
        const asked = askedKeys
          .map((key) => keyed.get(key)?.space)
          .find((space) => space?.space.spaceId === refusal.space.spaceId)
        if (
          asked === undefined ||
          refusal.currentPolicyRevision === undefined ||
          refusal.currentPolicyRevision <= asked.expectedPolicyRevision ||
          Option.isNone(policyRefresh)
        )
          continue
        yield* policyRefresh.value
          .refresh({
            pairId: source.pairId,
            owner: asked.owner,
            spaceId: asked.space.spaceId,
            currentPolicyRevision: refusal.currentPolicyRevision,
          })
          .pipe(
            Effect.flatMap((refreshed) =>
              refreshed.status === "refreshed"
                ? Queue.offer(rescoped, true)
                : Effect.void,
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logInfo(
                    "The computer this feed follows holds newer rules for a Space; this computer could not bring them yet and asks again on the next refusal.",
                    {
                      peerComputerId: source.peerComputerId,
                      spaceId: asked.space.spaceId,
                      cause: Cause.pretty(cause),
                    },
                  ),
            ),
            Effect.forkScoped,
          )
      }
      if (askedKeys.length > 0 && refusedKeys.size >= askedKeys.length) {
        if (catchUp !== null) {
          const kept = catchUp.scopes.filter((key) => !refusedKeys.has(key))
          state.catchUp =
            kept.length === 0 ? null : { ...catchUp, scopes: kept }
          yield* save
        }
        yield* Effect.logInfo(
          "The computer this feed follows refuses every scope it was asked for; it serves them once it may.",
          {
            peerComputerId: source.peerComputerId,
            reason:
              answer.refused[0]?.message ??
              answer.refusedOwners[0]?.message ??
              "",
          },
        )
        continue
      }
      const fedSpaces = new Map(
        askedSpaces.flatMap((each) => {
          const fed = scopes.rules.get(each.space.spaceId)
          return fed === undefined ? [] : [[each.space.spaceId, fed] as const]
        }),
      )
      const named = answer.named ?? []
      if (named.length > 0) {
        const took = yield* client
          .admitFedPage({
            pairId: source.pairId,
            owners: askedOwners,
            spaces: fedSpaces,
            entries: named,
          })
          .pipe(
            Effect.map((each) => each.admitted),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logInfo(
                    "Records this computer waited for by name came over a feed but could not be admitted yet; they come again in the feed's order.",
                    {
                      peerComputerId: source.peerComputerId,
                      cause: Cause.pretty(cause),
                    },
                  ).pipe(
                    Effect.as(
                      Array<FleetFactSyncFeedResponse["entries"][number]>(),
                    ),
                  ),
            ),
          )
        yield* Effect.logInfo(
          "Records this computer waited for by name came over a feed.",
          {
            peerComputerId: source.peerComputerId,
            named: named.length,
            admitted: took.length,
          },
        )
        if (took.length > 0) {
          const namedIn = yield* tookRecords({
            admitted: took,
            scopes,
            startedAt: sentAt,
          })
          if (namedIn.size > 0)
            yield* feedRoundEnded(database, {
              startedAt: sentAt,
              ownerAdmitted: [],
              returned: false,
              results: admittedResults({
                admittedIn: namedIn,
                scopes,
                status: "converged",
              }),
            })
        }
      }
      const admission =
        answer.entries.length === 0
          ? {
              held: new Set<string>(),
              streams: Array<FedStreamOutcome>(),
              admitted: [],
              why: new Map<string, string>(),
            }
          : yield* client
              .admitFedPage({
                pairId: source.pairId,
                owners: askedOwners,
                spaces: fedSpaces,
                entries: answer.entries,
              })
              .pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.failCause(cause)
                    : Effect.logInfo(
                        "Records that came over a feed could not be admitted yet.",
                        {
                          peerComputerId: source.peerComputerId,
                          cause: Cause.pretty(cause),
                        },
                      ).pipe(
                        Effect.as({
                          held: new Set<string>(),
                          streams: [],
                          admitted:
                            Array<
                              FleetFactSyncFeedResponse["entries"][number]
                            >(),
                          why: new Map([
                            [
                              "",
                              `Its admission failed: ${Cause.pretty(cause)}`,
                            ],
                          ]),
                        }),
                      ),
                ),
              )
      const held = admission.held
      for (const each of answer.refused)
        if (each.deleted === true)
          yield* heardSpaceDeletedByOwner({
            database,
            spaceId: each.space.spaceId,
            answeringComputerId: source.peerComputerId,
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "A Space owner's computer said a Space was deleted, but this computer could not take it yet; it hears it again on the next follow.",
                { spaceId: each.space.spaceId, cause: Cause.pretty(cause) },
              ),
            ),
          )
      standing.answered({
        streams: admission.streams,
        askedSpaceIds: spaceIds,
        followedSpaceIds: [...scopes.spaces.values()].map(
          (each) => each.space.spaceId,
        ),
        refusedSpaces: answer.refused,
        caughtUp: catchUp === null && answer.complete,
        at: yield* Clock.currentTimeMillis,
      })
      const admittedIn = yield* tookRecords({
        admitted: admission.admitted,
        scopes,
        startedAt: sentAt,
      })
      const advanceTo = (cursor: FleetOwnerCursor) => {
        if (catchUp === null) state.cursor = cursor
        else
          state.catchUp = {
            ...catchUp,
            run: cursor.run,
            position: cursor.position,
          }
      }
      for (const entry of answer.entries)
        if (held.has(entry.envelope.factId))
          waiting.delete(entry.envelope.factId)
      if (waiting.size === 0) waitingFloor = null
      const unadmitted = answer.entries.filter(
        (entry) =>
          !held.has(entry.envelope.factId) &&
          !waiting.has(entry.envelope.factId),
      )
      const firstUnadmitted = unadmitted[0]
      if (firstUnadmitted !== undefined) {
        const heldAt = yield* Clock.currentTimeMillis
        if (waiting.size === 0) {
          waitingFloor = { cursor: state.cursor, catchUp: state.catchUp }
          waitingSince = heldAt
          waitingTries = 0
        }
        const page: WaitingPage = {
          owners: askedOwners,
          spaces: fedSpaces,
          scopes,
        }
        const room = Math.max(0, FEED_WAITING_MOST - waiting.size)
        for (const entry of unadmitted.slice(0, room)) {
          waiting.set(entry.envelope.factId, { entry, page })
          waitingWhy.set(
            entry.envelope.factId,
            admission.why.get(entry.envelope.factId) ??
              admission.why.get("") ??
              "",
          )
        }
        const over = unadmitted.slice(room)
        for (const entry of over) passed.add(entry.envelope.factId)
        if (over.length > 0)
          passedFloor = earlierFloor(passedFloor, waitingFloor)
        if (over.length > 0) headsWanted = true
        if (over.length > 0)
          yield* Effect.logWarning(
            "A feed passed records it could not admit.",
            {
              peerComputerId: source.peerComputerId,
              factId: over[0]?.envelope.factId ?? "",
              passed: over.length,
            },
          )
        waitingDueAt = waitingSince + FEED_WAITING_KEPT_MILLIS
        yield* Effect.logInfo(
          "Records that came over a feed could not be admitted yet; this computer holds them, tries them again when it admits other records or pairs a computer, and takes the records after them meanwhile.",
          {
            peerComputerId: source.peerComputerId,
            factId: firstUnadmitted.envelope.factId,
            position: firstUnadmitted.position,
            recordFamily: firstUnadmitted.envelope.payload.recordFamily,
            reason:
              admission.why.get(firstUnadmitted.envelope.factId) ??
              admission.why.get("") ??
              "",
            reasons: reasonCounts(
              unadmitted.map(
                (entry) =>
                  admission.why.get(entry.envelope.factId) ??
                  admission.why.get("") ??
                  "",
              ),
            ),
            held: waiting.size,
          },
        )
      }
      advanceTo(answer.cursor)
      const reachedUntil =
        catchUp !== null &&
        answer.ahead !== true &&
        answer.cursor.run === catchUp.untilRun &&
        answer.cursor.position >= catchUp.untilPosition
      if (catchUp !== null && (answer.complete || reachedUntil)) {
        for (const key of catchUp.scopes)
          if (!withheld.has(key)) state.asked.add(key)
        state.catchUp = null
        yield* Effect.logInfo(
          "A feed caught up the earlier records of the scopes it now follows.",
          {
            peerComputerId: source.peerComputerId,
            scopes: catchUp.scopes.length,
          },
        )
      }
      if (answer.entries.length > 0 || catchUp !== null || !live) yield* save
      if (catchUp === null && answer.complete) {
        if (!live) {
          live = true
          for (const spaceId of spaceIds)
            yield* askContent(spaceId, scopes, null)
          if (headsAfter === null) headsAfter = answer.cursor
          else headsWanted = true
        }
        yield* caughtUp({
          answer,
          spaceIds,
          scopes,
          sentAt,
          nudgedRound: roundNudged,
          admittedIn,
        })
      } else if (admission.admitted.length > 0)
        yield* feedRoundEnded(database, {
          startedAt: sentAt,
          ownerAdmitted: [],
          returned: false,
          results: admittedResults({ admittedIn, scopes, status: "lagging" }),
        })
    }
  })

type WantedFeed = {
  readonly pairId: string
  readonly personId: string
  readonly peerComputerId: string
  readonly standIn: boolean
}

const keepFeedSocket = (pairId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const pairings = yield* OuterComputerPairingRepository
    const local = yield* (yield* LocalComputerIdentity).current()
    const announced = yield* feedConnectionAnnounced(database)
    const changes = yield* PubSub.subscribe(yield* openFleetChanges(database))
    let failures = 0
    let refusedThere = false
    const afterUnreadable = feedSocketWaitsUntil(database, pairId).pipe(
      Effect.flatMap((until) =>
        Option.isNone(until)
          ? Effect.void
          : Clock.currentTimeMillis.pipe(
              Effect.flatMap((now) =>
                Effect.sleep(Duration.millis(until.value - now)),
              ),
            ),
      ),
    )
    for (;;) {
      const held = yield* liveFeedConnection(database, pairId)
      if (Option.isSome(held)) {
        failures = 0
        refusedThere = (yield* Deferred.await(held.value.closed)) === "refused"
        yield* afterUnreadable
        continue
      }
      const pair = yield* pairings.getPairedComputerByPairId(pairId)
      if (pair === null || pair.status !== "active" || pair.revokedAt !== null)
        return
      if ((yield* refusedPerson(pair.personId)) !== null) {
        yield* PubSub.take(changes).pipe(
          Effect.repeat({
            until: (change) =>
              change === "member-access" || change === "paired",
          }),
        )
        continue
      }
      if (refusedThere) refusedThere = false
      else if (local.computerId > pair.peer.computerId && failures === 0) {
        yield* PubSub.take(announced).pipe(
          Effect.repeat({ until: (each) => each === pairId }),
          Effect.timeoutOption(FEED_KEEPER_DIALS_WITHIN),
        )
        if (Option.isSome(yield* liveFeedConnection(database, pairId))) continue
      }
      const reached = yield* Effect.scoped(
        dialFeedSocket({ pair, local: local.computerId }).pipe(
          Effect.tap((connection) =>
            Effect.sync(() => {
              failures = 0
            }).pipe(Effect.andThen(Deferred.await(connection.closed))),
          ),
          Effect.result,
        ),
      )
      if (Result.isSuccess(reached)) {
        yield* afterUnreadable
        continue
      }
      if (Option.isSome(yield* liveFeedConnection(database, pairId))) continue
      const askedToWait =
        reached.failure instanceof FeedSocketUnavailable
          ? reached.failure.waitMillis
          : undefined
      if (askedToWait !== undefined) {
        yield* Effect.logInfo(
          "A paired computer asked this computer to wait before it opens a new feed socket, after a frame on the last one could not be read; it waits that long and does not count the computer unreachable.",
          { pairId, waitMillis: askedToWait },
        )
        yield* Effect.sleep(Duration.millis(askedToWait))
        continue
      }
      const wait =
        FEED_RECONNECT_MILLIS[
          Math.min(failures, FEED_RECONNECT_MILLIS.length - 1)
        ] ?? 3_000
      failures += 1
      yield* unreachedOnDial(database, {
        pairId,
        peerComputerId: pair.peer.computerId,
      })
      yield* (failures === FEED_STUCK_TRIES ? Effect.logInfo : Effect.logDebug)(
        "A socket to a paired computer could not be opened; it tries again.",
        { pairId, failures, reason: reached.failure.message },
      )
      yield* Effect.raceFirst(
        Effect.sleep(Duration.millis(wait)),
        Effect.raceFirst(
          PubSub.take(announced).pipe(
            Effect.repeat({ until: (each) => each === pairId }),
          ),
          PubSub.take(changes).pipe(
            Effect.repeat({
              until: (change) =>
                change === "paired" ||
                change === "reachability" ||
                change === "pull",
            }),
          ),
        ).pipe(Effect.andThen(Effect.sleep(FEED_NUDGED_RECONNECT))),
      )
    }
  }).pipe(Effect.scoped)

const wantedFeeds = Effect.gen(function* () {
  const pairings = yield* OuterComputerPairingRepository
  const availability = yield* ComputerAvailability
  const local = yield* (yield* LocalComputerIdentity).current()
  const database = yield* SqliteGatewayDatabase
  const followedBack = yield* followedAsStandIn(database)
  const untaken = yield* recordsUntakenBy(database)
  const facts = yield* FleetFactRepository
  const authorHere = (personId: string, computerId: string) =>
    facts
      .resolveCurrentCertifiedComputerAuthor({
        context: personRef(personId),
        computer: { computerId },
      })
      .pipe(
        Effect.as(true),
        Effect.catch((cause) =>
          Effect.succeed(cause.code !== "projection_missing"),
        ),
      )
  const pairs = (yield* pairings.listActivePairedComputers()).filter(
    (pair) =>
      pair.status === "active" &&
      pair.revokedAt === null &&
      pair.peer.computerId !== local.computerId,
  )
  const wanted = new Map<string, WantedFeed>()
  const standInFor = new Map<string, string | null>()
  let dueInMillis = Number.POSITIVE_INFINITY
  let awaitingAuthors = false
  for (const pair of pairs) {
    const decision = yield* leadDecisionForPerson(pair.personId)
    let standIn = false
    if (
      decision.kind === "follower" &&
      decision.lead !== pair.peer.computerId
    ) {
      if (!standInFor.has(pair.personId)) {
        const leadPair = pairs.find(
          (each) =>
            each.personId === pair.personId &&
            each.peer.computerId === decision.lead,
        )
        const pairedFor =
          leadPair === undefined
            ? Number.POSITIVE_INFINITY
            : (yield* Clock.currentTimeMillis) - Date.parse(leadPair.createdAt)
        const silent = Math.min(
          yield* availability.silentOnSocketFor(decision.lead),
          Number.isNaN(pairedFor) ? Number.POSITIVE_INFINITY : pairedFor,
        )
        if (silent < FEED_LEAD_SILENT_MILLIS && !untaken.has(decision.lead)) {
          standInFor.set(pair.personId, null)
          dueInMillis = Math.min(
            dueInMillis,
            FEED_LEAD_SILENT_MILLIS - silent + 250,
          )
        } else {
          const candidates = decision.standing.ranked.filter(
            (computerId) =>
              computerId !== decision.lead &&
              computerId !== local.computerId &&
              pairs.some(
                (each) =>
                  each.personId === pair.personId &&
                  each.peer.computerId === computerId,
              ),
          )
          const reachable = yield* availability.reachable(candidates)
          standInFor.set(
            pair.personId,
            candidates.find((computerId) => reachable.has(computerId)) ?? null,
          )
        }
      }
      standIn = standInFor.get(pair.personId) === pair.peer.computerId
      if (!standIn && !followedBack.has(pair.pairId)) {
        if (yield* authorHere(pair.personId, pair.peer.computerId)) continue
        awaitingAuthors = true
      }
    }
    wanted.set(pair.pairId, {
      pairId: pair.pairId,
      personId: pair.personId,
      peerComputerId: pair.peer.computerId,
      standIn,
    })
  }
  return {
    wanted,
    sockets: new Set(pairs.map((pair) => pair.pairId)),
    standInFor,
    dueInMillis,
    awaitingAuthors,
  }
})

export function startFleetFeeds() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* carryMemberRefusals()
    const running = new Map<
      string,
      {
        readonly fiber: Fiber.Fiber<unknown, unknown>
        readonly standIn: Ref.Ref<boolean>
        readonly poked: Queue.Queue<true>
      }
    >()
    const standInsTold = new Map<string, string | null>()
    const keeping = new Map<string, Fiber.Fiber<unknown, unknown>>()
    const stopped = yield* Queue.sliding<true>(1)
    const scope = yield* Effect.scope
    const supervise = Effect.gen(function* () {
      const { wanted, sockets, standInFor, dueInMillis, awaitingAuthors } =
        yield* wantedFeeds
      for (const [pairId, fiber] of keeping)
        if (!sockets.has(pairId) || fiber.pollUnsafe() !== undefined) {
          keeping.delete(pairId)
          yield* Fiber.interrupt(fiber)
        }
      for (const pairId of sockets)
        if (!keeping.has(pairId))
          keeping.set(
            pairId,
            yield* keepFeedSocket(pairId).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning(
                      "A socket kept to a paired computer stopped; it opens again after a pause.",
                      Cause.squash(cause),
                    ).pipe(
                      Effect.andThen(
                        Effect.sleep(
                          Duration.millis(FEED_SUPERVISE_FAILED_MILLIS),
                        ),
                      ),
                      Effect.andThen(Queue.offer(stopped, true)),
                    ),
              ),
              Effect.forkIn(scope),
            ),
          )
      for (const [personId, computerId] of standInFor) {
        const told = standInsTold.get(personId) ?? null
        if (told === computerId) continue
        standInsTold.set(personId, computerId)
        yield* computerId === null
          ? Effect.logInfo(
              "This computer takes the person's records from their lead computer again.",
              { personId, from: told },
            )
          : Effect.logInfo(
              "The computer leading the person's computers is silent; this computer takes their records from the next computer it reaches until it hears the lead again.",
              { personId, from: computerId },
            )
      }
      for (const [pairId, known] of running)
        if (!wanted.has(pairId)) {
          running.delete(pairId)
          yield* Fiber.interrupt(known.fiber)
        }
      const followedNow = new Set(
        [...wanted.values()].map((source) => source.peerComputerId),
      )
      const followedBefore = followedDirectly.get(database.db)
      followedDirectly.set(database.db, followedNow)
      if (
        followedBefore !== undefined &&
        (followedBefore.size !== followedNow.size ||
          [...followedNow].some(
            (computerId) => !followedBefore.has(computerId),
          ))
      )
        for (const known of running.values())
          yield* Queue.offer(known.poked, true)
      for (const [pairId, source] of wanted) {
        const known = running.get(pairId)
        if (known !== undefined && known.fiber.pollUnsafe() === undefined) {
          if ((yield* Ref.get(known.standIn)) !== source.standIn) {
            yield* Ref.set(known.standIn, source.standIn)
            yield* Queue.offer(known.poked, true)
          }
          continue
        }
        const standIn = yield* Ref.make(source.standIn)
        const poked = yield* Queue.sliding<true>(1)
        running.set(pairId, {
          standIn,
          poked,
          fiber: yield* followFeed({
            pairId: source.pairId,
            personId: source.personId,
            peerComputerId: source.peerComputerId,
            standIn,
            poked,
          }).pipe(
            Effect.scoped,
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "A feed stopped; it starts again after a pause.",
                    Cause.squash(cause),
                  ).pipe(
                    Effect.andThen(
                      Effect.sleep(
                        Duration.millis(FEED_SUPERVISE_FAILED_MILLIS),
                      ),
                    ),
                  ),
            ),
            Effect.ensuring(Queue.offer(stopped, true)),
            Effect.forkIn(scope),
          ),
        })
      }
      return { dueInMillis, awaitingAuthors }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "This computer could not work out which computers to follow.",
              Cause.squash(cause),
            ).pipe(
              Effect.as({
                dueInMillis: FEED_SUPERVISE_FAILED_MILLIS,
                awaitingAuthors: false,
              }),
            ),
      ),
    )
    const sockets = yield* feedConnectionAnnounced(database)
    const changes = yield* PubSub.subscribe(yield* openFleetChanges(database))
    const changed = Effect.raceFirst(
      Effect.raceFirst(
        PubSub.take(sockets).pipe(Effect.asVoid),
        Queue.take(stopped).pipe(Effect.asVoid),
      ),
      PubSub.take(changes).pipe(
        Effect.repeat({
          until: (change) =>
            change === "lead" ||
            change === "paired" ||
            change === "reachability",
        }),
        Effect.asVoid,
      ),
    )
    const admitted = yield* PubSub.subscribe(
      yield* factScopesAdmittedHubOf(database),
    )
    const ownerRecordAdmitted = PubSub.take(admitted).pipe(
      Effect.repeat({ until: (change) => change.scopeKind === "context" }),
      Effect.asVoid,
    )
    yield* supervise.pipe(
      Effect.flatMap(({ dueInMillis, awaitingAuthors }) =>
        Effect.raceFirst(
          Number.isFinite(dueInMillis)
            ? Effect.sleep(Duration.millis(dueInMillis))
            : Effect.never,
          (awaitingAuthors
            ? Effect.raceFirst(changed, ownerRecordAdmitted)
            : changed
          ).pipe(Effect.andThen(Effect.sleep(FEED_SUPERVISE_SETTLE))),
        ),
      ),
      Effect.forever,
      withoutExchangeOnUpdateProbation("Fleet feeds"),
      Effect.forkScoped,
    )
  })
}
