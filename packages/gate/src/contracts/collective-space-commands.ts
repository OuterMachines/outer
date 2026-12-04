import { Schema } from "effect"
import { CollectiveContextRefSchema } from "@outer/gate/contracts/collective-context"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import {
  SpaceRulesPlacesSchema,
  SpaceRulesSchema,
} from "@outer/gate/contracts/space-rules"
import { SIGNED_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"

export const COLLECTIVE_SPACE_INSTANTIATION_RESULT_SCHEMA_VERSION =
  "collective-space-instantiation-result.v1" as const
export const COLLECTIVE_SPACE_INSTANTIATION_SCHEMA_VERSION =
  "collective-space-instantiation.v1" as const
const Digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u))

export const CollectiveSpaceInitialRuntimeSchema = Schema.Struct({
  places: Schema.optionalKey(SpaceRulesPlacesSchema),
})
export type CollectiveSpaceInitialRuntime = Schema.Schema.Type<
  typeof CollectiveSpaceInitialRuntimeSchema
>
export const CollectiveSpaceInstantiationCommandSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_SPACE_INSTANTIATION_SCHEMA_VERSION),
  commandId: Schema.NonEmptyString,
  actor: ContextIdentityRefSchema,
  owner: CollectiveContextRefSchema,
  spaceSlug: Schema.NonEmptyString,
  displayName: Schema.NonEmptyString,
  initialRuntime: Schema.optionalKey(CollectiveSpaceInitialRuntimeSchema),
})
export type CollectiveSpaceInstantiationCommand = Schema.Schema.Type<
  typeof CollectiveSpaceInstantiationCommandSchema
>
export const CollectiveSpaceInstantiationResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    COLLECTIVE_SPACE_INSTANTIATION_RESULT_SCHEMA_VERSION,
  ),
  owner: CollectiveContextRefSchema,
  spaceId: Schema.NonEmptyString,
  spaceSlug: Schema.NonEmptyString,
  rulesDigest: Digest,
})
export const CollectiveSpaceCreationDecisionSchema = Schema.Struct({
  command: CollectiveSpaceInstantiationCommandSchema,
  commandDigest: Digest,
  rules: SpaceRulesSchema,
  result: CollectiveSpaceInstantiationResultSchema,
  issuedAt: Schema.NonEmptyString,
})
export type CollectiveSpaceCreationDecision = Schema.Schema.Type<
  typeof CollectiveSpaceCreationDecisionSchema
>
export const CollectiveSpaceCreationSchema = Schema.Struct({
  ...CollectiveSpaceCreationDecisionSchema.fields,
  signature: Schema.Struct({
    keyId: Schema.NonEmptyString,
    signatureMultibase: Schema.NonEmptyString,
  }),
}).annotate(SIGNED_CONTRACT_BODY)
export type CollectiveSpaceCreation = Schema.Schema.Type<
  typeof CollectiveSpaceCreationSchema
>
export const CollectiveSpaceConfigurationProofSchema = Schema.Struct({
  spaceId: Schema.NonEmptyString,
  spaceSlug: Schema.NonEmptyString,
  rules: SpaceRulesSchema,
  rulesDigest: Digest,
  creation: CollectiveSpaceCreationSchema,
})
export type CollectiveSpaceConfigurationProof = Schema.Schema.Type<
  typeof CollectiveSpaceConfigurationProofSchema
>
export const CollectiveSpaceInputSchema = Schema.Struct({
  commandId: CollectiveSpaceInstantiationCommandSchema.fields.commandId,
  owner: CollectiveSpaceInstantiationCommandSchema.fields.owner,
  spaceSlug: CollectiveSpaceInstantiationCommandSchema.fields.spaceSlug,
  displayName: CollectiveSpaceInstantiationCommandSchema.fields.displayName,
})
export const CollectiveSpaceScopeInputSchema = Schema.Struct({
  owner: CollectiveSpaceInputSchema.fields.owner,
  spaceSlug: CollectiveSpaceInputSchema.fields.spaceSlug,
})
