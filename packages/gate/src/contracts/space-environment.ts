import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Schema } from "effect"

export const SPACE_ENVIRONMENT_SCHEMA_VERSION = "space-environment.v1" as const

const SpaceEnvironmentNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)
const SpaceEnvironmentRecordJsonSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
export const SpaceEnvironmentAuthorityRequirementSchema = Schema.Struct({
  scope: SpaceEnvironmentNonEmptyStringSchema,
  reason: SpaceEnvironmentNonEmptyStringSchema,
  requiredFor: Schema.Literals([
    "read",
    "local_write",
    "external_write",
    "secret",
    "spend",
    "scheduled_continuation",
    "cross_space",
  ]),
})
export type SpaceEnvironmentAuthorityRequirement = Schema.Schema.Type<
  typeof SpaceEnvironmentAuthorityRequirementSchema
>

export const SpaceEnvironmentEvidencePolicySchema = Schema.Struct({
  indexable: Schema.Boolean,
  durableReceipts: Schema.Boolean,
  visibility: Schema.Literals([
    "private",
    "task",
    "space",
    "shared",
    "administrator",
  ]),
})
export type SpaceEnvironmentEvidencePolicy = Schema.Schema.Type<
  typeof SpaceEnvironmentEvidencePolicySchema
>
const SpaceEnvironmentServiceIdSchema = SpaceEnvironmentNonEmptyStringSchema

export const SpaceEnvironmentServiceDeclarationSchema = Schema.Struct({
  serviceId: SpaceEnvironmentServiceIdSchema,
  kind: Schema.Literals([
    "callable",
    "model_provider",
    "indexer",
    "observer",
    "storage",
    "space_service",
  ]),
  displayName: SpaceEnvironmentNonEmptyStringSchema,
  description: Schema.optional(SpaceEnvironmentNonEmptyStringSchema),
  routeMode: Schema.Literals([
    "answer",
    "inspect",
    "act",
    "ask_user",
    "wait",
    "no_tool",
  ]),
  authority: Schema.Array(SpaceEnvironmentAuthorityRequirementSchema),
  tags: Schema.Array(SpaceEnvironmentNonEmptyStringSchema),
  metadata: Schema.optional(SpaceEnvironmentRecordJsonSchema),
})
export type SpaceEnvironmentServiceDeclaration = Schema.Schema.Type<
  typeof SpaceEnvironmentServiceDeclarationSchema
>
export const SpaceEnvironmentRouteDiagnosticSchema = Schema.Struct({
  code: Schema.Literals(["composition_diagnostic", "space_not_found"]),
  severity: Schema.Literals(["info", "warning", "error"]),
  message: SpaceEnvironmentNonEmptyStringSchema,
})
export type SpaceEnvironmentRouteDiagnostic = Schema.Schema.Type<
  typeof SpaceEnvironmentRouteDiagnosticSchema
>

export const SpaceEnvironmentCallableAvailabilitySchema = Schema.Struct({
  kind: Schema.Literal("service"),
  id: SpaceEnvironmentNonEmptyStringSchema,
  displayName: SpaceEnvironmentNonEmptyStringSchema,
  available: Schema.Boolean,
  source: Schema.Literals(["environment", "projection"]),
  routeMode: Schema.optional(SpaceEnvironmentNonEmptyStringSchema),
  authority: Schema.Array(SpaceEnvironmentAuthorityRequirementSchema),
  tags: Schema.Array(SpaceEnvironmentNonEmptyStringSchema),
})
export type SpaceEnvironmentCallableAvailability = Schema.Schema.Type<
  typeof SpaceEnvironmentCallableAvailabilitySchema
>

export const SpaceEnvironmentPolicySchema = Schema.Struct({
  defaultEvidencePolicy: SpaceEnvironmentEvidencePolicySchema,
  allowedAuthorities: Schema.Array(SpaceEnvironmentNonEmptyStringSchema),
  routeTags: Schema.Array(SpaceEnvironmentNonEmptyStringSchema),
})
export type SpaceEnvironmentPolicy = Schema.Schema.Type<
  typeof SpaceEnvironmentPolicySchema
>
const SpaceEnvironmentSpaceIdSchema = SpaceEnvironmentNonEmptyStringSchema

export const SpaceEnvironmentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_ENVIRONMENT_SCHEMA_VERSION),
  spaceId: SpaceEnvironmentSpaceIdSchema,
  displayName: SpaceEnvironmentNonEmptyStringSchema,
  description: Schema.optional(SpaceEnvironmentNonEmptyStringSchema),
  policies: SpaceEnvironmentPolicySchema,
  services: Schema.Array(SpaceEnvironmentServiceDeclarationSchema),
  metadata: Schema.optional(SpaceEnvironmentRecordJsonSchema),
})
export type SpaceEnvironment = Schema.Schema.Type<typeof SpaceEnvironmentSchema>
const SpaceEnvironmentSpaceSlugSchema = SpaceEnvironmentNonEmptyStringSchema

export const SpaceEnvironmentInspectionResultSchema = Schema.Struct({
  spaceSlug: SpaceEnvironmentSpaceSlugSchema,
  environment: SpaceEnvironmentSchema,
  callables: Schema.Array(SpaceEnvironmentCallableAvailabilitySchema),
  diagnostics: Schema.Array(SpaceEnvironmentRouteDiagnosticSchema),
})
export type SpaceEnvironmentInspectionResult = Schema.Schema.Type<
  typeof SpaceEnvironmentInspectionResultSchema
>

const decodeSpaceEnvironmentStrict = Schema.decodeUnknownSync(
  SpaceEnvironmentSchema,
)
const decodeSpaceEnvironmentEffectStrict = Schema.decodeUnknownEffect(
  SpaceEnvironmentSchema,
)
export const decodeSpaceEnvironment = (value: GatewayUnknownValue) =>
  decodeSpaceEnvironmentStrict(value, { onExcessProperty: "error" })
export const decodeSpaceEnvironmentEffect = (value: GatewayUnknownValue) =>
  decodeSpaceEnvironmentEffectStrict(value, { onExcessProperty: "error" })
export const decodeSpaceEnvironmentInspectionResult = Schema.decodeUnknownSync(
  SpaceEnvironmentInspectionResultSchema,
)
