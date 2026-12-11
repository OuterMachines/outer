import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task"
import { ExecutorClassSchema } from "@outer/settlement"
import { Effect, Predicate, Schema } from "effect"

export const ORIGINLESS_ROUTE_RELATIVE_SCHEMA_VERSION =
  "originless-route-relative.v1" as const

const ModelEgressBoundaryInputSchema = Schema.Unknown
type ModelEgressBoundaryInput = Schema.Schema.Type<
  typeof ModelEgressBoundaryInputSchema
>

export const AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION =
  "authorized-model-egress.v1" as const

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)
const Timestamp = NonEmptyString.check(
  Schema.makeFilter((value) =>
    Number.isNaN(Date.parse(value))
      ? "Expected an ISO-compatible timestamp."
      : undefined,
  ),
)

export const ModelEgressTransportSchema = Schema.Literals(["http", "websocket"])
export type ModelEgressTransport = Schema.Schema.Type<
  typeof ModelEgressTransportSchema
>

export const ModelEgressOperationSchema = Schema.Literals([
  "completion",
  "classification",
  "embedding",
  "transcription",
  "image",
  "upload",
  "batch",
])
export type ModelEgressOperation = Schema.Schema.Type<
  typeof ModelEgressOperationSchema
>

export const ModelEgressPurposeSchema = Schema.Literals([
  "primary",
  "verification",
  "routing",
  "proposal",
  "classification",
  "summarization",
  "compaction",
  "retry",
  "embedding",
  "transcription",
  "upload",
  "batch",
  "folder_change_description",
  "internal",
])
export type ModelEgressPurpose = Schema.Schema.Type<
  typeof ModelEgressPurposeSchema
>

/** Loopback and local inference remain governed model routes. */
export const ModelEgressDestinationClassSchema = Schema.Literals([
  "remote",
  "private_network",
  "loopback",
  "unix_socket",
])
export type ModelEgressDestinationClass = Schema.Schema.Type<
  typeof ModelEgressDestinationClassSchema
>

const ModelEgressJsonPathSchema = Schema.Array(
  Schema.NonEmptyString.check(Schema.isMaxLength(128)),
).check(Schema.isMinLength(1), Schema.isMaxLength(12))
const ModelEgressUsageFieldSchema = Schema.Literals([
  "inputTokens",
  "uncachedInputTokens",
  "outputTokens",
  "reasoningTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "totalTokens",
])
export const ModelEgressUsageExtractorSchema = Schema.Union([
  Schema.Literal("none"),
  Schema.Struct({
    id: NonEmptyString,
    version: NonEmptyString,
    framing: Schema.Literals(["json", "sse", "json_lines", "binary"]),
    binary: Schema.optional(
      Schema.Struct({
        encoding: Schema.Literal("protobuf"),
        headerBytes: Schema.Int.check(
          Schema.isBetween({ minimum: 4, maximum: 64 }),
        ),
        lengthOffset: Schema.Int.check(
          Schema.isBetween({ minimum: 0, maximum: 60 }),
        ),
        flagsOffset: Schema.optional(
          Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 63 })),
        ),
        acceptedFlags: Schema.Array(
          Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 })),
        ).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
        endFlags: Schema.optional(
          Schema.Array(
            Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 })),
          ).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
        ),
      }),
    ),
    fields: Schema.Array(
      Schema.Struct({
        field: ModelEgressUsageFieldSchema,
        paths: Schema.Array(ModelEgressJsonPathSchema).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(8),
        ),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(6)),
    cacheLifetimes: Schema.optional(
      Schema.Array(
        Schema.Struct({
          seconds: Schema.Int.check(
            Schema.isBetween({ minimum: 1, maximum: 604_800 }),
          ),
          paths: Schema.Array(ModelEgressJsonPathSchema).check(
            Schema.isMinLength(1),
            Schema.isMaxLength(8),
          ),
        }),
      )
        .check(Schema.isMinLength(1), Schema.isMaxLength(4))
        .annotate({
          description:
            "Where a response says how many tokens it wrote to the prompt cache for how long: a response whose count at one of an entry's paths is above 0 wrote cache lasting that entry's seconds, and the longest such entry is recorded with the request.",
        }),
    ),
    terminal: Schema.optional(
      Schema.Struct({
        path: ModelEgressJsonPathSchema,
        values: Schema.Array(Schema.NonEmptyString).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(16),
        ),
        failed: Schema.optional(
          Schema.Array(
            Schema.Union([
              Schema.NonEmptyString,
              Schema.Struct({ present: ModelEgressJsonPathSchema }),
            ]),
          ).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
        ),
      }),
    ),
    model: Schema.optional(
      Schema.Struct({
        paths: Schema.Array(ModelEgressJsonPathSchema).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(8),
        ),
      }),
    ),
  }).check(
    Schema.makeFilter((value) => {
      const terminal = value.terminal
      if (
        terminal?.failed?.some(
          (entry) =>
            Predicate.isString(entry) && !terminal.values.includes(entry),
        )
      )
        return "A terminal value that means the provider failed is also one of the terminal values."
      if (value.framing !== "binary")
        return value.binary === undefined
          ? undefined
          : "Text usage extractors cannot declare binary framing."
      const binary = value.binary
      if (
        binary === undefined ||
        binary.lengthOffset + 4 > binary.headerBytes ||
        (binary.flagsOffset !== undefined &&
          binary.flagsOffset >= binary.headerBytes)
      )
        return "Binary usage extractors require a bounded envelope header."
      return value.fields.every((field) =>
        field.paths.every((path) =>
          path.every(
            (tag) => /^[1-9][0-9]{0,8}$/u.test(tag) && Number(tag) <= 536870911,
          ),
        ),
      )
        ? undefined
        : "Protobuf usage paths contain only valid field numbers."
    }),
  ),
])
export type ModelEgressUsageExtractor = Schema.Schema.Type<
  typeof ModelEgressUsageExtractorSchema
>

export const ModelEgressMeteringSchema = Schema.Literals([
  "usage_required",
  "unmetered",
])
export type ModelEgressMetering = Schema.Schema.Type<
  typeof ModelEgressMeteringSchema
>

export const ModelEgressCredentialKindSchema = Schema.Literals([
  "oauth",
  "api_key",
])
export type ModelEgressCredentialKind = Schema.Schema.Type<
  typeof ModelEgressCredentialKindSchema
>

export const ModelEgressRequestTargetRuleSchema = Schema.Struct({
  operation: ModelEgressOperationSchema,
  transport: ModelEgressTransportSchema,
  methods: Schema.Array(
    Schema.String.check(
      Schema.isPattern(/^[A-Z][A-Z0-9_-]*$/u),
      Schema.isMaxLength(32),
    ),
  ).check(Schema.isMinLength(1)),
  path: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("exact"),
      value: Schema.String.check(
        Schema.isPattern(/^\/(?!\/)[^?#\p{Cc}\\]*$/u),
        Schema.isMaxLength(4_096),
      ),
    }),
    Schema.Struct({
      kind: Schema.Literal("prefix"),
      value: Schema.String.check(
        Schema.isPattern(/^\/(?:(?!\/)[^?#\p{Cc}\\]*\/)?$/u),
        Schema.isMaxLength(4_096),
      ),
    }),
  ]),
  baseUrl: Schema.optional(
    Schema.String.check(
      Schema.isPattern(
        /^https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/(?!\/)[^?#\s\p{Cc}\\]*)?$/u,
      ),
      Schema.isMaxLength(2_048),
    ),
  ).annotate({
    description:
      "A credential-free HTTPS base on another public host that this rule's path is relative to, in place of the route's base, for a provider whose one operation spans two hosts.",
  }),
  metering: Schema.optional(ModelEgressMeteringSchema),
  option: Schema.optional(NonEmptyString).annotate({
    description:
      "An option of the harness's entry in an agent that this target is admitted for: an Attempt whose harness options do not turn it on is refused the target.",
  }),
})
export type ModelEgressRequestTargetRule = Schema.Schema.Type<
  typeof ModelEgressRequestTargetRuleSchema
>

export function modelEgressRequestTargetRule(input: {
  readonly requestTargets: ReadonlyArray<ModelEgressRequestTargetRule>
  readonly operation: ModelEgressOperation
  readonly transport: ModelEgressTransport
  readonly method: string
  readonly relativePath: string
  readonly baseUrl?: string
}): ModelEgressRequestTargetRule | undefined {
  const method = input.method.toUpperCase()
  return input.requestTargets.find(
    (rule) =>
      rule.baseUrl === input.baseUrl &&
      rule.operation === input.operation &&
      rule.transport === input.transport &&
      rule.methods.includes(method) &&
      (rule.path.kind === "exact"
        ? input.relativePath === rule.path.value
        : input.relativePath.startsWith(rule.path.value)),
  )
}

const ModelEgressCapturePolicySchema = Schema.Struct({
  mode: Schema.Literal("receipt_only"),
})

/**
 * Model-route policy contains no authority. The host resolves it, freezes the
 * destination and issues a call grant before any provider attempt is opened.
 */
export const ModelEgressRateLimitSchema = Schema.Array(
  Schema.Union([
    Schema.Struct({
      source: Schema.Literal("header"),
      name: NonEmptyString,
      when: Schema.optional(
        Schema.Struct({ name: NonEmptyString, equals: NonEmptyString }),
      ),
      units: Schema.Literals([
        "epoch_seconds",
        "epoch_milliseconds",
        "delay_seconds",
      ]),
    }),
    Schema.Struct({
      source: Schema.Literal("json"),
      path: ModelEgressJsonPathSchema,
      when: Schema.optional(
        Schema.Struct({
          path: ModelEgressJsonPathSchema,
          equals: NonEmptyString,
        }),
      ),
      units: Schema.Literals([
        "epoch_seconds",
        "epoch_milliseconds",
        "delay_seconds",
      ]),
    }),
  ]),
).check(Schema.isMaxLength(8))
export type ModelEgressRateLimit = Schema.Schema.Type<
  typeof ModelEgressRateLimitSchema
>

export const ModelEgressRoutePolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION),
  transports: Schema.Array(ModelEgressTransportSchema).check(
    Schema.isMinLength(1),
  ),
  operations: Schema.Array(ModelEgressOperationSchema).check(
    Schema.isMinLength(1),
  ),
  /** Operation-scoped paths, relative to the frozen route base path. */
  requestTargets: Schema.Array(ModelEgressRequestTargetRuleSchema).check(
    Schema.isMinLength(1),
  ),
  redirects: Schema.Literal("deny"),
  capture: ModelEgressCapturePolicySchema,
  /** Host-owned absolute socket path for local HTTP inference routes. */
  unixSocketPath: Schema.optional(
    Schema.String.check(
      Schema.isPattern(/^\/[\P{Cc}]+$/u),
      Schema.isMaxLength(4_096),
    ),
  ),
  usageExtractor: ModelEgressUsageExtractorSchema,
  rateLimit: Schema.optional(ModelEgressRateLimitSchema),
})
export type ModelEgressRoutePolicy = Schema.Schema.Type<
  typeof ModelEgressRoutePolicySchema
>

/**
 * Product/plugin contribution for a non-completion model endpoint. The host
 * decodes this declaration, resolves its credential locally, and then freezes
 * it into the same call-grant contract used by model graph routes.
 */
const HeaderName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/u),
)
const HeaderListMember = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u),
)

export const ModelEgressCredentialPresentationSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("bearer_authorization") }),
  Schema.Struct({
    kind: Schema.Literal("bearer_exchange"),
    requestTarget: Schema.String.check(
      Schema.isPattern(/^\/(?!\/)[A-Za-z0-9._/-]+$/u),
      Schema.isMaxLength(1024),
    ),
    responseTokenField: Schema.String.check(
      Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]{0,63}$/u),
    ),
    maximumAgeSeconds: Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 3600 }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("harness_held") }),
  Schema.Struct({
    kind: Schema.Literal("api_key_header"),
    headerName: HeaderName,
  }),
])
export type ModelEgressCredentialPresentation = Schema.Schema.Type<
  typeof ModelEgressCredentialPresentationSchema
>

export const ModelEgressRequiredHeaderSchema = Schema.Struct({
  name: HeaderName,
  listMember: HeaderListMember,
})
export type ModelEgressRequiredHeader = Schema.Schema.Type<
  typeof ModelEgressRequiredHeaderSchema
>

const CredentialKinds = Schema.Array(ModelEgressCredentialKindSchema).check(
  Schema.isMinLength(1),
  Schema.makeFilter((kinds) =>
    new Set(kinds).size === kinds.length
      ? undefined
      : "Credential kinds must be unique.",
  ),
)

export const ModelEgressServiceRouteSchema = Schema.Struct({
  schemaVersion: Schema.Literal(AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION),
  routeRef: Schema.Struct({
    accessProviderId: NonEmptyString,
    routeId: NonEmptyString,
  }),
  modelId: NonEmptyString,
  credentialProviderId: NonEmptyString,
  credentialKinds: Schema.optional(CredentialKinds),
  credentialPresentation: Schema.optional(
    ModelEgressCredentialPresentationSchema,
  ),
  requiredHeaders: Schema.optional(
    Schema.Array(ModelEgressRequiredHeaderSchema),
  ),
  baseUrl: NonEmptyString,
  operation: ModelEgressOperationSchema,
  purpose: ModelEgressPurposeSchema,
  policy: ModelEgressRoutePolicySchema,
})
export type ModelEgressServiceRoute = Schema.Schema.Type<
  typeof ModelEgressServiceRouteSchema
>

export const ProcessorHarnessEgressRouteSchema = Schema.Struct({
  routeId: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/u)),
  credentialProviderId: NonEmptyString,
  credentialKinds: CredentialKinds,
  credentialPresentation: ModelEgressCredentialPresentationSchema,
  requiredHeaders: Schema.optional(
    Schema.Array(ModelEgressRequiredHeaderSchema),
  ),
  baseUrl: NonEmptyString,
  policy: ModelEgressRoutePolicySchema,
})
export type ProcessorHarnessEgressRoute = Schema.Schema.Type<
  typeof ProcessorHarnessEgressRouteSchema
>

export const ProcessorHarnessEgressRouteDeclarationsSchema = Schema.Array(
  ProcessorHarnessEgressRouteSchema,
).check(
  Schema.isMinLength(1),
  Schema.makeFilter((routes) =>
    new Set(routes.map((route) => route.routeId)).size === routes.length
      ? undefined
      : "Harness egress route ids must be unique per processor.",
  ),
)

/**
 * Routes are stored sorted by id; `routePreference` keeps the processor's
 * declared order, which is the order in which a connected credential selects
 * the attempt's route.
 */
export const FrozenProcessorHarnessEgressRoutesSchema = Schema.Struct({
  schemaVersion: Schema.Literal(AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION),
  processorId: NonEmptyString,
  routePreference: Schema.Array(NonEmptyString),
  routes: ProcessorHarnessEgressRouteDeclarationsSchema,
}).check(
  Schema.makeFilter((frozen) => {
    const routeIds = new Set(frozen.routes.map((route) => route.routeId))
    return frozen.routePreference.length === routeIds.size &&
      new Set(frozen.routePreference).size === routeIds.size &&
      frozen.routePreference.every((routeId) => routeIds.has(routeId))
      ? undefined
      : "Harness egress route preference must name every frozen route exactly once."
  }),
)
export type FrozenProcessorHarnessEgressRoutes = Schema.Schema.Type<
  typeof FrozenProcessorHarnessEgressRoutesSchema
>

const ModelEgressTaskCallerFields = {
  kind: Schema.Literal("task"),
  personId: NonEmptyString,
  spaceId: NonEmptyString,
  taskId: NonEmptyString,
  attemptId: NonEmptyString,
  resourceGrantId: NonEmptyString,
  subleaseId: NonEmptyString,
  fencingToken: NonEmptyString,
} as const

const ModelEgressIsolatedTaskCallerSchema = Schema.Struct({
  ...ModelEgressTaskCallerFields,
  executorClass: ExecutorClassSchema.pick(["witnessed", "boundary_verified"]),
})

const ModelEgressUnconfinedTaskCallerSchema = Schema.Struct({
  ...ModelEgressTaskCallerFields,
  executorClass: ExecutorClassSchema.pick(["unconfined"]),
  place: Schema.Struct({
    spaceId: NonEmptyString,
    placeId: NonEmptyString,
  }),
})

export const ModelEgressRuntimeOperationCallerSchema = Schema.Struct({
  kind: Schema.Literal("runtime_model_operation"),
  executorClass: ExecutorClassSchema.pick(["witnessed"]),
  personId: NonEmptyString,
  spaceId: Schema.optional(NonEmptyString),
  operationId: NonEmptyString,
})
export type ModelEgressRuntimeOperationCaller = Schema.Schema.Type<
  typeof ModelEgressRuntimeOperationCallerSchema
>

export const ModelEgressTaskCallerSchema = Schema.Union([
  ModelEgressIsolatedTaskCallerSchema,
  ModelEgressUnconfinedTaskCallerSchema,
])
export type ModelEgressTaskCaller = Schema.Schema.Type<
  typeof ModelEgressTaskCallerSchema
>

export const ModelEgressWorkerCallerSchema = Schema.Struct({
  kind: Schema.Literal("worker"),
  executorClass: ExecutorClassSchema,
  personId: NonEmptyString,
  spaceId: NonEmptyString,
  taskId: NonEmptyString,
  workerId: NonEmptyString,
})
export type ModelEgressWorkerCaller = typeof ModelEgressWorkerCallerSchema.Type

export const ModelEgressCallerSchema = Schema.Union([
  ModelEgressIsolatedTaskCallerSchema,
  ModelEgressUnconfinedTaskCallerSchema,
  ModelEgressRuntimeOperationCallerSchema,
  ModelEgressWorkerCallerSchema,
])
export type ModelEgressCaller = Schema.Schema.Type<
  typeof ModelEgressCallerSchema
>

/**
 * Host-only metadata binding placed on a semantic model request before it is
 * handed to a provider implementation. It carries authority, never secrets.
 */
export const ModelEgressAttemptBindingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION),
  rootId: Schema.optional(NonEmptyString),
  caller: ModelEgressCallerSchema,
  semanticRequestId: NonEmptyString,
  purpose: ModelEgressPurposeSchema,
  operation: ModelEgressOperationSchema,
  attemptGrant: Schema.optional(
    Schema.Struct({
      grantId: NonEmptyString,
      subleaseId: NonEmptyString,
      cancellationRef: NonEmptyString,
      deadlineAt: Schema.NullOr(Timestamp),
      ceilings: Schema.Struct({
        modelTokens: Schema.optional(NonNegativeInteger),
        modelTurns: Schema.optional(NonNegativeInteger),
        modelProviderAttempts: Schema.optional(NonNegativeInteger),
        requestBytesPerAttempt: Schema.optional(PositiveInteger),
        responseBytesPerAttempt: Schema.optional(PositiveInteger),
      }),
    }),
  ),
})
export type ModelEgressAttemptBinding = Schema.Schema.Type<
  typeof ModelEgressAttemptBindingSchema
>

export const ModelEgressRouteRefSchema = Schema.Struct({
  accessProviderId: NonEmptyString,
  routeId: NonEmptyString,
})
export type ModelEgressRouteRef = Schema.Schema.Type<
  typeof ModelEgressRouteRefSchema
>

export const ModelEgressCallGrantSchema = Schema.Struct({
  schemaVersion: Schema.Literal(AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION),
  callGrantId: NonEmptyString,
  semanticRequestId: NonEmptyString,
  caller: ModelEgressCallerSchema,
  purpose: ModelEgressPurposeSchema,
  operation: ModelEgressOperationSchema,
  routeRef: ModelEgressRouteRefSchema,
  credentialBindingId: NonEmptyString,
  destination: Schema.Struct({
    class: ModelEgressDestinationClassSchema,
    origin: NonEmptyString,
    basePath: NonEmptyString,
    unixSocketPath: Schema.optional(NonEmptyString),
    transports: Schema.Array(ModelEgressTransportSchema).check(
      Schema.isMinLength(1),
    ),
    requestTargetScope: Schema.optional(Schema.Literal("provider")),
    requestTargets: Schema.Array(ModelEgressRequestTargetRuleSchema).check(
      Schema.isMinLength(1),
    ),
  }),
  deadlineAt: Schema.NullOr(Timestamp),
  cancellationRef: NonEmptyString,
  ceilings: Schema.Struct({
    modelTokens: Schema.optional(NonNegativeInteger),
    modelTurns: Schema.optional(NonNegativeInteger),
    modelProviderAttempts: Schema.optional(NonNegativeInteger),
    requestBytesPerAttempt: PositiveInteger,
    responseBytesPerAttempt: PositiveInteger,
  }),
  usageExtractor: ModelEgressUsageExtractorSchema,
  rateLimit: Schema.optional(ModelEgressRateLimitSchema),
  issuedAt: Timestamp,
})
export type ModelEgressCallGrant = Schema.Schema.Type<
  typeof ModelEgressCallGrantSchema
>

export const ModelEgressAttemptRelationshipSchema = Schema.Literals([
  "initial",
  "retry",
])
export type ModelEgressAttemptRelationship = Schema.Schema.Type<
  typeof ModelEgressAttemptRelationshipSchema
>

/**
 * A physical-attempt ticket is the byte-egress authority. It is issued and
 * consumed synchronously at `open()`; its durable evidence write is bounded
 * and asynchronous so it cannot sit on the socket-open latency path.
 */
export const ModelEgressAttemptTicketSchema = Schema.Struct({
  schemaVersion: Schema.Literal(AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION),
  ticketId: NonEmptyString,
  callGrantId: NonEmptyString,
  physicalAttemptId: NonEmptyString,
  semanticRequestId: NonEmptyString,
  physicalAttemptIndex: NonNegativeInteger,
  relationship: ModelEgressAttemptRelationshipSchema,
  routeRef: ModelEgressRouteRefSchema,
  destination: Schema.Struct({
    class: ModelEgressDestinationClassSchema,
    origin: NonEmptyString,
    basePath: NonEmptyString,
    unixSocketPath: Schema.optional(NonEmptyString),
  }),
  transports: Schema.Array(ModelEgressTransportSchema).check(
    Schema.isMinLength(1),
  ),
  relativeTargetGrammar: Schema.Literal(
    ORIGINLESS_ROUTE_RELATIVE_SCHEMA_VERSION,
  ),
  requestTargetScope: Schema.optional(Schema.Literal("provider")),
  requestTargets: Schema.Array(ModelEgressRequestTargetRuleSchema).check(
    Schema.isMinLength(1),
  ),
  credentialBindingId: NonEmptyString,
  ceilings: Schema.Struct({
    requestBytes: PositiveInteger,
    responseBytes: PositiveInteger,
  }),
  usageExtractor: ModelEgressUsageExtractorSchema,
  rateLimit: Schema.optional(ModelEgressRateLimitSchema),
  fencingToken: NonEmptyString,
  issuedAt: Timestamp,
  notAfter: Schema.NullOr(Timestamp),
  state: Schema.Literal("issued"),
})
export type ModelEgressAttemptTicket = Schema.Schema.Type<
  typeof ModelEgressAttemptTicketSchema
>

export const ModelEgressUsageObservationSchema = Schema.Struct({
  extractor: ModelEgressUsageExtractorSchema,
  extractorVersion: NonEmptyString,
  inputTokens: NonNegativeInteger,
  outputTokens: NonNegativeInteger,
  reasoningTokens: NonNegativeInteger,
  cacheReadTokens: NonNegativeInteger,
  cacheWriteTokens: NonNegativeInteger,
  totalTokens: NonNegativeInteger,
  cacheWriteSeconds: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  model: Schema.optional(NonEmptyString),
  observedAt: Timestamp,
})
export type ModelEgressUsageObservation = Schema.Schema.Type<
  typeof ModelEgressUsageObservationSchema
>

export const ModelEgressAttemptOutcomeSchema = Schema.Literals([
  "completed",
  "failed",
  "cancelled",
  "deadline_exceeded",
  "lease_lost",
  "host_interrupted",
  "outcome_unknown",
  "usage_not_reported",
])
export type ModelEgressCallOutcome = Schema.Schema.Type<
  typeof ModelEgressAttemptOutcomeSchema
>

export const ModelEgressCallBodySchema = Schema.Struct({
  bytes: NonNegativeInteger,
})

export const ModelEgressCallReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION),
  receiptId: NonEmptyString,
  callGrantId: NonEmptyString,
  semanticRequestId: NonEmptyString,
  caller: ModelEgressCallerSchema,
  purpose: ModelEgressPurposeSchema,
  operation: ModelEgressOperationSchema,
  routeRef: ModelEgressRouteRefSchema,
  transport: ModelEgressTransportSchema,
  attempts: PositiveInteger,
  status: Schema.NullOr(NonNegativeInteger),
  servedModel: Schema.optional(NonEmptyString),
  usage: Schema.optional(ModelEgressUsageObservationSchema),
  usageLimitResetsAt: Schema.optional(Timestamp),
  request: ModelEgressCallBodySchema,
  response: ModelEgressCallBodySchema,
  debitRefs: Schema.Array(NonEmptyString),
  openedAt: Timestamp,
  firstByteAt: Schema.NullOr(Timestamp),
  settledAt: Timestamp,
  outcome: ModelEgressAttemptOutcomeSchema,
})
export type ModelEgressCallReceipt = Schema.Schema.Type<
  typeof ModelEgressCallReceiptSchema
>

export const ModelEgressSettlementSchema = Schema.Struct({
  schemaVersion: Schema.Literal(AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION),
  receiptIds: Schema.Array(NonEmptyString),
  evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  debitRefs: Schema.Array(NonEmptyString),
  calls: Schema.Array(ModelEgressCallReceiptSchema),
  connectionPersonId: Schema.optional(NonEmptyString),
})
export type ModelEgressSettlement = Schema.Schema.Type<
  typeof ModelEgressSettlementSchema
>

const ProcessorTelemetryProvenanceBaseSchema = Schema.Struct({
  attemptId: NonEmptyString,
  transportCallGrantId: Schema.optional(NonEmptyString),
})

export const ProcessorTelemetryProvenanceSchema = Schema.Union([
  Schema.Struct({
    ...ProcessorTelemetryProvenanceBaseSchema.fields,
    source: Schema.Literal("processor_authored_claim"),
    executorClass: ExecutorClassSchema,
  }),
  Schema.Struct({
    ...ProcessorTelemetryProvenanceBaseSchema.fields,
    source: Schema.Literal("physical_execution_receipt"),
    executorClass: ExecutorClassSchema.pick([
      "boundary_verified",
      "unconfined",
    ]),
  }),
])
export type ProcessorTelemetryProvenance = Schema.Schema.Type<
  typeof ProcessorTelemetryProvenanceSchema
>

const decodeRoutePolicy = Schema.decodeUnknownEffect(
  ModelEgressRoutePolicySchema,
  { onExcessProperty: "error" },
)
const decodeServiceRoute = Schema.decodeUnknownEffect(
  ModelEgressServiceRouteSchema,
  { onExcessProperty: "error" },
)
const decodeCallReceipt = Schema.decodeUnknownEffect(
  ModelEgressCallReceiptSchema,
  { onExcessProperty: "error" },
)
const decodeAttemptBinding = Schema.decodeUnknownEffect(
  ModelEgressAttemptBindingSchema,
  { onExcessProperty: "error" },
)
const decodeFrozenHarnessEgressRoutes = Schema.decodeUnknownEffect(
  FrozenProcessorHarnessEgressRoutesSchema,
  { onExcessProperty: "error" },
)
const decodeHarnessEgressRouteDeclarations = Schema.decodeUnknownEffect(
  ProcessorHarnessEgressRouteDeclarationsSchema,
  { onExcessProperty: "error" },
)

export function decodeModelEgressRoutePolicy(input: ModelEgressBoundaryInput) {
  return decodeRoutePolicy(input)
}

export function decodeModelEgressServiceRoute(input: ModelEgressBoundaryInput) {
  return decodeServiceRoute(input)
}

export function decodeModelEgressCallReceipt(input: ModelEgressBoundaryInput) {
  return decodeCallReceipt(input)
}

export function decodeModelEgressAttemptBinding(
  input: ModelEgressBoundaryInput,
) {
  return decodeAttemptBinding(input)
}

export function freezeProcessorHarnessEgressRoutes(input: {
  readonly processorId: string
  readonly declarations: ModelEgressBoundaryInput
}) {
  return decodeHarnessEgressRouteDeclarations(input.declarations).pipe(
    Effect.flatMap((routes) =>
      decodeFrozenHarnessEgressRoutes({
        schemaVersion: AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
        processorId: input.processorId,
        routePreference: routes.map((route) => route.routeId),
        routes: [...routes].sort((left, right) =>
          left.routeId < right.routeId
            ? -1
            : left.routeId > right.routeId
              ? 1
              : 0,
        ),
      }),
    ),
  )
}

export function harnessEgressRoutesInPreferenceOrder(
  frozen: FrozenProcessorHarnessEgressRoutes,
): ReadonlyArray<ProcessorHarnessEgressRoute> {
  return frozen.routePreference.flatMap((routeId) =>
    frozen.routes.filter((route) => route.routeId === routeId),
  )
}

export function harnessEgressRoutesForOptions(input: {
  readonly frozen: FrozenProcessorHarnessEgressRoutes
  readonly options: Readonly<Record<string, boolean>> | undefined
}): FrozenProcessorHarnessEgressRoutes {
  return {
    ...input.frozen,
    routes: input.frozen.routes.map((route) => ({
      ...route,
      policy: {
        ...route.policy,
        requestTargets: route.policy.requestTargets.filter(
          (rule) =>
            rule.option === undefined || input.options?.[rule.option] === true,
        ),
      },
    })),
  }
}

export function harnessEgressServiceRoute(input: {
  readonly frozen: FrozenProcessorHarnessEgressRoutes
  readonly routeId: string
  readonly modelId: string
}): ModelEgressServiceRoute | undefined {
  const route = input.frozen.routes.find(
    (candidate) => candidate.routeId === input.routeId,
  )
  if (!route) return undefined
  return {
    schemaVersion: AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
    routeRef: {
      accessProviderId: input.frozen.processorId,
      routeId: route.routeId,
    },
    modelId: input.modelId,
    credentialProviderId: route.credentialProviderId,
    credentialKinds: route.credentialKinds,
    credentialPresentation: route.credentialPresentation,
    ...(route.requiredHeaders
      ? { requiredHeaders: route.requiredHeaders }
      : {}),
    baseUrl: route.baseUrl,
    operation: "completion",
    purpose: "primary",
    policy: route.policy,
  }
}
