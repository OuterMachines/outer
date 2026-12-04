import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import { joinedCollectives } from "#outer/collectives/collective-standing"
import { OuterSpacesRepository } from "#outer/spaces/repository"

export function administeredCollectiveSpace(
  person: ContextIdentityRef,
  spaceSlugOrId: string,
) {
  return Effect.gen(function* () {
    const spaces = yield* OuterSpacesRepository
    const joined = yield* joinedCollectives(
      yield* SqliteGatewayDatabase,
      person.contextIdentityId,
    ).pipe(Effect.orDie)
    for (const standing of joined) {
      if (!standing.admin) continue
      const space = yield* spaces.getUserSpace(
        {
          kind: "collective",
          collectiveContextId: standing.collectiveContextId,
        },
        spaceSlugOrId,
      )
      if (space !== null) return space
    }
    return null
  })
}
