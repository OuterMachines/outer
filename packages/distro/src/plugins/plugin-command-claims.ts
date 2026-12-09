import { OUTER_CLI_COMMANDS } from "@outer/cli/commands"
import { PluginCommandDeclarationSchema } from "@outer/gate/contracts/place-server"
import { Data, Effect, Option, Schema } from "effect"
import { LoadedPluginsBinding } from "#outer/plugins/loaded-plugins-service"

const ProvidersSchema = Schema.Array(
  Schema.Struct({
    capabilities: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
)

const ServerCommandsSchema = Schema.Struct({
  type: Schema.Literal("managed_mcp_server"),
  commands: Schema.Array(PluginCommandDeclarationSchema),
})

const OUTER_OWN_COMMANDS: ReadonlyArray<string> = OUTER_CLI_COMMANDS

export class PluginCommandClaimed extends Data.TaggedError(
  "PluginCommandClaimed",
)<{
  readonly command: string
  readonly message: string
}> {}

function declaredCommandNames(providers: unknown): ReadonlyArray<string> {
  return Option.match(Schema.decodeUnknownOption(ProvidersSchema)(providers), {
    onNone: () => [],
    onSome: (decoded) =>
      decoded.flatMap((provider) =>
        (provider.capabilities ?? []).flatMap((capability) =>
          Option.match(
            Schema.decodeUnknownOption(ServerCommandsSchema)(capability),
            {
              onNone: () => [],
              onSome: (server) =>
                server.commands.map((declared) => declared.command),
            },
          ),
        ),
      ),
  })
}

type TurningOn = {
  readonly personId: string
  readonly plugins: ReadonlyArray<{
    readonly pluginId: string
    readonly displayName: string
    readonly providers: unknown
  }>
}

function claimRefusal(input: TurningOn) {
  return Effect.gen(function* () {
    const claiming = input.plugins.flatMap((plugin) =>
      declaredCommandNames(plugin.providers).map((command) => ({
        command,
        plugin,
      })),
    )
    if (claiming.length === 0) return undefined
    const own = claiming.find((claim) =>
      OUTER_OWN_COMMANDS.includes(claim.command),
    )
    if (own !== undefined)
      return new PluginCommandClaimed({
        command: own.command,
        message: `${own.plugin.displayName} adds the command outer ${own.command}, which is one of Outer's own commands, so it cannot be turned on.`,
      })
    const binding = yield* Effect.serviceOption(LoadedPluginsBinding)
    if (Option.isNone(binding)) return undefined
    const loaded = yield* binding.value.poll
    if (Option.isNone(loaded)) return undefined
    const current = yield* loaded.value.current
    const spaces = yield* loaded.value.ownSpacesOf(input.personId)
    const turningOn = new Set(input.plugins.map((plugin) => plugin.pluginId))
    for (const other of current.plugins) {
      if (turningOn.has(other.pluginId)) continue
      const onForPerson = other.places.some((place) =>
        place.account
          ? place.person === input.personId
          : spaces.has(place.spaceId),
      )
      if (!onForPerson) continue
      const held = declaredCommandNames(
        other.artifact.contributions.contributes.providers,
      )
      const taken = claiming.find((claim) => held.includes(claim.command))
      if (taken === undefined) continue
      const holder = other.artifact.manifest.displayName ?? other.pluginId
      return new PluginCommandClaimed({
        command: taken.command,
        message: `${taken.plugin.displayName} adds the command outer ${taken.command}, which the plugin ${holder} you have on already adds. Turn ${holder} off to turn ${taken.plugin.displayName} on.`,
      })
    }
    return undefined
  })
}

export function refuseClaimedPluginCommands(input: TurningOn) {
  return claimRefusal(input).pipe(
    Effect.flatMap((refusal) =>
      refusal === undefined ? Effect.void : Effect.fail(refusal),
    ),
  )
}
