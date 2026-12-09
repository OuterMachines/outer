import type { LeadOwner } from "@outer/gate/contracts/lead"
import {
  type ManagerComputers,
  type SpaceManagerComputerView,
  spaceManagerComputers,
} from "@outer/gate/contracts/manager-computers"
import { Effect, Option } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { ComputerAway } from "#outer/lead/computer-away"
import { LeadConnections } from "#outer/lead/lead-connections"

export const readManagerComputersView = (input: {
  readonly owner: LeadOwner
  readonly rules: { readonly managerComputers?: ManagerComputers | undefined }
  readonly names: ReadonlyMap<string, string>
}) =>
  Effect.gen(function* () {
    const local = yield* Effect.serviceOption(LocalComputerIdentity)
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    const connections = yield* Effect.serviceOption(LeadConnections)
    const away = yield* Effect.serviceOption(ComputerAway)
    if (
      Option.isNone(local) ||
      Option.isNone(pairings) ||
      Option.isNone(connections)
    )
      return Option.none<ReadonlyArray<SpaceManagerComputerView>>()
    const me = yield* local.value.named()
    const lead = (yield* connections.value.leads(input.owner))
      ? me.computerId
      : yield* connections.value.followed(input.owner)
    const personId =
      input.owner.kind === "context_identity"
        ? input.owner.contextIdentityId
        : undefined
    const peers =
      personId === undefined
        ? []
        : yield* pairings.value.listActivePairedComputers({ personId })
    const names = new Map(
      peers
        .filter((pair) => pair.revokedAt === null)
        .map((pair) => [pair.peer.computerId, pair.peer.displayName]),
    )
    names.set(me.computerId, me.name)
    const seen = new Set<string>()
    const views: Array<SpaceManagerComputerView> = []
    let placed = false
    for (const entry of spaceManagerComputers(input.rules)) {
      const computerId = entry.kind === "lead" ? lead : entry.computer
      const name = computerId === null ? undefined : names.get(computerId)
      if (computerId === null || name === undefined) {
        views.push({
          entry,
          computer: null,
          reachable: false,
          thinksHere: false,
          skipped:
            computerId === null
              ? "The lead is not known yet."
              : "That computer is no longer one of the owner's computers.",
        })
        continue
      }
      const skipped = seen.has(computerId)
        ? "It stands for a computer already above it in the list."
        : undefined
      seen.add(computerId)
      let reachable = computerId === me.computerId
      if (!reachable && Option.isSome(away)) {
        const status = yield* away.value.judged(computerId, personId)
        reachable = status.heard && status.ready
      }
      const thinksHere: boolean = !placed && skipped === undefined && reachable
      placed ||= thinksHere
      views.push({
        entry,
        computer: { computerId, name: input.names.get(computerId) ?? name },
        reachable,
        thinksHere,
        ...(skipped === undefined ? {} : { skipped }),
      })
    }
    return Option.some<ReadonlyArray<SpaceManagerComputerView>>(views)
  }).pipe(
    Effect.orElseSucceed(() =>
      Option.none<ReadonlyArray<SpaceManagerComputerView>>(),
    ),
  )
