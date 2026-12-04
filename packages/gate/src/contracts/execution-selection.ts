import { ModelToolDefinitionSchema } from "@outer/gate/contracts/model"
import {
  AttemptEffortProviderDirectiveSchema,
  AttemptEffortBudgetFrontierSchema,
  AttemptEffortExecutorClassSchema,
  EffortModelRouteRefSchema,
} from "@outer/gate/contracts/effort"
import { AttemptAddressRefSchema } from "@outer/gate/contracts/invocation-address"
import {
  AttemptCallableRosterCommitmentSchema,
  ExecutionKindSchema,
} from "@outer/gate/contracts/callable-admission"
import { Schema } from "effect"

export const SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION =
  "space-execution-defaults.v1" as const
export const ATTEMPT_EXECUTION_BASIS_SCHEMA_VERSION =
  "attempt-execution-basis.v1" as const
export const PROCESSOR_EXECUTION_COMMIT_SCHEMA_VERSION =
  "processor-execution-commit.v1" as const
export const PROCESSOR_MODEL_TOOL_EXPOSURE_SCHEMA_VERSION =
  "processor-model-tool-exposure.v1" as const

export const EXECUTION_SELECTION_SCHEMA_VERSION =
  "execution-selection.v1" as const
export const SPACE_EXECUTION_CATALOG_SCHEMA_VERSION =
  "space-execution-catalog.v1" as const
export const EXECUTION_SELECTION_RESOLUTION_SCHEMA_VERSION =
  "execution-selection-resolution.v1" as const

const Identity = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
const Digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u))

export const ExecutionSpeedSelectionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("standard") }),
  Schema.Struct({
    kind: Schema.Literal("service_tier"),
    serviceTierId: Identity,
  }),
])
export type ExecutionSpeedSelection = Schema.Schema.Type<
  typeof ExecutionSpeedSelectionSchema
>

export const ExecutionSelectionTupleSchema = Schema.Struct({
  processorId: Identity,
  modelRouteRef: EffortModelRouteRefSchema.check(
    Schema.makeFilter((route) =>
      route.accessProviderId.length > 512 || route.routeId.length > 512
        ? "Model route identity must remain bounded."
        : undefined,
    ),
  ),
  reasoning: AttemptEffortProviderDirectiveSchema,
  speed: ExecutionSpeedSelectionSchema,
  agentId: Schema.optional(Identity).annotate({
    description:
      "The person's agent this execution runs as: its harness signs in with that agent's accounts. Without one, the harness uses the account chosen for it, or the newest signed-in one.",
  }),
})
export type ExecutionSelectionTuple = Schema.Schema.Type<
  typeof ExecutionSelectionTupleSchema
>

export const ExecutionSelectionSourceSchema = Schema.Literals([
  "prompt_structured",
  "prompt_text_directive",
  "default",
  "task_graph",
  "utility_policy",
])
export type ExecutionSelectionSource = Schema.Schema.Type<
  typeof ExecutionSelectionSourceSchema
>

export const ExecutionSelectionFallbackSchema = Schema.Struct({
  spaceDefault: ExecutionSelectionTupleSchema,
  reason: Schema.Literals(["not_connected", "discovery_unavailable"]),
  route: Schema.optional(
    Schema.Struct({ routeId: Identity, providerId: Identity }),
  ),
}).annotate({
  identifier: "ExecutionSelectionFallback",
  description:
    "The Space default this Task could not run on, and why: the account its model is reached through refused to list its models (not_connected), or its models could not be read (discovery_unavailable). The route names the failed route and the provider of the account it uses when one route of the harness failed; it is absent when every route of the harness failed.",
})
export type ExecutionSelectionFallback = Schema.Schema.Type<
  typeof ExecutionSelectionFallbackSchema
>

export const CommittedExecutionSelectionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_SELECTION_SCHEMA_VERSION),
  rootRevision: Identity,
  source: Schema.Union([
    ExecutionSelectionSourceSchema,
    Schema.Literal("default_fallback"),
  ]),
  selection: Schema.optional(ExecutionSelectionTupleSchema),
  fallback: Schema.optional(ExecutionSelectionFallbackSchema),
}).check(
  Schema.makeFilter((committed) =>
    (committed.source === "default_fallback") ===
    (committed.fallback !== undefined && committed.selection !== undefined)
      ? undefined
      : "A selection made in place of the Space default names that default and why it was passed over, and only such a selection does.",
  ),
)
export type CommittedExecutionSelection = Schema.Schema.Type<
  typeof CommittedExecutionSelectionSchema
>

const SelectedIdentities = Schema.Array(Identity)
  .check(Schema.isMinLength(1))
  .check(
    Schema.makeFilter((ids) =>
      new Set(ids).size === ids.length
        ? undefined
        : "A Space may name each harness only once.",
    ),
  )

export const SpaceExecutionDefaultsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION),
  processorSelection: Schema.Union([
    Schema.Struct({ mode: Schema.Literal("all") }),
    Schema.Struct({
      mode: Schema.Literal("selected"),
      processorIds: SelectedIdentities,
    }),
  ]),
  modelSelection: Schema.optional(
    Schema.Union([
      Schema.Struct({ mode: Schema.Literal("all") }),
      Schema.Struct({
        mode: Schema.Literal("selected"),
        modelRouteRefs: Schema.Array(EffortModelRouteRefSchema)
          .check(Schema.isMinLength(1))
          .check(
            Schema.makeFilter((routes) =>
              new Set(
                routes.map(
                  (route) => `${route.accessProviderId}\u0000${route.routeId}`,
                ),
              ).size === routes.length
                ? undefined
                : "A Space may name each model only once.",
            ),
          ),
      }),
    ]),
  ),
  agentId: Schema.optional(Identity).annotate({
    description:
      "The person's agent this Space uses. Its harnesses, models, default, approval and voice models are written here from the agent, and follow it when the agent changes.",
  }),
  default: Schema.optional(ExecutionSelectionTupleSchema),
  permission: Schema.optional(ExecutionSelectionTupleSchema),
  permissionReviewer: Schema.optional(Schema.Trim.check(Schema.isMinLength(1))),
  voice: Schema.optional(ExecutionSelectionTupleSchema),
})
  .annotate({
    identifier: "SpaceExecutionDefaults",
    description:
      "The harnesses and models this Space allows, its one default harness, model, thinking level and speed, the plugin whose reviewer answers approvals for the person when a permission model is chosen, and its default voice model. A Task that names no execution runs on the default; one that names a harness or model outside the allowed lists is refused. Choosing a voice model turns voice calls on; without one, a live-call harness is refused.",
  })
  .check(
    Schema.makeFilter((defaults: SpaceAllowedExecutions) => {
      const refusal = [defaults.default, defaults.permission, defaults.voice]
        .flatMap((execution) =>
          execution === undefined
            ? []
            : [spaceExecutionRefusal(defaults, execution)],
        )
        .find((found) => found !== undefined)
      return refusal === undefined
        ? undefined
        : `The Space's own default, permission and voice executions must be inside its allowed lists: ${refusal.message}`
    }),
  )
export type SpaceExecutionDefaults = Schema.Schema.Type<
  typeof SpaceExecutionDefaultsSchema
>

export type SpaceExecutionRefusal = {
  readonly code:
    | "harness_not_allowed"
    | "model_not_allowed"
    | "agent_not_allowed"
  readonly message: string
}

type SpaceAllowedExecutions = {
  readonly agentId?: string | undefined
  readonly processorSelection:
    | { readonly mode: "all" }
    | {
        readonly mode: "selected"
        readonly processorIds: ReadonlyArray<string>
      }
  readonly modelSelection?:
    | { readonly mode: "all" }
    | {
        readonly mode: "selected"
        readonly modelRouteRefs: ReadonlyArray<{
          readonly accessProviderId: string
          readonly routeId: string
        }>
      }
    | undefined
  readonly default?: ExecutionSelectionTuple | undefined
  readonly permission?: ExecutionSelectionTuple | undefined
  readonly voice?: ExecutionSelectionTuple | undefined
}

export function spaceExecutionRefusal(
  defaults: SpaceAllowedExecutions | undefined,
  execution: ExecutionSelectionTuple,
): SpaceExecutionRefusal | undefined {
  const harnesses = defaults?.processorSelection
  if (
    harnesses?.mode === "selected" &&
    !harnesses.processorIds.includes(execution.processorId)
  )
    return {
      code: "harness_not_allowed",
      message: `This Space does not allow the ${execution.processorId} harness.`,
    }
  const models = defaults?.modelSelection
  if (
    models?.mode === "selected" &&
    !models.modelRouteRefs.some(
      (route) =>
        route.accessProviderId === execution.modelRouteRef.accessProviderId &&
        route.routeId === execution.modelRouteRef.routeId,
    )
  )
    return {
      code: "model_not_allowed",
      message: `This Space does not allow the ${execution.modelRouteRef.routeId} model through ${execution.modelRouteRef.accessProviderId}.`,
    }
  const agentId = defaults?.agentId
  if (
    agentId !== undefined &&
    execution.agentId !== undefined &&
    execution.agentId !== agentId
  )
    return {
      code: "agent_not_allowed",
      message: `This Space runs as the agent ${agentId}, so a Task in it cannot run as the agent ${execution.agentId}.`,
    }
  return undefined
}

export const SpaceExecutionPolicyIdentitySchema = Schema.Struct({
  spaceId: Identity,
  rulesVersionId: Identity,
})
export type SpaceExecutionPolicyIdentity = Schema.Schema.Type<
  typeof SpaceExecutionPolicyIdentitySchema
>

export const ExecutionListPriceSchema = Schema.Struct({
  providerId: Identity,
  modelId: Identity,
})
export type ExecutionListPrice = Schema.Schema.Type<
  typeof ExecutionListPriceSchema
>

export const SpaceExecutionCatalogEntrySchema = Schema.Struct({
  execution: ExecutionSelectionTupleSchema,
  processorVersion: Identity,
  modelId: Identity,
  listPrice: Schema.optional(ExecutionListPriceSchema),
  eligible: Schema.Boolean,
  permissionOnly: Schema.optional(Schema.Literal(true)),
  liveCall: Schema.optional(Schema.Literal(true)),
})
export type SpaceExecutionCatalogEntry = Schema.Schema.Type<
  typeof SpaceExecutionCatalogEntrySchema
>

export const SpaceExecutionCatalogSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_EXECUTION_CATALOG_SCHEMA_VERSION),
  ...SpaceExecutionPolicyIdentitySchema.fields,
  revision: Identity,
  digest: Digest,
  entries: Schema.Array(SpaceExecutionCatalogEntrySchema).check(
    Schema.isMaxLength(16384),
  ),
})
export type SpaceExecutionCatalog = Schema.Schema.Type<
  typeof SpaceExecutionCatalogSchema
>

function sameTuple(
  left: ExecutionSelectionTuple,
  right: ExecutionSelectionTuple,
) {
  return (
    left.processorId === right.processorId &&
    left.modelRouteRef.accessProviderId ===
      right.modelRouteRef.accessProviderId &&
    left.modelRouteRef.routeId === right.modelRouteRef.routeId &&
    left.reasoning.kind === right.reasoning.kind &&
    (left.reasoning.kind !== "set" ||
      (right.reasoning.kind === "set" &&
        left.reasoning.value === right.reasoning.value)) &&
    left.speed.kind === right.speed.kind &&
    (left.speed.kind !== "service_tier" ||
      (right.speed.kind === "service_tier" &&
        left.speed.serviceTierId === right.speed.serviceTierId))
  )
}

export const ExecutionSelectionResolutionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXECUTION_SELECTION_RESOLUTION_SCHEMA_VERSION),
  authored: CommittedExecutionSelectionSchema,
  ...SpaceExecutionPolicyIdentitySchema.fields,
  catalogRevision: Identity,
  catalogDigest: Digest,
  execution: ExecutionSelectionTupleSchema,
  processorVersion: Identity,
  modelId: Identity,
  listPrice: Schema.optional(ExecutionListPriceSchema),
  resolutionDigest: Digest,
}).check(
  Schema.makeFilter((resolution) =>
    resolution.authored.selection === undefined ||
    sameTuple(resolution.authored.selection, resolution.execution)
      ? undefined
      : "A named execution resolves to exactly itself.",
  ),
)
export type ExecutionSelectionResolution = Schema.Schema.Type<
  typeof ExecutionSelectionResolutionSchema
>

export const decodeSpaceExecutionCatalog = Schema.decodeUnknownEffect(
  SpaceExecutionCatalogSchema,
  { onExcessProperty: "error" },
)
export const decodeExecutionSelectionResolution = Schema.decodeUnknownEffect(
  ExecutionSelectionResolutionSchema,
  { onExcessProperty: "error" },
)

const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
)
const PositiveInteger = NonNegativeInteger.check(
  Schema.isGreaterThanOrEqualTo(1),
)
const BoundedAttemptAddress = AttemptAddressRefSchema.check(
  Schema.makeFilter((address) =>
    [address.taskId, address.attemptId].some((id) => id.length > 512)
      ? "Attempt address must contain bounded identifiers."
      : undefined,
  ),
)

export const AttemptExecutionAuthorityIdentitySchema = Schema.Struct({
  ...SpaceExecutionPolicyIdentitySchema.fields,
  catalogRevision: Identity,
  catalogDigest: Digest,
  toolRosterRevision: Identity,
  toolRosterDigest: Digest,
})

export const AttemptExecutionBasisSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ATTEMPT_EXECUTION_BASIS_SCHEMA_VERSION),
  attemptAddress: BoundedAttemptAddress,
  authored: CommittedExecutionSelectionSchema,
  executionKind: ExecutionKindSchema,
  executorClass: AttemptEffortExecutorClassSchema,
  authority: AttemptExecutionAuthorityIdentitySchema,
  evidenceRefs: Schema.Array(Identity).check(Schema.isMaxLength(256)),
  budget: AttemptEffortBudgetFrontierSchema,
  budgetFrontierRef: Identity,
})
export type AttemptExecutionBasis = Schema.Schema.Type<
  typeof AttemptExecutionBasisSchema
>

export const RESOLVED_ATTEMPT_EXECUTION_SCHEMA_VERSION =
  "resolved-attempt-execution.v1" as const
export const ResolvedAttemptExecutionDecisionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RESOLVED_ATTEMPT_EXECUTION_SCHEMA_VERSION),
  basis: AttemptExecutionBasisSchema,
  basisDigest: Digest,
  selection: ExecutionSelectionResolutionSchema,
  decisionDigest: Digest,
})
export type ResolvedAttemptExecutionDecision = Schema.Schema.Type<
  typeof ResolvedAttemptExecutionDecisionSchema
>

export const ProcessorModelRouteCapabilitySchema = Schema.Struct({
  source: Schema.Literals([
    "model_access_provider",
    "model_graph_provider",
    "processor_native",
  ]),
  contextWindowTokens: Schema.NullOr(PositiveInteger),
})
export type ProcessorModelRouteCapability = Schema.Schema.Type<
  typeof ProcessorModelRouteCapabilitySchema
>

export const ProcessorModelToolExposureSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PROCESSOR_MODEL_TOOL_EXPOSURE_SCHEMA_VERSION),
  surfaceId: Identity,
  pluginId: Identity,
  artifactFingerprint: Digest,
  tools: Schema.Array(ModelToolDefinitionSchema),
}).check(
  Schema.makeFilter((exposure) =>
    new Set(exposure.tools.map((tool) => tool.name)).size ===
    exposure.tools.length
      ? undefined
      : "Execution surface model tool names must be unique.",
  ),
)

export type ProcessorModelToolExposure =
  typeof ProcessorModelToolExposureSchema.Type

export const ProcessorExecutionCommitSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PROCESSOR_EXECUTION_COMMIT_SCHEMA_VERSION),
  modelRouteCapability: ProcessorModelRouteCapabilitySchema,
  modelToolExposure: Schema.optional(ProcessorModelToolExposureSchema),
  harnessCodeMode: Schema.optional(Schema.Literal(true)),
  decision: ResolvedAttemptExecutionDecisionSchema,
  callableRoster: AttemptCallableRosterCommitmentSchema,
}).check(
  Schema.makeFilter((commit) => {
    if (commit.harnessCodeMode === true && commit.modelToolExposure)
      return "A harness that runs its own code mode is not offered Outer's program tools."
    const selection = commit.decision.selection
    const roster = commit.callableRoster
    if (
      selection.execution.processorId !== roster.processorId ||
      selection.processorVersion !== roster.processorRevision
    )
      return "Processor selection and callable roster must bind one exact Processor artifact."
    if (roster.nativeManifestDigest === null)
      return "Processor execution requires its exact prepared native callable manifest."
    return undefined
  }),
)
export type ProcessorExecutionCommit = Schema.Schema.Type<
  typeof ProcessorExecutionCommitSchema
>

export const decodeResolvedAttemptExecutionDecision =
  Schema.decodeUnknownEffect(ResolvedAttemptExecutionDecisionSchema, {
    onExcessProperty: "error",
  })
