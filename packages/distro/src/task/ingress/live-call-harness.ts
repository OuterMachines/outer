import { Effect, Predicate } from "effect"
import {
  loadedPluginsForUser,
  pluginScopeForSpace,
  sourceFromLoadedPlugin,
} from "#outer/plugins/plugin-sources"
import { sourceProviderCapabilities } from "#outer/plugins/runtime-source-schema"

export function liveCallHarnessTrust(input: {
  readonly personId: string
  readonly spaceId: string
  readonly processorId: string
}) {
  return Effect.gen(function* () {
    const scope = yield* pluginScopeForSpace({
      spaceId: input.spaceId,
      personId: input.personId,
    })
    const loaded = yield* loadedPluginsForUser(input.personId, { scope })
    const source = loaded.plugins
      .map((plugin) =>
        sourceFromLoadedPlugin(plugin, {
          person: loaded.person,
          scope: loaded.scope,
        }),
      )
      .find((source) =>
        sourceProviderCapabilities(source, "processor").some(
          (capability) =>
            capability["processorId"] === input.processorId &&
            Predicate.hasProperty(capability["capabilities"], "liveCall") &&
            capability["capabilities"].liveCall === true,
        ),
      )
    return source === undefined ? undefined : (source.trustClass ?? "untrusted")
  })
}

export function isLiveCallHarness(
  input: Parameters<typeof liveCallHarnessTrust>[0],
) {
  return liveCallHarnessTrust(input).pipe(
    Effect.map((trust) => trust === "product"),
  )
}
