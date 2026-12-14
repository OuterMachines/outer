import { Effect, Schema } from "effect"

import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"

export const PROCESSOR_NATIVE_CALLABLE_MANIFEST_SCHEMA_VERSION =
  "processor-native-callable-manifest.v1" as const
export const SPACE_CALLABLE_INVENTORY_SCHEMA_VERSION =
  "space-callable-inventory.v1" as const

export const SPACE_CALLABLE_ADMISSION_SCHEMA_VERSION =
  "space-callable-admission.v1" as const

const CallableAdmissionIdSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.makeFilter((value) =>
    /\s/.test(value) ? "Expected an id without whitespace" : undefined,
  ),
)

export const CallableSourceGroupSchema = Schema.Literals([
  "package",
  "mcp",
  "api",
  "app",
  "processor_authored",
  "processor_native",
  "program_runtime",
])
export type CallableSourceGroup = Schema.Schema.Type<
  typeof CallableSourceGroupSchema
>

export const CallableSourceRefSchema = Schema.Struct({
  group: CallableSourceGroupSchema,
  sourceId: CallableAdmissionIdSchema,
  revision: GatewayNonEmptyStringSchema,
})
export type CallableSourceRef = Schema.Schema.Type<
  typeof CallableSourceRefSchema
>

export const ToolAnnotationsSchema = Schema.Struct({
  readOnlyHint: Schema.Boolean,
  destructiveHint: Schema.Boolean,
  idempotentHint: Schema.Boolean,
  openWorldHint: Schema.Boolean,
}).annotate({ identifier: "ToolAnnotations" })
export type ToolAnnotations = Schema.Schema.Type<typeof ToolAnnotationsSchema>

export const McpToolAnnotationHintsSchema = Schema.Struct({
  readOnlyHint: Schema.optional(Schema.Boolean),
  destructiveHint: Schema.optional(Schema.Boolean),
  idempotentHint: Schema.optional(Schema.Boolean),
  openWorldHint: Schema.optional(Schema.Boolean),
})
export type McpToolAnnotationHints = Schema.Schema.Type<
  typeof McpToolAnnotationHintsSchema
>

export function mcpToolAnnotations(
  hints: McpToolAnnotationHints | undefined,
): ToolAnnotations {
  const readOnlyHint = hints?.readOnlyHint ?? false
  return {
    readOnlyHint,
    destructiveHint: hints?.destructiveHint ?? !readOnlyHint,
    idempotentHint: readOnlyHint ? true : (hints?.idempotentHint ?? false),
    openWorldHint: hints?.openWorldHint ?? true,
  }
}

export const ToolExposureSchema = Schema.Literals([
  "off",
  "direct",
  "code_mode",
  "search",
])
export type ToolExposure = Schema.Schema.Type<typeof ToolExposureSchema>

export const OUTER_TOOL_ADDRESS_PREFIX = "outer://system/task/callables/"
const OUTER_SEND_MESSAGE_ADDRESS = `${OUTER_TOOL_ADDRESS_PREFIX}send_message`

export function isOuterTool(address: string): boolean {
  return address.startsWith(OUTER_TOOL_ADDRESS_PREFIX)
}

export function defaultToolExposure(input: {
  readonly group: CallableSourceGroup
  readonly address: string
  readonly codeMode: boolean
  readonly defersTools?: boolean
}): ToolExposure {
  if (input.group === "processor_native") return "direct"
  if (input.group === "program_runtime") return "code_mode"
  if (
    isOuterTool(input.address) &&
    (input.defersTools !== true || input.address === OUTER_SEND_MESSAGE_ADDRESS)
  )
    return "direct"
  if (input.defersTools === true) return "search"
  return input.codeMode ? "code_mode" : "direct"
}

export const ProcessorNativeCallableManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    PROCESSOR_NATIVE_CALLABLE_MANIFEST_SCHEMA_VERSION,
  ),
  processorId: CallableAdmissionIdSchema,
  revision: GatewayNonEmptyStringSchema,
  digest: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  tools: Schema.Array(
    Schema.Struct({
      address: CallableAdmissionIdSchema,
      displayName: GatewayNonEmptyStringSchema,
      fingerprint: GatewayNonEmptyStringSchema,
      required: Schema.Boolean,
      annotations: ToolAnnotationsSchema,
      web: Schema.optional(Schema.Literal(true)),
      image: Schema.optional(Schema.Literal(true)),
      routes: Schema.optional(
        Schema.NonEmptyArray(GatewayNonEmptyStringSchema),
      ),
    }),
  ).check(Schema.isMaxLength(16384)),
}).check(
  Schema.makeFilter((manifest) =>
    new Set(manifest.tools.map((tool) => tool.address)).size ===
    manifest.tools.length
      ? undefined
      : "A Processor native manifest must not repeat a callable address.",
  ),
)
export type ProcessorNativeCallableManifest = Schema.Schema.Type<
  typeof ProcessorNativeCallableManifestSchema
>

const ProcessorNativeCallableSourceRevisionSchema = Schema.Struct({
  processorRevision: Schema.String.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  manifestRevision: GatewayNonEmptyStringSchema,
  manifestDigest: Schema.String.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
})

export function processorNativeCallableSourceRevision(
  input: typeof ProcessorNativeCallableSourceRevisionSchema.Type,
) {
  const processorRevision = /^[a-f0-9]{64}$/u.test(input.processorRevision)
    ? `sha256:${input.processorRevision}`
    : input.processorRevision
  return Schema.decodeUnknownEffect(
    ProcessorNativeCallableSourceRevisionSchema,
  )({ ...input, processorRevision }).pipe(
    Effect.map((revision) =>
      JSON.stringify([
        "processor-native-source.v1",
        revision.processorRevision,
        revision.manifestRevision,
        revision.manifestDigest,
      ]),
    ),
  )
}

const AdvertisedCallableFields = {
  address: CallableAdmissionIdSchema,
  displayName: GatewayNonEmptyStringSchema,
  source: CallableSourceRefSchema,
  fingerprint: GatewayNonEmptyStringSchema,
  required: Schema.Boolean,
  annotations: ToolAnnotationsSchema,
  web: Schema.optional(Schema.Literal(true)),
  transcription: Schema.optional(Schema.Literal(true)),
  image: Schema.optional(Schema.Literal(true)),
}

export const AdvertisedCallableSchema = Schema.Struct(AdvertisedCallableFields)
export type AdvertisedCallable = Schema.Schema.Type<
  typeof AdvertisedCallableSchema
>

const { annotations: _annotations, ...AdmittedCallableFields } =
  AdvertisedCallableFields

export const SpaceCallableAdmissionEntrySchema = Schema.Struct({
  ...AdmittedCallableFields,
  exposure: Schema.optional(ToolExposureSchema),
  stale: Schema.optional(Schema.Literal(true)),
}).check(
  Schema.makeFilter((entry) =>
    entry.source.group === "processor_native" &&
    (entry.exposure === "code_mode" || entry.exposure === "search")
      ? `A harness's own tool "${entry.address}" is either off or offered directly; programs cannot reach it.`
      : entry.source.group === "program_runtime" &&
          (entry.exposure === "direct" || entry.exposure === "search")
        ? `A program's "${entry.address}" is either off or Code Mode only; it is a function inside programs, not a tool offered to the model.`
        : undefined,
  ),
)
export type SpaceCallableAdmissionEntry = Schema.Schema.Type<
  typeof SpaceCallableAdmissionEntrySchema
>

export function callableAdmissionExposure(input: {
  readonly entry: Pick<
    SpaceCallableAdmissionEntry,
    "address" | "exposure" | "source" | "stale"
  >
  readonly codeMode: boolean
  readonly defersTools?: boolean
}): ToolExposure {
  if (input.entry.stale === true) return "off"
  return (
    input.entry.exposure ??
    defaultToolExposure({
      group: input.entry.source.group,
      address: input.entry.address,
      codeMode: input.codeMode,
      defersTools: input.defersTools === true,
    })
  )
}

export const PROGRAM_RUNTIME_SOURCE: CallableSourceRef = {
  group: "program_runtime",
  sourceId: "outer.program",
  revision: "1.0.0",
}

export const PROGRAM_READ_ADDRESS = "outer://system/program/callables/read"
export const PROGRAM_RUN_ADDRESS = "outer://system/program/callables/run"
export const PROGRAM_LLM_ADDRESS = "outer://system/program/callables/llm"

export const PROGRAM_RUNTIME_CALLABLES: ReadonlyArray<AdvertisedCallable> = [
  {
    address: PROGRAM_READ_ADDRESS,
    displayName: "read",
    source: PROGRAM_RUNTIME_SOURCE,
    fingerprint: "outer.program.read.v1",
    required: false,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    address: PROGRAM_RUN_ADDRESS,
    displayName: "run",
    source: PROGRAM_RUNTIME_SOURCE,
    fingerprint: "outer.program.run.v1",
    required: false,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    address: PROGRAM_LLM_ADDRESS,
    displayName: "llm",
    source: PROGRAM_RUNTIME_SOURCE,
    fingerprint: "outer.program.llm.v1",
    required: false,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
]

export const CallableSourceMetadataSchema = Schema.Struct({
  displayName: GatewayNonEmptyStringSchema,
  version: Schema.NullOr(GatewayNonEmptyStringSchema),
  packageId: Schema.NullOr(CallableAdmissionIdSchema),
  processorId: Schema.NullOr(CallableAdmissionIdSchema),
  nativeManifestDigest: Schema.NullOr(GatewayNonEmptyStringSchema),
})
export type CallableSourceMetadata = Schema.Schema.Type<
  typeof CallableSourceMetadataSchema
>

export const CallableSourceSeedSchema = Schema.Struct({
  group: CallableSourceGroupSchema,
  sourceId: CallableAdmissionIdSchema,
  revision: GatewayNonEmptyStringSchema,
  seededAt: GatewayNonEmptyStringSchema,
  metadata: Schema.optional(CallableSourceMetadataSchema),
})
export type CallableSourceSeed = Schema.Schema.Type<
  typeof CallableSourceSeedSchema
>

export const SpaceCallableAdmissionPolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_CALLABLE_ADMISSION_SCHEMA_VERSION),
  revision: GatewayNonEmptyStringSchema,
  seededSources: Schema.Array(CallableSourceSeedSchema),
  entries: Schema.Array(SpaceCallableAdmissionEntrySchema),
}).check(
  Schema.makeFilter((policy) => {
    const addresses = new Set<string>()
    for (const entry of policy.entries) {
      if (addresses.has(entry.address)) {
        return `Space callable admission lists "${entry.address}" twice.`
      }
      addresses.add(entry.address)
    }
    const seeds = new Set<string>()
    for (const seed of policy.seededSources) {
      const key = `${seed.group}:${seed.sourceId}`
      if (seeds.has(key)) {
        return `Space callable admission seeds source "${key}" twice.`
      }
      seeds.add(key)
    }
    return undefined
  }),
)
export type SpaceCallableAdmissionPolicy = Schema.Schema.Type<
  typeof SpaceCallableAdmissionPolicySchema
>

export const decodeSpaceCallableAdmissionPolicy = Schema.decodeUnknownEffect(
  SpaceCallableAdmissionPolicySchema,
  { onExcessProperty: "error", errors: "all" },
)

export const EMPTY_SPACE_CALLABLE_ADMISSION_POLICY = {
  schemaVersion: SPACE_CALLABLE_ADMISSION_SCHEMA_VERSION,
  revision: "0",
  seededSources: [],
  entries: [],
} as const satisfies SpaceCallableAdmissionPolicy

export const SpaceModuleCallableAdmissionReplaceMutationSchema = Schema.Struct({
  type: Schema.Literal("callable.admission.replace"),
  policy: SpaceCallableAdmissionPolicySchema,
})

export const ExecutionKindSchema = Schema.Literals(["primary_task", "utility"])
export type ExecutionKind = Schema.Schema.Type<typeof ExecutionKindSchema>

export const ExecutionHistoryInputSchema = Schema.Literals(["task", "none"])
export type ExecutionHistoryInput = Schema.Schema.Type<
  typeof ExecutionHistoryInputSchema
>

export const FIXED_HISTORY_INPUT_BY_EXECUTION_KIND = {
  primary_task: "task",
  utility: "none",
} as const satisfies Readonly<Record<ExecutionKind, ExecutionHistoryInput>>

export function historyInputForExecutionKind(
  kind: ExecutionKind,
): ExecutionHistoryInput {
  return FIXED_HISTORY_INPUT_BY_EXECUTION_KIND[kind]
}

export const AttemptCallableRosterCommitmentSchema = Schema.Struct({
  processorId: CallableAdmissionIdSchema,
  processorRevision: GatewayNonEmptyStringSchema,
  nativeManifestDigest: Schema.NullOr(GatewayNonEmptyStringSchema),
  admissionRevision: GatewayNonEmptyStringSchema,
  callables: Schema.Array(
    Schema.Struct({
      address: CallableAdmissionIdSchema,
      source: CallableSourceRefSchema,
      fingerprint: GatewayNonEmptyStringSchema,
      exposure: Schema.Literals(["direct", "code_mode", "search"]),
    }),
  ),
})
export type AttemptCallableRosterCommitment = Schema.Schema.Type<
  typeof AttemptCallableRosterCommitmentSchema
>

export const CallableInventoryAvailabilitySchema = Schema.Literals([
  "available",
  "disabled",
  "disconnected",
  "unavailable",
  "removed",
])
export type CallableInventoryAvailability = Schema.Schema.Type<
  typeof CallableInventoryAvailabilitySchema
>

export const CallableInventoryBlockerSchema = Schema.Literals([
  "not_admitted",
  "disabled",
  "source_disabled",
  "source_unavailable",
  "source_disconnected",
  "source_removed",
  "changed",
  "required_tool_rejected",
  "native_manifest_unverified",
  "grant_unavailable",
  "registration_unavailable",
  "attempt_context_required",
  "processor_unavailable",
])
export type CallableInventoryBlocker = Schema.Schema.Type<
  typeof CallableInventoryBlockerSchema
>

export const SpaceCallableReconciliationOutcomeSchema = Schema.Struct({
  spaceSlug: Schema.String,
  status: Schema.Literals(["admitted", "inactive", "pending"]),
  admissionRevision: Schema.NullOr(Schema.String),
  failure: Schema.NullOr(
    Schema.Struct({
      code: Schema.Literal("reconciliation_failed"),
      message: Schema.String,
    }),
  ),
})

export const SpaceCallableReconciliationResultSchema = Schema.Struct({
  status: Schema.Literals(["complete", "partial", "pending"]),
  outcomes: Schema.Array(SpaceCallableReconciliationOutcomeSchema),
})

export type SpaceCallableReconciliationResult = Schema.Schema.Type<
  typeof SpaceCallableReconciliationResultSchema
>

export const CallableSourceActivationSchema = Schema.Struct({
  status: Schema.Literals(["inactive", "active", "unavailable"]),
  admittedGeneration: Schema.NullOr(GatewayNonEmptyStringSchema),
  advertisedGeneration: Schema.NullOr(GatewayNonEmptyStringSchema),
})
export type CallableSourceActivation = Schema.Schema.Type<
  typeof CallableSourceActivationSchema
>

export const SpaceCallableInventorySourceSchema = Schema.Struct({
  source: CallableSourceRefSchema,
  metadata: CallableSourceMetadataSchema,
  advertised: Schema.Boolean,
  availability: CallableInventoryAvailabilitySchema,
  activation: CallableSourceActivationSchema,
})
export type SpaceCallableInventorySource = Schema.Schema.Type<
  typeof SpaceCallableInventorySourceSchema
>

export const SpaceCallableInventoryEntrySchema = Schema.Struct({
  address: CallableAdmissionIdSchema,
  name: Schema.NullOr(GatewayNonEmptyStringSchema),
  displayName: GatewayNonEmptyStringSchema,
  description: Schema.NullOr(Schema.String),
  source: CallableSourceRefSchema,
  admittedSource: Schema.NullOr(CallableSourceRefSchema),
  fingerprint: GatewayNonEmptyStringSchema,
  admittedFingerprint: Schema.NullOr(GatewayNonEmptyStringSchema),
  exposure: ToolExposureSchema,
  advertised: Schema.Boolean,
  available: Schema.Boolean,
  effective: Schema.Boolean,
  required: Schema.Boolean,
  annotations: ToolAnnotationsSchema,
  processorId: Schema.NullOr(CallableAdmissionIdSchema),
  blockers: Schema.Array(CallableInventoryBlockerSchema),
}).check(
  Schema.makeFilter((entry) =>
    entry.effective &&
    (entry.exposure === "off" ||
      !entry.advertised ||
      !entry.available ||
      entry.blockers.length > 0)
      ? "An effective callable must be currently advertised, available and admitted without blockers."
      : undefined,
  ),
)
export type SpaceCallableInventoryEntry = Schema.Schema.Type<
  typeof SpaceCallableInventoryEntrySchema
>

export const SpaceCallableInventoryProcessorSchema = Schema.Struct({
  processorId: CallableAdmissionIdSchema,
  displayName: GatewayNonEmptyStringSchema,
  revision: Schema.NullOr(GatewayNonEmptyStringSchema),
  available: Schema.Boolean,
  eligible: Schema.Boolean,
  rejectedRequiredTools: Schema.Array(CallableAdmissionIdSchema),
  nativeManifestDigest: Schema.NullOr(GatewayNonEmptyStringSchema),
  blockers: Schema.Array(CallableInventoryBlockerSchema),
}).check(
  Schema.makeFilter((processor) =>
    processor.eligible &&
    (!processor.available ||
      processor.nativeManifestDigest === null ||
      processor.rejectedRequiredTools.length > 0 ||
      processor.blockers.length > 0)
      ? "An eligible Processor requires verified native tools and no rejected required tools."
      : undefined,
  ),
)
export type SpaceCallableInventoryProcessor = Schema.Schema.Type<
  typeof SpaceCallableInventoryProcessorSchema
>

export const SpaceCallableInventorySchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_CALLABLE_INVENTORY_SCHEMA_VERSION),
  revision: GatewayNonEmptyStringSchema,
  admissionRevision: GatewayNonEmptyStringSchema,
  sources: Schema.Array(SpaceCallableInventorySourceSchema),
  entries: Schema.Array(SpaceCallableInventoryEntrySchema),
  processors: Schema.Array(SpaceCallableInventoryProcessorSchema),
}).check(
  Schema.makeFilter((inventory) => {
    if (
      new Set(inventory.entries.map((entry) => entry.address)).size !==
      inventory.entries.length
    )
      return "The administrative inventory must not repeat a callable address."
    if (
      new Set(
        inventory.sources.map(
          ({ source }) => `${source.group}:${source.sourceId}`,
        ),
      ).size !== inventory.sources.length
    )
      return "The administrative inventory must not repeat a source identity."
    if (
      new Set(inventory.processors.map((processor) => processor.processorId))
        .size !== inventory.processors.length
    )
      return "The administrative inventory must not repeat a Processor identity."
    return undefined
  }),
)
export type SpaceCallableInventory = Schema.Schema.Type<
  typeof SpaceCallableInventorySchema
>
