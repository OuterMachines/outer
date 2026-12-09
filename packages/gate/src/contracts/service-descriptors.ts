import { Schema } from "effect"
import { GatewayNonEmptyStringSchema, GatewayRecordSchema } from "./common.js"

/**
 * Service descriptors are projected driver/module metadata.
 *
 * They describe services to clients and composition layers, but they are not
 * the service registry or the effective per-space namespace.
 */

const GatewayNullableRecordSchema = Schema.NullOr(GatewayRecordSchema)
const GatewayNullableStringSchema = Schema.NullOr(Schema.String)

export const GatewayServiceDescriptorOriginKindSchema = Schema.Literals([
  "built_in",
  "plugin",
  "imported",
])
const ServiceDescriptorsOptionalPluginIdSchema = Schema.optional(Schema.String)
const ServiceDescriptorsOptionalServerIdSchema = Schema.optional(Schema.String)

export const GatewayServiceDescriptorSourceSchema = Schema.Struct({
  kind: GatewayServiceDescriptorOriginKindSchema,
  pluginId: ServiceDescriptorsOptionalPluginIdSchema,
  serverId: ServiceDescriptorsOptionalServerIdSchema,
  toolName: Schema.optional(Schema.String),
})
const ServiceDescriptorsOptionalPlaceProviderIdSchema = Schema.optional(
  GatewayNullableStringSchema,
)
const ServiceDescriptorsOptionalEvidenceSearchProviderIdSchema =
  Schema.optional(GatewayNullableStringSchema)
const ServiceDescriptorsOptionalExecutionSurfaceIdSchema = Schema.optional(
  GatewayNullableStringSchema,
)
const ServiceDescriptorsOptionalManagedMcpServerIdsSchema = Schema.optional(
  Schema.Array(Schema.String),
)
const ServiceDescriptorsOptionalTranscriptionServiceIdSchema = Schema.optional(
  GatewayNullableStringSchema,
)
const ServiceDescriptorsPluginIdSchema = GatewayNullableStringSchema

export const GatewayServiceDescriptorSchema = Schema.Struct({
  id: GatewayNonEmptyStringSchema,
  displayName: Schema.String,
  description: Schema.String,
  image: GatewayNullableStringSchema,
  installed: Schema.Boolean,
  globallyActive: Schema.Boolean,
  originKind: GatewayServiceDescriptorOriginKindSchema,
  pluginId: ServiceDescriptorsPluginIdSchema,
  pluginDisplayName: GatewayNullableStringSchema,
  packageSourceType: Schema.String,
  settings: GatewayNullableRecordSchema,
  settingsForm: GatewayNullableRecordSchema,
  protocol: Schema.optional(GatewayNullableRecordSchema),
  enabledByDefault: Schema.optional(Schema.Boolean),
  source: GatewayServiceDescriptorSourceSchema,
  capabilities: Schema.optional(Schema.Array(GatewayRecordSchema)),
  managedMcpServerIds: ServiceDescriptorsOptionalManagedMcpServerIdsSchema,
  workingWords: Schema.optional(Schema.Array(Schema.String)),
  workingWordsMode: Schema.optional(Schema.Literals(["append", "replace"])),
  taskTrees: Schema.optional(Schema.NullOr(Schema.Array(GatewayRecordSchema))),
  skills: Schema.optional(Schema.NullOr(Schema.Array(GatewayRecordSchema))),
  workspaceProviderId: ServiceDescriptorsOptionalPlaceProviderIdSchema,
  evidenceSearchProviderId:
    ServiceDescriptorsOptionalEvidenceSearchProviderIdSchema,
  executionSurfaceId: ServiceDescriptorsOptionalExecutionSurfaceIdSchema,
  transcriptionServiceId:
    ServiceDescriptorsOptionalTranscriptionServiceIdSchema,
  runtimeMetadata: Schema.optional(GatewayNullableRecordSchema),
  compiledEntry: Schema.optional(Schema.String),
  sandboxCompiledEntry: Schema.optional(GatewayNullableStringSchema),
  managedPackageRoot: Schema.optional(Schema.String),
})

export type GatewayServiceDescriptor = Schema.Schema.Type<
  typeof GatewayServiceDescriptorSchema
>

export const GatewayProtocolProviderCatalogStatusSchema = Schema.Literals([
  "active",
  "installed",
  "available",
  "missing_auth",
])

export const GatewayProtocolProviderConformanceStatusSchema = Schema.Literals([
  "passed",
  "failed",
  "unverified",
])
const ServiceDescriptorsProtocolIdSchema = GatewayNonEmptyStringSchema
const ServiceDescriptorsProviderIdSchema = GatewayNonEmptyStringSchema

export const GatewayProtocolProviderConformanceEvidenceSchema = Schema.Struct({
  status: GatewayProtocolProviderConformanceStatusSchema,
  protocolId: ServiceDescriptorsProtocolIdSchema,
  version: GatewayNonEmptyStringSchema,
  providerId: ServiceDescriptorsProviderIdSchema,
  kitVersion: GatewayNonEmptyStringSchema,
  checkedAt: Schema.optional(Schema.String),
  checks: Schema.optional(Schema.Array(GatewayRecordSchema)),
  failure: Schema.optional(GatewayRecordSchema),
})
const ServiceDescriptorsVariant2PluginIdSchema = Schema.optional(
  GatewayNullableStringSchema,
)

export const GatewayProtocolProviderSchema = Schema.Struct({
  providerId: ServiceDescriptorsProviderIdSchema,
  displayName: Schema.String,
  description: GatewayNullableStringSchema,
  pluginId: ServiceDescriptorsVariant2PluginIdSchema,
  pluginDisplayName: Schema.optional(GatewayNullableStringSchema),
  packageSourceType: Schema.optional(Schema.String),
  protocolId: ServiceDescriptorsProtocolIdSchema,
  version: GatewayNonEmptyStringSchema,
  range: Schema.optional(Schema.String),
  conformanceStatus: GatewayProtocolProviderConformanceStatusSchema,
  conformanceEvidence: Schema.optional(
    GatewayProtocolProviderConformanceEvidenceSchema,
  ),
  status: GatewayProtocolProviderCatalogStatusSchema,
  settings: GatewayNullableRecordSchema,
  settingsForm: GatewayNullableRecordSchema,
  source: GatewayRecordSchema,
  capabilities: Schema.Array(GatewayRecordSchema),
})

export const GatewayProtocolProviderCatalogResultSchema = Schema.Struct({
  protocolId: ServiceDescriptorsProtocolIdSchema,
  range: Schema.optional(Schema.String),
  providers: Schema.Array(GatewayProtocolProviderSchema),
})

export type GatewayProtocolProvider = Schema.Schema.Type<
  typeof GatewayProtocolProviderSchema
>

export type GatewayProtocolProviderCatalogResult = Schema.Schema.Type<
  typeof GatewayProtocolProviderCatalogResultSchema
>
