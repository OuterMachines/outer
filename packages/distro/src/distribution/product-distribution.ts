import {
  PluginCredentialOperationAdapterSchema,
  PluginCredentialHttpAdapterSchema,
} from "@outer/gate/contracts/plugin-host-declarations"
import { dirname, join } from "node:path"
import {
  type Gateway,
  type GatewayPlugin,
  type GatewayPluginIncludeOptions,
  GatewayPluginJsonSchema,
  Plugin,
} from "@outer/gate"
import {
  DEFAULT_EXECUTION_HOST_PRODUCT_POLICY,
  type ExecutionHostPolicy,
  ExecutionHostPolicySchema,
} from "@outer/services/execution-host"
import {
  type RuntimePackProductSupply,
  RuntimePackProductSupplySchema,
  type RuntimePackRequirement,
  RuntimePackRequirementSchema,
  RUNTIME_PACK_PRODUCT_SUPPLY_SCHEMA_VERSION,
} from "@outer/services/runtime-executable"
import {
  RequiredSchedulerProviderError,
  requireActiveSchedulerProvider,
  type SchedulerProviderCandidate,
} from "@outer/services/scheduler"
import {
  Context,
  Data,
  Effect,
  Layer,
  Option,
  type PubSub,
  Schema,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  type BundleManifest,
  BundleManifestSchema,
  type PluginArtifactManifest,
  PluginArtifactManifestSchema,
  type PluginContributions,
  PluginContributionsSchema,
  type PluginIntegrity,
  PluginIntegritySchema,
} from "#outer/plugins/artifact-schemas"
import { currentRuntimeExecutablePath } from "#outer/runtime-executable/platform"
import { withDownloadablePlugins } from "#outer/distribution/downloadable-plugin"
import {
  type HostedUpdateSettings,
  HostedUpdateSettingsSchema,
} from "#outer/fleet/hosted-release-note"

const PRODUCT_DISTRIBUTION_SCHEMA_VERSION =
  "outer.product-distribution.v5" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const Sha256ContentAddressPattern = /^sha256:[a-f0-9]{64}$/u
const ProductRelativePathSchema = NonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const normalized = value.replace(/\\/gu, "/")
    if (
      normalized.startsWith("/") ||
      /^[A-Za-z]:\//u.test(normalized) ||
      normalized.includes("\0")
    ) {
      return "Product distribution paths must be relative."
    }
    const parts = normalized.split("/")
    return parts.some((part) => part === "" || part === "." || part === "..")
      ? "Product distribution paths must stay inside the configured product root."
      : undefined
  }),
)

export const ProductMarketplaceEntrySchema = Schema.Struct({
  path: ProductRelativePathSchema,
  checksum: Schema.optional(
    Schema.String.check(Schema.isPattern(Sha256ContentAddressPattern)),
  ),
})

export const ProductMarketplaceCatalogSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  displayName: NonEmptyStringSchema,
  bundles: Schema.Array(ProductMarketplaceEntrySchema),
})
export type ProductMarketplaceEntry = Schema.Schema.Type<
  typeof ProductMarketplaceEntrySchema
>

const ProductCredentialOperationAdapterSchema = Schema.Struct({
  ...PluginCredentialOperationAdapterSchema.fields,
  pluginPackageName: NonEmptyStringSchema,
})

const ProductCredentialHttpAdapterSchema = Schema.Struct({
  ...PluginCredentialHttpAdapterSchema.fields,
  pluginPackageName: NonEmptyStringSchema,
})

const RetiredRuntimePackProviderSchema = Schema.Struct({
  providerId: NonEmptyStringSchema,
  retiredBy: NonEmptyStringSchema,
})

export const ProductDistributionDocumentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRODUCT_DISTRIBUTION_SCHEMA_VERSION),
  identity: Schema.Struct({
    id: NonEmptyStringSchema,
    name: NonEmptyStringSchema,
    description: NonEmptyStringSchema,
  }),
  marketplaceCatalog: Schema.NullOr(ProductRelativePathSchema),
  executionHostPolicy: Schema.optional(ExecutionHostPolicySchema),
  defaultPlugins: Schema.Array(NonEmptyStringSchema).check(
    Schema.makeFilter((ids) =>
      new Set(ids).size === ids.length
        ? undefined
        : "A product names each default plugin once.",
    ),
  ),
  corePlugins: Schema.optional(Schema.Array(NonEmptyStringSchema)).annotate({
    description:
      "Plugins the product cannot work without, which a managed policy's plugin list does not reach.",
  }),
  runtimePackRequirements: Schema.Record(
    NonEmptyStringSchema,
    RuntimePackRequirementSchema,
  ),
  runtimePackSupply: RuntimePackProductSupplySchema,
  retiredRuntimePackProviders: Schema.optional(
    Schema.Array(RetiredRuntimePackProviderSchema),
  ).annotate({
    description:
      "Runtime-pack provider ids this product no longer has, each with the change that retired it. A runtime-pack provision installed by hand on a computer under one of them is removed when a place that needs its pack sets up; a provision under any other provider no installed plugin bears is only ignored.",
  }),
})

export type ProductDistributionDocument = Schema.Schema.Type<
  typeof ProductDistributionDocumentSchema
>

export type ProductDistributionPlugin = {
  readonly packageName: string
  readonly isDefault: boolean
  readonly isCore?: boolean
  readonly sourceRoot: string
  readonly pluginJson: PluginArtifactManifest
  readonly contributions: PluginContributions
  readonly integrity: PluginIntegrity
  readonly bundleManifest: BundleManifest
  readonly developmentSourceRoot?: string
  readonly downloadUrl?: string
  readonly marketplaceImageFile?: string
  readonly marketplace?: {
    readonly id: string
    readonly personal: boolean
  }
}

export type ProductMarketplaceFeedStatus = {
  readonly id: string
  readonly label: string
  readonly address: string
  readonly personal: boolean
  readonly lastReadAt: string | null
  readonly reachable: boolean | null
  readonly error: string | null
}

export type ProductMarketplace = {
  readonly refreshed: PubSub.PubSub<void>
  readonly feeds: Effect.Effect<ReadonlyArray<ProductMarketplaceFeedStatus>>
  readonly refresh: Effect.Effect<ReadonlyArray<ProductMarketplaceFeedStatus>>
  readonly appUpdateReady: Effect.Effect<boolean>
  readonly markAppCurrent: Effect.Effect<void>
  readonly setPersonal: (
    addresses: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<ProductMarketplaceFeedStatus>>
}

type DevelopmentPluginPreparer = (
  sourceRoot: string,
) => Effect.Effect<string, Error>
type DevelopmentPluginLocator = (
  sourceRoot: string,
) => Effect.Effect<string | undefined, Error>
let developmentPluginPreparer: DevelopmentPluginPreparer | undefined
let developmentPluginWatcher:
  | ((sourceRoot: string) => Effect.Effect<void, Error>)
  | undefined
let developmentPluginLocator: DevelopmentPluginLocator | undefined

export function registerDevelopmentPluginPreparer(
  prepare: DevelopmentPluginPreparer,
  watch?: (sourceRoot: string) => Effect.Effect<void, Error>,
  locate?: DevelopmentPluginLocator,
) {
  developmentPluginPreparer = prepare
  developmentPluginWatcher = watch
  developmentPluginLocator = locate
}

export type ProductDistribution = {
  readonly schemaVersion: typeof PRODUCT_DISTRIBUTION_SCHEMA_VERSION
  readonly identity: ProductDistributionDocument["identity"]
  readonly marketplaceCatalog: {
    readonly relativePath: string
    readonly sourceRoot: string | null
  } | null
  readonly executionHostPolicy: ExecutionHostPolicy
  readonly credentialOperationAdapters: ReadonlyArray<
    Schema.Schema.Type<typeof ProductCredentialOperationAdapterSchema> & {
      readonly pluginId: string
      readonly artifactFingerprint: string
    }
  >
  readonly credentialHttpAdapters: ReadonlyArray<
    Schema.Schema.Type<typeof ProductCredentialHttpAdapterSchema> & {
      readonly pluginId: string
      readonly artifactFingerprint: string
    }
  >
  readonly releaseAssetsUrl?: string
  readonly placeSigningKeySha256?: string
  readonly marketplaceCatalogUrl?: string | null
  readonly hostedUpdates?: HostedUpdateSettings
  readonly plugins: ReadonlyArray<ProductDistributionPlugin>
  readonly runtimePackRequirements: Readonly<
    Record<string, RuntimePackRequirement>
  >
  readonly runtimePackSupply: RuntimePackProductSupply
  readonly retiredRuntimePackProviderIds?: ReadonlyArray<string>
  readonly resolvePluginArtifact?: (
    plugin: ProductDistributionPlugin,
  ) => Effect.Effect<ProductDistributionPlugin, ProductDistributionError>
  readonly watchInstalledPlugin?: (
    pluginId: string,
  ) => Effect.Effect<void, Error>
  readonly marketplace?: ProductMarketplace
}

export const EMPTY_PRODUCT_RUNTIME_PACK_SUPPLY: RuntimePackProductSupply = {
  schemaVersion: RUNTIME_PACK_PRODUCT_SUPPLY_SCHEMA_VERSION,
  runtimeExecutablePacks: [],
}

const SchedulerProviderProjectionSchema = Schema.Struct({
  protocol: Schema.Struct({ id: Schema.String }),
  enabledByDefault: Schema.optional(Schema.Boolean),
})

export function validateRequiredSchedulerProvider(
  distribution: Pick<ProductDistribution, "plugins">,
) {
  if (distribution.plugins.length === 0)
    return Effect.fail(
      new RequiredSchedulerProviderError({
        code: "required_provider_missing",
        message:
          "This Gateway build carries runtime packs only, with no plugins, so it cannot run a Gateway: run a release built with its product's plugins, or run the Gateway from a checkout.",
      }),
    )
  const candidates: SchedulerProviderCandidate[] = distribution.plugins.flatMap(
    (plugin) =>
      (plugin.contributions.contributes.providers ?? []).flatMap((provider) => {
        const parsed = Schema.decodeUnknownOption(
          SchedulerProviderProjectionSchema,
        )(provider)
        if (
          Option.isNone(parsed) ||
          parsed.value.protocol.id !== "outer.scheduler"
        )
          return []
        const record = parsed.value
        return [
          {
            providerRef: `${plugin.pluginJson.id}:${provider.providerId}`,
            protocolId: "outer.scheduler" as const,
            active: plugin.isDefault && record.enabledByDefault !== false,
          },
        ]
      }),
  )
  return requireActiveSchedulerProvider(candidates)
}

export type ProductDistributionPluginEntry = {
  readonly pluginId: string
  readonly packageName: string
  readonly isDefault: boolean
}

export type EmbeddedProductDistribution = Omit<
  ProductDistribution,
  "marketplaceCatalog" | "plugins"
> & {
  readonly marketplaceCatalog: null
  readonly plugins: ReadonlyArray<
    Omit<ProductDistributionPlugin, "sourceRoot"> & {
      readonly location: string
    }
  >
}

export class ProductDistributionService extends Context.Service<
  ProductDistributionService,
  ProductDistribution
>()("@outer/distro/ProductDistribution") {}

export function productDistributionLayer(distribution: ProductDistribution) {
  return Layer.succeed(ProductDistributionService, distribution)
}

export class ProductDistributionError extends Data.TaggedError(
  "ProductDistributionError",
)<{
  readonly code:
    | "configuration_missing"
    | "invalid_document"
    | "invalid_artifact"
    | "duplicate_plugin"
    | "path_escape"
  readonly message: string
  readonly cause?: unknown
}> {}

const strictDecodeOptions = {
  onExcessProperty: "error",
} as const

export const decodeProductDistributionDocument = Schema.decodeUnknownEffect(
  ProductDistributionDocumentSchema,
  strictDecodeOptions,
)

const EMPTY_PRODUCT_DISTRIBUTION: ProductDistribution = {
  schemaVersion: PRODUCT_DISTRIBUTION_SCHEMA_VERSION,
  identity: {
    id: "generic",
    name: "Generic Gateway",
    description: "A generic gateway distribution with no product capabilities.",
  },
  marketplaceCatalog: null,
  executionHostPolicy: DEFAULT_EXECUTION_HOST_PRODUCT_POLICY,
  credentialOperationAdapters: [],
  credentialHttpAdapters: [],
  plugins: [],
  runtimePackRequirements: {},
  runtimePackSupply: EMPTY_PRODUCT_RUNTIME_PACK_SUPPLY,
}

let embeddedProductDistribution: ProductDistribution | null = null

function distributionError(input: {
  readonly code: ProductDistributionError["code"]
  readonly message: string
  readonly cause?: unknown
}) {
  return new ProductDistributionError(input)
}

function parseJson(input: {
  readonly source: string
  readonly logicalPath: string
}) {
  return Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
    input.source,
  ).pipe(
    Effect.mapError((cause) =>
      distributionError({
        code: "invalid_document",
        message: `${input.logicalPath} is not valid JSON.`,
        cause,
      }),
    ),
  )
}

function containedArtifactRoot(input: {
  readonly path: Path
  readonly productRoot: string
  readonly relativePath: string
}) {
  const root = input.path.resolve(input.productRoot)
  const resolved = input.path.resolve(root, input.relativePath)
  return resolved === root || resolved.startsWith(`${root}${input.path.sep}`)
    ? Effect.succeed(resolved)
    : Effect.fail(
        distributionError({
          code: "path_escape",
          message: `Product artifact path ${input.relativePath} escapes the configured product root.`,
        }),
      )
}

function decodeArtifactFile<S extends Schema.Top>(input: {
  readonly fileSystem: FileSystem
  readonly path: string
  readonly schema: S
}) {
  return input.fileSystem.readFileString(input.path).pipe(
    Effect.mapError((cause) =>
      distributionError({
        code: "invalid_artifact",
        message: `Product artifact file ${input.path} could not be read.`,
        cause,
      }),
    ),
    Effect.flatMap((source) => parseJson({ source, logicalPath: input.path })),
    Effect.flatMap((value) =>
      Schema.decodeUnknownEffect(
        input.schema,
        strictDecodeOptions,
      )(value).pipe(
        Effect.mapError((cause) =>
          distributionError({
            code: "invalid_artifact",
            message: `Product artifact file ${input.path} is malformed.`,
            cause,
          }),
        ),
      ),
    ),
  )
}

function loadProductDistributionPlugin(input: {
  readonly productRoot: string
  readonly entry: ProductMarketplaceEntry
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const sourceRoot = yield* containedArtifactRoot({
      path,
      productRoot: input.productRoot,
      relativePath: input.entry.path,
    })
    const checksum = input.entry.checksum
    if (checksum === undefined) {
      return yield* Effect.fail(
        distributionError({
          code: "invalid_document",
          message: `Marketplace entry ${input.entry.path} has no checksum, so its package cannot be verified. Prepare the product to list it with one.`,
        }),
      )
    }
    const [pluginJson, contributions, integrity, bundleManifest, packageJson] =
      yield* Effect.all(
        [
          decodeArtifactFile({
            fileSystem,
            path: path.join(sourceRoot, "plugin.json"),
            schema: PluginArtifactManifestSchema,
          }),
          decodeArtifactFile({
            fileSystem,
            path: path.join(sourceRoot, "contributions.json"),
            schema: PluginContributionsSchema,
          }),
          decodeArtifactFile({
            fileSystem,
            path: path.join(sourceRoot, "integrity.json"),
            schema: PluginIntegritySchema,
          }),
          decodeArtifactFile({
            fileSystem,
            path: path.join(sourceRoot, "bundle.json"),
            schema: BundleManifestSchema,
          }),
          fileSystem.readFileString(path.join(sourceRoot, "package.json")).pipe(
            Effect.flatMap((source) =>
              parseJson({
                source,
                logicalPath: path.join(sourceRoot, "package.json"),
              }),
            ),
            Effect.mapError((cause) =>
              cause instanceof ProductDistributionError
                ? cause
                : distributionError({
                    code: "invalid_artifact",
                    message: `Product artifact package ${sourceRoot} is unreadable.`,
                    cause,
                  }),
            ),
          ),
        ],
        { concurrency: 5 },
      )
    const packageName =
      packageJson &&
      typeof packageJson === "object" &&
      "name" in packageJson &&
      typeof packageJson.name === "string"
        ? packageJson.name
        : null
    if (
      packageName === null ||
      pluginJson.id !== contributions.pluginId ||
      bundleManifest.id !== pluginJson.id
    ) {
      return yield* Effect.fail(
        distributionError({
          code: "invalid_artifact",
          message: `Marketplace package ${input.entry.path} has inconsistent package, plugin, contribution, or bundle identity.`,
        }),
      )
    }
    if (`sha256:${integrity.artifactFingerprint}` !== checksum) {
      return yield* Effect.fail(
        distributionError({
          code: "invalid_artifact",
          message: `Marketplace package ${pluginJson.id} at ${input.entry.path} does not match its listed checksum ${checksum}.`,
        }),
      )
    }
    return {
      packageName,
      isDefault: false,
      sourceRoot,
      pluginJson,
      contributions,
      integrity,
      bundleManifest,
    } satisfies ProductDistributionPlugin
  })
}

export function readProductMarketplaceCatalog(input: {
  readonly productRoot: string
  readonly relativePath: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const catalogPath = yield* containedArtifactRoot({
      path,
      productRoot: input.productRoot,
      relativePath: input.relativePath,
    })
    if (
      path.basename(catalogPath) !== "marketplace.json" ||
      !(yield* fileSystem.exists(catalogPath)) ||
      (yield* fileSystem.stat(catalogPath)).type !== "File"
    ) {
      return yield* Effect.fail(
        distributionError({
          code: "invalid_artifact",
          message: `Product marketplace catalog ${input.relativePath} is not an available marketplace.json file.`,
        }),
      )
    }
    const catalog = yield* decodeArtifactFile({
      fileSystem,
      path: catalogPath,
      schema: ProductMarketplaceCatalogSchema,
    })
    return { catalogPath, catalog }
  })
}

function loadPreparedDevelopmentPlugin(input: {
  readonly productRoot: string
  readonly sourceRoot: string
  readonly artifactRoot: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const integrity = yield* decodeArtifactFile({
      fileSystem,
      path: path.join(input.artifactRoot, "integrity.json"),
      schema: PluginIntegritySchema,
    })
    const prepared = yield* loadProductDistributionPlugin({
      productRoot: input.productRoot,
      entry: {
        path: path.relative(input.productRoot, input.artifactRoot),
        checksum: `sha256:${integrity.artifactFingerprint}`,
      },
    })
    return {
      ...prepared,
      developmentSourceRoot: input.sourceRoot,
    } satisfies ProductDistributionPlugin
  })
}

function prepareDevelopmentSource(input: {
  readonly preparePlugin: DevelopmentPluginPreparer
  readonly sourceRoot: string
  readonly label: string
}) {
  return input.preparePlugin(input.sourceRoot).pipe(
    Effect.mapError((cause) =>
      distributionError({
        code: "invalid_artifact",
        message: `Could not prepare ${input.label}: ${cause.message}`,
        cause,
      }),
    ),
  )
}

function loadDevelopmentSourcePlugin(input: {
  readonly productRoot: string
  readonly entry: ProductMarketplaceEntry
  readonly preparePlugin: DevelopmentPluginPreparer
  readonly locatePlugin?: DevelopmentPluginLocator
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const sourceRoot = yield* containedArtifactRoot({
      path,
      productRoot: input.productRoot,
      relativePath: input.entry.path,
    })
    const load = (artifactRoot: string) =>
      loadPreparedDevelopmentPlugin({
        productRoot: input.productRoot,
        sourceRoot,
        artifactRoot,
      })
    const prepared = prepareDevelopmentSource({
      preparePlugin: input.preparePlugin,
      sourceRoot,
      label: input.entry.path,
    }).pipe(Effect.flatMap(load))
    const located =
      input.locatePlugin === undefined
        ? undefined
        : yield* input
            .locatePlugin(sourceRoot)
            .pipe(Effect.orElseSucceed(() => undefined))
    return yield* located === undefined
      ? prepared
      : load(located).pipe(Effect.catch(() => prepared))
  })
}

export function resolveProductMarketplacePlugins(input: {
  readonly productRoot: string
  readonly entries: ReadonlyArray<ProductMarketplaceEntry>
  readonly defaultPluginIds: ReadonlyArray<string>
  readonly corePluginIds?: ReadonlyArray<string> | undefined
  readonly preparePlugin?: DevelopmentPluginPreparer
  readonly locatePlugin?: DevelopmentPluginLocator
}) {
  return Effect.gen(function* () {
    const preparePlugin = input.preparePlugin
    const plugins = yield* Effect.forEach(
      input.entries,
      (entry) =>
        entry.checksum === undefined && preparePlugin !== undefined
          ? loadDevelopmentSourcePlugin({
              productRoot: input.productRoot,
              entry,
              preparePlugin,
              locatePlugin: input.locatePlugin,
            })
          : loadProductDistributionPlugin({
              productRoot: input.productRoot,
              entry,
            }),
      { concurrency: 8 },
    )
    const packageNames = new Set<string>()
    const pluginIds = new Set<string>()
    for (const plugin of plugins) {
      if (
        packageNames.has(plugin.packageName) ||
        pluginIds.has(plugin.pluginJson.id)
      ) {
        return yield* Effect.fail(
          distributionError({
            code: "duplicate_plugin",
            message: `The marketplace lists package ${plugin.packageName} or plugin ${plugin.pluginJson.id} twice.`,
          }),
        )
      }
      packageNames.add(plugin.packageName)
      pluginIds.add(plugin.pluginJson.id)
    }
    const unlisted = input.defaultPluginIds.filter((id) => !pluginIds.has(id))
    if (unlisted.length > 0) {
      return yield* Effect.fail(
        distributionError({
          code: "invalid_document",
          message: `The product's default plugins ${unlisted.join(", ")} are not in its marketplace.`,
        }),
      )
    }
    const defaults = new Set(input.defaultPluginIds)
    return plugins.map(
      (plugin): ProductDistributionPlugin => ({
        ...plugin,
        isDefault: defaults.has(plugin.pluginJson.id),
        isCore: (input.corePluginIds ?? []).includes(plugin.pluginJson.id),
      }),
    )
  })
}

export function resolvePluginHostDeclarations(
  plugins: ReadonlyArray<
    Pick<ProductDistributionPlugin, "packageName" | "pluginJson"> & {
      readonly integrity: Pick<PluginIntegrity, "artifactFingerprint">
    }
  >,
) {
  return Effect.gen(function* () {
    const credentialOperationAdapters: Array<
      ProductDistribution["credentialOperationAdapters"][number]
    > = []
    const credentialHttpAdapters: Array<
      ProductDistribution["credentialHttpAdapters"][number]
    > = []
    const adapterIds = new Set<string>()
    for (const plugin of plugins) {
      const binding = {
        pluginPackageName: plugin.packageName,
        pluginId: plugin.pluginJson.id,
        artifactFingerprint: `sha256:${plugin.integrity.artifactFingerprint}`,
      }
      for (const adapter of [
        ...(plugin.pluginJson.credentialOperationAdapters ?? []),
        ...(plugin.pluginJson.credentialHttpAdapters ?? []),
      ]) {
        if (adapterIds.has(adapter.adapterId))
          return yield* Effect.fail(
            distributionError({
              code: "invalid_artifact",
              message: `Plugin ${plugin.pluginJson.id} repeats credential adapter ${adapter.adapterId}.`,
            }),
          )
        adapterIds.add(adapter.adapterId)
      }
      for (const adapter of plugin.pluginJson.credentialOperationAdapters ?? [])
        credentialOperationAdapters.push({ ...adapter, ...binding })
      for (const adapter of plugin.pluginJson.credentialHttpAdapters ?? [])
        credentialHttpAdapters.push({ ...adapter, ...binding })
    }
    return {
      credentialOperationAdapters,
      credentialHttpAdapters,
    }
  })
}

export function resolveProductDistributionDocument(input: {
  readonly document: ProductDistributionDocument
  readonly productRoot: string
  readonly preparePlugin?: DevelopmentPluginPreparer
  readonly watchPlugin?: (sourceRoot: string) => Effect.Effect<void, Error>
  readonly locatePlugin?: DevelopmentPluginLocator
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    let marketplaceCatalog: ProductDistribution["marketplaceCatalog"] = null
    let catalogEntries: ReadonlyArray<ProductMarketplaceEntry> = []
    const marketplaceCatalogRelativePath = input.document.marketplaceCatalog
    if (marketplaceCatalogRelativePath) {
      const { catalogPath, catalog } = yield* readProductMarketplaceCatalog({
        productRoot: input.productRoot,
        relativePath: marketplaceCatalogRelativePath,
      })
      marketplaceCatalog = {
        relativePath: marketplaceCatalogRelativePath,
        sourceRoot: path.dirname(catalogPath),
      }
      catalogEntries = catalog.bundles
    }
    const plugins = yield* resolveProductMarketplacePlugins({
      productRoot: input.productRoot,
      entries: catalogEntries,
      defaultPluginIds: input.document.defaultPlugins,
      corePluginIds: input.document.corePlugins,
      preparePlugin: input.preparePlugin,
      locatePlugin: input.locatePlugin,
    })
    let declarations = yield* resolvePluginHostDeclarations(plugins)
    const platform = yield* Effect.context<FileSystem | Path>()
    const resolvePluginArtifact = (plugin: ProductDistributionPlugin) =>
      Effect.gen(function* () {
        if (!plugin.developmentSourceRoot) return plugin
        if (!input.preparePlugin)
          return yield* Effect.fail(
            distributionError({
              code: "invalid_artifact",
              message: `Plugin ${plugin.pluginJson.id} is a development source. Start the development gateway or publish its prebuilt package.`,
            }),
          )
        const sourceRoot = plugin.developmentSourceRoot
        const prepared = yield* prepareDevelopmentSource({
          preparePlugin: input.preparePlugin,
          sourceRoot,
          label: plugin.pluginJson.displayName,
        }).pipe(
          Effect.flatMap((artifactRoot) =>
            loadPreparedDevelopmentPlugin({
              productRoot: input.productRoot,
              sourceRoot,
              artifactRoot,
            }),
          ),
        )
        if (
          prepared.pluginJson.id !== plugin.pluginJson.id ||
          JSON.stringify(prepared.pluginJson.requiresPlugins ?? []) !==
            JSON.stringify(plugin.pluginJson.requiresPlugins ?? [])
        )
          return yield* Effect.fail(
            distributionError({
              code: "invalid_artifact",
              message: `Plugin ${plugin.pluginJson.id} changed its identity or dependencies since it was last prepared. Restart development.`,
            }),
          )
        const next = {
          ...prepared,
          isDefault: plugin.isDefault,
          isCore: plugin.isCore === true,
        }
        const index = plugins.findIndex(
          (entry) => entry.pluginJson.id === plugin.pluginJson.id,
        )
        const updated = plugins.map((entry, at) =>
          at === index ? next : entry,
        )
        declarations = yield* resolvePluginHostDeclarations(updated)
        plugins[index] = next
        return next
      }).pipe(Effect.provideContext(platform))
    for (const plugin of plugins.filter((entry) => entry.isDefault))
      yield* resolvePluginArtifact(plugin)
    return {
      schemaVersion: PRODUCT_DISTRIBUTION_SCHEMA_VERSION,
      identity: input.document.identity,
      marketplaceCatalog,
      executionHostPolicy:
        input.document.executionHostPolicy ??
        DEFAULT_EXECUTION_HOST_PRODUCT_POLICY,
      get credentialOperationAdapters() {
        return declarations.credentialOperationAdapters
      },
      get credentialHttpAdapters() {
        return declarations.credentialHttpAdapters
      },
      plugins,
      resolvePluginArtifact,
      watchInstalledPlugin: (pluginId: string) => {
        const root = plugins.find(
          (plugin) => plugin.pluginJson.id === pluginId,
        )?.developmentSourceRoot
        return root && input.watchPlugin ? input.watchPlugin(root) : Effect.void
      },
      runtimePackRequirements: input.document.runtimePackRequirements,
      runtimePackSupply: input.document.runtimePackSupply,
      retiredRuntimePackProviderIds: (
        input.document.retiredRuntimePackProviders ?? []
      ).map((retired) => retired.providerId),
    } satisfies ProductDistribution
  })
}

export function loadProductDistributionFile(input: {
  readonly filePath: string
  readonly productRoot: string
  readonly preparePlugin?: DevelopmentPluginPreparer
  readonly watchPlugin?: (sourceRoot: string) => Effect.Effect<void, Error>
  readonly locatePlugin?: DevelopmentPluginLocator
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const filePath = path.resolve(input.filePath)
    const document = yield* fileSystem.readFileString(filePath).pipe(
      Effect.mapError((cause) =>
        distributionError({
          code: "invalid_document",
          message: `Product distribution document ${filePath} could not be read.`,
          cause,
        }),
      ),
      Effect.flatMap((source) => parseJson({ source, logicalPath: filePath })),
      Effect.flatMap((value) =>
        decodeProductDistributionDocument(value).pipe(
          Effect.mapError((cause) =>
            distributionError({
              code: "invalid_document",
              message: `Product distribution document ${filePath} is malformed.`,
              cause,
            }),
          ),
        ),
      ),
    )
    return yield* resolveProductDistributionDocument({
      document,
      productRoot: input.productRoot,
      preparePlugin: input.preparePlugin,
      watchPlugin: input.watchPlugin,
      locatePlugin: input.locatePlugin,
    })
  })
}

export function registerEmbeddedProductDistribution(
  distribution: ProductDistribution,
) {
  if (
    embeddedProductDistribution &&
    JSON.stringify(embeddedProductDistribution) !== JSON.stringify(distribution)
  ) {
    throw distributionError({
      code: "invalid_document",
      message: "The process attempted to register two product distributions.",
    })
  }
  embeddedProductDistribution = distribution
}

export function registerCompiledProductDistribution(
  distribution: EmbeddedProductDistribution,
) {
  const releaseRoot = dirname(dirname(currentRuntimeExecutablePath()))
  registerEmbeddedProductDistribution({
    ...distribution,
    marketplaceCatalog: null,
    plugins: distribution.plugins.map(({ location, ...plugin }) => ({
      ...plugin,
      sourceRoot: join(releaseRoot, location),
    })),
  })
}

export function embeddedHostedUpdateSettings(): HostedUpdateSettings | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(HostedUpdateSettingsSchema)(
      embeddedProductDistribution?.hostedUpdates,
    ),
  )
}

export const HostedUpdates = Context.Reference<{
  readonly settings: () => HostedUpdateSettings | null
}>("@outer/distro/HostedUpdates", {
  defaultValue: () => ({ settings: embeddedHostedUpdateSettings }),
})

export function clearEmbeddedProductDistributionForTest(): void {
  embeddedProductDistribution = null
}

function configuredSourceProductDistribution() {
  const embeddedDistribution = embeddedProductDistribution
  if (embeddedDistribution) return withDownloadablePlugins(embeddedDistribution)
  const filePath = process.env.OUTER_PRODUCT_DISTRIBUTION_FILE?.trim()
  const productRoot = process.env.OUTER_PRODUCT_DISTRIBUTION_ROOT?.trim()
  if (!filePath || !productRoot) {
    return Effect.fail(
      distributionError({
        code: "configuration_missing",
        message:
          "A product distribution requires OUTER_PRODUCT_DISTRIBUTION_FILE and OUTER_PRODUCT_DISTRIBUTION_ROOT.",
      }),
    )
  }
  return loadProductDistributionFile({
    filePath,
    productRoot,
    preparePlugin: developmentPluginPreparer,
    watchPlugin: developmentPluginWatcher,
    locatePlugin: developmentPluginLocator,
  })
}

export function configuredProductDistribution() {
  return configuredSourceProductDistribution()
}

export function emptyProductDistribution(): ProductDistribution {
  return EMPTY_PRODUCT_DISTRIBUTION
}

const includedByDistribution = new WeakMap<
  ProductDistribution,
  { readonly key: string; readonly plugins: ReadonlyArray<GatewayPlugin> }
>()

export function includedProductPlugins(
  distribution: ProductDistribution,
): ReadonlyArray<GatewayPlugin> {
  const listed = distribution.plugins
  const key = listed
    .map((entry) => `${entry.isDefault}:${entry.integrity.artifactFingerprint}`)
    .join(",")
  const held = includedByDistribution.get(distribution)
  if (held?.key === key) return held.plugins
  const plugins = listed.map((entry) =>
    includeProductDistributionPlugin({ entry }),
  )
  includedByDistribution.set(distribution, { key, plugins })
  return plugins
}

export function productDistributionPluginEntries(
  distribution: ProductDistribution,
): ReadonlyArray<ProductDistributionPluginEntry> {
  return distribution.plugins.map((entry) => ({
    pluginId: entry.pluginJson.id,
    packageName: entry.packageName,
    isDefault: entry.isDefault,
  }))
}

export function productDistributionPluginManifest(
  distribution: ProductDistribution,
  packageName: string,
) {
  return (
    distribution.plugins.find((entry) => entry.packageName === packageName)
      ?.pluginJson ?? null
  )
}

export function includeProductDistributionPlugin(input: {
  readonly entry: ProductDistributionPlugin
  readonly options?: GatewayPluginIncludeOptions
}) {
  return Plugin.includePrepared(
    {
      pluginJson: Schema.decodeUnknownSync(GatewayPluginJsonSchema)(
        input.entry.pluginJson,
      ),
      contributions: input.entry.contributions,
      integrity: input.entry.integrity,
      bundleManifest: input.entry.bundleManifest,
      packageSpecifier: input.entry.packageName,
      managedPackageRoot: input.entry.sourceRoot,
    },
    {
      enabled: input.entry.isDefault,
      ...input.options,
    },
  )
}

export function productDistributionPluginFromPackageName(input: {
  readonly distribution: ProductDistribution
  readonly packageName: string
  readonly options?: GatewayPluginIncludeOptions
}) {
  const entry = input.distribution.plugins.find(
    (candidate) => candidate.packageName === input.packageName,
  )
  return entry
    ? includeProductDistributionPlugin({
        entry,
        options: input.options,
      })
    : null
}

export function productDistributionIdentity(
  distribution: ProductDistribution,
): Parameters<typeof Gateway.make>[0]["identity"] {
  return distribution.identity
}
