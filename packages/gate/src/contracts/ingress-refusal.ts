import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import { Schema } from "effect"

export const INGRESS_REFUSAL_SCHEMA_VERSION = "ingress-refusal.v1" as const

const ReferenceSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
const FingerprintSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
const NonNegativeSafeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)
const TimestampSchema = Schema.String.check(
  Schema.makeFilter((value) => {
    const epochMs = Date.parse(value)
    return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value
      ? undefined
      : "Expected a canonical UTC ISO timestamp."
  }),
)

const IngressRefusalProofProofRefSchema = ReferenceSchema

export const IngressRefusalProofSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({
    kind: Schema.Literal("digest"),
    digest: FingerprintSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("reference"),
    proofRef: IngressRefusalProofProofRefSchema,
  }),
])
export type IngressRefusalProof = Schema.Schema.Type<
  typeof IngressRefusalProofSchema
>

const AuthenticatedSourceFields = {
  ownerPrincipalRef: ReferenceSchema,
  sourceInstanceRef: ReferenceSchema,
  source: Schema.Struct({
    bundle: ReferenceSchema,
    event: ReferenceSchema,
    surfaceFingerprint: FingerprintSchema,
    payloadSchemaFingerprint: FingerprintSchema,
  }),
} as const

const RefusalRecordFields = {
  schemaVersion: Schema.Literal(INGRESS_REFUSAL_SCHEMA_VERSION),
  refusalId: ReferenceSchema,
  contentFingerprint: FingerprintSchema,
  recordedAt: TimestampSchema,
} as const

const RefusalInputFields = {
  schemaVersion: Schema.Literal(INGRESS_REFUSAL_SCHEMA_VERSION),
  recordedAt: TimestampSchema,
} as const

const AuthenticationRefusalFields = {
  kind: Schema.Literal("authentication"),
  attemptRef: ReferenceSchema,
  sourceRef: ReferenceSchema,
  proof: IngressRefusalProofSchema,
  diagnostic: Schema.Literals([
    "credential_missing",
    "credential_invalid",
    "signature_invalid",
    "source_not_registered",
    "source_revoked",
    "authentication_policy_refused",
  ]),
} as const

const SchemaRefusalFields = {
  kind: Schema.Literal("schema"),
  ...AuthenticatedSourceFields,
  attemptRef: ReferenceSchema,
  payloadDigest: FingerprintSchema,
  proof: IngressRefusalProofSchema,
  diagnostic: Schema.Literals([
    "decode_failed",
    "excess_property",
    "required_field_missing",
    "type_mismatch",
    "identity_extraction_failed",
  ]),
} as const

const SizeRefusalFields = {
  kind: Schema.Literal("size"),
  ...AuthenticatedSourceFields,
  attemptRef: ReferenceSchema,
  payloadDigest: FingerprintSchema,
  proof: IngressRefusalProofSchema,
  limitBytes: NonNegativeSafeIntegerSchema,
  actualBytes: NonNegativeSafeIntegerSchema,
} as const

const IdentityConflictRefusalFields = {
  kind: Schema.Literal("identity_conflict"),
  ...AuthenticatedSourceFields,
  identity: Schema.Struct({
    namespace: ReferenceSchema,
    externalEventId: ReferenceSchema,
    revisionId: ReferenceSchema,
  }),
  existingArrivalId: ReferenceSchema,
  existingContentFingerprint: FingerprintSchema,
  candidateContentFingerprint: FingerprintSchema,
  existingPayloadDigest: FingerprintSchema,
  candidatePayloadDigest: FingerprintSchema,
} as const

export const IngressRefusalInputSchema = Schema.Union([
  Schema.Struct({
    ...RefusalInputFields,
    ...AuthenticationRefusalFields,
  }),
  Schema.Struct({
    ...RefusalInputFields,
    ...SchemaRefusalFields,
  }),
  Schema.Struct({
    ...RefusalInputFields,
    ...SizeRefusalFields,
  }),
  Schema.Struct({
    ...RefusalInputFields,
    ...IdentityConflictRefusalFields,
  }),
]).annotate({ identifier: "IngressRefusalInput" })
export type IngressRefusalInput = Schema.Schema.Type<
  typeof IngressRefusalInputSchema
>

export const IngressRefusalSchema = Schema.Union([
  Schema.Struct({
    ...RefusalRecordFields,
    ...AuthenticationRefusalFields,
  }),
  Schema.Struct({
    ...RefusalRecordFields,
    ...SchemaRefusalFields,
  }),
  Schema.Struct({
    ...RefusalRecordFields,
    ...SizeRefusalFields,
  }),
  Schema.Struct({
    ...RefusalRecordFields,
    ...IdentityConflictRefusalFields,
  }),
]).annotate({ identifier: "IngressRefusal" })
export type IngressRefusal = Schema.Schema.Type<typeof IngressRefusalSchema>

export const decodeIngressRefusalInput = Schema.decodeUnknownSync(
  IngressRefusalInputSchema,
)
export const decodeIngressRefusal = decodeUnknownSyncWithVersionGuard({
  schema: IngressRefusalSchema,
  schemaName: "IngressRefusal",
  supportedVersion: INGRESS_REFUSAL_SCHEMA_VERSION,
})
export const encodeIngressRefusal = Schema.encodeSync(IngressRefusalSchema)
