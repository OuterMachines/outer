import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  LeadComputerServicesValueSchema,
  leadComputerServicesKey,
} from "@outer/gate/contracts/lead-computer-services"
import type { PeerWireType } from "@outer/gate/contracts/peer-wire"
import { Duration, Effect, Option, Schema } from "effect"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { askComputerService } from "#outer/fleet/computer-services"
import { LeadClients } from "#outer/lead/lead-client"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadFeedMembers } from "#outer/lead/lead-feed-members"
import { resourceFailure } from "#outer/spaces/resource-failure"

export function askAgentChild(
  actor: ContextIdentityRef,
  computerId: string,
  value: PeerWireType<"agent-child.request">,
) {
  return askComputerService({
    computerId,
    personId: actor.contextIdentityId,
    computerName: computerId,
    service: "agent-children-v1",
    name: "agent-child.request",
    value,
    within: Duration.seconds(4),
    changes: false,
    what: "Checking available Places for the child Task",
    cannot: "confirm this computer can run a new Agent child",
  })
}

export function checkAgentChildReaders(
  actor: ContextIdentityRef,
  rootComputerId?: string,
) {
  return Effect.gen(function* () {
    const clients = yield* LeadClients
    const connections = yield* LeadConnections
    const here = yield* clients.computer
    const view = yield* connections.view(actor)
    if (
      view.state !== "leading" &&
      !(view.state === "following" && view.caughtUp)
    )
      return false
    const members = yield* (yield* LeadFeedMembers).now(actor)
    const paired =
      yield* (yield* OuterComputerPairingRepository).listActivePairedComputers({
        personId: actor.contextIdentityId,
      })
    const online = new Set(
      (yield* connections.present(actor)).map((item) => item.computer),
    )
    if (view.state === "following") {
      const lead = yield* connections.followsNow(actor)
      if (!lead) return false
      online.add(lead)
    }
    const peers = new Set([
      ...members.live.keys(),
      ...online,
      ...paired.map((entry) => entry.peer.computerId),
    ])
    peers.delete(here)
    if (rootComputerId !== undefined && !peers.has(rootComputerId)) return false
    if (!peers.size) return true
    const answer = yield* clients
      .of(actor)
      .read({ keys: Array.from(peers, leadComputerServicesKey) })
    if (answer.outcome !== "read") return false
    for (const peer of peers) {
      const current = Schema.decodeUnknownOption(
        LeadComputerServicesValueSchema,
      )(
        answer.objects.find(
          (item) => item.key === leadComputerServicesKey(peer),
        )?.value,
      )
      if (
        Option.isNone(current) ||
        !current.value.services.includes("agent-children-v1") ||
        (rootComputerId !== undefined &&
          (!current.value.services.includes("agent-child-ask-v1") ||
            !current.value.services.includes("agent-child-gateway-v1")))
      )
        return false
    }
    const supported = yield* Effect.forEach(
      [...online].filter((peer) => peers.has(peer)),
      (peer) => askAgentChild(actor, peer, { protocol: 1, kind: "support" }),
      { concurrency: 4 },
    )
    return supported.every((reply) => reply.kind === "supported")
  }).pipe(
    Effect.orElseSucceed(() => false),
    Effect.flatMap((ready) =>
      ready
        ? Effect.void
        : Effect.fail(
            resourceFailure(
              "unsupported",
              "Automatic placement needs current Task readers on all participating computers. Reconnect to the lead and update older computers.",
            ),
          ),
    ),
  )
}
