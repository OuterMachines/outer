import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import { spaceStanding } from "#outer/spaces/space-standing"

export function canAdministerSpace(input: {
  readonly spaceId: string
  readonly actor: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    if (input.actor.kind !== "context_identity") return false
    const standing = yield* spaceStanding(yield* SqliteGatewayDatabase, {
      spaceId: input.spaceId,
      contextIdentityId: input.actor.contextIdentityId,
    })
    return standing?.administers === true
  })
}
