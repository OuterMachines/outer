import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import {
  SignedFleetComputerLocalSessionSchema,
  SignedManagedWorkloadCredentialSchema,
} from "@outer/gate/contracts/fleet-authority"
import { GatewayApiOperationIdSchema } from "@outer/gate/contracts/gateway-api-operations"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { Schema } from "effect"

export const CLIENT_CONNECTION_SCHEMA_VERSION =
  "outer.client-connection.v1" as const
export const API_INVENTORY_SCHEMA_VERSION = "outer.api-inventory.v1" as const

export const API_CLIENT_PROTOCOL_VERSION = "outer.api-client.v1"
export const API_CLIENT_MAX_INPUT_BYTES = 1_048_576
export const API_CLIENT_MAX_RESPONSE_BYTES = 16_777_216
export const API_CLIENT_MAX_CREDENTIAL_BYTES = 262_144

export const ApiCorrelationIdSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
)
export const ApiConnectionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(CLIENT_CONNECTION_SCHEMA_VERSION),
  gatewayUrl: Schema.NonEmptyString,
  gatewayContext: ContextIdentityRefSchema,
  minimumLocationGeneration: Schema.Int.check(Schema.isGreaterThan(0)),
  entryComputer: ComputerIdentityRefSchema,
  credentialFile: Schema.NonEmptyString,
  broker: Schema.optional(
    Schema.Struct({
      proxyUrl: Schema.NonEmptyString,
      apiSocket: Schema.optional(Schema.NonEmptyString),
      certificateAuthorityFile: Schema.NonEmptyString,
      certificateAuthorityFingerprint: Schema.NonEmptyString,
      attemptId: Schema.NonEmptyString,
      grantDigest: Schema.String.check(
        Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
      ),
    }),
  ),
})
export type ApiConnection = Schema.Schema.Type<typeof ApiConnectionSchema>

const CredentialAudience = {
  gatewayUrl: Schema.NonEmptyString,
  gatewayContext: ContextIdentityRefSchema,
  entryComputer: ComputerIdentityRefSchema,
}
export const ApiCredentialSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("managed_workload_handle"),
    taskId: Schema.NonEmptyString,
    ...CredentialAudience,
    attemptId: Schema.NonEmptyString,
    grantDigest: Schema.String.check(
      Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
    ),
    expiresAt: SpaceTimestampSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("computer_local_owner_session"),
    ...CredentialAudience,
    token: Schema.NonEmptyString,
    userId: Schema.NonEmptyString,
    expiresAt: Schema.NullOr(SpaceTimestampSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("fleet_device"),
    ...CredentialAudience,
    token: Schema.NonEmptyString,
    session: SignedFleetComputerLocalSessionSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("managed_workload"),
    ...CredentialAudience,
    credential: SignedManagedWorkloadCredentialSchema,
    operationIds: Schema.Array(GatewayApiOperationIdSchema).check(
      Schema.isMinLength(1),
      Schema.makeFilter((ids) => new Set(ids).size === ids.length),
    ),
  }),
])
export type ApiCredential = Schema.Schema.Type<typeof ApiCredentialSchema>

export const ApiInputSchema = Schema.Struct({
  path: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  query: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  body: Schema.optionalKey(Schema.Json),
})
export type ApiInput = Schema.Schema.Type<typeof ApiInputSchema>

export const ApiParameterSchema = Schema.Struct({
  name: Schema.String,
  in: Schema.Literals(["path", "query", "header"]),
  required: Schema.Boolean,
  schema: Schema.Record(Schema.String, Schema.Json),
})
export const ApiOperationMetadataSchema = Schema.Struct({
  operationId: Schema.String,
  method: Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: Schema.String,
  parameters: Schema.Array(ApiParameterSchema),
  requestRequired: Schema.Boolean,
  requestMediaType: Schema.NullOr(Schema.String),
  requestSchema: Schema.NullOr(Schema.Record(Schema.String, Schema.Json)),
  responses: Schema.Record(Schema.String, Schema.Json),
})
export type ApiOperationMetadata = Schema.Schema.Type<
  typeof ApiOperationMetadataSchema
>
export const ApiInventorySchema = Schema.Struct({
  schemaVersion: Schema.Literal(API_INVENTORY_SCHEMA_VERSION),
  operations: Schema.Array(ApiOperationMetadataSchema),
  components: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, Schema.Json),
  ),
})
export type ApiInventory = Schema.Schema.Type<typeof ApiInventorySchema>
