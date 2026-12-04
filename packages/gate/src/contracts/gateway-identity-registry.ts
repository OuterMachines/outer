import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type {
  ContextMemberRecord,
  ContextMemberView,
  ContextPublicKey,
} from "@outer/gate/contracts/context-identity"
import { Effect, Schema } from "effect"

const RegistrySha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
const RegistrySignatureMultibaseSchema = Schema.String.check(
  Schema.isPattern(/^u[A-Za-z0-9_-]+$/),
)
const GatewayIdentityRegistryKeyIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)

export const GatewayRegistryDetachedSignatureSchema = Schema.Struct({
  algorithm: Schema.Literal("Ed25519"),
  keyId: GatewayIdentityRegistryKeyIdSchema,
  signedPayloadSha256: RegistrySha256Schema,
  signatureMultibase: RegistrySignatureMultibaseSchema,
})
export type GatewayRegistryDetachedSignature = Schema.Codec.Encoded<
  typeof GatewayRegistryDetachedSignatureSchema
>

export type GatewayRegistrySignatureVerificationInput = {
  readonly purpose: "context_claim"
  readonly publicKey: ContextPublicKey
  readonly payload: string
  readonly signature: GatewayRegistryDetachedSignature
}

export type GatewayRegistryCryptographicVerifier = {
  readonly memberView: (identity: {
    readonly contextIdentityId: string
    readonly members: ReadonlyArray<ContextMemberRecord>
  }) => Effect.Effect<ContextMemberView, GatewayUnknownValue>
  readonly verifySignature: (
    input: GatewayRegistrySignatureVerificationInput,
  ) => Effect.Effect<boolean, GatewayUnknownValue>
}
