import { ContextIdentityOwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { Schema } from "effect"

export const ADMITTED_INTERACTION_ADDRESSING_SCHEMA_VERSION =
  "admitted-interaction-addressing.v1" as const
export const PERSON_ADDRESSED_BLOCKER_SCHEMA_VERSION =
  "person-addressed-blocker.v1" as const

const ReferenceSchema = Schema.Trim.check(Schema.isMinLength(1))
const AddresseePrincipalSetSchema = Schema.Array(
  ContextIdentityOwnerPrincipalRefSchema,
).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(16),
  Schema.makeFilter((principals) =>
    new Set(principals.map((principal) => principal.contextIdentityId)).size ===
    principals.length
      ? undefined
      : "Interaction addressees must be distinct person principals.",
  ),
)

export const InteractionAddresseeProposalSchema = Schema.Struct({
  kind: Schema.Literal("person"),
  principals: AddresseePrincipalSetSchema,
})

export const AdmittedInteractionAddressingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ADMITTED_INTERACTION_ADDRESSING_SCHEMA_VERSION),
  kind: Schema.Literal("person"),
  addressees: Schema.Array(
    Schema.Struct({
      principal: ContextIdentityOwnerPrincipalRefSchema,
      membershipId: Schema.NullOr(ReferenceSchema),
      membershipRevision: Schema.NullOr(
        Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
      ),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
  bodyDisclosure: Schema.Literal("addressee_only"),
  admittedAt: ReferenceSchema,
}).check(
  Schema.makeFilter((addressing) =>
    new Set(
      addressing.addressees.map(
        (addressee) => addressee.principal.contextIdentityId,
      ),
    ).size === addressing.addressees.length
      ? undefined
      : "Admitted interaction addressees must be distinct.",
  ),
)

export type InteractionAddresseeProposal = Schema.Schema.Type<
  typeof InteractionAddresseeProposalSchema
>
export type AdmittedInteractionAddressing = Schema.Codec.Encoded<
  typeof AdmittedInteractionAddressingSchema
>

export const InteractionRequestProposalSchema = Schema.Struct({
  personId: ReferenceSchema,
  id: ReferenceSchema,
  kind: ReferenceSchema,
  status: Schema.Literal("pending"),
  payload: Schema.Record(Schema.String, Schema.Unknown),
  response: Schema.Null,
  createdAt: ReferenceSchema,
  updatedAt: ReferenceSchema,
})

export const PersonAddressedInteractionRecordSchema = Schema.Struct({
  addressing: AdmittedInteractionAddressingSchema,
  personId: ReferenceSchema,
  spaceId: ReferenceSchema,
  id: ReferenceSchema,
  rootId: ReferenceSchema,
  taskId: ReferenceSchema,
  attemptId: Schema.NullOr(ReferenceSchema),
  kind: ReferenceSchema,
  status: Schema.Literals(["pending", "resolved", "expired"]),
  payload: Schema.Record(Schema.String, Schema.Unknown),
  response: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  createdAt: ReferenceSchema,
  updatedAt: ReferenceSchema,
})

export const PersonalAttentionRecordFamilySchema = Schema.Literals([
  "interaction",
  "approval",
  "question",
])
export type PersonalAttentionRecordFamily = Schema.Schema.Type<
  typeof PersonalAttentionRecordFamilySchema
>

export const PersonalAttentionSurfaceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("main"),
    surfaceRef: ReferenceSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("paired_weak_client"),
    surfaceRef: ReferenceSchema,
    pairingRef: ReferenceSchema,
  }),
])
export type PersonalAttentionSurface = Schema.Schema.Type<
  typeof PersonalAttentionSurfaceSchema
>

export const PersonAddressedBlockerStateSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PERSON_ADDRESSED_BLOCKER_SCHEMA_VERSION),
  interactionId: ReferenceSchema,
  taskId: ReferenceSchema,
  rootId: ReferenceSchema,
  recordFamily: PersonalAttentionRecordFamilySchema,
  addressees: Schema.Array(ContextIdentityOwnerPrincipalRefSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(16),
  ),
  status: Schema.Literals(["pending", "cleared"]),
  admittedAt: ReferenceSchema,
})

export type PersonAddressedBlockerState = Schema.Schema.Type<
  typeof PersonAddressedBlockerStateSchema
>
