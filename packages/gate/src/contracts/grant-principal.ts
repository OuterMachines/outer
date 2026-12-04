import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { OuterAddressSchema } from "@outer/gate/contracts/addresses"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { Schema } from "effect"

export const GRANT_PRINCIPAL_RESOLUTION_SCHEMA_VERSION =
  "grant-principal-resolution.v1" as const

const GrantPrincipalNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)
const GrantPrincipalLocationGenerationSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)

export const StableContextGrantPrincipalSchema = ContextIdentityRefSchema
const GrantPrincipalCollectiveContextIdSchema =
  GrantPrincipalNonEmptyStringSchema
const GrantPrincipalGroupIdSchema = GrantPrincipalNonEmptyStringSchema

export const StableGroupGrantPrincipalSchema = Schema.Struct({
  kind: Schema.Literal("group"),
  collectiveContextId: GrantPrincipalCollectiveContextIdSchema,
  groupId: GrantPrincipalGroupIdSchema,
})
export type StableGroupGrantPrincipal = Schema.Codec.Encoded<
  typeof StableGroupGrantPrincipalSchema
>
export const AttemptAsContextGrantPrincipalSchema = Schema.Struct({
  kind: Schema.Literal("attempt_as_context"),
  context: ContextIdentityRefSchema,
})
export type AttemptAsContextGrantPrincipal = Schema.Codec.Encoded<
  typeof AttemptAsContextGrantPrincipalSchema
>
const GrantPrincipalRoleIdSchema = GrantPrincipalNonEmptyStringSchema

export const AuthorityRoleGrantPrincipalSchema = Schema.Struct({
  kind: Schema.Literal("authority_role"),
  ownerPrincipal: OwnerPrincipalRefSchema,
  roleId: GrantPrincipalRoleIdSchema,
})
export type AuthorityRoleGrantPrincipal = Schema.Codec.Encoded<
  typeof AuthorityRoleGrantPrincipalSchema
>

export const StableGrantPrincipalSchema = Schema.Union([
  StableContextGrantPrincipalSchema,
  StableGroupGrantPrincipalSchema,
  AttemptAsContextGrantPrincipalSchema,
  AuthorityRoleGrantPrincipalSchema,
])

const GrantPrincipalLocalAuthBindingRefSchema =
  GrantPrincipalNonEmptyStringSchema
const GrantPrincipalLocationBindingIdSchema = GrantPrincipalNonEmptyStringSchema

export const GrantPrincipalLocalBindingSchema = Schema.Struct({
  kind: Schema.Literal("local"),
  locationBindingId: GrantPrincipalLocationBindingIdSchema,
  locationGeneration: GrantPrincipalLocationGenerationSchema,
  homeComputer: ComputerIdentityRefSchema,
  localAuthBindingRef: GrantPrincipalLocalAuthBindingRefSchema,
})
const GrantPrincipalRemoteBindingRefSchema = GrantPrincipalNonEmptyStringSchema
const GrantPrincipalTransportCredentialRefSchema =
  GrantPrincipalNonEmptyStringSchema

export const GrantPrincipalRemoteBindingSchema = Schema.Struct({
  kind: Schema.Literal("remote"),
  locationBindingId: GrantPrincipalLocationBindingIdSchema,
  locationGeneration: GrantPrincipalLocationGenerationSchema,
  remoteBindingRef: GrantPrincipalRemoteBindingRefSchema,
  homeAddress: OuterAddressSchema,
  transportCredentialRef: GrantPrincipalTransportCredentialRefSchema,
})

export const GrantPrincipalBindingSchema = Schema.Union([
  GrantPrincipalLocalBindingSchema,
  GrantPrincipalRemoteBindingSchema,
])
export type GrantPrincipalBinding = Schema.Codec.Encoded<
  typeof GrantPrincipalBindingSchema
>

export const GrantConsequenceClassSchema = Schema.Literals([
  "read",
  "mutate",
  "message_human",
  "move_money",
  "external_commitment",
])
const decodeStablePrincipal = Schema.decodeUnknownSync(
  StableGrantPrincipalSchema,
)
export const decodeStableGrantPrincipal = (value: GatewayUnknownValue) =>
  decodeStablePrincipal(value, { onExcessProperty: "error" })
