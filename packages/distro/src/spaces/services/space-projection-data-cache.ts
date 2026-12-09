import {
  processorModelDiscoveryMoved,
  someDiscoveryFailed,
} from "#outer/spaces/services/processor-model-discovery"
import { accountProjectionRevision } from "#outer/spaces/services/space-projection-cache"
import {
  buildProjectionData,
  resolveProjectionRuntime,
  requireProjectionRuntimeOutsideTransaction,
  type ProjectionData,
  type ProjectionRuntimeResolution,
} from "#outer/spaces/services/space-projection-data"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import type { DuringPluginReload } from "#outer/plugins/plugin-sources"
import type { SpaceOperationContext } from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Context, Effect, Layer, Option } from "effect"
import { writeClockOf } from "#outer/database/write-clock"

type ProjectionDataSnapshot = {
  readonly signature: string
  readonly revision: number
  readonly builtAtMs: number
  readonly fromLatestPlugins: boolean
  readonly data: ProjectionData
}

const makeSpaceProjectionDataCache = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const entries = new Map<string, ProjectionDataSnapshot>()
  let revision = 0
  const cacheKey = (context: SpaceOperationContext) =>
    JSON.stringify([
      context.actingPrincipal.contextIdentityId,
      context.actingPrincipal,
    ])
  const writes = writeClockOf(database)
  const currentSignature = Effect.gen(function* () {
    const plugins = yield* (yield* LoadedPlugins).latest
    return JSON.stringify([
      writes.generation,
      accountProjectionRevision(),
      plugins.key,
    ])
  })
  const reusableHit = (
    context: SpaceOperationContext,
    duringReload: DuringPluginReload,
  ) =>
    Effect.gen(function* () {
      const signature = yield* currentSignature
      const cached = entries.get(cacheKey(context))
      const discoveryMoved = yield* processorModelDiscoveryMoved
      return cached?.signature === signature &&
        (duringReload === "use_latest" || !cached.fromLatestPlugins) &&
        !(
          someDiscoveryFailed(cached.data.processorModelCatalogs) &&
          discoveryMoved(
            context.actingPrincipal.contextIdentityId,
            cached.builtAtMs,
          )
        )
        ? Option.some(cached)
        : Option.none<ProjectionDataSnapshot>()
    })
  const build = (
    context: SpaceOperationContext,
    runtime: ProjectionRuntimeResolution,
    duringReload: DuringPluginReload,
  ) =>
    Effect.gen(function* () {
      const signature = yield* currentSignature
      const builtAtMs = yield* Clock.currentTimeMillis
      const data = yield* buildProjectionData(context, runtime)
      revision += 1
      const snapshot: ProjectionDataSnapshot = {
        signature,
        revision,
        builtAtMs,
        fromLatestPlugins: duringReload === "use_latest",
        data,
      }
      entries.set(cacheKey(context), snapshot)
      if (entries.size > 128) {
        const oldest = entries.keys().next()
        if (!oldest.done) entries.delete(oldest.value)
      }
      return snapshot
    })
  const load = (
    context: SpaceOperationContext,
    input: { readonly duringReload?: DuringPluginReload } = {},
  ) =>
    Effect.gen(function* () {
      yield* requireProjectionRuntimeOutsideTransaction
      const duringReload = input.duringReload ?? "wait"
      const hit = yield* reusableHit(context, duringReload)
      if (Option.isSome(hit)) return hit.value
      const runtime = yield* resolveProjectionRuntime(context, undefined, {
        duringReload,
      })
      const refreshed = yield* reusableHit(context, duringReload)
      if (Option.isSome(refreshed)) return refreshed.value
      return yield* build(context, runtime, duringReload)
    })
  return { load }
})

export class SpaceProjectionDataCache extends Context.Service<
  SpaceProjectionDataCache,
  Effect.Success<typeof makeSpaceProjectionDataCache>
>()("@outer/distro/SpaceProjectionDataCache") {}

export const spaceProjectionDataCacheLayer = Layer.effect(
  SpaceProjectionDataCache,
  makeSpaceProjectionDataCache,
)
