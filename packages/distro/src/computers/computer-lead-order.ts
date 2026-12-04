import type {
  ComputerLeadOrderInput,
  ComputerLeadOrderResult,
  ComputerLeadOverview,
} from "@outer/gate/contracts/computer-lead"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import { leadOverviewOf } from "#outer/fleet/computer-lead"
import { computerLeadOrderKind } from "#outer/fleet/computer-lead-journal"
import { leadStandingOf } from "#outer/fleet/computer-lead-state"
import { announceFleetChange } from "#outer/fleet/fleet-changes"
import { Journal } from "#outer/journal/journal"
import { COMPUTERS_SUBJECT } from "#outer/computers/computer-journal"
import { FleetMembership } from "#outer/computers/fleet-membership"
import { ComputerPairingError } from "#outer/computers/computer-pairing-service"

type Asker = {
  readonly personId: string
  readonly owner: ContextIdentityRef
}

export const leadOverviewFor = (who: Asker) =>
  Effect.gen(function* () {
    const membership = yield* Effect.serviceOption(FleetMembership)
    if (Option.isNone(membership)) return Option.none<ComputerLeadOverview>()
    const fleet = yield* membership.value.computers(who)
    return Option.some(
      leadOverviewOf({
        fleet,
        standing: yield* leadStandingOf(who.personId),
      }),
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
    yield* announceFleetChange(yield* SqliteGatewayDatabase, "lead")
    return {
      lead: leadOverviewOf({
        fleet: yield* membership.computers(who),
        standing: yield* leadStandingOf(who.personId),
      }),
    } satisfies ComputerLeadOrderResult
  })
