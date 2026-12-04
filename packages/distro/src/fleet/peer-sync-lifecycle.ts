import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { withoutExchangeOnUpdateProbation } from "#outer/gateway/update-probation"
import { personRef } from "@outer/gate/contracts/context-identity"
import { SpaceRulesDerivation } from "#outer/spaces/space-rules-derivation-service"
import { SpaceConverge } from "#outer/spaces/space-converge-service"
import { convergeAfterSettledRoot } from "#outer/spaces/default-root"
import { followTaskVersions } from "#outer/fleet/task-versions-here"
import {
  FleetPeerDriver,
  makeRequiredFleetDriver,
  roundGoesOn,
} from "#outer/fleet/required-driver"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { AttemptWakes } from "#outer/execution-host/attempt-wakes"
import { SpaceOwnPlaceRevisions } from "#outer/execution-host/space-own-places"
import { PeerSyncRounds } from "#outer/fleet/peer-sync-rounds"
import type { FleetSpaceReplicationRule } from "@outer/gate/contracts/fleet-replication-law"
import { and, asc, eq } from "drizzle-orm"
import { ownersOfPerson } from "#outer/fleet/feed-owners"
import { feedRoundsOf } from "#outer/fleet/feed-rounds"
import {
  feedConnectionAnnounced,
  liveFeedConnection,
  recordsUntakenBy,
} from "#outer/fleet/feed-socket"
import { startFleetFeeds } from "#outer/fleet/peer-feed"
import {
  Cause,
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  PubSub,
  Queue,
  Ref,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { feedPresenceWithin } from "#outer/fleet/feed-presence"
import { type JournalSeatedFamily } from "#outer/journal/entry"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  FleetPeerSyncClient,
  FleetPeerSyncClientError,
} from "#outer/fleet/peer-sync-client"
import { FleetReplicaPolicyRefresh } from "#outer/fleet/replica-policy-refresh"
import { ComputerCertification } from "#outer/fleet/computer-certification"
import { reconcilePublishedFleetRoster } from "#outer/fleet/local-fleet-roster"
import { FleetRosterServiceError } from "#outer/fleet/roster-service"
import { PAIRING_SETTLES_WITHIN_MILLIS } from "#outer/computers/pairing-settles"
import { PeerDial } from "#outer/fleet/peer-dial"
import { watchedGatewayInstances } from "#outer/fleet/gateway-instance"
import { FleetSpaceCredentialAuthority } from "#outer/fleet/space-credential-authority"
import { FleetMembership } from "#outer/computers/fleet-membership"
import { outerSpaceMounts } from "#outer/database/space-mount-schema"
import { accountSpaceIdOf } from "@outer/gate/contracts/space-rules"
import { JournalReader } from "#outer/journal/read"
import {
  SpaceMountSetSchema,
  spaceMountSetKind,
} from "#outer/spaces/space-mount-stream"
import { SeatPlacement } from "#outer/fleet/seat-placement"
import { SpaceFolderSetAside } from "#outer/spaces/space-folder-set-aside"
import {
  COMPUTER_HEARTBEAT_MILLIS,
  ComputerAvailability,
} from "#outer/fleet/computer-availability"
import {
  FLEET_ROUND_SPACING_MILLIS,
  announceFleetChange,
  convergenceOwedNow,
  type FleetChange,
  type FleetRound,
  headArrived,
  openFleetChanges,
  pullSpacesFirst,
  roundsOnChange,
  takeConvergenceOwed,
} from "#outer/fleet/fleet-changes"

const TASK_RECORD_FAMILY: JournalSeatedFamily = "task"
const FEED_TASKS_WAIT = "5 seconds"
const PRESENCE_AFTER_HEARD_MILLIS = 2_500
const PRESENCE_WHILE_MISSED_MILLIS = 2_000
const PRESENCE_WHILE_ATTENDED_MILLIS = 5_000
const FEED_PRESENCE_STANDS_IN_MILLIS = 75_000
const PRESENCE_FAST_AFTER_MISS_MILLIS = 60_000
type FleetFactSyncSubscriptionStatus =
  | "converged"
  | "lagging"
  | "quarantined"
  | "refused"
  | "unavailable"
  | "unpaired"

type PeerResult = {
  readonly computerId: string
  readonly authorComputerId: string
  readonly recordFamily: FleetSpaceReplicationRule["recordFamily"]
  readonly recordSchemaVersion: string
  readonly status: FleetFactSyncSubscriptionStatus
  readonly streams: number
  readonly admitted: number
}

export type FleetPeerSyncSpaceResult =
  | { readonly spaceId: string; readonly status: "not_entitled" }
  | { readonly spaceId: string; readonly status: "refused" }
  | { readonly spaceId: string; readonly status: "peer_bound_exceeded" }
  | {
      readonly spaceId: string
      readonly status: "checked"
      readonly peers: ReadonlyArray<PeerResult>
    }

const makeFleetPeerSyncLifecycle = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const pairings = yield* OuterComputerPairingRepository
  const policyRefresh = yield* FleetReplicaPolicyRefresh
  const membership = yield* FleetMembership
  const reader = yield* JournalReader
  const decodeMountSet = Schema.decodeUnknownEffect(SpaceMountSetSchema)
  const certification = yield* ComputerCertification
  const availability = yield* Effect.serviceOption(ComputerAvailability)
  const custody = yield* Effect.serviceOption(FleetSpaceCredentialAuthority)
  const rosterContext =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof reconcilePublishedFleetRoster>>
    >()
  const turn = yield* Semaphore.make(1)
  const holding = yield* Semaphore.make(1)
  const syncRounds = yield* Effect.serviceOption(PeerSyncRounds)
  const ownersOf = (personId: string) => ownersOfPerson(database, personId)
  const heldSpaces = database.db
    .select({ spaceId: outerSpaceFolders.spaceId })
    .from(outerSpaceFolders)
    .where(
      and(
        eq(outerSpaceFolders.role, "space_folder"),
        eq(outerSpaceFolders.status, "active"),
      ),
    )
    .pipe(Effect.map((rows) => new Set(rows.map((row) => row.spaceId))))
  const holdSpaces = Effect.gen(function* () {
    let missed = 0
    const listed = yield* pairings.listActivePairedComputers()
    const silence = new Map<string, number>()
    if (Option.isSome(availability))
      for (const pair of listed)
        silence.set(
          pair.peer.computerId,
          yield* availability.value.silentOnSocketFor(pair.peer.computerId),
        )
    const untaken = yield* recordsUntakenBy(database)
    const pairs = [...listed].sort(
      (left, right) =>
        Number(untaken.has(left.peer.computerId)) -
          Number(untaken.has(right.peer.computerId)) ||
        (silence.get(left.peer.computerId) ?? 0) -
          (silence.get(right.peer.computerId) ?? 0),
    )
    const away = Option.isSome(availability)
      ? yield* availability.value.unanswering(
          pairs.map((pair) => pair.peer.computerId),
        )
      : new Set<string>()
    const heldLater: Array<{
      readonly pair: (typeof pairs)[number]
      readonly spaceId: string
      readonly mount: typeof SpaceMountSetSchema.Type
    }> = []
    const holdFrom = (
      pair: (typeof pairs)[number],
      spaceId: string,
      mount: typeof SpaceMountSetSchema.Type,
      holding: Set<string>,
    ) =>
      policyRefresh
        .hold({ pairId: pair.pairId, owner: mount.owner, spaceId })
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning(
              "A mounted Space could not be brought from its paired computer.",
              { pairId: pair.pairId, spaceId },
              cause,
            ),
          ),
          Effect.option,
          Effect.tap((brought) =>
            brought._tag === "Some"
              ? Effect.sync(() => holding.add(spaceId)).pipe(
                  Effect.andThen(pullSpacesFirst(database, [spaceId])),
                )
              : Effect.sync(() => {
                  missed += 1
                }),
          ),
        )
    for (const [index, pair] of pairs.entries()) {
      if (away.has(pair.peer.computerId)) continue
      const owner = personRef(pair.personId)
      const holding = yield* heldSpaces
      const mounted = yield* database.db
        .select({
          spaceId: outerSpaceMounts.spaceId,
          mountId: outerSpaceMounts.mountId,
        })
        .from(outerSpaceMounts)
        .where(
          and(
            eq(outerSpaceMounts.viewerPrincipalKind, "context_identity"),
            eq(outerSpaceMounts.viewerPrincipalId, pair.personId),
          ),
        )
        .orderBy(asc(outerSpaceMounts.spaceId))
      for (const { spaceId, mountId } of mounted) {
        if (holding.has(spaceId)) continue
        const entries = yield* reader.history({
          reader: { kind: "person", personId: pair.personId },
          scope: { kind: "context", context: owner },
          group: spaceMountSetKind.group,
          subject: mountId,
        })
        const latest = entries
          .flatMap((item) =>
            item.status === "read" &&
            item.entry.kind === spaceMountSetKind.kind &&
            item.entry.version === spaceMountSetKind.version
              ? [item.entry]
              : [],
          )
          .at(-1)
        if (latest === undefined) continue
        const mount = yield* decodeMountSet(latest.value)
        const maker = latest.admittedBy.computer.computerId
        if (
          maker !== pair.peer.computerId &&
          pairs
            .slice(index + 1)
            .some(
              (other) =>
                other.peer.computerId === maker &&
                !away.has(other.peer.computerId),
            )
        ) {
          heldLater.push({ pair, spaceId, mount })
          continue
        }
        yield* holdFrom(pair, spaceId, mount, holding)
      }
      const account = accountSpaceIdOf(owner)
      if (holding.has(account)) continue
      const brought = yield* policyRefresh
        .hold({
          pairId: pair.pairId,
          owner: owner,
          spaceId: account,
        })
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning(
              "The person's account Space could not be brought from its paired computer.",
              { pairId: pair.pairId, spaceId: account },
              cause,
            ),
          ),
          Effect.option,
        )
      if (brought._tag === "Some") {
        holding.add(account)
        yield* pullSpacesFirst(database, [account])
      } else missed += 1
    }
    const holdingLater = yield* heldSpaces
    for (const { pair, spaceId, mount } of heldLater)
      if (!holdingLater.has(spaceId))
        yield* holdFrom(pair, spaceId, mount, holdingLater)
    return missed
  })
  const step = <A, E>(name: string, effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning(
          `This computer could not ${name}; the next convergence tries again.`,
          cause,
        ),
      ),
      Effect.option,
    )
  const rosterAwaitsAuthors = yield* Ref.make<number | null>(null)
  const signRoster = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tap(() => Ref.set(rosterAwaitsAuthors, null)),
      Effect.tapError((cause) =>
        Effect.gen(function* () {
          if (
            !(cause instanceof FleetRosterServiceError) ||
            cause.code !== "fact_author_ineligible"
          )
            return yield* Effect.logWarning(
              "This computer could not sign its person's roster; the next convergence tries again.",
              cause,
            )
          const now = yield* Clock.currentTimeMillis
          const since = (yield* Ref.get(rosterAwaitsAuthors)) ?? now
          yield* Ref.set(rosterAwaitsAuthors, since)
          if (now - since >= PAIRING_SETTLES_WITHIN_MILLIS)
            return yield* Effect.logWarning(
              "This computer could not sign its person's roster; the next convergence tries again.",
              { cause, awaitedForMillis: now - since },
            )
          return yield* Effect.logInfo(
            "This computer signs its person's roster once the author of each of the person's computers has arrived here; the next convergence tries again.",
            { cause, awaitedForMillis: now - since },
          )
        }),
      ),
      Effect.option,
    )
  return {
    converge: () =>
      Effect.gen(function* () {
        const { folded, installed } = yield* turn.withPermits(1)(
          Effect.gen(function* () {
            const folded = yield* step(
              "fold its person's computers",
              membership.reconcile(),
            )
            const installed = yield* step(
              "install its author certificates",
              certification.install(),
            )
            yield* signRoster(
              Effect.gen(function* () {
                const now = new Date(
                  yield* Clock.currentTimeMillis,
                ).toISOString()
                for (const personId of new Set(
                  (yield* pairings.listActivePairedComputers()).map(
                    (row) => row.personId,
                  ),
                ))
                  yield* reconcilePublishedFleetRoster({
                    context: personRef(personId),
                    now,
                  }).pipe(Effect.provide(rosterContext))
              }),
            )
            return { folded, installed }
          }),
        )
        const held = yield* holding.withPermits(1)(
          step("hold its person's Spaces", holdSpaces),
        )
        const rekeyed = yield* turn.withPermits(1)(
          Effect.gen(function* () {
            let offered = true
            if (custody._tag === "Some")
              for (const personId of new Set(
                (yield* pairings.listActivePairedComputers()).map(
                  (row) => row.personId,
                ),
              ))
                for (const owner of yield* ownersOf(personId))
                  if (
                    Option.isNone(
                      yield* step(
                        "offer its recipient key for Space credentials",
                        custody.value.offerRecipientKey(owner),
                      ),
                    )
                  )
                    offered = false
            const sealed =
              custody._tag === "None"
                ? Option.some(0)
                : yield* step(
                    "seal Space credentials for the current computers",
                    custody.value.rekey(),
                  )
            return offered ? sealed : Option.none()
          }),
        )
        return (
          [folded, installed, rekeyed].every((done) => done._tag === "Some") &&
          Option.getOrElse(held, () => 1) === 0
        )
      }),
    pullTasks: (input: {
      readonly spaceId: string
      readonly taskIds: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        const since = yield* Clock.currentTimeMillis
        yield* pullSpacesFirst(database, [input.spaceId])
        if (Option.isSome(syncRounds))
          yield* syncRounds.value
            .heard(input.spaceId, since, TASK_RECORD_FAMILY)
            .pipe(Effect.timeoutOption(FEED_TASKS_WAIT))
        const pairs = yield* pairings.listActivePairedComputers()
        const away = Option.isNone(availability)
          ? new Set<string>()
          : yield* availability.value.away(
              pairs.map((pair) => pair.peer.computerId),
            )
        return pairs
          .filter((pair) => away.has(pair.peer.computerId))
          .map((pair) => pair.peer.displayName)
      }),
  }
})
function spacesWithAdmitted(
  results: ReadonlyArray<FleetPeerSyncSpaceResult>,
  recordFamily: FleetSpaceReplicationRule["recordFamily"],
) {
  return results.flatMap((result) =>
    result.status === "checked" &&
    result.peers.some(
      (peer) => peer.recordFamily === recordFamily && peer.admitted > 0,
    )
      ? [result.spaceId]
      : [],
  )
}

export class FleetPeerSyncLifecycle extends Context.Service<
  FleetPeerSyncLifecycle,
  Effect.Success<typeof makeFleetPeerSyncLifecycle>
>()("@outer/distro/FleetPeerSyncLifecycle") {}

export const fleetPeerSyncLifecycleLayer = Layer.effect(
  FleetPeerSyncLifecycle,
  makeFleetPeerSyncLifecycle,
)
export const fleetPeerSyncLifecycleDriverLayer = Layer.effect(
  FleetPeerDriver,
  Effect.gen(function* () {
    const lifecycle = yield* FleetPeerSyncLifecycle
    const placement = yield* SeatPlacement
    const folding = yield* FleetMembership
    const client = yield* FleetPeerSyncClient
    const availability = yield* ComputerAvailability
    const foldersHere = yield* Effect.serviceOption(SpaceFolderRuntimeService)
    const setAside = yield* Effect.serviceOption(SpaceFolderSetAside)
    const pairings = yield* OuterComputerPairingRepository
    const derivation = yield* Effect.serviceOption(SpaceRulesDerivation)
    const laws = yield* Effect.serviceOption(SpaceRepository)
    const lawRevision = (spaceId: string) =>
      Option.isNone(laws)
        ? Effect.succeed(null)
        : laws.value.loadCurrentLaw(spaceId).pipe(
            Effect.map((law) => law.revision),
            Effect.orElseSucceed(() => null),
          )
    const declarations = yield* Effect.serviceOption(SpaceConverge)
    const database = yield* SqliteGatewayDatabase
    const wakes = yield* Effect.serviceOption(AttemptWakes)
    const attachmentRevisions = yield* Effect.serviceOption(
      SpaceOwnPlaceRevisions,
    )
    const peerRounds = yield* Effect.serviceOption(PeerSyncRounds)
    const changes = yield* Queue.unbounded<string>()
    const pending = yield* Ref.make<
      ReadonlyMap<
        string,
        { readonly derive: boolean; readonly converge: boolean }
      >
    >(new Map())
    const queueChanges = (results: ReadonlyArray<FleetPeerSyncSpaceResult>) => {
      const folders = new Set(spacesWithAdmitted(results, "folder"))
      const conversations = new Set(spacesWithAdmitted(results, "conversation"))
      return Effect.forEach(
        [...new Set([...folders, ...conversations])],
        (spaceId) =>
          Ref.modify(pending, (prior) => {
            const before = prior.get(spaceId)
            const next = new Map(prior)
            next.set(spaceId, {
              derive: before?.derive === true || folders.has(spaceId),
              converge: before?.converge === true || conversations.has(spaceId),
            })
            return [before === undefined, next]
          }).pipe(
            Effect.flatMap((queued) =>
              queued
                ? Queue.offer(changes, spaceId).pipe(Effect.asVoid)
                : Effect.void,
            ),
          ),
        { discard: true },
      )
    }
    const applyChanges = (spaceId: string) =>
      Effect.gen(function* () {
        const change = yield* Ref.modify(pending, (prior) => {
          const next = new Map(prior)
          next.delete(spaceId)
          return [prior.get(spaceId), next]
        })
        if (change === undefined) return
        if (change.derive && Option.isSome(derivation)) {
          const before = yield* lawRevision(spaceId)
          yield* derivation.value.derive(spaceId)
          if ((yield* lawRevision(spaceId)) !== before)
            yield* pullSpacesFirst(database, [spaceId])
        }
        if (change.converge && Option.isSome(declarations))
          yield* convergeAfterSettledRoot({
            spaceId,
            converge: declarations.value,
          }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
      }).pipe(
        Effect.catchCause((cause) =>
          roundGoesOn(cause, (failure) =>
            Effect.logWarning(
              "Replicated Space changes could not be activated.",
              { spaceId },
              failure,
            ),
          ),
        ),
      )
    const stopped = (stage: string) =>
      Effect.tapCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logError("A fleet convergence stage stopped.", {
              stage,
              cause: Cause.pretty(cause),
            }),
      )
    const hub = yield* openFleetChanges(database)
    const hasPairedComputer = yield* Ref.make(true)
    const readPairedComputers = pairings.listActivePairedComputers().pipe(
      Effect.flatMap((pairs) =>
        Ref.set(
          hasPairedComputer,
          pairs.some((pair) => pair.revokedAt === null),
        ),
      ),
      Effect.catchCause((cause) =>
        roundGoesOn(cause, (failure) =>
          Effect.logWarning(
            "This computer could not read its paired computers; it wakes its peer rounds on every change until it can.",
            failure,
          ).pipe(Effect.andThen(Ref.set(hasPairedComputer, true))),
        ),
      ),
    )
    const followPairedComputers = Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* PubSub.subscribe(hub)
        yield* readPairedComputers
        return yield* PubSub.take(changes).pipe(
          Effect.flatMap((change) =>
            change === "paired" ? readPairedComputers : Effect.void,
          ),
          Effect.forever,
        )
      }),
    )
    const always = Effect.succeed(true)
    const whilePaired = Ref.get(hasPairedComputer)
    const afterAdmissions = {
      local: FLEET_ROUND_SPACING_MILLIS,
      paired: FLEET_ROUND_SPACING_MILLIS,
      pulled: 0,
    } satisfies Partial<Record<FleetChange, number>>
    const settledRound: FleetRound = { unsettled: false, dueAt: null }
    const unsettledRound: FleetRound = { unsettled: true, dueAt: null }
    const rounds = <E>(input: {
      readonly name: string
      readonly stage: string
      readonly settleMillis: Partial<Record<FleetChange, number>>
      readonly atOnce: ReadonlyArray<FleetChange>
      readonly localWakes: Effect.Effect<boolean>
      readonly round: Effect.Effect<FleetRound, E>
      readonly warning: string
      readonly spacingOf?: Partial<Record<FleetChange, number>>
      readonly spacingMillis?: number
      readonly wakes?: Effect.Effect<unknown>
    }) =>
      roundsOnChange({
        hub,
        settleMillis: input.settleMillis,
        atOnce: input.atOnce,
        localWakes: input.localWakes,
        name: input.name,
        spacingOf: input.spacingOf,
        spacingMillis: input.spacingMillis,
        wakes: input.wakes?.pipe(Effect.asVoid),
        round: input.round.pipe(
          Effect.catchCause((cause) =>
            roundGoesOn(cause, (failure) =>
              Effect.logWarning(input.warning, failure).pipe(
                Effect.as(unsettledRound),
              ),
            ),
          ),
        ),
      }).pipe(stopped(input.stage), afterGatewayStarted)
    const roundEnded = (round: {
      readonly startedAt: number
      readonly results: ReadonlyArray<FleetPeerSyncSpaceResult>
      readonly noticesEnded: boolean
    }) =>
      Effect.gen(function* () {
        yield* queueChanges(round.results)
        yield* Effect.forEach(
          round.results,
          (result) =>
            result.status !== "checked"
              ? Effect.void
              : availability.pulled(
                  result.spaceId,
                  [
                    ...new Set(result.peers.map((peer) => peer.computerId)),
                  ].filter((computerId) =>
                    result.peers.every(
                      (peer) =>
                        peer.computerId !== computerId ||
                        peer.status === "converged",
                    ),
                  ),
                ),
          { discard: true },
        )
        if (Option.isSome(peerRounds))
          yield* peerRounds.value.ended({
            results: round.results,
            startedAt: round.startedAt,
          })
        if (round.noticesEnded && Option.isSome(wakes))
          yield* wakes.value.wake(["space"])
      })
    const missedSince = new Map<string, number>()
    const attentionTold = new Set<string>()
    const presenceRound = Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis
      const here = (yield* localComputer.current()).computerId
      const reachableMillis = yield* availability.beat
      const foldersNotOnDisk = Option.isNone(foldersHere)
        ? []
        : yield* foldersHere.value.foldersNotOnDisk
      yield* availability.notOnDiskHere(foldersNotOnDisk)
      const peerDial = yield* PeerDial
      const paired = (yield* pairings.listActivePairedComputers()).filter(
        (pair) => pair.revokedAt === null,
      )
      const called = paired.filter((pair) => peerDial.known(pair))
      yield* availability.knowsNoAddressFor(
        paired
          .filter((pair) => !peerDial.known(pair))
          .map((pair) => pair.peer.computerId),
      )
      const attendedByPerson = yield* availability.attendedAmong(
        called.map((pair) => pair.peer.computerId),
      )
      for (const computerId of attentionTold)
        if (!attendedByPerson.has(computerId)) attentionTold.delete(computerId)
      const watched = new Set<string>()
      for (const computerId of yield* watchedGatewayInstances(
        called.map((pair) => pair.peer.computerId),
      )) {
        const pair = called.find((each) => each.peer.computerId === computerId)
        if (
          pair === undefined ||
          Option.isNone(yield* liveFeedConnection(database, pair.pairId))
        )
          watched.add(computerId)
      }
      const attended = new Set([
        ...[...attendedByPerson].filter(
          (computerId) => !attentionTold.has(computerId),
        ),
        ...watched,
      ])
      const socketFedUntil = new Map<string, number>()
      const quiet = yield* Effect.forEach(
        called,
        (pair) =>
          (attended.has(pair.peer.computerId)
            ? Effect.succeed(null)
            : feedPresenceWithin(
                database,
                pair.peer.computerId,
                FEED_PRESENCE_STANDS_IN_MILLIS,
              ).pipe(
                Effect.tap((fed) =>
                  fed === null
                    ? Effect.void
                    : liveFeedConnection(database, pair.pairId).pipe(
                        Effect.map((live) => {
                          socketFedUntil.set(
                            pair.peer.computerId,
                            Option.isSome(live)
                              ? Number.POSITIVE_INFINITY
                              : fed + FEED_PRESENCE_STANDS_IN_MILLIS + 1,
                          )
                        }),
                      ),
                ),
              )
          )
            .pipe(
              Effect.flatMap((fed) =>
                fed !== null
                  ? Effect.succeed(startedAt)
                  : availability.toldWithin(
                      pair.peer.computerId,
                      attended.has(pair.peer.computerId)
                        ? PRESENCE_WHILE_ATTENDED_MILLIS
                        : COMPUTER_HEARTBEAT_MILLIS / 2,
                    ),
              ),
            )
            .pipe(
              Effect.flatMap((heardAt) =>
                heardAt !== null
                  ? Effect.sync(() => {
                      missedSince.delete(pair.peer.computerId)
                      return heardAt
                    })
                  : availability.calling(pair.peer.computerId).pipe(
                      Effect.andThen(
                        client.presence(
                          pair,
                          reachableMillis,
                          foldersNotOnDisk,
                        ),
                      ),
                      Effect.flatMap((answer) =>
                        availability.heard(pair.peer.computerId, answer),
                      ),
                      Effect.tap(() =>
                        Effect.sync(() =>
                          missedSince.delete(pair.peer.computerId),
                        ),
                      ),
                      Effect.andThen(
                        availability.told(
                          pair.peer.computerId,
                          foldersNotOnDisk,
                        ),
                      ),
                      Effect.andThen(
                        here > pair.peer.computerId
                          ? availability.askedSince(
                              pair.peer.computerId,
                              startedAt,
                            )
                          : Effect.succeed(null),
                      ),
                      Effect.catch((cause) =>
                        cause instanceof FleetPeerSyncClientError &&
                        cause.memberRefused === true
                          ? availability
                              .answeredRefusing(pair.peer.computerId)
                              .pipe(Effect.as(null))
                          : Effect.sync(() => {
                              if (!missedSince.has(pair.peer.computerId))
                                missedSince.set(pair.peer.computerId, startedAt)
                            }).pipe(
                              Effect.andThen(
                                cause instanceof FleetPeerSyncClientError &&
                                  cause.proofRefused === true
                                  ? availability.proofRefused(
                                      pair.peer.computerId,
                                    )
                                  : Effect.void,
                              ),
                              Effect.andThen(
                                availability.missed(pair.peer.computerId),
                              ),
                              Effect.as(null),
                            ),
                      ),
                    ),
              ),
            ),
        { concurrency: "unbounded" },
      )
      yield* availability.presenced
      for (const pair of called)
        if (
          attendedByPerson.has(pair.peer.computerId) &&
          !missedSince.has(pair.peer.computerId)
        )
          attentionTold.add(pair.peer.computerId)
      const now = yield* Clock.currentTimeMillis
      const missedRecently = called.some((pair) => {
        const since = missedSince.get(pair.peer.computerId)
        return (
          since !== undefined &&
          now - since < PRESENCE_FAST_AFTER_MISS_MILLIS &&
          !peerDial.refusing(pair.peer.computerId)
        )
      })
      const watchedAnswering = called.some(
        (pair) =>
          watched.has(pair.peer.computerId) &&
          !missedSince.has(pair.peer.computerId),
      )
      const beating = called.flatMap((pair, index) =>
        socketFedUntil.has(pair.peer.computerId) ? [] : [quiet[index] ?? null],
      )
      const socketDueAt = Math.min(...socketFedUntil.values())
      const spacedDueAt = Math.min(
        socketDueAt,
        beating.length === 0
          ? Number.POSITIVE_INFINITY
          : beating.every((at) => at !== null)
            ? Math.min(
                now + COMPUTER_HEARTBEAT_MILLIS,
                Math.min(
                  ...beating.flatMap((at) => (at === null ? [] : [at])),
                ) +
                  COMPUTER_HEARTBEAT_MILLIS +
                  PRESENCE_AFTER_HEARD_MILLIS,
              )
            : now + COMPUTER_HEARTBEAT_MILLIS,
      )
      const dueAt = missedRecently
        ? now + PRESENCE_WHILE_MISSED_MILLIS
        : watchedAnswering
          ? Math.min(spacedDueAt, now + PRESENCE_WHILE_ATTENDED_MILLIS)
          : spacedDueAt
      return {
        unsettled: false,
        dueAt: Number.isFinite(dueAt) ? dueAt : null,
      } satisfies FleetRound
    })
    const localComputer = yield* LocalComputerIdentity
    const headsMovedHere = Stream.fromPubSub(
      yield* openFolderHeadHub(database),
    ).pipe(
      Stream.runForEach((change) =>
        localComputer.current().pipe(
          Effect.flatMap((computer) =>
            change.admittedByComputerId === computer.computerId
              ? Effect.void
              : headArrived(database, change.spaceId).pipe(
                  Effect.andThen(
                    Option.isSome(foldersHere)
                      ? foldersHere.value.bringVersionHere(change)
                      : Effect.void,
                  ),
                ),
          ),
          Effect.catchCause((cause) =>
            roundGoesOn(cause, (failure) =>
              Effect.logWarning(
                "A head move could not be followed on this computer; the next round brings it here.",
                failure,
              ),
            ),
          ),
        ),
      ),
    )
    return yield* makeRequiredFleetDriver(
      FleetPeerDriver.key,
      Effect.all(
        [
          followPairedComputers.pipe(
            stopped("Paired computers"),
            afterGatewayStarted,
          ),
          headsMovedHere.pipe(stopped("Head moves told at once")),
          followTaskVersions.pipe(stopped("Task branches brought here")),
          feedRoundsOf(database).pipe(
            Effect.flatMap((hub) =>
              Effect.scoped(
                Effect.gen(function* () {
                  const ended = yield* PubSub.subscribe(hub)
                  for (;;) {
                    const round = yield* PubSub.take(ended)
                    if (round.results.length > 0)
                      yield* roundEnded({ ...round, noticesEnded: true })
                    if (round.ownerAdmitted.length > 0) {
                      yield* folding
                        .reconcile()
                        .pipe(
                          Effect.catch((cause) =>
                            Effect.logWarning(
                              "The person's computers could not be folded from the records that came over a feed; the next convergence folds them.",
                              cause,
                            ),
                          ),
                        )
                      if (Option.isSome(attachmentRevisions))
                        yield* attachmentRevisions.value.admitted(
                          round.ownerAdmitted,
                        )
                      if (Option.isSome(wakes))
                        yield* wakes.value.wake(["owner"])
                    }
                    if (round.returned) {
                      yield* announceFleetChange(database, "presence")
                      if (Option.isSome(wakes))
                        yield* wakes.value.wake(["host", "space"])
                    }
                  }
                }),
              ),
            ),
            stopped("Records that came over a feed"),
          ),
          Effect.scoped(
            startFleetFeeds().pipe(Effect.andThen(Effect.never)),
          ).pipe(stopped("Fleet feeds")),
          Queue.take(changes).pipe(
            Effect.flatMap(applyChanges),
            Effect.forever,
            stopped("Replicated Space activation"),
          ),
          rounds({
            name: "fleet.converge",
            stage: "Owner computers and Spaces",
            settleMillis: afterAdmissions,
            atOnce: ["paired", "pulled", "pulled-owners", "reachability"],
            localWakes: convergenceOwedNow(database),
            round: takeConvergenceOwed(database)
              .pipe(Effect.andThen(lifecycle.converge()))
              .pipe(
                Effect.map((settled) =>
                  settled ? settledRound : unsettledRound,
                ),
              ),
            warning:
              "This computer could not converge with its person's computers.",
          }),
          Effect.scoped(
            Effect.gen(function* () {
              const sockets = yield* feedConnectionAnnounced(database)
              return yield* rounds({
                name: "fleet.presence",
                stage: "Computer presence",
                settleMillis: {},
                atOnce: ["presence"],
                localWakes: always,
                spacingMillis: PRESENCE_WHILE_MISSED_MILLIS,
                wakes: PubSub.take(sockets),
                round: presenceRound,
                warning:
                  "This computer could not tell its paired computers it is reachable.",
              })
            }),
          ),
          rounds({
            name: "fleet.place-head-seats",
            stage: "Space head placement",
            settleMillis: {
              "head-seats-local": FLEET_ROUND_SPACING_MILLIS,
              "head-seats-pulled": 0,
            },
            atOnce: ["paired", "reachability", "lead"],
            localWakes: whilePaired,
            round: placement.placeHeadSeats.pipe(
              Effect.flatMap(({ dueAt: placedDueAt, heldByUnpaired }) =>
                Effect.gen(function* () {
                  const dueAt =
                    heldByUnpaired || (yield* whilePaired) ? placedDueAt : null
                  if (Option.isNone(setAside))
                    return { unsettled: false, dueAt } satisfies FleetRound
                  const { owed, moved } = yield* setAside.value.replay.pipe(
                    Effect.catch((cause) =>
                      Effect.logWarning(
                        "This computer could not read its Space folders to replay its set-aside changes.",
                        cause,
                      ).pipe(
                        Effect.as({
                          owed: true,
                          moved: Array<string>(),
                        }),
                      ),
                    ),
                  )
                  if (Option.isSome(derivation))
                    yield* Effect.forEach(moved, derivation.value.derive, {
                      discard: true,
                    })
                  return { unsettled: owed, dueAt } satisfies FleetRound
                }),
              ),
            ),
            warning: "This computer could not place its Space head seats yet.",
          }),
        ],
        { concurrency: "unbounded", discard: true },
      ).pipe(withoutExchangeOnUpdateProbation("Fleet peer synchronization")),
    )
  }),
)
