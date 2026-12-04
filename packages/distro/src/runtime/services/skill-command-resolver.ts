import { spaceIdOrMain } from "#outer/spaces/designations"
import { UsersAuthService } from "@outer/gate"
import {
  PREPARED_SKILL_SELECTION_REQUEST_SCHEMA_VERSION,
  type PreparedSkillEntry,
  type PreparedSkillSelectionRequest,
} from "@outer/gate/contracts/prepared-skill"
import { Effect } from "effect"
import { activeRuntimePlanForSpace } from "#outer/runtime/effective-plan"
import { resolveCurrentPreparedSkillRegistry } from "#outer/spaces/services/current-prepared-skill-registry"
import { resolveRuntimeSpace } from "#outer/spaces/services/runtime-space-resolution"

type SkillCommandSource = {
  readonly id: string
  readonly displayName?: string | null
  readonly description: string
  readonly identity: PreparedSkillEntry["identity"]
}

export function enabledSkillSourcesForSpace(spaceSlug: string) {
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    const personId = yield* auth.currentPersonId()
    const spaceId = yield* spaceIdOrMain(personId, spaceSlug).pipe(
      Effect.mapError((cause) => new Error(cause.message)),
    )
    const plan = yield* activeRuntimePlanForSpace({ personId, spaceId })
    const space = yield* resolveRuntimeSpace({ personId, spaceId, plan })
    if (!space) return []
    const registry = yield* resolveCurrentPreparedSkillRegistry({
      personId,
      space,
      plan,
    })
    return registry.entries
      .filter((entry) => entry.enabled)
      .map(
        ({ preparedSkill }) =>
          ({
            id: preparedSkill.skillId,
            displayName: preparedSkill.display.name,
            description: preparedSkill.display.description,
            identity: preparedSkill.identity,
          }) satisfies SkillCommandSource,
      )
      .sort((left, right) => left.id.localeCompare(right.id))
  })
}

export function resolveSkillCommandForSpace(input: {
  readonly spaceSlug: string
  readonly commandName: string
}) {
  return Effect.gen(function* () {
    const commandName = input.commandName.trim()
    const matches = (yield* enabledSkillSourcesForSpace(
      input.spaceSlug,
    )).filter((source) => source.id === commandName)
    if (matches.length === 0) return null
    if (matches.length !== 1)
      return yield* Effect.fail(
        new Error(`Prepared skill "${commandName}" is ambiguous.`),
      )
    const skill = matches[0]!
    const selection: PreparedSkillSelectionRequest = {
      schemaVersion: PREPARED_SKILL_SELECTION_REQUEST_SCHEMA_VERSION,
      identities: [skill.identity],
    }
    return { name: skill.id, preparedSkillSelectionRequest: selection }
  })
}
