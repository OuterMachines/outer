import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import { TaskRefSchema } from "@outer/gate/contracts/task"
import { Schema } from "effect"

export const INGRESS_ARRIVAL_SCHEMA_VERSION = "ingress-arrival.v1" as const

const ReferenceSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
const FingerprintSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
const PositiveSafeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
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

const IngressArrivalPayloadContentAddressSchema = FingerprintSchema

export const IngressArrivalPayloadSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("inline_json"),
    digest: FingerprintSchema,
    sizeBytes: NonNegativeSafeIntegerSchema,
    value: Schema.MutableJson,
  }),
  Schema.Struct({
    kind: Schema.Literal("object_ref"),
    digest: FingerprintSchema,
    sizeBytes: NonNegativeSafeIntegerSchema,
    objectRef: Schema.Struct({
      namespace: Schema.Literal("ingress"),
      contentAddress: IngressArrivalPayloadContentAddressSchema,
      bytes: NonNegativeSafeIntegerSchema,
      mediaType: Schema.optional(Schema.Literal("application/json")),
    }),
  }),
])
export type IngressArrivalPayload = Schema.Schema.Type<
  typeof IngressArrivalPayloadSchema
>

const IngressArrivalCausationRootArrivalIdSchema = ReferenceSchema
const IngressArrivalCausationParentArrivalIdSchema = ReferenceSchema
const IngressArrivalCausationRootArrivalNested2IdSchema = ReferenceSchema
const IngressArrivalCausationParentArrivalNested2IdSchema = ReferenceSchema
const IngressArrivalCausationProviderIdSchema = ReferenceSchema

export const IngressArrivalCausationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("exact"),
    rootArrivalId: IngressArrivalCausationRootArrivalIdSchema,
    parentArrivalId: IngressArrivalCausationParentArrivalIdSchema,
    sourceTaskRef: TaskRefSchema,
    depth: NonNegativeSafeIntegerSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("provider_correlated"),
    rootArrivalId: IngressArrivalCausationRootArrivalNested2IdSchema,
    parentArrivalId: IngressArrivalCausationParentArrivalNested2IdSchema,
    sourceTaskRef: TaskRefSchema,
    providerIdNamespace: ReferenceSchema,
    providerId: IngressArrivalCausationProviderIdSchema,
    depth: NonNegativeSafeIntegerSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("external_root"),
    depth: Schema.Literal(0),
  }),
  Schema.Struct({
    kind: Schema.Literal("unknown"),
    depth: Schema.Literal(0),
  }),
])
export type IngressArrivalCausation = Schema.Schema.Type<
  typeof IngressArrivalCausationSchema
>

const IngressArrivalSharedFields = {
  schemaVersion: Schema.Literal(INGRESS_ARRIVAL_SCHEMA_VERSION),
  taskWebhook: Schema.optional(
    Schema.Struct({
      taskId: ReferenceSchema,
      triggerKey: ReferenceSchema,
      spaceId: ReferenceSchema,
      sourceJson: Schema.String,
    }),
  ),
  ownerPrincipalRef: ReferenceSchema,
  sourceInstanceRef: ReferenceSchema,
  connectionRef: Schema.NullOr(ReferenceSchema),
  artifact: Schema.Struct({
    publisher: ReferenceSchema,
    publisherGeneration: PositiveSafeIntegerSchema,
    artifactFingerprint: Schema.NullOr(FingerprintSchema),
  }),
  source: Schema.Struct({
    delivery: Schema.optional(Schema.Literals(["day", "until_accepted"])),
    bundle: ReferenceSchema,
    event: ReferenceSchema,
    surfaceFingerprint: FingerprintSchema,
    payloadSchemaFingerprint: FingerprintSchema,
  }),
  identity: Schema.Struct({
    namespace: ReferenceSchema,
    externalEventId: ReferenceSchema,
    revisionId: ReferenceSchema,
  }),
  occurredAt: TimestampSchema,
  receivedAt: TimestampSchema,
  subject: ReferenceSchema,
  exchange: Schema.NullOr(ReferenceSchema),
  actor: Schema.NullOr(Schema.MutableJson),
  payload: IngressArrivalPayloadSchema,
  trust: Schema.Struct({
    sourceAuthenticationRef: ReferenceSchema,
    providerProofRef: Schema.NullOr(ReferenceSchema),
    taint: Schema.Literals(["external", "host"]),
  }),
  configuration: Schema.Struct({
    artifactGeneration: PositiveSafeIntegerSchema,
    runtimeGeneration: PositiveSafeIntegerSchema,
    subscription: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("host"),
      }),
      Schema.Struct({
        kind: Schema.Literal("provider_effective"),
        generation: PositiveSafeIntegerSchema,
        fingerprint: FingerprintSchema,
        state: Schema.Literal("effective"),
      }),
    ]),
  }),
  causation: IngressArrivalCausationSchema,
} as const

export const IngressArrivalAdmissionInputSchema = Schema.Struct({
  ...IngressArrivalSharedFields,
})
export type IngressArrivalAdmissionInput = Schema.Schema.Type<
  typeof IngressArrivalAdmissionInputSchema
>

const IngressArrivalArrivalIdSchema = ReferenceSchema

export const IngressArrivalSchema = Schema.Struct({
  ...IngressArrivalSharedFields,
  arrivalId: IngressArrivalArrivalIdSchema,
  contentFingerprint: FingerprintSchema,
})
export type IngressArrival = Schema.Schema.Type<typeof IngressArrivalSchema>

export const decodeIngressArrivalAdmissionInput = Schema.decodeUnknownSync(
  IngressArrivalAdmissionInputSchema,
)
export const decodeIngressArrival = decodeUnknownSyncWithVersionGuard({
  schema: IngressArrivalSchema,
  schemaName: "IngressArrival",
  supportedVersion: INGRESS_ARRIVAL_SCHEMA_VERSION,
})
export const encodeIngressArrival = Schema.encodeSync(IngressArrivalSchema)
