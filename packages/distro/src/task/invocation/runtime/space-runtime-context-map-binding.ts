import {
  SpaceProjectionService,
  type SpaceProjectionServiceApi,
} from "@outer/gate"
import { Effect } from "effect"
import { SpaceRuntimeContextError } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import {
  PluginArtifactHost,
  type PluginArtifactHostApi,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import type {
  BoundSpaceRuntimeContextMapApi,
  SpaceRuntimeContext,
  SpaceRuntimeContextKey,
  SpaceRuntimeContextMapApi,
  SpaceRuntimeContextMapPlace,
  SpaceRuntimeContextRequest,
} from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import type { SpaceRulesPin } from "#outer/spaces/space-rules-read"

function sameRulesPin(
  left: SpaceRulesPin | undefined,
  right: SpaceRulesPin | undefined,
) {
  return (
    left?.versionId === right?.versionId &&
    left?.mainVersionId === right?.mainVersionId
  )
}

function matchesPinnedKey(
  pinned: SpaceRuntimeContext,
  key: SpaceRuntimeContextKey,
) {
  return (
    pinned.key.personId === key.personId &&
    pinned.key.spaceId === key.spaceId &&
    sameRulesPin(pinned.key.rules, key.rules) &&
    JSON.stringify(pinned.key.collectiveTask) ===
      JSON.stringify(key.collectiveTask) &&
    pinned.key.runtimeGraphRevision.fingerprint ===
      key.runtimeGraphRevision.fingerprint
  )
}

function matchesPinnedRequest(
  pinned: SpaceRuntimeContext,
  request: SpaceRuntimeContextRequest,
) {
  return (
    pinned.key.personId === request.personId &&
    pinned.key.spaceId === request.spaceId &&
    sameRulesPin(pinned.key.rules, request.rules) &&
    pinned.key.collectiveTask?.taskId === request.collectiveTaskId
  )
}

export function bindSpaceRuntimeContextMap(input: {
  readonly map: SpaceRuntimeContextMapApi
  readonly pluginArtifactHost: PluginArtifactHostApi
  readonly spaceProjection: SpaceProjectionServiceApi
  readonly pinnedContext?: SpaceRuntimeContext
}): BoundSpaceRuntimeContextMapApi {
  const pluginArtifactHost = PluginArtifactHost.of(input.pluginArtifactHost)
  const spaceProjection = SpaceProjectionService.of(input.spaceProjection)
  const close = <A, E>(
    effect: Effect.Effect<A, E, SpaceRuntimeContextMapPlace>,
  ) =>
    effect.pipe(
      Effect.provideService(PluginArtifactHost, pluginArtifactHost),
      Effect.provideService(SpaceProjectionService, spaceProjection),
    )
  return {
    key: (request) =>
      input.pinnedContext && matchesPinnedRequest(input.pinnedContext, request)
        ? input.pinnedContext.key.collectiveTask
          ? input.map.key(request).pipe(
              Effect.flatMap((key) =>
                matchesPinnedKey(input.pinnedContext!, key)
                  ? Effect.succeed(input.pinnedContext!.key)
                  : Effect.fail(
                      new SpaceRuntimeContextError({
                        reason: "stale_key",
                        message:
                          "Pinned collective runtime context must retain its exact current Task owner key.",
                      }),
                    ),
              ),
            )
          : Effect.succeed(input.pinnedContext.key)
        : input.map.key(request),
    get: (key) =>
      input.pinnedContext && matchesPinnedKey(input.pinnedContext, key)
        ? input.pinnedContext.key.collectiveTask
          ? close(input.map.get(key))
          : Effect.succeed(input.pinnedContext)
        : close(input.map.get(key)),
    resolve: (request) =>
      input.pinnedContext && matchesPinnedRequest(input.pinnedContext, request)
        ? input.pinnedContext.key.collectiveTask
          ? close(input.map.get(input.pinnedContext.key))
          : Effect.succeed(input.pinnedContext)
        : close(input.map.resolve(request)),
    prewarm: (request) =>
      input.pinnedContext && matchesPinnedRequest(input.pinnedContext, request)
        ? input.pinnedContext.key.collectiveTask
          ? close(input.map.get(input.pinnedContext.key)).pipe(Effect.asVoid)
          : Effect.void
        : close(input.map.prewarm(request)),
    invalidate: input.map.invalidate,
    clearUser: input.map.clearUser,
  }
}
