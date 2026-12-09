import { RequestReviewerSchema } from "@outer/gate/contracts/task-external"
import {
  RuntimePackProvisionSchema,
  RuntimePackRequirementSchema,
} from "@outer/services/runtime-executable"
import { PreparedTriggerSurfaceContributionSchema } from "@outer/services/trigger"
import { HostPlacesDeclarationSchema } from "@outer/services/place"
import { GatewayRecordSchema, type GatewayRecord } from "@outer/gate"
import { SpacePluginGrantsSchema } from "@outer/gate/contracts/space-rules"
import { PluginRemoteMcpServerSchema } from "@outer/gate/contracts/account-settings"
import { Option, Predicate, Schema } from "effect"

const UnknownRecordSchema = GatewayRecordSchema
const UnknownArraySchema = Schema.Array(Schema.Unknown)
const MetadataStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const PluginPinPlaceSchema = Schema.Struct({
  spaceId: Schema.String,
  account: Schema.Boolean,
  person: Schema.NullOr(Schema.String),
  grants: SpacePluginGrantsSchema,
  options: Schema.NullOr(UnknownRecordSchema),
  providers: Schema.Record(Schema.String, Schema.Boolean),
  setupComputers: Schema.optional(
    Schema.Union([Schema.Literal("every"), Schema.Array(Schema.String)]),
  ),
})
export type PluginPinPlace = Schema.Schema.Type<typeof PluginPinPlaceSchema>

const GatewayPluginRuntimeSourceBaseFields = {
  pluginId: Schema.String,
  pluginKey: Schema.optional(Schema.String),
  serviceSettings: Schema.NullOr(UnknownRecordSchema),
  userSettings: Schema.NullOr(UnknownRecordSchema),
  providers: Schema.Array(UnknownRecordSchema),
  auxiliaryInstallables: Schema.Array(UnknownRecordSchema),
  runtimePacks: Schema.optional(Schema.Array(RuntimePackRequirementSchema)),
  runtimePackProvisions: Schema.optional(
    Schema.Array(RuntimePackProvisionSchema),
  ),
  triggerSurface: Schema.optional(PreparedTriggerSurfaceContributionSchema),
  spaceDeclarations: Schema.optional(Schema.Boolean),
  requestReviewers: Schema.optional(Schema.Array(RequestReviewerSchema)),
  bundleManifest: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
  trustClass: Schema.optional(Schema.Literals(["product", "untrusted"])),
  pinnedIn: Schema.optional(Schema.Array(PluginPinPlaceSchema)),
  remoteMcpServers: Schema.optional(Schema.Array(PluginRemoteMcpServerSchema)),
  hostPlaces: Schema.optional(HostPlacesDeclarationSchema),
}

export const GatewayPluginArtifactRuntimeSourceSchema = Schema.Struct({
  ...GatewayPluginRuntimeSourceBaseFields,
  sourceKind: Schema.Literal("artifact"),
  artifactRoot: Schema.String,
  entrypoint: Schema.String,
  artifactFingerprint: Schema.optional(Schema.String),
  activationEvents: Schema.Array(Schema.String),
  permissions: Schema.Array(Schema.String),
}).check(
  Schema.makeFilter((source) => {
    const provisions = source.runtimePackProvisions ?? []
    if (provisions.length === 0) return undefined
    if (!/^(?:sha256:)?[a-f0-9]{64}$/u.test(source.artifactFingerprint ?? "")) {
      return "Runtime-pack provision sources require an exact artifact fingerprint."
    }
    return provisions.some(
      (provision) => provision.provider.providerId !== source.pluginId,
    )
      ? "Runtime-pack provision sources may claim only their exact plugin provider identity."
      : undefined
  }),
)

export const GatewayPluginRuntimeSourceSchema =
  GatewayPluginArtifactRuntimeSourceSchema

export type GatewayPluginRuntimeSource = Schema.Schema.Type<
  typeof GatewayPluginRuntimeSourceSchema
>
export type GatewayPluginArtifactRuntimeSource = Schema.Schema.Type<
  typeof GatewayPluginArtifactRuntimeSourceSchema
>

export const decodeRuntimeSource = (value: unknown) => {
  const record = Schema.decodeUnknownSync(UnknownRecordSchema)(value)
  return Schema.decodeUnknownSync(GatewayPluginRuntimeSourceSchema, {
    onExcessProperty: "error",
  })({
    ...record,
    providers: record.providers ?? [],
    auxiliaryInstallables: record.auxiliaryInstallables ?? [],
    runtimePacks: record.runtimePacks ?? [],
    runtimePackProvisions: record.runtimePackProvisions ?? [],
    trustClass: record.trustClass ?? "untrusted",
  })
}

export function metadataString(value: unknown): string | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(MetadataStringSchema)(value),
  )
}

export function recordField(value: unknown): GatewayRecord | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(UnknownRecordSchema)(value),
  )
}

export function recordArrayField(value: unknown): ReadonlyArray<GatewayRecord> {
  const values = Option.getOrElse(
    Schema.decodeUnknownOption(UnknownArraySchema)(value),
    () => [],
  )
  return values.flatMap((entry) => {
    const record = recordField(entry)
    return record ? [record] : []
  })
}

export function capabilityRecords(capabilities: unknown) {
  const entries = Option.getOrElse(
    Schema.decodeUnknownOption(UnknownArraySchema)(capabilities),
    () => [],
  )
  return recordArrayField(entries)
}

export function providerSwitchedOn(
  provider: GatewayRecord,
  switches: Readonly<Record<string, boolean>>,
): GatewayRecord {
  const providerId =
    metadataString(provider.providerId) ?? metadataString(provider.id)
  const switched = providerId === null ? undefined : switches[providerId]
  return switched === undefined
    ? provider
    : { ...provider, enabled: switched, enabledByDefault: switched }
}

export function contributionsWithProviderSwitches<
  C extends {
    readonly contributes: { readonly providers?: ReadonlyArray<unknown> }
  },
>(contributions: C, switches: Readonly<Record<string, boolean>>): C {
  if (Object.keys(switches).length === 0) return contributions
  return {
    ...contributions,
    contributes: {
      ...contributions.contributes,
      providers: recordArrayField(
        contributions.contributes.providers ?? [],
      ).map((provider) => providerSwitchedOn(provider, switches)),
    },
  }
}

function providerRecordIsEnabled(provider: GatewayRecord): boolean {
  if (Predicate.isBoolean(provider.enabled)) return provider.enabled
  const status = metadataString(provider.status)?.toLowerCase()
  if (status === "disabled" || status === "inactive") return false
  if (status === "active" || status === "enabled") return true
  return provider.enabledByDefault !== false
}

function providerRecordIsAvailable(provider: GatewayRecord): boolean {
  if (provider.enabled === false) return false
  const status = metadataString(provider.status)?.toLowerCase()
  return status !== "disabled" && status !== "inactive"
}

export function stringArrayField(value: unknown): string[] {
  const values = Option.getOrElse(
    Schema.decodeUnknownOption(UnknownArraySchema)(value),
    () => [],
  )
  return values.flatMap((entry) => {
    const id = metadataString(entry)
    return id ? [id] : []
  })
}

function providerCapabilityRecords(
  providers: ReadonlyArray<GatewayRecord>,
  type: string,
  includeDefaultInactive: boolean,
): ReadonlyArray<GatewayRecord> {
  return recordArrayField(providers).flatMap((provider) => {
    if (!providerRecordIsAvailable(provider)) return []
    if (!includeDefaultInactive && !providerRecordIsEnabled(provider)) return []
    return recordArrayField(provider.capabilities)
      .filter((provide) => provide.type === type)
      .map((provide) => ({
        ...provide,
        activationEvents: Array.isArray(provide.activationEvents)
          ? provide.activationEvents
          : Array.isArray(provider.activationEvents)
            ? provider.activationEvents
            : undefined,
        permissions: [
          ...stringArrayField(provider.permissions),
          ...stringArrayField(provide.permissions),
        ],
        scope:
          metadataString(provide.scope) ??
          metadataString(provider.scope) ??
          undefined,
        scopePolicy:
          metadataString(provide.scopePolicy) ??
          metadataString(provider.scopePolicy) ??
          undefined,
        idlePolicy:
          recordField(provide.idlePolicy) ??
          recordField(provider.idlePolicy) ??
          undefined,
        restartPolicy:
          recordField(provide.restartPolicy) ??
          recordField(provider.restartPolicy) ??
          undefined,
        providerId:
          metadataString(provide.providerId) ??
          metadataString(provider.providerId) ??
          metadataString(provider.id) ??
          undefined,
      }))
  })
}

export function providerCapabilityDeclarations(
  providers: unknown,
  type: string,
): ReadonlyArray<GatewayRecord> {
  const entries = Option.getOrElse(
    Schema.decodeUnknownOption(UnknownArraySchema)(providers),
    () => [],
  )
  return providerCapabilityRecords(recordArrayField(entries), type, true)
}

export function inCredentialOwnershipOrder<Plugin>(
  plugins: ReadonlyArray<Plugin>,
  facts: (plugin: Plugin) => {
    readonly pluginId: string
    readonly providers: unknown
  },
): ReadonlyArray<Plugin> {
  return plugins
    .map((plugin) => {
      const { pluginId, providers } = facts(plugin)
      return {
        plugin,
        pluginId,
        runsHarness:
          providerCapabilityDeclarations(providers, "processor").length > 0,
      }
    })
    .sort(
      (left, right) =>
        Number(left.runsHarness) - Number(right.runsHarness) ||
        (left.pluginId < right.pluginId
          ? -1
          : left.pluginId > right.pluginId
            ? 1
            : 0),
    )
    .map(({ plugin }) => plugin)
}

export function providerCapabilities(
  providers: unknown,
  type: string,
): ReadonlyArray<GatewayRecord> {
  const entries = Option.getOrElse(
    Schema.decodeUnknownOption(UnknownArraySchema)(providers),
    () => [],
  )
  return providerCapabilityRecords(recordArrayField(entries), type, false)
}

export function providerCapabilityIds(
  providers: unknown,
  type: string,
  field: string,
): string[] {
  const entries = Option.getOrElse(
    Schema.decodeUnknownOption(UnknownArraySchema)(providers),
    () => [],
  )
  return providerCapabilities(entries, type).flatMap((provide) => {
    const id = metadataString(provide[field])
    return id ? [id] : []
  })
}

const sourceCapabilitiesKept = new WeakMap<
  GatewayPluginRuntimeSource["providers"],
  Map<string, ReadonlyArray<GatewayRecord>>
>()

function keptSourceCapabilities(
  providers: GatewayPluginRuntimeSource["providers"],
  key: string,
  derive: () => ReadonlyArray<GatewayRecord>,
): ReadonlyArray<GatewayRecord> {
  const byKey = sourceCapabilitiesKept.get(providers) ?? new Map()
  const known = byKey.get(key)
  if (known !== undefined) return known
  const derived = derive()
  byKey.set(key, derived)
  sourceCapabilitiesKept.set(providers, byKey)
  return derived
}

export function sourceProviderCapabilities(
  source: Pick<GatewayPluginRuntimeSource, "providers">,
  type: string,
): ReadonlyArray<GatewayRecord> {
  return keptSourceCapabilities(source.providers, `enabled:${type}`, () =>
    providerCapabilities(source.providers, type),
  )
}

export function sourceProviderCapabilityDeclarations(
  source: Pick<GatewayPluginRuntimeSource, "providers">,
  type: string,
): ReadonlyArray<GatewayRecord> {
  return keptSourceCapabilities(source.providers, `declared:${type}`, () =>
    providerCapabilityDeclarations(source.providers, type),
  )
}

export function sourceProviderCapabilityIds(
  source: Pick<GatewayPluginRuntimeSource, "providers">,
  type: string,
  field: string,
): string[] {
  return providerCapabilityIds(source.providers, type, field)
}
