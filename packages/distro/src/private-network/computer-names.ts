import { outerComputerNames } from "@outer/gate/contracts/private-network"
import { Effect } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"

export const personComputers = Effect.gen(function* () {
  const here = yield* (yield* LocalComputerIdentity).named()
  const paired =
    yield* (yield* OuterComputerPairingRepository).listActivePairedComputers()
  const computers = [
    { computerId: here.computerId, name: here.name },
    ...paired.map((pair) => ({
      computerId: pair.peer.computerId,
      name: pair.peer.displayName,
    })),
  ]
  const names = outerComputerNames(computers)
  return {
    here,
    paired,
    computers: computers.map((computer) => ({
      ...computer,
      outerName: names.get(computer.computerId) ?? computer.computerId,
    })),
  }
})
