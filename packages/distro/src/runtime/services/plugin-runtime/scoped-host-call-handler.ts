import { Effect } from "effect"
import type { PluginArtifactScopedHostCallHandler } from "#outer/runtime/services/plugin-runtime/artifact-host"

export function bindScopedPluginHostCallHandler<R>(input: {
  readonly handler: PluginArtifactScopedHostCallHandler<R>
  readonly runtimePackHandler: PluginArtifactScopedHostCallHandler
  readonly runtimePackOverride?: boolean
}) {
  return Effect.gen(function* () {
    const context = yield* Effect.context<R>()
    const handler: PluginArtifactScopedHostCallHandler = (request) =>
      (request.capability === "host.runtime-pack" && !input.runtimePackOverride
        ? input.runtimePackHandler(request)
        : input.handler(request)
      ).pipe(Effect.provide(context))
    return handler
  })
}
