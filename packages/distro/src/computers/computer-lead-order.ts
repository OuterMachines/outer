import type {
  ComputerLeadOrderInput,
  ComputerLeadOrderResult,
  ComputerLeadOverview,
  ComputerLeadTakeOverInput,
  ComputerLeadTakeOverResult,
} from "@outer/gate/contracts/computer-lead"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Effect, Option } from "effect"
import { computerLeadOrderKind } from "#outer/fleet/computer-lead-journal"
import { type LeadMember, rankComputers } from "#outer/fleet/computer-lead-rank"
import { Journal } from "#outer/journal/journal"
import { COMPUTERS_SUBJECT } from "#outer/computers/computer-journal"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  FleetMembership,
  type FleetComputers,
} from "#outer/computers/fleet-membership"
import { ComputerPairingError } from "#outer/computers/computer-pairing-service"
import type { LeadConnectionView } from "@outer/gate/contracts/lead-connection"
import { ComputerAway } from "#outer/lead/computer-away"
import { LeadConnections } from "#outer/lead/lead-connections"

type Asker = {
  readonly personId: string
  readonly owner: ContextIdentityRef
}

const membersOf = (fleet: FleetComputers): ReadonlyArray<LeadMember> => {
  const found = new Map<string, LeadMember>()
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

const overviewOf = (
  who: Asker,
  fleet: FleetComputers,
  connection: LeadConnectionView | undefined,
) =>
  Effect.gen(function* () {
    const rank = rankComputers({
      members: membersOf(fleet),
      orders: fleet.leadOrders,
      successors: fleet.successors,
    })
    const acting =
      connection?.state === "leading" || connection?.state === "following"
        ? connection.lead
        : null
    const preferred = rank.ranked[0]
    const away = yield* Effect.serviceOption(ComputerAway)
    const standingIn =
      acting !== null &&
      preferred !== undefined &&
      preferred !== acting &&
      Option.isSome(away) &&
      (yield* away.value.judged(preferred, who.personId)).away
    return {
      order: rank.ranked,
      chosen: rank.chosen,
      on: connection !== undefined,
      acting,
      term: connection?.term?.term ?? 0,
      since: null,
      reason: standingIn ? "away" : null,
      away: standingIn ? preferred : null,
    } satisfies ComputerLeadOverview
  })

export const leadOverviewFor = (
  who: Asker,
  connection: LeadConnectionView | undefined,
) =>
  Effect.gen(function* () {
    const membership = yield* Effect.serviceOption(FleetMembership)
    if (Option.isNone(membership)) return Option.none<ComputerLeadOverview>()
    return Option.some(
      yield* overviewOf(
        who,
        yield* membership.value.computers(who),
        connection,
      ),
    )
  })

export const setLeadOrder = (who: Asker, input: ComputerLeadOrderInput) =>
  Effect.gen(function* () {
    const membership = yield* FleetMembership
    const journal = yield* Journal
    const fleet = yield* membership.computers(who)
    const members = new Set(
      [...fleet.members.values()].map((peer) => peer.identity.computerId),
    )
    if (new Set(input.order).size !== input.order.length)
      return yield* new ComputerPairingError({
        code: "refused",
        message: "Name each computer once in the order.",
      })
    const unknown = input.order.find((computerId) => !members.has(computerId))
    if (unknown !== undefined)
      return yield* new ComputerPairingError({
        code: "refused",
        message: `${unknown} is not one of your computers.`,
      })
    const revision =
      Math.max(0, ...fleet.leadOrders.map((entry) => entry.value.revision)) + 1
    const value = yield* computerLeadOrderKind.encode({
      order: input.order,
      revision,
    })
    yield* journal.commit({
      owner: who.owner,
      kind: computerLeadOrderKind.kind,
      subject: COMPUTERS_SUBJECT,
      idempotencyKey: `lead-order:${revision}:${input.order.join(",")}`,
      input: value,
      author: { kind: "person", personId: who.personId },
      decide: Effect.succeed([
        {
          kind: computerLeadOrderKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
    const connections = yield* Effect.serviceOption(LeadConnections)
    const connection = Option.isSome(connections)
      ? yield* connections.value.view(who.owner)
      : undefined
    return {
      lead: yield* overviewOf(
        who,
        yield* membership.computers(who),
        connection,
      ),
    } satisfies ComputerLeadOrderResult
  })

export const takeOverLead = (who: Asker, input: ComputerLeadTakeOverInput) =>
  Effect.gen(function* () {
    const connections = yield* Effect.serviceOption(LeadConnections)
    if (Option.isNone(connections))
      return yield* new ComputerPairingError({
        code: "refused",
        message: "This computer does not run the lead coordinator.",
      })
    const took = yield* connections.value.takeOver(who.owner)
    if (took.outcome === "refused")
      return yield* new ComputerPairingError({
        code: "refused",
        message: took.message,
      })
    const membership = yield* FleetMembership
    if (input.mode === "permanent") {
      const self = (yield* (yield* LocalComputerIdentity).current()).computerId
      const fleet = yield* membership.computers(who)
      const ranked = rankComputers({
        members: membersOf(fleet),
        orders: fleet.leadOrders,
        successors: fleet.successors,
      }).ranked
      if (ranked.includes(self) && ranked[0] !== self) {
        const nextOrder = [self, ...ranked.filter((id) => id !== self)]
        return yield* setLeadOrder(who, { order: nextOrder })
      }
    }
    const connection = yield* connections.value.view(who.owner)
    return {
      lead: yield* overviewOf(
        who,
        yield* membership.computers(who),
        connection,
      ),
    } satisfies ComputerLeadTakeOverResult
  })
