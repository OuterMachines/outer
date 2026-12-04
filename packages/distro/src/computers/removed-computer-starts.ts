import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Option } from "effect"
import { computerRemovedHere } from "#outer/computers/computer-journal"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

export const COMPUTER_REMOVED = "computer_removed"

export const COMPUTER_REMOVED_MESSAGE =
  "This computer was removed from your computers, so it no longer starts work for you. Send this from one of your other computers."

export class StartRefusedOnRemovedComputer extends Data.TaggedError(
  "StartRefusedOnRemovedComputer",
)<{
  readonly taskId: string
  readonly message: string
}> {}

export const removedFromPersonHere = (personId: string) =>
  Effect.gen(function* () {
    const identity = yield* Effect.serviceOption(LocalComputerIdentity)
    if (Option.isNone(identity)) return false
    const local = yield* identity.value.current()
    return yield* computerRemovedHere(yield* SqliteGatewayDatabase, {
      personId,
      self: local.computerId,
    })
  })
