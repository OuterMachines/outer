import { Effect } from "effect"
import { capturedServices } from "#outer/effect/captured-services"
import { enabledSkillSourcesForSpace } from "#outer/runtime/services/skill-command-resolver"
import {
  CommandContribution,
  defineCommand,
} from "#outer/runtime/services/command-contribution-service"

const COMMAND_SURFACES = ["prompt"] as const

export const skillCommandContribution = Effect.map(
  capturedServices<
    Effect.Services<ReturnType<typeof enabledSkillSourcesForSpace>>
  >(),
  (services) =>
    CommandContribution.layer({
      id: "skills",
      commands: ({ spaceSlug }) =>
        enabledSkillSourcesForSpace(spaceSlug).pipe(
          Effect.map((skills) =>
            skills.map((skill) =>
              defineCommand({
                id: `skill.${skill.id}`,
                name: skill.id,
                title: skill.displayName ?? skill.id,
                description: skill.description,
                source: "skill",
                surfaces: [...COMMAND_SURFACES],
                action: { type: "prompt.template" },
                entrypoint: {
                  kind: "prompt",
                  actionType: "prompt.template",
                },
              }),
            ),
          ),
          Effect.provide(services),
        ),
    }),
)
