import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { Schema } from "effect"
import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "./common.js"
import { EvidenceVisibilitySchema } from "#evidence-visibility.js"
import {
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
} from "./owner-principal.js"
import { TaskRefSchema } from "./task-refs.js"
import { PersonalRootRefSchema } from "./space-refs.js"
export { decodeSpaceRef } from "./space-refs.js"
import {
  SPACE_REGISTRATION_SCHEMA_VERSION,
  SpaceRefSchema,
  SpaceRegistrationIdSchema,
  SpaceRegistrationStatusSchema,
  SpaceLawRevisionSchema,
  SpaceRevisionSchema,
  SpaceIdSchema,
  SpaceTimestampSchema,
  FolderSpaceRegistrationSchema,
  FolderRegistrationSourceStampSchema,
} from "./folder-space.js"
export {
  SPACE_REGISTRATION_SCHEMA_VERSION,
  SpaceRefSchema,
  SpaceRegistrationIdSchema,
  SpaceRegistrationStatusSchema,
  SpaceIdSchema,
  FolderSpaceRegistrationSchema,
  FolderRegistrationSourceStampSchema,
} from "./folder-space.js"
export type {
  SpaceRef,
  SpaceId,
  FolderSpaceRegistration,
} from "./folder-space.js"

export const SPACE_MEMBERSHIP_SCHEMA_VERSION = "space-membership.v1" as const
export const SPACE_LAW_FRONTIER_SCHEMA_VERSION =
  "space-law-frontier.v1" as const
export const SPACE_RECOVERY_AUTHORITY_SCHEMA_VERSION =
  "space-recovery-authority.v1" as const
export const SPACE_PROJECTION_SCHEMA_VERSION = "space-projection.v1" as const

export const SPACE_MAX_VISIBILITY_INPUTS = 64

export const SpaceMembershipIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceMembershipId"),
)
export const SpaceRecoveryAuthorityIdSchema = GatewayNonEmptyStringSchema.pipe(
  Schema.brand("SpaceRecoveryAuthorityId"),
)

export const SpaceLawFrontierCommitmentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_LAW_FRONTIER_SCHEMA_VERSION),
  space: SpaceRefSchema,
  lawRevision: SpaceLawRevisionSchema,
  lawDigest: GatewayContentAddressSchema,
  revocationFrontierDigest: GatewayContentAddressSchema,
  commitmentDigest: GatewayContentAddressSchema,
  committedAt: SpaceTimestampSchema,
})
export type SpaceLawFrontierCommitment = Schema.Schema.Type<
  typeof SpaceLawFrontierCommitmentSchema
>

export const SpaceRecoveryAuthorityRefSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_RECOVERY_AUTHORITY_SCHEMA_VERSION),
  recoveryAuthorityId: SpaceRecoveryAuthorityIdSchema,
  space: SpaceRefSchema,
  revision: SpaceRevisionSchema,
  lawFrontierCommitmentDigest: GatewayContentAddressSchema,
  authorityDigest: GatewayContentAddressSchema,
})
export type SpaceRecoveryAuthorityRef = Schema.Schema.Type<
  typeof SpaceRecoveryAuthorityRefSchema
>

export const SpaceRootLifecycleActionSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("delete_root"),
    personalRoot: PersonalRootRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("reparent_root_mount"),
    personalRoot: PersonalRootRefSchema,
    parentMountOwner: OwnerPrincipalRefSchema,
  }),
])
export type SpaceRootLifecycleAction = Schema.Schema.Type<
  typeof SpaceRootLifecycleActionSchema
>

export const SpaceMembershipStatusSchema = Schema.Literals([
  "active",
  "revoked",
])

const SpaceMembershipBaseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_MEMBERSHIP_SCHEMA_VERSION),
  membershipId: SpaceMembershipIdSchema,
  space: SpaceRefSchema,
  principal: ContextIdentityRefSchema,
  revision: SpaceRevisionSchema,
  status: SpaceMembershipStatusSchema,
  createdAt: SpaceTimestampSchema,
  updatedAt: SpaceTimestampSchema,
  revokedAt: Schema.NullOr(SpaceTimestampSchema),
})

export const SpaceMembershipSchema = SpaceMembershipBaseSchema.check(
  Schema.makeFilter((membership) => {
    if (membership.updatedAt < membership.createdAt) {
      return "Space membership update cannot precede creation."
    }
    if ((membership.status === "revoked") !== (membership.revokedAt !== null)) {
      return "Revoked space membership requires exactly one revocation instant."
    }
    if (
      membership.revokedAt !== null &&
      membership.revokedAt < membership.createdAt
    ) {
      return "Space membership revocation cannot precede creation."
    }
    return undefined
  }),
)
export type SpaceMembership = Schema.Schema.Type<typeof SpaceMembershipSchema>

export const SpaceRoutingDecisionSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("addressed_space"),
    space: SpaceRefSchema,
    authenticatedAddress: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("addressed_root"),
    rootRef: TaskRefSchema,
    space: SpaceRefSchema,
    authenticatedAddress: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    reason: GatewayNonEmptyStringSchema,
  }),
])
export type SpaceRoutingDecision = Schema.Schema.Type<
  typeof SpaceRoutingDecisionSchema
>

export const SpaceVisibilityIntersectionSchema = Schema.Struct({
  inputs: Schema.NonEmptyArray(EvidenceVisibilitySchema).check(
    Schema.isMaxLength(SPACE_MAX_VISIBILITY_INPUTS),
  ),
  result: EvidenceVisibilitySchema,
})

const visibilityRank = {
  private: 0,
  task: 1,
  space: 2,
  shared: 3,
  administrator: 4,
} as const

export function spaceVisibilityIntersection(
  inputs: ReadonlyArray<keyof typeof visibilityRank>,
) {
  return inputs.reduce<keyof typeof visibilityRank>(
    (current, value) =>
      visibilityRank[value] < visibilityRank[current] ? value : current,
    "administrator",
  )
}

export const SpaceRefusalCodeSchema = Schema.Literals([
  "bare_slug_authority",
  "forged_root",
  "foreign_root",
  "foreign_mount",
  "root_deletion",
  "root_reparent",
  "law_frontier_mismatch",
  "recovery_authority_mismatch",
  "fallback_forbidden",
])
export type SpaceRefusalCode = Schema.Schema.Type<typeof SpaceRefusalCodeSchema>

export const SpaceRefusalSchema = Schema.Struct({
  _tag: Schema.Literal("refused"),
  code: SpaceRefusalCodeSchema,
  message: GatewayNonEmptyStringSchema,
})
export type SpaceRefusal = Schema.Schema.Type<typeof SpaceRefusalSchema>

function refusal(code: SpaceRefusalCode, message: string): SpaceRefusal {
  return { _tag: "refused", code, message }
}

export function evaluateSpaceRootLifecycleAction(
  action: SpaceRootLifecycleAction,
): SpaceRefusal {
  if (action.kind === "delete_root") {
    return refusal(
      "root_deletion",
      "A personal root Space and its root mount are undeletable.",
    )
  }
  return refusal(
    ownerPrincipalRefsEqual(
      action.personalRoot.treeOwner,
      action.parentMountOwner,
    )
      ? "root_reparent"
      : "foreign_mount",
    "A personal root mount cannot be reparented.",
  )
}

export const CurrentSpaceProjectionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_PROJECTION_SCHEMA_VERSION),
  kind: Schema.Literal("current"),
  space: SpaceRefSchema,
  policyRevision: SpaceRevisionSchema,
  activeMembershipCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  activeRegistrationCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  projectedAt: SpaceTimestampSchema,
})

const strictOptions = { onExcessProperty: "error" } as const

export const decodeSpaceMembership = Schema.decodeUnknownSync(
  SpaceMembershipSchema,
  strictOptions,
)
export const decodeSpaceLawFrontierCommitment = Schema.decodeUnknownSync(
  SpaceLawFrontierCommitmentSchema,
  strictOptions,
)
export const decodeSpaceRecoveryAuthorityRef = Schema.decodeUnknownSync(
  SpaceRecoveryAuthorityRefSchema,
  strictOptions,
)
export const decodeSpaceRootLifecycleAction = Schema.decodeUnknownSync(
  SpaceRootLifecycleActionSchema,
  strictOptions,
)
export const decodeSpaceRegistration = Schema.decodeUnknownSync(
  FolderSpaceRegistrationSchema,
  strictOptions,
)
export const decodeSpaceRoutingDecision = Schema.decodeUnknownSync(
  SpaceRoutingDecisionSchema,
  strictOptions,
)
export const decodeCurrentSpaceProjection = Schema.decodeUnknownSync(
  CurrentSpaceProjectionSchema,
  strictOptions,
)
