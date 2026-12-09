import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  ContextIdentityDisplayMetadataSchema,
  ContextIdentityRefSchema,
  contextIdentityIdFromDigest,
} from "@outer/gate/contracts/context-identity"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import { Schema } from "effect"
import { SIGNED_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"

export const COLLECTIVE_CONTEXT_SCHEMA_VERSION =
  "collective-context.v1" as const
export const COLLECTIVE_MEMBERSHIP_SCHEMA_VERSION =
  "collective-membership.v1" as const
export const COLLECTIVE_GROUP_SCHEMA_VERSION = "collective-group.v1" as const
export const COLLECTIVE_INVITE_SCHEMA_VERSION = "collective-invite.v1" as const
export const COLLECTIVE_MANAGEMENT_SCHEMA_VERSION =
  "collective-management.v1" as const
export const COLLECTIVE_PERSON_SIGNATURE_DOMAIN =
  "outer.collective-person.v1" as const
export const COLLECTIVE_GATEWAY_SIGNATURE_DOMAIN =
  "outer.collective-gateway.v1" as const
export const COLLECTIVE_PEOPLE_MAXIMUM = 1_024

const CollectiveNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
export const CollectiveSha256DigestSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[0-9a-f]{64}$/),
)

export const CollectiveContextIdSchema = Schema.String.check(
  Schema.isPattern(/^col_[a-z2-7]{52}$/),
)
export type CollectiveContextId = Schema.Schema.Type<
  typeof CollectiveContextIdSchema
>

export const CollectiveContextRefSchema = Schema.Struct({
  kind: Schema.Literal("collective"),
  collectiveContextId: CollectiveContextIdSchema,
})
export type CollectiveContextRef = Schema.Codec.Encoded<
  typeof CollectiveContextRefSchema
>

export const CollectiveMembershipIdSchema = Schema.String.check(
  Schema.isPattern(/^mem_[a-z0-9][a-z0-9_-]{5,95}$/),
)

export const CollectiveRoleSchema = Schema.Literals(["admin", "member"])
export type CollectiveRole = Schema.Schema.Type<typeof CollectiveRoleSchema>

export const CollectivePersonRecordSchema = Schema.Struct({
  recordId: CollectiveMembershipIdSchema,
  person: ContextIdentityRefSchema,
  role: Schema.NullOr(CollectiveRoleSchema),
  signedAt: SpaceTimestampSchema,
  signer: ContextIdentityRefSchema,
  signerKeyId: CollectiveNonEmptyStringSchema,
  signature: CollectiveNonEmptyStringSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export type CollectivePersonRecord = Schema.Schema.Type<
  typeof CollectivePersonRecordSchema
>
export type UnsignedCollectivePersonRecord = Omit<
  CollectivePersonRecord,
  "signature"
>

export const CollectivePeopleSchema = Schema.Array(
  CollectivePersonRecordSchema,
).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(COLLECTIVE_PEOPLE_MAXIMUM),
  Schema.makeFilter((records) => {
    const founding = records[0]
    if (
      founding === undefined ||
      founding.role !== "admin" ||
      founding.person.contextIdentityId !== founding.signer.contextIdentityId
    )
      return "A collective's people begin with its first admin adding themself."
    return new Set(records.map((record) => record.signature)).size ===
      records.length
      ? undefined
      : "A collective's people name each signed record once."
  }),
)

export function collectivePersonSigningBytes(input: {
  readonly collectiveContextId: string | null
  readonly record: UnsignedCollectivePersonRecord
}): Uint8Array {
  return new TextEncoder().encode(
    canonicalJson({
      domain: COLLECTIVE_PERSON_SIGNATURE_DOMAIN,
      collectiveContextId: input.collectiveContextId,
      record: input.record,
    }),
  )
}

export function unsignedCollectivePersonRecord(
  record: CollectivePersonRecord,
): UnsignedCollectivePersonRecord {
  const { signature: _signature, ...unsigned } = record
  return unsigned
}

export function collectivePersonRecordOrder(
  left: CollectivePersonRecord,
  right: CollectivePersonRecord,
): number {
  if (left.signedAt !== right.signedAt)
    return left.signedAt < right.signedAt ? -1 : 1
  if (left.signature === right.signature) return 0
  return left.signature < right.signature ? -1 : 1
}

export function collectiveContextIdFromDigest(sha256Digest: string): string {
  return `col_${contextIdentityIdFromDigest(sha256Digest).slice(4)}`
}

export const CollectiveGatewayRecordIdSchema = Schema.String.check(
  Schema.isPattern(/^gwr_[a-z0-9][a-z0-9_-]{5,95}$/),
)

export const CollectiveGatewayRecordSchema = Schema.Struct({
  recordId: CollectiveGatewayRecordIdSchema,
  computerId: CollectiveNonEmptyStringSchema,
  enrolled: Schema.Boolean,
  signedAt: SpaceTimestampSchema,
  signer: ContextIdentityRefSchema,
  signerKeyId: CollectiveNonEmptyStringSchema,
  signature: CollectiveNonEmptyStringSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export type CollectiveGatewayRecord = Schema.Schema.Type<
  typeof CollectiveGatewayRecordSchema
>
export type UnsignedCollectiveGatewayRecord = Omit<
  CollectiveGatewayRecord,
  "signature"
>

export function collectiveGatewaySigningBytes(input: {
  readonly collectiveContextId: string
  readonly record: UnsignedCollectiveGatewayRecord
}): Uint8Array {
  return new TextEncoder().encode(
    canonicalJson({
      domain: COLLECTIVE_GATEWAY_SIGNATURE_DOMAIN,
      collectiveContextId: input.collectiveContextId,
      record: input.record,
    }),
  )
}

export function unsignedCollectiveGatewayRecord(
  record: CollectiveGatewayRecord,
): UnsignedCollectiveGatewayRecord {
  const { signature: _signature, ...unsigned } = record
  return unsigned
}

export const CollectiveContextIdentitySchema = Schema.Struct({
  collectiveContextId: CollectiveContextIdSchema,
  people: CollectivePeopleSchema,
})
export type CollectiveContextIdentity = Schema.Codec.Encoded<
  typeof CollectiveContextIdentitySchema
>

export const CollectiveContextStatusSchema = Schema.Literals([
  "active",
  "suspended",
  "revoked",
])

export const CollectiveContextSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_CONTEXT_SCHEMA_VERSION),
  identity: CollectiveContextIdentitySchema,
  display: ContextIdentityDisplayMetadataSchema,
  status: CollectiveContextStatusSchema,
  createdAt: SpaceTimestampSchema,
  updatedAt: SpaceTimestampSchema,
})
export type CollectiveContext = Schema.Codec.Encoded<
  typeof CollectiveContextSchema
>

export const CollectiveMembershipStatusSchema = Schema.Literals([
  "joined",
  "left",
])

export const CollectiveMembershipSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_MEMBERSHIP_SCHEMA_VERSION),
  membershipId: CollectiveMembershipIdSchema,
  collective: CollectiveContextRefSchema,
  memberContext: ContextIdentityRefSchema,
  status: CollectiveMembershipStatusSchema,
  admin: Schema.Boolean,
  joinedAt: CollectiveNonEmptyStringSchema,
  leftAt: Schema.NullOr(CollectiveNonEmptyStringSchema),
}).check(
  Schema.makeFilter((membership) =>
    (membership.status === "left") === (membership.leftAt !== null) &&
    (membership.status === "joined" || !membership.admin)
      ? undefined
      : "A collective membership is joined or left, and only a joined member is an admin.",
  ),
)
export type CollectiveMembership = Schema.Codec.Encoded<
  typeof CollectiveMembershipSchema
>

export const CollectiveInviteSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_INVITE_SCHEMA_VERSION),
  inviteId: CollectiveMembershipIdSchema,
  collective: CollectiveContextRefSchema,
  invitee: ContextIdentityRefSchema,
  inviter: ContextIdentityRefSchema,
  invitedAt: CollectiveNonEmptyStringSchema,
  issuedEntryId: CollectiveNonEmptyStringSchema,
})
export type CollectiveInvite = Schema.Codec.Encoded<
  typeof CollectiveInviteSchema
>

export const CollectiveGroupIdSchema = Schema.String.check(
  Schema.isPattern(/^grp_[a-z0-9][a-z0-9_-]{5,95}$/),
)
export const CollectiveGroupPrincipalSchema = Schema.Struct({
  kind: Schema.Literal("group"),
  collectiveContextId: CollectiveContextIdSchema,
  groupId: CollectiveGroupIdSchema,
})
export type CollectiveGroupPrincipal = Schema.Codec.Encoded<
  typeof CollectiveGroupPrincipalSchema
>

export const CollectiveGroupSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_GROUP_SCHEMA_VERSION),
  groupId: CollectiveGroupIdSchema,
  collective: CollectiveContextRefSchema,
  displayName: CollectiveNonEmptyStringSchema,
  status: Schema.Literals(["active", "suspended", "revoked"]),
  createdAt: CollectiveNonEmptyStringSchema,
  updatedAt: CollectiveNonEmptyStringSchema,
})
export type CollectiveGroup = Schema.Codec.Encoded<typeof CollectiveGroupSchema>

export const CollectiveGroupMemberSchema = Schema.Struct({
  groupId: CollectiveGroupIdSchema,
  membershipId: CollectiveMembershipIdSchema,
  status: Schema.Literals(["offered", "active", "declined", "revoked"]),
  offeredAt: CollectiveNonEmptyStringSchema,
  acceptedAt: Schema.NullOr(CollectiveNonEmptyStringSchema),
  endedAt: Schema.NullOr(CollectiveNonEmptyStringSchema),
}).check(
  Schema.makeFilter((member) => {
    if (
      member.status === "offered" &&
      (member.acceptedAt !== null || member.endedAt !== null)
    ) {
      return "An offered group edge cannot already be accepted or ended."
    }
    if (
      member.status === "active" &&
      (member.acceptedAt === null || member.endedAt !== null)
    ) {
      return "An active group edge requires acceptance and cannot be ended."
    }
    return ["declined", "revoked"].includes(member.status) &&
      member.endedAt === null
      ? "A terminal group edge requires endedAt."
      : undefined
  }),
)
export type CollectiveGroupMember = Schema.Codec.Encoded<
  typeof CollectiveGroupMemberSchema
>
const CollectiveContextCommandIdSchema = CollectiveNonEmptyStringSchema

export const CollectiveCreateInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_MANAGEMENT_SCHEMA_VERSION),
  commandId: CollectiveContextCommandIdSchema,
  display: ContextIdentityDisplayMetadataSchema,
})

export const CollectiveInviteInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_MANAGEMENT_SCHEMA_VERSION),
  commandId: CollectiveContextCommandIdSchema,
  invitee: ContextIdentityRefSchema,
})

export const CollectiveInviteAnswerInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_MANAGEMENT_SCHEMA_VERSION),
  commandId: CollectiveContextCommandIdSchema,
  answer: Schema.Literals(["accepted", "declined"]),
})

export const CollectiveMemberCommandInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_MANAGEMENT_SCHEMA_VERSION),
  commandId: CollectiveContextCommandIdSchema,
})

export const CollectiveAdminInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_MANAGEMENT_SCHEMA_VERSION),
  commandId: CollectiveContextCommandIdSchema,
  admin: Schema.Boolean,
})

export const CollectiveCommandResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_MANAGEMENT_SCHEMA_VERSION),
  collective: CollectiveContextRefSchema,
  entryIds: Schema.NonEmptyArray(CollectiveNonEmptyStringSchema),
})
export type CollectiveCommandResult = Schema.Codec.Encoded<
  typeof CollectiveCommandResultSchema
>

export const CollectiveGatewayInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_MANAGEMENT_SCHEMA_VERSION),
  commandId: CollectiveContextCommandIdSchema,
  enrolled: Schema.Boolean,
})

export const CollectiveGatewayViewSchema = Schema.Struct({
  computerId: CollectiveNonEmptyStringSchema,
  owned: Schema.Boolean,
  awaiting: Schema.NullOr(Schema.Literals(["admin", "gateway"])),
})
export type CollectiveGatewayView = Schema.Codec.Encoded<
  typeof CollectiveGatewayViewSchema
>

export const CollectiveViewSchema = Schema.Struct({
  collective: CollectiveContextRefSchema,
  display: ContextIdentityDisplayMetadataSchema,
  members: Schema.Array(CollectiveMembershipSchema),
  invites: Schema.Array(CollectiveInviteSchema),
  gateways: Schema.Array(CollectiveGatewayViewSchema),
  policyText: Schema.optional(Schema.NullOr(Schema.String)).annotate({
    description:
      "The collective's organization policy as JSON, for its admins only.",
  }),
})
export type CollectiveView = Schema.Codec.Encoded<typeof CollectiveViewSchema>

export const CollectiveInvitationSchema = Schema.Struct({
  invite: CollectiveInviteSchema,
  display: ContextIdentityDisplayMetadataSchema,
})

export const CollectiveManagementSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COLLECTIVE_MANAGEMENT_SCHEMA_VERSION),
  currentContextIdentityId: ContextIdentityRefSchema.fields.contextIdentityId,
  collectives: Schema.Array(CollectiveViewSchema),
  invitations: Schema.Array(CollectiveInvitationSchema),
})
export type CollectiveManagementSnapshot = Schema.Codec.Encoded<
  typeof CollectiveManagementSnapshotSchema
>

const versionedDecoder = <
  S extends Schema.Decoder<GatewayUnknownValue>,
>(input: {
  readonly schema: S
  readonly schemaName: string
  readonly supportedVersion: string
}) => decodeUnknownSyncWithVersionGuard(input)

export const decodeCollectiveContext = versionedDecoder({
  schema: CollectiveContextSchema,
  schemaName: "CollectiveContext",
  supportedVersion: COLLECTIVE_CONTEXT_SCHEMA_VERSION,
})
export const decodeCollectiveMembership = versionedDecoder({
  schema: CollectiveMembershipSchema,
  schemaName: "CollectiveMembership",
  supportedVersion: COLLECTIVE_MEMBERSHIP_SCHEMA_VERSION,
})
export const decodeCollectiveGroup = versionedDecoder({
  schema: CollectiveGroupSchema,
  schemaName: "CollectiveGroup",
  supportedVersion: COLLECTIVE_GROUP_SCHEMA_VERSION,
})

const strictDecoder = <S extends Schema.Decoder<GatewayUnknownValue>>(
  schema: S,
) => {
  const decode = Schema.decodeUnknownSync(schema)
  return (value: GatewayUnknownValue): S["Type"] =>
    decode(value, { onExcessProperty: "error" })
}

export const decodeCollectiveContextRef = strictDecoder(
  CollectiveContextRefSchema,
)
export const decodeCollectiveGroupMember = strictDecoder(
  CollectiveGroupMemberSchema,
)
export const decodeCollectiveInvite = strictDecoder(CollectiveInviteSchema)
export const decodeCollectiveManagementSnapshot = strictDecoder(
  CollectiveManagementSnapshotSchema,
)
export const decodeCollectiveCommandResult = strictDecoder(
  CollectiveCommandResultSchema,
)
