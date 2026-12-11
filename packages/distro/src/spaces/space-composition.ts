import {
  ExecutionConfinementClassSchema,
  ExecutionWorkspaceKindSchema,
} from "@outer/gate/contracts/execution-host"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"

import {
  GatewayRecordSchema,
  type GatewayRecord,
  type GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  type SpacePluginPin,
  SpacePluginPinSchema,
  SpaceRulesMcpServerSchema,
  SpaceRulesRuntimeSchema,
} from "@outer/gate/contracts"
import type {
  KnownPluginProviderCapability,
  PluginProtocolRef,
  PluginProviderLifecycleScope,
} from "@outer/authoring"
import type { SpaceRules } from "@outer/gate"
import type {
  SpaceMcpServerReference,
  SpacePermissionDeclaration,
  SpaceRuntimeDefinition,
  SpaceSelectionPolicy,
  SpaceSkillReference,
  SpaceWorkspaceDefinition,
} from "@outer/spaces"
import { Effect, Option, Predicate, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"

export const SpaceWorkspaceDefinitionSchema = Schema.Struct({
  mode: Schema.optional(Schema.Literals(["shared", "isolated"])),
})

const SpacePermissionDeclarationSchema = Schema.Struct({
  capability: Schema.String,
  details: Schema.optional(GatewayRecordSchema),
})

const NonEmptyTrimmedStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecordSchema = GatewayRecordSchema
const LEGACY_SERVICE_PROVIDE_TYPE = "extension"

export type SpaceCompositionOwnedCapability =
  | { type: "workspace"; workspace: SpaceWorkspaceDefinition }
  | { type: "runtime"; runtime: SpaceRuntimeDefinition | null }
  | ({
      type: "skill_policy"
    } & SpaceSelectionPolicy)
  | { type: "mcp_server"; server: SpaceMcpServerReference }
  | { type: "permission"; permission: SpacePermissionDeclaration }
  | { type: "capability"; capability: string }
  | { type: "gateway"; gateway: GatewayRecord }
  | { type: "metadata"; metadata: GatewayRecord }

export type SpaceCompositionCapability =
  | KnownPluginProviderCapability
  | SpaceCompositionOwnedCapability
  | ({ type: string } & GatewayRecord)

export type SpaceCompositionProviderDescriptor = {
  readonly providerId: string
  readonly bindingId?: string
  readonly displayName?: string | null
  readonly description?: string | null
  readonly pluginId?: string | null
  readonly pluginDisplayName?: string | null
  readonly packageSourceType?: string
  readonly settings?: GatewayRecord | null
  readonly settingsForm?: GatewayRecord | null
  readonly protocol?: PluginProtocolRef | GatewayRecord | null
  readonly source?: GatewayRecord
  readonly capabilities: ReadonlyArray<SpaceCompositionCapability>
  readonly runtimeMetadata?: GatewayRecord | null
  readonly artifactFingerprint?: string | null
}

export type ResolvedSpaceComposition = {
  readonly providers: ReadonlyArray<SpaceCompositionProviderDescriptor>
  readonly workspace?: SpaceWorkspaceDefinition
  readonly runtime?: SpaceRuntimeDefinition | null
  readonly executionSurfaces: ReadonlyArray<
    Extract<KnownPluginProviderCapability, { type: "execution_surface" }>
  >
  readonly modelCatalogs: ReadonlyArray<
    Extract<KnownPluginProviderCapability, { type: "model_catalog" }>
  >
  readonly modelAccessProviders: ReadonlyArray<
    Extract<KnownPluginProviderCapability, { type: "model_access_provider" }>
  >
  readonly workspaceProviders: ReadonlyArray<
    Extract<KnownPluginProviderCapability, { type: "workspace_provider" }>
  >
  readonly evidenceSearchProviders: ReadonlyArray<
    Extract<KnownPluginProviderCapability, { type: "evidence_search_provider" }>
  >
  readonly transcriptionServices: ReadonlyArray<
    Extract<KnownPluginProviderCapability, { type: "transcription_service" }>
  >
  readonly dictationServices: ReadonlyArray<
    Extract<KnownPluginProviderCapability, { type: "dictation_service" }>
  >
  readonly skills: ReadonlyArray<SpaceSkillReference>
  readonly skillPolicy?: SpaceSelectionPolicy
  readonly mcpServers: ReadonlyArray<SpaceMcpServerReference>
  readonly managedMcpServers: ReadonlyArray<
    Extract<KnownPluginProviderCapability, { type: "managed_mcp_server" }>
  >
  readonly managedAppServers: ReadonlyArray<
    Extract<KnownPluginProviderCapability, { type: "managed_app_server" }>
  >
  readonly permissions: ReadonlyArray<SpacePermissionDeclaration>
  readonly capabilities: ReadonlyArray<string>
  readonly gateway?: GatewayRecord
  readonly metadata?: GatewayRecord
}

export type SpaceProviderFacetDemand = {
  readonly personId: string
  readonly spaceSlug: string
  readonly providerId: string
  readonly serviceId: string
  readonly pluginId?: string
  readonly facetType: string
  readonly facetId: string
  readonly lifecycleScope: PluginProviderLifecycleScope
  readonly settingsHash: string
  readonly artifactFingerprint?: string
  readonly settings?: GatewayRecord | null
  readonly facet: SpaceCompositionCapability
}

export const SpaceCompositionCapabilitySchema = Schema.StructWithRest(
  Schema.Struct({
    type: NonEmptyTrimmedStringSchema,
  }),
  [UnknownRecordSchema],
).check(
  Schema.makeFilter((capability) => {
    if (capability.type === LEGACY_SERVICE_PROVIDE_TYPE) {
      return "Legacy service provide type is not supported. Declare a protocol provider capability instead."
    }
    if (capability.type === "callable_export") {
      return "Legacy callable_export provider capability is not supported. Use space_import instead."
    }
    if (capability.type === "plugin_backend") {
      return "plugin_backend provider capabilities are not supported. Declare requirements and current space fields instead."
    }
    if (capability.type === "app_access") {
      return "app_access provider capabilities are not supported. App access belongs in gateway app connections."
    }
    if (
      capability.type === "space_import" &&
      (!("specifier" in capability) ||
        !Predicate.isString(capability.specifier) ||
        capability.specifier.trim().length === 0)
    ) {
      return "space_import provider capabilities must declare specifier."
    }
    return undefined
  }),
)

const SpaceCompositionProviderDescriptorSchema = Schema.Struct({
  providerId: NonEmptyTrimmedStringSchema,
  bindingId: Schema.optional(NonEmptyTrimmedStringSchema),
  displayName: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  pluginId: Schema.optional(Schema.NullOr(NonEmptyTrimmedStringSchema)),
  pluginDisplayName: Schema.optional(Schema.NullOr(Schema.String)),
  packageSourceType: Schema.optional(Schema.String),
  settings: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
  settingsForm: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
  protocol: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
  source: Schema.optional(UnknownRecordSchema),
  capabilities: Schema.Array(SpaceCompositionCapabilitySchema),
  runtimeMetadata: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
  artifactFingerprint: Schema.optional(Schema.NullOr(Schema.String)),
})

const SpaceCompositionProviderDescriptorsSchema = Schema.Array(
  SpaceCompositionProviderDescriptorSchema,
)
const decodeProviderDescriptor = Schema.decodeUnknownSync(
  SpaceCompositionProviderDescriptorSchema,
)
const decodeProviderDescriptors = Schema.decodeUnknownSync(
  SpaceCompositionProviderDescriptorsSchema,
)
const decodeCompositionCapability = Schema.decodeUnknownSync(
  SpaceCompositionCapabilitySchema,
)
const decodeSelectionPolicy = Schema.decodeUnknownSync(
  Schema.Struct({
    enabled: Schema.optional(Schema.Array(NonEmptyTrimmedStringSchema)),
    disabled: Schema.optional(Schema.Array(NonEmptyTrimmedStringSchema)),
  }).check(
    Schema.makeFilter((policy) => {
      const enabled = new Set(policy.enabled ?? [])
      for (const disabled of policy.disabled ?? []) {
        if (enabled.has(disabled)) {
          return `Selection policy cannot both enable and disable "${disabled}".`
        }
      }
      return undefined
    }),
  ),
)

function cloneRecord(value: GatewayRecord): GatewayRecord {
  return Schema.decodeUnknownSync(Schema.fromJsonString(GatewayRecordSchema))(
    sharedCanonicalJson(value),
  )
}

function mergeRecord(left: GatewayRecord | undefined, right: GatewayRecord) {
  const merged = { ...left }
  for (const [key, value] of Object.entries(right)) {
    const current = merged[key]
    merged[key] =
      Schema.is(GatewayRecordSchema)(current) &&
      Schema.is(GatewayRecordSchema)(value)
        ? mergeRecord(recordFromUnknown(current), recordFromUnknown(value))
        : value
  }
  return merged
}

function recordFromUnknown(value: GatewayUnknownValue): GatewayRecord {
  return Option.getOrElse(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
    () => ({}),
  )
}

function uniqueStrings(values: ReadonlyArray<string> | undefined) {
  return [
    ...new Set(
      (values ?? [])
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
    ),
  ]
}

function normalizeSelectionPolicy(
  input: GatewayUnknownValue,
): SpaceSelectionPolicy {
  const decoded = decodeSelectionPolicy(input)
  const enabled = uniqueStrings(decoded.enabled)
  const disabled = uniqueStrings(decoded.disabled)
  const policy: SpaceSelectionPolicy = {}
  if (enabled.length > 0) Object.assign(policy, { enabled })
  if (disabled.length > 0) Object.assign(policy, { disabled })
  return policy
}

function mergeSelectionPolicy(
  left: SpaceSelectionPolicy | undefined,
  right: SpaceSelectionPolicy,
): SpaceSelectionPolicy {
  return normalizeSelectionPolicy({
    enabled: [...(left?.enabled ?? []), ...(right.enabled ?? [])],
    disabled: [...(left?.disabled ?? []), ...(right.disabled ?? [])],
  })
}

const NORMALIZED_CAPABILITIES_KEPT = 4096
const normalizedCapabilities = new Map<string, SpaceCompositionCapability>()

function normalizedCapability(
  capability: GatewayUnknownValue,
): SpaceCompositionCapability {
  const record = recordFromUnknown(capability)
  const key = JSON.stringify(record)
  const kept = normalizedCapabilities.get(key)
  if (kept !== undefined) {
    normalizedCapabilities.delete(key)
    normalizedCapabilities.set(key, kept)
    return kept
  }
  const cloned = cloneRecord(record)
  const normalized = decodeCompositionCapability(
    cloned.type === "skill_policy"
      ? { ...cloned, ...normalizeSelectionPolicy(cloned) }
      : cloned,
  )
  normalizedCapabilities.set(key, normalized)
  if (normalizedCapabilities.size > NORMALIZED_CAPABILITIES_KEPT) {
    const oldest = normalizedCapabilities.keys().next()
    if (oldest.done !== true) normalizedCapabilities.delete(oldest.value)
  }
  return normalized
}

function normalizeCompositionCapabilities(
  capabilities: ReadonlyArray<GatewayUnknownValue> | undefined,
): ReadonlyArray<SpaceCompositionCapability> {
  return (capabilities ?? []).map(normalizedCapability)
}

export function spaceCompositionProvider(
  input: Omit<SpaceCompositionProviderDescriptor, "capabilities"> & {
    readonly capabilities?: ReadonlyArray<GatewayUnknownValue>
  },
): SpaceCompositionProviderDescriptor {
  return {
    ...decodeProviderDescriptor({ ...input, capabilities: [] }),
    capabilities: normalizeCompositionCapabilities(input.capabilities),
  }
}

type MutableResolvedSpaceComposition = {
  -readonly [Key in keyof ResolvedSpaceComposition]: ResolvedSpaceComposition[Key] extends ReadonlyArray<
    infer Entry
  >
    ? Array<Entry>
    : ResolvedSpaceComposition[Key]
}

function emptyResolvedComposition(
  input: {
    readonly providers?: ReadonlyArray<SpaceCompositionProviderDescriptor>
    readonly metadata?: GatewayRecord
  } = {},
): MutableResolvedSpaceComposition {
  return {
    providers: [...decodeProviderDescriptors(input.providers ?? [])],
    executionSurfaces: [],
    modelCatalogs: [],
    modelAccessProviders: [],
    workspaceProviders: [],
    evidenceSearchProviders: [],
    transcriptionServices: [],
    dictationServices: [],
    skills: [],
    mcpServers: [],
    managedMcpServers: [],
    managedAppServers: [],
    permissions: [],
    capabilities: [],
    metadata: input.metadata,
  }
}

const decodeExecutionSurface = Schema.decodeUnknownSync(
  Schema.StructWithRest(
    Schema.Struct({
      type: Schema.Literal("execution_surface"),
      surfaceId: Schema.String,
    }),
    [GatewayRecordSchema],
  ),
)
const decodeModelCatalog = Schema.decodeUnknownSync(
  Schema.StructWithRest(
    Schema.Struct({
      type: Schema.Literal("model_catalog"),
      catalogId: Schema.String,
    }),
    [GatewayRecordSchema],
  ),
)
const decodeModelAccessProvider = Schema.decodeUnknownSync(
  Schema.StructWithRest(
    Schema.Struct({
      type: Schema.Literal("model_access_provider"),
      providerId: Schema.String,
    }),
    [GatewayRecordSchema],
  ),
)
const decodeWorkspaceProvider = Schema.decodeUnknownSync(
  Schema.StructWithRest(
    Schema.Struct({
      type: Schema.Literal("workspace_provider"),
      providerId: Schema.String,
      workspaceKinds: Schema.Array(ExecutionWorkspaceKindSchema),
      compatibleConfinementClasses: Schema.Array(
        ExecutionConfinementClassSchema,
      ),
    }),
    [GatewayRecordSchema],
  ),
)
const decodeEvidenceSearchProvider = Schema.decodeUnknownSync(
  Schema.StructWithRest(
    Schema.Struct({
      type: Schema.Literal("evidence_search_provider"),
      providerId: Schema.String,
    }),
    [GatewayRecordSchema],
  ),
)
const decodeTranscriptionService = Schema.decodeUnknownSync(
  Schema.StructWithRest(
    Schema.Struct({
      type: Schema.Literal("transcription_service"),
      transcriptionServiceId: Schema.String,
    }),
    [GatewayRecordSchema],
  ),
)
const decodeDictationService = Schema.decodeUnknownSync(
  Schema.StructWithRest(
    Schema.Struct({
      type: Schema.Literal("dictation_service"),
      dictationServiceId: Schema.String,
    }),
    [GatewayRecordSchema],
  ),
)
const decodeManagedMcpServer = Schema.decodeUnknownSync(
  Schema.StructWithRest(
    Schema.Struct({
      type: Schema.Literal("managed_mcp_server"),
      serverId: Schema.String,
    }),
    [GatewayRecordSchema],
  ),
)
const decodeManagedAppServer = Schema.decodeUnknownSync(
  Schema.StructWithRest(
    Schema.Struct({
      type: Schema.Literal("managed_app_server"),
      serverId: Schema.String,
    }),
    [GatewayRecordSchema],
  ),
)
const decodeSkillReference = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Schema.String,
    enabled: Schema.optional(Schema.Boolean),
    settings: Schema.optional(Schema.NullOr(GatewayRecordSchema)),
  }),
)

function addCapability(
  resolved: MutableResolvedSpaceComposition,
  capability: SpaceCompositionCapability,
) {
  const value = recordFromUnknown(capability)
  switch (capability.type) {
    case "workspace":
      resolved.workspace = Schema.decodeUnknownSync(
        SpaceWorkspaceDefinitionSchema,
      )(value.workspace)
      return
    case "runtime":
      resolved.runtime =
        value.runtime === null
          ? null
          : {
              ...resolved.runtime,
              ...Schema.decodeUnknownSync(SpaceRulesRuntimeSchema)(
                value.runtime,
              ),
            }
      return
    case "execution_surface":
      resolved.executionSurfaces.push(decodeExecutionSurface(capability))
      return
    case "model_catalog":
      resolved.modelCatalogs.push(decodeModelCatalog(capability))
      return
    case "model_access_provider":
      resolved.modelAccessProviders.push(decodeModelAccessProvider(capability))
      return
    case "workspace_provider":
      resolved.workspaceProviders.push(decodeWorkspaceProvider(capability))
      return
    case "evidence_search_provider":
      resolved.evidenceSearchProviders.push(
        decodeEvidenceSearchProvider(capability),
      )
      return
    case "transcription_service":
      resolved.transcriptionServices.push(
        decodeTranscriptionService(capability),
      )
      return
    case "dictation_service":
      resolved.dictationServices.push(decodeDictationService(capability))
      return
    case "managed_mcp_server":
      resolved.managedMcpServers.push(decodeManagedMcpServer(capability))
      return
    case "managed_app_server":
      resolved.managedAppServers.push(decodeManagedAppServer(capability))
      return
    case "skill": {
      const reference = decodeSkillReference({
        ...value,
        id: Predicate.isString(value.id)
          ? value.id
          : Predicate.isNullish(value.id)
            ? ""
            : JSON.stringify(value.id),
        enabled: value.enabled !== false,
      })
      resolved.skills.push(reference)
      return
    }
    case "skill_policy":
      resolved.skillPolicy = mergeSelectionPolicy(
        resolved.skillPolicy,
        normalizeSelectionPolicy(capability),
      )
      return
    case "mcp_server":
      resolved.mcpServers.push(
        Schema.decodeUnknownSync(SpaceRulesMcpServerSchema)(value.server),
      )
      return
    case "permission":
      resolved.permissions.push(
        Schema.decodeUnknownSync(SpacePermissionDeclarationSchema)(
          value.permission,
        ),
      )
      return
    case "capability":
      resolved.capabilities.push(
        Schema.decodeUnknownSync(Schema.String)(value.capability),
      )
      return
    case "gateway":
      resolved.gateway = mergeRecord(
        resolved.gateway,
        Schema.decodeUnknownSync(GatewayRecordSchema)(value.gateway),
      )
      return
    case "metadata":
      resolved.metadata = mergeRecord(
        resolved.metadata,
        Schema.decodeUnknownSync(GatewayRecordSchema)(value.metadata),
      )
      return
  }
}

export function resolvedSpaceComposition(input: {
  readonly providers?: ReadonlyArray<SpaceCompositionProviderDescriptor>
  readonly capabilities?: ReadonlyArray<SpaceCompositionCapability>
  readonly metadata?: GatewayRecord
}): ResolvedSpaceComposition {
  const resolved = emptyResolvedComposition({
    providers: input.providers,
    metadata: input.metadata,
  })
  for (const capability of input.capabilities ?? []) {
    addCapability(resolved, capability)
  }
  for (const provider of resolved.providers) {
    for (const capability of provider.capabilities) {
      addCapability(resolved, capability)
    }
  }
  return resolved
}

function compositionCapabilitiesFromDeclaration(
  declaration: SpaceRules,
): ReadonlyArray<SpaceCompositionCapability> {
  return normalizeCompositionCapabilities([
    ...(declaration.runtime !== undefined
      ? [{ type: "runtime", runtime: declaration.runtime }]
      : []),
    ...(declaration.policies.skills
      ? [{ type: "skill_policy", ...declaration.policies.skills }]
      : []),
    ...declaration.mcpServers.map((server) => ({
      type: "mcp_server",
      server,
    })),
  ])
}

function providersFromPins(
  pins: ReadonlyArray<SpacePluginPin>,
): ReadonlyArray<SpaceCompositionProviderDescriptor> {
  return pins.map((pin) =>
    spaceCompositionProvider({
      providerId: pin.id,
      pluginId: pin.id,
      settings: pin.options ?? null,
      capabilities: [],
    }),
  )
}

function mergeCompositionProviders(
  providers: ReadonlyArray<SpaceCompositionProviderDescriptor>,
): ReadonlyArray<SpaceCompositionProviderDescriptor> {
  return [
    ...new Map(
      providers.map((provider) => [provider.providerId, provider]),
    ).values(),
  ]
}

const compositionsOfDeclarations = new WeakMap<
  SpaceRules,
  ResolvedSpaceComposition
>()

export function resolvedSpaceCompositionFromDeclaration(input: {
  readonly declaration: SpaceRules
  readonly providers?: ReadonlyArray<SpaceCompositionProviderDescriptor>
}): ResolvedSpaceComposition {
  if (input.providers !== undefined) return compositionOfDeclaration(input)
  const held = compositionsOfDeclarations.get(input.declaration)
  if (held !== undefined) return held
  const resolved = compositionOfDeclaration(input)
  compositionsOfDeclarations.set(input.declaration, resolved)
  return resolved
}

function compositionOfDeclaration(input: {
  readonly declaration: SpaceRules
  readonly providers?: ReadonlyArray<SpaceCompositionProviderDescriptor>
}): ResolvedSpaceComposition {
  return resolvedSpaceComposition({
    providers: mergeCompositionProviders([
      ...providersFromPins(input.declaration.plugins),
      ...(input.providers ?? []),
    ]),
    capabilities: compositionCapabilitiesFromDeclaration(input.declaration),
  })
}

function recordManifest(manifest: GatewayUnknownValue): GatewayRecord {
  return recordFromUnknown(manifest)
}

const ManifestCompositionFieldsSchema = Schema.Struct({
  plugins: Schema.optional(Schema.Array(SpacePluginPinSchema)),
  runtime: Schema.optional(Schema.NullOr(SpaceRulesRuntimeSchema)),
  policies: Schema.optional(
    Schema.Struct({
      tools: Schema.optional(
        Schema.Struct({
          enabled: Schema.optional(Schema.Array(Schema.String)),
          disabled: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
      skills: Schema.optional(
        Schema.Struct({
          enabled: Schema.optional(Schema.Array(Schema.String)),
          disabled: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
    }),
  ),
  workspace: Schema.optional(SpaceWorkspaceDefinitionSchema),
  mcpServers: Schema.optional(Schema.Array(SpaceRulesMcpServerSchema)),
})

const compositionsOfManifests = new WeakMap<object, ResolvedSpaceComposition>()

export function resolvedSpaceCompositionFromManifest(
  manifest: GatewayUnknownValue,
): ResolvedSpaceComposition {
  if (!Predicate.isObject(manifest)) return compositionOfManifest(manifest)
  const held = compositionsOfManifests.get(manifest)
  if (held !== undefined) return held
  const resolved = compositionOfManifest(manifest)
  compositionsOfManifests.set(manifest, resolved)
  return resolved
}

function compositionOfManifest(
  manifest: GatewayUnknownValue,
): ResolvedSpaceComposition {
  const record = recordManifest(manifest)
  if ("composition" in record) {
    throw new Error(
      "Legacy space composition manifests are unsupported by the composition runtime.",
    )
  }
  const fields = Schema.decodeUnknownSync(ManifestCompositionFieldsSchema)(
    record,
  )
  return resolvedSpaceComposition({
    providers: providersFromPins(fields.plugins ?? []),
    capabilities: normalizeCompositionCapabilities([
      ...(fields.workspace === undefined
        ? []
        : [{ type: "workspace", workspace: fields.workspace }]),
      ...(fields.runtime === undefined
        ? []
        : [{ type: "runtime", runtime: fields.runtime }]),
      ...(fields.policies?.skills
        ? [{ type: "skill_policy", ...fields.policies.skills }]
        : []),
      ...(fields.mcpServers ?? []).map((server) => ({
        type: "mcp_server",
        server,
      })),
    ]),
  })
}

export function mergeResolvedSpaceCompositions(
  base: ResolvedSpaceComposition,
  overlay: ResolvedSpaceComposition,
): ResolvedSpaceComposition {
  const providers = new Map(
    base.providers.map((provider) => [provider.providerId, provider]),
  )
  for (const provider of overlay.providers) {
    providers.set(provider.providerId, provider)
  }
  return resolvedSpaceComposition({
    providers: [...providers.values()],
    capabilities: [
      ...compositionCapabilitiesFromResolved(base),
      ...compositionCapabilitiesFromResolved(overlay),
    ],
    metadata: {
      ...base.metadata,
      ...overlay.metadata,
    },
  })
}

function compositionCapabilitiesFromResolved(
  composition: ResolvedSpaceComposition,
): ReadonlyArray<SpaceCompositionCapability> {
  return normalizeCompositionCapabilities([
    ...(composition.workspace !== undefined
      ? [{ type: "workspace", workspace: composition.workspace }]
      : []),
    ...(composition.runtime !== undefined
      ? [{ type: "runtime", runtime: composition.runtime }]
      : []),
    ...(composition.skillPolicy
      ? [{ type: "skill_policy", ...composition.skillPolicy }]
      : []),
    ...composition.skills.map((skill) => ({ type: "skill", ...skill })),
    ...composition.mcpServers.map((server) => ({
      type: "mcp_server",
      server,
    })),
    ...composition.permissions.map((permission) => ({
      type: "permission",
      permission,
    })),
    ...composition.capabilities.map((capability) => ({
      type: "capability",
      capability,
    })),
    ...(composition.gateway
      ? [{ type: "gateway", gateway: composition.gateway }]
      : []),
    ...(composition.metadata
      ? [{ type: "metadata", metadata: composition.metadata }]
      : []),
  ])
}

const stableJson = sharedCanonicalJson

function spaceCompositionSettingsHash(
  settings: GatewayRecord | null | undefined,
) {
  return durableIdentityDigest("outer.space-composition.settings.v1", [
    stableJson(settings ?? null),
  ]).pipe(Effect.map((digest) => `settings:${digest}`))
}

function capabilityField(
  capability: SpaceCompositionCapability,
  field: string,
): string | null {
  const value = recordFromUnknown(capability)[field]
  return Predicate.isString(value) && value.trim() ? value.trim() : null
}

function facetId(capability: SpaceCompositionCapability): string | null {
  switch (capability.type) {
    case "execution_surface":
      return (
        capabilityField(capability, "surfaceId") ??
        capabilityField(capability, "id")
      )
    case "model_catalog":
      return (
        capabilityField(capability, "catalogId") ??
        capabilityField(capability, "id")
      )
    case "model_access_provider":
    case "workspace_provider":
    case "evidence_search_provider":
      return (
        capabilityField(capability, "providerId") ??
        capabilityField(capability, "id")
      )
    case "transcription_service":
      return (
        capabilityField(capability, "transcriptionServiceId") ??
        capabilityField(capability, "id")
      )
    case "dictation_service":
      return (
        capabilityField(capability, "dictationServiceId") ??
        capabilityField(capability, "id")
      )
    case "image_service":
      return (
        capabilityField(capability, "imageServiceId") ??
        capabilityField(capability, "id")
      )
    case "classifier_service":
      return (
        capabilityField(capability, "classifierServiceId") ??
        capabilityField(capability, "id")
      )
    case "managed_mcp_server":
      return (
        capabilityField(capability, "serverId") ??
        capabilityField(capability, "id")
      )
    case "managed_app_server":
    case "managed_app":
      return (
        capabilityField(capability, "appId") ??
        capabilityField(capability, "serverId") ??
        capabilityField(capability, "id")
      )
    case "space_import":
      return (
        capabilityField(capability, "specifier") ??
        capabilityField(capability, "id")
      )
  }
  return (
    capabilityField(capability, "id") ??
    capabilityField(capability, "serviceId") ??
    capabilityField(capability, "capability")
  )
}

function lifecycleScope(
  provider: SpaceCompositionProviderDescriptor,
  capability: SpaceCompositionCapability,
): PluginProviderLifecycleScope {
  const explicit = capabilityField(capability, "lifecycleScope")
  if (
    explicit === "gateway" ||
    explicit === "user" ||
    explicit === "space" ||
    explicit === "run"
  ) {
    return explicit
  }
  const serviceType = capabilityField(capability, "serviceType")
  if (
    serviceType === "gateway" ||
    serviceType === "user" ||
    serviceType === "run"
  ) {
    return serviceType
  }
  const metadataScope = provider.runtimeMetadata?.lifecycleScope
  return metadataScope === "gateway" ||
    metadataScope === "user" ||
    metadataScope === "space" ||
    metadataScope === "run"
    ? metadataScope
    : "space"
}

function demandCapability(capability: SpaceCompositionCapability) {
  return (
    capability.type !== "metadata" &&
    capability.type !== "workspace" &&
    capability.type !== "runtime"
  )
}

export function activeProviderFacetDemand(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly composition?: ResolvedSpaceComposition | null
  readonly manifest?: GatewayUnknownValue
}) {
  return Effect.gen(function* () {
    const composition =
      input.composition ??
      (input.manifest === undefined
        ? resolvedSpaceComposition({})
        : resolvedSpaceCompositionFromManifest(input.manifest))
    const demands: Array<SpaceProviderFacetDemand> = []
    for (const provider of composition.providers) {
      for (const capability of provider.capabilities) {
        if (!demandCapability(capability)) continue
        const id = facetId(capability)
        if (!id) continue
        const demand: SpaceProviderFacetDemand = {
          personId: input.personId,
          spaceSlug: input.spaceSlug,
          providerId: provider.providerId,
          serviceId: provider.providerId,
          facetType: capability.type,
          facetId: id,
          lifecycleScope: lifecycleScope(provider, capability),
          settingsHash: yield* spaceCompositionSettingsHash(provider.settings),
          facet: capability,
        }
        if (provider.pluginId)
          Object.assign(demand, { pluginId: provider.pluginId })
        if (provider.artifactFingerprint)
          Object.assign(demand, {
            artifactFingerprint: provider.artifactFingerprint,
          })
        if (provider.settings !== undefined)
          Object.assign(demand, { settings: provider.settings ?? null })
        demands.push(demand)
      }
    }
    return demands
  })
}
