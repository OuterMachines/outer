import { type SpaceNetworkPosture } from "@outer/gate/contracts/execution-egress"
import {
  EXECUTION_DIRECT_NETWORK_DEVICE,
  type ExecutionConfinementClass,
} from "@outer/gate/contracts/execution-host"
import type { CellEgressNetworkPosture } from "#outer/egress/cell-egress-broker"

export function spaceDirectNetworkRequested(input: {
  readonly networkPosture: SpaceNetworkPosture
  readonly ownPlace: boolean
}) {
  return input.networkPosture === "direct" && !input.ownPlace
}

export function directNetworkPlacementPreference(input: {
  readonly networkPosture: SpaceNetworkPosture | undefined
  readonly offers: ReadonlyArray<{
    readonly offerId: string
    readonly profile: {
      readonly confinementClass: ExecutionConfinementClass
      readonly placeCapabilities?:
        | { readonly devices: ReadonlyArray<string> }
        | undefined
    }
  }>
}): ReadonlyArray<ReadonlyArray<string>> {
  if (input.networkPosture !== "direct") return []
  const direct = input.offers
    .filter(
      (offer) =>
        offer.profile.confinementClass !== "unconfined" &&
        (offer.profile.placeCapabilities?.devices ?? []).includes(
          EXECUTION_DIRECT_NETWORK_DEVICE,
        ),
    )
    .map((offer) => offer.offerId)
  return direct.length === 0 ? [] : [direct]
}

export function cellEgressNetworkPosture(
  networkPosture: SpaceNetworkPosture | undefined,
): CellEgressNetworkPosture {
  return networkPosture === "open" || networkPosture === "direct"
    ? "open"
    : "locked"
}

export function launchNetworkPosture(input: {
  readonly ownPlace: boolean
  readonly spaceNetworkPosture: SpaceNetworkPosture | undefined
  readonly execEgressEligible: boolean
}): SpaceNetworkPosture | undefined {
  if (input.ownPlace) return undefined
  if (input.spaceNetworkPosture === "direct") return "direct"
  return input.execEgressEligible ? input.spaceNetworkPosture : undefined
}
