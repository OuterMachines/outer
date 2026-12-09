import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import {
  SpaceLawFrontierCommitmentSchema,
  SpaceRecoveryAuthorityRefSchema,
  SpaceMembershipSchema,
} from "@outer/gate/contracts/space"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { TaskIdSchema } from "@outer/gate/contracts/task-tree"
import { Schema } from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

export const CONTEXT_TASK_PROVISION_SCHEMA_VERSION = "context-task-provision.v1"

function ownerOrMemberActor(declaration: {
  readonly owner: { readonly contextIdentityId: string }
  readonly actor: { readonly kind: string; readonly contextIdentityId: string }
  readonly spaceId: string
  readonly membership: {
    readonly status: string
    readonly principal: unknown
    readonly space: { readonly spaceId: string }
  } | null
}) {
  return declaration.membership === null
    ? declaration.owner.contextIdentityId ===
        declaration.actor.contextIdentityId
    : declaration.owner.contextIdentityId !==
        declaration.actor.contextIdentityId &&
        declaration.membership.status === "active" &&
        canonicalJson(declaration.membership.principal) ===
          canonicalJson(declaration.actor) &&
        declaration.membership.space.spaceId === declaration.spaceId
}

const TaskContextTaskProvisionDeclarationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(CONTEXT_TASK_PROVISION_SCHEMA_VERSION),
  owner: ContextIdentityRefSchema,
  actor: ContextIdentityRefSchema,
  rootId: TaskIdSchema,
  taskId: TaskIdSchema,
  spaceId: GatewayNonEmptyStringSchema,
  admissionFingerprint: GatewayContentAddressSchema,
  taskTenancyDigest: GatewayContentAddressSchema,
  membership: Schema.NullOr(SpaceMembershipSchema),
  lawFrontier: SpaceLawFrontierCommitmentSchema,
  recoveryAuthority: SpaceRecoveryAuthorityRefSchema,
  consequenceClass: Schema.Literals([
    "reversible",
    "consequential",
    "irreversible",
  ]),
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((declaration) =>
    ownerOrMemberActor(declaration) &&
    declaration.lawFrontier.space.spaceId === declaration.spaceId &&
    declaration.recoveryAuthority.space.spaceId === declaration.spaceId &&
    declaration.recoveryAuthority.lawFrontierCommitmentDigest ===
      declaration.lawFrontier.commitmentDigest &&
    declaration.expiresAt > declaration.issuedAt
      ? undefined
      : "A Context Task provision must bind its owner acting, or a member acting under an active membership, and bounded exact law.",
  ),
)

export const ContextTaskProvisionDeclarationSchema =
  TaskContextTaskProvisionDeclarationSchema

export const ContextTaskProvisionSchema = Schema.Struct({
  declaration: ContextTaskProvisionDeclarationSchema,
  witnessDigest: GatewayContentAddressSchema,
})

export type ContextTaskProvision = Schema.Schema.Type<
  typeof ContextTaskProvisionSchema
>
