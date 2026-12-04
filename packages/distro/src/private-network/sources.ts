import {
  PrivateNetworkConfigurationSchema,
  type PrivateNetworkConfiguration,
  type PluginPrivateNetwork,
} from "@outer/gate/contracts/private-network"
import {
  PrivateNetworkError,
  type PrivateNetworkConnector,
} from "@outer/services/private-network"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  PubSub,
  Schema,
  Scope,
  Stream,
} from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { recordsChangedHubOf } from "#outer/journal/records-admitted"
import { isCompiledRuntimeExecutable } from "#outer/runtime-executable/identity"
import {
  NativeHelperDeclarationSchema,
  resolvePreparedNativeHelper,
  resolveReleasedNativeHelper,
} from "#outer/runtime-executable/native-helper-resources"
import {
  LoadedPlugins,
  loadedPluginCopies,
  pluginCopyChanged,
} from "#outer/plugins/loaded-plugins-service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  PrivateNetworkProcessHost,
  spawnPrivateNetworkProcess,
} from "#outer/private-network/process-host"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import {
  pluginHostKey,
  pluginHostPlacement,
} from "#outer/runtime/services/plugin-runtime/plugin-hosts"
import { hostedPrivateNetworkConnector } from "#outer/private-network/hosted-connector"

export type PrivateNetworkSource = {
  readonly pluginId: string
  readonly revision: string
  readonly configuration: PrivateNetworkConfiguration
  readonly options: Schema.JsonObject
  readonly declaration: PluginPrivateNetwork
  readonly load: Effect.Effect<PrivateNetworkConnector, PrivateNetworkError>
  readonly spawn: (
    args: ReadonlyArray<string>,
  ) => Effect.Effect<void, PrivateNetworkError, Scope.Scope>
}

export class PrivateNetworkSources extends Context.Service<
  PrivateNetworkSources,
  {
    readonly current: (
      spaceId: string,
    ) => Effect.Effect<PrivateNetworkSource | null, PrivateNetworkError>
    readonly changes: (
      spaceId: string,
    ) => Effect.Effect<Stream.Stream<void>, never, Scope.Scope>
  }
>()("@outer/distro/PrivateNetworkSources") {}

const invalid = () =>
  new PrivateNetworkError({
    code: "configuration",
    message: "The Space's private connection is unavailable or invalid.",
  })

export const privateNetworkSourcesLayer = Layer.effect(
  PrivateNetworkSources,
  Effect.gen(function* () {
    const rules = yield* SpaceRulesStore
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const context = yield* Effect.context()
    const processHost = yield* Effect.serviceOption(PrivateNetworkProcessHost)
    const distribution = yield* Effect.serviceOption(ProductDistributionService)
    const database = yield* SqliteGatewayDatabase
    const loaded = yield* Effect.serviceOption(LoadedPlugins)
    return PrivateNetworkSources.of({
      changes: (spaceId) =>
        Effect.gen(function* () {
          const records = yield* PubSub.subscribe(
            yield* recordsChangedHubOf(database),
          )
          const folderPaths = yield* rules.current(spaceId).pipe(
            Effect.map(
              (view) =>
                new Set<string | undefined>([
                  view.revision.folderId,
                  ...(view.beneath === null ? [] : [view.beneath.folderId]),
                ]),
            ),
            Effect.orElseSucceed(() => new Set<string | undefined>()),
          )
          return Stream.merge(
            Stream.fromSubscription(records).pipe(
              Stream.flatMap((batch) => Stream.fromIterable(batch)),
              Stream.filter(
                (change) =>
                  change.scope === "space" &&
                  change.id === spaceId &&
                  (folderPaths.size === 0 || folderPaths.has(change.subject)),
              ),
            ),
            Option.isSome(loaded) ? loaded.value.changes : Stream.empty,
          ).pipe(Stream.map(() => undefined))
        }),
      current: (spaceId) =>
        Effect.gen(function* () {
          const pins = (yield* rules.current(spaceId)).file.plugins
          const copies = yield* loadedPluginCopies.pipe(Effect.provide(context))
          const sources: Array<PrivateNetworkSource> = []
          for (const pin of pins) {
            const plugin = copies.find(
              (copy) =>
                copy.pluginId === pin.id &&
                copy.places.some(
                  (place) => place.spaceId === spaceId && !place.account,
                ),
            )
            const declared =
              plugin?.artifact.manifest.privateNetwork ??
              (Option.isSome(distribution)
                ? distribution.value.plugins.find(
                    (candidate) => candidate.pluginJson.id === pin.id,
                  )?.pluginJson.privateNetwork
                : undefined)
            if (declared === undefined) continue
            const options = yield* Schema.decodeUnknownEffect(
              Schema.JsonObject,
            )(pin.options ?? {})
            if (options.enabled !== true) continue
            if (
              plugin === undefined ||
              !plugin.product ||
              pin.grants?.passwords !== true
            )
              return yield* Effect.fail(invalid())
            const declaration = declared
            const configuration = yield* Schema.decodeUnknownEffect(
              PrivateNetworkConfigurationSchema,
            )(options)
            const revision = canonicalJson({
              checksum: plugin.checksum,
              options,
              grants: pin.grants,
            })
            const load = Effect.gen(function* () {
              if (
                yield* pluginCopyChanged(plugin.root).pipe(
                  Effect.provide(context),
                )
              )
                return yield* Effect.fail(invalid())
              const target = {
                kind: "built" as const,
                modulePath: path.resolve(
                  plugin.root,
                  plugin.artifact.manifest.entrypoint,
                ),
              }
              return hostedPrivateNetworkConnector({
                key: pluginHostKey({
                  target,
                  artifactFingerprint: plugin.fingerprint,
                }),
                pluginId: plugin.pluginId,
                placement: pluginHostPlacement({
                  distribution,
                  pluginId: plugin.pluginId,
                  artifactFingerprint: plugin.fingerprint,
                  target,
                }),
                modulePath: path.join(plugin.root, declaration.module),
              })
            }).pipe(Effect.mapError(invalid))
            const spawn = (args: ReadonlyArray<string>) =>
              Effect.gen(function* () {
                if (
                  yield* pluginCopyChanged(plugin.root).pipe(
                    Effect.provide(context),
                  )
                )
                  return yield* Effect.fail(invalid())
                const helpers = (
                  plugin.artifact.manifest.sidecars ?? []
                ).filter(
                  (candidate) =>
                    declaration.nativeHelpers.includes(candidate.id) &&
                    candidate.nativeHelper?.platform === process.platform &&
                    candidate.nativeHelper.architectures.some(
                      (architecture) => architecture === process.arch,
                    ),
                )
                if (helpers.length !== 1) return yield* Effect.fail(invalid())
                const sidecar = yield* Schema.decodeUnknownEffect(
                  NativeHelperDeclarationSchema,
                )(helpers[0])
                const product = Option.isSome(distribution)
                  ? distribution.value.plugins.find(
                      (candidate) =>
                        candidate.pluginJson.id === plugin.pluginId &&
                        candidate.integrity.artifactFingerprint ===
                          plugin.artifact.integrity.artifactFingerprint,
                    )
                  : undefined
                const resource = isCompiledRuntimeExecutable()
                  ? yield* resolveReleasedNativeHelper({
                      pluginId: plugin.pluginId,
                      sidecar,
                    })
                  : product !== undefined
                    ? yield* resolvePreparedNativeHelper({
                        pluginRoot: product.sourceRoot,
                        sidecar,
                      })
                    : yield* Effect.fail(invalid())
                const start = Option.isSome(processHost)
                  ? processHost.value.spawn
                  : spawnPrivateNetworkProcess
                return yield* start(
                  path.join(
                    resource.sourcePath,
                    sidecar.nativeHelper.executableRelativePath,
                  ),
                  args,
                )
              }).pipe(
                Effect.provideService(FileSystem.FileSystem, fs),
                Effect.provideService(Path.Path, path),
                Effect.mapError(invalid),
              )
            sources.push({
              pluginId: plugin.pluginId,
              revision,
              configuration,
              options,
              declaration,
              load,
              spawn,
            })
          }
          if (sources.length > 1)
            return yield* Effect.fail(
              new PrivateNetworkError({
                code: "configuration",
                message:
                  "A Space may enable only one private network connection.",
              }),
            )
          return sources[0] ?? null
        }).pipe(Effect.mapError(invalid)),
    })
  }),
)
