import { personRef } from "@outer/gate/contracts/context-identity"
import { ACCOUNT_SPACE_SLUG } from "@outer/gate/contracts/space-rules"
import { Effect, Option } from "effect"
import { executeSpaceExecutionSettings } from "#outer/spaces/message-actions"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { accountSettingsForPerson } from "#outer/users/account-settings"

export function syncSpacesToAgents(personId: string) {
  return Effect.gen(function* () {
    const owner = personRef(personId)
    const agents = (yield* accountSettingsForPerson(personId))?.agents ?? {}
    const spaces = yield* (yield* OuterSpacesRepository).listUserSpaces(owner)
    const rules = yield* SpaceRulesStore
    for (const space of spaces) {
      if (space.slug === ACCOUNT_SPACE_SLUG) continue
      const current = yield* rules.current(space.id).pipe(Effect.option)
      const agentId =
        Option.getOrUndefined(current)?.rules.policies.executionDefaults
          ?.agentId
      if (agentId === undefined) continue
      yield* executeSpaceExecutionSettings(
        { actingPrincipal: owner },
        space.slug,
        {
          kind: "set_agent",
          agentId: agents[agentId] === undefined ? null : agentId,
        },
      ).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A Space could not follow its agent's change; it keeps its previous settings.",
            { spaceSlug: space.slug, agentId, cause },
          ),
        ),
      )
    }
  })
}
