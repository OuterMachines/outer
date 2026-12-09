import { COMPUTER_STATUS_SCHEMA_VERSION } from "@outer/gate/contracts/computer-setup"
import { personRef } from "@outer/gate/contracts/context-identity"
import { Duration, Effect, Option } from "effect"
import { askComputerService } from "#outer/fleet/computer-services"

export function askSpaceVmRebuild(input: {
  readonly personId: string
  readonly computerId: string
  readonly name: string
  readonly spaceId: string
  readonly placeId: string
}) {
  return askComputerService({
    personId: input.personId,
    computerId: input.computerId,
    computerName: input.name,
    service: "vm-rebuild",
    name: "space-vm-rebuild.request",
    value: {
      schemaVersion: COMPUTER_STATUS_SCHEMA_VERSION,
      person: personRef(input.personId),
      spaceId: input.spaceId,
      placeId: input.placeId,
    },
    within: Duration.seconds(20),
    what: "Rebuilding this VM",
    cannot: "rebuild a Space's VM",
    changes: true,
  }).pipe(
    Effect.map((reply) =>
      reply.kind === "accepted"
        ? Option.none<string>()
        : Option.some(reply.message),
    ),
    Effect.catch((cause) => Effect.succeed(Option.some(cause.message))),
  )
}
