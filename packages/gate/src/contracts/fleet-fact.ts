import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js"
import {
  CanonicalJsonError,
  type CanonicalJsonEncoder,
  canonicalJson as sharedCanonicalJson,
  makeCanonicalJsonEncoder,
} from "@outer/utils/canonical-json"
import { CollectiveContextRefSchema } from "@outer/gate/contracts/collective-context"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { GatewayRegistryDetachedSignatureSchema } from "@outer/gate/contracts/gateway-identity-registry"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { decodeUnknownEffectWithVersionGuard } from "@outer/gate/contracts/schema-version"
import { TargetShareSpaceRefSchema } from "#target-share-space-ref.js"
import {
  Context,
  Data,
  Effect,
  Predicate,
  Schema,
  SchemaGetter,
  SchemaIssue,
  type Types,
} from "effect"
import {
  KEPT_EXACT_CONTRACT_BODY,
  SIGNED_CONTRACT_BODY,
} from "@outer/gate/contracts/contract-rule"

export const FLEET_FACT_PAYLOAD_SCHEMA_VERSION =
  "fleet-fact-payload.v3" as const
export const FLEET_FACT_ENVELOPE_SCHEMA_VERSION =
  "fleet-fact-envelope.v3" as const
const FLEET_FACT_CONTEXT_SIGNATURE_DOMAIN = "outer.fleet-fact-context.v1"
export const FLEET_FACT_FRONTIER_SCHEMA_VERSION = "fleet-frontier.v1" as const
export const FLEET_FACT_AUTHOR_POLICY_SCHEMA_VERSION =
  "fleet-author-policy.v1" as const
export const FLEET_FACT_ENTITLEMENT_SCHEMA_VERSION =
  "fleet-fact-entitlement.v1" as const
export const FLEET_FACT_FRONTIER_ACKNOWLEDGEMENT_SCHEMA_VERSION =
  "fleet-frontier-acknowledgement.v1" as const
export const FLEET_FACT_TOMBSTONE_SCHEMA_VERSION =
  "fleet-fact-tombstone.v1" as const
export const FLEET_FACT_ADMISSION_RESULT_SCHEMA_VERSION =
  "fleet-fact-admission-result.v1" as const
export const FLEET_FACT_SYNC_LIMITS_SCHEMA_VERSION =
  "fleet-fact-sync-limits.v1" as const
export const FLEET_FACT_REGISTRY_VERSION = "fleet-fact-registry.v1" as const
export const FLEET_FACT_SIGNATURE_DOMAIN =
  "outer.fleet-fact.signature.v1" as const

export const FLEET_FACT_MAX_CANONICAL_BYTES = 1_048_576
export const FLEET_FACT_MAX_CAUSAL_PARENTS = 256
export const FLEET_FRONTIER_MAX_STREAMS = 4_096
export const FLEET_FRONTIER_MAX_GAPS = 4_096
export const FLEET_BLOB_MAX_CHUNK_BYTES = 4_194_304
export const FLEET_BLOB_MAX_BYTES = 1_099_511_627_776
export const FLEET_BLOB_MAX_CHUNKS = 262_144
export const FLEET_BLOB_MAX_DECOMPRESSION_RATIO = 100
export const FLEET_FACT_SYNC_MAX_BATCH_FACTS = 256
export const FLEET_FACT_SYNC_MAX_BATCH_BYTES = 16_777_216
export const fleetWireJsonBytes = (value: GatewayUnknownValue) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength
export const FLEET_FACT_SYNC_MAX_CONCURRENT_RANGES = 8
export const FLEET_FACT_SYNC_MAX_RANGES_PER_MINUTE = 240

export const FleetFactRecordIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9]*(?:[._:-][a-z0-9]+)*$/u),
  Schema.isMaxLength(256),
)

const FleetCanonicalIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[._:-][a-z0-9]+)*$/u),
  Schema.isMaxLength(256),
)
const FleetSchemaVersionSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*\.v[1-9][0-9]*$/u),
  Schema.isMaxLength(160),
)
const FleetSha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const FleetPositiveIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
)
const FleetNonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)

function orderedUnique(values: ReadonlyArray<string>): boolean {
  for (let index = 1; index < values.length; index += 1) {
    const previous = values[index - 1]
    const current = values[index]
    if (
      previous === undefined ||
      current === undefined ||
      previous >= current
    ) {
      return false
    }
  }
  return true
}

const canonicalJson = sharedCanonicalJson

function sameCanonicalValue(
  left: GatewayUnknownValue,
  right: GatewayUnknownValue,
): boolean {
  return canonicalJson(left) === canonicalJson(right)
}

export const FleetOwnerRefSchema = Schema.Union([
  ContextIdentityRefSchema,
  Schema.suspend(() => CollectiveContextRefSchema),
])
export type FleetOwnerRef = Schema.Schema.Type<typeof FleetOwnerRefSchema>
export function fleetOwnerRefId(owner: FleetOwnerRef): string {
  return owner.kind === "context_identity"
    ? owner.contextIdentityId
    : owner.collectiveContextId
}

export const FleetFactScopeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("collective"),
    collective: Schema.suspend(() => CollectiveContextRefSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    space: TargetShareSpaceRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("context"),
    context: ContextIdentityRefSchema,
  }),
])
export type FleetFactScope = Schema.Schema.Type<typeof FleetFactScopeSchema>
export function fleetOwnerFactScope(owner: FleetOwnerRef): FleetFactScope {
  return owner.kind === "context_identity"
    ? { kind: "context", context: owner }
    : { kind: "collective", collective: owner }
}
export function fleetFactScopeOwner(
  scope: FleetFactScope,
): FleetOwnerRef | null {
  return scope.kind === "context"
    ? scope.context
    : scope.kind === "collective"
      ? scope.collective
      : null
}

export type FleetFactJsonValue =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<FleetFactJsonValue>
  | { readonly [key: string]: FleetFactJsonValue }

export const FleetFactJsonValueSchema: Schema.Codec<FleetFactJsonValue> =
  Schema.suspend(() =>
    Schema.Union([
      Schema.Null,
      Schema.Boolean,
      Schema.Number.check(Schema.isFinite()),
      Schema.String,
      Schema.Array(FleetFactJsonValueSchema),
      Schema.Record(Schema.String, FleetFactJsonValueSchema),
    ]),
  ).annotate({ identifier: "FleetFactJsonValue" })

export const FleetFactRecordFamilySchema = Schema.Literals([
  "authoring",
  "configuration",
  "conversation",
  "fleet_trust",
  "folder",
  "retention",
  "seat",
  "space_law",
  "task",
  "task_settings",
  "usage",
])
export type FleetFactRecordFamily = Schema.Schema.Type<
  typeof FleetFactRecordFamilySchema
>

export const FleetFactAssuranceKindSchema = Schema.Literal("domain_verified")
export type FleetFactAssuranceKind = Schema.Schema.Type<
  typeof FleetFactAssuranceKindSchema
>

export const FleetFactAssuranceSchema = Schema.Struct({
  kind: FleetFactAssuranceKindSchema,
  basisRef: FleetCanonicalIdSchema,
  basisDigest: FleetSha256Schema,
  verifierComputer: ComputerIdentityRefSchema,
  observedAt: SpaceTimestampSchema,
})
export type FleetFactAssurance = Schema.Schema.Type<
  typeof FleetFactAssuranceSchema
>

const CanonicalAssuranceKindsSchema = Schema.Array(
  FleetFactAssuranceKindSchema,
).check(
  Schema.isMinLength(1),
  Schema.makeFilter((values) =>
    orderedUnique(values)
      ? undefined
      : "Required assurance kinds must be unique and lexically ordered.",
  ),
)

export const FleetFactAuthorPolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FACT_AUTHOR_POLICY_SCHEMA_VERSION),
  policyId: FleetCanonicalIdSchema,
  revision: FleetPositiveIntegerSchema,
  policyDigest: FleetSha256Schema,
  scope: FleetFactScopeSchema,
  recordFamily: FleetFactRecordFamilySchema,
  domainOwner: FleetCanonicalIdSchema,
  requiredAssuranceKinds: CanonicalAssuranceKindsSchema,
  lawFrontierDigest: FleetSha256Schema,
  activeFrom: SpaceTimestampSchema,
  retiredAt: Schema.NullOr(SpaceTimestampSchema),
}).check(
  Schema.makeFilter((policy) =>
    policy.retiredAt !== null && policy.retiredAt < policy.activeFrom
      ? "A fact author policy cannot retire before it becomes active."
      : undefined,
  ),
)
export type FleetFactAuthorPolicy = Schema.Schema.Type<
  typeof FleetFactAuthorPolicySchema
>

export const FleetFactAuthorPolicyRefSchema = Schema.Struct({
  policyId: FleetCanonicalIdSchema,
  revision: FleetPositiveIntegerSchema,
  policyDigest: FleetSha256Schema,
  lawFrontierDigest: FleetSha256Schema,
})
export type FleetFactAuthorPolicyRef = Schema.Schema.Type<
  typeof FleetFactAuthorPolicyRefSchema
>

export const FleetFullComputerFactAuthorSchema = Schema.Struct({
  owner: OwnerPrincipalRefSchema,
  principalId: FleetCanonicalIdSchema,
  computer: ComputerIdentityRefSchema,
  certificateRef: FleetCanonicalIdSchema,
  certificateDigest: FleetSha256Schema,
})
export type FleetFullComputerFactAuthor = Schema.Schema.Type<
  typeof FleetFullComputerFactAuthorSchema
>

const CanonicalRecordFamiliesSchema = Schema.Array(
  FleetFactRecordFamilySchema,
).check(
  Schema.isMinLength(1),
  Schema.makeFilter((families) =>
    orderedUnique(families)
      ? undefined
      : "Entitled fact families must be unique and lexically ordered.",
  ),
)

export const FleetFactEntitlementSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FACT_ENTITLEMENT_SCHEMA_VERSION),
  entitlementId: FleetCanonicalIdSchema,
  revision: FleetPositiveIntegerSchema,
  entitlementDigest: FleetSha256Schema,
  subjectComputer: ComputerIdentityRefSchema,
  scope: FleetFactScopeSchema,
  recordFamilies: CanonicalRecordFamiliesSchema,
  blobAccess: Schema.Literals(["none", "referenced_retained"]),
  lawFrontierDigest: FleetSha256Schema,
  revocationFrontierDigest: FleetSha256Schema,
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((entitlement) =>
    entitlement.expiresAt <= entitlement.issuedAt
      ? "A fact entitlement must expire after issuance."
      : undefined,
  ),
)
export type FleetFactEntitlement = Schema.Schema.Type<
  typeof FleetFactEntitlementSchema
>

export const FleetFactEntitlementRefSchema = Schema.Struct({
  entitlementId: FleetCanonicalIdSchema,
  revision: FleetPositiveIntegerSchema,
  entitlementDigest: FleetSha256Schema,
  lawFrontierDigest: FleetSha256Schema,
  revocationFrontierDigest: FleetSha256Schema,
})
export type FleetFactEntitlementRef = Schema.Schema.Type<
  typeof FleetFactEntitlementRefSchema
>

export const FleetFactRetentionClassSchema = Schema.Literals([
  "authority_chain",
  "standard",
])
export type FleetFactRetentionClass = Schema.Schema.Type<
  typeof FleetFactRetentionClassSchema
>

export const FleetFactRetentionPolicyRefSchema = Schema.Struct({
  class: FleetFactRetentionClassSchema,
  policyId: FleetCanonicalIdSchema,
  revision: FleetPositiveIntegerSchema,
  policyDigest: FleetSha256Schema,
  requiredDurableCopies: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(16),
  ),
  retainUntil: Schema.NullOr(SpaceTimestampSchema),
})
export type FleetFactRetentionPolicyRef = Schema.Schema.Type<
  typeof FleetFactRetentionPolicyRefSchema
>

export const FleetFactRefSchema = Schema.Struct({
  factId: FleetSha256Schema,
  payloadDigest: FleetSha256Schema,
}).check(
  Schema.makeFilter((fact) =>
    fact.factId === fact.payloadDigest
      ? undefined
      : "A fleet fact reference must bind its content-derived identity.",
  ),
)
export type FleetFactRef = Schema.Schema.Type<typeof FleetFactRefSchema>

export const FleetFactPayloadValueSchema = Schema.Struct({
  kind: Schema.Literal("inline"),
  value: FleetFactJsonValueSchema,
  canonicalBytes: FleetNonNegativeIntegerSchema,
  contentDigest: FleetSha256Schema,
})
export type FleetFactPayloadValue = Schema.Schema.Type<
  typeof FleetFactPayloadValueSchema
>

export const FleetFactStreamPositionSchema = Schema.Struct({
  streamId: FleetCanonicalIdSchema,
  sequence: FleetPositiveIntegerSchema,
  previousFact: Schema.NullOr(FleetFactRefSchema),
}).check(
  Schema.makeFilter((position) =>
    (position.sequence === 1) !== (position.previousFact === null)
      ? "Only the first fact in an author stream may omit its predecessor."
      : undefined,
  ),
)
export type FleetFactStreamPosition = Schema.Schema.Type<
  typeof FleetFactStreamPositionSchema
>

const CanonicalCausalParentsSchema = Schema.Array(FleetFactRefSchema).check(
  Schema.isMaxLength(FLEET_FACT_MAX_CAUSAL_PARENTS),
  Schema.makeFilter((parents) => {
    const ids = parents.map(({ factId }) => factId)
    return orderedUnique(ids)
      ? undefined
      : "Causal parent facts must be unique and lexically ordered."
  }),
)

const FleetFactPayloadFields = {
  registryVersion: Schema.Literal(FLEET_FACT_REGISTRY_VERSION),
  scope: FleetFactScopeSchema,
  recordFamily: FleetFactRecordFamilySchema,
  recordSchemaVersion: FleetSchemaVersionSchema,
  recordRef: FleetFactRecordIdSchema,
  payload: FleetFactPayloadValueSchema,
  author: FleetFullComputerFactAuthorSchema,
  authorPolicy: FleetFactAuthorPolicyRefSchema,
  entitlement: FleetFactEntitlementRefSchema,
  assurance: FleetFactAssuranceSchema,
  retention: FleetFactRetentionPolicyRefSchema,
  causalParents: CanonicalCausalParentsSchema,
  stream: FleetFactStreamPositionSchema,
  observedAt: SpaceTimestampSchema,
  effectiveAt: SpaceTimestampSchema,
  authoredAt: SpaceTimestampSchema,
}

const FleetFactPayloadTypeStruct = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FACT_PAYLOAD_SCHEMA_VERSION),
  ...FleetFactPayloadFields,
})
type FleetFactPayloadType = Schema.Schema.Type<
  typeof FleetFactPayloadTypeStruct
>

const FleetFactContextSchema = Schema.Struct({
  scope: FleetFactScopeSchema,
  author: FleetFullComputerFactAuthorSchema,
  authorPolicy: FleetFactAuthorPolicyRefSchema,
  entitlement: FleetFactEntitlementRefSchema,
  retention: FleetFactRetentionPolicyRefSchema,
})
type FleetFactContext = Schema.Schema.Type<typeof FleetFactContextSchema>
const isFleetFactContext = Schema.is(FleetFactContextSchema)

const COMPUTER_AUTHOR_PRINCIPAL_PREFIX = "fleet-computer-author:"
const COMPUTER_AUTHOR_KEY_PREFIX = "fleet-computer-author-key:"
const AUTHOR_POLICY_PREFIX = "fleet-author-policy:"
const ENTITLEMENT_PREFIX = "fleet-entitlement:"

const derivedPrincipalId = (computer: { readonly computerId: string }) =>
  `${COMPUTER_AUTHOR_PRINCIPAL_PREFIX}${computer.computerId}`

function derivedEntitlementId(policyId: string) {
  return policyId.startsWith(AUTHOR_POLICY_PREFIX)
    ? `${ENTITLEMENT_PREFIX}${policyId.slice(AUTHOR_POLICY_PREFIX.length)}`
    : undefined
}

const CarriedFleetFactContextSchema = Schema.Struct({
  scope: FleetFactScopeSchema,
  author: Schema.Struct({
    owner: OwnerPrincipalRefSchema,
    principalId: Schema.optionalKey(FleetCanonicalIdSchema),
    computer: ComputerIdentityRefSchema,
    certificateRef: FleetCanonicalIdSchema,
    certificateDigest: FleetSha256Schema,
  }),
  authorPolicy: FleetFactAuthorPolicyRefSchema,
  entitlement: Schema.Struct({
    entitlementId: Schema.optionalKey(FleetCanonicalIdSchema),
    revision: FleetPositiveIntegerSchema,
    entitlementDigest: FleetSha256Schema,
    lawFrontierDigest: Schema.optionalKey(FleetSha256Schema),
    revocationFrontierDigest: FleetSha256Schema,
  }),
  retention: Schema.Struct({
    class: FleetFactRetentionClassSchema,
    policyId: FleetCanonicalIdSchema,
    revision: FleetPositiveIntegerSchema,
    policyDigest: FleetSha256Schema,
    requiredDurableCopies: Schema.Int,
    retainUntil: Schema.optionalKey(SpaceTimestampSchema),
  }),
}).annotate({
  description:
    "What every fact of one author's stream shares: its scope, author, author policy, entitlement and retention. A fact signs the digest of its context instead of these, and a feed socket sends each context once.",
})
type CarriedFleetFactContext = Schema.Schema.Type<
  typeof CarriedFleetFactContextSchema
>

function fleetFactContextOf(payload: FleetFactPayloadType): FleetFactContext {
  return {
    scope: payload.scope,
    author: payload.author,
    authorPolicy: payload.authorPolicy,
    entitlement: payload.entitlement,
    retention: payload.retention,
  }
}

function carriedFleetFactContext(
  context: FleetFactContext,
): CarriedFleetFactContext {
  const { author, authorPolicy, entitlement, retention } = context
  const { principalId, ...authorLeft } = author
  const { entitlementId, lawFrontierDigest, ...entitlementLeft } = entitlement
  const { retainUntil, ...retentionLeft } = retention
  const carriedAuthor: Types.Mutable<CarriedFleetFactContext["author"]> =
    authorLeft
  if (principalId !== derivedPrincipalId(author.computer))
    carriedAuthor.principalId = principalId
  const carriedEntitlement: Types.Mutable<
    CarriedFleetFactContext["entitlement"]
  > = entitlementLeft
  if (entitlementId !== derivedEntitlementId(authorPolicy.policyId))
    carriedEntitlement.entitlementId = entitlementId
  if (lawFrontierDigest !== authorPolicy.lawFrontierDigest)
    carriedEntitlement.lawFrontierDigest = lawFrontierDigest
  const carriedRetention: Types.Mutable<CarriedFleetFactContext["retention"]> =
    retentionLeft
  if (retainUntil !== null) carriedRetention.retainUntil = retainUntil
  return {
    scope: context.scope,
    author: carriedAuthor,
    authorPolicy,
    entitlement: carriedEntitlement,
    retention: carriedRetention,
  }
}

function fleetFactContextCarried(
  carried: CarriedFleetFactContext,
): FleetFactContext | undefined {
  const { author, authorPolicy, entitlement, retention } = carried
  const entitlementId =
    entitlement.entitlementId ?? derivedEntitlementId(authorPolicy.policyId)
  if (entitlementId === undefined) return undefined
  const context = {
    scope: carried.scope,
    author: {
      ...author,
      principalId: author.principalId ?? derivedPrincipalId(author.computer),
    },
    authorPolicy,
    entitlement: {
      ...entitlement,
      entitlementId,
      lawFrontierDigest:
        entitlement.lawFrontierDigest ?? authorPolicy.lawFrontierDigest,
    },
    retention: {
      ...retention,
      retainUntil: retention.retainUntil ?? null,
    },
  }
  return isFleetFactContext(context) ? context : undefined
}

function fleetFactContextDigest(context: FleetFactContext): string {
  return `sha256:${bytesToHex(sha256(utf8ToBytes(`${FLEET_FACT_CONTEXT_SIGNATURE_DOMAIN}\n${canonicalJson(context)}`)))}`
}

const payloadContextDigests = new WeakMap<FleetFactPayloadType, string>()

function payloadContextDigest(payload: FleetFactPayloadType): string {
  const known = payloadContextDigests.get(payload)
  if (known !== undefined) return known
  const digest = fleetFactContextDigest(fleetFactContextOf(payload))
  payloadContextDigests.set(payload, digest)
  return digest
}

const FleetFactSignedPayloadSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FACT_PAYLOAD_SCHEMA_VERSION),
  context: FleetSha256Schema,
  recordFamily: FleetFactRecordFamilySchema,
  recordSchemaVersion: FleetSchemaVersionSchema,
  recordRef: FleetFactRecordIdSchema,
  payload: FleetFactPayloadValueSchema,
  assurance: Schema.Struct({
    kind: FleetFactAssuranceKindSchema,
    basisRef: FleetCanonicalIdSchema,
    basisDigest: FleetSha256Schema,
    verifierComputer: Schema.optionalKey(ComputerIdentityRefSchema),
    observedAt: Schema.optionalKey(SpaceTimestampSchema),
  }),
  causalParents: Schema.Array(FleetSha256Schema),
  stream: Schema.Struct({
    streamId: Schema.optionalKey(FleetCanonicalIdSchema),
    streamPrefix: Schema.optionalKey(Schema.String),
    sequence: FleetPositiveIntegerSchema,
    previousFact: Schema.NullOr(FleetSha256Schema),
  }),
  observedAt: Schema.optionalKey(SpaceTimestampSchema),
  effectiveAt: Schema.optionalKey(SpaceTimestampSchema),
  authoredAt: SpaceTimestampSchema,
})
type FleetFactSignedPayload = Schema.Schema.Type<
  typeof FleetFactSignedPayloadSchema
>

const factRefOf = (factId: string): FleetFactRef => ({
  factId,
  payloadDigest: factId,
})

function derivedSigningKeyId(author: FleetFullComputerFactAuthor) {
  return author.certificateRef.startsWith(COMPUTER_AUTHOR_PRINCIPAL_PREFIX)
    ? `${COMPUTER_AUTHOR_KEY_PREFIX}${author.certificateRef.slice(COMPUTER_AUTHOR_PRINCIPAL_PREFIX.length)}`
    : undefined
}

function signedAssurance(
  payload: FleetFactPayloadType,
): FleetFactSignedPayload["assurance"] {
  const { assurance, author } = payload
  const signed: Types.Mutable<FleetFactSignedPayload["assurance"]> = {
    kind: assurance.kind,
    basisRef: assurance.basisRef,
    basisDigest: assurance.basisDigest,
  }
  if (assurance.verifierComputer.computerId !== author.computer.computerId)
    signed.verifierComputer = assurance.verifierComputer
  if (assurance.observedAt !== payload.authoredAt)
    signed.observedAt = assurance.observedAt
  return signed
}

function signedStream(
  payload: FleetFactPayloadType,
): FleetFactSignedPayload["stream"] {
  const { stream, recordRef } = payload
  const signed: Types.Mutable<FleetFactSignedPayload["stream"]> = {
    sequence: stream.sequence,
    previousFact: stream.previousFact?.factId ?? null,
  }
  if (stream.streamId.endsWith(recordRef))
    signed.streamPrefix = stream.streamId.slice(
      0,
      stream.streamId.length - recordRef.length,
    )
  else signed.streamId = stream.streamId
  return signed
}

function signedFleetFactPayload(
  payload: FleetFactPayloadType,
): FleetFactSignedPayload {
  const signed: Types.Mutable<FleetFactSignedPayload> = {
    schemaVersion: FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
    context: payloadContextDigest(payload),
    recordFamily: payload.recordFamily,
    recordSchemaVersion: payload.recordSchemaVersion,
    recordRef: payload.recordRef,
    payload: payload.payload,
    assurance: signedAssurance(payload),
    causalParents: payload.causalParents.map(({ factId }) => factId),
    stream: signedStream(payload),
    authoredAt: payload.authoredAt,
  }
  if (payload.observedAt !== payload.authoredAt)
    signed.observedAt = payload.observedAt
  if (payload.effectiveAt !== payload.authoredAt)
    signed.effectiveAt = payload.effectiveAt
  return signed
}

const nonCanonical = (signed: FleetFactSignedPayload, message: string) =>
  Effect.fail(
    new SchemaIssue.InvalidValue(
      { message: `A signed fleet fact payload is not canonical: ${message}` },
      signed,
    ),
  )

const isExpandedAuthor = Schema.is(FleetFullComputerFactAuthorSchema)
const isExpandedEntitlement = Schema.is(FleetFactEntitlementRefSchema)
const isExpandedAssurance = Schema.is(FleetFactAssuranceSchema)
const isExpandedRetention = Schema.is(FleetFactRetentionPolicyRefSchema)
const isExpandedStream = Schema.is(FleetFactStreamPositionSchema)
const isExpandedCausalParents = Schema.is(CanonicalCausalParentsSchema)

function expandedPartsProblem(payload: FleetFactPayloadType) {
  if (!isExpandedAuthor(payload.author)) return "its author is not exact."
  if (!isExpandedEntitlement(payload.entitlement))
    return "its entitlement is not exact."
  if (!isExpandedAssurance(payload.assurance))
    return "its assurance is not exact."
  if (!isExpandedRetention(payload.retention))
    return "its retention is not exact."
  if (!isExpandedStream(payload.stream))
    return "its stream position is not exact."
  return isExpandedCausalParents(payload.causalParents)
    ? undefined
    : "its causal parents are not unique and ordered."
}

const inexactPayload = (payload: FleetFactPayloadType, message: string) =>
  Effect.fail(
    new SchemaIssue.InvalidValue(
      { message: `A fleet fact payload is not exact: ${message}` },
      payload,
    ),
  )

function checkedSignedPayload(
  payload: FleetFactPayloadType,
): Effect.Effect<FleetFactSignedPayload, SchemaIssue.Issue> {
  const problem = expandedPartsProblem(payload)
  return problem === undefined
    ? Effect.succeed(signedFleetFactPayload(payload))
    : inexactPayload(payload, problem)
}

function expandFleetFactPayload(
  signed: FleetFactSignedPayload,
  context: FleetFactContext,
): Effect.Effect<FleetFactPayloadType, SchemaIssue.Issue> {
  const { assurance, stream } = signed
  const authoredAt = signed.authoredAt
  if (
    signed.observedAt === authoredAt ||
    signed.effectiveAt === authoredAt ||
    assurance.observedAt === authoredAt
  )
    return nonCanonical(signed, "a time repeats authoredAt.")
  if (
    assurance.verifierComputer !== undefined &&
    assurance.verifierComputer.computerId === context.author.computer.computerId
  )
    return nonCanonical(signed, "the verifier computer is its author.")
  if ((stream.streamId === undefined) === (stream.streamPrefix === undefined))
    return nonCanonical(signed, "the stream names its id twice or never.")
  if (stream.streamId?.endsWith(signed.recordRef) === true)
    return nonCanonical(signed, "the stream id is derivable.")
  return Effect.succeed({
    schemaVersion: FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
    registryVersion: FLEET_FACT_REGISTRY_VERSION,
    scope: context.scope,
    recordFamily: signed.recordFamily,
    recordSchemaVersion: signed.recordSchemaVersion,
    recordRef: signed.recordRef,
    payload: signed.payload,
    author: context.author,
    authorPolicy: context.authorPolicy,
    entitlement: context.entitlement,
    assurance: {
      kind: assurance.kind,
      basisRef: assurance.basisRef,
      basisDigest: assurance.basisDigest,
      verifierComputer: assurance.verifierComputer ?? context.author.computer,
      observedAt: assurance.observedAt ?? authoredAt,
    },
    retention: context.retention,
    causalParents: signed.causalParents.map(factRefOf),
    stream: {
      streamId:
        stream.streamId ?? `${stream.streamPrefix ?? ""}${signed.recordRef}`,
      sequence: stream.sequence,
      previousFact:
        stream.previousFact === null ? null : factRefOf(stream.previousFact),
    },
    observedAt: signed.observedAt ?? authoredAt,
    effectiveAt: signed.effectiveAt ?? authoredAt,
    authoredAt,
  })
}

const ExpandedPayloadTarget = Schema.declare(
  (input): input is FleetFactPayloadType =>
    Predicate.isObject(input) &&
    "schemaVersion" in input &&
    input.schemaVersion === FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
)

const FleetFactPayloadSchema = FleetFactSignedPayloadSchema.pipe(
  Schema.decodeTo(ExpandedPayloadTarget, {
    decode: SchemaGetter.transformEffect((signed) =>
      Effect.fail(
        new SchemaIssue.InvalidValue(
          {
            message:
              "A signed fleet fact payload reads back only inside its envelope, beside the context whose digest it signs.",
          },
          signed,
        ),
      ),
    ),
    encode: SchemaGetter.transformEffect(checkedSignedPayload),
  }),
)
export type FleetFactPayload = Schema.Schema.Type<typeof FleetFactPayloadSchema>

const FleetFactExpandedPayloadSchema = Schema.toType(FleetFactPayloadTypeStruct)

export const FleetFactPayloadTypeSchema = FleetFactExpandedPayloadSchema

const FleetFactEnvelopeTypeStruct = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FACT_ENVELOPE_SCHEMA_VERSION),
  factId: FleetSha256Schema,
  payload: FleetFactExpandedPayloadSchema,
  payloadDigest: FleetSha256Schema,
  signature: GatewayRegistryDetachedSignatureSchema,
}).check(
  Schema.makeFilter((envelope) => {
    if (envelope.factId !== envelope.payloadDigest) {
      return "Fleet fact identity must equal the canonical payload digest."
    }
    return envelope.signature.signedPayloadSha256 === envelope.payloadDigest
      ? undefined
      : "Fleet fact signature digest must equal the canonical payload digest."
  }),
)
type FleetFactEnvelopeType = Schema.Schema.Type<
  typeof FleetFactEnvelopeTypeStruct
>

const FleetFactCarriedEnvelopeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FACT_ENVELOPE_SCHEMA_VERSION),
  factId: FleetSha256Schema,
  context: CarriedFleetFactContextSchema,
  payload: FleetFactSignedPayloadSchema,
  keyId: Schema.optionalKey(
    GatewayRegistryDetachedSignatureSchema.fields.keyId,
  ),
  signature: GatewayRegistryDetachedSignatureSchema.fields.signatureMultibase,
})
type FleetFactCarriedEnvelope = Schema.Schema.Type<
  typeof FleetFactCarriedEnvelopeSchema
>

function carriedEnvelopeBeside(
  envelope: FleetFactEnvelopeType,
): Omit<FleetFactCarriedEnvelope, "payload"> {
  const carried: Types.Mutable<Omit<FleetFactCarriedEnvelope, "payload">> = {
    schemaVersion: FLEET_FACT_ENVELOPE_SCHEMA_VERSION,
    factId: envelope.factId,
    context: carriedFleetFactContext(fleetFactContextOf(envelope.payload)),
    signature: envelope.signature.signatureMultibase,
  }
  if (derivedSigningKeyId(envelope.payload.author) !== envelope.signature.keyId)
    carried.keyId = envelope.signature.keyId
  return carried
}

function encodedFleetFactEnvelopeWith(
  envelope: FleetFactEnvelopeType,
  encodedPayload: GatewayUnknownValue,
): GatewayUnknownValue {
  return { ...carriedEnvelopeBeside(envelope), payload: encodedPayload }
}

const inexactEnvelope = (envelope: GatewayUnknownValue, message: string) =>
  Effect.fail(new SchemaIssue.InvalidValue({ message }, envelope))

function expandFleetFactEnvelope(
  carried: FleetFactCarriedEnvelope,
): Effect.Effect<FleetFactEnvelopeType, SchemaIssue.Issue> {
  const context = fleetFactContextCarried(carried.context)
  if (
    context === undefined ||
    fleetFactContextDigest(context) !== carried.payload.context
  )
    return inexactEnvelope(
      carried,
      "A fleet fact envelope's context is not the one its payload signs.",
    )
  const derivedKeyId = derivedSigningKeyId(context.author)
  const keyId = carried.keyId ?? derivedKeyId
  if (keyId === undefined || carried.keyId === derivedKeyId)
    return inexactEnvelope(
      carried,
      "A fleet fact envelope must name its signing key exactly when it cannot be derived.",
    )
  return expandFleetFactPayload(carried.payload, context).pipe(
    Effect.map((payload) => {
      payloadContextDigests.set(payload, carried.payload.context)
      return {
        schemaVersion: FLEET_FACT_ENVELOPE_SCHEMA_VERSION,
        factId: carried.factId,
        payload,
        payloadDigest: carried.factId,
        signature: {
          algorithm: "Ed25519" as const,
          keyId,
          signedPayloadSha256: carried.factId,
          signatureMultibase: carried.signature,
        },
      }
    }),
  )
}

const isExpandedSignature = Schema.is(GatewayRegistryDetachedSignatureSchema)

function checkedCarriedEnvelope(
  envelope: FleetFactEnvelopeType,
): Effect.Effect<FleetFactCarriedEnvelope, SchemaIssue.Issue> {
  if (
    envelope.payloadDigest !== envelope.factId ||
    envelope.signature.signedPayloadSha256 !== envelope.factId ||
    !isExpandedSignature(envelope.signature)
  )
    return inexactEnvelope(
      envelope,
      "Fleet fact identity, payload digest and signature digest must be one exact value.",
    )
  return checkedSignedPayload(envelope.payload).pipe(
    Effect.map((payload) => ({
      ...carriedEnvelopeBeside(envelope),
      payload,
    })),
  )
}

const ExpandedEnvelopeTarget = Schema.declare(
  (input): input is FleetFactEnvelopeType =>
    Predicate.isObject(input) &&
    "schemaVersion" in input &&
    input.schemaVersion === FLEET_FACT_ENVELOPE_SCHEMA_VERSION,
)

export const FleetFactCompactEnvelopeCodec =
  FleetFactCarriedEnvelopeSchema.pipe(
    Schema.decodeTo(ExpandedEnvelopeTarget, {
      decode: SchemaGetter.transformEffect(expandFleetFactEnvelope),
      encode: SchemaGetter.transformEffect(checkedCarriedEnvelope),
    }),
  )

const FleetFactExpandedEnvelopeSchema = Schema.toType(
  FleetFactEnvelopeTypeStruct,
)

export const FleetFactEnvelopeSchema = Schema.Union([
  FleetFactCompactEnvelopeCodec,
  FleetFactExpandedEnvelopeSchema,
]).annotate(SIGNED_CONTRACT_BODY)
export type FleetFactEnvelope = Schema.Schema.Type<
  typeof FleetFactEnvelopeSchema
>

export const FleetFactEnvelopeTypeSchema = FleetFactExpandedEnvelopeSchema

export const FleetFrontierStreamSchema = Schema.Struct({
  streamId: FleetCanonicalIdSchema,
  contiguousSequence: FleetNonNegativeIntegerSchema,
  contiguousFact: Schema.NullOr(FleetFactRefSchema),
}).check(
  Schema.makeFilter((stream) =>
    (stream.contiguousSequence === 0) !== (stream.contiguousFact === null)
      ? "An empty frontier stream must omit its contiguous fact and a non-empty stream must name it."
      : undefined,
  ),
)
export type FleetFrontierStream = Schema.Schema.Type<
  typeof FleetFrontierStreamSchema
>

export const FleetFrontierGapSchema = Schema.Struct({
  streamId: FleetCanonicalIdSchema,
  fromSequence: FleetPositiveIntegerSchema,
  toSequence: FleetPositiveIntegerSchema,
}).check(
  Schema.makeFilter((gap) =>
    gap.toSequence < gap.fromSequence
      ? "A frontier gap cannot end before it starts."
      : undefined,
  ),
)
export type FleetFrontierGap = Schema.Schema.Type<typeof FleetFrontierGapSchema>

export const FleetHeldStreamSchema = Schema.Struct({
  authorComputerId: ComputerIdentityRefSchema.fields.computerId,
  streamId: FleetCanonicalIdSchema,
  sequence: FleetNonNegativeIntegerSchema,
})
export type FleetHeldStream = Schema.Schema.Type<typeof FleetHeldStreamSchema>
export type FleetHeldStreamRef = Omit<FleetHeldStream, "sequence">
export const fleetHeldStreamKey = (input: {
  readonly authorComputerId: string
  readonly streamId: string
}) => `${input.authorComputerId}/${input.streamId}`
export const FleetHeldStreamsSchema = Schema.Array(FleetHeldStreamSchema).check(
  Schema.makeFilter((held) =>
    orderedUnique(held.map(fleetHeldStreamKey))
      ? undefined
      : "Held streams must be unique and ordered by author computer and stream.",
  ),
)

const FrontierStreamsSchema = Schema.Array(FleetFrontierStreamSchema).check(
  Schema.isMaxLength(FLEET_FRONTIER_MAX_STREAMS),
  Schema.makeFilter((streams) =>
    orderedUnique(streams.map(({ streamId }) => streamId))
      ? undefined
      : "Frontier streams must be unique and lexically ordered.",
  ),
)
const FrontierGapsSchema = Schema.Array(FleetFrontierGapSchema).check(
  Schema.isMaxLength(FLEET_FRONTIER_MAX_GAPS),
  Schema.makeFilter((gaps) => {
    const keys = gaps.map(
      ({ streamId, fromSequence }) =>
        `${streamId}:${fromSequence.toString().padStart(16, "0")}`,
    )
    if (!orderedUnique(keys)) {
      return "Frontier gaps must be unique and canonically ordered."
    }
    for (let index = 1; index < gaps.length; index += 1) {
      const previous = gaps[index - 1]
      const current = gaps[index]
      if (previous === undefined || current === undefined) {
        return "Frontier gaps must be fully defined."
      }
      if (
        previous.streamId === current.streamId &&
        current.fromSequence <= previous.toSequence
      ) {
        return "Frontier gaps for one stream must not overlap."
      }
    }
    return undefined
  }),
)

export const FleetFactFrontierSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FACT_FRONTIER_SCHEMA_VERSION),
  frontierId: FleetSha256Schema,
  scope: FleetFactScopeSchema,
  sourceComputer: ComputerIdentityRefSchema,
  streams: FrontierStreamsSchema,
  gaps: FrontierGapsSchema,
  admittedSetDigest: FleetSha256Schema,
  lawFrontierDigest: FleetSha256Schema,
  entitlementFrontierDigest: FleetSha256Schema,
  observedAt: SpaceTimestampSchema,
})
  .check(
    Schema.makeFilter((frontier) => {
      const byStream = new Map(
        frontier.streams.map((stream) => [stream.streamId, stream]),
      )
      return frontier.gaps.some((gap) => {
        const stream = byStream.get(gap.streamId)
        return (
          stream === undefined || gap.fromSequence <= stream.contiguousSequence
        )
      })
        ? "Frontier gaps must follow a named stream's contiguous sequence."
        : undefined
    }),
  )
  .annotate(KEPT_EXACT_CONTRACT_BODY)
export type FleetFactFrontier = Schema.Schema.Type<
  typeof FleetFactFrontierSchema
>

export const FleetFactFrontierAcknowledgementSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    FLEET_FACT_FRONTIER_ACKNOWLEDGEMENT_SCHEMA_VERSION,
  ),
  acknowledgementId: FleetSha256Schema,
  frontier: FleetFactFrontierSchema,
  acknowledgingComputer: ComputerIdentityRefSchema,
  factComplete: Schema.Boolean,
  contentComplete: Schema.Boolean,
  achievedDurableCopies: FleetNonNegativeIntegerSchema,
  acknowledgedAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((acknowledgement) =>
    acknowledgement.contentComplete && !acknowledgement.factComplete
      ? "Content-complete acknowledgement requires a fact-complete frontier."
      : undefined,
  ),
)
export type FleetFactFrontierAcknowledgement = Schema.Schema.Type<
  typeof FleetFactFrontierAcknowledgementSchema
>

export const FleetFactTombstoneSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FACT_TOMBSTONE_SCHEMA_VERSION),
  tombstoneId: FleetSha256Schema,
  scope: FleetFactScopeSchema,
  recordFamily: FleetFactRecordFamilySchema,
  recordRef: FleetFactRecordIdSchema,
  authorityFact: FleetFactRefSchema,
  lawFrontierDigest: FleetSha256Schema,
  retention: FleetFactRetentionPolicyRefSchema,
  effectiveAt: SpaceTimestampSchema,
})
export type FleetFactTombstone = Schema.Schema.Type<
  typeof FleetFactTombstoneSchema
>

export const FleetFactAdmissionFailureCodeSchema = Schema.Literals([
  "author_not_eligible",
  "blob_corrupt",
  "blob_missing",
  "blob_not_entitled",
  "causal_gap",
  "certificate_revoked",
  "decompression_limit",
  "domain_rejected",
  "entitlement_missing",
  "equivocation",
  "identity_mismatch",
  "insufficient_assurance",
  "invalid_encoding",
  "rate_limited",
  "retention_refused",
  "scope_not_entitled",
  "signature_invalid",
  "size_limit",
  "stale_law",
  "stream_gap",
  "unsupported_schema",
])
export type FleetFactAdmissionFailureCode = Schema.Schema.Type<
  typeof FleetFactAdmissionFailureCodeSchema
>

export const FleetFactAdmissionResultSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(FLEET_FACT_ADMISSION_RESULT_SCHEMA_VERSION),
    status: Schema.Literal("admitted"),
    fact: FleetFactRefSchema,
    frontier: FleetFactFrontierSchema,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(FLEET_FACT_ADMISSION_RESULT_SCHEMA_VERSION),
    status: Schema.Literals(["deferred", "quarantined", "rejected"]),
    fact: FleetFactRefSchema,
    code: FleetFactAdmissionFailureCodeSchema,
    detailDigest: FleetSha256Schema,
    lastTrustedFrontier: Schema.NullOr(FleetFactFrontierSchema),
    retryAfterMs: Schema.NullOr(FleetNonNegativeIntegerSchema),
  }),
])
export type FleetFactAdmissionResult = Schema.Schema.Type<
  typeof FleetFactAdmissionResultSchema
>

export const FleetFactSyncLimitsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_FACT_SYNC_LIMITS_SCHEMA_VERSION),
  maximumCanonicalFactBytes: Schema.Literal(FLEET_FACT_MAX_CANONICAL_BYTES),
  maximumBatchFacts: Schema.Literal(FLEET_FACT_SYNC_MAX_BATCH_FACTS),
  maximumBatchBytes: Schema.Literal(FLEET_FACT_SYNC_MAX_BATCH_BYTES),
  maximumConcurrentRanges: Schema.Literal(
    FLEET_FACT_SYNC_MAX_CONCURRENT_RANGES,
  ),
  maximumRangesPerMinute: Schema.Literal(FLEET_FACT_SYNC_MAX_RANGES_PER_MINUTE),
  maximumFrontierStreams: Schema.Literal(FLEET_FRONTIER_MAX_STREAMS),
  maximumFrontierGaps: Schema.Literal(FLEET_FRONTIER_MAX_GAPS),
  maximumBlobBytes: Schema.Literal(FLEET_BLOB_MAX_BYTES),
  maximumBlobChunkBytes: Schema.Literal(FLEET_BLOB_MAX_CHUNK_BYTES),
  maximumBlobChunks: Schema.Literal(FLEET_BLOB_MAX_CHUNKS),
  maximumDecompressionRatio: Schema.Literal(FLEET_BLOB_MAX_DECOMPRESSION_RATIO),
})
export type FleetFactSyncLimits = Schema.Schema.Type<
  typeof FleetFactSyncLimitsSchema
>

export const FLEET_FACT_SYNC_LIMITS: FleetFactSyncLimits = {
  schemaVersion: FLEET_FACT_SYNC_LIMITS_SCHEMA_VERSION,
  maximumCanonicalFactBytes: FLEET_FACT_MAX_CANONICAL_BYTES,
  maximumBatchFacts: FLEET_FACT_SYNC_MAX_BATCH_FACTS,
  maximumBatchBytes: FLEET_FACT_SYNC_MAX_BATCH_BYTES,
  maximumConcurrentRanges: FLEET_FACT_SYNC_MAX_CONCURRENT_RANGES,
  maximumRangesPerMinute: FLEET_FACT_SYNC_MAX_RANGES_PER_MINUTE,
  maximumFrontierStreams: FLEET_FRONTIER_MAX_STREAMS,
  maximumFrontierGaps: FLEET_FRONTIER_MAX_GAPS,
  maximumBlobBytes: FLEET_BLOB_MAX_BYTES,
  maximumBlobChunkBytes: FLEET_BLOB_MAX_CHUNK_BYTES,
  maximumBlobChunks: FLEET_BLOB_MAX_CHUNKS,
  maximumDecompressionRatio: FLEET_BLOB_MAX_DECOMPRESSION_RATIO,
}

function decodedOncePerValue<A, E, R>(
  decode: (value: unknown) => Effect.Effect<A, E, R>,
) {
  const decoded = new WeakMap<object, A>()
  return (value: unknown): Effect.Effect<A, E, R> => {
    if (!Predicate.isObject(value)) return decode(value)
    const known = decoded.get(value)
    return known !== undefined
      ? Effect.succeed(known)
      : decode(value).pipe(
          Effect.tap((result) => Effect.sync(() => decoded.set(value, result))),
        )
  }
}
export const decodeFleetFactEnvelope = decodedOncePerValue(
  decodeUnknownEffectWithVersionGuard({
    schema: FleetFactEnvelopeSchema,
    schemaName: "FleetFactEnvelope",
    supportedVersion: FLEET_FACT_ENVELOPE_SCHEMA_VERSION,
  }),
)
const decodeFleetFactEnvelopeType = Schema.decodeUnknownEffect(
  FleetFactEnvelopeTypeSchema,
)
export const validateFleetFactEnvelope = (envelope: FleetFactEnvelope) =>
  decodeFleetFactEnvelopeType(envelope, { onExcessProperty: "error" })
const encodeCompactFleetFactEnvelopeSync = Schema.encodeSync(
  FleetFactCompactEnvelopeCodec,
)
export function storedFleetFactEnvelopeJson(envelope: FleetFactEnvelope) {
  const inline = envelope.payload.payload
  const hollow = encodeCompactFleetFactEnvelopeSync({
    ...envelope,
    payload: { ...envelope.payload, payload: { ...inline, value: null } },
  })
  return canonicalJson({
    ...hollow,
    payload: {
      ...hollow.payload,
      payload: { ...hollow.payload.payload, value: inline.value },
    },
  })
}
export const decodeFleetFactFrontier = decodedOncePerValue(
  decodeUnknownEffectWithVersionGuard({
    schema: FleetFactFrontierSchema,
    schemaName: "FleetFactFrontier",
    supportedVersion: FLEET_FACT_FRONTIER_SCHEMA_VERSION,
  }),
)
export const decodeFleetFactAdmissionResult =
  decodeUnknownEffectWithVersionGuard({
    schema: FleetFactAdmissionResultSchema,
    schemaName: "FleetFactAdmissionResult",
    supportedVersion: FLEET_FACT_ADMISSION_RESULT_SCHEMA_VERSION,
  })

export const encodeFleetFactPayload = Schema.encodeEffect(
  FleetFactPayloadSchema,
)
export const encodeFleetFactEnvelope = Schema.encodeEffect(
  FleetFactEnvelopeSchema,
)
export const encodeFleetFactFrontier = Schema.encodeEffect(
  FleetFactFrontierSchema,
)
export function fleetFactFrontierIdentityBytes(
  frontier: Omit<FleetFactFrontier, "frontierId">,
) {
  return new TextEncoder().encode(
    canonicalJson({
      schemaVersion: frontier.schemaVersion,
      scope: frontier.scope,
      sourceComputer: frontier.sourceComputer,
      streams: frontier.streams,
      gaps: frontier.gaps,
      admittedSetDigest: frontier.admittedSetDigest,
      lawFrontierDigest: frontier.lawFrontierDigest,
      entitlementFrontierDigest: frontier.entitlementFrontierDigest,
      observedAt: frontier.observedAt,
    }),
  )
}

export function canonicalFleetFactFrontierIdentityBytes(
  frontier: FleetFactFrontier,
) {
  return encodeFleetFactFrontier(frontier).pipe(
    Effect.map(fleetFactFrontierIdentityBytes),
  )
}

export function verifyFleetFactFrontierIdentity(input: {
  readonly frontier: FleetFactFrontier
}) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) =>
      canonicalFleetFactFrontierIdentityBytes(input.frontier).pipe(
        Effect.flatMap(crypto.sha256),
      ),
    ),
    Effect.map((digest) => digest === input.frontier.frontierId),
  )
}

export function canonicalFleetFactJsonBytes(
  value: FleetFactJsonValue,
  encoder?: CanonicalJsonEncoder,
) {
  const encode = encoder?.encode ?? canonicalJson
  return Schema.encodeEffect(FleetFactJsonValueSchema)(value).pipe(
    Effect.map((encoded) => new TextEncoder().encode(encode(encoded))),
  )
}

export function canonicalFleetFactPayloadJson(
  payload: FleetFactPayload,
  encoder?: CanonicalJsonEncoder,
) {
  return encodeFleetFactPayload(payload).pipe(
    Effect.map(encoder?.encode ?? canonicalJson),
  )
}

export function canonicalFleetFactPayloadBytes(
  payload: FleetFactPayload,
  encoder?: CanonicalJsonEncoder,
) {
  return canonicalFleetFactPayloadJson(payload, encoder).pipe(
    Effect.map((canonical) => new TextEncoder().encode(canonical)),
  )
}

export function fleetFactSignatureBytesOf(canonicalPayload: string) {
  return new TextEncoder().encode(
    `${FLEET_FACT_SIGNATURE_DOMAIN}\n${canonicalPayload}`,
  )
}

export function fleetFactSignatureBytes(payload: FleetFactPayload) {
  return canonicalFleetFactPayloadJson(payload).pipe(
    Effect.map(fleetFactSignatureBytesOf),
  )
}

const utf8 = new TextEncoder()

function sealedText(encoder: CanonicalJsonEncoder, value: GatewayUnknownValue) {
  return Effect.try({
    try: () => encoder.encodeKept(value),
    catch: (cause) =>
      cause instanceof CanonicalJsonError
        ? cause
        : new CanonicalJsonError({
            message: "A fleet fact must encode as canonical JSON.",
          }),
  })
}

export type FleetFactPayloadFrame = Omit<FleetFactPayload, "payload">

export type SealedFleetFactValue = {
  readonly value: FleetFactJsonValue
  readonly bytes: Uint8Array
  readonly encoder: CanonicalJsonEncoder
}

export type SealedFleetFactPayload = {
  readonly payload: FleetFactPayload
  readonly encodedPayload: GatewayUnknownValue
  readonly payloadText: string
  readonly payloadBytes: Uint8Array
  readonly encoder: CanonicalJsonEncoder
}

export function sealFleetFactValue(
  value: FleetFactJsonValue,
  encoder: CanonicalJsonEncoder = makeCanonicalJsonEncoder(),
) {
  return Schema.encodeEffect(FleetFactJsonValueSchema)(value).pipe(
    Effect.flatMap((encoded) =>
      sealedText(encoder, encoded).pipe(
        Effect.map(
          (text): SealedFleetFactValue => ({
            value: encoded,
            bytes: utf8.encode(text),
            encoder,
          }),
        ),
      ),
    ),
  )
}

export function sealFleetFactPayload(input: {
  readonly frame: FleetFactPayloadFrame
  readonly value: SealedFleetFactValue
}) {
  return Effect.gen(function* () {
    const crypto = yield* FleetEd25519Verifier
    const inline = {
      kind: "inline" as const,
      value: null,
      canonicalBytes: input.value.bytes.byteLength,
      contentDigest: yield* crypto.sha256(input.value.bytes),
    }
    const frame = yield* encodeFleetFactPayload(
      { ...input.frame, payload: inline },
      { onExcessProperty: "error" },
    )
    const payload: FleetFactPayload = {
      ...input.frame,
      payload: { ...inline, value: input.value.value },
    }
    const encodedPayload = {
      ...frame,
      payload: { ...frame.payload, value: input.value.value },
    }
    const payloadText = yield* sealedText(input.value.encoder, encodedPayload)
    return {
      payload,
      encodedPayload,
      payloadText,
      payloadBytes: utf8.encode(payloadText),
      encoder: input.value.encoder,
    } satisfies SealedFleetFactPayload
  })
}

export function signSealedFleetFact<E>(input: {
  readonly sealed: SealedFleetFactPayload
  readonly keyId: string
  readonly sign: (canonicalPayload: string) => Effect.Effect<string, E>
}) {
  return Effect.gen(function* () {
    const crypto = yield* FleetEd25519Verifier
    const factId = yield* crypto.sha256(input.sealed.payloadBytes)
    const signature = {
      algorithm: "Ed25519" as const,
      keyId: input.keyId,
      signedPayloadSha256: factId,
      signatureMultibase: yield* input.sign(input.sealed.payloadText),
    }
    const envelope: FleetFactEnvelope = {
      schemaVersion: FLEET_FACT_ENVELOPE_SCHEMA_VERSION,
      factId,
      payload: input.sealed.payload,
      payloadDigest: factId,
      signature,
    }
    return {
      envelope,
      envelopeJson: yield* sealedText(
        input.sealed.encoder,
        encodedFleetFactEnvelopeWith(envelope, input.sealed.encodedPayload),
      ),
    }
  })
}

export type FleetEd25519VerifierRuntime = {
  readonly sha256: (
    bytes: Uint8Array,
  ) => Effect.Effect<`sha256:${string}`, FleetEd25519VerifierError>
  readonly verifyEd25519: (input: {
    readonly payload: Uint8Array
    readonly publicKeyMultibase: string
    readonly signature: string
  }) => Effect.Effect<boolean, FleetEd25519VerifierError>
}

export class FleetEd25519VerifierError extends Data.TaggedError(
  "FleetEd25519VerifierError",
)<{
  readonly operation: "sha256" | "import_public_key" | "verify_signature"
  readonly cause: GatewayUnknownValue
}> {}

export class FleetEd25519Verifier extends Context.Service<
  FleetEd25519Verifier,
  FleetEd25519VerifierRuntime
>()("@outer/gate/FleetEd25519Verifier") {}

export type FleetFactIntegrityResult =
  | { readonly status: "valid"; readonly fact: FleetFactRef }
  | {
      readonly status: "invalid"
      readonly code:
        | "identity_mismatch"
        | "invalid_encoding"
        | "signature_invalid"
        | "size_limit"
      readonly detail: string
    }

export function verifyFleetFactEnvelopeIntegrity(input: {
  readonly envelope: FleetFactEnvelope
  readonly signingKey: {
    readonly keyId: string
    readonly publicKeyMultibase: string
  }
}) {
  return canonicalFleetFactPayloadJson(input.envelope.payload).pipe(
    Effect.flatMap((canonicalPayloadJson) =>
      verifyCanonicalFleetFactEnvelopeIntegrity({
        ...input,
        canonicalPayloadJson,
      }),
    ),
  )
}

export function verifyCanonicalFleetFactEnvelopeIntegrity(input: {
  readonly envelope: FleetFactEnvelope
  readonly signingKey: {
    readonly keyId: string
    readonly publicKeyMultibase: string
  }
  readonly canonicalPayloadJson: string
  readonly canonicalPayload?: Uint8Array
  readonly payloadDigest?: string
}) {
  return Effect.gen(function* () {
    const canonicalPayload =
      input.canonicalPayload ?? utf8.encode(input.canonicalPayloadJson)
    if (canonicalPayload.byteLength > FLEET_FACT_MAX_CANONICAL_BYTES) {
      return {
        status: "invalid",
        code: "size_limit",
        detail: "The canonical fact payload exceeds the fixed byte bound.",
      }
    }
    const crypto = yield* FleetEd25519Verifier
    const payloadDigest =
      input.payloadDigest ?? (yield* crypto.sha256(canonicalPayload))
    if (
      payloadDigest !== input.envelope.payloadDigest ||
      payloadDigest !== input.envelope.factId ||
      payloadDigest !== input.envelope.signature.signedPayloadSha256
    ) {
      return {
        status: "invalid",
        code: "identity_mismatch",
        detail:
          "Fact identity, payload digest, and signature digest must match canonical bytes.",
      }
    }
    const factPayload = input.envelope.payload.payload
    if (factPayload.kind === "inline") {
      const inlineBytes = new TextEncoder().encode(
        canonicalJson(factPayload.value),
      )
      if (
        inlineBytes.byteLength !== factPayload.canonicalBytes ||
        (yield* crypto.sha256(inlineBytes)) !== factPayload.contentDigest
      ) {
        return {
          status: "invalid",
          code: "invalid_encoding",
          detail:
            "Inline fact content must match its canonical byte length and digest.",
        }
      }
    }
    if (input.envelope.signature.keyId !== input.signingKey.keyId) {
      return {
        status: "invalid",
        code: "signature_invalid",
        detail:
          "The Ed25519 signature does not verify for the canonical fact payload.",
      }
    }
    return (yield* crypto.verifyEd25519({
      payload: fleetFactSignatureBytesOf(input.canonicalPayloadJson),
      publicKeyMultibase: input.signingKey.publicKeyMultibase,
      signature: input.envelope.signature.signatureMultibase,
    }))
      ? {
          status: "valid",
          fact: {
            factId: input.envelope.factId,
            payloadDigest: input.envelope.payloadDigest,
          },
        }
      : {
          status: "invalid",
          code: "signature_invalid",
          detail:
            "The Ed25519 signature does not verify for the canonical fact payload.",
        }
  })
}

export function fleetFactScopesEqual(
  left: FleetFactScope,
  right: FleetFactScope,
): boolean {
  return sameCanonicalValue(left, right)
}

export const FLEET_PROJECTION_FRONTIER_STAMP_SCHEMA_VERSION =
  "fleet-projection-frontier-stamp.v1" as const

/**
 * The exact admitted fact frontier a local projection read was answered
 * under. Every paired-app list read carries one stamp so a consumer can tell
 * a live local projection from a frontier-bounded one, see its source computer and
 * gaps, and never mistake a cached page for current authority. An
 * `unavailable` stamp is typed truth, never a guess: the read stays
 * entry-local because no admitted frontier binds it.
 */
export const FleetProjectionFrontierStampSchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(
      FLEET_PROJECTION_FRONTIER_STAMP_SCHEMA_VERSION,
    ),
    kind: Schema.Literal("admitted"),
    assurance: Schema.Literal("local_admitted_projection"),
    sourceComputer: ComputerIdentityRefSchema,
    frontierId: FleetSha256Schema,
    lawFrontierDigest: FleetSha256Schema,
    entitlementFrontierDigest: FleetSha256Schema,
    admittedSetDigest: FleetSha256Schema,
    gaps: FrontierGapsSchema,
    frontierObservedAt: SpaceTimestampSchema,
    observedAt: SpaceTimestampSchema,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(
      FLEET_PROJECTION_FRONTIER_STAMP_SCHEMA_VERSION,
    ),
    kind: Schema.Literal("unavailable"),
    assurance: Schema.Literal("entry_local_projection"),
    sourceComputer: ComputerIdentityRefSchema,
    reason: Schema.Literals([
      "owner_not_fleet_scoped",
      "certified_author_missing",
      "frontier_unavailable",
    ]),
    observedAt: SpaceTimestampSchema,
  }),
]).annotate({ identifier: "FleetProjectionFrontierStamp" })
export type FleetProjectionFrontierStamp = Schema.Schema.Type<
  typeof FleetProjectionFrontierStampSchema
>
