import type { GatewayRecord } from "@outer/gate/contracts/common"
import type { SpacePluginPin } from "@outer/gate/contracts/space-rules"
import type { ToolCallHookPhase } from "@outer/gate/contracts/tool-call-hooks"
import {
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Ref,
  type Scope,
  Stream,
} from "effect"
import type { PluginArtifact } from "#outer/plugins/artifact-schemas"
import type { PluginStoreApi } from "#outer/plugins/plugin-store"
import {
  type PluginScope,
  selectForScope,
  withPluginScope,
} from "#outer/plugins/plugin-scope"
import type { PluginPinPlace } from "#outer/plugins/runtime-source-schema"

export type LoadedPlugin = {
  readonly pluginId: string
  readonly pluginKey: string
  readonly checksum: string
  readonly fingerprint: string
  readonly folderId: string | null
  readonly versionId: string | null
  readonly root: string
  readonly artifact: PluginArtifact
  readonly bundleManifest: GatewayRecord | null
  readonly product: boolean
  readonly places: ReadonlyArray<PluginPinPlace>
}

export type PluginLoadRefusal = {
  readonly pluginId: string
  readonly checksum: string
  readonly places: ReadonlyArray<PluginPinPlace>
  readonly reason: "copy_unavailable" | "checksum_mismatch" | "invalid"
  readonly message: string
  readonly declaredHooks: ReadonlyArray<ToolCallHookPhase> | null
}

export type LoadedPluginSet = {
  readonly key: string
  readonly plugins: ReadonlyArray<LoadedPlugin>
  readonly refused: ReadonlyArray<PluginLoadRefusal>
}

export type LoadedPluginChange = {
  readonly added: ReadonlyArray<LoadedPlugin>
  readonly removed: ReadonlyArray<LoadedPlugin>
  readonly spaces: ReadonlySet<string> | "all"
  readonly withdrawn: ReadonlyArray<{
    readonly plugin: LoadedPlugin
    readonly spaceId: string
  }>
}

export type LoadedPluginsApi = {
  readonly current: Effect.Effect<LoadedPluginSet>
  readonly latest: Effect.Effect<LoadedPluginSet>
  readonly accountPinsFor: (input: {
    readonly person: string
    readonly computer?: {
      readonly computerId: string
      readonly kind: "mac" | "linux"
    }
  }) => Effect.Effect<ReadonlyArray<LoadedPlugin | PluginLoadRefusal>>
  readonly pinsFor: (input: {
    readonly spaceId: string
    readonly pins: ReadonlyArray<SpacePluginPin>
  }) => Effect.Effect<ReadonlyArray<LoadedPlugin | PluginLoadRefusal>>
  readonly refresh: Effect.Effect<LoadedPluginSet>
  readonly retryUnavailable: Effect.Effect<LoadedPluginSet>
  readonly changesWaitForIdle: Effect.Effect<boolean>
  readonly changes: Stream.Stream<LoadedPluginChange>
  readonly subscribeChanges: Effect.Effect<
    Stream.Stream<LoadedPluginChange>,
    never,
    Scope.Scope
  >
  readonly ownSpacesOf: (
    person: string | null,
  ) => Effect.Effect<ReadonlySet<string>>
  readonly scopeOf: (input: {
    readonly spaceId: string | null
    readonly person: string | null
  }) => Effect.Effect<PluginScope>
  readonly copyChanged: (root: string) => Effect.Effect<boolean>
  readonly readCopyFile: (input: {
    readonly root: string
    readonly path: string
  }) => Effect.Effect<string | null>
  readonly bindLiveTask: (probe: LiveTaskProbe) => Effect.Effect<void>
}

export type LiveTaskProbe = (space: {
  readonly spaceId: string
  readonly account: boolean
  readonly ownerId: string
}) => Effect.Effect<boolean>

export class LoadedPlugins extends Context.Service<
  LoadedPlugins,
  LoadedPluginsApi
>()("@outer/distro/LoadedPlugins") {}

export class LoadedPluginsSnapshot extends Context.Service<
  LoadedPluginsSnapshot,
  Ref.Ref<ReadonlyArray<LoadedPlugin>>
>()("@outer/distro/LoadedPluginsSnapshot") {}

export const loadedPluginCopies = Effect.gen(function* () {
  const binding = yield* Effect.serviceOption(LoadedPluginsBinding)
  const bound = Option.isSome(binding)
    ? yield* binding.value.poll
    : Option.none<LoadedPluginsApi>()
  if (Option.isSome(bound)) return (yield* bound.value.current).plugins
  const snapshot = yield* Effect.serviceOption(LoadedPluginsSnapshot)
  const none: ReadonlyArray<LoadedPlugin> = []
  return Option.isSome(snapshot) ? yield* Ref.get(snapshot.value) : none
})

export function withSpacePlugins(
  loaded: Option.Option<LoadedPluginsApi>,
  spaceId: string,
) {
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Option.isNone(loaded)
      ? effect
      : loaded.value
          .scopeOf({ spaceId, person: null })
          .pipe(
            Effect.flatMap((scope) =>
              effect.pipe(
                withPluginScope(scope.spaceId === null ? null : scope),
              ),
            ),
          )
}

export function placePluginCopies(input: {
  readonly spaceId: string
  readonly pins: ReadonlyArray<SpacePluginPin>
}) {
  return Effect.gen(function* () {
    const binding = yield* Effect.serviceOption(LoadedPluginsBinding)
    const bound = Option.isSome(binding)
      ? yield* binding.value.poll
      : Option.none<LoadedPluginsApi>()
    if (Option.isSome(bound) && input.pins.length > 0)
      yield* bound.value.pinsFor({
        spaceId: input.spaceId,
        pins: input.pins,
      })
  })
}

export function loadedPluginCopiesForTask(input: {
  readonly spaceId: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const binding = yield* Effect.serviceOption(LoadedPluginsBinding)
    const bound = Option.isSome(binding)
      ? yield* binding.value.poll
      : Option.none<LoadedPluginsApi>()
    const none: ReadonlyArray<LoadedPlugin> = []
    if (Option.isNone(bound)) return none
    const loaded = bound.value
    const scope = yield* loaded.scopeOf({
      spaceId: input.spaceId,
      person: input.personId,
    })
    return selectForScope((yield* loaded.current).plugins, {
      scope,
      pluginId: (plugin) => plugin.pluginId,
      places: (plugin) => plugin.places,
    })
  })
}

export function placeTaskPluginCopies<E, R>(
  loaded: LoadedPluginsApi,
  task: Effect.Effect<
    Option.Option<{ readonly spaceId: string; readonly personId: string }>,
    E,
    R
  >,
) {
  return Effect.gen(function* () {
    const none = Option.none<{
      readonly personId: string
      readonly unplaced: ReadonlyArray<PluginLoadRefusal>
    }>()
    const current = yield* loaded.current
    if (!current.refused.some((entry) => entry.reason === "copy_unavailable"))
      return none
    const read = yield* task
    if (Option.isNone(read)) return none
    const scope = yield* loaded.scopeOf({
      spaceId: read.value.spaceId,
      person: read.value.personId,
    })
    const unplaced = (set: LoadedPluginSet) =>
      selectForScope(
        set.refused.filter((entry) => entry.reason === "copy_unavailable"),
        {
          scope,
          pluginId: (entry) => entry.pluginId,
          places: (entry) => entry.places,
        },
      )
    if (unplaced(current).length === 0) return none
    return Option.some({
      personId: read.value.personId,
      unplaced: unplaced(yield* loaded.retryUnavailable),
    })
  })
}

export function pluginCopyChanged(root: string) {
  return Effect.gen(function* () {
    const binding = yield* Effect.serviceOption(LoadedPluginsBinding)
    const bound = Option.isSome(binding)
      ? yield* binding.value.poll
      : Option.none<LoadedPluginsApi>()
    return Option.isSome(bound) ? yield* bound.value.copyChanged(root) : false
  })
}

const loadedPluginsSnapshotLayer = Layer.effect(
  LoadedPluginsSnapshot,
  Ref.make<ReadonlyArray<LoadedPlugin>>([]),
)

export class LoadedPluginsBinding extends Context.Service<
  LoadedPluginsBinding,
  {
    readonly bind: (implementation: LoadedPluginsApi) => Effect.Effect<void>
    readonly poll: Effect.Effect<Option.Option<LoadedPluginsApi>>
  }
>()("@outer/distro/LoadedPluginsBinding") {}

const loadedPluginsBindingContext = Layer.effectContext(
  Effect.gen(function* () {
    const bound = yield* Deferred.make<LoadedPluginsApi>()
    const implementation = Deferred.await(bound)
    const api: LoadedPluginsApi = {
      current: Effect.flatMap(implementation, (loaded) => loaded.current),
      latest: Effect.flatMap(implementation, (loaded) => loaded.latest),
      accountPinsFor: (input) =>
        Effect.flatMap(implementation, (loaded) =>
          loaded.accountPinsFor(input),
        ),
      pinsFor: (input) =>
        Effect.flatMap(implementation, (loaded) => loaded.pinsFor(input)),
      refresh: Effect.flatMap(implementation, (loaded) => loaded.refresh),
      retryUnavailable: Effect.flatMap(
        implementation,
        (loaded) => loaded.retryUnavailable,
      ),
      changesWaitForIdle: Effect.flatMap(
        implementation,
        (loaded) => loaded.changesWaitForIdle,
      ),
      changes: Stream.unwrap(
        Effect.map(implementation, (loaded) => loaded.changes),
      ),
      subscribeChanges: Effect.flatMap(
        implementation,
        (loaded) => loaded.subscribeChanges,
      ),
      ownSpacesOf: (person) =>
        Effect.flatMap(implementation, (loaded) => loaded.ownSpacesOf(person)),
      scopeOf: (input) =>
        Effect.flatMap(implementation, (loaded) => loaded.scopeOf(input)),
      copyChanged: (root) =>
        Effect.flatMap(implementation, (loaded) => loaded.copyChanged(root)),
      readCopyFile: (input) =>
        Effect.flatMap(implementation, (loaded) => loaded.readCopyFile(input)),
      bindLiveTask: (probe) =>
        Effect.flatMap(implementation, (loaded) => loaded.bindLiveTask(probe)),
    }
    return Context.make(LoadedPlugins, LoadedPlugins.of(api)).pipe(
      Context.add(
        LoadedPluginsBinding,
        LoadedPluginsBinding.of({
          bind: (loaded) => Deferred.succeed(bound, loaded).pipe(Effect.asVoid),
          poll: Deferred.poll(bound).pipe(
            Effect.flatMap((polled) =>
              Option.isSome(polled)
                ? Effect.map(polled.value, Option.some)
                : Effect.succeed(Option.none<LoadedPluginsApi>()),
            ),
          ),
        }),
      ),
    )
  }),
)

export class PluginStoreBinding extends Context.Service<
  PluginStoreBinding,
  {
    readonly bind: (store: PluginStoreApi) => Effect.Effect<void>
    readonly store: Effect.Effect<PluginStoreApi>
  }
>()("@outer/distro/PluginStoreBinding") {}

const pluginStoreBindingLayer = Layer.effect(
  PluginStoreBinding,
  Effect.gen(function* () {
    const bound = yield* Deferred.make<PluginStoreApi>()
    return PluginStoreBinding.of({
      bind: (store) => Deferred.succeed(bound, store).pipe(Effect.asVoid),
      store: Deferred.await(bound),
    })
  }),
)

export const boundPluginStore = PluginStoreBinding.use(
  (binding) => binding.store,
)

type LoadedPluginsListener = (
  plugins: ReadonlyArray<LoadedPlugin>,
) => Effect.Effect<void>

export class LoadedPluginsListeners extends Context.Service<
  LoadedPluginsListeners,
  {
    readonly add: (listener: LoadedPluginsListener) => Effect.Effect<void>
    readonly announce: LoadedPluginsListener
  }
>()("@outer/distro/LoadedPluginsListeners") {}

const loadedPluginsListenersLayer = Layer.sync(LoadedPluginsListeners, () => {
  const listeners: Array<LoadedPluginsListener> = []
  return LoadedPluginsListeners.of({
    add: (listener) =>
      Effect.sync(() => {
        listeners.push(listener)
      }),
    announce: (plugins) =>
      Effect.forEach(listeners, (listener) => listener(plugins), {
        discard: true,
      }),
  })
})

export const loadedPluginsHandleLayer = Layer.mergeAll(
  pluginStoreBindingLayer,
  loadedPluginsBindingContext,
  loadedPluginsSnapshotLayer,
  loadedPluginsListenersLayer,
)
