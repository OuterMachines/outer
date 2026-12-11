import { personRef } from "@outer/gate/contracts/context-identity"
import {
  LEAD_HANDOFF_KEY,
  LEAD_WRITE_SCHEMA,
  leadOwnerId,
  type LeadHandoff,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import { Cause, Clock, Duration, Effect, Option } from "effect"
import { FleetMembership } from "#outer/computers/fleet-membership"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import {
  LEAD_MOVE_WITHIN_MILLIS,
  LeadConnections,
  ownerLeadOrder,
} from "#outer/lead/lead-connections"
import { rankIn } from "#outer/lead/lead-finding"
import {
  goingComputers,
  incompleteHistoryComputers,
} from "#outer/lead/computer-status-object"
import { LeadReplica } from "#outer/lead/lead-replica"
import { Lead } from "#outer/lead/lead-service"
import { OuterUsersRepository } from "#outer/users/repository"

type Moved =
  | {
      readonly owner: string
      readonly outcome: "moved"
      readonly to: string
      readonly ms: number
    }
  | {
      readonly owner: string
      readonly outcome: "not_moved"
      readonly to: string
      readonly ms: number
    }
  | { readonly owner: string; readonly outcome: "no_successor" }
  | {
      readonly owner: string
      readonly outcome: "refused"
      readonly message: string
    }

const FOLLOWING_LOOKED_AT_EVERY = Duration.millis(20)
const SUCCESSOR_BEHIND_AT_MOST = 256
const LEAD_MOVES_WAIT_MS = LEAD_MOVE_WITHIN_MILLIS + 500
const movingOwnersByConnections = new WeakMap<
  LeadConnections["Service"],
  Set<string>
>()

const movingOwnersOf = (connections: LeadConnections["Service"]) => {
  const known = movingOwnersByConnections.get(connections)
  if (known !== undefined) return known
  const created = new Set<string>()
  movingOwnersByConnections.set(connections, created)
  return created
}

const successorOf = (owner: LeadOwner, self: string, only?: string) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    const order = yield* ownerLeadOrder(owner)
    const head = (yield* (yield* LeadReplica).held(owner)).revision
    const level = (yield* connections.presentLevel(owner))
      .filter((one) => one.revision >= head - SUCCESSOR_BEHIND_AT_MOST)
      .map((one) => one.computer)
      .filter(
        (computer) =>
          computer !== self && (only === undefined || computer === only),
      )
    if (level.length === 0) return undefined
    const incomplete = yield* incompleteHistoryComputers(owner, level)
    const preferred = level.filter((computer) => !incomplete.has(computer))
    const pool = preferred.length > 0 ? preferred : level
    return pool.toSorted(
      (left, right) => rankIn(order, left) - rankIn(order, right),
    )[0]
  })

const followingNow = (owner: LeadOwner, to: string) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    for (;;) {
      const standing = yield* connections.standingOf(owner)
      if (
        standing.state === "following" &&
        standing.link !== null &&
        standing.lead === to
      )
        return true
      if (standing.movingTo === null && standing.state === "leading")
        return false
      yield* Effect.sleep(FOLLOWING_LOOKED_AT_EVERY)
    }
  })

const moveOne = (input: {
  readonly owner: LeadOwner
  readonly reason: string
  readonly to?: string
  readonly until: number
}) =>
  Effect.gen(function* () {
    const id = leadOwnerId(input.owner)
    const connections = yield* LeadConnections
    const movingOwners = movingOwnersOf(connections)
    if (movingOwners.has(id))
      return Option.some<Moved>({
        owner: id,
        outcome: "refused",
        message: "This lead is already handing on this owner.",
      })
    movingOwners.add(id)
    return yield* Effect.gen(function* () {
      const { owner } = input
      const clients = yield* LeadClients
      const signer = yield* LeadSigner
      const replica = yield* LeadReplica
      const lead = yield* Lead
      const self = yield* clients.computer
      if (!(yield* connections.leads(owner))) return Option.none<Moved>()
      const to = yield* successorOf(owner, self, input.to)
      if (to === undefined)
        return Option.some<Moved>({ owner: id, outcome: "no_successor" })
      const term = (yield* replica.held(owner)).term
      const current = yield* clients
        .of(owner)
        .read({ keys: [LEAD_HANDOFF_KEY] })
      if (term === null || current.outcome !== "read")
        return Option.some<Moved>({
          owner: id,
          outcome: "refused",
          message: "This lead holds no term or could not read its hand-off.",
        })
      const startedAt = yield* Clock.currentTimeMillis
      const value: LeadHandoff = {
        to,
        term: { term: term.term, lead: term.lead },
        reason: input.reason,
      }
      const write = yield* signer.write({
        schema: LEAD_WRITE_SCHEMA,
        author: self,
        owner,
        key: LEAD_HANDOFF_KEY,
        expected: current.objects[0]?.version ?? null,
        value,
        content: [],
        writtenAt: new Date(startedAt).toISOString(),
      })
      const clearOwnMoving = Effect.gen(function* () {
        const standing = yield* connections.standingOf(owner)
        if (standing.movingTo === to && standing.movingSince === startedAt)
          yield* connections.stand(owner, { movingTo: null })
      })
      yield* connections.stand(owner, {
        movingTo: to,
        movingSince: startedAt,
        movingAt: null,
        successorHolds: false,
        message: `This computer hands the lead to ${to}.`,
      })
      const answer = yield* lead
        .handOff(owner, write)
        .pipe(Effect.onError(() => clearOwnMoving))
      if (answer.outcome === "written")
        yield* connections.stand(owner, { movingAt: answer.revision })
      if (answer.outcome !== "written") {
        yield* clearOwnMoving
        return Option.some<Moved>({
          owner: id,
          outcome: "refused",
          message: answer.message,
        })
      }
      yield* connections.wakeOwner(owner)
      const left = Math.max(0, input.until - (yield* Clock.currentTimeMillis))
      const followed = yield* followingNow(owner, to).pipe(
        Effect.timeoutOption(Duration.millis(left)),
        Effect.map(Option.getOrElse(() => false)),
      )
      const ms = (yield* Clock.currentTimeMillis) - startedAt
      return Option.some<Moved>(
        followed
          ? { owner: id, outcome: "moved", to, ms }
          : { owner: id, outcome: "not_moved", to, ms },
      )
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          movingOwners.delete(id)
        }),
      ),
    )
  })

export const LEAD_MOVES_BEFORE_SLEEP_WITHIN_MS = LEAD_MOVES_WAIT_MS

export const handLeadOn = (input: {
  readonly reason: string
  readonly withinMs: number
  readonly owner?: LeadOwner
  readonly to?: string
}) =>
  Effect.gen(function* () {
    const connections = yield* Effect.serviceOption(LeadConnections)
    if (Option.isNone(connections)) return []
    const startedAt = yield* Clock.currentTimeMillis
    const owners =
      input.owner === undefined
        ? (yield* (yield* OuterUsersRepository).listActivePersons()).map(
            (personId) => personRef(personId),
          )
        : [input.owner]
    const moved = yield* Effect.forEach(
      owners,
      (owner) =>
        moveOne({
          owner,
          reason: input.reason,
          ...(input.to === undefined ? {} : { to: input.to }),
          until: startedAt + input.withinMs,
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.succeed(
                  Option.some<Moved>({
                    owner: leadOwnerId(owner),
                    outcome: "refused",
                    message: Cause.pretty(cause).split("\n")[0] ?? "",
                  }),
                ),
          ),
        ),
      { concurrency: "unbounded" },
    ).pipe(Effect.map((all) => all.flatMap(Option.toArray)))
    if (moved.length > 0)
      yield* Effect.logInfo("This computer handed on the leads it held.", {
        code: "leads_handed_on",
        reason: input.reason,
        ms: (yield* Clock.currentTimeMillis) - startedAt,
        moved,
      })
    return moved
  })

const atShutdown = new Set<Effect.Effect<void>>()

export const handLeadOnAtShutdown = Effect.suspend(() =>
  Effect.forEach([...atShutdown], (handOn) => handOn, {
    concurrency: "unbounded",
    discard: true,
  }),
)

export const handLeadOnWhenTheGatewayStops = Effect.gen(function* () {
  const context = yield* Effect.context<
    | LeadConnections
    | LeadClients
    | LeadSigner
    | LeadReplica
    | Lead
    | OuterUsersRepository
    | FleetMembership
  >()
  const handOn = handLeadOn({
    reason: "this computer's Gateway stops",
    withinMs: LEAD_MOVES_BEFORE_STOP_WITHIN_MS,
  }).pipe(
    Effect.tap((moved) =>
      Effect.gen(function* () {
        if (moved.some((one) => one.outcome === "moved"))
          yield* (yield* LeadConnections).sleep
      }),
    ),
    Effect.provide(context),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "This computer could not hand on the leads it held before its Gateway stopped; the other computers find a lead once it has been unheard for the grace.",
        { cause },
      ),
    ),
    Effect.asVoid,
  )
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      atShutdown.add(handOn)
    }),
    () =>
      Effect.sync(() => {
        atShutdown.delete(handOn)
      }),
  )
})

const LEAD_MOVES_BEFORE_STOP_WITHIN_MS = LEAD_MOVES_WAIT_MS

const RETURN_LOOKED_AT_EVERY = Duration.seconds(2)
const RETURN_TRIED_AGAIN_AFTER_MILLIS = 30_000
const RETURN_AFTER_STORE_STEP_DOWN_MILLIS = 180_000

const giveTheLeadBack = (failedAt: Map<string, number>) =>
  Effect.gen(function* () {
    const connections = yield* LeadConnections
    const self = yield* (yield* LeadClients).computer
    const now = yield* Clock.currentTimeMillis
    for (const owner of yield* connections.leadingOwners) {
      const level = yield* connections.presentLevel(owner)
      if (level.length === 0) continue
      const order = yield* ownerLeadOrder(owner)
      const selfRank = rankIn(order, self)
      const id = leadOwnerId(owner)
      const steppedDown = new Set(
        (yield* connections.standingOf(owner)).surveyCannotLead,
      )
      const above = level
        .filter(
          (one) =>
            !steppedDown.has(one.computer) ||
            now - one.since >= RETURN_AFTER_STORE_STEP_DOWN_MILLIS,
        )
        .map((one) => one.computer)
        .filter(
          (computer) =>
            rankIn(order, computer) < selfRank &&
            now - (failedAt.get(`${id} ${computer}`) ?? 0) >=
              RETURN_TRIED_AGAIN_AFTER_MILLIS,
        )
      if (above.length === 0) continue
      const going = yield* goingComputers(owner, above)
      if (Option.isNone(going)) continue
      const incomplete = yield* incompleteHistoryComputers(owner, above)
      const higher = above
        .filter(
          (computer) => !going.value.has(computer) && !incomplete.has(computer),
        )
        .toSorted(
          (left, right) => rankIn(order, left) - rankIn(order, right),
        )[0]
      if (higher === undefined) continue
      const moved = yield* handLeadOn({
        reason: "a computer ranked above this one is back and caught up",
        withinMs: LEAD_MOVES_BACK_WITHIN_MS,
        owner,
        to: higher,
      })
      if (moved.some((one) => one.outcome !== "moved"))
        failedAt.set(`${id} ${higher}`, now)
    }
  })

export const startGivingTheLeadBack = Effect.gen(function* () {
  const context = yield* Effect.context<
    | LeadConnections
    | LeadClients
    | LeadSigner
    | LeadReplica
    | Lead
    | OuterUsersRepository
    | FleetMembership
  >()
  const failedAt = new Map<string, number>()
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.sleep(RETURN_LOOKED_AT_EVERY).pipe(
        Effect.andThen(giveTheLeadBack(failedAt)),
        Effect.provide(context),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "This computer could not give the lead back to a computer ranked above it; it looks again.",
                { cause: Cause.pretty(cause) },
              ),
        ),
      ),
    ),
  )
})

const LEAD_MOVES_BACK_WITHIN_MS = LEAD_MOVES_WAIT_MS
