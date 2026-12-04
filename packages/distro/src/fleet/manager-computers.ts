import {
  MANAGER_COMPUTER_RETURN_HOLD_MILLIS,
  type ManagerComputerEntry,
  type SpaceManagerComputerView,
  spaceManagerComputers,
} from "@outer/gate/contracts/manager-computers"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Clock, Effect, Option, type Types } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { peerHeard } from "#outer/fleet/peer-protocol"
import { leadDecisionForPerson } from "#outer/fleet/computer-lead"
import { seatDecisionFor } from "#outer/fleet/seat-decider"
import { lawEntitles } from "#outer/fleet/seat-law"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"

type ResolvedManagerComputer = {
  readonly entry: ManagerComputerEntry
  readonly computerId: string | null
  readonly reachable: boolean
  readonly skipped?: string
  readonly standsInForLead?: true
}

type ManagerComputerPlacement = {
  readonly me: string
  readonly entries: ReadonlyArray<ResolvedManagerComputer>
  readonly order: ReadonlyArray<string>
  readonly reachable: ReadonlySet<string>
  readonly leavingUntil: number | null
  readonly standsInUntil: number | null
}

export type ManagerComputerTarget =
  | { readonly kind: "here" }
  | {
      readonly kind: "move"
      readonly computerId: string
      readonly why: string
      readonly busyWaits: boolean
    }
  | { readonly kind: "nobody"; readonly message: string }

const unreachedAt = new WeakMap<object, Map<string, number>>()
const answeredOnce = new WeakMap<object, Set<string>>()

const unreachedOn = (database: SqliteGatewayDatabaseService) => {
  const known = unreachedAt.get(database.db)
  if (known !== undefined) return known
  const created = new Map<string, number>()
  unreachedAt.set(database.db, created)
  return created
}

const leadOf = (owner: OwnerPrincipalRef, spaceId: string, me: string) =>
  seatDecisionFor({ owner, spaceId, family: "task" }).pipe(
    Effect.map((decision) =>
      decision.kind === "follows" ? decision.lead : me,
    ),
    Effect.orElseSucceed(() => null),
  )

export const leadRankOf = (owner: OwnerPrincipalRef) =>
  owner.kind === "context_identity"
    ? leadDecisionForPerson(owner.contextIdentityId).pipe(
        Effect.map((decision) =>
          decision.kind === "undecided" ? [] : decision.standing.ranked,
        ),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )
    : Effect.succeed<ReadonlyArray<string>>([])

export const noteUnreached = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly peers: ReadonlyArray<string>
  readonly answering: ReadonlySet<string>
  readonly now: number
}) => {
  const unreached = unreachedOn(input.database)
  const answered = answeredOnce.get(input.database.db) ?? new Set<string>()
  answeredOnce.set(input.database.db, answered)
  for (const peer of input.peers) {
    if (input.answering.has(peer)) answered.add(peer)
    else if (answered.has(peer)) unreached.set(peer, input.now)
  }
}

const spaceOwnerOf = (
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) =>
  database.db
    .select({
      kind: outerUserSpaces.ownerPrincipalKind,
      id: outerUserSpaces.ownerPrincipalId,
    })
    .from(outerUserSpaces)
    .where(eq(outerUserSpaces.id, spaceId))
    .get()
    .pipe(
      Effect.map(
        (row): Option.Option<OwnerPrincipalRef> =>
          row === undefined
            ? Option.none()
            : Option.some(
                row.kind === "collective"
                  ? { kind: "collective", collectiveContextId: row.id }
                  : { kind: "context_identity", contextIdentityId: row.id },
              ),
      ),
      Effect.orElseSucceed(() => Option.none<OwnerPrincipalRef>()),
    )

export const resolveManagerComputers = (spaceId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const me = (yield* (yield* LocalComputerIdentity).current()).computerId
    const pairings = yield* OuterComputerPairingRepository
    const availability = yield* ComputerAvailability
    const spaceRepository = yield* Effect.serviceOption(SpaceRepository)
    const rules = yield* Effect.serviceOption(SpaceRulesStore)
    const view = Option.isNone(rules)
      ? Option.none()
      : yield* Effect.option(rules.value.current(spaceId))
    const listed = spaceManagerComputers(
      Option.isSome(view) ? view.value.rules : {},
    )
    const owner = yield* spaceOwnerOf(database, spaceId)
    const law = Option.isNone(spaceRepository)
      ? Option.none()
      : yield* Effect.option(spaceRepository.value.loadCurrentLaw(spaceId))
    const peers = new Set(
      (yield* pairings.listActivePairedComputers())
        .filter((pair) => pair.status === "active" && pair.revokedAt === null)
        .map((pair) => pair.peer.computerId),
    )
    const away = yield* availability.away([...peers])
    const leaving: Array<number> = []
    const handingOver = new Set<string>()
    for (const peer of peers) {
      const until = yield* availability.handingOverUntil(peer)
      if (until === null) continue
      leaving.push(until)
      handingOver.add(peer)
    }
    const answering = new Set(
      [...peers].filter((peer) => !away.has(peer) && !handingOver.has(peer)),
    )
    const now = yield* Clock.currentTimeMillis
    noteUnreached({ database, peers: [...peers], answering, now })
    const at = new Date(now).toISOString()
    const entitled = (computerId: string) =>
      Option.isNone(owner) ||
      Option.isNone(law) ||
      lawEntitles({
        family: "task",
        law: law.value,
        computerId,
        owner: owner.value,
        at,
      })
    const decided = Option.isNone(owner)
      ? null
      : yield* leadOf(owner.value, spaceId, me)
    const outsider = decided === me && !entitled(me)
    const lead = outsider ? null : decided
    const leadReachable = lead !== null && (lead === me || answering.has(lead))
    const ranked = Option.isNone(owner)
      ? []
      : outsider
        ? [...(yield* leadRankOf(owner.value)), ...[...peers].toSorted()]
        : lead === null || leadReachable
          ? []
          : yield* leadRankOf(owner.value)
    const leadReturnsAt =
      lead === null || lead === me || !leadReachable
        ? 0
        : returnHeldUntil(database, me, lead)
    const heldFor =
      leadReturnsAt <= now ||
      Option.isNone(owner) ||
      !listed.some((entry) => entry.kind === "lead")
        ? undefined
        : (yield* leadRankOf(owner.value)).find(
            (computerId) =>
              computerId !== lead &&
              (computerId === me || answering.has(computerId)) &&
              entitled(computerId),
          )
    const leadStandIn = ranked.find(
      (computerId) =>
        computerId !== lead &&
        (computerId === me || answering.has(computerId)) &&
        entitled(computerId),
    )
    const resolved = listed.flatMap(
      (
        entry,
      ): ReadonlyArray<{
        readonly entry: ManagerComputerEntry
        readonly computerId: string | null
        readonly standsInForLead: boolean
      }> =>
        entry.kind !== "lead"
          ? [{ entry, computerId: entry.computer, standsInForLead: false }]
          : [
              { entry, computerId: lead, standsInForLead: false },
              ...(leadStandIn === undefined
                ? []
                : [{ entry, computerId: leadStandIn, standsInForLead: true }]),
            ],
    )
    const order: Array<string> = []
    const entries: Array<ResolvedManagerComputer> = []
    for (const { entry, computerId, standsInForLead } of resolved) {
      const reachable =
        computerId !== null && (computerId === me || answering.has(computerId))
      const skipped =
        computerId === null
          ? entry.kind === "lead"
            ? "The lead of the owner's computers is not known here yet."
            : undefined
          : order.includes(computerId)
            ? "It stands for a computer already above it in the list."
            : computerId !== me && !peers.has(computerId)
              ? "That computer is no longer one of the owner's computers."
              : !entitled(computerId)
                ? "That computer may not hold this Space's Tasks."
                : computerId !== me &&
                    reachable &&
                    !peerHeard(database, computerId)
                  ? "That computer runs an Outer too old to be a manager computer; it can be one once it is updated."
                  : undefined
      if (computerId !== null && skipped === undefined) order.push(computerId)
      const resolvedEntry: Types.Mutable<ResolvedManagerComputer> = {
        entry,
        computerId,
        reachable,
      }
      if (skipped !== undefined) resolvedEntry.skipped = skipped
      if (standsInForLead) resolvedEntry.standsInForLead = true
      entries.push(resolvedEntry)
    }
    return {
      me,
      entries,
      order,
      reachable: new Set(
        order.filter(
          (computerId) => computerId === me || answering.has(computerId),
        ),
      ),
      leavingUntil: leaving.length === 0 ? null : Math.min(...leaving),
      standsInUntil: heldFor === me ? leadReturnsAt : null,
    } satisfies ManagerComputerPlacement
  })

const returnHeldUntil = (
  database: SqliteGatewayDatabaseService,
  me: string,
  computerId: string,
) => {
  if (computerId === me) return 0
  const last = unreachedOn(database).get(computerId)
  return last === undefined ? 0 : last + MANAGER_COMPUTER_RETURN_HOLD_MILLIS
}

const settledAt = (
  database: SqliteGatewayDatabaseService,
  placement: ManagerComputerPlacement,
  computerId: string,
) => returnHeldUntil(database, placement.me, computerId)

const thinksFirst = (placement: ManagerComputerPlacement) =>
  placement.order.find((computerId) => placement.reachable.has(computerId))

export const managerComputerTarget = (
  placement: ManagerComputerPlacement,
  options?: { readonly fresh?: boolean },
) =>
  targetAmongManagerComputers(placement, options).pipe(
    Effect.map((placed) => ({
      target: placed.target,
      dueAt:
        placement.leavingUntil === null
          ? placed.dueAt
          : Math.min(
              placed.dueAt ?? Number.POSITIVE_INFINITY,
              placement.leavingUntil,
            ),
    })),
  )

const targetAmongManagerComputers = (
  placement: ManagerComputerPlacement,
  options?: { readonly fresh?: boolean },
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const now = yield* Clock.currentTimeMillis
    const at = placement.order.indexOf(placement.me)
    const first = thinksFirst(placement)
    const settledFirst = placement.order.find(
      (computerId) =>
        placement.reachable.has(computerId) &&
        settledAt(database, placement, computerId) <= now,
    )
    const freshly = settledFirst ?? first
    if (options?.fresh === true && freshly !== undefined)
      return {
        target:
          freshly === placement.me
            ? ({ kind: "here" } satisfies ManagerComputerTarget)
            : ({
                kind: "move",
                computerId: freshly,
                why: "a new Task thinks on the first computer of the Space's manager computers that has stayed reachable",
                busyWaits: true,
              } satisfies ManagerComputerTarget),
        dueAt: null,
      }
    if (at >= 0) {
      const above = placement.order
        .slice(0, at)
        .filter((computerId) => placement.reachable.has(computerId))
      const settled = above.find(
        (computerId) => settledAt(database, placement, computerId) <= now,
      )
      const returnsAt = above
        .map((computerId) => settledAt(database, placement, computerId))
        .filter((due) => due > now)
      return {
        target:
          settled === undefined
            ? ({ kind: "here" } satisfies ManagerComputerTarget)
            : ({
                kind: "move",
                computerId: settled,
                why: "a computer above this one in the Space's manager computers has been reachable for a while again",
                busyWaits: true,
              } satisfies ManagerComputerTarget),
        dueAt: returnsAt.length === 0 ? null : Math.min(...returnsAt),
      }
    }
    if (placement.standsInUntil !== null && placement.standsInUntil > now)
      return {
        target: { kind: "here" } satisfies ManagerComputerTarget,
        dueAt: placement.standsInUntil,
      }
    if (first !== undefined)
      return {
        target: {
          kind: "move",
          computerId: first,
          why: "this computer is not among the computers the Space's Tasks think on",
          busyWaits: true,
        } satisfies ManagerComputerTarget,
        dueAt: null,
      }
    return {
      target: {
        kind: "nobody",
        message: yield* nobodyMessage(placement),
      } satisfies ManagerComputerTarget,
      dueAt: null,
    }
  })

const nobodyMessage = (placement: ManagerComputerPlacement) =>
  Effect.gen(function* () {
    const pairings = yield* OuterComputerPairingRepository
    const names: Array<string> = []
    for (const computerId of placement.order)
      names.push(yield* pairedComputerName(pairings, computerId))
    return names.length === 0
      ? "None of this Space's manager computers is one of the owner's computers now, so its Tasks wait until the Space's owner chooses one in the Space's settings."
      : `This Space's Tasks think on ${names.join(", then ")}, and none of them can be reached now, so this Task waits until one is back.`
  })

export const managerComputerTaker = (input: {
  readonly placement: ManagerComputerPlacement
  readonly away: string
  readonly awake: ReadonlyArray<string>
}) =>
  input.placement.order.find(
    (computerId) =>
      computerId !== input.away && input.awake.includes(computerId),
  )

export const readManagerComputersView = (input: {
  readonly spaceId: string
  readonly names: ReadonlyMap<string, string>
}) =>
  Effect.gen(function* () {
    const services = yield* Effect.all({
      database: Effect.serviceOption(SqliteGatewayDatabase),
      local: Effect.serviceOption(LocalComputerIdentity),
      pairings: Effect.serviceOption(OuterComputerPairingRepository),
      availability: Effect.serviceOption(ComputerAvailability),
      facts: Effect.serviceOption(FleetFactRepository),
    })
    if (
      Option.isNone(services.database) ||
      Option.isNone(services.local) ||
      Option.isNone(services.pairings) ||
      Option.isNone(services.availability) ||
      Option.isNone(services.facts)
    )
      return Option.none<ReadonlyArray<SpaceManagerComputerView>>()
    const placement = yield* resolveManagerComputers(input.spaceId).pipe(
      Effect.provideService(SqliteGatewayDatabase, services.database.value),
      Effect.provideService(LocalComputerIdentity, services.local.value),
      Effect.provideService(
        OuterComputerPairingRepository,
        services.pairings.value,
      ),
      Effect.provideService(ComputerAvailability, services.availability.value),
      Effect.provideService(FleetFactRepository, services.facts.value),
    )
    const first = thinksFirst(placement)
    const pairings = services.pairings.value
    const views: Array<SpaceManagerComputerView> = []
    let placed = false
    for (const [index, resolved] of placement.entries.entries()) {
      if (placement.entries[index + 1]?.standsInForLead === true) continue
      const thinksHere: boolean =
        !placed &&
        resolved.skipped === undefined &&
        resolved.computerId !== null &&
        resolved.computerId === first
      placed ||= thinksHere
      views.push({
        entry: resolved.entry,
        computer:
          resolved.computerId === null
            ? null
            : {
                computerId: resolved.computerId,
                name:
                  input.names.get(resolved.computerId) ??
                  (yield* pairedComputerName(pairings, resolved.computerId)),
              },
        reachable: resolved.reachable,
        thinksHere,
        ...(resolved.skipped === undefined
          ? {}
          : { skipped: resolved.skipped }),
      })
    }
    return Option.some<ReadonlyArray<SpaceManagerComputerView>>(views)
  }).pipe(
    Effect.orElseSucceed(() =>
      Option.none<ReadonlyArray<SpaceManagerComputerView>>(),
    ),
  )
