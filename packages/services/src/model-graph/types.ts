import { Schema } from "effect"

const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const OptionalUnknownRecord = Schema.optional(Schema.NullOr(UnknownRecord))
const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

export const ModelGraphIdSchema = NonEmptyTrimmedString.check(
  Schema.makeFilter((value) =>
    /\s/.test(value) ? "Expected an id without whitespace" : undefined,
  ),
)
export type ModelGraphId = Schema.Schema.Type<typeof ModelGraphIdSchema>

export const ModelRefSchema = Schema.Struct({
  kind: Schema.Literal("model"),
  modelId: ModelGraphIdSchema,
})
export type ModelRef = Schema.Schema.Type<typeof ModelRefSchema>

export const ModelModalitySchema = ModelGraphIdSchema
export type ModelModality = Schema.Schema.Type<typeof ModelModalitySchema>

export const ModelToolModeSchema = ModelGraphIdSchema
export type ModelToolMode = Schema.Schema.Type<typeof ModelToolModeSchema>

export const ModelReasoningFormatSchema = ModelGraphIdSchema
export type ModelReasoningFormat = Schema.Schema.Type<
  typeof ModelReasoningFormatSchema
>

export const ModelEndpointSemanticSchema = ModelGraphIdSchema
export type ModelEndpointSemantic = Schema.Schema.Type<
  typeof ModelEndpointSemanticSchema
>

export const ModelProtocolSchema = Schema.Struct({
  protocolId: ModelGraphIdSchema,
  version: Schema.optional(NonEmptyTrimmedString),
  endpointSemantics: Schema.optional(Schema.Array(ModelEndpointSemanticSchema)),
  metadata: OptionalUnknownRecord,
})
export type ModelProtocol = Schema.Schema.Type<typeof ModelProtocolSchema>

export const ModelAuthMethodSchema = Schema.Struct({
  methodId: ModelGraphIdSchema,
  kind: ModelGraphIdSchema,
  displayName: Schema.optional(NonEmptyTrimmedString),
  required: Schema.optional(Schema.Boolean),
  scopes: Schema.optional(Schema.Array(NonEmptyTrimmedString)),
  metadata: OptionalUnknownRecord,
})
export type ModelAuthMethod = Schema.Schema.Type<typeof ModelAuthMethodSchema>

export const ModelCapabilitiesSchema = Schema.Struct({
  inputModalities: Schema.optional(Schema.Array(ModelModalitySchema)),
  outputModalities: Schema.optional(Schema.Array(ModelModalitySchema)),
  toolModes: Schema.optional(Schema.Array(ModelToolModeSchema)),
  reasoningFormats: Schema.optional(Schema.Array(ModelReasoningFormatSchema)),
  contextWindowTokens: Schema.optional(PositiveInteger),
  maxOutputTokens: Schema.optional(PositiveInteger),
  metadata: OptionalUnknownRecord,
})
export type ModelCapabilities = Schema.Schema.Type<
  typeof ModelCapabilitiesSchema
>

export const ModelVariantSchema = Schema.Struct({
  variantId: ModelGraphIdSchema,
  displayName: Schema.optional(NonEmptyTrimmedString),
  metadata: OptionalUnknownRecord,
})
export type ModelVariant = Schema.Schema.Type<typeof ModelVariantSchema>

export const ModelSpeedTierSchema = Schema.Struct({
  speedId: ModelGraphIdSchema,
  displayName: Schema.optional(NonEmptyTrimmedString),
  metadata: OptionalUnknownRecord,
})
export type ModelSpeedTier = Schema.Schema.Type<typeof ModelSpeedTierSchema>

export const ModelIdentitySchema = Schema.Struct({
  modelId: ModelGraphIdSchema,
  displayName: NonEmptyTrimmedString,
  family: Schema.optional(NonEmptyTrimmedString),
  description: Schema.optional(NonEmptyTrimmedString),
  capabilities: Schema.optional(ModelCapabilitiesSchema),
  variants: Schema.optional(Schema.Array(ModelVariantSchema)),
  speedTiers: Schema.optional(Schema.Array(ModelSpeedTierSchema)),
  metadata: OptionalUnknownRecord,
})
export type ModelIdentity = Schema.Schema.Type<typeof ModelIdentitySchema>

export const ModelCatalogContributionSchema = Schema.Struct({
  type: Schema.Literal("model_catalog"),
  catalogId: ModelGraphIdSchema,
  displayName: Schema.optional(NonEmptyTrimmedString),
  models: Schema.Array(ModelIdentitySchema),
  metadata: OptionalUnknownRecord,
})
export type ModelCatalogContribution = Schema.Schema.Type<
  typeof ModelCatalogContributionSchema
>

export const ModelRouteRefSchema = Schema.Struct({
  kind: Schema.Literal("model_route"),
  accessProviderId: ModelGraphIdSchema,
  routeId: ModelGraphIdSchema,
})
export type ModelRouteRef = Schema.Schema.Type<typeof ModelRouteRefSchema>

export const ModelRouteSchema = Schema.Struct({
  routeId: ModelGraphIdSchema,
  displayName: NonEmptyTrimmedString,
  modelRef: Schema.optional(ModelRefSchema),
  nativeModelId: Schema.optional(NonEmptyTrimmedString),
  protocols: Schema.Array(ModelProtocolSchema),
  authMethods: Schema.optional(Schema.Array(ModelAuthMethodSchema)),
  capabilities: Schema.optional(ModelCapabilitiesSchema),
  variants: Schema.optional(Schema.Array(ModelVariantSchema)),
  speedTiers: Schema.optional(Schema.Array(ModelSpeedTierSchema)),
  metadata: OptionalUnknownRecord,
}).check(
  Schema.makeFilter((value) =>
    value.modelRef || value.nativeModelId
      ? undefined
      : "Expected a model route to declare modelRef or nativeModelId",
  ),
)
export type ModelRoute = Schema.Schema.Type<typeof ModelRouteSchema>

export const ModelAccessProviderContributionSchema = Schema.Struct({
  type: Schema.Literal("model_access_provider"),
  accessProviderId: ModelGraphIdSchema,
  displayName: NonEmptyTrimmedString,
  authMethods: Schema.optional(Schema.Array(ModelAuthMethodSchema)),
  routes: Schema.Array(ModelRouteSchema),
  metadata: OptionalUnknownRecord,
})
export type ModelAccessProviderContribution = Schema.Schema.Type<
  typeof ModelAccessProviderContributionSchema
>

export const ModelAccessProviderIdentitySchema = Schema.Struct({
  accessProviderId: ModelGraphIdSchema,
  displayName: NonEmptyTrimmedString,
  authMethods: Schema.optional(Schema.Array(ModelAuthMethodSchema)),
  metadata: OptionalUnknownRecord,
})
export type ModelAccessProviderIdentity = Schema.Schema.Type<
  typeof ModelAccessProviderIdentitySchema
>

export const ModelGraphProviderContributionSchema = Schema.Struct({
  type: Schema.Literal("model_graph_provider"),
  providerId: ModelGraphIdSchema,
  graphId: Schema.optional(ModelGraphIdSchema),
  displayName: Schema.optional(NonEmptyTrimmedString),
  description: Schema.optional(NonEmptyTrimmedString),
  executorProviderId: Schema.optional(ModelGraphIdSchema),
  protocol: Schema.optional(UnknownRecord),
  metadata: OptionalUnknownRecord,
})
export type ModelGraphProviderContribution = Schema.Schema.Type<
  typeof ModelGraphProviderContributionSchema
>

export const ModelGraphContributionSchema = Schema.Union([
  ModelCatalogContributionSchema,
  ModelAccessProviderContributionSchema,
])
export type ModelGraphContribution = Schema.Schema.Type<
  typeof ModelGraphContributionSchema
>

export const ModelGraphContributionsSchema = Schema.Array(
  ModelGraphContributionSchema,
)
export type ModelGraphContributions = Schema.Schema.Type<
  typeof ModelGraphContributionsSchema
>

export const RouteAvailabilityStatusSchema = Schema.Literals([
  "available",
  "unavailable",
])
export type RouteAvailabilityStatus = Schema.Schema.Type<
  typeof RouteAvailabilityStatusSchema
>

export const RouteAvailabilitySchema = Schema.Struct({
  modelRouteRef: ModelRouteRefSchema,
  status: RouteAvailabilityStatusSchema,
  unavailableReason: Schema.optional(NonEmptyTrimmedString),
  generation: Schema.optional(NonNegativeInteger),
  metadata: OptionalUnknownRecord,
})
export type RouteAvailability = Schema.Schema.Type<
  typeof RouteAvailabilitySchema
>

export const ProcessorRouteCompatibilitySchema = Schema.Struct({
  processorId: ModelGraphIdSchema,
  supportedProtocols: Schema.optional(Schema.Array(ModelGraphIdSchema)),
  supportedInputModalities: Schema.optional(Schema.Array(ModelModalitySchema)),
  supportedOutputModalities: Schema.optional(Schema.Array(ModelModalitySchema)),
  supportedToolModes: Schema.optional(Schema.Array(ModelToolModeSchema)),
  supportedReasoningFormats: Schema.optional(
    Schema.Array(ModelReasoningFormatSchema),
  ),
  supportedAuthMethods: Schema.optional(Schema.Array(ModelGraphIdSchema)),
  supportedEndpointSemantics: Schema.optional(
    Schema.Array(ModelEndpointSemanticSchema),
  ),
  modelRouteRefs: Schema.optional(Schema.Array(ModelRouteRefSchema)),
  metadata: OptionalUnknownRecord,
})
export type ProcessorRouteCompatibility = Schema.Schema.Type<
  typeof ProcessorRouteCompatibilitySchema
>

export const NormalizedModelRouteSchema = Schema.Struct({
  ...ModelRouteSchema.fields,
  modelRouteRef: ModelRouteRefSchema,
  accessProviderId: ModelGraphIdSchema,
})
export type NormalizedModelRoute = Schema.Schema.Type<
  typeof NormalizedModelRouteSchema
>

export const NormalizedModelGraphSchema = Schema.Struct({
  models: Schema.Array(ModelIdentitySchema),
  accessProviders: Schema.Array(ModelAccessProviderIdentitySchema),
  routes: Schema.Array(NormalizedModelRouteSchema),
})
export type NormalizedModelGraph = Schema.Schema.Type<
  typeof NormalizedModelGraphSchema
>

export const ModelGraphProviderDescriptorSchema = Schema.Struct({
  providerId: ModelGraphIdSchema,
  graphId: ModelGraphIdSchema,
  displayName: Schema.optional(NonEmptyTrimmedString),
  description: Schema.optional(NonEmptyTrimmedString),
  executorProviderId: Schema.optional(ModelGraphIdSchema),
  metadata: OptionalUnknownRecord,
})
export type ModelGraphProviderDescriptor = Schema.Schema.Type<
  typeof ModelGraphProviderDescriptorSchema
>

export const ModelGraphSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  providerId: ModelGraphIdSchema,
  graphId: ModelGraphIdSchema,
  generatedAt: Schema.optional(NonEmptyTrimmedString),
  models: Schema.Array(ModelIdentitySchema),
  accessProviders: Schema.Array(ModelAccessProviderIdentitySchema),
  routes: Schema.Array(NormalizedModelRouteSchema),
  metadata: OptionalUnknownRecord,
})
export type ModelGraphSnapshot = Schema.Schema.Type<
  typeof ModelGraphSnapshotSchema
>

export const decodeModelGraphContributions = Schema.decodeUnknownSync(
  ModelGraphContributionsSchema,
)

export const decodeModelGraphSnapshot = Schema.decodeUnknownSync(
  ModelGraphSnapshotSchema,
)

export const decodeModelRouteRef = Schema.decodeUnknownSync(ModelRouteRefSchema)
