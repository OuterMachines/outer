import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { ExecutionCredentialGrantIdSchema } from "@outer/gate/contracts/execution-host"
import { Schema } from "effect"

export const EXECUTION_CREDENTIAL_SCHEMA_VERSION =
  "execution-credential.v1" as const

const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0))
const TimestampSchema = GatewayNonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const milliseconds = Date.parse(value)
    return Number.isNaN(milliseconds) ||
      new Date(milliseconds).toISOString() !== value
      ? "Expected a canonical UTC ISO timestamp."
      : undefined
  }),
)
const Sha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const HttpMethodSchema = Schema.String.check(
  Schema.isPattern(/^[A-Z][A-Z0-9-]{0,31}$/u),
)
const AbsolutePathSchema = Schema.String.check(
  Schema.isPattern(/^\/(?:[^\0?#]*)$/u),
)

export const ExecutionCredentialRefIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("ExecutionCredentialRefId"),
)
export const ExecutionCredentialVersionIdSchema =
  GatewayNonEmptyStringSchema.pipe(Schema.brand("ExecutionCredentialVersionId"))
export const ExecutionCredentialSlotIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("ExecutionCredentialSlotId"),
)
export const ExecutionCredentialCommandIdSchema =
  GatewayNonEmptyStringSchema.pipe(Schema.brand("ExecutionCredentialCommandId"))
export const ExecutionCredentialPersonIdSchema =
  GatewayNonEmptyStringSchema.pipe(Schema.brand("ExecutionCredentialPersonId"))
export const ExecutionCredentialSpaceIdSchema =
  GatewayNonEmptyStringSchema.pipe(Schema.brand("ExecutionCredentialSpaceId"))
export const ExecutionCredentialTaskIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("ExecutionCredentialTaskId"),
)
export const ExecutionCredentialAttemptIdSchema =
  GatewayNonEmptyStringSchema.pipe(Schema.brand("ExecutionCredentialAttemptId"))
export const ExecutionCredentialCellIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("ExecutionCredentialCellId"),
)
export const ExecutionCredentialDestinationIdSchema =
  GatewayNonEmptyStringSchema.pipe(
    Schema.brand("ExecutionCredentialDestinationId"),
  )
export const ExecutionCredentialHostOperationIdSchema =
  GatewayNonEmptyStringSchema.pipe(
    Schema.brand("ExecutionCredentialHostOperationId"),
  )
export const ExecutionCredentialProviderIdSchema =
  GatewayNonEmptyStringSchema.pipe(
    Schema.brand("ExecutionCredentialProviderId"),
  )

export const ExecutionCredentialRefSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_CREDENTIAL_SCHEMA_VERSION),
  kind: Schema.Literal("credential_ref"),
  credentialRefId: ExecutionCredentialRefIdSchema,
  credentialVersionId: ExecutionCredentialVersionIdSchema,
  providerId: ExecutionCredentialProviderIdSchema,
  versionFingerprint: Sha256Schema,
  bearer: Schema.Literal(false),
  resolution: Schema.Literal("host_only"),
})
export type ExecutionCredentialRef = Schema.Schema.Type<
  typeof ExecutionCredentialRefSchema
>

export const ExecutionProviderAuthProfileSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_CREDENTIAL_SCHEMA_VERSION),
  providerId: ExecutionCredentialProviderIdSchema,
  connected: Schema.Boolean,
  credentialType: Schema.NullOr(Schema.Literals(["api_key", "oauth"])),
  credentialRef: Schema.NullOr(ExecutionCredentialRefSchema),
  updatedAt: Schema.NullOr(TimestampSchema),
}).check(
  Schema.makeFilter((profile) => {
    if (profile.connected && profile.credentialRef === null) {
      return "A connected provider profile must expose a non-bearer credential reference."
    }
    if (!profile.connected && profile.credentialRef !== null) {
      return "A disconnected provider profile cannot expose a credential reference."
    }
    if (
      profile.credentialRef !== null &&
      profile.credentialRef.providerId !== profile.providerId
    ) {
      return "A provider profile credential reference must retain provider identity."
    }
    return undefined
  }),
)
export type ExecutionProviderAuthProfile = Schema.Schema.Type<
  typeof ExecutionProviderAuthProfileSchema
>

export const ExecutionCredentialSlotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_CREDENTIAL_SCHEMA_VERSION),
  slotId: ExecutionCredentialSlotIdSchema,
  placeholder: Schema.String.check(
    Schema.isPattern(/^\{\{OUTER_CREDENTIAL_SLOT:[A-Za-z0-9._:-]{1,160}\}\}$/u),
  ),
  publicRef: ExecutionCredentialRefSchema,
  authorizedLocation: Schema.Literals([
    "authorization_header",
    "named_header",
    "query_parameter",
    "request_body_field",
    "request_signature",
    "host_operation_only",
  ]),
})
export type ExecutionCredentialSlot = Schema.Schema.Type<
  typeof ExecutionCredentialSlotSchema
>

export const ExecutionCredentialHttpScopeSchema = Schema.Struct({
  kind: Schema.Literal("http_request"),
  destinationId: ExecutionCredentialDestinationIdSchema,
  scheme: Schema.Literals(["http", "https"]),
  hostname: Schema.String.check(Schema.isMinLength(1), Schema.isLowercased()),
  port: PositiveIntegerSchema.check(Schema.isLessThanOrEqualTo(65_535)),
  method: HttpMethodSchema,
  path: AbsolutePathSchema,
  location: Schema.Literals([
    "authorization_header",
    "named_header",
    "query_parameter",
    "request_body_field",
    "request_signature",
  ]),
  locationName: GatewayNonEmptyStringSchema,
})
export type ExecutionCredentialHttpScope = Schema.Schema.Type<
  typeof ExecutionCredentialHttpScopeSchema
>

export const ExecutionCredentialHostOperationScopeSchema = Schema.Struct({
  kind: Schema.Literal("named_host_operation"),
  hostOperationId: ExecutionCredentialHostOperationIdSchema,
  operation: Schema.Literals([
    "oauth_login",
    "oauth_refresh",
    "provider_call",
    "request_signing",
  ]),
})
export type ExecutionCredentialHostOperationScope = Schema.Schema.Type<
  typeof ExecutionCredentialHostOperationScopeSchema
>

export const ExecutionCredentialScopeSchema = Schema.Union([
  ExecutionCredentialHttpScopeSchema,
  ExecutionCredentialHostOperationScopeSchema,
])
export type ExecutionCredentialScope = Schema.Schema.Type<
  typeof ExecutionCredentialScopeSchema
>

export const ExecutionCredentialHostOperationRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_CREDENTIAL_SCHEMA_VERSION),
  commandId: ExecutionCredentialCommandIdSchema,
  grantId: ExecutionCredentialGrantIdSchema,
  grantFingerprint: Sha256Schema,
  useOrdinal: PositiveIntegerSchema,
  personId: ExecutionCredentialPersonIdSchema,
  spaceId: ExecutionCredentialSpaceIdSchema,
  taskId: ExecutionCredentialTaskIdSchema,
  attemptId: ExecutionCredentialAttemptIdSchema,
  cellId: ExecutionCredentialCellIdSchema,
  credentialVersionId: ExecutionCredentialVersionIdSchema,
  scope: ExecutionCredentialScopeSchema,
  publicArguments: Schema.Record(Schema.String, Schema.String),
})
export type ExecutionCredentialHostOperationRequest = Schema.Schema.Type<
  typeof ExecutionCredentialHostOperationRequestSchema
>

export const ExecutionCredentialHostOperationResultSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(EXECUTION_CREDENTIAL_SCHEMA_VERSION),
    commandId: ExecutionCredentialCommandIdSchema,
    grantId: ExecutionCredentialGrantIdSchema,
    useOrdinal: PositiveIntegerSchema,
    outcome: Schema.Literal("applied"),
    application: Schema.Literals([
      "request_signed",
      "header_injected",
      "query_injected",
      "body_field_injected",
      "oauth_enrolled",
      "oauth_refreshed",
      "provider_call_completed",
    ]),
    responseMetadata: Schema.Record(Schema.String, Schema.String),
    completedAt: TimestampSchema,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(EXECUTION_CREDENTIAL_SCHEMA_VERSION),
    commandId: ExecutionCredentialCommandIdSchema,
    grantId: ExecutionCredentialGrantIdSchema,
    useOrdinal: PositiveIntegerSchema,
    outcome: Schema.Literal("refused"),
    reason: Schema.Literals([
      "unsupported_operation",
      "grant_not_active",
      "scope_mismatch",
      "identity_mismatch",
      "credential_version_mismatch",
      "use_ordinal_mismatch",
      "expired",
      "revoked",
      "exhausted",
      "replay_conflict",
      "host_operation_failed",
    ]),
    completedAt: TimestampSchema,
  }),
])
export type ExecutionCredentialHostOperationResult = Schema.Schema.Type<
  typeof ExecutionCredentialHostOperationResultSchema
>
