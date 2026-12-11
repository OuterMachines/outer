import { Effect, Option, Schema } from "effect"
import type { TaskPlacesApi } from "#outer/execution-host/task-places"
import {
  type LoadedPlugin,
  loadedPluginCopies,
} from "#outer/plugins/loaded-plugins-service"
import { defaultRootFor } from "#outer/spaces/default-root"
import { HandleService } from "#outer/handles/service"

const ProvidersSchema = Schema.Array(
  Schema.Struct({
    capabilities: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
)

const PlaceServerSchema = Schema.Struct({
  type: Schema.Literal("managed_mcp_server"),
  serverId: Schema.String,
  wake: Schema.optional(Schema.String),
})

type RetiredServer = {
  readonly serverId: string
  readonly wake?: string | undefined
}

type RetiredFrom =
  | {
      readonly kind: "space"
      readonly spaceId: string
      readonly space: string
      readonly personId: string
    }
  | {
      readonly kind: "gateway"
      readonly spaces: Effect.Effect<
        ReadonlyArray<{ readonly spaceId: string; readonly personId: string }>
      >
    }

function placeServersOf(plugin: LoadedPlugin): ReadonlyArray<RetiredServer> {
  return Option.match(
    Schema.decodeUnknownOption(ProvidersSchema)(
      plugin.artifact.contributions.contributes.providers,
    ),
    {
      onNone: () => [],
      onSome: (providers) =>
        providers.flatMap((provider) =>
          (provider.capabilities ?? []).flatMap((capability) =>
            Option.match(
              Schema.decodeUnknownOption(PlaceServerSchema)(capability),
              {
                onNone: () => [],
                onSome: (server) => [
                  { serverId: server.serverId, wake: server.wake },
                ],
              },
            ),
          ),
        ),
    },
  )
}

function onIn(plugins: ReadonlyArray<LoadedPlugin>, spaceId: string) {
  return plugins.some(
    (plugin) =>
      plugin.places.length === 0 ||
      plugin.places.some((place) => place.account || place.spaceId === spaceId),
  )
}

export function retirePluginServers(input: {
  readonly places: TaskPlacesApi
  readonly pluginId: string
  readonly from: RetiredFrom
}) {
  return Effect.gen(function* () {
    const loaded = (yield* loadedPluginCopies).filter(
      (plugin) => plugin.pluginId === input.pluginId,
    )
    const servers = [
      ...new Map(
        loaded
          .flatMap(placeServersOf)
          .map((server) => [server.serverId, server]),
      ).values(),
    ]
    if (servers.length === 0) return
    const name =
      loaded.find((plugin) => plugin.artifact.manifest.displayName)?.artifact
        .manifest.displayName ?? input.pluginId
    const spaces =
      input.from.kind === "space"
        ? [{ spaceId: input.from.spaceId, personId: input.from.personId }]
        : (yield* input.from.spaces).filter((space) =>
            onIn(loaded, space.spaceId),
          )
    const wakeAs = servers.some((server) => server.wake !== undefined)
      ? (yield* Effect.forEach(spaces, (space) =>
          defaultRootFor({
            spaceId: space.spaceId,
            viewer: space.personId,
          }).pipe(
            Effect.map((root) =>
              Option.isNone(root)
                ? []
                : [{ taskId: root.value.taskId, personId: space.personId }],
            ),
            Effect.orElseSucceed(() => []),
          ),
        )).flat()
      : []
    const reason =
      input.from.kind === "space"
        ? `${name} was turned off in ${input.from.space}.`
        : `${name} was uninstalled.`
    yield* input.places.retirePlugin({
      spaceId: input.from.kind === "space" ? input.from.spaceId : null,
      reason,
      servers,
      wakeAs,
    })
    const handles = yield* Effect.serviceOption(HandleService)
    if (Option.isSome(handles))
      yield* Effect.forEach(
        spaces,
        (space) =>
          handles.value.retirePluginInSpace({
            personId: space.personId,
            spaceId: space.spaceId,
            pluginId: input.pluginId,
            reason,
          }),
        { discard: true },
      )
  })
}
