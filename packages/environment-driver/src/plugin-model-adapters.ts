import { pathToFileURL } from "node:url"
import type { ScriptedModelAdapterFactory } from "#environment-driver/model-server"
import { Cause, Effect, FileSystem, Option, Path, Schema } from "effect"

const DistributionSchema = Schema.Struct({
  marketplaceCatalog: Schema.NullOr(Schema.String),
})

const CatalogSchema = Schema.Struct({
  bundles: Schema.Array(Schema.Struct({ path: Schema.String })),
})

const ContributionsSchema = Schema.Struct({
  contributes: Schema.Struct({
    scriptedModelAdapters: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          module: Schema.String,
          exportName: Schema.String,
        }),
      ),
    ),
  }),
})

const ModuleExportsSchema = Schema.Record(Schema.String, Schema.Unknown)

const AdapterSchema = Schema.declare<ScriptedModelAdapterFactory>(
  (value): value is ScriptedModelAdapterFactory =>
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "open" in value &&
    typeof value.open === "function",
)

const readJson = <A>(file: string, schema: Schema.Codec<A, unknown>) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(file)).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown)),
    ),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.option,
  )

const adapterInPlugin = (input: {
  readonly id: string
  readonly pluginRoot: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const contributions = yield* readJson(
      path.join(input.pluginRoot, "contributions.json"),
      ContributionsSchema,
    )
    const declared = Option.getOrNull(
      contributions,
    )?.contributes.scriptedModelAdapters?.find(
      (adapter) => adapter.id === input.id,
    )
    if (declared === undefined)
      return Option.none<ScriptedModelAdapterFactory>()
    const modulePath = yield* fs.realPath(
      path.join(input.pluginRoot, declared.module),
    )
    if (
      !modulePath.startsWith(
        `${yield* fs.realPath(input.pluginRoot)}${path.sep}`,
      )
    )
      return Option.none<ScriptedModelAdapterFactory>()
    const loaded = yield* Effect.tryPromise(
      () => import(pathToFileURL(modulePath).href),
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(ModuleExportsSchema)))
    const adapter = yield* Schema.decodeUnknownEffect(AdapterSchema)(
      loaded[declared.exportName],
    )
    return adapter.id === input.id
      ? Option.some(adapter)
      : Option.none<ScriptedModelAdapterFactory>()
  })

const preparedPluginRoots = (input: {
  readonly distributionFile: string | null
  readonly distributionRoot: string | null
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    if (input.distributionFile === null || input.distributionRoot === null)
      return []
    const root = path.resolve(input.distributionRoot)
    const distribution = yield* readJson(
      input.distributionFile,
      DistributionSchema,
    )
    const catalogPath = Option.getOrNull(distribution)?.marketplaceCatalog
    if (catalogPath === null || catalogPath === undefined) return []
    const catalog = yield* readJson(
      path.resolve(root, catalogPath),
      CatalogSchema,
    )
    return Option.isNone(catalog)
      ? []
      : catalog.value.bundles.map((bundle) => path.resolve(root, bundle.path))
  })

export const pluginModelAdapter = (input: {
  readonly id: string
  readonly distributionFile: string | null
  readonly distributionRoot: string | null
  readonly pluginRoot: (
    id: string,
  ) => Effect.Effect<Option.Option<string>, string>
}) =>
  Effect.gen(function* () {
    for (const pluginRoot of yield* preparedPluginRoots(input)) {
      const adapter = yield* adapterInPlugin({ id: input.id, pluginRoot })
      if (Option.isSome(adapter)) return adapter
    }
    const pluginRoot = yield* input.pluginRoot(input.id)
    if (Option.isNone(pluginRoot))
      return Option.none<ScriptedModelAdapterFactory>()
    return yield* adapterInPlugin({
      id: input.id,
      pluginRoot: pluginRoot.value,
    })
  }).pipe(
    Effect.catchCause((cause) => {
      const failure = Cause.squash(cause)
      return Effect.fail(
        typeof failure === "string"
          ? failure
          : failure instanceof Error
            ? failure.message
            : String(failure),
      )
    }),
  )
