import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { OuterAddressSchema } from "@outer/gate/contracts/addresses"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import { Schema } from "effect"
import { SIGNED_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"

export const FLEET_AUTHORITY_CLOCK_SKEW_MS = 30_000

export const CONTEXT_IDENTITY_SCHEMA_VERSION = "context-identity.v2" as const
export const IDENTITY_LOCATION_BINDING_SCHEMA_VERSION =
  "identity-location-binding.v1" as const
export const LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION =
  "local-auth-context-binding.v1" as const
export const CONTEXT_MEMBER_SIGNATURE_DOMAIN =
  "outer.context-member.v1" as const
export const CONTEXT_MEMBER_POSSESSION_DOMAIN =
  "outer.context-member-possession.v1" as const
export const CONTEXT_MEMBERS_MAXIMUM = 1_024

const ContextIdentityNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)
const ContextIdentityEpochSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const ContextLocationGenerationSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)

export const ContextIdentityIdSchema = Schema.String.check(
  Schema.isPattern(/^ctx_[a-z2-7]{52}$/),
)
export type ContextIdentityId = Schema.Schema.Type<
  typeof ContextIdentityIdSchema
>

export const ContextIdentityRefSchema = Schema.Struct({
  kind: Schema.Literal("context_identity"),
  contextIdentityId: ContextIdentityIdSchema,
})
export type ContextIdentityRef = Schema.Codec.Encoded<
  typeof ContextIdentityRefSchema
>

export function personRef(personId: string): ContextIdentityRef {
  return { kind: "context_identity", contextIdentityId: personId }
}
const ContextIdentityOptionalAvatarRefSchema = Schema.optional(
  ContextIdentityNonEmptyStringSchema,
)

export const ContextIdentityDisplayMetadataSchema = Schema.Struct({
  displayName: ContextIdentityNonEmptyStringSchema,
  avatarRef: ContextIdentityOptionalAvatarRefSchema,
})
export type ContextIdentityDisplayMetadata = Schema.Codec.Encoded<
  typeof ContextIdentityDisplayMetadataSchema
>

export const ContextPublicKeyStatusSchema = Schema.Literals([
  "active",
  "retired",
  "revoked",
  "compromised",
])
export type ContextPublicKeyStatus = Schema.Schema.Type<
  typeof ContextPublicKeyStatusSchema
>
const ContextIdentityKeyIdSchema = ContextIdentityNonEmptyStringSchema

export const ContextPublicKeySchema = Schema.Struct({
  keyId: ContextIdentityKeyIdSchema,
  algorithm: Schema.Literal("Ed25519"),
  publicKeyMultibase: ContextIdentityNonEmptyStringSchema,
  epoch: ContextIdentityEpochSchema,
  validFrom: ContextIdentityNonEmptyStringSchema,
  validUntil: Schema.NullOr(ContextIdentityNonEmptyStringSchema),
  status: ContextPublicKeyStatusSchema,
})
export type ContextPublicKey = Schema.Codec.Encoded<
  typeof ContextPublicKeySchema
>

export const ContextMemberSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("computer"),
    computerId: ContextIdentityNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("device"),
    appId: ContextIdentityNonEmptyStringSchema,
    deviceId: ContextIdentityNonEmptyStringSchema,
  }),
])
export type ContextMember = Schema.Schema.Type<typeof ContextMemberSchema>

export const ContextMemberKeySchema = Schema.Struct({
  keyId: ContextIdentityKeyIdSchema,
  algorithm: Schema.Literal("Ed25519"),
  publicKeyMultibase: ContextIdentityNonEmptyStringSchema,
})
export type ContextMemberKey = Schema.Schema.Type<typeof ContextMemberKeySchema>

export const ContextMemberVoucherIssuedSchema = Schema.Struct({
  kind: Schema.Literal("voucher"),
  voucherId: ContextIdentityNonEmptyStringSchema,
  member: ContextMemberSchema,
  key: ContextMemberKeySchema,
  name: ContextIdentityNonEmptyStringSchema,
  signedAt: SpaceTimestampSchema,
  signerKeyId: ContextIdentityKeyIdSchema,
  signature: ContextIdentityNonEmptyStringSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export type ContextMemberVoucherIssued = Schema.Schema.Type<
  typeof ContextMemberVoucherIssuedSchema
>

export const ContextMemberVoucherSchema = Schema.Struct({
  ...ContextMemberVoucherIssuedSchema.fields,
  possession: Schema.optional(ContextIdentityNonEmptyStringSchema).annotate({
    description:
      "For a computer vouched for by another key: the computer's own signature, by the key the voucher names, over the person, the computer, that key and the vouching key.",
  }),
}).annotate(SIGNED_CONTRACT_BODY)
export type ContextMemberVoucher = Schema.Schema.Type<
  typeof ContextMemberVoucherSchema
>

export const ContextMemberExclusionSchema = Schema.Struct({
  kind: Schema.Literal("exclusion"),
  keyId: ContextIdentityKeyIdSchema,
  signedAt: SpaceTimestampSchema,
  signerKeyId: ContextIdentityKeyIdSchema,
  signature: ContextIdentityNonEmptyStringSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export type ContextMemberExclusion = Schema.Schema.Type<
  typeof ContextMemberExclusionSchema
>

export const ContextMemberRecordSchema = Schema.Union([
  ContextMemberVoucherSchema,
  ContextMemberExclusionSchema,
])
export type ContextMemberRecord = Schema.Schema.Type<
  typeof ContextMemberRecordSchema
>
export type UnsignedContextMemberRecord =
  | Omit<ContextMemberVoucher, "signature" | "possession">
  | Omit<ContextMemberExclusion, "signature">

export const ContextMembersSchema = Schema.Array(
  ContextMemberRecordSchema,
).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(CONTEXT_MEMBERS_MAXIMUM),
  Schema.makeFilter((records) => {
    const genesis = records[0]
    if (
      genesis === undefined ||
      genesis.kind !== "voucher" ||
      genesis.member.kind !== "computer" ||
      genesis.signerKeyId !== genesis.key.keyId
    )
      return "A person's members begin with the first computer vouching for itself."
    const signatures = new Set(records.map((record) => record.signature))
    return signatures.size === records.length
      ? undefined
      : "A person's members name each signed record once."
  }),
)

export function contextMemberSigningBytes(input: {
  readonly contextIdentityId: string | null
  readonly record: UnsignedContextMemberRecord
}): Uint8Array {
  return new TextEncoder().encode(
    sharedCanonicalJson({
      domain: CONTEXT_MEMBER_SIGNATURE_DOMAIN,
      contextIdentityId: input.contextIdentityId,
      record: input.record,
    }),
  )
}

export function unsignedContextMemberRecord(
  record: ContextMemberRecord,
): UnsignedContextMemberRecord {
  if (record.kind === "exclusion") {
    const { signature: _signature, ...unsigned } = record
    return unsigned
  }
  const { signature: _signature, possession: _possession, ...unsigned } = record
  return unsigned
}

export function contextMemberPossessionBytes(input: {
  readonly contextIdentityId: string
  readonly computerId: string
  readonly key: ContextMemberKey
  readonly signerKeyId: string
}): Uint8Array {
  return new TextEncoder().encode(
    sharedCanonicalJson({
      domain: CONTEXT_MEMBER_POSSESSION_DOMAIN,
      contextIdentityId: input.contextIdentityId,
      computerId: input.computerId,
      key: input.key,
      signerKeyId: input.signerKeyId,
    }),
  )
}

export function contextMemberNeedsPossession(record: ContextMemberVoucher) {
  return (
    record.member.kind === "computer" && record.signerKeyId !== record.key.keyId
  )
}

const BASE32_LOWER_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"

export function contextIdentityIdFromDigest(sha256Digest: string): string {
  const hex = sha256Digest.replace(/^sha256:/u, "")
  let accumulator = 0
  let bits = 0
  let encoded = ""
  for (let index = 0; index < hex.length; index += 2) {
    accumulator =
      ((accumulator << 8) | Number.parseInt(hex.slice(index, index + 2), 16)) &
      0xffff
    bits += 8
    while (bits >= 5) {
      bits -= 5
      encoded += BASE32_LOWER_ALPHABET[(accumulator >>> bits) & 31]
    }
  }
  if (bits > 0)
    encoded += BASE32_LOWER_ALPHABET[(accumulator << (5 - bits)) & 31]
  return `ctx_${encoded}`
}

export type ContextMemberStanding = {
  readonly member: ContextMember
  readonly key: ContextMemberKey
  readonly name: string
  readonly vouchedBy: string
  readonly since: string
  readonly until: string | null
}

export type ContextMemberView = {
  readonly contextIdentityId: string
  readonly standings: ReadonlyArray<ContextMemberStanding>
  readonly applied: ReadonlyArray<ContextMemberRecord>
}

export function contextMemberAt(
  view: ContextMemberView,
  keyId: string,
  at: string,
): ContextMemberStanding | undefined {
  return view.standings.find(
    (standing) =>
      standing.key.keyId === keyId &&
      Date.parse(standing.since) <=
        Date.parse(at) + FLEET_AUTHORITY_CLOCK_SKEW_MS &&
      (standing.until === null || at < standing.until),
  )
}

export function currentContextMembers(
  view: ContextMemberView,
): ReadonlyArray<ContextMemberStanding> {
  return view.standings.filter((standing) => standing.until === null)
}

export function currentComputerMember(
  view: ContextMemberView,
  computerId: string,
): ContextMemberStanding | undefined {
  return view.standings.find(
    (standing) =>
      standing.until === null &&
      standing.member.kind === "computer" &&
      standing.member.computerId === computerId,
  )
}

export function contextMemberPublicKey(
  standing: ContextMemberStanding,
): ContextPublicKey {
  return {
    keyId: standing.key.keyId,
    algorithm: "Ed25519",
    publicKeyMultibase: standing.key.publicKeyMultibase,
    epoch: 0,
    validFrom: standing.since,
    validUntil: standing.until,
    status: standing.until === null ? "active" : "revoked",
  }
}

export function computerCertifyingKey(
  view: ContextMemberView,
  input: { readonly keyId: string; readonly computerId: string },
): ContextPublicKey | undefined {
  const standing = view.standings.find(
    (candidate) =>
      candidate.key.keyId === input.keyId &&
      candidate.member.kind === "computer" &&
      candidate.member.computerId === input.computerId,
  )
  return standing === undefined ? undefined : contextMemberPublicKey(standing)
}

export function currentComputerIds(
  view: ContextMemberView,
): ReadonlyArray<string> {
  return [
    ...new Set(
      currentContextMembers(view).flatMap((standing) =>
        standing.member.kind === "computer" ? [standing.member.computerId] : [],
      ),
    ),
  ].sort()
}

export function computerOfMemberKey(
  view: ContextMemberView,
  keyId: string,
  at: string,
): string | undefined {
  const standing = contextMemberAt(view, keyId, at)
  return standing?.member.kind === "computer"
    ? standing.member.computerId
    : undefined
}

export const ContextIdentitySchema = Schema.Struct({
  schemaVersion: Schema.Literal(CONTEXT_IDENTITY_SCHEMA_VERSION),
  contextIdentityId: ContextIdentityIdSchema,
  contextKind: Schema.Literal("person_context"),
  members: ContextMembersSchema,
  display: ContextIdentityDisplayMetadataSchema,
  createdAt: ContextIdentityNonEmptyStringSchema,
  updatedAt: ContextIdentityNonEmptyStringSchema,
})
export type ContextIdentity = Schema.Codec.Encoded<typeof ContextIdentitySchema>

export const LocalAuthContextBindingStatusSchema = Schema.Literals([
  "active",
  "superseded",
  "revoked",
])
export type LocalAuthContextBindingStatus = Schema.Schema.Type<
  typeof LocalAuthContextBindingStatusSchema
>
const ContextIdentityLocalAuthBindingRefSchema =
  ContextIdentityNonEmptyStringSchema
const ContextIdentityLocalAuthUserIdSchema = ContextIdentityNonEmptyStringSchema
const ContextIdentityNullablePreviousLocalAuthBindingRefSchema = Schema.NullOr(
  ContextIdentityNonEmptyStringSchema,
)

const LocalAuthContextBindingFieldsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION),
  localAuthBindingRef: ContextIdentityLocalAuthBindingRefSchema,
  localAuthUserId: ContextIdentityLocalAuthUserIdSchema,
  identity: ContextIdentityRefSchema,
  generation: ContextLocationGenerationSchema,
  status: LocalAuthContextBindingStatusSchema,
  previousLocalAuthBindingRef:
    ContextIdentityNullablePreviousLocalAuthBindingRefSchema,
  boundAt: ContextIdentityNonEmptyStringSchema,
  endedAt: Schema.NullOr(ContextIdentityNonEmptyStringSchema),
})

export const LocalAuthContextBindingSchema =
  LocalAuthContextBindingFieldsSchema.check(
    Schema.makeFilter((binding) => {
      if (binding.status === "active" && binding.endedAt !== null) {
        return "An active local auth binding cannot be ended."
      }
      if (binding.status !== "active" && binding.endedAt === null) {
        return "A terminal local auth binding requires endedAt."
      }
      if (
        binding.generation === 1 &&
        binding.previousLocalAuthBindingRef !== null
      ) {
        return "Local auth generation one cannot name a previous binding."
      }
      if (
        binding.generation > 1 &&
        binding.previousLocalAuthBindingRef === null
      ) {
        return "A later local auth generation must name its previous binding."
      }
      return binding.previousLocalAuthBindingRef === binding.localAuthBindingRef
        ? "A local auth binding cannot name itself as its predecessor."
        : undefined
    }),
  )
export type LocalAuthContextBinding = Schema.Codec.Encoded<
  typeof LocalAuthContextBindingSchema
>

export const LocalContextLocationSchema = Schema.Struct({
  kind: Schema.Literal("local"),
  homeComputer: ComputerIdentityRefSchema,
  localAuthBindingRef: ContextIdentityLocalAuthBindingRefSchema,
})
export type LocalContextLocation = Schema.Codec.Encoded<
  typeof LocalContextLocationSchema
>
const ContextIdentityRemoteBindingRefSchema =
  ContextIdentityNonEmptyStringSchema
const ContextIdentityTransportCredentialRefSchema =
  ContextIdentityNonEmptyStringSchema

export const RemoteContextLocationSchema = Schema.Struct({
  kind: Schema.Literal("remote"),
  homeAddress: OuterAddressSchema,
  remoteBindingRef: ContextIdentityRemoteBindingRefSchema,
  transportCredentialRef: ContextIdentityTransportCredentialRefSchema,
})
export type RemoteContextLocation = Schema.Codec.Encoded<
  typeof RemoteContextLocationSchema
>

export const ContextLocationSchema = Schema.Union([
  LocalContextLocationSchema,
  RemoteContextLocationSchema,
])
export type ContextLocation = Schema.Codec.Encoded<typeof ContextLocationSchema>

export const IdentityLocationBindingStatusSchema = Schema.Literals([
  "pending",
  "authoritative",
  "superseded",
  "revoked",
  "compromised",
])
export type IdentityLocationBindingStatus = Schema.Schema.Type<
  typeof IdentityLocationBindingStatusSchema
>
const ContextIdentityBindingIdSchema = ContextIdentityNonEmptyStringSchema
const ContextIdentityNullablePreviousBindingIdSchema = Schema.NullOr(
  ContextIdentityNonEmptyStringSchema,
)

const IdentityLocationBindingFieldsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(IDENTITY_LOCATION_BINDING_SCHEMA_VERSION),
  bindingId: ContextIdentityBindingIdSchema,
  identity: ContextIdentityRefSchema,
  generation: ContextLocationGenerationSchema,
  location: ContextLocationSchema,
  status: IdentityLocationBindingStatusSchema,
  boundAt: ContextIdentityNonEmptyStringSchema,
  authoritativeAt: Schema.NullOr(ContextIdentityNonEmptyStringSchema),
  endedAt: Schema.NullOr(ContextIdentityNonEmptyStringSchema),
  previousBindingId: ContextIdentityNullablePreviousBindingIdSchema,
  identityProof: ContextIdentityNonEmptyStringSchema,
})

export const IdentityLocationBindingSchema =
  IdentityLocationBindingFieldsSchema.check(
    Schema.makeFilter((binding) => {
      if (
        binding.status === "pending" &&
        (binding.authoritativeAt !== null || binding.endedAt !== null)
      ) {
        return "A pending location binding cannot already be authoritative or ended."
      }
      if (
        binding.status === "authoritative" &&
        (binding.authoritativeAt === null || binding.endedAt !== null)
      ) {
        return "An authoritative location binding requires authoritativeAt and cannot be ended."
      }
      if (
        ["superseded", "revoked", "compromised"].includes(binding.status) &&
        binding.endedAt === null
      ) {
        return "A terminal location binding requires endedAt."
      }
      if (binding.generation === 1 && binding.previousBindingId !== null) {
        return "Location generation one cannot name a previous binding."
      }
      if (binding.generation > 1 && binding.previousBindingId === null) {
        return "A later location generation must name its previous binding."
      }
      return binding.previousBindingId === binding.bindingId
        ? "A location binding cannot name itself as its predecessor."
        : undefined
    }),
  )
export type IdentityLocationBinding = Schema.Codec.Encoded<
  typeof IdentityLocationBindingSchema
>

function versionedDecoder<
  S extends Schema.Decoder<GatewayUnknownValue>,
>(input: {
  readonly schema: S
  readonly schemaName: string
  readonly supportedVersion: string
}) {
  return decodeUnknownSyncWithVersionGuard(input)
}

export const decodeContextIdentity = versionedDecoder({
  schema: ContextIdentitySchema,
  schemaName: "ContextIdentity",
  supportedVersion: CONTEXT_IDENTITY_SCHEMA_VERSION,
})
export const decodeIdentityLocationBinding = versionedDecoder({
  schema: IdentityLocationBindingSchema,
  schemaName: "IdentityLocationBinding",
  supportedVersion: IDENTITY_LOCATION_BINDING_SCHEMA_VERSION,
})
export const decodeLocalAuthContextBinding = versionedDecoder({
  schema: LocalAuthContextBindingSchema,
  schemaName: "LocalAuthContextBinding",
  supportedVersion: LOCAL_AUTH_CONTEXT_BINDING_SCHEMA_VERSION,
})

function strictDecoder<S extends Schema.Decoder<GatewayUnknownValue>>(
  schema: S,
) {
  const decode = Schema.decodeUnknownSync(schema)
  return (value: GatewayUnknownValue): S["Type"] =>
    decode(value, { onExcessProperty: "error" })
}

export const decodeContextIdentityRef = strictDecoder(ContextIdentityRefSchema)
export const decodeContextPublicKey = strictDecoder(ContextPublicKeySchema)
