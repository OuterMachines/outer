import { leadGrantedOfflineAccess } from "#outer/lead/offline-grants"
import { watchTableWrites } from "#outer/database/table-writes"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  LEAD_HANDOFF_KEY,
  LeadFeedEntrySchema,
  LeadHandoffSchema,
  LeadOwnerSchema,
  leadOwnerId,
  type LeadCursor,
  type LeadFeedEntry,
  type LeadHandoff,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import {
  LEAD_WATCH_DEFAULT_RECENT_TASKS,
  LEAD_WATCH_INLINE_CONTENT_BYTES,
  type LeadWatch,
} from "@outer/gate/contracts/lead-verbs"
import type {
  LeadConnectionState,
  LeadConnectionView,
} from "@outer/gate/contracts/lead-connection"
import {
  LEAD_CONNECTION_CLOSE,
  LEAD_CONNECTION_SILENT_AFTER_MILLIS,
} from "@outer/gate/contracts/lead-connection"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Layer,
  Option,
  PubSub,
  Queue,
  Schedule,
  Schema,
  type Scope,
  Semaphore,
} from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { SubstrateLeaseService } from "@outer/gate/substrate"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import {
  readReplacedComputer,
  readRestoreHandovers,
} from "#outer/database/substrate-restore-admission"
import {
  asReadOnlySqliteWork,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { and, asc, count, eq, gt, gte, inArray, lte, sql } from "drizzle-orm"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OwnOuterUpdater } from "#outer/fleet/own-outer-updater"
import {
  type FleetComputers,
  FleetMembership,
} from "#outer/computers/fleet-membership"
import { computerRemovedHere } from "#outer/computers/computer-journal"
import { RemovedByLead } from "#outer/computers/removed-by-lead"
import { recordsChangedHubOf } from "#outer/journal/records-admitted"
import { queueCheckpoint } from "#outer/lead/task-checkpoint-store"
import { leadLevelsOf } from "#outer/lead/lead-levels"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { rankComputers } from "#outer/fleet/computer-lead-rank"
import { LeadChannels } from "#outer/lead/lead-channels"
import { LeadChannelEndpoint } from "#outer/lead/lead-channel-end"
import { openTasksWhole } from "#outer/lead/task-heads"
import { stageHistory } from "#outer/lead/lead-history-transfer"
import { catchUpHistoryFromPeers } from "#outer/lead/lead-history-catchup"
import {
  pullTaskFromBackfill,
  runOwnerBackfill,
} from "#outer/lead/lead-backfill-runner"
import {
  registerOnDemandTaskPull,
  rememberInlineContents,
  setConnectionFollowingUnsynced,
} from "#outer/lead/lead-sync-signals"
import {
  goingComputers,
  writeStatusForNewOwner,
} from "#outer/lead/computer-status-object"
import { restateConnectionsForTerm } from "#outer/lead/term-statements"
import {
  displacedLeads,
  displacedTermsUnread,
  displacesHeard,
  type DisplacedTerms,
} from "#outer/lead/displaced-leads"
import {
  chooseLead,
  LEAD_UNHEARD_GRACE_MILLIS,
  rankIn,
  surveyLeads,
  tellDisplaced,
} from "#outer/lead/lead-finding"
import type { LeadLink, LeadWatchEvent } from "#outer/lead/lead-connection-dial"
import { runLeadRecordIntake } from "#outer/lead/lead-record-intake"
import {
  announceLeadLinked,
  intakeBehind,
  setIntakeLookedThrough,
} from "#outer/lead/lead-intake-signals"
import { catchUpUsage } from "#outer/lead/usage-catch-up"
import {
  LeadRecordSender,
  runLeadRecordSender,
  settleLeadRecordAnswers,
} from "#outer/lead/lead-record-sender"
import { LeadClients } from "#outer/lead/lead-client"
import { LeadReplica } from "#outer/lead/lead-replica"
import type { ComputerServiceName } from "@outer/gate/contracts/lead-computer-services"
import { LEAD_ADMISSION_KIND } from "@outer/gate/contracts/lead-clear"
import { Lead } from "#outer/lead/lead-service"
import { LeadContent } from "#outer/lead/lead-content"
import {
  putContentTheLeadLacks,
  replayTail,
  type ReplayedRecordOutcome,
} from "#outer/lead/tail-replay"
import {
  type LeadPresenceChange,
  LeadRole,
  type LeadRoleApi,
} from "#outer/lead/lead-ports"
import {
  outerLeadWriteOutbox,
  outerRecords,
  RECORD_PENDING_POSITION,
  recordReceiptAbsent,
} from "#outer/lead/records-schema"
import { outerLeadFeed } from "#outer/lead/lead-schema"
import { leadOwnerOfId } from "#outer/lead/lead-owner-of-id"
import { OuterUsersRepository } from "#outer/users/repository"

const DECIDE_EVERY = Duration.seconds(10)
const SLEEP_HOLD_MILLIS = 10_000
const HOLD_POLL_MILLIS = 250
const LEVEL_POLL_MILLIS = 100
const AUTHOR_KNOWN_EVERY = Duration.millis(250)
const AUTHOR_KNOWN_TRIES = 40
const AUTHOR_WAIT_EVERY = Duration.seconds(5)
const BACKOFF_MILLIS = [250, 500, 1_000, 2_000, 5_000]
const SETTLE_WITHIN = Duration.seconds(8)
const PERSON_REACHES_WITHIN = Duration.seconds(4)
const PROBE_WITHIN_MILLIS = 1_000
const LEAD_STALE_AFTER_MILLIS = LEAD_CONNECTION_SILENT_AFTER_MILLIS
const LAST_ROUND_WITHIN = Duration.seconds(2)
const LOOKS_UP_EVERY = Duration.seconds(2)
const GOING_LOOKS_UP_EVERY_MILLIS = 10_000
const STORE_LOOK_WAITS = Duration.seconds(1)
const STORE_LOOK_LATE_MILLIS = 1_000
const PAUSE_TICK = Duration.seconds(1)
const STORE_STUCK_AFTER_MILLIS = 20_000
const STORE_LOOKS_AGAIN_MILLIS = 2_000
const STORE_WATCH_EVERY = Duration.seconds(2)
export const LEAD_MOVE_WITHIN_MILLIS = 3_000
const MOVE_WITHIN_MILLIS = LEAD_MOVE_WITHIN_MILLIS
const MOVE_OVERSHOT_MILLIS = 5_000
const TAIL_ROUNDS = 4
const TAIL_MOST_ROUNDS = 12
const TAIL_SWITCH_ENTRIES = 64
const TICK_WHILE_PASSING_EVERY = Duration.seconds(1)
const PASS_AGAIN_AFTER = Duration.seconds(1)
const HANDED_TO_TAKES_WITHIN = Duration.millis(LEAD_MOVE_WITHIN_MILLIS - 500)
const TAKEN_LOOKED_AT_EVERY = Duration.millis(25)
const ASLEEP_AT_MOST_MILLIS = 30_000
const PERSON_SURVEY_FRESH_MILLIS = 6_000
const MOVE_DIAL_LEAST_MILLIS = 250
const MOVE_DIAL_EVERY_MILLIS = 25
const EXPECT_WITHIN = 5_000
const PLANNED_RESTATE_AFTER = Duration.seconds(10)
const PROVISIONAL_LOOKS_EVERY = Duration.millis(1_500)
const FILL_ENTRIES_BEFORE_TERM = 512
const RECONNECT_EVERY_MILLIS = 500
const DISPLACED_TOLD_EVERY_MILLIS = 10_000
const DISPLACED_IGNORED_EVERY_MILLIS = 60_000
const DISPLACED_IGNORED_MOST_MILLIS = 600_000
const DISPLACED_HOLD_LOOKS_EVERY_MILLIS = 5_000
const DISPLACED_TOLD_REDIRECTS = 3

type Standing = {
  state: LeadConnectionState
  lead: string | null
  since: number
  link: LeadLink | null
  resumedFrom: number | null
  received: number
  caughtUp: boolean
  lastSyncedAt?: number
  message: string | undefined
  heardAt: number
  personWaits: boolean
  manualTakeOver: boolean
  autoTakeOverAt: number | null
  incompatible: boolean
  removedHere: boolean
  movingTo: string | null
  movingSince: number
  movingAt: number | null
  expect: string | null
  expectSince: number
  surveyedAt: number
  surveyFoundLead: boolean
  surveyAnswered: ReadonlyArray<string>
  surveyCannotLead: ReadonlyArray<string>
  storeStuck: boolean
  tickedAt: number
  provisionalUntil: number
  provisionalAlone: boolean
  heardAnyPeer: boolean
  startedAlone: boolean
  yieldingTo: string | null
  successorHolds: boolean
  switching: boolean
  contentFilledFor: string | null
  handedTo: string | null
  handedAt: number
  declinedFrom: string | null
  noLead: boolean
  displacedBy: string | null
  displacedHeardAt: number
}

type LeadReached = "reached" | "no_lead" | "not_yet"

type LeadTakeOverOutcome =
  | { readonly outcome: "leading" }
  | { readonly outcome: "following"; readonly lead: string | null }
  | { readonly outcome: "refused"; readonly message: string }

export type LeadLinkLost = {
  readonly owner: LeadOwner
  readonly lead: string
  readonly why: string
}

type LeadStandingChange = {
  readonly owner: LeadOwner
  readonly state: LeadConnectionState
  readonly lead: string | null
}

type Serving = {
  readonly confirmed: Set<ComputerServiceName>
  readonly owner: LeadOwner
  readonly computer: string
  readonly since: number
  readonly close: Effect.Effect<void>
}

type Sleeping = { since: number | null }

type LeadConnectionsApi = LeadRoleApi<Standing> & {
  readonly confirmPeerService: <E, R>(
    owner: LeadOwner,
    computer: string,
    service: ComputerServiceName,
    probe: Effect.Effect<void, E, R>,
  ) => Effect.Effect<void, E, R>
  readonly leads: (owner: LeadOwner) => Effect.Effect<boolean>
  readonly linkOf: (owner: LeadOwner) => Effect.Effect<Option.Option<LeadLink>>
  readonly followed: (owner: LeadOwner) => Effect.Effect<string | null>
  readonly aloneSinceStart: (owner: LeadOwner) => Effect.Effect<boolean>
  readonly yielding: (owner: LeadOwner) => Effect.Effect<string | null>
  readonly movingOn: (owner: LeadOwner) => Effect.Effect<boolean>
  readonly view: (owner: LeadOwner) => Effect.Effect<LeadConnectionView>
  readonly stand: (
    owner: LeadOwner,
    change: Partial<Standing>,
  ) => Effect.Effect<void>
  readonly wake: Effect.Effect<void>
  readonly woken: Effect.Effect<void>
  readonly leadNow: (owner: LeadOwner) => Effect.Effect<void>
  readonly takeOver: (owner: LeadOwner) => Effect.Effect<LeadTakeOverOutcome>
  readonly sleep: Effect.Effect<void>
  readonly wakeUp: Effect.Effect<void>
  readonly pausedFor: (gapMs: number) => Effect.Effect<void>
  readonly leadAnswers: (owner: LeadOwner) => Effect.Effect<void>
  readonly wokenFor: (owner: LeadOwner) => Effect.Effect<void>
  readonly holdForSleep: Effect.Effect<void>
  readonly endHold: Effect.Effect<void>
  readonly heldUntil: Effect.Effect<number>
  readonly joined: (owner: LeadOwner) => Effect.Effect<void>
  readonly settled: (owner: LeadOwner) => Effect.Effect<void>
  readonly leadingOwners: Effect.Effect<ReadonlyArray<LeadOwner>>
  readonly reached: (owner: LeadOwner) => Effect.Effect<void>
  readonly following: (owner: LeadOwner, lead: string) => Effect.Effect<void>
  readonly presentLevel: (owner: LeadOwner) => Effect.Effect<
    ReadonlyArray<{
      readonly computer: string
      readonly revision: number
      readonly since: number
    }>
  >
  readonly leadWithin: (
    owner: LeadOwner,
    within: Duration.Duration,
  ) => Effect.Effect<LeadReached>
  readonly isLevel: (owner: LeadOwner) => Effect.Effect<boolean>
  readonly levelled: Effect.Effect<
    PubSub.Subscription<string>,
    never,
    Scope.Scope
  >
  readonly startedLeading: Effect.Effect<
    PubSub.Subscription<string>,
    never,
    Scope.Scope
  >
  readonly linkLost: Effect.Effect<
    PubSub.Subscription<LeadLinkLost>,
    never,
    Scope.Scope
  >
  readonly losses: (owner: LeadOwner, lead: string) => Effect.Effect<number>
  readonly linkedTo: (owner: LeadOwner) => Effect.Effect<string | undefined>
  readonly heldLink: (
    owner: LeadOwner,
  ) => Effect.Effect<Option.Option<HeldLeadLink>, never, Scope.Scope>
  readonly standings: Effect.Effect<
    PubSub.Subscription<LeadStandingChange>,
    never,
    Scope.Scope
  >
  readonly standingsNow: Effect.Effect<ReadonlyArray<LeadStandingChange>>
}

type HeldLeadLink = {
  readonly lead: string
  readonly lost: Effect.Effect<LeadLinkLost>
}

export class LeadConnections extends Context.Service<
  LeadConnections,
  LeadConnectionsApi
>()("@outer/distro/LeadConnections") {}

class LeadLinkControl extends Context.Service<
  LeadLinkControl,
  {
    readonly linkEnded: (owner: LeadOwner, why: string) => Effect.Effect<void>
    readonly lose: (
      owner: LeadOwner,
      lead: string,
      why: string,
    ) => Effect.Effect<void>
  }
>()("@outer/distro/LeadLinkControl") {}

const zero: LeadCursor = { revision: 0, term: null, chain: null }

const sharedWithLead = (owner: LeadOwner, link: LeadLink) =>
  Effect.gen(function* () {
    const { shared, term } = link.welcome
    if (term.from <= shared.revision || term.fromChain === null) return shared
    const here = yield* (yield* LeadReplica)
      .cursorAt(owner, term.from)
      .pipe(Effect.option)
    return Option.isSome(here) &&
      here.value.revision === term.from &&
      here.value.chain === term.fromChain
      ? here.value
      : shared
  })

export const leadConnectionsLayer = Layer.effectContext(
  Effect.gen(function* () {
    const replica = yield* LeadReplica
    const identity = yield* LocalComputerIdentity
    const pairings = yield* OuterComputerPairingRepository
    const database = yield* SqliteGatewayDatabase
    const levelsHere = leadLevelsOf(database)
    const standings = new Map<string, Standing>()
    const ownersOf = new Map<string, LeadOwner>()
    const channels = yield* Effect.serviceOption(LeadChannels)
    const standingChanges = yield* PubSub.unbounded<LeadStandingChange>()
    const hold = { until: 0 }
    const servingNow = new Map<string, Map<symbol, Serving>>()
    const changes = yield* PubSub.unbounded<LeadPresenceChange>()
    const presentOf = (id: string) => {
      const since = new Map<string, number>()
      for (const serving of servingNow.get(id)?.values() ?? []) {
        const known = since.get(serving.computer)
        if (known === undefined || serving.since < known)
          since.set(serving.computer, serving.since)
      }
      return [...since]
        .map(([computer, at]) => ({
          computer,
          since: new Date(at).toISOString(),
        }))
        .toSorted((left, right) =>
          compareCanonicalText(left.computer, right.computer),
        )
    }
    const levelAt = new Map<string, Map<string, number>>()
    const sleeping: Sleeping = { since: null }
    const asleepNow = Effect.map(
      Clock.currentTimeMillis,
      (now) =>
        sleeping.since !== null && now - sleeping.since < ASLEEP_AT_MOST_MILLIS,
    )
    const holds = (id: string, computer: string) =>
      [...(servingNow.get(id)?.values() ?? [])].some(
        (serving) => serving.computer === computer,
      )
    const told = new Set<string>()
    const toldKey = (id: string, computer: string) => `${id}\u0000${computer}`
    const changed = (
      serving: Pick<Serving, "owner" | "computer">,
      change: LeadPresenceChange["change"],
      at: number,
    ) =>
      PubSub.publish(changes, {
        owner: serving.owner,
        computer: serving.computer,
        change,
        at: new Date(at).toISOString(),
        ...(change === "ended" &&
        told.delete(toldKey(leadOwnerId(serving.owner), serving.computer))
          ? { removedTold: true as const }
          : {}),
      }).pipe(Effect.asVoid)
    const startedAt = yield* Clock.currentTimeMillis
    const wakes = yield* Queue.sliding<void>(1)
    const ownerWakes = new Map<string, Queue.Queue<void>>()
    const ownerWake = (owner: LeadOwner) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        const known = ownerWakes.get(id)
        if (known !== undefined) return known
        const made = yield* Queue.sliding<void>(1)
        ownerWakes.set(id, made)
        return made
      })
    const levels = yield* PubSub.unbounded<string>()
    const connectionChanges = yield* PubSub.unbounded<string>()
    const becameLevel = yield* PubSub.unbounded<string>()
    const beganLeading = yield* PubSub.unbounded<string>()
    const isLevel = (standing: Standing) =>
      standing.state === "leading" ||
      (standing.state === "following" && standing.caughtUp)
    const lostLinks = yield* PubSub.unbounded<LeadLinkLost>()
    const linked = new Map<string, string>()
    const lossCounts = new Map<string, number>()
    const lossKey = (owner: LeadOwner, lead: string) =>
      JSON.stringify([leadOwnerId(owner), lead])
    const selfId = identity.current().pipe(
      Effect.option,
      Effect.map((current) => Option.getOrUndefined(current)?.computerId),
    )
    const ending = new Map<
      string,
      { readonly lead: string; readonly why: string }
    >()
    const reconnecting = yield* Effect.scope
    const lose = (owner: LeadOwner, lead: string, why: string) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        if (linked.get(id) !== lead) return
        linked.delete(id)
        ending.delete(id)
        const key = lossKey(owner, lead)
        lossCounts.set(key, (lossCounts.get(key) ?? 0) + 1)
        yield* Effect.logInfo("This computer lost its link to its lead.", {
          owner: id,
          lead,
          why,
        })
        yield* PubSub.publish(lostLinks, { owner, lead, why })
      })
    const linkEnded = (owner: LeadOwner, why: string) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        const lead = linked.get(id)
        if (lead === undefined || ending.get(id)?.lead === lead) return
        const ended = { lead, why }
        ending.set(id, ended)
        yield* Effect.sleep(
          Duration.millis(LEAD_CONNECTION_SILENT_AFTER_MILLIS),
        ).pipe(
          Effect.andThen(
            Effect.suspend(() =>
              ending.get(id) === ended
                ? lose(
                    owner,
                    lead,
                    `no reconnect to ${lead} succeeded within ${LEAD_CONNECTION_SILENT_AFTER_MILLIS / 1000} s of the link ending: ${why}`,
                  )
                : Effect.void,
            ),
          ),
          Effect.forkIn(reconnecting),
        )
      })
    const firstStanding = (owner: LeadOwner) =>
      Effect.gen(function* () {
        if (owner.kind !== "context_identity")
          return { state: "leading" as const, lead: null }
        const pairs = yield* pairings
          .listActivePairedComputers({ personId: owner.contextIdentityId })
          .pipe(Effect.orElseSucceed(() => []))
        if (pairs.length > 0) return { state: "undecided" as const, lead: null }
        const ledOnlyBySelf = yield* Effect.gen(function* () {
          const self = (yield* identity.current()).computerId
          const held = yield* replica.held(owner)
          return held.term === null || held.term.lead === self
        }).pipe(Effect.orElseSucceed(() => true))
        return ledOnlyBySelf
          ? { state: "leading" as const, lead: null }
          : { state: "undecided" as const, lead: null }
      })
    const standingOf = (owner: LeadOwner) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        const known = standings.get(id)
        if (known !== undefined) return known
        const first = yield* firstStanding(owner)
        const raced = standings.get(id)
        if (raced !== undefined) return raced
        ownersOf.set(id, owner)
        const made: Standing = {
          state: first.state,
          lead: first.lead,
          since: startedAt,
          link: null,
          resumedFrom: null,
          received: 0,
          caughtUp: first.state === "leading",
          message: undefined,
          heardAt: startedAt,
          personWaits: false,
          manualTakeOver: false,
          autoTakeOverAt: null,
          incompatible: false,
          removedHere: false,
          movingTo: null,
          movingSince: 0,
          movingAt: null,
          expect: null,
          expectSince: 0,
          surveyedAt: 0,
          surveyFoundLead: true,
          surveyAnswered: [],
          surveyCannotLead: [],
          storeStuck: false,
          tickedAt: startedAt,
          provisionalUntil: 0,
          provisionalAlone: false,
          heardAnyPeer: false,
          startedAlone: false,
          yieldingTo: null,
          successorHolds: false,
          switching: false,
          contentFilledFor: null,
          handedTo: null,
          handedAt: 0,
          declinedFrom: null,
          noLead: false,
          displacedBy: null,
          displacedHeardAt: 0,
        }
        standings.set(id, made)
        if (made.state === "leading")
          yield* logAccepting(owner, made, acceptingOf(made, startedAt))
        return made
      })
    const stand = (owner: LeadOwner, change: Partial<Standing>) =>
      Effect.gen(function* () {
        const standing = yield* standingOf(owner)
        const now = yield* Clock.currentTimeMillis
        if (
          standing.state === "leading" &&
          change.state !== undefined &&
          change.state !== "leading"
        ) {
          const closing = [
            ...(servingNow.get(leadOwnerId(owner))?.values() ?? []),
          ]
          if (closing.length > 0)
            yield* Effect.logInfo(
              "This computer no longer leads an owner; the connections it served end.",
              { owner: leadOwnerId(owner), connections: closing.length },
            )
          yield* Effect.forEach(closing, (serving) => serving.close, {
            discard: true,
          })
          if (Option.isSome(channels))
            yield* channels.value.stoppedLeading(owner)
        }
        const moved =
          (change.state !== undefined && change.state !== standing.state) ||
          (change.lead !== undefined && change.lead !== standing.lead)
        const takeOverViewChanged =
          (change.autoTakeOverAt !== undefined &&
            change.autoTakeOverAt !== standing.autoTakeOverAt) ||
          (change.incompatible !== undefined &&
            change.incompatible !== standing.incompatible) ||
          (change.removedHere !== undefined &&
            change.removedHere !== standing.removedHere)
        const returnedToLeading =
          standing.state === "leading" &&
          standing.movingTo !== null &&
          change.movingTo === null &&
          (change.state === undefined || change.state === "leading")
        if (moved) standing.since = now
        const wasLevel = isLevel(standing)
        const wasAccepting = acceptingOf(standing, now)
        const wasProvisionalUntil = standing.provisionalUntil
        const wasLeading = standing.state === "leading"
        if (change.state !== undefined && change.noLead === undefined)
          standing.noLead = false
        if (change.state === "leading" || change.state === "following") {
          standing.autoTakeOverAt = null
          standing.incompatible = false
          standing.removedHere = false
          standing.manualTakeOver = false
        }
        if (
          change.state === "following" ||
          (change.surveyAnswered !== undefined &&
            change.surveyAnswered.length > 0)
        )
          standing.heardAnyPeer = true
        if (change.state !== undefined && change.state !== "leading") {
          standing.provisionalAlone = false
          standing.provisionalUntil = 0
          standing.startedAlone = false
          standing.yieldingTo = null
        }
        if (change.provisionalAlone === false) standing.startedAlone = false
        Object.assign(standing, change)
        if (
          standing.state === "following" &&
          standing.caughtUp &&
          (change.caughtUp === true || change.received !== undefined)
        )
          standing.lastSyncedAt = now
        levelsHere.set(leadOwnerId(owner), isLevel(standing))
        if (!wasLeading && standing.state === "leading")
          yield* PubSub.publish(beganLeading, leadOwnerId(owner))
        const id = leadOwnerId(owner)
        const held = linked.get(id)
        const linkedNow =
          standing.state === "leading"
            ? yield* selfId
            : standing.state === "following" && standing.link !== null
              ? standing.lead
              : undefined
        if (linkedNow !== undefined && linkedNow !== null) {
          if (held !== undefined && linkedNow !== held)
            yield* lose(
              owner,
              held,
              `the lead changed from ${held} to ${linkedNow}`,
            )
          linked.set(id, linkedNow)
          ending.delete(id)
        }
        if (
          !wasLeading &&
          standing.state === "leading" &&
          Option.isSome(channels)
        )
          yield* channels.value.startedLeading
        if (moved || returnedToLeading || takeOverViewChanged)
          yield* PubSub.publish(standingChanges, {
            owner,
            state: standing.state,
            lead: standing.lead,
          })
        const accepting = acceptingOf(standing, now)
        if (
          accepting !== wasAccepting ||
          (accepting === "provisional" &&
            standing.provisionalUntil !== wasProvisionalUntil)
        )
          yield* logAccepting(owner, standing, accepting)
        if (
          change.state !== undefined ||
          change.link !== undefined ||
          change.manualTakeOver === false ||
          change.storeStuck !== undefined ||
          change.incompatible !== undefined ||
          change.removedHere !== undefined
        )
          yield* PubSub.publish(connectionChanges, leadOwnerId(owner))
        if (standing.state === "following" && standing.caughtUp)
          yield* PubSub.publish(levels, leadOwnerId(owner))
        if (
          (!wasLevel && isLevel(standing)) ||
          (wasAccepting === "provisional" && accepting === "standing")
        )
          yield* PubSub.publish(becameLevel, leadOwnerId(owner))
      })
    const level = (owner: LeadOwner) =>
      Effect.scoped(
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          const reached = yield* PubSub.subscribe(levels)
          if (isLevel(yield* standingOf(owner))) return
          for (;;) if ((yield* PubSub.take(reached)) === id) return
        }),
      )
    const joined = (owner: LeadOwner) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* level(owner)
          const writes = yield* watchTableWrites(database, "any")
          while (!(yield* openTasksWhole(database, leadOwnerId(owner))))
            yield* writes.wait(Number.POSITIVE_INFINITY)
        }),
      ).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.catch((cause) =>
          Effect.logWarning(
            "This computer is still receiving the records it joined with.",
            { cause },
          ),
        ),
      )
    const isSettled = (standing: Standing) =>
      (standing.state === "leading" && standing.movingTo === null) ||
      standing.state === "away" ||
      (standing.state === "following" && standing.link !== null)
    const isReached = (standing: Standing) =>
      (standing.state === "leading" && standing.movingTo === null) ||
      (standing.state === "following" && standing.link !== null)
    const waitUntil = (
      owner: LeadOwner,
      met: (standing: Standing) => boolean,
      within: Duration.Duration,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          const changed = yield* PubSub.subscribe(connectionChanges)
          if (met(yield* standingOf(owner))) return
          for (;;) {
            if ((yield* PubSub.take(changed)) !== id) continue
            if (met(yield* standingOf(owner))) return
          }
        }),
      ).pipe(Effect.timeoutOption(within), Effect.asVoid)
    const settled = (owner: LeadOwner) =>
      Effect.scoped(
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          const changed = yield* PubSub.subscribe(connectionChanges)
          if (isSettled(yield* standingOf(owner))) return
          for (;;) {
            if ((yield* PubSub.take(changed)) !== id) continue
            if (isSettled(yield* standingOf(owner))) return
          }
        }),
      ).pipe(Effect.timeoutOption(SETTLE_WITHIN), Effect.asVoid)
    const leadsNow = (owner: LeadOwner) =>
      Effect.gen(function* () {
        const standing = yield* standingOf(owner)
        if (standing.state !== "leading" || standing.movingTo !== null)
          return false
        const now = yield* Clock.currentTimeMillis
        if (now - standing.tickedAt <= LEAD_STALE_AFTER_MILLIS) return true
        yield* Effect.logInfo(
          "This computer led its owner's feed but has not run for longer than the grace; it asks who leads before it leads again.",
          {
            code: "lead_returned",
            owner: leadOwnerId(owner),
            stalledMs: now - standing.tickedAt,
          },
        )
        yield* stand(owner, {
          state: "undecided",
          lead: null,
          link: null,
          caughtUp: false,
          surveyedAt: 0,
          heardAt: now,
          message: "This computer asks who leads: it did not run for a while.",
        })
        yield* Queue.offer(yield* ownerWake(owner), undefined)
        return false
      })
    const leadWithin = (owner: LeadOwner, within: Duration.Duration) =>
      Effect.gen(function* () {
        const until =
          (yield* Clock.currentTimeMillis) + Duration.toMillis(within)
        for (;;) {
          const standing = yield* standingOf(owner)
          if (isLevel(standing)) return "reached" as const
          if (standing.state === "away" && standing.noLead)
            return "no_lead" as const
          const left = until - (yield* Clock.currentTimeMillis)
          if (left <= 0) return "not_yet" as const
          yield* Effect.sleep(
            Duration.millis(Math.min(LEVEL_POLL_MILLIS, left)),
          )
        }
      })
    if (Option.isSome(channels)) yield* channels.value.governedBy(leadsNow)
    const heldLink = (owner: LeadOwner) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        const lead = linked.get(id)
        if (lead === undefined) return Option.none<HeldLeadLink>()
        const epoch = lossCounts.get(lossKey(owner, lead)) ?? 0
        const subscription = yield* PubSub.subscribe(lostLinks)
        if (
          linked.get(id) !== lead ||
          (lossCounts.get(lossKey(owner, lead)) ?? 0) !== epoch
        )
          return Option.none<HeldLeadLink>()
        const lost: Effect.Effect<LeadLinkLost> = PubSub.take(
          subscription,
        ).pipe(
          Effect.flatMap((got) =>
            leadOwnerId(got.owner) === id && got.lead === lead
              ? Effect.succeed(got)
              : Effect.suspend(() => lost),
          ),
        )
        return Option.some({ lead, lost })
      })
    const api = LeadConnections.of({
      standings: PubSub.subscribe(standingChanges),
      standingsNow: Effect.sync(() =>
        [...standings].flatMap(([id, standing]) => {
          const owner = ownersOf.get(id)
          return owner === undefined
            ? []
            : [{ owner, state: standing.state, lead: standing.lead }]
        }),
      ),
      settled,
      leadingOwners: Effect.sync(() =>
        [...standings].flatMap(([id, standing]) =>
          standing.state === "leading" && standing.movingTo === null
            ? Option.toArray(leadOwnerOfId(id))
            : [],
        ),
      ),
      reached: (owner) => waitUntil(owner, isReached, PERSON_REACHES_WITHIN),
      heardDisplaces: (owner, computer, heard, terms) =>
        Effect.gen(function* () {
          const ownerId = leadOwnerId(owner)
          const paired =
            owner.kind === "context_identity"
              ? (yield* pairings.listActivePairedComputers({
                  personId: owner.contextIdentityId,
                })).some((pair) => pair.peer.computerId === computer)
              : false
          const found = paired
            ? yield* displacesHeard({
                replica,
                owner,
                caller: computer,
                heard,
                terms,
              })
            : ({
                taken: false,
                code: "displaces_from_unpaired",
                why: `${computer} is not one of the person's computers paired with this one`,
              } as const)
          if (!found.taken) {
            yield* Effect.logInfo(
              "A computer said it took the lead from this computer without a hand-off, but this computer does not count it, so it goes on as before.",
              { code: found.code, owner: ownerId, computer, why: found.why },
            )
            return
          }
          const standing = yield* standingOf(owner)
          const now = yield* Clock.currentTimeMillis
          const renewed =
            standing.displacedBy === computer &&
            now - standing.displacedHeardAt < LEAD_UNHEARD_GRACE_MILLIS
          yield* stand(owner, { displacedBy: computer, displacedHeardAt: now })
          if (standing.state !== "leading" || standing.movingTo !== null) {
            if (!renewed)
              yield* Effect.logInfo(
                "A computer that took the lead from this computer without a hand-off told it so; this computer does not lead now, and leads on the grace only once that computer has been silent for the grace.",
                {
                  code: "lead_displaced_heard",
                  owner: ownerId,
                  by: computer,
                  term: found.term,
                  at: found.at,
                },
              )
            return
          }
          yield* Effect.logInfo(
            "A computer that took the lead from this computer without a hand-off told it so; this computer stops leading and asks who leads.",
            {
              code: "lead_displaced",
              owner: ownerId,
              by: computer,
              term: found.term,
              at: found.at,
            },
          )
          yield* stand(owner, {
            state: "undecided",
            lead: null,
            link: null,
            caughtUp: false,
            surveyedAt: 0,
            heardAt: now,
            message: `This computer asks who leads: ${computer} took the lead from it without a hand-off.`,
          })
          yield* Queue.offer(yield* ownerWake(owner), undefined)
        }).pipe(
          Effect.catch((failed) =>
            Effect.logWarning(
              "This computer could not judge a computer's word that it took the lead from it, so it goes on as before.",
              {
                code: "displaces_unjudged",
                owner: leadOwnerId(owner),
                computer,
                cause: failed.message,
              },
            ),
          ),
        ),
      heardHello: (owner, computer, heard, declines) =>
        Effect.gen(function* () {
          const standing = yield* standingOf(owner)
          if (
            !declines &&
            standing.movingTo === computer &&
            standing.movingAt !== null &&
            heard >= standing.movingAt
          )
            standing.successorHolds = true
        }),
      following: (owner, lead) =>
        waitUntil(
          owner,
          (standing) =>
            (standing.state === "following" &&
              standing.link !== null &&
              standing.lead === lead) ||
            (standing.state === "leading" &&
              standing.movingTo === null &&
              !standing.switching),
          SETTLE_WITHIN,
        ),
      startedLeading: PubSub.subscribe(beganLeading),
      levelled: PubSub.subscribe(becameLevel),
      leads: leadsNow,
      provisional: (owner) =>
        Effect.gen(function* () {
          const standing = yield* standingOf(owner)
          return (
            standing.state === "leading" &&
            (standing.provisionalAlone ||
              (yield* Clock.currentTimeMillis) < standing.provisionalUntil)
          )
        }),
      servedLevel: (owner, computer, revision) =>
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          const held = levelAt.get(id) ?? new Map<string, number>()
          const first = !held.has(computer)
          held.set(computer, revision)
          levelAt.set(id, held)
          if (first) yield* Queue.offer(yield* ownerWake(owner), undefined)
        }),
      presentLevel: (owner) =>
        Effect.sync(() => {
          const id = leadOwnerId(owner)
          const held = levelAt.get(id)
          return presentOf(id).flatMap((present) => {
            const revision = held?.get(present.computer)
            return revision === undefined
              ? []
              : [
                  {
                    computer: present.computer,
                    revision,
                    since: Date.parse(present.since),
                  },
                ]
          })
        }),
      linkOf: (owner) =>
        standingOf(owner).pipe(
          Effect.map((standing) =>
            standing.state === "following"
              ? Option.fromNullOr(standing.link)
              : Option.none(),
          ),
        ),
      followed: (owner) =>
        standingOf(owner).pipe(
          Effect.map((standing) =>
            standing.state === "leading" ? null : standing.lead,
          ),
        ),
      aloneSinceStart: (owner) =>
        standingOf(owner).pipe(
          Effect.map(
            (standing) => standing.state === "leading" && standing.startedAlone,
          ),
        ),
      yielding: (owner) =>
        standingOf(owner).pipe(
          Effect.map((standing) =>
            standing.state === "leading"
              ? (standing.yieldingTo ?? standing.movingTo)
              : null,
          ),
        ),
      movingOn: (owner) =>
        Effect.gen(function* () {
          const standing = yield* standingOf(owner)
          if (standing.movingTo !== null) return true
          return (
            standing.handedTo !== null &&
            (yield* Clock.currentTimeMillis) - standing.handedAt <=
              MOVE_WITHIN_MILLIS
          )
        }),
      followsNow: (owner) =>
        standingOf(owner).pipe(
          Effect.map((standing) =>
            standing.movingTo !== null
              ? standing.movingTo
              : standing.state === "following" && standing.link !== null
                ? standing.lead
                : null,
          ),
        ),
      view: (owner) =>
        Effect.gen(function* () {
          yield* leadsNow(owner)
          const standing = yield* standingOf(owner)
          const cursor = yield* replica
            .held(owner)
            .pipe(Effect.orElseSucceed(() => zero))
          const self = (yield* identity.current().pipe(Effect.option)).pipe(
            Option.map((computer) => computer.computerId),
            Option.getOrNull,
          )
          const queued = yield* database.db
            .select({ waiting: count() })
            .from(outerLeadWriteOutbox)
            .where(eq(outerLeadWriteOutbox.owner, leadOwnerId(owner)))
            .get()
            .pipe(Effect.orElseSucceed(() => undefined))
          let view: LeadConnectionView = {
            state: standing.state,
            lead: standing.state === "leading" ? self : standing.lead,
            since: new Date(standing.since).toISOString(),
            cursor,
            caughtUp:
              standing.caughtUp &&
              (yield* openTasksWhole(database, leadOwnerId(owner)).pipe(
                Effect.orElseSucceed(() => false),
              )),
            resumedFrom: standing.resumedFrom,
            received: standing.received,
            connected: presentOf(leadOwnerId(owner)).map(
              (present) => present.computer,
            ),
          }
          if (queued !== undefined)
            view = { ...view, waitingWrites: queued.waiting }
          if (standing.lastSyncedAt !== undefined)
            view = {
              ...view,
              lastSyncedAt: new Date(standing.lastSyncedAt).toISOString(),
            }
          if (cursor.term !== null)
            view = {
              ...view,
              term: { term: cursor.term.term, lead: cursor.term.lead },
            }
          const now = yield* Clock.currentTimeMillis
          const provisional =
            standing.state === "leading" &&
            (standing.provisionalAlone || now < standing.provisionalUntil)
          const canTakeOver =
            standing.state === "away" &&
            cursor.term !== null &&
            !standing.removedHere &&
            !standing.storeStuck &&
            !standing.incompatible &&
            sleeping.since === null
          let shown: LeadConnectionView = provisional
            ? {
                ...view,
                provisionalUntil: new Date(
                  Math.max(
                    standing.provisionalUntil,
                    now + LEAD_UNHEARD_GRACE_MILLIS,
                  ),
                ).toISOString(),
              }
            : view
          if (canTakeOver) {
            shown = {
              ...shown,
              canTakeOver: true,
              ...(standing.autoTakeOverAt === null
                ? {}
                : {
                    autoTakeOverAt: new Date(
                      standing.autoTakeOverAt,
                    ).toISOString(),
                  }),
            }
          }
          return standing.message === undefined
            ? shown
            : { ...shown, message: standing.message }
        }),
      serving: (owner, computer, close) =>
        Effect.acquireRelease(
          Effect.gen(function* () {
            const id = leadOwnerId(owner)
            const token = Symbol(computer)
            const now = yield* Clock.currentTimeMillis
            const serving: Serving = {
              owner,
              computer,
              since: now,
              close,
              confirmed: new Set(),
            }
            const standing = yield* standingOf(owner)
            standing.heardAnyPeer = true
            standing.startedAlone = false
            const began = !holds(id, computer)
            const held = servingNow.get(id) ?? new Map<symbol, Serving>()
            held.set(token, serving)
            servingNow.set(id, held)
            if (began) yield* changed(serving, "began", now)
            return { id, token, serving }
          }),
          ({ id, token, serving }) =>
            Effect.gen(function* () {
              servingNow.get(id)?.delete(token)
              if (servingNow.get(id)?.size === 0) servingNow.delete(id)
              if (!holds(id, serving.computer)) {
                const followed =
                  levelAt.get(id)?.delete(serving.computer) ?? false
                yield* changed(serving, "ended", yield* Clock.currentTimeMillis)
                if (!followed && standings.get(id)?.provisionalAlone === true)
                  yield* Queue.offer(yield* ownerWake(serving.owner), undefined)
              }
            }),
        ).pipe(Effect.asVoid),
      confirmPeerService: (owner, computer, service, probe) =>
        Effect.gen(function* () {
          const live = [
            ...(servingNow.get(leadOwnerId(owner))?.values() ?? []),
          ].filter((link) => link.computer === computer)
          const link = live.length === 1 ? live[0] : undefined
          if (link?.confirmed.has(service)) return
          yield* probe
          link?.confirmed.add(service)
        }),
      present: (owner) => Effect.sync(() => presentOf(leadOwnerId(owner))),
      toldRemoved: (owner, computer) =>
        Effect.gen(function* () {
          const id = leadOwnerId(owner)
          told.add(toldKey(id, computer))
          if (!holds(id, computer))
            yield* changed(
              { owner, computer },
              "ended",
              yield* Clock.currentTimeMillis,
            )
        }),
      presence: PubSub.subscribe(changes),
      stand,
      heldCursor: (owner) =>
        replica.held(owner).pipe(asReadOnlySqliteWork, Effect.option),
      heardLeadProtocol: (computer, incompatible) =>
        Effect.serviceOption(OwnOuterUpdater).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.void,
              onSome: (updater) =>
                updater.heardLeadProtocol(computer, incompatible),
            }),
          ),
        ),
      standingOf,
      leadWithin,
      wake: Effect.gen(function* () {
        yield* Queue.offer(wakes, undefined)
        for (const queue of ownerWakes.values())
          yield* Queue.offer(queue, undefined)
      }),
      woken: Queue.take(wakes),
      wakeOwner: (owner) =>
        ownerWake(owner).pipe(
          Effect.flatMap((queue) => Queue.offer(queue, undefined)),
          Effect.asVoid,
        ),
      wokenFor: (owner) => ownerWake(owner).pipe(Effect.flatMap(Queue.take)),
      asleep: asleepNow,
      sleep: Effect.gen(function* () {
        sleeping.since = yield* Clock.currentTimeMillis
        for (const [id, standing] of standings) {
          if (standing.state !== "following" || standing.link === null) continue
          yield* standing.link.close("this computer goes to sleep")
          const owner = leadOwnerOfId(id)
          if (Option.isSome(owner))
            yield* stand(owner.value, {
              state: "away",
              link: null,
              caughtUp: false,
              message: "This computer is asleep.",
            })
        }
      }),
      pausedFor: (gapMs) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const owners: Array<string> = []
          for (const [id, standing] of standings) {
            if (standing.state === "leading") continue
            const owner = leadOwnerOfId(id)
            if (Option.isNone(owner)) continue
            owners.push(id)
            yield* stand(owner.value, { heardAt: now, surveyedAt: 0 })
            yield* Queue.offer(yield* ownerWake(owner.value), undefined)
          }
          if (owners.length > 0)
            yield* Effect.logInfo(
              "This computer did not run for a while; it counts its lead as heard now, as on a wake, so it does not lead before the grace has passed again.",
              { code: "lead_self_paused", gapMs, owners },
            )
        }),
      wakeUp: Effect.gen(function* () {
        sleeping.since = null
        const now = yield* Clock.currentTimeMillis
        for (const [id, standing] of standings) {
          if (standing.state === "leading") continue
          const owner = leadOwnerOfId(id)
          if (Option.isSome(owner))
            yield* stand(owner.value, { heardAt: now, surveyedAt: 0 })
        }
        for (const queue of ownerWakes.values())
          yield* Queue.offer(queue, undefined)
      }),
      leadAnswers: (owner) =>
        Effect.gen(function* () {
          const standing = yield* standingOf(owner)
          const link = standing.link
          if (standing.state !== "following" || link === null) return
          if (
            (yield* Clock.currentTimeMillis) - (yield* link.heardAt) <=
            PROBE_WITHIN_MILLIS
          )
            return
          if (yield* link.probe(PROBE_WITHIN_MILLIS)) return
          yield* Effect.logWarning(
            "The lead this computer follows did not answer a ping while a person waits; this computer stops following it.",
            {
              code: "lead_unanswered",
              owner: leadOwnerId(owner),
              lead: standing.lead,
            },
          )
          yield* link.close("the lead did not answer while a person waited")
          yield* stand(owner, {
            state: "away",
            link: null,
            caughtUp: false,
            message: `${standing.lead} did not answer a ping while a person waited; this computer looks for its lead.`,
            surveyedAt: 0,
          })
        }),
      leadNow: (owner) =>
        Effect.gen(function* () {
          sleeping.since = null
          const standing = yield* standingOf(owner)
          if (isSettled(standing) && standing.state !== "away") return
          if (!standing.personWaits) yield* stand(owner, { personWaits: true })
          yield* Queue.offer(yield* ownerWake(owner), undefined)
        }),
      takeOver: (owner) =>
        Effect.gen(function* () {
          const cursor = yield* replica
            .held(owner)
            .pipe(Effect.orElseSucceed(() => zero))
          if (cursor.term === null)
            return {
              outcome: "refused" as const,
              message:
                "This computer has not synced your data from the lead yet, so it cannot take over as lead.",
            }
          const self = yield* selfId
          if (
            self !== null &&
            self !== undefined &&
            owner.kind === "context_identity" &&
            (yield* computerRemovedHere(database, {
              personId: owner.contextIdentityId,
              self,
            }).pipe(Effect.orElseSucceed(() => false)))
          )
            return {
              outcome: "refused" as const,
              message: REMOVED_HERE_MESSAGE,
            }
          sleeping.since = null
          hold.until = 0
          const before = yield* standingOf(owner)
          if (before.state === "leading" && before.movingTo === null)
            return { outcome: "leading" as const }
          yield* stand(owner, {
            personWaits: true,
            manualTakeOver: true,
          })
          yield* Queue.offer(yield* ownerWake(owner), undefined)
          yield* waitUntil(
            owner,
            (standing) =>
              isReached(standing) ||
              (!standing.manualTakeOver &&
                (standing.storeStuck ||
                  standing.incompatible ||
                  standing.removedHere)),
            Duration.seconds(12),
          )
          const after = yield* standingOf(owner)
          if (after.state === "leading" && after.movingTo === null)
            return { outcome: "leading" as const }
          if (after.state === "following" && after.link !== null)
            return { outcome: "following" as const, lead: after.lead }
          return {
            outcome: "refused" as const,
            message:
              after.message ??
              "This computer could not take over as lead right now.",
          }
        }),
      holdForSleep: Effect.gen(function* () {
        hold.until = (yield* Clock.currentTimeMillis) + SLEEP_HOLD_MILLIS
        for (const standing of standings.values())
          if (standing.link !== null)
            yield* standing.link.close(
              LEAD_CONNECTION_CLOSE.sleeping.reason,
              LEAD_CONNECTION_CLOSE.sleeping.code,
            )
      }),
      endHold: Effect.sync(() => {
        hold.until = 0
      }),
      heldUntil: Effect.sync(() => hold.until),
      joined,
      linkLost: PubSub.subscribe(lostLinks),
      losses: (owner, lead) =>
        Effect.sync(() => lossCounts.get(lossKey(owner, lead)) ?? 0),
      linkedTo: (owner) => Effect.sync(() => linked.get(leadOwnerId(owner))),
      heldLink,
      isLevel: (owner) =>
        Effect.gen(function* () {
          if (!isLevel(yield* standingOf(owner))) return false
          return yield* openTasksWhole(database, leadOwnerId(owner)).pipe(
            Effect.orElseSucceed(() => false),
          )
        }),
    })
    return Context.make(LeadConnections, api).pipe(
      Context.add(LeadLinkControl, { linkEnded, lose }),
    )
  }),
)

const acceptingOf = (standing: Standing, now: number) =>
  standing.state !== "leading" ||
  standing.movingTo !== null ||
  standing.switching
    ? "no"
    : standing.provisionalAlone || standing.provisionalUntil > now
      ? "provisional"
      : "standing"

const logAccepting = (
  owner: LeadOwner,
  standing: Standing,
  accepting: ReturnType<typeof acceptingOf>,
) =>
  Effect.logInfo(
    accepting === "no"
      ? "This computer no longer takes writes as its owner's lead."
      : "This computer takes writes as its owner's lead.",
    {
      code: "lead_accepting",
      owner: leadOwnerId(owner),
      accepting,
      state: standing.state,
      movingTo: standing.movingTo,
      switching: standing.switching,
      provisionalUntil:
        accepting === "provisional"
          ? new Date(standing.provisionalUntil).toISOString()
          : undefined,
    },
  )

const membersOf = (fleet: FleetComputers) => {
  const found = new Map<
    string,
    { computerId: string; addedAt: string; hosted: boolean }
  >()
  for (const [key, peer] of fleet.members) {
    const computerId = peer.identity.computerId
    const own =
      computerId === fleet.firstApprover ? "" : (fleet.addedAt.get(key) ?? "")
    const inherited = fleet.inheritedSince.get(computerId)
    const addedAt =
      inherited !== undefined && compareCanonicalText(inherited, own) < 0
        ? inherited
        : own
    const prior = found.get(computerId)
    if (prior === undefined || addedAt < prior.addedAt)
      found.set(computerId, {
        computerId,
        addedAt,
        hosted: fleet.hosted.has(computerId),
      })
  }
  return [...found.values()]
}

export const leadRoleLayer = Layer.effect(
  LeadRole,
  Effect.gen(function* () {
    return LeadRole.of(yield* LeadConnections)
  }),
)

export const ownerLeadOrder = (owner: LeadOwner) =>
  Effect.gen(function* () {
    if (owner.kind !== "context_identity") return []
    const fleet = yield* (yield* FleetMembership)
      .computers({ personId: owner.contextIdentityId, owner })
      .pipe(Effect.option)
    return Option.isSome(fleet)
      ? rankComputers({
          members: membersOf(fleet.value),
          orders: fleet.value.leadOrders,
          successors: fleet.value.successors,
        }).ranked
      : []
  })

const decodeHandoff = Schema.decodeUnknownOption(LeadHandoffSchema)

const handoffIn = (
  entries: ReadonlyArray<LeadFeedEntry>,
  lead: string,
): LeadHandoff | undefined => {
  const last = entries.at(-1)
  if (last === undefined) return undefined
  const { item } = last
  if (
    item.kind !== "write" ||
    item.write.body.key !== LEAD_HANDOFF_KEY ||
    item.write.body.author !== lead ||
    last.term.lead !== lead
  )
    return undefined
  const handoff = Option.getOrUndefined(decodeHandoff(item.write.body.value))
  return handoff !== undefined &&
    handoff.term.term === last.term.term &&
    handoff.term.lead === last.term.lead
    ? handoff
    : undefined
}

const handOffAtTop = (owner: LeadOwner, top: number) =>
  Effect.gen(function* () {
    const read = yield* (yield* LeadClients)
      .of(owner)
      .read({ keys: [LEAD_HANDOFF_KEY] })
    if (read.outcome !== "read") return undefined
    const object = read.objects[0]
    if (object === undefined || object.revision !== top) return undefined
    return Option.getOrUndefined(decodeHandoff(object.value))?.to
  }).pipe(Effect.orElseSucceed(() => undefined))

const pairedComputers = (owner: LeadOwner) =>
  Effect.gen(function* () {
    if (owner.kind !== "context_identity") return []
    const pairs =
      yield* (yield* OuterComputerPairingRepository).listActivePairedComputers({
        personId: owner.contextIdentityId,
      })
    return pairs.map((pair) => pair.peer.computerId)
  })

type RestoredHere = {
  readonly handoverPending: boolean
  readonly replaced: string | null
}

const NOT_RESTORED: RestoredHere = { handoverPending: false, replaced: null }

const restoredHere = (owner: LeadOwner, self: string) =>
  Effect.gen(function* () {
    const lease = yield* Effect.serviceOption(SubstrateLeaseService)
    if (Option.isNone(lease) || owner.kind !== "context_identity")
      return NOT_RESTORED
    const root = lease.value.hold.substrateRoot
    const handovers = yield* readRestoreHandovers(root)
    const replaced = yield* readReplacedComputer(root)
    const restored: RestoredHere = {
      handoverPending: Option.match(handovers, {
        onNone: () => false,
        onSome: (all) =>
          all.some(
            (handover) =>
              handover.statement.personId === owner.contextIdentityId &&
              handover.statement.successor.identity.computerId === self,
          ),
      }),
      replaced: Option.getOrNull(replaced),
    }
    return restored
  }).pipe(
    Effect.provide(Layer.mergeAll(BunFileSystem.layer, BunPath.layer)),
    Effect.orElseSucceed(() => NOT_RESTORED),
  )

const onlyComputerOfOrder = (
  owner: LeadOwner,
  self: string,
  replaced: string | null,
) =>
  ownerLeadOrder(owner).pipe(
    Effect.map((order) =>
      order.every((computer) => computer === self || computer === replaced),
    ),
    Effect.orElseSucceed(() => true),
  )

const UNTAKEN_LOOKED_AT = 64

const decodeFeedEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadFeedEntrySchema),
)

const untakenRows = (
  owner: LeadOwner,
  after: number,
  through: number,
  limit = UNTAKEN_LOOKED_AT,
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const ownerId = leadOwnerId(owner)
    const revisions = (yield* database.db
      .select({ revision: outerLeadFeed.revision })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, ownerId),
          gt(outerLeadFeed.revision, after),
          lte(outerLeadFeed.revision, through),
          inArray(outerLeadFeed.kind, ["record", "set_aside"]),
          recordReceiptAbsent(outerLeadFeed.itemId, outerLeadFeed.revision),
        ),
      )
      .orderBy(asc(outerLeadFeed.revision))
      .limit(limit)
      .all()).map((row) => row.revision)
    if (revisions.length === 0) return []
    return yield* database.db
      .select({
        revision: outerLeadFeed.revision,
        kind: outerLeadFeed.kind,
        item: outerLeadFeed.itemId,
        entryJson: outerLeadFeed.entryJson,
      })
      .from(outerLeadFeed)
      .where(
        and(
          eq(outerLeadFeed.owner, ownerId),
          inArray(outerLeadFeed.revision, revisions),
        ),
      )
      .orderBy(asc(outerLeadFeed.revision))
      .all()
  })

const settledByLeading = (
  owner: LeadOwner,
  self: string,
  row: { readonly kind: string; readonly entryJson: string },
) =>
  Effect.gen(function* () {
    if (row.kind !== "record") return false
    const entry = decodeFeedEntry(row.entryJson)
    if (Option.isNone(entry) || entry.value.item.kind !== "record") return false
    const { body } = entry.value.item.record
    if (body.task === null || body.author === self) return false
    const content = yield* Effect.serviceOption(LeadContent)
    if (Option.isNone(content)) return false
    const absent = yield* content.value.absent(leadOwnerId(owner), body.content)
    if (absent.length > 0) return false
    const database = yield* SqliteGatewayDatabase
    const ownAdmission = yield* database.db
      .select({ recordId: outerRecords.recordId })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.owner, leadOwnerId(owner)),
          gte(outerRecords.position, RECORD_PENDING_POSITION),
          eq(outerRecords.authorComputerId, self),
          eq(outerRecords.state, "pending"),
          sql`json_extract(${outerRecords.recordJson}, '$.body.task') = ${body.task}`,
          sql`json_extract(${outerRecords.recordJson}, '$.body.kind') = ${LEAD_ADMISSION_KIND}`,
        ),
      )
      .limit(1)
      .get()
    return ownAdmission !== undefined
  }).pipe(Effect.orElseSucceed(() => false))

const contentHeldHere = (
  owner: LeadOwner,
  row: { readonly entryJson: string },
) =>
  Effect.gen(function* () {
    const entry = decodeFeedEntry(row.entryJson)
    if (Option.isNone(entry)) return false
    if (entry.value.item.kind === "set_aside") return true
    if (entry.value.item.kind !== "record") return false
    const content = yield* Effect.serviceOption(LeadContent)
    if (Option.isNone(content)) return false
    const absent = yield* content.value.absent(
      leadOwnerId(owner),
      entry.value.item.record.body.content,
    )
    return absent.length === 0
  }).pipe(Effect.orElseSucceed(() => false))

const firstUntaken = (owner: LeadOwner, self: string, through: number) =>
  Effect.gen(function* () {
    let after = 0
    for (;;) {
      const rows = yield* untakenRows(owner, after, through)
      for (const row of rows)
        if (
          !(yield* settledByLeading(owner, self, row)) &&
          !(yield* contentHeldHere(owner, row))
        )
          return { revision: row.revision, kind: row.kind, item: row.item }
      const last = rows.at(-1)
      if (rows.length < UNTAKEN_LOOKED_AT || last === undefined)
        return undefined
      after = last.revision
    }
  })

const takenThrough = (owner: LeadOwner, self: string, through: number) =>
  firstUntaken(owner, self, through).pipe(
    Effect.map((untaken) => untaken === undefined),
  )

const untakenAtHandOff = (owner: LeadOwner, self: string, through: number) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const untaken = yield* firstUntaken(owner, self, through)
    const item = untaken?.item ?? null
    const held =
      item === null
        ? []
        : yield* database.db
            .select({
              state: outerRecords.state,
              revision: outerRecords.revision,
            })
            .from(outerRecords)
            .where(eq(outerRecords.recordId, item))
    return {
      untaken: untaken ?? null,
      heldHere: held,
      intakeBehind: (yield* intakeBehind(database, leadOwnerId(owner))) ?? null,
    }
  }).pipe(Effect.orElseSucceed(() => null))

const allTakenThrough = (owner: LeadOwner, self: string, through: number) =>
  Effect.gen(function* () {
    if (yield* takenThrough(owner, self, through)) return true
    yield* announceLeadLinked(yield* SqliteGatewayDatabase, leadOwnerId(owner))
    for (;;) {
      yield* Effect.sleep(TAKEN_LOOKED_AT_EVERY)
      if (yield* takenThrough(owner, self, through)) return true
    }
  }).pipe(
    Effect.timeoutOption(HANDED_TO_TAKES_WITHIN),
    Effect.map(Option.getOrElse(() => false)),
    Effect.orElseSucceed(() => false),
  )

type TailPassed = {
  readonly through: number
  readonly switchStartedAt: number
  readonly rounds: number
  readonly taken: ReadonlySet<string>
  readonly settled: ReadonlyMap<string, ReplayedRecordOutcome>
}

const tickingWhile = <A, E, R>(
  owner: LeadOwner,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    const ticking = Effect.gen(function* () {
      for (;;) {
        yield* Effect.sleep(TICK_WHILE_PASSING_EVERY)
        const now = yield* Clock.currentTimeMillis
        const standing = yield* connections.standingOf(owner)
        if (now - standing.tickedAt > LEAD_STALE_AFTER_MILLIS) return
        yield* connections.stand(owner, { tickedAt: now })
      }
    })
    return yield* Effect.raceFirst(
      effect,
      ticking.pipe(Effect.andThen(Effect.never)),
    )
  })

const passTailWhileLeading = (owner: LeadOwner, link: LeadLink) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    const replica = yield* LeadReplica
    const lead = yield* Lead
    let after = (yield* sharedWithLead(owner, link)).revision
    let leftBefore = Number.POSITIVE_INFINITY
    const taken = new Set<string>()
    const settled = new Map<string, ReplayedRecordOutcome>()
    for (let round = 1; ; round += 1) {
      const through = (yield* replica.held(owner)).revision
      const left = through - after
      const shrinks = left < leftBefore
      leftBefore = left
      if (
        left <= TAIL_SWITCH_ENTRIES ||
        round >= TAIL_MOST_ROUNDS ||
        (round >= TAIL_ROUNDS && !shrinks)
      ) {
        const switchStartedAt = yield* Clock.currentTimeMillis
        yield* connections.stand(owner, {
          switching: true,
          message: `This computer holds writes while it passes the last ${left} entries of its term on to ${link.lead}.`,
        })
        yield* lead.stepAside(owner, link.lead)
        yield* Effect.logInfo(
          "This computer holds writes while it passes the last entries of its term on.",
          {
            code: "tail_last_round",
            owner: leadOwnerId(owner),
            lead: link.lead,
            round,
            left,
          },
        )
        return yield* Effect.gen(function* () {
          const last = (yield* replica.held(owner)).revision
          if (last > after) {
            const passed = yield* tickingWhile(
              owner,
              replayTail({
                owner,
                link,
                after,
                through: last,
              }),
            ).pipe(Effect.timeoutOption(LAST_ROUND_WITHIN))
            if (Option.isNone(passed)) {
              yield* Effect.logWarning(
                "The last round of passing this computer's term on did not end in time; this computer takes writes again and leads itself for its own work until its lead answers or is known lost.",
                {
                  code: "tail_last_round_late",
                  owner: leadOwnerId(owner),
                  lead: link.lead,
                  entries: last - after,
                  withinMs: Duration.toMillis(LAST_ROUND_WITHIN),
                },
              )
              return Option.none<TailPassed>()
            }
            if (!passed.value.complete) return Option.none<TailPassed>()
            for (const id of passed.value.taken) taken.add(id)
            for (const [id, outcome] of passed.value.settled)
              settled.set(id, outcome)
          }
          return Option.some({
            through: last,
            switchStartedAt,
            rounds: round,
            taken,
            settled,
          })
        }).pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) && Option.isSome(exit.value)
              ? Effect.void
              : lead.stepBack(owner).pipe(
                  Effect.andThen(
                    connections.stand(owner, {
                      switching: false,
                      message: undefined,
                    }),
                  ),
                ),
          ),
        )
      }
      yield* connections.stand(owner, {
        tickedAt: yield* Clock.currentTimeMillis,
        message: `This computer leads itself while it passes ${left} entries of its term on to ${link.lead}, which leads above it; it follows that lead once they are passed on.`,
      })
      const passed = yield* tickingWhile(
        owner,
        replayTail({ owner, link, after, through }),
      )
      if (!passed.complete) return Option.none<TailPassed>()
      for (const id of passed.taken) taken.add(id)
      for (const [id, outcome] of passed.settled) settled.set(id, outcome)
      after = through
    }
  })

const fillNewTerm = (owner: LeadOwner, link: LeadLink) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    const { term } = link.welcome
    const filling = `${term.term}:${term.lead}`
    if ((yield* connections.standingOf(owner)).contentFilledFor === filling)
      return
    yield* putContentTheLeadLacks({
      owner,
      link,
      after: Math.max(0, term.from - FILL_ENTRIES_BEFORE_TERM),
      through: term.from,
    })
    yield* connections.stand(owner, { contentFilledFor: filling })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "This computer could not put at its new lead the content of records the lead may lack; it tries again when it next follows a lead.",
            { owner: leadOwnerId(owner), cause: Cause.pretty(cause) },
          ),
    ),
  )

const REMOVED_HERE_MESSAGE =
  "This computer was removed from your computers, so it runs nothing for you and follows no lead for you. Pair it again to use it."

const follow = (input: {
  readonly owner: LeadOwner
  readonly link: LeadLink
  readonly self: string
  readonly passed?: TailPassed
}) =>
  Effect.gen(function* () {
    const { owner, link } = input
    const database = yield* SqliteGatewayDatabase
    const ownerId = leadOwnerId(owner)
    const connections = yield* LeadConnections
    const replica = yield* LeadReplica
    yield* Effect.acquireRelease(
      setConnectionFollowingUnsynced(database, ownerId, true),
      () => setConnectionFollowingUnsynced(database, ownerId, false),
    )
    if (input.passed !== undefined) {
      yield* connections.stand(owner, {
        state: "following",
        lead: link.lead,
        link,
        resumedFrom: link.welcome.shared.revision,
        received: 0,
        caughtUp: false,
        message: undefined,
        switching: false,
      })
      yield* (yield* Lead).stepBack(owner)
      yield* Effect.logInfo(
        "This computer passed its term on while it led itself, and follows the lead it found.",
        {
          code: "tail_switch",
          owner: leadOwnerId(owner),
          lead: link.lead,
          rounds: input.passed.rounds,
          through: input.passed.through,
          switchMs:
            (yield* Clock.currentTimeMillis) - input.passed.switchStartedAt,
        },
      )
    }
    const heard = yield* replica.held(owner)
    const shared = yield* sharedWithLead(owner, link)
    const diverged =
      shared.revision < heard.revision ||
      (shared.revision === heard.revision && shared.chain !== heard.chain)
    const taken = new Set(input.passed?.taken)
    const settled = new Map(input.passed?.settled)
    if (input.passed === undefined && diverged) {
      const passed = yield* replayTail({
        owner,
        link,
        after: shared.revision,
        through: heard.revision,
      })
      if (!passed.complete) {
        const why =
          "this computer could not pass on all of what its copy holds and the lead lacks yet, so it keeps its copy and tries again"
        yield* link.close(why)
        return {
          level: false,
          handedTo: null,
          from: link.lead,
          why: `the connection to ${link.lead} ended: ${why}`,
        }
      }
      for (const id of passed.taken) taken.add(id)
      for (const [id, outcome] of passed.settled) settled.set(id, outcome)
    }
    const settledOwn = [...settled.entries()]
      .filter(([, outcome]) => outcome.author === input.self)
      .map(([recordId, outcome]) => ({
        recordId,
        revision: outcome.revision,
        setAside: outcome.setAside,
      }))
      .toSorted((left, right) => left.revision - right.revision)
    const settledOwnIds = new Set(settledOwn.map((one) => one.recordId))
    const start = diverged
      ? yield* replica.rollBack(owner, shared, taken, settledOwnIds)
      : heard
    if (diverged && settledOwn.length > 0) {
      if (!(yield* settleLeadRecordAnswers(owner, settledOwn)))
        yield* replica.repend(owner, start.revision)
    } else if (!diverged) {
      yield* replica.repend(owner, start.revision)
    }
    yield* connections.stand(owner, {
      state: "following",
      lead: link.lead,
      link,
      resumedFrom: start.revision,
      received: 0,
      caughtUp: false,
      message: undefined,
      declinedFrom: null,
    })
    yield* (yield* LeadRecordSender).wake(owner)
    yield* announceLeadLinked(yield* SqliteGatewayDatabase, leadOwnerId(owner))
    yield* Effect.logInfo("This computer follows its lead.", {
      lead: link.lead,
      owner: leadOwnerId(owner),
      term: link.welcome.term.term,
      heard: heard.revision,
      resumedFrom: start.revision,
      newest: link.welcome.revision,
    })
    const level = { reached: false }
    const handedTo = { to: Option.none<string>() }
    let snapshot: Effect.Success<ReturnType<typeof stageHistory>> | undefined
    let snapshotMode: "full" | "tip" = "full"
    let triedPeers = false
    const handle = (event: LeadWatchEvent) =>
      Effect.gen(function* () {
        const { frame } = event
        if (frame.kind === "snapshot") {
          if (snapshot !== undefined)
            return yield* link.close(
              "the lead restarted an incomplete snapshot",
            )
          snapshotMode = frame.mode ?? "full"
          if (
            frame.checkpoint !== undefined &&
            frame.cursor.chain !== null &&
            snapshotMode === "tip"
          ) {
            const cut = {
              revision: frame.cursor.revision,
              chain: frame.cursor.chain,
            }
            yield* queueCheckpoint(database, ownerId, cut, input.self, null)
            yield* queueCheckpoint(
              database,
              ownerId,
              cut,
              link.lead,
              frame.checkpoint,
            )
          }
          snapshot = yield* stageHistory(owner, frame.cursor, {
            kind: "lead",
            tip: snapshotMode === "tip",
          })
          yield* Effect.logInfo(
            "This computer takes a snapshot of its owner's feed from its lead.",
            {
              lead: link.lead,
              owner: ownerId,
              cut: frame.cursor.revision,
              mode: snapshotMode,
            },
          )
          return yield* link.handled(event.bytes)
        }
        if (frame.kind === "task_heads") {
          if (snapshot === undefined)
            return yield* link.close(
              "Task heads arrived outside a tip snapshot",
            )
          yield* snapshot.appendHeads(frame.heads)
          return yield* link.handled(event.bytes)
        }
        if (frame.kind === "entries") {
          yield* rememberInlineContents(database, frame.contents)
          const handoff = handoffIn(frame.entries, link.lead)
          if (
            snapshot !== undefined &&
            !(yield* snapshot.append(frame.entries))
          ) {
            const standing = yield* connections.standingOf(owner)
            yield* connections.stand(owner, {
              received: standing.received + frame.entries.length,
            })
            return yield* link.handled(event.bytes)
          }
          const applied =
            snapshot?.install ??
            replica.apply(owner, frame.entries).pipe(Effect.asVoid)
          snapshot = undefined
          yield* applied.pipe(
            Effect.retry({
              while: (failure) => failure._tag === "LeadReplicaAuthorUnknown",
              schedule: Schedule.spaced(AUTHOR_KNOWN_EVERY),
              times: AUTHOR_KNOWN_TRIES,
            }),
            Effect.catchTag("LeadReplicaAuthorUnknown", (unknown) =>
              Effect.gen(function* () {
                yield* connections.stand(owner, {
                  message: `This computer cannot follow ${link.lead} yet: revision ${unknown.revision} was written by ${unknown.author}, a computer it does not know. It keeps the connection and follows once it learns that computer from the person's computers.`,
                })
                yield* Effect.logWarning(
                  "This computer does not know the computer that wrote what its lead sent; it keeps the connection and waits to learn that computer.",
                  {
                    code: "lead_author_unknown",
                    owner: ownerId,
                    lead: link.lead,
                    author: unknown.author,
                    revision: unknown.revision,
                  },
                )
                yield* applied.pipe(
                  Effect.retry({
                    while: (failure) =>
                      failure._tag === "LeadReplicaAuthorUnknown",
                    schedule: Schedule.spaced(AUTHOR_WAIT_EVERY),
                  }),
                )
                yield* connections.stand(owner, { message: undefined })
                yield* Effect.logInfo(
                  "This computer learned the computer that wrote what its lead sent, and follows again.",
                  {
                    code: "lead_author_known",
                    owner: ownerId,
                    lead: link.lead,
                    author: unknown.author,
                  },
                )
              }),
            ),
          )
          const standing = yield* connections.standingOf(owner)
          yield* connections.stand(owner, {
            received: standing.received + frame.entries.length,
          })
          yield* link.handled(event.bytes)
          if (handoff === undefined) return yield* Effect.void
          handedTo.to = Option.some(handoff.to)
          const handedAt = frame.entries.at(-1)?.revision
          if (
            handoff.to === input.self &&
            handedAt !== undefined &&
            !(yield* allTakenThrough(owner, input.self, handedAt))
          ) {
            handedTo.to = Option.none()
            yield* connections.stand(owner, { declinedFrom: link.lead })
            yield* Effect.logWarning(
              "The lead handed this computer the lead, but this computer did not take every record up to the hand-off with its content within the move's bound; it does not lead on it, and treats the old lead as lost.",
              {
                code: "handoff_not_taken_up",
                owner: leadOwnerId(owner),
                lead: link.lead,
                through: handedAt,
                untaken: yield* untakenAtHandOff(owner, input.self, handedAt),
              },
            )
          }
          return yield* link.close(
            `${link.lead} handed the lead to ${handoff.to}`,
          )
        }
        if (frame.kind === "caught_up") {
          if (snapshot !== undefined)
            return yield* link.close(
              "the lead ended its snapshot before the named revision",
            )
          yield* link.handled(event.bytes)
          yield* setConnectionFollowingUnsynced(database, ownerId, false)
          if (!level.reached)
            yield* replica
              .followHeads(owner)
              .pipe(
                Effect.catch((failed) =>
                  Effect.logWarning(
                    "This computer could not move its Folders' heads to the heads its lead holds; each moves with its next change.",
                    { owner: ownerId, cause: failed.message },
                  ),
                ),
              )
          yield* connections.stand(owner, { caughtUp: true })
          yield* announceLeadLinked(database, ownerId)
          if (level.reached) return yield* Effect.void
          level.reached = true
          const endpoint = yield* Effect.serviceOption(LeadChannelEndpoint)
          yield* registerOnDemandTaskPull(database, ownerId, (taskId) =>
            pullTaskFromBackfill({
              owner,
              link,
              self: input.self,
              taskId,
              endpoint,
            }).pipe(
              Effect.provideService(LeadReplica, replica),
              Effect.provideService(SqliteGatewayDatabase, database),
            ),
          )
          yield* Effect.forkScoped(fillNewTerm(owner, link))
          yield* Effect.forkScoped(
            runOwnerBackfill({
              owner,
              link,
              self: input.self,
              endpoint,
              onComplete: writeStatusForNewOwner(owner),
            }).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.failCause(cause)
                  : Effect.logWarning(
                      "This computer's historical backfill stopped before finishing; it resumes on its next connection.",
                      { owner: ownerId, cause: Cause.pretty(cause) },
                    ),
              ),
            ),
          )
          return yield* Effect.asVoid(
            Effect.forkScoped(writeStatusForNewOwner(owner)),
          )
        }
        if (frame.kind === "refused") {
          if (frame.reason === "revision_compacted") {
            yield* link.handled(event.bytes)
            const endpoint = yield* Effect.serviceOption(LeadChannelEndpoint)
            const target = frame.oldest
            const verified =
              !triedPeers && target !== undefined && Option.isSome(endpoint)
                ? yield* catchUpHistoryFromPeers({
                    owner,
                    link,
                    self: input.self,
                    target,
                    endpoint: endpoint.value,
                  })
                : false
            triedPeers = true
            const resume: LeadWatch =
              verified && target !== undefined
                ? {
                    after: target,
                    inlineContentBytes: LEAD_WATCH_INLINE_CONTENT_BYTES,
                  }
                : {
                    after: zero,
                    snapshotFromLead: true,
                    mode: "tip",
                    recentTasksPerSpace: LEAD_WATCH_DEFAULT_RECENT_TASKS,
                    inlineContentBytes: LEAD_WATCH_INLINE_CONTENT_BYTES,
                  }
            if (resume.snapshotFromLead)
              yield* Effect.logInfo(
                "This computer asks its lead for a snapshot because it could not verify the complete missing history from another computer.",
                {
                  code: "lead_history_snapshot_from_lead",
                  owner: ownerId,
                  lead: link.lead,
                },
              )
            return yield* link.request("watch", resume).pipe(
              Effect.asVoid,
              Effect.catchCause((cause) =>
                link.close(`the watch was not taken: ${Cause.pretty(cause)}`),
              ),
            )
          }
          if (frame.reason === "diverged" || frame.reason === "revision_ahead")
            yield* replica.rollBack(owner, zero)
          return yield* link.close(
            `the lead refused the watch: ${frame.message}`,
          )
        }
        return yield* Effect.void
      })
    const priorBackfill = yield* replica.backfillOf(owner)
    const needManifest =
      Option.isSome(priorBackfill) && !priorBackfill.value.hasTaskHeads
    const watch: LeadWatch =
      start.revision === 0 || needManifest
        ? {
            after: needManifest ? zero : start,
            ...(needManifest ? { snapshotFromLead: true as const } : {}),
            mode: "tip",
            recentTasksPerSpace: LEAD_WATCH_DEFAULT_RECENT_TASKS,
            inlineContentBytes: LEAD_WATCH_INLINE_CONTENT_BYTES,
          }
        : {
            after: start,
            inlineContentBytes: LEAD_WATCH_INLINE_CONTENT_BYTES,
          }
    yield* link.request("watch", watch).pipe(
      Effect.catchCause((cause) =>
        link.close(`the watch was not taken: ${Cause.pretty(cause)}`),
      ),
      Effect.forkScoped,
    )
    const leaving = { started: false }
    const leaveRemoved = (personId: string) =>
      Effect.gen(function* () {
        if (leaving.started) return
        leaving.started = true
        yield* Effect.logInfo(
          "The person's members removed this computer, so it stops its work for them before it leaves its lead.",
          { code: "removed_here_stopping", lead: link.lead },
        )
        const removedHere = yield* Effect.serviceOption(RemovedByLead)
        const stopped = Option.isSome(removedHere)
          ? yield* removedHere.value.stopped(personId)
          : false
        yield* stopped
          ? link.close(
              LEAD_CONNECTION_CLOSE.stopped.reason,
              LEAD_CONNECTION_CLOSE.stopped.code,
            )
          : link.close("this computer was removed from the person's computers")
      })
    if (owner.kind === "context_identity") {
      const personId = owner.contextIdentityId
      const database = yield* SqliteGatewayDatabase
      const changes = yield* PubSub.subscribe(
        yield* recordsChangedHubOf(database),
      )
      yield* Effect.forkScoped(
        Effect.forever(
          PubSub.take(changes).pipe(
            Effect.flatMap((batch) =>
              batch.some((change) => change.scope === "computers")
                ? computerRemovedHere(database, {
                    personId,
                    self: input.self,
                  }).pipe(
                    Effect.orElseSucceed(() => false),
                    Effect.flatMap((removed) =>
                      removed ? leaveRemoved(personId) : Effect.void,
                    ),
                  )
                : Effect.void,
            ),
          ),
        ),
      )
    }
    const stillInOrder = Effect.forever(
      Effect.gen(function* () {
        yield* Effect.sleep(DECIDE_EVERY)
        const order = yield* ownerLeadOrder(owner).pipe(Effect.option)
        if (
          Option.isSome(order) &&
          order.value.length > 0 &&
          !order.value.includes(link.lead)
        )
          yield* link.close(
            "the lead is no longer one of the owner's computers",
          )
      }),
    )
    yield* Effect.forkScoped(stillInOrder)
    const why = yield* Effect.raceFirst(
      Effect.forever(Queue.take(link.events).pipe(Effect.flatMap(handle))).pipe(
        Effect.catchCause((cause) =>
          link
            .close(
              `this computer could not take what the lead sent: ${Cause.pretty(cause)}`,
            )
            .pipe(Effect.andThen(Deferred.await(link.closed))),
        ),
      ),
      Deferred.await(link.closed),
    )
    yield* connections.stand(owner, {
      heardAt: Math.max(
        yield* link.heardAt,
        (yield* connections.standingOf(owner)).heardAt,
      ),
    })
    yield* Effect.logInfo("This computer's connection to its lead ended.", {
      lead: link.lead,
      owner: leadOwnerId(owner),
      why,
      reachedLevel: level.reached,
    })
    const removal =
      owner.kind === "context_identity" &&
      (link.closedBy.code === LEAD_CONNECTION_CLOSE.removed.code ||
        link.closedBy.code === LEAD_CONNECTION_CLOSE.stopped.code)
    if (removal) {
      const removed = yield* Effect.serviceOption(RemovedByLead)
      if (Option.isSome(removed)) yield* removed.value.told(link.pair)
    }
    const control = yield* LeadLinkControl
    if (yield* link.wentSilent) yield* control.lose(owner, link.lead, why)
    else yield* control.linkEnded(owner, why)
    return {
      level: level.reached,
      handedTo: removal ? null : Option.getOrNull(handedTo.to),
      from: link.lead,
      why: `the connection to ${link.lead} ended: ${why}`,
    }
  })

const keepRunning = <A, E, R>(
  what: string,
  owner: LeadOwner,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.forever(
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logError(
              `This computer's ${what} stopped; it starts again.`,
              {
                owner: leadOwnerId(owner),
                cause: Cause.pretty(cause),
              },
            ).pipe(Effect.andThen(Effect.sleep(DECIDE_EVERY))),
      ),
    ),
  )

const afterFollow = (
  owner: LeadOwner,
  self: string,
  followed: {
    readonly level: boolean
    readonly handedTo: string | null
    readonly from: string
    readonly why: string
  },
  lookAtStore: Effect.Effect<StoreLook>,
) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    yield* connections.stand(owner, {
      state: "away",
      link: null,
      caughtUp: false,
      message: followed.why,
      ...(followed.handedTo === null || followed.handedTo === self
        ? {}
        : {
            handedTo: followed.handedTo,
            handedAt: yield* Clock.currentTimeMillis,
          }),
    })
    if (followed.handedTo === self) {
      const replica = yield* LeadReplica
      const heard = yield* replica.held(owner)
      const from = followed.from
      const old = yield* surveyLeads({
        owner,
        self,
        computers: [from],
        heard,
        terms: [],
      })
      const backAt = old.find((one) => one.kind === "leads")
      if (backAt !== undefined && backAt.kind === "leads") {
        yield* backAt.link.close(
          "the lead took the lead back, so this computer follows it",
        )
        yield* Effect.logWarning(
          "This computer was handed the lead but the lead that handed it leads again; it follows that lead.",
          { code: "handoff_taken_back", owner: leadOwnerId(owner), lead: from },
        )
        return { kind: "waiting", until: 0 } satisfies Round
      }
      const look = yield* lookAtStore
      if (!look.written) return yield* storeHoldsLeading(owner, look)
      yield* becomeLead(
        owner,
        "The lead handed this computer the lead.",
        "planned",
      )
      return { kind: "leading" } satisfies Round
    }
    if (followed.handedTo !== null) {
      yield* connections.stand(owner, {
        expect: followed.handedTo,
        expectSince: yield* Clock.currentTimeMillis,
      })
      return { kind: "waiting", until: 0 } satisfies Round
    }
    return { kind: "followed", level: followed.level } satisfies Round
  })

const handingOn = (input: {
  readonly owner: LeadOwner
  readonly self: string
  readonly to: string
  readonly since: number
  readonly lookAtStore: Effect.Effect<StoreLook>
}) =>
  Effect.gen(function* () {
    const { owner, self, to } = input
    const connections = yield* LeadConnections
    const replica = yield* LeadReplica
    const now = yield* Clock.currentTimeMillis
    const deadline = input.since + MOVE_WITHIN_MILLIS
    const heard = yield* replica.held(owner)
    const reached = yield* surveyLeads({
      owner,
      self,
      computers: [to],
      heard,
      terms: [],
      within: Duration.millis(
        Math.max(MOVE_DIAL_LEAST_MILLIS, Math.min(1_000, deadline - now)),
      ),
    })
    const welcomed = reached.find((one) => one.kind === "leads")
    if (welcomed !== undefined && welcomed.kind === "leads") {
      yield* (yield* Lead).stepBack(owner)
      yield* connections.stand(owner, {
        state: "connecting",
        lead: to,
        link: null,
        caughtUp: false,
        movingTo: null,
      })
      yield* Effect.logInfo("This computer handed the lead on.", {
        code: "lead_handed_on",
        owner: leadOwnerId(owner),
        to,
        ms: (yield* Clock.currentTimeMillis) - input.since,
      })
      const followed = yield* follow({ owner, link: welcomed.link, self })
      return yield* afterFollow(owner, self, followed, input.lookAtStore)
    }
    if ((yield* Clock.currentTimeMillis) < deadline)
      return {
        kind: "waiting",
        until: (yield* Clock.currentTimeMillis) + MOVE_DIAL_EVERY_MILLIS,
      } satisfies Round
    if ((yield* connections.standingOf(owner)).successorHolds) {
      yield* (yield* Lead).stepBack(owner)
      yield* connections.stand(owner, {
        state: "undecided",
        lead: to,
        link: null,
        caughtUp: false,
        movingTo: null,
        heardAt: yield* Clock.currentTimeMillis,
        message: `This computer handed the lead to ${to}, which holds the hand-off; it follows it once it leads.`,
      })
      yield* Effect.logInfo(
        "The computer this lead handed the lead to holds the hand-off; this computer does not take the lead back and follows it.",
        { code: "handoff_held", owner: leadOwnerId(owner), to },
      )
      return { kind: "waiting", until: 0 } satisfies Round
    }
    if ((yield* Clock.currentTimeMillis) > deadline + MOVE_OVERSHOT_MILLIS) {
      yield* (yield* Lead).stepBack(owner)
      yield* connections.stand(owner, {
        state: "undecided",
        lead: null,
        link: null,
        caughtUp: false,
        movingTo: null,
        surveyedAt: 0,
        heardAt: yield* Clock.currentTimeMillis,
        message: `This computer handed the lead to ${to} and was paused past the move's bound; it asks who leads.`,
      })
      yield* Effect.logInfo(
        "This computer handed the lead on and was paused past the move's bound; it asks who leads instead of taking the lead back.",
        { code: "handoff_overshot", owner: leadOwnerId(owner), to },
      )
      return { kind: "waiting", until: 0 } satisfies Round
    }
    yield* (yield* Lead).takeBack(owner)
    yield* connections.stand(owner, { movingTo: null })
    yield* Effect.logWarning(
      "The computer this lead handed the lead to did not take it in time; this computer leads on in a new term.",
      {
        code: "lead_taken_back",
        owner: leadOwnerId(owner),
        to,
        why: reached.map((one) => (one.kind === "leads" ? "" : one.why)),
      },
    )
    return { kind: "leading" } satisfies Round
  })

type Round =
  | {
      readonly kind: "leading"
      readonly passAgain?: true
      readonly looksUp?: true
    }
  | { readonly kind: "followed"; readonly level: boolean }
  | { readonly kind: "waiting"; readonly until: number | null }

const becomeLead = (
  owner: LeadOwner,
  why: string,
  how: "planned" | "quorum" | "person" | "alone" = "quorum",
) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    const replica = yield* LeadReplica
    const planned = how === "planned"
    const provisionalTerm = how === "person" || how === "alone"
    const was = { ...(yield* connections.standingOf(owner)) }
    if (was.state !== "leading" && !planned)
      yield* replica.repend(owner, (yield* replica.held(owner)).revision)
    if (was.state !== "leading") yield* (yield* Lead).newTerm(owner)
    const self = (yield* (yield* LocalComputerIdentity).current()).computerId
    const { term: heldTerm, revision } = yield* replica.held(owner)
    const previous =
      was.lead ??
      (heldTerm !== null && heldTerm.lead !== self ? heldTerm.lead : null)
    const now = yield* Clock.currentTimeMillis
    yield* connections.stand(owner, {
      state: "leading",
      lead: null,
      link: null,
      resumedFrom: null,
      received: 0,
      caughtUp: true,
      message: undefined,
      personWaits: false,
      manualTakeOver: false,
      autoTakeOverAt: null,
      incompatible: false,
      removedHere: false,
      movingTo: null,
      yieldingTo: null,
      expect: null,
      declinedFrom: null,
      storeStuck: false,
      tickedAt: now,
      ...(was.state === "leading"
        ? {}
        : {
            provisionalUntil: provisionalTerm
              ? now + LEAD_UNHEARD_GRACE_MILLIS
              : 0,
            provisionalAlone: provisionalTerm,
            startedAlone: provisionalTerm && !was.heardAnyPeer,
          }),
    })
    if (was.state === "leading") return revision
    yield* Effect.logInfo("This computer leads its owner's feed.", {
      owner: leadOwnerId(owner),
      why,
      how,
      followed: was.lead,
      heardAt: new Date(was.heardAt).toISOString(),
    })
    yield* (yield* LeadRecordSender).wake(owner)
    yield* announceLeadLinked(yield* SqliteGatewayDatabase, leadOwnerId(owner))
    yield* Effect.forkDetach(
      Effect.all(
        [
          planned
            ? Effect.sleep(PLANNED_RESTATE_AFTER).pipe(
                Effect.andThen(connections.leads(owner)),
                Effect.flatMap((stillLeads) =>
                  stillLeads
                    ? restateConnectionsForTerm({
                        owner,
                        previous,
                        answered: [],
                        cannotLead: [],
                      })
                    : Effect.void,
                ),
              )
            : restateConnectionsForTerm({
                owner,
                previous,
                answered:
                  now - was.surveyedAt < PERSON_SURVEY_FRESH_MILLIS
                    ? was.surveyAnswered
                    : [],
                cannotLead:
                  now - was.surveyedAt < PERSON_SURVEY_FRESH_MILLIS
                    ? was.surveyCannotLead
                    : [],
              }),
          writeStatusForNewOwner(owner),
        ],
        { discard: true },
      ).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "This computer could not state its term's connections or its status as the new lead.",
                { cause: Cause.pretty(cause) },
              ),
        ),
      ),
    )
    return revision
  })

type StoreLook = {
  readonly written: boolean
  readonly waitedMs: number
  readonly late: boolean
}

type StoreProbe = {
  running: Fiber.Fiber<void, unknown> | undefined
  startedAt: number
  failingSince: number | undefined
}

const makeStoreLook = (written: Effect.Effect<void>) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const probe: StoreProbe = {
      running: undefined,
      startedAt: 0,
      failingSince: undefined,
    }
    const looking = yield* Semaphore.make(1)
    return looking.withPermits(1)(
      Effect.gen(function* () {
        if (probe.running === undefined) {
          probe.running = yield* Effect.forkDetach(
            withSqliteTransaction(
              database.db.run(sql`select 1`).pipe(Effect.asVoid),
              database,
            ).pipe(Effect.tap(() => written)),
          )
          probe.startedAt = yield* Clock.currentTimeMillis
        }
        const lookedAt = yield* Clock.currentTimeMillis
        const done = yield* Fiber.await(probe.running).pipe(
          Effect.timeoutOption(STORE_LOOK_WAITS),
        )
        const now = yield* Clock.currentTimeMillis
        const late =
          now - lookedAt >
          Duration.toMillis(STORE_LOOK_WAITS) + STORE_LOOK_LATE_MILLIS
        const waitedMs = now - (probe.failingSince ?? probe.startedAt)
        if (Option.isNone(done)) {
          if (late) probe.startedAt = now
          return { written: false, waitedMs, late } satisfies StoreLook
        }
        probe.running = undefined
        if (Exit.isFailure(done.value)) {
          probe.failingSince ??= probe.startedAt
          return { written: false, waitedMs, late: false } satisfies StoreLook
        }
        probe.failingSince = undefined
        return { written: true, waitedMs, late: false } satisfies StoreLook
      }),
    )
  })

const watchStore = (owner: LeadOwner, lookAtStore: Effect.Effect<StoreLook>) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    yield* Effect.sleep(STORE_WATCH_EVERY)
    const standing = yield* connections.standingOf(owner)
    if (standing.state !== "leading" || standing.movingTo !== null) return
    const look = yield* lookAtStore
    const waitedMs = Math.min(
      look.waitedMs,
      (yield* Clock.currentTimeMillis) - standing.since,
    )
    if (look.late && !look.written) {
      yield* Effect.logInfo(
        "This computer's look at its store woke late, so this computer did not run for a while; the look is not counted against its store.",
        { code: "lead_store_look_late", owner: leadOwnerId(owner), waitedMs },
      )
      return
    }
    if (!look.written && waitedMs >= STORE_STUCK_AFTER_MILLIS)
      yield* stepDownForStore(owner, waitedMs)
  })

const stepDownForStore = (owner: LeadOwner, waitedMs: number) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    const standing = yield* connections.standingOf(owner)
    if (standing.state !== "leading" || standing.movingTo !== null) return
    const seconds = Math.round(waitedMs / 1000)
    yield* Effect.logWarning(
      "This computer's store has not taken a write in time, so it stops leading its owner's feed until its store writes again.",
      { code: "lead_store_stuck", owner: leadOwnerId(owner), waitedMs },
    )
    yield* connections.stand(owner, {
      state: "undecided",
      lead: null,
      link: null,
      caughtUp: false,
      surveyedAt: 0,
      storeStuck: true,
      heardAt: yield* Clock.currentTimeMillis,
      message: `This computer's store has not taken a write for ${seconds} s, so it does not lead until its store writes again.`,
    })
    yield* connections.wakeOwner(owner)
  })

const storeHoldsLeading = (owner: LeadOwner, look: StoreLook) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    yield* connections.stand(owner, {
      state: "away",
      link: null,
      caughtUp: false,
      storeStuck: true,
      manualTakeOver: false,
      autoTakeOverAt: null,
      message: `This computer would lead, but its store has not taken a write for ${Math.round(look.waitedMs / 1000)} s; it leads once its store writes again.`,
    })
    return {
      kind: "waiting",
      until: (yield* Clock.currentTimeMillis) + STORE_LOOKS_AGAIN_MILLIS,
    } satisfies Round
  })

const storeHoldsFollowing = (owner: LeadOwner, look: StoreLook) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    yield* connections.stand(owner, {
      state: "away",
      link: null,
      caughtUp: false,
      storeStuck: true,
      manualTakeOver: false,
      autoTakeOverAt: null,
      message: `This computer's store has not taken a write for ${Math.round(look.waitedMs / 1000)} s, so it neither leads nor follows a lead until its store writes again.`,
    })
    return {
      kind: "waiting",
      until: (yield* Clock.currentTimeMillis) + STORE_LOOKS_AGAIN_MILLIS,
    } satisfies Round
  })

const askWhoLeads = (owner: LeadOwner, why: string) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    const standing = yield* connections.standingOf(owner)
    if (standing.state !== "leading" || standing.movingTo !== null) return
    yield* Effect.logInfo(
      "This computer led its owner's feed before it was away; it asks who leads before it leads again.",
      { code: "lead_returned", owner: leadOwnerId(owner), why },
    )
    yield* connections.stand(owner, {
      state: "undecided",
      lead: null,
      link: null,
      caughtUp: false,
      surveyedAt: 0,
      heardAt: yield* Clock.currentTimeMillis,
      message: `This computer asks who leads: ${why}.`,
    })
    yield* connections.wakeOwner(owner)
  })

export const askWhoLeadsAfterAway = (why: string) =>
  Effect.gen(function* () {
    const connections = yield* Effect.serviceOption(LeadConnections)
    if (Option.isNone(connections)) return
    const users = yield* OuterUsersRepository
    yield* Effect.forEach(
      yield* users.listActivePersons(),
      (personId) =>
        Effect.gen(function* () {
          const owner = personRef(personId)
          if (!(yield* paired(owner))) return
          yield* askWhoLeads(owner, why)
        }),
      { discard: true },
    ).pipe(Effect.provideService(LeadConnections, connections.value))
  })

const paired = (owner: LeadOwner) =>
  pairedComputers(owner).pipe(
    Effect.map((computers) => computers.length > 0),
    Effect.orElseSucceed(() => false),
  )

type DisplacedTold = {
  readonly at: number
  readonly every: number
  readonly answer: string
}

type DisplacedAnswer = Effect.Success<ReturnType<typeof tellDisplaced>>

const tellDisplacedLeads = (input: {
  readonly owner: LeadOwner
  readonly self: string
  readonly computers: ReadonlyArray<string>
  readonly served: ReadonlySet<string>
  readonly toldAt: Map<string, DisplacedTold>
  readonly now: number
}) =>
  Effect.gen(function* () {
    for (const computer of input.toldAt.keys())
      if (!input.computers.includes(computer)) input.toldAt.delete(computer)
    const due = input.computers.filter((computer) => {
      const told = input.toldAt.get(computer)
      return told === undefined || input.now - told.at >= told.every
    })
    if (due.length === 0) return
    const replica = yield* LeadReplica
    const heard = yield* replica.held(input.owner)
    const terms = (yield* replica.terms(input.owner)).filter(
      (term) =>
        heard.term === null ||
        term.term < heard.term.term ||
        (term.term === heard.term.term && term.lead !== heard.term.lead),
    )
    yield* Effect.forEach(
      due,
      (computer) =>
        Effect.gen(function* () {
          const told = new Set([input.self])
          const answers: Array<DisplacedAnswer> = []
          let next: string | null = computer
          while (
            next !== null &&
            !told.has(next) &&
            answers.length <= DISPLACED_TOLD_REDIRECTS
          ) {
            told.add(next)
            const answer: DisplacedAnswer = yield* tellDisplaced({
              owner: input.owner,
              self: input.self,
              computer: next,
              heard,
              terms,
            })
            answers.push(answer)
            next =
              answer.kind === "follows" &&
              answer.follows !== null &&
              !input.served.has(answer.follows)
                ? answer.follows
                : null
          }
          const answer = answers[0]
          if (answer === undefined) return
          const before = input.toldAt.get(computer)
          const every =
            answer.kind !== "leads"
              ? DISPLACED_TOLD_EVERY_MILLIS
              : before?.answer === "leads"
                ? Math.min(before.every * 2, DISPLACED_IGNORED_MOST_MILLIS)
                : DISPLACED_IGNORED_EVERY_MILLIS
          input.toldAt.set(computer, {
            at: input.now,
            every,
            answer: answer.kind,
          })
          if (before?.answer !== answer.kind)
            yield* Effect.logInfo(
              answer.kind === "leads"
                ? "This computer leads in a standing term that took the lead from a computer without a hand-off and told it so, but that computer goes on leading, so this computer tells it less often."
                : "This computer leads in a standing term that took the lead from a computer without a hand-off and told it so, and the lead that computer follows too.",
              {
                code: "lead_told_displaced",
                owner: leadOwnerId(input.owner),
                computer,
                answer: answer.kind,
                told: [...told].filter((one) => one !== input.self),
                nextInMs: every,
              },
            )
        }),
      { concurrency: "unbounded", discard: true },
    )
  }).pipe(
    Effect.catch((failed) =>
      Effect.logWarning(
        "This computer could not tell the computers it took the lead from without a hand-off; it tells them in a later round.",
        {
          code: "lead_displaced_untold",
          owner: leadOwnerId(input.owner),
          cause: failed.message,
        },
      ),
    ),
  )

const displacedHoldOf = (input: {
  readonly owner: LeadOwner
  readonly standing: Standing
  readonly paired: ReadonlyArray<string>
  readonly now: number
}) =>
  Effect.gen(function* () {
    const by = input.standing.displacedBy
    if (by === null) return null
    const heardAt = input.standing.displacedHeardAt
    const kept = input.paired.includes(by)
    if (kept && input.now - heardAt < LEAD_UNHEARD_GRACE_MILLIS)
      return { by, heardAt }
    const connections = yield* LeadConnections
    const live = yield* connections.standingOf(input.owner)
    if (live.displacedBy !== by || live.displacedHeardAt !== heardAt)
      return null
    yield* connections.stand(input.owner, {
      displacedBy: null,
      displacedHeardAt: 0,
    })
    yield* Effect.logInfo(
      kept
        ? "The computer that took the lead from this computer without a hand-off has been silent for the grace, so this computer may lead again on the usual rules."
        : "The computer that took the lead from this computer without a hand-off is no longer one of the person's computers, so this computer may lead again on the usual rules.",
      {
        code: kept ? "displaced_hold_lapsed" : "displaced_hold_dropped",
        owner: leadOwnerId(input.owner),
        by,
        heardAt: new Date(heardAt).toISOString(),
      },
    )
    return null
  })

const roundOf = (input: {
  readonly owner: LeadOwner
  readonly self: string
  readonly paired: ReadonlyArray<string>
  readonly lookAtStore: Effect.Effect<StoreLook>
  readonly lookedUpAt: Map<string, number>
  readonly displacedTerms: DisplacedTerms
  readonly toldAt: Map<string, DisplacedTold>
}) =>
  Effect.gen(function* () {
    const { owner, self } = input
    const connections = yield* LeadConnections
    const replica = yield* LeadReplica
    const order = yield* ownerLeadOrder(owner)
    const standing = { ...(yield* connections.standingOf(owner)) }
    if ((yield* connections.asleep) && standing.state !== "leading")
      return { kind: "waiting", until: null } satisfies Round
    const manualTakeOver = standing.manualTakeOver
    if (standing.personWaits || manualTakeOver)
      yield* connections.stand(owner, {
        personWaits: false,
        manualTakeOver: false,
      })
    if (standing.movingTo !== null)
      return yield* handingOn({
        owner,
        self,
        to: standing.movingTo,
        since: standing.movingSince,
        lookAtStore: input.lookAtStore,
      })
    const leading = standing.state === "leading"
    const stuckLook =
      !leading && standing.storeStuck
        ? Option.some(yield* input.lookAtStore)
        : Option.none<StoreLook>()
    const storeStuck = Option.isSome(stuckLook) && !stuckLook.value.written
    if (Option.isSome(stuckLook) && stuckLook.value.written)
      yield* connections.stand(owner, { storeStuck: false })
    const roundStartedAt = yield* Clock.currentTimeMillis
    const prior =
      !leading && owner.kind === "context_identity"
        ? (yield* replica.held(owner)).term
        : null
    const waitForLead =
      prior !== null &&
      prior.lead !== self &&
      order.includes(prior.lead) &&
      (yield* leadGrantedOfflineAccess(leadOwnerId(owner), prior))
    const expecting =
      standing.expect !== null &&
      roundStartedAt - standing.expectSince < EXPECT_WITHIN
    const displacedHold = yield* displacedHoldOf({
      owner,
      standing,
      paired: input.paired,
      now: roundStartedAt,
    })
    if (
      !leading &&
      (standing.personWaits || manualTakeOver) &&
      (manualTakeOver || displacedHold === null) &&
      (!waitForLead || manualTakeOver) &&
      !expecting &&
      !standing.surveyFoundLead &&
      roundStartedAt - standing.surveyedAt < PERSON_SURVEY_FRESH_MILLIS &&
      (yield* replica.held(owner)).term !== null
    ) {
      const look = yield* input.lookAtStore
      if (!look.written) return yield* storeHoldsLeading(owner, look)
      yield* becomeLead(
        owner,
        manualTakeOver
          ? "The person took over as lead on this computer."
          : "A person is waiting on this computer and its last look reached no lead.",
        "person",
      )
      return { kind: "leading" } satisfies Round
    }
    const everyone = [...new Set([...order, ...input.paired])].filter(
      (computer) => computer !== self,
    )
    const quorum = Math.floor((everyone.length + 1) / 2) + 1
    if (
      leading &&
      standing.provisionalAlone &&
      !standing.switching &&
      standing.movingTo === null
    ) {
      const followers = yield* connections.presentLevel(owner)
      if (1 + followers.length >= quorum) {
        yield* connections.stand(owner, {
          provisionalAlone: false,
          provisionalUntil: 0,
        })
        standing.provisionalAlone = false
        standing.provisionalUntil = 0
        yield* Effect.logInfo(
          "This computer's provisional term reached a quorum and now stands.",
          {
            code: "provisional_graduated",
            owner: leadOwnerId(owner),
            present: followers.length,
            quorum,
          },
        )
      }
    }
    const provisional =
      leading &&
      (standing.provisionalAlone || roundStartedAt < standing.provisionalUntil)
    const selfRank = rankIn(order, self)
    const onlyAbove = leading && !provisional
    const served = onlyAbove
      ? new Set((yield* connections.present(owner)).map((one) => one.computer))
      : new Set<string>()
    if (onlyAbove)
      yield* tellDisplacedLeads({
        owner,
        self,
        computers: yield* displacedLeads({
          database: yield* SqliteGatewayDatabase,
          owner,
          self,
          computers: everyone.filter(
            (computer) =>
              !served.has(computer) && rankIn(order, computer) > selfRank,
          ),
          read: input.displacedTerms,
        }),
        served,
        toldAt: input.toldAt,
        now: roundStartedAt,
      })
    const above = onlyAbove
      ? everyone.filter(
          (computer) =>
            rankIn(order, computer) < selfRank && !served.has(computer),
        )
      : everyone
    const going =
      onlyAbove && above.length > 0
        ? yield* goingComputers(owner, above)
        : Option.none<Set<string>>()
    const candidates = above.filter(
      (computer) =>
        Option.isNone(going) ||
        !going.value.has(computer) ||
        roundStartedAt - (input.lookedUpAt.get(computer) ?? 0) >=
          GOING_LOOKS_UP_EVERY_MILLIS,
    )
    if (onlyAbove)
      for (const computer of candidates)
        input.lookedUpAt.set(computer, roundStartedAt)
    if (leading && candidates.length === 0)
      return (
        above.length > 0
          ? { kind: "leading", looksUp: true }
          : { kind: "leading" }
      ) satisfies Round
    const heard = yield* replica.held(owner)
    const terms = (yield* replica.terms(owner)).filter(
      (term) =>
        heard.term === null ||
        term.term < heard.term.term ||
        (term.term === heard.term.term && term.lead !== heard.term.lead),
    )
    const surveyed = yield* surveyLeads({
      owner,
      self,
      computers: candidates,
      heard,
      terms,
      order,
      declinedFrom: standing.declinedFrom,
      redirectsTo: (computer: string) =>
        !onlyAbove ||
        (rankIn(order, computer) < selfRank && !served.has(computer)),
    })
    if (
      owner.kind === "context_identity" &&
      (yield* computerRemovedHere(yield* SqliteGatewayDatabase, {
        personId: owner.contextIdentityId,
        self,
      }))
    ) {
      yield* Effect.forEach(
        surveyed,
        (one) =>
          one.kind === "leads"
            ? one.link.close(REMOVED_HERE_MESSAGE)
            : Effect.void,
        { discard: true },
      )
      return {
        kind: "waiting",
        until: yield* Clock.currentTimeMillis,
      } satisfies Round
    }
    const reached: Array<(typeof surveyed)[number]> = []
    const passedOver: Array<(typeof surveyed)[number]> = []
    const passedOverBeaten: Array<string> = []
    for (const one of surveyed) {
      if (one.kind !== "leads" || !one.provisional) {
        reached.push(one)
        continue
      }
      if (leading && !provisional) {
        passedOver.push(one)
        passedOverBeaten.push(one.computer)
        continue
      }
      const shared = yield* sharedWithLead(owner, one.link)
      const diverged =
        shared.revision < heard.revision ||
        (shared.revision === heard.revision && shared.chain !== heard.chain)
      const selfAhead = Math.max(0, heard.revision - shared.revision)
      const peerAhead = Math.max(0, one.link.welcome.revision - shared.revision)
      const selfBeatsPeer =
        selfAhead > peerAhead ||
        (selfAhead === peerAhead && selfRank < rankIn(order, one.computer))
      const canFollow = provisional
        ? !selfBeatsPeer
        : !diverged || !selfBeatsPeer
      if (canFollow) {
        reached.push(one)
      } else {
        passedOver.push(one)
        passedOverBeaten.push(one.computer)
      }
    }
    yield* Effect.forEach(
      passedOver,
      (one) =>
        one.kind === "leads"
          ? one.link
              .close(
                "this computer does not follow a provisional lead: it leads in a standing term or holds entries that lead lacks",
              )
              .pipe(
                Effect.andThen(
                  Effect.logInfo(
                    "This computer reached a provisional lead and does not follow it.",
                    {
                      code: "provisional_lead_passed_over",
                      owner: leadOwnerId(owner),
                      lead: one.computer,
                      leading,
                      heard: heard.revision,
                      shared: one.link.welcome.shared.revision,
                    },
                  ),
                ),
              )
          : Effect.void,
      { discard: true },
    )
    const incompatible = reached.some((one) => one.kind === "incompatible")
    if (!leading)
      yield* connections.stand(owner, {
        surveyedAt: yield* Clock.currentTimeMillis,
        surveyFoundLead:
          incompatible || reached.some((one) => one.kind === "leads"),
        ...(incompatible ? { heardAt: yield* Clock.currentTimeMillis } : {}),
        surveyAnswered: surveyed.flatMap((one) =>
          one.kind === "unreached" || (one.kind === "follows" && one.cannotLead)
            ? []
            : [one.computer],
        ),
        surveyCannotLead: surveyed.flatMap((one) =>
          one.kind === "follows" && one.cannotLead ? [one.computer] : [],
        ),
      })
    const now = yield* Clock.currentTimeMillis
    const latestStanding = yield* connections.standingOf(owner)
    const personWaitsNow = standing.personWaits || latestStanding.personWaits
    const manualTakeOverNow = manualTakeOver || latestStanding.manualTakeOver
    if (latestStanding.personWaits || latestStanding.manualTakeOver)
      yield* connections.stand(owner, {
        personWaits: false,
        manualTakeOver: false,
      })
    const handedOn = yield* handOffAtTop(owner, heard.revision)
    const handedTo =
      handedOn === self && !(yield* takenThrough(owner, self, heard.revision))
        ? null
        : (handedOn ?? null)
    const restored =
      input.paired.length === 0
        ? yield* restoredHere(owner, self)
        : NOT_RESTORED
    const choice = chooseLead({
      order,
      self,
      reached,
      handoverPending: restored.handoverPending,
      held: heard,
      handedTo,
      heardAt: standing.heardAt,
      now,
      personWaits: personWaitsNow,
      manualTakeOver: manualTakeOverNow,
      expect: expecting ? standing.expect : null,
      passedOver: passedOver.map((one) => one.computer),
      passedOverBeaten,
      declinedFrom: standing.declinedFrom,
    })
    yield* Effect.forEach(
      reached,
      (one) =>
        one.kind === "leads" &&
        (choice.kind !== "follow" || choice.reached !== one)
          ? one.link.close("this computer follows another lead")
          : Effect.void,
      { discard: true },
    )
    if (choice.kind === "follow" && storeStuck && Option.isSome(stuckLook)) {
      yield* choice.reached.link.close(
        "this computer's store takes no write, so it follows no lead until it does",
      )
      return yield* storeHoldsFollowing(owner, stuckLook.value)
    }
    if (choice.kind === "follow") {
      if (standing.displacedBy === choice.reached.computer)
        yield* connections.stand(owner, {
          displacedBy: null,
          displacedHeardAt: 0,
        })
      const link = choice.reached.link
      const shared = yield* sharedWithLead(owner, link)
      const tail =
        shared.revision < heard.revision ||
        (shared.revision === heard.revision && shared.chain !== heard.chain)
      if (leading && tail && provisional && !choice.reached.provisional) {
        const holdsUntil = now + LEAD_UNHEARD_GRACE_MILLIS
        if (holdsUntil > standing.provisionalUntil) {
          yield* connections.stand(owner, { provisionalUntil: holdsUntil })
          yield* Effect.logInfo(
            "This computer leads provisionally and reached a standing lead; its term stays provisional while it passes its entries on to that lead.",
            {
              code: "provisional_holds",
              owner: leadOwnerId(owner),
              lead: choice.reached.computer,
              until: new Date(holdsUntil).toISOString(),
            },
          )
        }
      }
      if (leading && tail)
        yield* connections.stand(owner, { yieldingTo: link.lead })
      const leadHere = yield* Lead
      const passed =
        leading && tail
          ? yield* passTailWhileLeading(owner, link).pipe(
              Effect.onInterrupt(() =>
                connections.stand(owner, { yieldingTo: null }),
              ),
            )
          : Option.none<TailPassed>()
      if (leading && tail && Option.isNone(passed)) {
        yield* connections.stand(owner, { yieldingTo: null })
        yield* link.close("this computer could not pass its term on yet")
        return { kind: "leading", passAgain: true } satisfies Round
      }
      const followed = yield* Effect.gen(function* () {
        if (leading)
          yield* Effect.logInfo(
            "This computer stops leading its owner's feed and follows the lead it reached: one that ranks above it, or a standing lead while this computer led only provisionally.",
            {
              owner: leadOwnerId(owner),
              lead: choice.reached.computer,
              provisional,
              leadProvisional: choice.reached.provisional,
            },
          )
        if (Option.isNone(passed))
          yield* connections.stand(owner, {
            state: "connecting",
            lead: choice.reached.computer,
            link: null,
            caughtUp: false,
          })
        return yield* Option.isSome(passed)
          ? follow({ owner, link, self, passed: passed.value })
          : follow({ owner, link, self })
      }).pipe(
        Option.isSome(passed)
          ? Effect.onError(() =>
              leadHere.stepBack(owner).pipe(
                Effect.andThen(
                  connections.stand(owner, {
                    switching: false,
                    yieldingTo: null,
                  }),
                ),
              ),
            )
          : (effect) => effect,
      )
      return yield* afterFollow(owner, self, followed, input.lookAtStore)
    }
    if (leading)
      return (
        onlyAbove ? { kind: "leading", looksUp: true } : { kind: "leading" }
      ) satisfies Round
    const reasons = reached.flatMap((one) =>
      one.kind === "leads" ? [] : [one.why],
    )
    if (
      choice.kind === "lead" &&
      displacedHold !== null &&
      !manualTakeOverNow &&
      handedTo !== self
    ) {
      yield* connections.stand(owner, {
        state: "away",
        link: null,
        caughtUp: false,
        noLead: true,
        incompatible: false,
        autoTakeOverAt: null,
        message: `No lead is in reach: ${displacedHold.by} took the lead from this computer without a hand-off and told it so ${Math.round((now - displacedHold.heardAt) / 1000)} s ago, and this computer does not reach it, so it leads no term of its own until ${displacedHold.by} has been silent for ${LEAD_UNHEARD_GRACE_MILLIS / 1000} s.`,
      })
      return {
        kind: "waiting",
        until: Math.min(
          now + DISPLACED_HOLD_LOOKS_EVERY_MILLIS,
          displacedHold.heardAt + LEAD_UNHEARD_GRACE_MILLIS,
        ),
      } satisfies Round
    }
    if (choice.kind === "wait") {
      yield* connections.stand(owner, {
        state: "away",
        link: null,
        caughtUp: false,
        incompatible,
        autoTakeOverAt: null,
        message: incompatible
          ? choice.why
          : `No lead is in reach: ${choice.why}`,
      })
      return {
        kind: "waiting",
        until: now + choice.retryMillis,
      } satisfies Round
    }
    if (
      waitForLead &&
      !manualTakeOverNow &&
      choice.how !== "planned" &&
      prior.lead === heard.term?.lead &&
      !surveyed.some(
        (one) =>
          one.computer === prior.lead &&
          one.kind === "follows" &&
          one.cannotLead,
      )
    ) {
      yield* connections.stand(owner, {
        state: "away",
        link: null,
        caughtUp: false,
        noLead: true,
        incompatible: false,
        autoTakeOverAt: null,
        message:
          "The lead is unreachable. This computer can keep working locally and use any unexpired offline permissions.",
      })
      return { kind: "waiting", until: now + 5000 } satisfies Round
    }
    if (choice.at <= now) {
      if (!leading) {
        const look = yield* input.lookAtStore
        if (!look.written) return yield* storeHoldsLeading(owner, look)
      }
      yield* becomeLead(owner, choice.why, choice.how)
      return { kind: "leading" } satisfies Round
    }
    yield* connections.stand(owner, {
      state: "away",
      link: null,
      caughtUp: false,
      noLead: true,
      incompatible: false,
      autoTakeOverAt: choice.at,
      message: `No lead is in reach (${reasons.join("; ") || "no other computer answered"}). ${choice.why}`,
    })
    return { kind: "waiting", until: choice.at } satisfies Round
  })

const runOwner = (owner: LeadOwner, self: string) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    let failures = 0
    let records = false
    const takeRecords = Effect.gen(function* () {
      if (records) return
      records = true
      if (owner.kind === "context_identity")
        yield* Effect.forkChild(
          catchUpUsage(owner.contextIdentityId).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning(
                    "This computer could not bring its earlier usage to the person's other computers.",
                    { cause: Cause.pretty(cause) },
                  ),
            ),
          ),
        )
      yield* Effect.forkChild(
        keepRunning("record intake", owner, runLeadRecordIntake(owner)),
      )
    })
    let lastTick = yield* Clock.currentTimeMillis
    const lookAtStore = yield* makeStoreLook(
      connections
        .standingOf(owner)
        .pipe(
          Effect.flatMap((standing) =>
            standing.storeStuck
              ? connections
                  .stand(owner, { storeStuck: false })
                  .pipe(Effect.andThen(connections.wakeOwner(owner)))
              : Effect.void,
          ),
        ),
    )
    const lookedUpAt = new Map<string, number>()
    const displacedTerms = displacedTermsUnread()
    const toldAt = new Map<string, DisplacedTold>()
    yield* Effect.forkChild(
      keepRunning("store watch", owner, watchStore(owner, lookAtStore)),
    )
    const backoff = () =>
      Duration.millis(
        BACKOFF_MILLIS[Math.min(failures, BACKOFF_MILLIS.length - 1)] ?? 5_000,
      )
    for (;;) {
      const heldUntil = yield* connections.heldUntil
      const heldNow = yield* Clock.currentTimeMillis
      if (heldNow < heldUntil) {
        yield* Effect.sleep(
          Duration.millis(Math.min(HOLD_POLL_MILLIS, heldUntil - heldNow)),
        )
        continue
      }
      const paired = yield* pairedComputers(owner).pipe(
        Effect.map(Option.some),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "This computer could not read its owner's computers.",
                { cause: Cause.pretty(cause) },
              ).pipe(Effect.as(Option.none<ReadonlyArray<string>>())),
        ),
      )
      if (Option.isNone(paired)) {
        yield* Effect.sleep(DECIDE_EVERY)
        continue
      }
      if (
        owner.kind === "context_identity" &&
        (yield* computerRemovedHere(yield* SqliteGatewayDatabase, {
          personId: owner.contextIdentityId,
          self,
        }))
      ) {
        const removedHere = yield* Effect.serviceOption(RemovedByLead)
        if (Option.isSome(removedHere) && owner.kind === "context_identity")
          yield* removedHere.value.found(owner.contextIdentityId)
        yield* connections.stand(owner, {
          state: "away",
          lead: null,
          link: null,
          caughtUp: false,
          removedHere: true,
          autoTakeOverAt: null,
          manualTakeOver: false,
          message: REMOVED_HERE_MESSAGE,
        })
        yield* Effect.sleep(DECIDE_EVERY)
        continue
      }
      const restored =
        paired.value.length === 0
          ? yield* restoredHere(owner, self)
          : NOT_RESTORED
      if (
        paired.value.length === 0 &&
        !restored.handoverPending &&
        (yield* onlyComputerOfOrder(owner, self, restored.replaced))
      ) {
        failures = 0
        const revision = yield* becomeLead(
          owner,
          "This computer is the owner's only computer.",
        )
        if (!records)
          yield* setIntakeLookedThrough(
            yield* SqliteGatewayDatabase,
            leadOwnerId(owner),
            revision,
          )
        yield* connections.stand(owner, {
          tickedAt: yield* Clock.currentTimeMillis,
        })
        yield* Effect.raceFirst(
          Effect.sleep(DECIDE_EVERY),
          connections.wokenFor(owner),
        )
        continue
      }
      yield* takeRecords
      const round = yield* Effect.scoped(
        roundOf({
          owner,
          self,
          paired: paired.value,
          lookAtStore,
          lookedUpAt,
          displacedTerms,
          toldAt,
        }),
      ).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "This computer could not find its owner's lead this round.",
                { owner: leadOwnerId(owner), cause: Cause.pretty(cause) },
              ).pipe(Effect.as<Round>({ kind: "waiting", until: null })),
        ),
      )
      if (round.kind === "leading") {
        failures = 0
        const tickNow = yield* Clock.currentTimeMillis
        const stalled =
          tickNow - (yield* connections.standingOf(owner)).tickedAt
        if (stalled > LEAD_STALE_AFTER_MILLIS) {
          yield* askWhoLeads(
            owner,
            `this computer did not run for ${Math.round(stalled / 1000)} s`,
          )
          continue
        }
        lastTick = tickNow
        yield* connections.stand(owner, { tickedAt: lastTick })
        const currentStanding = yield* connections.standingOf(owner)
        const provisional =
          currentStanding.provisionalAlone ||
          lastTick < currentStanding.provisionalUntil
        yield* Effect.raceFirst(
          Effect.sleep(
            "passAgain" in round
              ? PASS_AGAIN_AFTER
              : provisional
                ? PROVISIONAL_LOOKS_EVERY
                : "looksUp" in round
                  ? LOOKS_UP_EVERY
                  : DECIDE_EVERY,
          ),
          connections.wokenFor(owner),
        )
        const gap = (yield* Clock.currentTimeMillis) - lastTick
        if (gap > LEAD_STALE_AFTER_MILLIS)
          yield* askWhoLeads(
            owner,
            `this computer did not run for ${Math.round(gap / 1000)} s`,
          )
        continue
      }
      if (round.kind === "followed" && round.level) failures = 0
      else failures += 1
      const pause =
        (yield* connections.linkedTo(owner)) !== undefined
          ? Duration.millis(RECONNECT_EVERY_MILLIS)
          : backoff()
      const now = yield* Clock.currentTimeMillis
      const wait =
        round.kind === "waiting" && round.until !== null
          ? Duration.millis(
              Math.max(
                0,
                Math.min(Duration.toMillis(pause), round.until - now),
              ),
            )
          : pause
      yield* Effect.raceFirst(Effect.sleep(wait), connections.wokenFor(owner))
    }
  })

const decodeOwnerOf = (json: string) =>
  Schema.decodeUnknownOption(
    Schema.fromJsonString(
      Schema.Struct({ body: Schema.Struct({ owner: LeadOwnerSchema }) }),
    ),
  )(json).pipe(Option.map((found) => found.body.owner))

const ownersWithWaitingWork = (self: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const known = yield* database.db
      .select({ owner: outerRecords.owner })
      .from(outerRecords)
      .groupBy(outerRecords.owner)
      .all()
    const records: Array<{ readonly recordJson: string }> = []
    for (const { owner } of known) {
      const waiting = yield* database.db
        .select({ recordJson: outerRecords.recordJson })
        .from(outerRecords)
        .where(
          and(
            eq(outerRecords.owner, owner),
            gte(outerRecords.position, RECORD_PENDING_POSITION),
            eq(outerRecords.state, "pending"),
            eq(outerRecords.authorComputerId, self),
          ),
        )
        .limit(1)
        .get()
      if (waiting !== undefined) records.push(waiting)
    }
    const writes = yield* database.db
      .select({ writeJson: outerLeadWriteOutbox.writeJson })
      .from(outerLeadWriteOutbox)
      .groupBy(outerLeadWriteOutbox.owner)
      .all()
    const owners: Array<LeadOwner> = []
    for (const json of [
      ...records.map((row) => row.recordJson),
      ...writes.map((row) => row.writeJson),
    ])
      owners.push(...Option.toArray(decodeOwnerOf(json)))
    return owners
  })

export const startLeadConnections = Effect.gen(function* () {
  const self = (yield* (yield* LocalComputerIdentity).current()).computerId
  const users = yield* OuterUsersRepository
  const connections = yield* LeadConnections
  const control = yield* LeadLinkControl
  const sender = yield* LeadRecordSender
  yield* Effect.forkScoped(
    Effect.gen(function* () {
      let last = yield* Clock.currentTimeMillis
      for (;;) {
        yield* Effect.sleep(PAUSE_TICK)
        const now = yield* Clock.currentTimeMillis
        if (now - last > LEAD_STALE_AFTER_MILLIS)
          yield* connections.pausedFor(now - last)
        last = now
      }
    }),
  )
  const running = yield* FiberMap.make<string>()
  const senders = yield* FiberMap.make<string>()
  const sending = (owner: LeadOwner) =>
    FiberMap.run(
      senders,
      leadOwnerId(owner),
      keepRunning(
        "record sender",
        owner,
        runLeadRecordSender(
          owner,
          connections
            .standingOf(owner)
            .pipe(
              Effect.map(
                (standing) =>
                  standing.state === "leading" ||
                  (standing.state === "following" && standing.link !== null),
              ),
            ),
        ),
      ),
      { onlyIfMissing: true },
    )
  const waitingOwners = yield* sender.ownersWaiting
  yield* Effect.forkScoped(
    Effect.forever(PubSub.take(waitingOwners).pipe(Effect.flatMap(sending))),
  )
  yield* ownersWithWaitingWork(self).pipe(
    Effect.flatMap((owners) => Effect.forEach(owners, sending)),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "This computer could not list whose records wait to be sent; they are sent once another record of theirs waits.",
        { cause: Cause.pretty(cause) },
      ),
    ),
  )
  const followed = new Set<string>()
  const settle = Effect.gen(function* () {
    const persons = yield* users.listActivePersons()
    for (const personId of persons) {
      if (followed.has(personId)) continue
      followed.add(personId)
      const owner = personRef(personId)
      yield* sending(owner)
      yield* FiberMap.run(
        running,
        personId,
        runOwner(owner, self).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logError("This computer stopped following its lead.", {
                  owner: personId,
                  cause: Cause.pretty(cause),
                }),
          ),
        ),
      )
    }
    for (const personId of followed)
      if (!persons.includes(personId)) {
        followed.delete(personId)
        yield* FiberMap.remove(running, personId)
        yield* connections.stand(personRef(personId), {
          state: "undecided",
          lead: null,
          link: null,
          caughtUp: false,
        })
        const held = yield* connections.linkedTo(personRef(personId))
        if (held !== undefined)
          yield* control.lose(
            personRef(personId),
            held,
            "this computer no longer follows this person's feeds",
          )
      }
  })
  yield* settle
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.raceFirst(Effect.sleep(DECIDE_EVERY), connections.woken).pipe(
        Effect.andThen(settle),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "This computer could not list whose feeds it follows.",
                {
                  cause: Cause.pretty(cause),
                },
              ),
        ),
      ),
    ),
  )
})

const JOIN_LEVEL_WITHIN = Duration.seconds(10)

export const followJoinedLead = (owner: LeadOwner, lead: string) =>
  Effect.serviceOption(LeadConnections).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (connections) =>
          Effect.gen(function* () {
            const standing = yield* connections.standingOf(owner)
            if (standing.state === "leading")
              yield* connections.stand(owner, {
                state: "connecting",
                lead,
                caughtUp: false,
              })
            yield* connections.wake
            yield* connections
              .joined(owner)
              .pipe(Effect.timeoutOption(JOIN_LEVEL_WITHIN))
          }),
      }),
    ),
  )

export const followNewOwner = Effect.serviceOption(LeadConnections).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.void,
      onSome: (connections) => connections.wake,
    }),
  ),
)
