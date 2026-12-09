import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import type { AppEventType } from "@outer/gate"
import {
  decodeServedWakeSelector,
  SERVED_WAKE_SELECTOR_SCHEMA_VERSION,
  type ServedWakeSelector,
  ServedWakeSelectorSchema,
} from "@outer/gate/contracts/correlation"
import { Effect, Schema, SchemaGetter, Struct } from "effect"

import { Protocol } from "#services/protocol/index"
import {
  RuntimeTriggerProviderService,
  type RuntimeTriggerProviderServiceApi,
} from "#services/trigger/service"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export const TRIGGER_SURFACE_SCHEMA_VERSION = "trigger-surface.v1" as const
const PREPARED_TRIGGER_SURFACE_SCHEMA_VERSION =
  "prepared-trigger-surface.v1" as const

const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
const TriggerProtocolBoundaryValueSchema = Schema.Unknown
type TriggerProtocolBoundaryValue = Schema.Schema.Type<
  typeof TriggerProtocolBoundaryValueSchema
>

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const NullableString = Schema.NullOr(Schema.String)

const SOURCE_ID_PATTERN = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/
const PAYLOAD_PATH_PATTERN =
  /^[A-Za-z][A-Za-z0-9_]*(?:\[\])?(?:\.[A-Za-z][A-Za-z0-9_]*(?:\[\])?)*$/
const FORBIDDEN_PATH_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
])
const SHA256_PATTERN = /^sha256:[a-f0-9]{64}$/
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/
const REFERENCE_PATTERN = /^[\x21-\x7e]{1,192}$/
const MAX_SCHEMA_BYTES = 256 * 1024
const MAX_SUBSCRIPTION_SCHEMA_BYTES = 8 * 1024
const MAX_CURSOR_SCHEMA_BYTES = 8 * 1024
const MAX_INLINE_PAYLOAD_BYTES = 32 * 1024
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024
const MAX_REGEX_BYTES = 256
const MAX_REGEX_SCALARS = 128

const SourceIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(SOURCE_ID_PATTERN),
)
const IdentityNamespaceSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(192),
  Schema.isPattern(SOURCE_ID_PATTERN),
)
const ReferenceSchema = Schema.String.check(Schema.isPattern(REFERENCE_PATTERN))
const Sha256Schema = Schema.String.check(Schema.isPattern(SHA256_PATTERN))
const TimestampSchema = Schema.String.check(
  Schema.isPattern(ISO_TIMESTAMP_PATTERN),
)
const PositiveSafeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer",
  ),
)
export const TriggerPayloadPathSchema = Schema.String.check(
  Schema.isMaxLength(256),
  Schema.isPattern(PAYLOAD_PATH_PATTERN),
  Schema.makeFilter((path) => {
    const segments = path.split(".")
    if (segments.length > 16) return "Payload paths have at most 16 segments"
    const forbidden = segments.find((segment) =>
      FORBIDDEN_PATH_SEGMENTS.has(segment.replace(/\[\]$/, "")),
    )
    return forbidden
      ? `Payload paths cannot contain the ${forbidden} segment`
      : undefined
  }),
)
const DisplayNameSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
)
const DescriptionSchema = Schema.String.check(Schema.isMaxLength(1024))
const ExactIdentityStringSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
export const TriggerBoundedPatternSchema = Schema.String.check(
  Schema.makeFilter((pattern) => boundedPatternIssue(pattern)),
)
export const TriggerBoundedRegexSchema = TriggerBoundedPatternSchema.check(
  Schema.makeFilter((pattern) => boundedRegexDialectIssue(pattern)),
)

export type TriggerJsonScalar = null | boolean | number | string
export type TriggerJsonValue =
  | TriggerJsonScalar
  | ReadonlyArray<TriggerJsonValue>
  | { readonly [key: string]: TriggerJsonValue }

type BoundedJsonValueSchema = {
  readonly "x-outer-json": {
    readonly maxDepth: number
    readonly maxNodes: number
  }
}
type NullJsonSchema = {
  readonly type: "null"
}
type BooleanJsonSchema = {
  readonly type: "boolean"
  readonly enum?: ReadonlyArray<boolean> | undefined
}
type StringJsonSchema = {
  readonly type: "string"
  readonly minLength?: number | undefined
  readonly maxLength: number
  readonly enum?: ReadonlyArray<string> | undefined
  readonly pattern?: string | undefined
  readonly format?: "date-time" | "uri" | "uuid" | undefined
}
type NumericJsonSchema = {
  readonly type: "integer" | "number"
  readonly minimum?: number | undefined
  readonly maximum?: number | undefined
  readonly enum?: ReadonlyArray<number> | undefined
}
type ArrayJsonSchema = {
  readonly type: "array"
  readonly items: BoundedJsonSchema
  readonly minItems?: number | undefined
  readonly maxItems: number
}
type ObjectJsonSchema = {
  readonly type: "object"
  readonly properties: Readonly<Record<string, BoundedJsonSchema>>
  readonly required?: ReadonlyArray<string> | undefined
  readonly additionalProperties: false
}
type OneOfJsonSchema = {
  readonly oneOf: ReadonlyArray<BoundedJsonSchema>
}

export type BoundedJsonSchema =
  | BoundedJsonValueSchema
  | NullJsonSchema
  | BooleanJsonSchema
  | StringJsonSchema
  | NumericJsonSchema
  | ArrayJsonSchema
  | ObjectJsonSchema
  | OneOfJsonSchema

const JsonSchemaLength = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(1_048_576),
)
const JsonSchemaArrayLength = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(10_000),
)

const BoundedJsonSchemaNodeSchema: Schema.Codec<BoundedJsonSchema> =
  Schema.suspend(
    (): Schema.Codec<BoundedJsonSchema> =>
      // SAFETY: Schema.suspend ties this recursive union to the manually recursive BoundedJsonSchema contract; every branch is represented below.
      Schema.Union([
        Schema.Struct({
          "x-outer-json": Schema.Struct({
            maxDepth: Schema.Number.check(
              Schema.isInt(),
              Schema.isGreaterThanOrEqualTo(1),
              Schema.isLessThanOrEqualTo(64),
            ),
            maxNodes: Schema.Number.check(
              Schema.isInt(),
              Schema.isGreaterThanOrEqualTo(1),
              Schema.isLessThanOrEqualTo(100_000),
            ),
          }),
        }),
        Schema.Struct({
          type: Schema.Literal("null"),
        }),
        Schema.Struct({
          type: Schema.Literal("boolean"),
          enum: Schema.optional(Schema.Array(Schema.Boolean)),
        }),
        Schema.Struct({
          type: Schema.Literal("string"),
          minLength: Schema.optional(JsonSchemaLength),
          maxLength: JsonSchemaLength,
          enum: Schema.optional(Schema.Array(Schema.String)),
          pattern: Schema.optional(TriggerBoundedRegexSchema),
          format: Schema.optional(
            Schema.Literals(["date-time", "uri", "uuid"]),
          ),
        }),
        Schema.Struct({
          type: Schema.Literals(["integer", "number"]),
          minimum: Schema.optional(Schema.Number.check(Schema.isFinite())),
          maximum: Schema.optional(Schema.Number.check(Schema.isFinite())),
          enum: Schema.optional(
            Schema.Array(Schema.Number.check(Schema.isFinite())),
          ),
        }),
        Schema.Struct({
          type: Schema.Literal("array"),
          items: BoundedJsonSchemaNodeSchema,
          minItems: Schema.optional(JsonSchemaArrayLength),
          maxItems: JsonSchemaArrayLength,
        }),
        Schema.Struct({
          type: Schema.Literal("object"),
          properties: Schema.Record(Schema.String, BoundedJsonSchemaNodeSchema),
          required: Schema.optional(Schema.Array(Schema.String)),
          additionalProperties: Schema.Literal(false),
        }),
        Schema.Struct({
          oneOf: Schema.Array(BoundedJsonSchemaNodeSchema).check(
            Schema.isMinLength(2),
            Schema.isMaxLength(16),
          ),
        }),
      ]) as Schema.Codec<BoundedJsonSchema>,
  )

const boundedJsonSchemaCheck = SchemaGetter.checkEffect<BoundedJsonSchema>(
  (schema) => Effect.succeed(boundedJsonSchemaIssue(schema)),
)

export const BoundedJsonSchemaSchema = BoundedJsonSchemaNodeSchema.pipe(
  Schema.decode({
    decode: boundedJsonSchemaCheck,
    encode: boundedJsonSchemaCheck,
  }),
)

export type TriggerBoundedJsonSchema = Schema.Schema.Type<
  typeof BoundedJsonSchemaSchema
>

export const TriggerValuePathSchema = Schema.Struct({
  path: TriggerPayloadPathSchema,
  type: Schema.Literals(["string", "integer", "number", "boolean"]),
})
export type TriggerValuePath = Schema.Schema.Type<typeof TriggerValuePathSchema>

export const TriggerMatchScalarSchema = Schema.Union([
  Schema.Boolean,
  Schema.Number.check(Schema.isFinite()),
  Schema.String,
])
export type TriggerMatchScalar = Schema.Schema.Type<
  typeof TriggerMatchScalarSchema
>

export const TriggerMatchablePathSchema = Schema.Struct({
  path: TriggerPayloadPathSchema,
  type: Schema.Literals(["string", "integer", "number", "boolean"]),
  cardinality: Schema.Literals(["one", "many"]),
  operators: Schema.Array(
    Schema.Literals(["eq", "in", "prefix", "glob", "regex", "exists"]),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
  case: Schema.optional(Schema.Literals(["sensitive", "fold_ascii"])),
  enum: Schema.optional(
    Schema.Array(TriggerMatchScalarSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(256),
    ),
  ),
  resolver: Schema.optional(ReferenceSchema),
})
export type TriggerMatchablePath = Schema.Schema.Type<
  typeof TriggerMatchablePathSchema
>

export const TriggerAddressingSchema = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("always"),
  }),
  Schema.Struct({
    mode: Schema.Literal("direct_only"),
    conversationKind: TriggerValuePathSchema,
    directValues: Schema.Array(TriggerMatchScalarSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(16),
    ),
  }),
  Schema.Struct({
    mode: Schema.Literal("mention"),
    text: TriggerValuePathSchema,
    handle: Schema.Struct({
      resolver: ReferenceSchema,
    }),
    tokenBoundary: Schema.Literal("identifier"),
  }),
])
export type TriggerAddressing = Schema.Schema.Type<
  typeof TriggerAddressingSchema
>

export const TriggerCadenceBoundsSchema = Schema.Struct({
  minIntervalSeconds: PositiveSafeIntegerSchema,
  defaultIntervalSeconds: PositiveSafeIntegerSchema,
  maxIntervalSeconds: PositiveSafeIntegerSchema,
}).check(
  Schema.makeFilter((cadence) =>
    cadence.minIntervalSeconds <= cadence.defaultIntervalSeconds &&
    cadence.defaultIntervalSeconds <= cadence.maxIntervalSeconds &&
    cadence.maxIntervalSeconds <= 31_536_000
      ? undefined
      : "Cadence must satisfy min <= default <= max <= 31536000",
  ),
)
export type TriggerCadenceBounds = Schema.Schema.Type<
  typeof TriggerCadenceBoundsSchema
>

export const TriggerRateBudgetSchema = Schema.Struct({
  scope: Schema.Literal("connection"),
  requests: PositiveSafeIntegerSchema,
  perSeconds: PositiveSafeIntegerSchema,
  burst: PositiveSafeIntegerSchema,
}).check(
  Schema.makeFilter((budget) =>
    budget.perSeconds <= 86_400 && budget.burst <= budget.requests
      ? undefined
      : "Rate budget requires perSeconds <= 86400 and burst <= requests",
  ),
)
export type TriggerRateBudget = Schema.Schema.Type<
  typeof TriggerRateBudgetSchema
>

const TriggerDeliveryModeBaseSchema = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("webhook"),
    upstream: Schema.Literals([
      "ack_after_arrival_commit",
      "best_effort_pre_arrival",
    ]),
  }),
  Schema.Struct({
    mode: Schema.Literal("poll"),
    operation: ReferenceSchema,
    cursorSchema: BoundedJsonSchemaSchema,
    cadence: TriggerCadenceBoundsSchema,
    upstream: Schema.Literal("cursor_atomic_with_arrivals"),
  }),
  Schema.Struct({
    mode: Schema.Literal("stream"),
    operation: ReferenceSchema,
    resumeSchema: BoundedJsonSchemaSchema,
    upstream: Schema.Literals([
      "resume_after_arrival_commit",
      "best_effort_pre_arrival",
    ]),
  }),
  Schema.Struct({
    mode: Schema.Literal("host"),
    sourceService: ReferenceSchema,
    upstream: Schema.Literal("host_transactional_emit"),
  }),
])

export const TriggerDeliveryModeSchema = TriggerDeliveryModeBaseSchema.check(
  Schema.makeFilter((delivery) => {
    if (
      delivery.mode === "poll" &&
      boundedJsonSchemaIssue(delivery.cursorSchema, {
        documentMaxBytes: MAX_CURSOR_SCHEMA_BYTES,
        maxDepth: 8,
        maxNodes: 128,
        maxStringLength: 4096,
        maxArrayLength: 256,
      })
    ) {
      return "Poll cursor schema exceeds cursor bounds"
    }
    if (
      delivery.mode === "stream" &&
      boundedJsonSchemaIssue(delivery.resumeSchema, {
        documentMaxBytes: MAX_CURSOR_SCHEMA_BYTES,
        maxDepth: 8,
        maxNodes: 128,
        maxStringLength: 4096,
        maxArrayLength: 256,
      })
    ) {
      return "Stream resume schema exceeds cursor bounds"
    }
    return undefined
  }),
)
export type TriggerDeliveryMode = Schema.Schema.Type<
  typeof TriggerDeliveryModeSchema
>

export const TriggerCausationSupportSchema = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("returned_provider_ids"),
    providerIdNamespace: IdentityNamespaceSchema,
  }),
  Schema.Struct({
    mode: Schema.Literal("host_verifiable_self_origin"),
    actorId: TriggerValuePathSchema,
    selfActorResolver: ReferenceSchema,
  }),
  Schema.Struct({
    mode: Schema.Literal("none"),
  }),
])
export type TriggerCausationSupport = Schema.Schema.Type<
  typeof TriggerCausationSupportSchema
>

const TriggerSourceExampleSchema = Schema.Struct({
  name: SourceIdSchema,
  payload: Schema.MutableJson,
  expected: Schema.Struct({
    externalEventId: ExactIdentityStringSchema,
    revisionId: ExactIdentityStringSchema,
    subject: ExactIdentityStringSchema,
    exchange: Schema.optional(ExactIdentityStringSchema),
    actorId: Schema.optional(ExactIdentityStringSchema),
  }),
})

const TriggerSourceCommonFields = {
  bundle: SourceIdSchema,
  event: SourceIdSchema,
  displayName: DisplayNameSchema,
  description: Schema.optional(DescriptionSchema),
  payloadSchema: BoundedJsonSchemaSchema,
  payloadLimits: Schema.Struct({
    maxInlineBytes: PositiveSafeIntegerSchema,
    maxBytes: PositiveSafeIntegerSchema,
  }),
  subject: TriggerValuePathSchema,
  files: Schema.optional(
    Schema.Struct({ path: TriggerPayloadPathSchema }).annotate({
      description:
        "Where this source's payload holds the files a message carries: an array its payload schema declares as triggerDeliveredFilesJsonSchema, never under a list. The app names each file's path on the message's attachments, inside its own data folder; the Gateway keeps each file and writes this array itself, as each file's name, mediaType, sizeBytes, sha256 and the placeholder the app gave it, an audio file's transcript or the reason it has none as untranscribed, and drops anything the app put there. The files reach every Task a run of this source creates or messages.",
    }),
  ),
  actor: Schema.optional(
    Schema.Struct({
      id: TriggerValuePathSchema,
      name: Schema.optional(TriggerValuePathSchema),
      linkedSetting: Schema.optional(
        ReferenceSchema.annotate({
          description:
            "The key of a person's own settings of this plugin that lists the actor ids that person linked as theirs. A delivery from one of them may be that person's own turn; any other sender's is content.",
        }),
      ),
      linkAction: Schema.optional(
        ReferenceSchema.annotate({
          description:
            "The id of this plugin's user action that adds an account to the caller's linkedSetting. A person's pairing route runs this action and no other.",
        }),
      ),
      linkedAccount: Schema.optional(
        Schema.Literal(true).annotate({
          description:
            "true when a person's accounts of this plugin are named by the actor id they send from, such as the phone number a texting account texts from: a delivery from the login of one of a person's accounts may be that person's own turn, as one listed in linkedSetting is.",
        }),
      ),
      idNormalization: Schema.optional(
        Schema.Struct({
          lowercase: Schema.optional(Schema.Boolean),
          stripPrefix: Schema.optional(
            Schema.String.check(
              Schema.isMinLength(1),
              Schema.isMaxLength(64),
              Schema.makeFilter((pattern) => {
                try {
                  new RegExp(`^(?:${pattern})`, "u")
                  return undefined
                } catch {
                  return "stripPrefix must be a regular expression."
                }
              }),
            ),
          ),
        }).annotate({
          description:
            "How this plugin writes one actor id: trimmed, lowercased when lowercase is set, and with a leading match of the stripPrefix regular expression removed. A sender and a person's linked ids are compared in this form.",
        }),
      ),
    }),
  ),
  identity: Schema.Struct({
    namespace: IdentityNamespaceSchema,
    externalEventId: TriggerValuePathSchema,
    revisionId: Schema.optional(TriggerValuePathSchema),
  }),
  matchable: Schema.Array(TriggerMatchablePathSchema).check(
    Schema.isMaxLength(128),
  ),
  subscriptionSchema: BoundedJsonSchemaSchema,
  forwarding: Schema.optional(Schema.Literal("until_accepted")).annotate({
    description:
      "Keep a received event addressed to a remote Task until the Task accepts it. Other sources expire after a day.",
  }),
  delivery: Schema.Array(TriggerDeliveryModeSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4),
  ),
  rateBudget: Schema.optional(TriggerRateBudgetSchema),
  causation: TriggerCausationSupportSchema,
  requires: Schema.optional(
    Schema.Struct({
      secretRefs: Schema.optional(
        Schema.Array(ReferenceSchema).check(Schema.isMaxLength(64)),
      ),
      scopes: Schema.optional(
        Schema.Array(ReferenceSchema).check(Schema.isMaxLength(64)),
      ),
    }),
  ),
  context: Schema.optional(
    Schema.Struct({
      reads: Schema.Array(ReferenceSchema).check(
        Schema.isMaxLength(64),
        Schema.makeFilter((reads) => duplicateIssue(reads, "context read")),
      ),
    }),
  ),
  egress: Schema.Array(ReferenceSchema).check(Schema.isMaxLength(64)),
  examples: Schema.Array(TriggerSourceExampleSchema).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(8),
  ),
}

const EventTriggerSourceSchema = Schema.Struct({
  ...TriggerSourceCommonFields,
  shape: Schema.Literal("event"),
  exchange: Schema.optional(TriggerValuePathSchema),
  reply: Schema.optional(ReferenceSchema),
})

const TurnTriggerSourceSchema = Schema.Struct({
  ...TriggerSourceCommonFields,
  shape: Schema.Literal("turn"),
  exchange: TriggerValuePathSchema,
  addressing: TriggerAddressingSchema,
  reply: ReferenceSchema,
})

export const TriggerSourceSchema = Schema.Union([
  EventTriggerSourceSchema,
  TurnTriggerSourceSchema,
]).check(Schema.makeFilter((source) => triggerSourceIssue(source)))
export type TriggerSource = Schema.Schema.Type<typeof TriggerSourceSchema>

export const TriggerSurfaceContributionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TRIGGER_SURFACE_SCHEMA_VERSION),
  sources: Schema.Array(TriggerSourceSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(256),
  ),
}).check(
  Schema.makeFilter((contribution) =>
    duplicateIssue(
      contribution.sources.map(
        (source) => `${source.bundle}\u0000${source.event}`,
      ),
      "source identity",
    ),
  ),
)
export type TriggerSurfaceContribution = Schema.Schema.Type<
  typeof TriggerSurfaceContributionSchema
>

export const PreparedTriggerDeliverySchemaFingerprintSchema = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("poll"),
    operation: ReferenceSchema,
    cursorSchemaFingerprint: Sha256Schema,
  }),
  Schema.Struct({
    mode: Schema.Literal("stream"),
    operation: ReferenceSchema,
    resumeSchemaFingerprint: Sha256Schema,
  }),
])
export type PreparedTriggerDeliverySchemaFingerprint = Schema.Schema.Type<
  typeof PreparedTriggerDeliverySchemaFingerprintSchema
>

export const PreparedTriggerSourceFingerprintSchema = Schema.Struct({
  bundle: SourceIdSchema,
  event: SourceIdSchema,
  surfaceFingerprint: Sha256Schema,
  payloadSchemaFingerprint: Sha256Schema,
  subscriptionSchemaFingerprint: Sha256Schema,
  deliverySchemaFingerprints: Schema.Array(
    PreparedTriggerDeliverySchemaFingerprintSchema,
  ).check(Schema.isMaxLength(2)),
})
export type PreparedTriggerSourceFingerprint = Schema.Schema.Type<
  typeof PreparedTriggerSourceFingerprintSchema
>

export const PreparedTriggerSurfaceContributionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PREPARED_TRIGGER_SURFACE_SCHEMA_VERSION),
  contribution: TriggerSurfaceContributionSchema,
  contributionFingerprint: Sha256Schema,
  sourceFingerprints: Schema.Array(
    PreparedTriggerSourceFingerprintSchema,
  ).check(Schema.isMinLength(1), Schema.isMaxLength(256)),
}).check(
  Schema.makeFilter((prepared) => {
    const contributionIdentities = prepared.contribution.sources.map(
      (source) => `${source.bundle}\u0000${source.event}`,
    )
    const fingerprintIdentities = prepared.sourceFingerprints.map(
      (source) => `${source.bundle}\u0000${source.event}`,
    )
    if (
      contributionIdentities.length !== fingerprintIdentities.length ||
      contributionIdentities.some(
        (identity, index) => fingerprintIdentities[index] !== identity,
      )
    ) {
      return "Prepared trigger source fingerprints must exactly follow contribution source order"
    }
    return duplicateIssue(
      fingerprintIdentities,
      "prepared source fingerprint identity",
    )
  }),
)
export type PreparedTriggerSurfaceContribution = Schema.Schema.Type<
  typeof PreparedTriggerSurfaceContributionSchema
>

export const PROVIDER_TRIGGER_CANDIDATE_SCHEMA_VERSION =
  "provider-trigger-candidate.v1" as const
export const PROVIDER_TRIGGER_CANDIDATE_MAX_INLINE_BYTES =
  MAX_INLINE_PAYLOAD_BYTES
export const PROVIDER_TRIGGER_CANDIDATE_MAX_PAYLOAD_BYTES = MAX_PAYLOAD_BYTES

export const ProviderTriggerSourceRefSchema = Schema.Struct({
  bundle: SourceIdSchema,
  event: SourceIdSchema,
  surfaceFingerprint: Sha256Schema,
})
export type ProviderTriggerSourceRef = Schema.Schema.Type<
  typeof ProviderTriggerSourceRefSchema
>

export const ProviderCandidateIdentitySchema = Schema.Struct({
  externalEventId: Schema.Union([
    ExactIdentityStringSchema,
    Schema.Number.check(
      Schema.isInt(),
      Schema.makeFilter((value) =>
        Number.isSafeInteger(value) ? undefined : "Expected a safe integer",
      ),
    ),
  ]),
  revisionId: Schema.optional(
    Schema.Union([
      ExactIdentityStringSchema,
      Schema.Number.check(
        Schema.isInt(),
        Schema.makeFilter((value) =>
          Number.isSafeInteger(value) ? undefined : "Expected a safe integer",
        ),
      ),
    ]),
  ),
})
export type ProviderCandidateIdentity = Schema.Schema.Type<
  typeof ProviderCandidateIdentitySchema
>

export const ProviderCandidatePayloadSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("inline_json"),
    value: Schema.MutableJson,
  }).check(
    Schema.makeFilter((payload) =>
      canonicalJsonBytes(payload.value) <= MAX_INLINE_PAYLOAD_BYTES
        ? undefined
        : "Inline provider candidate payload exceeds 32768 bytes",
    ),
  ),
  Schema.Struct({
    kind: Schema.Literal("source_boundary_upload"),
    uploadRef: ReferenceSchema,
    contentAddress: Sha256Schema,
    sizeBytes: PositiveSafeIntegerSchema.check(
      Schema.isLessThanOrEqualTo(MAX_PAYLOAD_BYTES),
    ),
  }),
])
export type ProviderCandidatePayload = Schema.Schema.Type<
  typeof ProviderCandidatePayloadSchema
>

/**
 * Internal post-authentication adapter value. This is not an external ingress
 * ABI and does not authenticate its caller. Source adapters may construct it
 * only after their source-specific credential, installed-artifact/runtime
 * generation, actor, proof, and capability-ceiling checks have succeeded.
 */
export const ProviderTriggerCandidateSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PROVIDER_TRIGGER_CANDIDATE_SCHEMA_VERSION),
  source: ProviderTriggerSourceRefSchema,
  artifactFingerprint: Sha256Schema,
  runtimeGeneration: PositiveSafeIntegerSchema,
  identity: ProviderCandidateIdentitySchema,
  occurredAt: Schema.optional(TimestampSchema),
  payload: ProviderCandidatePayloadSchema,
  providerProofRef: Schema.optional(ReferenceSchema),
})
export type ProviderTriggerCandidate = Schema.Schema.Type<
  typeof ProviderTriggerCandidateSchema
>

export const ProviderSubscriptionSetSchema = Schema.Struct({
  schemaVersion: Schema.Literal("provider-subscription-set.v1"),
  connectionBindingId: ReferenceSchema,
  source: ProviderTriggerSourceRefSchema,
  generation: PositiveSafeIntegerSchema,
  fingerprint: Sha256Schema,
  subscription: Schema.MutableJson,
  cadence: Schema.optional(TriggerCadenceBoundsSchema),
  rateBudget: Schema.optional(TriggerRateBudgetSchema),
}).check(
  Schema.makeFilter((subscription) =>
    canonicalJsonBytes(subscription.subscription) <=
    MAX_SUBSCRIPTION_SCHEMA_BYTES
      ? undefined
      : "Provider subscription value exceeds 8192 bytes",
  ),
)
export type ProviderSubscriptionSet = Schema.Schema.Type<
  typeof ProviderSubscriptionSetSchema
>

export const ProviderSubscriptionDiagnosticSchema = Schema.Struct({
  code: ReferenceSchema,
  message: Schema.String.check(Schema.isMaxLength(1024)),
})
export type ProviderSubscriptionDiagnostic = Schema.Schema.Type<
  typeof ProviderSubscriptionDiagnosticSchema
>

export const ProviderSubscriptionAcknowledgementSchema = Schema.Struct({
  schemaVersion: Schema.Literal("provider-subscription-acknowledgement.v1"),
  connectionBindingId: ReferenceSchema,
  source: ProviderTriggerSourceRefSchema,
  generation: PositiveSafeIntegerSchema,
  fingerprint: Sha256Schema,
  outcome: Schema.Literals(["effective", "refused"]),
  diagnostic: Schema.optional(ProviderSubscriptionDiagnosticSchema),
})
export type ProviderSubscriptionAcknowledgement = Schema.Schema.Type<
  typeof ProviderSubscriptionAcknowledgementSchema
>

export const ProviderCursorSchema = Schema.Struct({
  schemaVersion: Schema.Literal("provider-cursor.v1"),
  kind: Schema.Literals(["poll_cursor", "stream_resume"]),
  value: Schema.NullOr(Schema.MutableJson),
}).check(
  Schema.makeFilter((cursor) =>
    canonicalJsonBytes(cursor.value) <= MAX_CURSOR_SCHEMA_BYTES
      ? undefined
      : "Provider cursor value exceeds 8192 bytes",
  ),
)
export type ProviderCursor = Schema.Schema.Type<typeof ProviderCursorSchema>

export const ProviderPollRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal("provider-poll-request.v1"),
  subscription: ProviderSubscriptionSetSchema,
  cursor: ProviderCursorSchema,
})
export type ProviderPollRequest = Schema.Schema.Type<
  typeof ProviderPollRequestSchema
>

export const ProviderPollResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal("provider-poll-result.v1"),
  candidates: Schema.Array(ProviderTriggerCandidateSchema).check(
    Schema.isMaxLength(1000),
  ),
  nextCursor: ProviderCursorSchema,
})
export type ProviderPollResult = Schema.Schema.Type<
  typeof ProviderPollResultSchema
>

export const ProviderEgressRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal("provider-egress-request.v1"),
  connectionBindingId: ReferenceSchema,
  source: ProviderTriggerSourceRefSchema,
  operation: ReferenceSchema,
  effectKey: Sha256Schema,
  input: Schema.MutableJson,
})
export type ProviderEgressRequest = Schema.Schema.Type<
  typeof ProviderEgressRequestSchema
>

export const ProviderEgressResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal("provider-egress-result.v1"),
  effectKey: Sha256Schema,
  providerCorrelation: Schema.optional(
    Schema.Struct({
      namespace: IdentityNamespaceSchema,
      providerId: ExactIdentityStringSchema,
      tokens: Schema.optional(
        Schema.Array(
          Schema.Struct({
            name: ReferenceSchema,
            value: ExactIdentityStringSchema,
          }),
        ).check(Schema.isMaxLength(32)),
      ),
    }),
  ),
  output: Schema.optional(Schema.MutableJson),
}).check(
  Schema.makeFilter((result) => {
    const tokens = result.providerCorrelation?.tokens ?? []
    return new Set(tokens.map(({ name }) => name)).size === tokens.length
      ? undefined
      : "Provider correlation token names must be unique."
  }),
)
export type ProviderEgressResult = Schema.Schema.Type<
  typeof ProviderEgressResultSchema
>

export const ProviderSurfaceHandshakeSchema = Schema.Struct({
  schemaVersion: Schema.Literal("provider-surface-handshake.v1"),
  artifactFingerprint: Sha256Schema,
  runtimeGeneration: PositiveSafeIntegerSchema,
  sources: Schema.Array(ProviderTriggerSourceRefSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(256),
  ),
}).check(
  Schema.makeFilter((handshake) =>
    duplicateIssue(
      handshake.sources.map(
        (source) => `${source.bundle}\u0000${source.event}`,
      ),
      "handshake source identity",
    ),
  ),
)
export type ProviderSurfaceHandshake = Schema.Schema.Type<
  typeof ProviderSurfaceHandshakeSchema
>

export const ProviderRuntimeRealizeRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal("provider-runtime-realize-request.v1"),
  connectionBindingId: ReferenceSchema,
  artifactFingerprint: Sha256Schema,
  runtimeGeneration: PositiveSafeIntegerSchema,
})
export type ProviderRuntimeRealizeRequest = Schema.Schema.Type<
  typeof ProviderRuntimeRealizeRequestSchema
>

export const ProviderCandidateEmissionResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal("provider-candidate-emission-result.v1"),
  accepted: Schema.Literal(true),
})
export type ProviderCandidateEmissionResult = Schema.Schema.Type<
  typeof ProviderCandidateEmissionResultSchema
>

const decodeTriggerSurfaceContributionStrict = Schema.decodeUnknownSync(
  TriggerSurfaceContributionSchema,
)
const decodeProviderTriggerCandidateStrict = Schema.decodeUnknownSync(
  ProviderTriggerCandidateSchema,
)
const decodeProviderSubscriptionSetStrict = Schema.decodeUnknownSync(
  ProviderSubscriptionSetSchema,
)
const decodeProviderSubscriptionAcknowledgementStrict =
  Schema.decodeUnknownSync(ProviderSubscriptionAcknowledgementSchema)
const decodeProviderCursorStrict =
  Schema.decodeUnknownSync(ProviderCursorSchema)
const decodeProviderPollRequestStrict = Schema.decodeUnknownSync(
  ProviderPollRequestSchema,
)
const decodeProviderPollResultStrict = Schema.decodeUnknownSync(
  ProviderPollResultSchema,
)
const decodeProviderEgressRequestStrict = Schema.decodeUnknownSync(
  ProviderEgressRequestSchema,
)
const decodeProviderEgressResultStrict = Schema.decodeUnknownSync(
  ProviderEgressResultSchema,
)
const decodeProviderSurfaceHandshakeStrict = Schema.decodeUnknownSync(
  ProviderSurfaceHandshakeSchema,
)
const decodePreparedTriggerSurfaceContributionStrict = Schema.decodeUnknownSync(
  PreparedTriggerSurfaceContributionSchema,
)

const strictDecodeOptions = { onExcessProperty: "error" } as const

export const decodeTriggerSurfaceContribution = (
  value: TriggerProtocolBoundaryValue,
) => decodeTriggerSurfaceContributionStrict(value, strictDecodeOptions)
export const decodeProviderTriggerCandidate = (
  value: TriggerProtocolBoundaryValue,
) => decodeProviderTriggerCandidateStrict(value, strictDecodeOptions)
export const decodeProviderSubscriptionSet = (
  value: TriggerProtocolBoundaryValue,
) => decodeProviderSubscriptionSetStrict(value, strictDecodeOptions)
export const decodeProviderSubscriptionAcknowledgement = (
  value: TriggerProtocolBoundaryValue,
) => decodeProviderSubscriptionAcknowledgementStrict(value, strictDecodeOptions)
export const decodeProviderCursor = (value: TriggerProtocolBoundaryValue) =>
  decodeProviderCursorStrict(value, strictDecodeOptions)
export const decodeProviderPollRequest = (
  value: TriggerProtocolBoundaryValue,
) => decodeProviderPollRequestStrict(value, strictDecodeOptions)
export const decodeProviderPollResult = (value: TriggerProtocolBoundaryValue) =>
  decodeProviderPollResultStrict(value, strictDecodeOptions)
export const decodeProviderEgressRequest = (
  value: TriggerProtocolBoundaryValue,
) => decodeProviderEgressRequestStrict(value, strictDecodeOptions)
export const decodeProviderEgressResult = (
  value: TriggerProtocolBoundaryValue,
) => decodeProviderEgressResultStrict(value, strictDecodeOptions)
export const decodeProviderSurfaceHandshake = (
  value: TriggerProtocolBoundaryValue,
) => decodeProviderSurfaceHandshakeStrict(value, strictDecodeOptions)
export const decodePreparedTriggerSurfaceContribution = (
  value: TriggerProtocolBoundaryValue,
) => decodePreparedTriggerSurfaceContributionStrict(value, strictDecodeOptions)

const canonicalJson = sharedCanonicalJson

export function canonicalTriggerSurfaceJson(
  value: TriggerProtocolBoundaryValue,
): string {
  return canonicalJson(value)
}

export function triggerSurfaceFingerprint(value: TriggerProtocolBoundaryValue) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const bytes = new TextEncoder().encode(canonicalJson(value))
    const digest = yield* crypto.digest("SHA-256", bytes)
    return `sha256:${Hex.encode(digest)}`
  })
}

export function prepareTriggerSurfaceContribution(
  value: TriggerProtocolBoundaryValue,
) {
  return Effect.gen(function* () {
    const contribution = yield* Schema.decodeUnknownEffect(
      TriggerSurfaceContributionSchema,
    )(value, strictDecodeOptions)
    const sourceFingerprints = yield* Effect.all(
      contribution.sources.map((source) =>
        Effect.gen(function* () {
          const deliverySchemaFingerprints: Array<PreparedTriggerDeliverySchemaFingerprint> =
            []
          for (const delivery of source.delivery) {
            if (delivery.mode === "poll") {
              deliverySchemaFingerprints.push({
                mode: "poll",
                operation: delivery.operation,
                cursorSchemaFingerprint: yield* triggerSurfaceFingerprint(
                  delivery.cursorSchema,
                ),
              })
            }
            if (delivery.mode === "stream") {
              deliverySchemaFingerprints.push({
                mode: "stream",
                operation: delivery.operation,
                resumeSchemaFingerprint: yield* triggerSurfaceFingerprint(
                  delivery.resumeSchema,
                ),
              })
            }
          }
          return {
            bundle: source.bundle,
            event: source.event,
            surfaceFingerprint: yield* triggerSurfaceFingerprint(
              Struct.omit(source, ["forwarding"]),
            ),
            payloadSchemaFingerprint: yield* triggerSurfaceFingerprint(
              source.payloadSchema,
            ),
            subscriptionSchemaFingerprint: yield* triggerSurfaceFingerprint(
              source.subscriptionSchema,
            ),
            deliverySchemaFingerprints,
          }
        }),
      ),
    )
    return decodePreparedTriggerSurfaceContribution({
      schemaVersion: PREPARED_TRIGGER_SURFACE_SCHEMA_VERSION,
      contribution,
      contributionFingerprint: yield* triggerSurfaceFingerprint(contribution),
      sourceFingerprints,
    })
  })
}

export class ProviderSurfaceHandshakeMismatchError extends Error {
  readonly _tag = "ProviderSurfaceHandshakeMismatchError"

  constructor(
    readonly reason:
      | "artifact_fingerprint"
      | "unknown_source"
      | "missing_source"
      | "surface_fingerprint",
    message: string,
  ) {
    super(message)
    this.name = "ProviderSurfaceHandshakeMismatchError"
  }
}

export function verifyProviderSurfaceHandshake(input: {
  readonly installedArtifactFingerprint: string
  readonly prepared: PreparedTriggerSurfaceContribution
  readonly handshake: TriggerProtocolBoundaryValue
}) {
  return Effect.gen(function* () {
    const handshake = yield* Effect.try({
      try: () => decodeProviderSurfaceHandshake(input.handshake),
      catch: (cause) =>
        new ProviderSurfaceHandshakeMismatchError(
          "surface_fingerprint",
          `Provider surface handshake is invalid: ${String(cause)}`,
        ),
    })
    if (handshake.artifactFingerprint !== input.installedArtifactFingerprint) {
      return yield* Effect.fail(
        new ProviderSurfaceHandshakeMismatchError(
          "artifact_fingerprint",
          "Provider artifact fingerprint does not match the installed artifact.",
        ),
      )
    }
    const expected = new Map(
      input.prepared.sourceFingerprints.map((source) => [
        `${source.bundle}\u0000${source.event}`,
        source.surfaceFingerprint,
      ]),
    )
    for (const source of handshake.sources) {
      const identity = `${source.bundle}\u0000${source.event}`
      const expectedFingerprint = expected.get(identity)
      if (!expectedFingerprint) {
        return yield* Effect.fail(
          new ProviderSurfaceHandshakeMismatchError(
            "unknown_source",
            `Provider reported unknown trigger source ${source.bundle}/${source.event}.`,
          ),
        )
      }
      if (source.surfaceFingerprint !== expectedFingerprint) {
        return yield* Effect.fail(
          new ProviderSurfaceHandshakeMismatchError(
            "surface_fingerprint",
            `Provider trigger source ${source.bundle}/${source.event} does not match its prepared surface fingerprint.`,
          ),
        )
      }
      expected.delete(identity)
    }
    const missing = expected.keys().next()
    if (!missing.done) {
      const [bundle, event] = missing.value.split("\u0000")
      return yield* Effect.fail(
        new ProviderSurfaceHandshakeMismatchError(
          "missing_source",
          `Provider omitted prepared trigger source ${bundle}/${event}.`,
        ),
      )
    }
    return handshake
  })
}

export {
  decodeServedWakeSelector,
  SERVED_WAKE_SELECTOR_SCHEMA_VERSION,
  type ServedWakeSelector,
  ServedWakeSelectorSchema,
}

const TriggerProtocolValueRefSchema = Schema.Struct({
  id: Schema.Literal("outer.trigger"),
  version: Schema.Literal("1.0.0"),
})

export const TriggerSourceRefSchema = Schema.Struct({
  bundle: NonEmptyTrimmedString,
  event: NonEmptyTrimmedString,
})
export type TriggerSourceRef = Schema.Schema.Type<typeof TriggerSourceRefSchema>

const TriggerSourcePublisherSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("bundle"),
    bundleId: NonEmptyTrimmedString,
  }),
  Schema.Struct({
    kind: Schema.Literal("app_event_type"),
    eventTypeId: NonEmptyTrimmedString,
    appId: Schema.optional(NullableString),
    connectionId: Schema.optional(NullableString),
  }),
  Schema.Struct({
    kind: Schema.Literal("dynamic_source"),
    sourceKind: Schema.Literals([
      "app_socket_provider",
      "runtime_provider",
      "scheduler",
      "channel_provider",
    ]),
    sourceId: NonEmptyTrimmedString,
  }),
])

const PublishedTriggerSourceProvenanceSchema = Schema.Struct({
  publisher: TriggerSourcePublisherSchema,
})

export const PublishedTriggerSourceSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  kind: Schema.Literal("published_trigger_source"),
  protocol: TriggerProtocolValueRefSchema,
  name: NonEmptyTrimmedString,
  source: TriggerSourceRefSchema,
  origin: Schema.Literals(["prompt", "app_event", "root", "channel", "task"]),
  description: Schema.optional(Schema.String),
  matchSchema: Schema.optional(UnknownRecord),
  provenance: PublishedTriggerSourceProvenanceSchema,
})
export type PublishedTriggerSource = Schema.Schema.Type<
  typeof PublishedTriggerSourceSchema
>

export const SpacePromptTriggerReferenceSchema = Schema.Struct({
  id: NonEmptyTrimmedString,
  type: Schema.Literal("prompt"),
  match: Schema.Struct({
    kind: Schema.Literals(["prefix", "regex"]),
    value: NonEmptyTrimmedString,
  }),
})

export const SpaceAppEventTriggerReferenceSchema = Schema.Struct({
  id: NonEmptyTrimmedString,
  type: Schema.Literal("app_event"),
  appId: NonEmptyTrimmedString,
  event: NonEmptyTrimmedString,
})

export const SpaceChannelTriggerReferenceSchema = Schema.Struct({
  id: NonEmptyTrimmedString,
  type: Schema.Literal("channel"),
  channelId: Schema.optional(NonEmptyTrimmedString),
  event: Schema.optional(NonEmptyTrimmedString),
})

export const SpaceRootTriggerReferenceSchema = Schema.Struct({
  id: NonEmptyTrimmedString,
  type: Schema.Literal("root"),
  scheduleId: Schema.optional(NonEmptyTrimmedString),
})

export const SpaceTaskTriggerReferenceSchema = Schema.Struct({
  id: NonEmptyTrimmedString,
  type: Schema.Literal("task"),
  event: NonEmptyTrimmedString,
  taskId: Schema.optional(NonEmptyTrimmedString),
})

export const SpaceTriggerReferenceSchema = Schema.Union([
  SpacePromptTriggerReferenceSchema,
  SpaceAppEventTriggerReferenceSchema,
  SpaceChannelTriggerReferenceSchema,
  SpaceRootTriggerReferenceSchema,
  SpaceTaskTriggerReferenceSchema,
])
export type SpaceTriggerReferenceValue = Schema.Schema.Type<
  typeof SpaceTriggerReferenceSchema
>
export type SpaceTriggerReference = SpaceTriggerReferenceValue

export const SpaceTriggerEnvelopeSchema = Schema.Struct({
  trigger: SpaceTriggerReferenceSchema,
  origin: Schema.Literals(["prompt", "app_event", "root", "channel", "task"]),
  personId: NonEmptyTrimmedString,
  spaceId: NonEmptyTrimmedString,
  threadId: Schema.optional(NonEmptyTrimmedString),
  sessionId: Schema.optional(Schema.Never),
  runId: Schema.optional(NonEmptyTrimmedString),
  moduleHash: Schema.optional(NonEmptyTrimmedString),
  ownerAppConnectionId: Schema.optional(NullableString),
  ownerAppId: Schema.optional(NullableString),
  servedWakeSelector: Schema.optional(ServedWakeSelectorSchema),
  event: Schema.optional(
    Schema.Struct({
      type: NonEmptyTrimmedString,
      appId: Schema.optional(NullableString),
      connectionId: Schema.optional(NullableString),
      externalEventId: Schema.optional(Schema.NullOr(NonEmptyTrimmedString)),
      payload: Schema.optional(Schema.Unknown),
      metadata: Schema.optional(UnknownRecord),
    }),
  ),
  channel: Schema.optional(
    Schema.Struct({
      id: Schema.optional(NonEmptyTrimmedString),
      event: Schema.optional(NonEmptyTrimmedString),
    }),
  ),
  taskTree: Schema.optional(
    Schema.Struct({
      scheduleId: Schema.optional(NonEmptyTrimmedString),
    }),
  ),
  task: Schema.optional(
    Schema.Struct({
      taskId: NonEmptyTrimmedString,
      status: Schema.optional(NonEmptyTrimmedString),
    }),
  ),
  metadata: Schema.optional(UnknownRecord),
})
export type SpaceTriggerEnvelopeValue = Schema.Schema.Type<
  typeof SpaceTriggerEnvelopeSchema
>
export type SpaceTriggerEnvelope = SpaceTriggerEnvelopeValue

export const TriggerDescribeResultSchema = Schema.Struct({
  sources: Schema.mutable(Schema.Array(PublishedTriggerSourceSchema)),
})

export const TriggerDispatchResultSchema = Schema.Struct({
  accepted: Schema.Boolean,
  deliveryId: Schema.optional(NonEmptyTrimmedString),
})

export const decodePublishedTriggerSource = Schema.decodeUnknownSync(
  PublishedTriggerSourceSchema,
)

export function publishedTriggerSourceFromAppEventType(
  eventType: Pick<
    AppEventType,
    | "id"
    | "appId"
    | "connectionId"
    | "type"
    | "displayName"
    | "description"
    | "schema"
  >,
): PublishedTriggerSource {
  const bundle = eventType.appId?.trim() || eventType.connectionId?.trim()
  const sourceInput = {
    schemaVersion: 1,
    kind: "published_trigger_source",
    protocol: { id: "outer.trigger", version: "1.0.0" },
    name: eventType.displayName?.trim() || eventType.type,
    source: {
      bundle: bundle || eventType.id,
      event: eventType.type,
    },
    origin:
      eventType.type === "channel.message" || eventType.type === "message"
        ? "channel"
        : "app_event",
    provenance: {
      publisher: {
        kind: "app_event_type",
        eventTypeId: eventType.id,
        appId: eventType.appId,
        connectionId: eventType.connectionId,
      },
    },
  }
  if (eventType.description) {
    Object.assign(sourceInput, { description: eventType.description })
  }
  if (eventType.schema) {
    Object.assign(sourceInput, { matchSchema: eventType.schema })
  }
  return decodePublishedTriggerSource(sourceInput)
}

export const TriggerProtocol = Protocol.make({
  id: "outer.trigger",
  version: "1.0.0",
  summary:
    "Realizes integrity-pinned trigger sources, emits authenticated candidates, and performs declared egress.",
  operations: {
    realize: {
      summary:
        "Realize one connection against the installed static trigger surface.",
      request: ProviderRuntimeRealizeRequestSchema,
      response: ProviderSurfaceHandshakeSchema,
    },
    configure: {
      summary:
        "Apply one generation-fenced provider subscription set and acknowledge its exact identity.",
      request: ProviderSubscriptionSetSchema,
      response: ProviderSubscriptionAcknowledgementSchema,
    },
    poll: {
      summary:
        "Poll one configured source from its bounded cursor without host persistence authority.",
      request: ProviderPollRequestSchema,
      response: ProviderPollResultSchema,
    },
    emitCandidate: {
      summary:
        "Emit one authenticated source candidate without host routing authority.",
      request: ProviderTriggerCandidateSchema,
      response: ProviderCandidateEmissionResultSchema,
    },
    egress: {
      summary: "Perform one prepared, effect-keyed provider egress operation.",
      request: ProviderEgressRequestSchema,
      response: ProviderEgressResultSchema,
    },
  },
  runtimeService: RuntimeTriggerProviderService,
  authority: [],
})

const decodeSpaceTriggerEnvelopeStrict = Schema.decodeUnknownSync(
  SpaceTriggerEnvelopeSchema,
)

export const decodeSpaceTriggerEnvelope = (
  value: TriggerProtocolBoundaryValue,
) => decodeSpaceTriggerEnvelopeStrict(value, { onExcessProperty: "error" })

export { RuntimeTriggerProviderService, type RuntimeTriggerProviderServiceApi }

function canonicalJsonBytes(value: TriggerProtocolBoundaryValue): number {
  return new TextEncoder().encode(stableJson(value)).byteLength
}

const stableJson = sharedCanonicalJson

function duplicateIssue(
  values: ReadonlyArray<TriggerProtocolBoundaryValue>,
  label: string,
): string | undefined {
  const serialized = values.map(stableJson)
  return new Set(serialized).size === serialized.length
    ? undefined
    : `Duplicate ${label}`
}

function boundedPatternIssue(pattern: string): string | undefined {
  if (
    new TextEncoder().encode(pattern).byteLength > MAX_REGEX_BYTES ||
    Array.from(pattern).length > MAX_REGEX_SCALARS
  ) {
    return "Pattern exceeds 256 UTF-8 bytes or 128 Unicode scalar values"
  }
  return undefined
}

function boundedRegexDialectIssue(pattern: string): string | undefined {
  if (/\\[1-9]|\(\?(?:[=!]|<[=!]|R|0|&|\()|\(\?\{/.test(pattern)) {
    return "Regex uses a construct outside the bounded RE2-compatible dialect"
  }
  return undefined
}

function boundedRegexIssue(pattern: string): string | undefined {
  return boundedPatternIssue(pattern) ?? boundedRegexDialectIssue(pattern)
}

type BoundedSchemaValidationOptions = {
  readonly documentMaxBytes?: number
  readonly maxDepth?: number
  readonly maxNodes?: number
  readonly maxStringLength?: number
  readonly maxArrayLength?: number
}

function boundedJsonSchemaIssue(
  schema: BoundedJsonSchema,
  options: BoundedSchemaValidationOptions = {},
): string | undefined {
  const documentMaxBytes = options.documentMaxBytes ?? MAX_SCHEMA_BYTES
  const maxDepth = options.maxDepth ?? 16
  const maxNodes = options.maxNodes ?? 1024
  const maxStringLength = options.maxStringLength ?? 1_048_576
  const maxArrayLength = options.maxArrayLength ?? 10_000
  if (canonicalJsonBytes(schema) > documentMaxBytes) {
    return `JSON schema exceeds ${documentMaxBytes} canonical bytes`
  }

  let nodes = 0
  const visit = (
    node: BoundedJsonSchema,
    depth: number,
  ): string | undefined => {
    nodes += 1
    if (nodes > maxNodes) return `JSON schema exceeds ${maxNodes} nodes`
    if (depth > maxDepth) return `JSON schema exceeds depth ${maxDepth}`
    if ("x-outer-json" in node) return undefined
    if ("oneOf" in node) {
      if (node.oneOf.some((branch) => "oneOf" in branch)) {
        return "oneOf cannot directly contain oneOf"
      }
      const duplicate = duplicateIssue(node.oneOf, "oneOf branch")
      if (duplicate) return duplicate
      for (const branch of node.oneOf) {
        const issue = visit(branch, depth + 1)
        if (issue) return issue
      }
      return undefined
    }
    if (node.type === "string") {
      if (node.maxLength > maxStringLength) {
        return `String maxLength exceeds ${maxStringLength}`
      }
      if (node.minLength !== undefined && node.minLength > node.maxLength) {
        return "String minLength exceeds maxLength"
      }
      if (node.enum) {
        if (
          node.enum.length < 1 ||
          node.enum.length > 256 ||
          duplicateIssue(node.enum, "string enum member")
        ) {
          return "String enum must contain 1-256 unique members"
        }
        if (node.enum.some((value) => value.length > node.maxLength)) {
          return "String enum member exceeds maxLength"
        }
      }
      return node.pattern ? boundedRegexIssue(node.pattern) : undefined
    }
    if (node.type === "boolean" && node.enum) {
      return node.enum.length < 1 ||
        node.enum.length > 2 ||
        duplicateIssue(node.enum, "boolean enum member")
        ? "Boolean enum must contain 1-2 unique members"
        : undefined
    }
    if (node.type === "integer" || node.type === "number") {
      if (
        node.minimum !== undefined &&
        node.maximum !== undefined &&
        node.minimum > node.maximum
      ) {
        return "Numeric minimum exceeds maximum"
      }
      if (
        node.type === "integer" &&
        [node.minimum, node.maximum, ...(node.enum ?? [])].some(
          (value) => value !== undefined && !Number.isInteger(value),
        )
      ) {
        return "Integer schema bounds and enum members must be integers"
      }
      if (
        node.enum &&
        (node.enum.length < 1 ||
          node.enum.length > 256 ||
          duplicateIssue(node.enum, "numeric enum member"))
      ) {
        return "Numeric enum must contain 1-256 unique members"
      }
      return undefined
    }
    if (node.type === "array") {
      if (node.maxItems > maxArrayLength) {
        return `Array maxItems exceeds ${maxArrayLength}`
      }
      if (node.minItems !== undefined && node.minItems > node.maxItems) {
        return "Array minItems exceeds maxItems"
      }
      return visit(node.items, depth + 1)
    }
    if (node.type === "object") {
      const propertyNames = Object.keys(node.properties)
      if (propertyNames.length > 256) {
        return "Object schema exceeds 256 properties"
      }
      const forbidden = propertyNames.find(
        (name) =>
          name.length < 1 ||
          Array.from(name).length > 128 ||
          FORBIDDEN_PATH_SEGMENTS.has(name),
      )
      if (forbidden) return `Invalid object property name: ${forbidden}`
      if (node.required) {
        const duplicate = duplicateIssue(node.required, "required property")
        if (duplicate) return duplicate
        const missing = node.required.find(
          (name) => !Object.hasOwn(node.properties, name),
        )
        if (missing) return `Required property is not declared: ${missing}`
      }
      for (const child of Object.values(node.properties)) {
        const issue = visit(child, depth + 1)
        if (issue) return issue
      }
    }
    return undefined
  }

  return visit(schema, 1)
}

function schemaNodesAtPath(
  schema: BoundedJsonSchema,
  path: string,
): ReadonlyArray<BoundedJsonSchema> {
  let nodes: ReadonlyArray<BoundedJsonSchema> = [schema]
  for (const rawSegment of path.split(".")) {
    const arrayTraversal = rawSegment.endsWith("[]")
    const segment = arrayTraversal ? rawSegment.slice(0, -2) : rawSegment
    const next: BoundedJsonSchema[] = []
    const expand = (
      node: BoundedJsonSchema,
    ): ReadonlyArray<BoundedJsonSchema> =>
      "oneOf" in node ? node.oneOf.flatMap(expand) : [node]
    for (const candidate of nodes.flatMap(expand)) {
      if (
        !("type" in candidate) ||
        candidate.type !== "object" ||
        !Object.hasOwn(candidate.properties, segment)
      ) {
        continue
      }
      const property = candidate.properties[segment]
      if (!property) continue
      for (const expanded of expand(property)) {
        if (arrayTraversal) {
          if ("type" in expanded && expanded.type === "array") {
            next.push(...expand(expanded.items))
          }
        } else {
          next.push(expanded)
        }
      }
    }
    nodes = next
  }
  return nodes.flatMap((node) =>
    "oneOf" in node ? node.oneOf.flatMap((branch) => [branch]) : [node],
  )
}

function valuePathIssue(
  schema: BoundedJsonSchema,
  valuePath: TriggerValuePath,
  options: {
    readonly identity?: boolean
    readonly cardinality?: "one" | "many"
  } = {},
): string | undefined {
  const nodes = schemaNodesAtPath(schema, valuePath.path)
  const nonNullNodes = nodes.filter(
    (node) => !("type" in node) || node.type !== "null",
  )
  if (nonNullNodes.length === 0) {
    return `Payload path is absent or null-only: ${valuePath.path}`
  }
  if (
    nonNullNodes.some(
      (node) => !("type" in node) || node.type !== valuePath.type,
    )
  ) {
    return `Payload path type does not match ${valuePath.type}: ${valuePath.path}`
  }
  if (
    options.identity &&
    valuePath.type !== "string" &&
    valuePath.type !== "integer"
  ) {
    return `Identity path must be string or integer: ${valuePath.path}`
  }
  if (options.cardinality) {
    const isMany = valuePath.path
      .split(".")
      .some((segment) => segment.endsWith("[]"))
    if ((options.cardinality === "many") !== isMany) {
      return `Payload path cardinality does not match ${options.cardinality}: ${valuePath.path}`
    }
  }
  return undefined
}

function filesPathIssue(source: {
  readonly payloadSchema: BoundedJsonSchema
  readonly files?: { readonly path: string } | undefined
}): string | undefined {
  const path = source.files?.path ?? ""
  if (path.includes("[]")) return `Files path cannot traverse a list: ${path}`
  const nodes = schemaNodesAtPath(source.payloadSchema, path)
  return nodes.length > 0 &&
    nodes.every((node) => "type" in node && node.type === "array")
    ? undefined
    : `Files path must name an array: ${path}`
}

function triggerSourceIssue(
  source:
    | Schema.Schema.Type<typeof EventTriggerSourceSchema>
    | Schema.Schema.Type<typeof TurnTriggerSourceSchema>,
): string | undefined {
  if (
    source.payloadLimits.maxInlineBytes > MAX_INLINE_PAYLOAD_BYTES ||
    source.payloadLimits.maxBytes > MAX_PAYLOAD_BYTES ||
    source.payloadLimits.maxInlineBytes > source.payloadLimits.maxBytes
  ) {
    return "Payload limits require inline <= 32768 and inline <= total <= 16777216"
  }
  const subscriptionIssue = boundedJsonSchemaIssue(source.subscriptionSchema, {
    documentMaxBytes: MAX_SUBSCRIPTION_SCHEMA_BYTES,
  })
  if (subscriptionIssue) {
    return `Subscription schema is invalid: ${subscriptionIssue}`
  }
  const pathIssues = [
    valuePathIssue(source.payloadSchema, source.subject),
    source.exchange
      ? valuePathIssue(source.payloadSchema, source.exchange)
      : undefined,
    source.actor
      ? valuePathIssue(source.payloadSchema, source.actor.id)
      : undefined,
    source.actor?.name
      ? valuePathIssue(source.payloadSchema, source.actor.name)
      : undefined,
    valuePathIssue(source.payloadSchema, source.identity.externalEventId, {
      identity: true,
    }),
    source.identity.revisionId
      ? valuePathIssue(source.payloadSchema, source.identity.revisionId, {
          identity: true,
        })
      : undefined,
  ]
  if (source.shape === "turn") {
    if (source.addressing.mode === "direct_only") {
      pathIssues.push(
        valuePathIssue(
          source.payloadSchema,
          source.addressing.conversationKind,
        ),
      )
    }
    if (source.addressing.mode === "mention") {
      pathIssues.push(
        valuePathIssue(source.payloadSchema, source.addressing.text),
      )
      if (source.addressing.text.type !== "string") {
        return "Mention addressing text path must be a string"
      }
    }
  }
  if (source.files) pathIssues.push(filesPathIssue(source))
  const firstPathIssue = pathIssues.find(
    (issue): issue is string => issue !== undefined,
  )
  if (firstPathIssue) return firstPathIssue

  const duplicatePaths = duplicateIssue(
    source.matchable.map((entry) => entry.path),
    "matchable path",
  )
  if (duplicatePaths) return duplicatePaths
  const duplicateDeliveries = duplicateIssue(
    source.delivery.map((entry) => entry.mode),
    "delivery mode",
  )
  if (duplicateDeliveries) return duplicateDeliveries
  for (const matchable of source.matchable) {
    const issue = valuePathIssue(source.payloadSchema, matchable, {
      cardinality: matchable.cardinality,
    })
    if (issue) return issue
    if (
      matchable.type !== "string" &&
      (matchable.case !== undefined ||
        matchable.operators.some((operator) =>
          ["prefix", "glob", "regex"].includes(operator),
        ))
    ) {
      return `Non-string matchable path has string-only behavior: ${matchable.path}`
    }
    if (matchable.type === "string" && matchable.operators.includes("regex")) {
      const nodes = schemaNodesAtPath(
        source.payloadSchema,
        matchable.path,
      ).filter(
        (node): node is StringJsonSchema =>
          "type" in node && node.type === "string",
      )
      if (nodes.length === 0 || nodes.some((node) => node.maxLength > 4096)) {
        return `Regex path must declare string maxLength <= 4096: ${matchable.path}`
      }
    }
    if (matchable.enum) {
      const duplicateEnum = duplicateIssue(
        matchable.enum,
        `enum value for ${matchable.path}`,
      )
      if (duplicateEnum) return duplicateEnum
      if (
        matchable.enum.some((value) => {
          if (matchable.type === "number") return typeof value !== "number"
          if (matchable.type === "integer") {
            return typeof value !== "number" || !Number.isInteger(value)
          }
          return typeof value !== matchable.type
        })
      ) {
        return `Matchable enum type mismatch: ${matchable.path}`
      }
    }
    const duplicateOperators = duplicateIssue(
      matchable.operators,
      `operator for ${matchable.path}`,
    )
    if (duplicateOperators) return duplicateOperators
  }
  for (const values of [
    source.egress,
    source.requires?.secretRefs ?? [],
    source.requires?.scopes ?? [],
    source.examples.map((example) => example.name),
  ]) {
    const duplicate = duplicateIssue(values, "source collection value")
    if (duplicate) return duplicate
  }
  if (source.causation.mode === "host_verifiable_self_origin") {
    const issue = valuePathIssue(source.payloadSchema, source.causation.actorId)
    if (issue) return issue
  }
  return undefined
}
