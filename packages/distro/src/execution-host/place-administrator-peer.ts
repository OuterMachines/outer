import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { PLACE_ADMINISTRATOR_SCHEMA_VERSION } from "@outer/gate/contracts/space-messages"
import { Data, Duration, Effect, Option, Redacted } from "effect"
import { namingComputer } from "#outer/computers/computer-wording"
import { pairedComputerOf } from "#outer/fleet/computer-peer-request"
import { askComputerService } from "#outer/fleet/computer-services"

export class PlaceAdministratorPeerError extends Data.TaggedError(
  "PlaceAdministratorPeerError",
)<{ readonly message: string }> {}

const refused = (message: string) =>
  new PlaceAdministratorPeerError({ message })

export function forwardPlaceAdministratorPassword(input: {
  readonly person: ContextIdentityRef
  readonly computerId: string
  readonly computerName: string
  readonly placeId: string
  readonly password: Redacted.Redacted
}) {
  return Effect.gen(function* () {
    const personId = input.person.contextIdentityId
    const pair = yield* pairedComputerOf({
      personId,
      computerId: input.computerId,
    })
    if (Option.isNone(pair))
      return yield* refused(
        `Only the person whose computer ${input.computerName} is can enter its administrator password, from another of their own computers.`,
      )
    const reply = yield* askComputerService({
      personId,
      computerId: input.computerId,
      computerName: input.computerName,
      service: "place-administrator",
      name: "place-administrator.request",
      value: {
        schemaVersion: PLACE_ADMINISTRATOR_SCHEMA_VERSION,
        person: input.person,
        placeId: input.placeId,
        password: Redacted.value(input.password),
      },
      within: Duration.seconds(20),
      what: "Entering its administrator password",
      cannot: "take a place's administrator password from another computer",
      changes: true,
    }).pipe(Effect.mapError((cause) => refused(cause.message)))
    if (reply.kind === "refused")
      return yield* refused(namingComputer(reply.message, input.computerName))
    return yield* Effect.void
  })
}
