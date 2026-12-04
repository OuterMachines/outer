import { PluginRequirementsSchema } from "@outer/gate/contracts/plugin-dependencies"
import { PluginHostDeclarationsSchema } from "@outer/gate/contracts/plugin-host-declarations"
import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { createRequire } from "node:module"
import { Predicate, Schema } from "effect"
import type {
  GatewayIncludedPlugin,
  GatewayPluginCapabilities,
  GatewayPluginIncludeOptions,
  GatewayPluginJson,
  GatewayProviderCapability,
} from "../types.js"

const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

export const GatewayPluginJsonSchema = Schema.Struct({
  ...PluginRequirementsSchema.fields,
  ...PluginHostDeclarationsSchema.fields,
  schemaVersion: Schema.Literal(4),
  id: Schema.String,
  name: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  image: Schema.optional(Schema.String),
  icon: Schema.optional(Schema.String),
  entry: Schema.optional(Schema.String),
  entrypoint: Schema.optional(Schema.String),
  engine: Schema.optional(UnknownRecordSchema),
  protocol: Schema.optional(UnknownRecordSchema),
  permissions: Schema.optional(Schema.Array(Schema.String)),
  auxiliaryInstallables: Schema.optional(Schema.Array(Schema.Unknown)),
  runtimePacks: Schema.optional(Schema.Array(Schema.Unknown)),
  assets: Schema.optional(UnknownRecordSchema),
  sidecars: Schema.optional(Schema.Array(Schema.Unknown)),
  enabledByDefault: Schema.optional(Schema.Boolean),
  capabilities: Schema.optional(UnknownRecordSchema),
  runtime: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
})

export const GatewayPluginContributionsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(4),
  pluginId: Schema.String,
  activationEvents: Schema.Array(Schema.String),
  contributes: UnknownRecordSchema,
})

export type PluginJsonSource = string | GatewayPluginJson

export type PreparedPluginJsonSource = {
  readonly pluginJson: GatewayPluginJson
  readonly contributions: GatewayRecord
  readonly integrity: GatewayRecord
  readonly bundleManifest: GatewayRecord
  readonly packageSpecifier: string
  readonly managedPackageRoot: string
}

export type PluginSource = PluginJsonSource | PreparedPluginJsonSource

function isPreparedPluginJsonSource(
  source: PluginSource,
): source is PreparedPluginJsonSource {
  if (typeof source !== "object" || source === null) return false
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  const record = source as GatewayRecord
  return (
    typeof record.packageSpecifier === "string" &&
    typeof record.managedPackageRoot === "string" &&
    Boolean(record.pluginJson) &&
    Boolean(record.contributions) &&
    Boolean(record.integrity) &&
    Boolean(record.bundleManifest)
  )
}

type LoadedPluginJson = {
  readonly pluginJson: GatewayPluginJson
  readonly contributions: GatewayRecord | null
  readonly integrity: GatewayRecord | null
  readonly bundleManifest: GatewayRecord | null
  readonly packageSpecifier: string | null
  readonly managedPackageRoot: string | null
}

// SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
const decodePluginJson = Schema.decodeUnknownSync(GatewayPluginJsonSchema) as (
  input: GatewayUnknownValue,
) => GatewayPluginJson
const decodePluginContributions = Schema.decodeUnknownSync(
  GatewayPluginContributionsSchema,
  { onExcessProperty: "error" },
)

type PluginJsonResolver = ReturnType<typeof createRequire>

function requirePluginJson(
  packageName: string,
  options?: GatewayPluginIncludeOptions,
) {
  return requirePluginPackageFile(packageName, "plugin.json", options)
}

function requirePluginPackageFile(
  packageName: string,
  fileName: string,
  options?: GatewayPluginIncludeOptions,
) {
  const errors: GatewayUnknownValue[] = []
  for (const resolver of primaryPluginJsonResolvers(options)) {
    try {
      return resolver(`${packageName}/${fileName}`)
    } catch (error) {
      errors.push(error)
    }
  }
  for (const resolver of callerPluginJsonResolvers()) {
    try {
      return resolver(`${packageName}/${fileName}`)
    } catch (error) {
      errors.push(error)
    }
  }
  throw new AggregateError(
    errors,
    `Unable to resolve ${fileName} for ${packageName}.`,
  )
}

function resolvePluginPackageFile(
  packageName: string,
  fileName: string,
  options?: GatewayPluginIncludeOptions,
) {
  const errors: GatewayUnknownValue[] = []
  for (const resolver of primaryPluginJsonResolvers(options)) {
    try {
      return resolver.resolve(`${packageName}/${fileName}`)
    } catch (error) {
      errors.push(error)
    }
  }
  for (const resolver of callerPluginJsonResolvers()) {
    try {
      return resolver.resolve(`${packageName}/${fileName}`)
    } catch (error) {
      errors.push(error)
    }
  }
  throw new AggregateError(
    errors,
    `Unable to resolve ${fileName} for ${packageName}.`,
  )
}

function packageRootFromPluginJsonPath(pluginJsonPath: string) {
  const normalized = pluginJsonPath.replace(/\\/g, "/")
  return normalized.endsWith("/plugin.json")
    ? normalized.slice(0, -"/plugin.json".length)
    : null
}

function optionalPluginPackageFile(
  packageName: string,
  fileName: string,
  options?: GatewayPluginIncludeOptions,
) {
  try {
    return requirePluginPackageFile(packageName, fileName, options)
  } catch {
    return null
  }
}

function optionalManagedPackageRootFile(
  managedPackageRoot: string | null,
  fileName: string,
) {
  if (!managedPackageRoot) return null
  try {
    return createRequire(import.meta.url)(`${managedPackageRoot}/${fileName}`)
  } catch {
    return null
  }
}

function primaryPluginJsonResolvers(
  options?: GatewayPluginIncludeOptions,
): PluginJsonResolver[] {
  const resolvers: PluginJsonResolver[] = []
  if (options?.resolveFrom) {
    resolvers.push(createRequire(options.resolveFrom))
  }
  resolvers.push(
    createRequire(`${process.cwd()}/package.json`),
    createRequire(import.meta.url),
  )
  return resolvers
}

function callerPluginJsonResolvers() {
  const stack = new Error().stack?.split("\n") ?? []
  const resolvers: PluginJsonResolver[] = []
  for (const line of stack) {
    if (line.includes("/gate/src/runtime/installables.")) continue
    if (line.includes("/gate/dist/runtime/installables.")) continue
    const fileUrl = line.match(/file:\/\/.*(?=:\d+:\d+\)?$)/)?.[0]
    if (fileUrl) {
      resolvers.push(createRequire(new URL(fileUrl)))
      continue
    }
    const absolutePath = line.match(/\/.*(?=:\d+:\d+\)?$)/)?.[0]
    if (absolutePath) {
      resolvers.push(createRequire(absolutePath))
    }
  }
  return resolvers
}

function loadPluginJson(
  source: PluginSource,
  options?: GatewayPluginIncludeOptions,
): LoadedPluginJson {
  if (isPreparedPluginJsonSource(source)) {
    return loadPreparedPluginJson(source)
  }
  const managedPackageRoot =
    typeof source === "string"
      ? packageRootFromPluginJsonPath(
          resolvePluginPackageFile(source, "plugin.json", options),
        )
      : null
  const pluginJson =
    typeof source === "string"
      ? decodePluginJson(requirePluginJson(source, options))
      : decodePluginJson(source)
  const contributions =
    typeof source === "string"
      ? decodePluginContributions(
          optionalPluginPackageFile(source, "contributions.json", options) ??
            optionalManagedPackageRootFile(
              managedPackageRoot,
              "contributions.json",
            ),
        )
      : null
  const integrity =
    typeof source === "string"
      ? (asRecord(
          optionalPluginPackageFile(source, "integrity.json", options) ??
            optionalManagedPackageRootFile(
              managedPackageRoot,
              "integrity.json",
            ),
        ) ?? null)
      : null
  const bundleManifest =
    typeof source === "string"
      ? (asRecord(
          optionalPluginPackageFile(source, "bundle.json", options) ??
            optionalManagedPackageRootFile(managedPackageRoot, "bundle.json"),
        ) ?? null)
      : null
  return {
    pluginJson,
    contributions,
    integrity,
    bundleManifest,
    packageSpecifier: typeof source === "string" ? source : null,
    managedPackageRoot,
  }
}

function loadPreparedPluginJson(
  source: PreparedPluginJsonSource,
): LoadedPluginJson {
  return {
    pluginJson: decodePluginJson(source.pluginJson),
    contributions: decodePluginContributions(source.contributions),
    integrity: asRecord(source.integrity) ?? null,
    bundleManifest: asRecord(source.bundleManifest) ?? null,
    packageSpecifier: source.packageSpecifier,
    managedPackageRoot: source.managedPackageRoot,
  }
}

function displayName(pluginJson: GatewayPluginJson) {
  return pluginJson.displayName ?? pluginJson.name ?? pluginJson.id
}

function asRecord(value: GatewayUnknownValue): GatewayRecord | undefined {
  return Predicate.isObject(value) ? value : undefined
}

function recordArray(value: GatewayUnknownValue): GatewayRecord[] {
  return Array.isArray(value)
    ? value.flatMap((entry) => {
        const record = asRecord(entry)
        return record ? [record] : []
      })
    : []
}

function stringField(
  value: GatewayRecord,
  ...fields: string[]
): string | undefined {
  for (const field of fields) {
    const candidate = value[field]
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim()
    }
  }
  return undefined
}

function capabilityArray<TCapability>(
  value: GatewayUnknownValue,
  normalize: (record: GatewayRecord) => TCapability | undefined,
): TCapability[] {
  return recordArray(value).flatMap((record) => {
    const normalized = normalize(record)
    return normalized ? [normalized] : []
  })
}

function normalizeProvider(
  record: GatewayRecord,
): GatewayProviderCapability | undefined {
  const providerId = stringField(record, "providerId")
  if (!providerId) return undefined
  const runtimeMetadata = Predicate.isObject(record.runtimeMetadata)
    ? record.runtimeMetadata
    : {}
  const runtime = Predicate.isObject(record.runtime) ? record.runtime : {}
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return {
    ...record,
    providerId,
    runtime: {
      ...runtimeMetadata,
      ...runtime,
    },
  } as GatewayProviderCapability
}

// Manifest parsing normalizes declaration data only. Space enablement and
// runner availability are decided by later projection/materialization layers.
function capabilitiesFromPluginJson(
  pluginJson: GatewayPluginJson,
  contributionsManifest: GatewayRecord | null,
): GatewayPluginCapabilities {
  const contributes = asRecord(contributionsManifest?.contributes)
  const declaredProviders =
    contributes?.providers ?? asRecord(pluginJson.capabilities)?.providers
  return compactCapabilities({
    providers: capabilityArray(declaredProviders, normalizeProvider),
  })
}

function compactCapabilities(
  capabilities: GatewayPluginCapabilities,
): GatewayPluginCapabilities {
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return Object.fromEntries(
    Object.entries(capabilities).filter(
      ([, value]) => Array.isArray(value) && value.length > 0,
    ),
  ) as GatewayPluginCapabilities
}

function mergeCapabilityArray<TCapability extends GatewayRecord>(
  left: TCapability[] | undefined,
  right: TCapability[] | undefined,
  idField: string,
): TCapability[] | undefined {
  const merged = new Map<string, TCapability>()
  for (const item of [...(left ?? []), ...(right ?? [])]) {
    const id = item[idField]
    if (typeof id !== "string" || !id.trim()) continue
    merged.set(id.trim(), { ...merged.get(id.trim()), ...item })
  }
  return merged.size > 0 ? [...merged.values()] : undefined
}

function mergeCapabilities(
  left: GatewayPluginCapabilities | undefined,
  right: GatewayPluginCapabilities | undefined,
): GatewayPluginCapabilities | undefined {
  if (!left && !right) return undefined
  return compactCapabilities({
    providers: mergeCapabilityArray(
      left?.providers,
      right?.providers,
      "providerId",
    ),
  })
}

function normalizeCacheVersion(version: string | undefined): string {
  const trimmed = version?.trim()
  if (!trimmed) return "local"
  if (trimmed === "." || trimmed === "..") return "local"
  if (trimmed.includes("/") || trimmed.includes("\\")) return "local"
  return trimmed
}

function includedPluginSourceMetadata(input: {
  readonly pluginJson: GatewayPluginJson
  readonly contributions: GatewayRecord | null
  readonly integrity: GatewayRecord | null
  readonly bundleManifest: GatewayRecord | null
  readonly packageSpecifier: string | null
  readonly managedPackageRoot: string | null
  readonly overrides: GatewayPluginIncludeOptions
}) {
  const packageSpecifier =
    input.overrides.packageSpecifier ?? input.packageSpecifier
  return {
    schemaVersion: 4,
    source: "plugin_artifact_include",
    packageSpecifier,
    pluginJsonId: input.pluginJson.id,
    // oxlint-disable-next-line outer-anti-slop/no-conditional-empty-object-spread -- Gate wire contracts distinguish an omitted optional field from a present field, so this constructor keeps omission visible at the field site.
    ...(input.managedPackageRoot
      ? {
          artifactRoot: input.managedPackageRoot,
          managedPackageRoot: input.managedPackageRoot,
        }
      : {}),
    // oxlint-disable-next-line outer-anti-slop/no-conditional-empty-object-spread -- Gate wire contracts distinguish an omitted optional field from a present field, so this constructor keeps omission visible at the field site.
    ...(input.pluginJson.version ? { version: input.pluginJson.version } : {}),
    // oxlint-disable-next-line outer-anti-slop/no-conditional-empty-object-spread -- Gate wire contracts distinguish an omitted optional field from a present field, so this constructor keeps omission visible at the field site.
    ...(input.contributions ? { contributions: input.contributions } : {}),
    // oxlint-disable-next-line outer-anti-slop/no-conditional-empty-object-spread -- Gate wire contracts distinguish an omitted optional field from a present field, so this constructor keeps omission visible at the field site.
    ...(input.integrity ? { integrity: input.integrity } : {}),
    // oxlint-disable-next-line outer-anti-slop/no-conditional-empty-object-spread -- Gate wire contracts distinguish an omitted optional field from a present field, so this constructor keeps omission visible at the field site.
    ...(input.bundleManifest ? { bundleManifest: input.bundleManifest } : {}),
    // oxlint-disable-next-line outer-anti-slop/no-conditional-empty-object-spread -- Gate wire contracts distinguish an omitted optional field from a present field, so this constructor keeps omission visible at the field site.
    ...(typeof input.integrity?.artifactFingerprint === "string"
      ? { artifactFingerprint: input.integrity.artifactFingerprint }
      : {}),
    ...input.overrides.sourceMetadata,
  }
}

function includePlugin(
  packageSpecifier: PluginSource,
  overrides?: GatewayPluginIncludeOptions,
): GatewayIncludedPlugin
function includePlugin(
  input: PluginSource,
  overrides: GatewayPluginIncludeOptions = {},
): GatewayIncludedPlugin {
  return includeLoadedPlugin(loadPluginJson(input, overrides), overrides)
}

function includePreparedPlugin(
  input: PreparedPluginJsonSource,
  overrides: GatewayPluginIncludeOptions = {},
): GatewayIncludedPlugin {
  return includeLoadedPlugin(loadPreparedPluginJson(input), overrides)
}

function includeLoadedPlugin(
  loaded: LoadedPluginJson,
  overrides: GatewayPluginIncludeOptions,
): GatewayIncludedPlugin {
  const {
    pluginJson,
    contributions,
    integrity,
    bundleManifest,
    packageSpecifier,
    managedPackageRoot,
  } = loaded
  const pluginId = overrides.pluginId ?? pluginJson.id
  const sourceId = overrides.sourceId ?? "product-bundled"
  const cacheVersion =
    overrides.cacheVersion ?? normalizeCacheVersion(pluginJson.version)
  const pluginKey = overrides.pluginKey ?? `${pluginId}@${sourceId}`
  const capabilities = mergeCapabilities(
    capabilitiesFromPluginJson(pluginJson, contributions),
    overrides.capabilities,
  )
  const runtime = asRecord(pluginJson.runtime)
  return {
    pluginId,
    pluginKey,
    sourceId,
    cacheVersion,
    packageSpecifier: overrides.packageSpecifier ?? packageSpecifier,
    pluginJson: overrides.pluginJson ?? pluginJson,
    displayName: overrides.displayName ?? displayName(pluginJson),
    description: overrides.description ?? pluginJson.description ?? null,
    enabled: overrides.enabled ?? pluginJson.enabledByDefault,
    settings: overrides.settings,
    image: overrides.image ?? pluginJson.image ?? null,
    icon: overrides.icon ?? pluginJson.icon ?? null,
    sidecars: overrides.sidecars ?? pluginJson.sidecars?.slice(),
    runtime: overrides.runtime ?? runtime ?? null,
    sourceMetadata: includedPluginSourceMetadata({
      pluginJson,
      contributions,
      integrity,
      bundleManifest,
      packageSpecifier,
      managedPackageRoot,
      overrides,
    }),
    ...(capabilities ? { capabilities } : {}),
  }
}

export const Plugin = {
  include: includePlugin,
  includePrepared: includePreparedPlugin,
} as const
