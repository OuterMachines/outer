import {
  processorModelDiscoveryMoved,
  processorRuntimePacksLanded,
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
import {
  SqliteGatewayDatabase,
  SqliteTablesRead,
} from "@outer/gate-adapters/sqlite"
import { Clock, Context, Deferred, Effect, Exit, Layer, Option } from "effect"
import { lastWrittenAt } from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"

type ProjectionDataSnapshot = {
  readonly pluginsKey: string
  readonly accountRevision: number
  readonly tablesRead: ReadonlySet<string>
  readonly writtenAt: number
  readonly revision: number
  readonly builtAtMs: number
  readonly fromLatestPlugins: boolean
  readonly data: ProjectionData
}

const makeSpaceProjectionDataCache = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const entries = new Map<string, ProjectionDataSnapshot>()
  const inFlight = new Map<
    string,
    Deferred.Deferred<ProjectionDataSnapshot, unknown>
  >()
  let revision = 0
  const cacheKey = (context: SpaceOperationContext) =>
    JSON.stringify([
      context.actingPrincipal.contextIdentityId,
      context.actingPrincipal,
    ])
  const writes = writeClockOf(database)
  const currentMeta = Effect.gen(function* () {
    const plugins = yield* (yield* LoadedPlugins).latest
    return {
      pluginsKey: plugins.key,
      accountRevision: accountProjectionRevision(),
    } as const
  })
  const snapshotFresh = (
    context: SpaceOperationContext,
    snapshot: ProjectionDataSnapshot,
    duringReload: DuringPluginReload,
  ) =>
    Effect.gen(function* () {
      const meta = yield* currentMeta
      if (
        snapshot.pluginsKey !== meta.pluginsKey ||
        snapshot.accountRevision !== meta.accountRevision ||
        !(duringReload === "use_latest" || !snapshot.fromLatestPlugins) ||
        lastWrittenAt(writes, snapshot.tablesRead) > snapshot.writtenAt
      )
        return false
      const discoveryMoved = yield* processorModelDiscoveryMoved
      if (
        someDiscoveryFailed(snapshot.data.processorModelCatalogs) &&
        discoveryMoved(
          context.actingPrincipal.contextIdentityId,
          snapshot.builtAtMs,
        )
      )
        return false
      const installingProcessors = [
        ...(snapshot.data.processorModelCatalogs?.entries() ?? []),
      ].flatMap(([processorId, discovery]) =>
        discovery.kind === "unavailable" && discovery.installing
          ? [processorId]
          : [],
      )
      if (
        installingProcessors.length > 0 &&
        (yield* processorRuntimePacksLanded({
          sources: snapshot.data.activePluginRuntimeSources,
          processorIds: installingProcessors,
        }))
      )
        return false
      return true
    })
  const reusableHit = (
    context: SpaceOperationContext,
    duringReload: DuringPluginReload,
  ) =>
    Effect.gen(function* () {
      const cached = entries.get(cacheKey(context))
      if (
        cached === undefined ||
        !(yield* snapshotFresh(context, cached, duringReload))
      )
        return Option.none<ProjectionDataSnapshot>()
      const outer = yield* SqliteTablesRead
      if (outer !== null)
        for (const table of cached.tablesRead) outer.add(table)
      return Option.some(cached)
    })
  const build = (
    context: SpaceOperationContext,
    runtime: ProjectionRuntimeResolution,
    duringReload: DuringPluginReload,
    tablesRead: Set<string>,
    startedAt: number,
  ) =>
    Effect.gen(function* () {
      const meta = yield* currentMeta
      const builtAtMs = yield* Clock.currentTimeMillis
      const data = yield* buildProjectionData(context, runtime).pipe(
        Effect.provideService(SqliteTablesRead, tablesRead),
      )
      revision += 1
      const snapshot: ProjectionDataSnapshot = {
        pluginsKey: meta.pluginsKey,
        accountRevision: meta.accountRevision,
        tablesRead,
        writtenAt: startedAt,
        revision,
        builtAtMs,
        fromLatestPlugins: duringReload === "use_latest",
        data,
      }
      const key = cacheKey(context)
      const existing = entries.get(key)
      if (existing === undefined || snapshot.writtenAt >= existing.writtenAt) {
        entries.set(key, snapshot)
        if (entries.size > 128) {
          const oldest = entries.keys().next()
          if (!oldest.done) entries.delete(oldest.value)
        }
      }
      const outer = yield* SqliteTablesRead
      if (outer !== null) for (const table of tablesRead) outer.add(table)
      return snapshot
    })
  const load = (
    context: SpaceOperationContext,
    input: { readonly duringReload?: DuringPluginReload } = {},
  ) =>
    Effect.gen(function* () {
      yield* requireProjectionRuntimeOutsideTransaction
      const duringReload = input.duringReload ?? "wait"
      const key = `${cacheKey(context)}\0${duringReload}`
      for (;;) {
        const hit = yield* reusableHit(context, duringReload)
        if (Option.isSome(hit)) return hit.value
        const pending = inFlight.get(key)
        if (pending !== undefined) {
          const result = yield* Deferred.await(pending).pipe(Effect.result)
          if (
            result._tag === "Success" &&
            (yield* snapshotFresh(context, result.success, duringReload))
          ) {
            const outer = yield* SqliteTablesRead
            if (outer !== null)
              for (const table of result.success.tablesRead) outer.add(table)
            return result.success
          }
          continue
        }
        const gate = Deferred.makeUnsafe<ProjectionDataSnapshot, unknown>()
        inFlight.set(key, gate)
        return yield* Effect.gen(function* () {
          const startedAt = writes.generation
          const tablesRead = new Set<string>()
          const runtime = yield* resolveProjectionRuntime(context, undefined, {
            duringReload,
          }).pipe(Effect.provideService(SqliteTablesRead, tablesRead))
          const refreshed = yield* reusableHit(context, duringReload)
          if (Option.isSome(refreshed)) return refreshed.value
          return yield* build(
            context,
            runtime,
            duringReload,
            tablesRead,
            startedAt,
          )
        }).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (inFlight.get(key) === gate) inFlight.delete(key)
              if (Exit.isSuccess(exit))
                Deferred.doneUnsafe(gate, Exit.succeed(exit.value))
              else Deferred.doneUnsafe(gate, Exit.failCause(exit.cause))
            }),
          ),
        )
      }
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
