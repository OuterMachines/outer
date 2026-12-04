import { Schema } from "effect"
import {
  FleetFactAssuranceKindSchema,
  FleetFactRecordFamilySchema,
} from "@outer/gate/contracts/fleet-fact"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"

export const FLEET_SPACE_REPLICATION_RULE_SCHEMA_VERSION =
  "fleet-space-replication-rule.v1" as const

export const FLEET_SPACE_CREDENTIAL_POLICY_SCHEMA_VERSION =
  "fleet-space-credential-policy.v1" as const

export const FleetSpaceCredentialPolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_SPACE_CREDENTIAL_POLICY_SCHEMA_VERSION),
  hostedAnchor: ComputerIdentityRefSchema,
  requiredDurableCopies: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(16),
  ),
  maximumAttemptLifetimeMillis: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(300_000),
  ),
})
const RuleIdentifierSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[._:-][a-z0-9]+)*$/u),
  Schema.isMaxLength(256),
)

const FleetSpaceReplicationRuleFields = {
  schemaVersion: Schema.Literal(FLEET_SPACE_REPLICATION_RULE_SCHEMA_VERSION),
  ruleId: RuleIdentifierSchema,
  subject: Schema.Struct({
    owner: OwnerPrincipalRefSchema,
    computer: ComputerIdentityRefSchema,
  }),
  recordFamily: Schema.suspend(() => FleetFactRecordFamilySchema),
  recordSchemaVersion: RuleIdentifierSchema,
  actions: Schema.Array(Schema.Literals(["author", "read"])).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(2),
    Schema.makeFilter((actions) =>
      actions.every((action, index) => {
        const previous = actions[index - 1]
        return previous === undefined || previous < action
      })
        ? undefined
        : "Fleet replication actions must be unique and lexically ordered.",
    ),
  ),
  assurance: Schema.suspend(() => FleetFactAssuranceKindSchema),
  retention: Schema.Struct({
    class: Schema.Literals(["authority_chain", "standard"]),
    requiredDurableCopies: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(16),
    ),
    retainForMillis: Schema.NullOr(
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(1),
        Schema.isLessThanOrEqualTo(31_536_000_000),
      ),
    ),
  }),
  expiresAt: SpaceTimestampSchema,
}
const replicationRuleIssue = (
  rule: Omit<
    Schema.Schema.Type<typeof FleetSpaceReplicationRuleV1Schema>,
    "schemaVersion"
  >,
) => {
  if (
    rule.retention.class === "authority_chain" &&
    rule.retention.retainForMillis !== null
  )
    return "Authority-chain retention cannot be shortened by a replication rule."
  return undefined
}
const FleetSpaceReplicationRuleV1Schema = Schema.Struct(
  FleetSpaceReplicationRuleFields,
)
export const FleetSpaceReplicationRuleSchema =
  FleetSpaceReplicationRuleV1Schema.check(
    Schema.makeFilter(replicationRuleIssue),
  )
export type FleetSpaceReplicationRule = Schema.Schema.Type<
  typeof FleetSpaceReplicationRuleSchema
>
