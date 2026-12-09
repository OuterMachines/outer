import { Effect } from "effect"
import { prepareSpaceMcpServersTurnedOn } from "#outer/apps/services/mcp-runtime-preparation"
import {
  type ProductPluginLifecycleCommand,
  ProductPluginLifecycleService,
} from "#outer/plugins/product-plugins"
import { removeUninstalledHarnesses } from "#outer/spaces/agent-harness-plugins"
import { syncSpacesToAgents } from "#outer/spaces/space-agents"
import { OuterUsersRepository } from "#outer/users/repository"

export type ProductPluginMutation =
  | "install"
  | "uninstall"
  | "enable"
  | "disable"

function activePeople(pluginId: string) {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const people: Array<string> = []
    for (const user of yield* users.listUsers()) {
      if (user.status !== "active") continue
      const personId = yield* users.personOfLogin(user.id)
      if (personId !== null) people.push(personId)
    }
    return people
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "The people an uninstalled plugin left could not be read.",
        { pluginId, cause },
      ).pipe(Effect.as([])),
    ),
  )
}

function dropUninstalledHarnesses(pluginId: string, personId: string) {
  return Effect.gen(function* () {
    const people = [personId, ...(yield* activePeople(pluginId))]
    for (const person of new Set(people))
      yield* removeUninstalledHarnesses({
        personId: person,
        pluginId,
      }).pipe(
        Effect.flatMap((changed) =>
          changed ? syncSpacesToAgents(person) : Effect.void,
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Agents could not drop an uninstalled harness.", {
            personId: person,
            cause,
          }),
        ),
      )
  })
}

export function applyProductPluginMutation(input: {
  readonly action: ProductPluginMutation
  readonly command: ProductPluginLifecycleCommand
}) {
  return Effect.gen(function* () {
    const { action, command } = input
    const service = yield* ProductPluginLifecycleService
    const mutated = yield* action === "install"
      ? service.install(command)
      : action === "uninstall"
        ? service.uninstall(command)
        : service.setEnabled({ ...command, enabled: action === "enable" })
    if (
      (action === "install" || action === "enable") &&
      command.space !== undefined
    )
      yield* prepareSpaceMcpServersTurnedOn(command.space)
    if (action === "uninstall" && command.space === undefined)
      yield* dropUninstalledHarnesses(command.pluginId, command.actor.personId)
    return mutated
  })
}
