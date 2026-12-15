import {
  type CommittedExecutionSelection,
  type ExecutionSelectionTuple,
  ProcessorExecutionCommitSchema,
  ProcessorModelRouteCapabilitySchema,
  type ProcessorExecutionCommit,
  ATTEMPT_EXECUTION_BASIS_SCHEMA_VERSION,
  PROCESSOR_EXECUTION_COMMIT_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-selection"
import {
  ATTEMPT_SCHEMA_VERSION,
  type AttemptStartInput,
  ProcessorAttemptInputSchema,
  type ResolvedAttemptStartInput,
  ResolvedAttemptStartInputSchema,
} from "@outer/gate/contracts/invocation"
import {
  AttemptResourceCeilingsSchema,
  type AttemptResourceGrant,
} from "@outer/gate/contracts/invocation-resource-grant"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { EffectiveSkillManifest } from "@outer/gate/contracts/prepared-skill"
import type { TaskAttemptExecutor, TaskView } from "@outer/gate/contracts/task"
import { TaskProgramSchema } from "@outer/gate/contracts/task-execution"
import {
  declaredWorkspaceStrategy,
  WorkspaceClaimSchema,
} from "@outer/gate/contracts/workspace"
import {
  executionSelectionContentDigest,
  resolveAttemptExecutionDecision,
  type HeldExecutionCatalog,
} from "@outer/services/effort/execution-selection"
import { ProcessorProtocol } from "@outer/services/processor"
import {
  canonicalJson,
  compareCanonicalText,
  sameCanonicalJson,
} from "@outer/utils/canonical-json"
import { Clock, Effect, Option, Predicate, Schema } from "effect"
import type { PlacePromptCandidate } from "#outer/instruction/plugin-sections"
import { nativeToolsNotHeld } from "#outer/task/invocation/runtime/native-tools-held"
import {
  planAttempt,
  type PlannedAttempt,
  type PlannedExecutor,
} from "#outer/execution-core/plan"
import type { GrantPlan } from "#outer/execution-core/ports"
import {
  committedChoice,
  type ExecutionSelectionChoice,
  executionDefaultsLimitedTo,
  followsSpaceDefault,
} from "#outer/spaces/execution-selection-policy"
import { commitExecutionSelectionCallableRoster } from "#outer/spaces/callable-admission"
import {
  buildProgramTaskInput,
  prepareProgramTaskStart,
} from "#outer/task/core/program-task"
import { inheritedReadRestriction } from "#outer/task/core/read-restriction"
import { SchedulerLifecycleError } from "#outer/task/errors"
import { withTaskPromptTools } from "#outer/task/ingress/prompt-tool-catalog"
import {
  EFFECTIVE_SKILL_MANIFEST_RESERVED_INPUT_KEY,
  PREPARED_SKILL_SELECTION_REQUEST_INPUT_KEY,
  type EffectiveSkillManifestAdmissionServiceApi,
} from "#outer/task/invocation/effective-skill-manifest"
import { captureProcessorModelToolExposure } from "#outer/task/invocation/runtime/execution-surface-model-tools"
import { CODE_MODE_PROGRAM_TOOL } from "@outer/gate/contracts/task-tools"
import { resolveLlmExecution } from "#outer/task/invocation/runtime/llm-execution"
import type { DistributionProcessor } from "#outer/task/invocation/runtime/processor-discovery"
import { apiAccessPlugins } from "#outer/task/invocation/runtime/skill-runtime-packs"
import type { SpaceRuntimeContext } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import type { CompiledInstructions } from "#outer/instruction/compiler"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import { attemptBoundaryProjection } from "#outer/task/invocation/scheduler-internal/attempt-input"
import {
  recordValue,
  valueFromAttemptInput,
} from "#outer/task/invocation/scheduler-internal/coerce"
import type { SpacePlan, SpacePlans } from "#outer/task/invocation/space-plans"
import {
  noHarnessAndModelConnected,
  taskStartRefused,
} from "#outer/task/invocation/start-refusal"
import { initialTaskTurn } from "#outer/task/projections/submission"
import { issueAttemptGrant } from "#outer/task/resources/attempt-resource-grant"
import type { TaskBudgetFigure } from "#outer/task/resources/task-budgets"
import type { SpaceAgentHarness } from "#outer/spaces/space-agent-harnesses"

export type PreparedAttemptStart = {
  readonly effectiveSkillManifest: EffectiveSkillManifest
  readonly start: ResolvedAttemptStartInput
  readonly processorExecution: ProcessorExecutionCommit | null
  readonly processor: DistributionProcessor | null
  readonly executor: TaskAttemptExecutor
  readonly attemptGrant: AttemptResourceGrant
  readonly budgetFigures: ReadonlyArray<TaskBudgetFigure>
  readonly runtimeContext: SpaceRuntimeContext
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly system: CompiledInstructions
  readonly placeSections: ReadonlyArray<PlacePromptCandidate>
  readonly agentHarnesses: ReadonlyArray<SpaceAgentHarness>
  readonly rules: SpaceRules | null
  readonly attemptId: string
  readonly startedAt: string
}

export type PlannedStart = {
  readonly task: TaskView
  readonly space: SpacePlan
  readonly plan: PlannedAttempt
  readonly prepared: PreparedAttemptStart
  readonly readSpaces: ReadonlyArray<string>
  readonly definitionSelection: CommittedExecutionSelection | null
  readonly key: string | null
}

export type UnplacedStart = {
  readonly task: TaskView
  readonly plan: PlannedAttempt
  readonly readSpaces: ReadonlyArray<string>
  readonly definitionSelection: CommittedExecutionSelection | null
  readonly unplaced: {
    readonly start: ResolvedAttemptStartInput
    readonly attemptGrant: AttemptResourceGrant
    readonly startedAt: string
    readonly executor: TaskAttemptExecutor
    readonly missing: MissingForStart
  }
}

export type MissingForStart =
  | { readonly kind: "selection" | "model" }
  | {
      readonly kind: "harness" | "installing" | "unread"
      readonly harness: string
    }
  | {
      readonly kind: "sign_in"
      readonly providerId: string
      readonly model: string
    }

const decodeDependencyTaskIds = Schema.decodeUnknownOption(
  Schema.Struct({
    dependencyResults: Schema.optional(
      Schema.Array(Schema.Struct({ taskId: Schema.NonEmptyString })),
    ),
  }),
)

const decodeRequestedCeilings = Schema.decodeUnknownOption(
  Schema.Struct({
    modelTokens: Schema.optional(
      AttemptResourceCeilingsSchema.fields.modelTokens,
    ),
    wallClockMs: AttemptResourceCeilingsSchema.fields.wallClockMs,
  }),
)

function planFailure(message: string) {
  return (cause: unknown) =>
    new SchedulerLifecycleError({
      message: `${message} ${cause instanceof Error ? cause.message : String(cause)}`,
      module: "task.scheduler.plan",
      cause,
    })
}

function refusedPlan(message: string) {
  return new SchedulerLifecycleError({
    message,
    module: "task.scheduler.plan",
  })
}

function runsAgent(task: TaskView) {
  return task.executor === undefined || task.executor.kind === "agent"
}

const TASK_FIELDS_PLANNING_NEVER_READS = [
  "updatedAt",
  "turnRefs",
  "content",
  "outputRefs",
  "currentOutputId",
  "currentRevision",
  "currentResultEvidenceRefs",
  "evidenceRefs",
  "attempts",
  "withheldAttempts",
  "withheldRevisionSequence",
  "settlement",
  "landing",
  "status",
  "waitingOn",
  "waitingReasons",
  "blockedReason",
  "resources",
  "dependsOn",
] as const satisfies ReadonlyArray<keyof TaskView>

const PLANNING_UNREAD: ReadonlySet<string> = new Set(
  TASK_FIELDS_PLANNING_NEVER_READS,
)
const plannedDefinitions = new WeakMap<TaskView, string>()

function declaredTriggers(triggers: NonNullable<TaskView["triggers"]>) {
  return triggers.map(
    ({
      nextAt: _nextAt,
      receiverReachable: _receiverReachable,
      webhookStatus: _webhookStatus,
      ...declared
    }) => declared,
  )
}

function boundFolders(bindings: TaskView["folderBindings"]) {
  return {
    primaryFolderId: bindings.primaryFolderId,
    bindings: bindings.bindings.map(
      ({
        grantReceiptId: _grantReceiptId,
        createdAt: _createdAt,
        rootScopeRevisionId: _rootScopeRevisionId,
        ...bound
      }) => bound,
    ),
  }
}

export function planDefinitionOf(task: TaskView) {
  const known = plannedDefinitions.get(task)
  if (known !== undefined) return known
  const planned = {
    ...task,
    ...(task.triggers === undefined
      ? {}
      : { triggers: declaredTriggers(task.triggers) }),
    folderBindings: boundFolders(task.folderBindings),
  }
  const definition = canonicalJson({
    definition: Object.fromEntries(
      Object.entries(planned).filter(([field]) => !PLANNING_UNREAD.has(field)),
    ),
    firstTurn: initialTaskTurn(task)?.submission.metadata ?? null,
  })
  plannedDefinitions.set(task, definition)
  return definition
}

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json)

const PlanKeyPartsSchema = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      task: Schema.String,
      space: Schema.Tuple([Schema.Json, Schema.Json, Schema.Json, Schema.Json]),
    }),
    [JsonRecordSchema],
  ),
)

const PlanDefinitionPartsSchema = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      definition: Schema.StructWithRest(
        Schema.Struct({
          folderBindings: Schema.StructWithRest(
            Schema.Struct({ bindings: Schema.Array(JsonRecordSchema) }),
            [JsonRecordSchema],
          ),
        }),
        [JsonRecordSchema],
      ),
    }),
    [JsonRecordSchema],
  ),
)

const FolderBaseSchema = Schema.Struct({
  kind: Schema.Literal("workspace"),
  folderId: Schema.String,
  baseVersionRef: Schema.StructWithRest(
    Schema.Struct({
      versionId: Schema.String,
      providerRef: Schema.StructWithRest(
        Schema.Struct({ manifestAddress: Schema.String }),
        [JsonRecordSchema],
      ),
    }),
    [JsonRecordSchema],
  ),
})

const decodePlanKeyParts = Schema.decodeUnknownOption(PlanKeyPartsSchema)
const decodePlanDefinitionParts = Schema.decodeUnknownOption(
  PlanDefinitionPartsSchema,
)
const decodeFolderBase = Schema.decodeUnknownOption(FolderBaseSchema)

type FolderBaseMove = {
  readonly folderId: string
  readonly before: string
  readonly after: string
}

function planKeyBesideFolderBases(key: string) {
  return Option.gen(function* () {
    const parts = yield* decodePlanKeyParts(key)
    const task = yield* decodePlanDefinitionParts(parts.task)
    const bindings = task.definition.folderBindings.bindings
    const bases = bindings.map((binding) => decodeFolderBase(binding))
    const beside = canonicalJson({
      ...parts,
      space: [null, parts.space[1], parts.space[2], parts.space[3]],
      task: {
        ...task,
        definition: {
          ...task.definition,
          folderBindings: {
            ...task.definition.folderBindings,
            bindings: bindings.map((binding, index) =>
              Option.isSome(bases[index] ?? Option.none())
                ? { ...binding, baseVersionRef: null }
                : binding,
            ),
          },
        },
      },
    })
    return { beside, bases }
  })
}

export function folderBaseMovesBetween(kept: string, planned: string) {
  return Option.gen(function* () {
    const before = yield* planKeyBesideFolderBases(kept)
    const after = yield* planKeyBesideFolderBases(planned)
    if (before.beside !== after.beside) return yield* Option.none()
    return before.bases.flatMap((was, index): Array<FolderBaseMove> => {
      const now = after.bases[index] ?? Option.none()
      if (Option.isNone(was) || Option.isNone(now)) return []
      return was.value.baseVersionRef.versionId ===
        now.value.baseVersionRef.versionId
        ? []
        : [
            {
              folderId: was.value.folderId,
              before: was.value.baseVersionRef.providerRef.manifestAddress,
              after: now.value.baseVersionRef.providerRef.manifestAddress,
            },
          ]
    })
  })
}

export function planKeyOf(input: {
  readonly start: AttemptStartInput
  readonly task: TaskView
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly space: SpacePlan
}) {
  if (
    input.start.executionKind !== "primary_task" ||
    !runsAgent(input.task) ||
    input.task.place?.parentWorkspace !== undefined ||
    input.space.rules?.folders?.some((entry) => entry.skills !== undefined)
  )
    return null
  return canonicalJson({
    task: planDefinitionOf(input.task),
    owner: input.ownerPrincipal,
    space: [
      input.space.revision,
      input.space.defaults ?? null,
      input.space.account,
      input.space.webAccess.enabled,
    ],
    start: [
      "provider" in input.start ? input.start.provider : null,
      valueFromAttemptInput(input.start.input, "toolMode") ?? null,
      declaredWorkspaceStrategy(input.start.input),
    ],
  })
}

function authorityRefsKey(refs: ReadonlyArray<string>) {
  return canonicalJson([...new Set(refs)].toSorted(compareCanonicalText))
}

function materializeProcessorStart(input: {
  readonly start: AttemptStartInput
  readonly selection: {
    readonly execution: ExecutionSelectionTuple
    readonly modelId: string
  }
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const selection = input.selection
    const provider = {
      kind: "processor" as const,
      providerId: selection.execution.processorId,
      protocolId: ProcessorProtocol.id,
    }
    const priorProcessorInput =
      "provider" in input.start &&
      (input.start.provider.kind === "processor" ||
        input.start.provider.kind === "task_processor")
        ? yield* Schema.decodeUnknownEffect(ProcessorAttemptInputSchema)(
            input.start.input,
          )
        : undefined
    const priorMetadata = recordValue(
      priorProcessorInput?.metadata ?? input.start.input.metadata,
    )
    const priorTransport = recordValue(priorMetadata.schedulerInternalTransport)
    const { boundaryInput, transport } = attemptBoundaryProjection(
      input.start.input,
    )
    const {
      publishedCallables: _publishedCallables,
      toolDescriptors: _toolDescriptors,
      ...payload
    } = boundaryInput
    const continuation = valueFromAttemptInput(
      input.start.input,
      "continuation",
    )
    const prompt = yield* Schema.decodeUnknownEffect(
      Schema.UndefinedOr(Schema.String),
    )(input.start.input.prompt)
    const workspaceIsolation = yield* Schema.decodeUnknownEffect(
      Schema.UndefinedOr(WorkspaceClaimSchema),
    )(input.start.input.workspaceIsolation)
    const processorInput = {
      ...priorProcessorInput,
      schemaVersion: ATTEMPT_SCHEMA_VERSION,
      provider,
      taskRef: { kind: "task" as const, taskId: input.start.taskId },
      attemptRef: {
        kind: "attempt" as const,
        taskId: input.start.taskId,
        attemptId: input.attemptId,
      },
      authorityRefs: input.start.authorityRefs ?? [],
      inputEvidenceRefs: input.start.evidenceRefs,
      payload: priorProcessorInput?.payload ?? payload,
      workspaceIsolation,
      metadata: {
        ...priorMetadata,
        schedulerInternalTransport: {
          ...priorTransport,
          ...transport,
          ...(continuation === undefined ? {} : { continuation }),
          processorId: selection.execution.processorId,
          modelRouteRef: selection.execution.modelRouteRef,
          modelId: selection.modelId,
          publishedCallables:
            priorTransport.publishedCallables ??
            input.start.input.publishedCallables ??
            [],
        },
      },
    }
    if (prompt !== undefined) Object.assign(processorInput, { prompt })
    const decodedInput = yield* Schema.decodeUnknownEffect(
      ProcessorAttemptInputSchema,
    )(processorInput)
    const decodedStart = {
      schemaVersion: ATTEMPT_SCHEMA_VERSION,
      executionKind: input.start.executionKind,
      executionPurpose: input.start.executionPurpose,
      taskId: input.start.taskId,
      provider,
      input: decodedInput,
      evidenceRefs: input.start.evidenceRefs,
    }
    for (const key of [
      "executionSelection",
      "proposalId",
      "display",
      "parentAttemptRef",
      "childTaskAdmissionRef",
      "idempotencyKey",
      "deadlineAt",
      "cancellationRef",
      "authorityRefs",
      "capabilityCeiling",
      "withheldCallables",
      "artifactRefs",
    ] as const) {
      const value = input.start[key]
      if (value !== undefined) Object.assign(decodedStart, { [key]: value })
    }
    return yield* Schema.decodeUnknownEffect(ResolvedAttemptStartInputSchema)(
      decodedStart,
    )
  })
}

function modelRouteCapabilityOf(input: {
  readonly selection: ProcessorExecutionCommit["decision"]["selection"]
  readonly catalog: SpaceRuntimeContext["internalModelCatalog"]
}) {
  return Effect.gen(function* () {
    const routes = input.catalog.executionModels.filter(
      (route) =>
        route.processorId === input.selection.execution.processorId &&
        route.modelRouteRef.accessProviderId ===
          input.selection.execution.modelRouteRef.accessProviderId &&
        route.modelRouteRef.routeId ===
          input.selection.execution.modelRouteRef.routeId &&
        (route.modelId ?? route.nativeModelId) === input.selection.modelId,
    )
    const route = routes[0]
    if (routes.length !== 1 || route === undefined)
      return yield* refusedPlan(
        "The Task's harness and model have no unique model route in its Space.",
      )
    return yield* Schema.decodeUnknownEffect(
      ProcessorModelRouteCapabilitySchema,
    )({
      source: route.modelRouteSource,
      contextWindowTokens: route.limit?.context ?? null,
    })
  })
}

function processorExecutionOf(input: {
  readonly start: AttemptStartInput
  readonly task: TaskView
  readonly attemptId: string
  readonly authored: CommittedExecutionSelection
  readonly space: SpacePlan
  readonly catalog: HeldExecutionCatalog
  readonly rulesVersionId: string
  readonly attemptGrant: AttemptResourceGrant
  readonly keeps: boolean
}) {
  return Effect.gen(function* () {
    const policy = input.space.inventory.policy
    const spaceId = input.task.spaceRef.spaceId
    const catalog = input.catalog.catalog
    const decision = yield* resolveAttemptExecutionDecision({
      basis: {
        schemaVersion: ATTEMPT_EXECUTION_BASIS_SCHEMA_VERSION,
        attemptAddress: {
          kind: "attempt",
          taskId: input.task.taskId,
          attemptId: input.attemptId,
        },
        authored: input.authored,
        executionKind: input.start.executionKind,
        executorClass: "processor_model",
        authority: {
          spaceId,
          rulesVersionId: input.rulesVersionId,
          catalogRevision: catalog.revision,
          catalogDigest: catalog.digest,
          toolRosterRevision: policy.revision,
          toolRosterDigest: yield* executionSelectionContentDigest(policy),
        },
        evidenceRefs: input.start.evidenceRefs.map((ref) =>
          "evidenceId" in ref ? ref.evidenceId : JSON.stringify(ref),
        ),
        budget: {
          remaining: input.attemptGrant.ceilings.modelTokens ?? null,
          reserved: 0,
          consumed: 0,
          unit: "model_tokens",
        },
        budgetFrontierRef: yield* executionSelectionContentDigest(
          input.attemptGrant,
        ),
      },
      catalog: input.catalog,
      ...(input.space.defaults === undefined
        ? {}
        : { defaults: input.space.defaults }),
    })
    const toolMode = valueFromAttemptInput(input.start.input, "toolMode")
    const processorId = decision.selection.execution.processorId
    const native = input.space.inventory.nativeByProcessor.get(processorId)
    const notHeld =
      native === undefined
        ? []
        : yield* nativeToolsNotHeld({
            task: input.task,
            toolMode: Predicate.isString(toolMode) ? toolMode : undefined,
            manifest: native.manifest,
            processorId,
            sources: input.space.runtimeContext.pluginRuntimeSources,
            modelRouteId: decision.selection.execution.modelRouteRef.routeId,
            agentId: decision.selection.execution.agentId,
          })
    const keptKey = input.keeps
      ? canonicalJson({
          selection: decision.selection.resolutionDigest,
          toolMode: toolMode ?? null,
          tools: input.task.tools ?? null,
          authorityRefs: authorityRefsKey(input.attemptGrant.authorityRefs),
          nativeToolsNotHeld: notHeld,
        })
      : null
    const kept =
      keptKey === null ? undefined : input.space.kept.executions.get(keptKey)
    if (kept !== undefined) {
      const processorExecution: ProcessorExecutionCommit = {
        ...kept.execution,
        decision,
      }
      return { processor: kept.processor, processorExecution }
    }
    const processor = input.space.runtimeContext.processors.find(
      (candidate) => candidate.processorId === processorId,
    )
    if (processor === undefined || native === undefined)
      return yield* refusedPlan(
        `The Task's harness ${processorId} has no prepared native inventory.`,
      )
    const liveCall = processor.protocolCapabilities?.liveCall === true
    const codeModeExposure = liveCall
      ? undefined
      : yield* captureProcessorModelToolExposure({
          runtimeContext: input.space.runtimeContext,
          toolsDisabled: toolMode === "none" || input.task.tools?.length === 0,
        })
    const programSurface =
      codeModeExposure?.tools.some(
        (tool) => tool.name === CODE_MODE_PROGRAM_TOOL,
      ) === true
    const committed = {
      schemaVersion: PROCESSOR_EXECUTION_COMMIT_SCHEMA_VERSION,
      modelRouteCapability: yield* modelRouteCapabilityOf({
        selection: decision.selection,
        catalog: input.space.runtimeContext.internalModelCatalog,
      }),
      decision,
      callableRoster: yield* commitExecutionSelectionCallableRoster({
        selection: decision.selection,
        policy,
        nativeManifestDigest: native.manifest.digest,
        codeMode: codeModeExposure !== undefined,
        defersTools: processor.protocolCapabilities?.defersTools === true,
        programSurface,
        ...(input.task.tools === undefined
          ? {}
          : { taskTools: input.task.tools }),
        nativeToolsNotHeld: notHeld,
      }),
    }
    const processorExecution = yield* Schema.decodeUnknownEffect(
      ProcessorExecutionCommitSchema,
    )(
      codeModeExposure
        ? { ...committed, modelToolExposure: codeModeExposure }
        : committed,
    )
    if (keptKey !== null) {
      const { decision: _decision, ...execution } = processorExecution
      input.space.kept.executions.set(keptKey, { execution, processor })
    }
    return { processor, processorExecution }
  })
}

function authoredSelection<E, R, E2, R2, E3, R3>(input: {
  readonly start: AttemptStartInput
  readonly task: TaskView
  readonly fallback: Effect.Effect<ExecutionSelectionChoice, E, R>
  readonly provisional: Effect.Effect<
    Option.Option<ExecutionSelectionTuple>,
    E2,
    R2
  >
  readonly spaceDefault: Effect.Effect<
    Option.Option<ExecutionSelectionTuple>,
    E3,
    R3
  >
  readonly withdrawn: (selection: ExecutionSelectionTuple) => boolean
}) {
  return Effect.gen(function* () {
    if (input.start.executionKind !== "primary_task")
      return {
        authored: input.start.executionSelection,
        resolved: null,
        unselected: false,
      }
    const definition = input.task.executionSelection
    const own = definition.selection
    if (own !== undefined && followsSpaceDefault(input.task)) {
      const current = yield* input.spaceDefault
      if (
        Option.isSome(current) &&
        !input.withdrawn(current.value) &&
        canonicalJson(current.value) !== canonicalJson(own)
      ) {
        const followed = committedChoice(definition, {
          selection: current.value,
        })
        return { authored: followed, resolved: followed, unselected: false }
      }
    }
    if (own !== undefined && !input.withdrawn(own))
      return { authored: definition, resolved: null, unselected: false }
    const found = yield* input.fallback.pipe(
      Effect.map(Option.some),
      Effect.catchIf(
        (failure) => Option.isSome(taskStartRefused(failure)),
        () => Effect.succeed(Option.none<ExecutionSelectionChoice>()),
      ),
    )
    if (own !== undefined) {
      const authored =
        Option.isSome(found) && !input.withdrawn(found.value.selection)
          ? committedChoice(definition, found.value)
          : definition
      return { authored, resolved: null, unselected: false }
    }
    if (Option.isSome(found)) {
      const resolved = committedChoice(definition, found.value)
      return { authored: resolved, resolved, unselected: false }
    }
    const provisional = yield* input.provisional
    if (Option.isNone(provisional)) return yield* noHarnessAndModelConnected()
    const authored: CommittedExecutionSelection = {
      ...definition,
      selection: provisional.value,
    }
    return { authored, resolved: null, unselected: true }
  })
}

type SelectionChoice = Effect.Success<
  ReturnType<typeof authoredSelection<never, never, never, never, never, never>>
>

export type HeldSelection = {
  readonly allowed: ReadonlyArray<string> | null
  readonly chose: SelectionChoice
}

function listedStartOf(
  start: AttemptStartInput,
  task: TaskView,
  space: SpacePlan,
) {
  return runsAgent(task) && start.executionKind === "primary_task"
    ? withTaskPromptTools(start, space.tools)
    : start
}

function startRestrictionOf(task: TaskView, listed: AttemptStartInput) {
  return inheritedReadRestriction({
    taskId: task.taskId,
    spaceId: task.spaceRef.spaceId,
    fromTaskIds: [
      ...(task.place?.with === undefined ? [] : [task.place.with]),
      ...Option.match(decodeDependencyTaskIds(listed.input), {
        onNone: () => [],
        onSome: (decoded) =>
          (decoded.dependencyResults ?? []).map(
            (dependency) => dependency.taskId,
          ),
      }),
    ],
  }).pipe(
    Effect.mapError(
      planFailure("The Task could not read what its consumed results allow."),
    ),
  )
}

function selectionChoiceOf(input: {
  readonly start: AttemptStartInput
  readonly task: TaskView
  readonly space: SpacePlan
  readonly defaults: SpacePlan["defaults"]
  readonly spacePlans: SpacePlans
}) {
  const base = { ...input.space, defaults: input.defaults }
  return authoredSelection({
    start: input.start,
    task: input.task,
    fallback: input.spacePlans.selectionAt({
      base,
      actingPersonId: input.task.identity.personId,
    }),
    provisional: input.spacePlans.provisionalAt(base),
    spaceDefault: input.spacePlans.namedDefaultAt({
      base,
      actingPersonId: input.task.identity.personId,
    }),
    withdrawn: (selection) =>
      missingForStart({ space: input.space, selection, unselected: false })
        .kind === "harness",
  })
}

export function heldSelectionOf(input: {
  readonly start: AttemptStartInput
  readonly task: TaskView
  readonly space: SpacePlan
  readonly spacePlans: SpacePlans
}) {
  return Effect.gen(function* () {
    const listed = listedStartOf(input.start, input.task, input.space)
    const restriction = yield* startRestrictionOf(input.task, listed)
    const allowed =
      restriction.allowed === undefined ? null : [...restriction.allowed]
    const held: HeldSelection = {
      allowed,
      chose: yield* selectionChoiceOf({
        start: {
          ...listed,
          authorityRefs: [...new Set(listed.authorityRefs ?? [])],
        },
        task: input.task,
        space: input.space,
        defaults:
          allowed === null
            ? input.space.defaults
            : executionDefaultsLimitedTo(input.space.defaults, allowed),
        spacePlans: input.spacePlans,
      }),
    }
    return held
  })
}

function harnessMissing(input: {
  readonly space: SpacePlan
  readonly catalog: HeldExecutionCatalog
  readonly selection: ExecutionSelectionTuple
}) {
  const processorId = input.selection.processorId
  return (
    input.catalog.entryOf(input.selection)?.eligible !== true ||
    !input.space.runtimeContext.processors.some(
      (processor) => processor.processorId === processorId,
    ) ||
    !input.space.inventory.processors.some(
      (processor) =>
        processor.processorId === processorId && processor.eligible,
    ) ||
    !input.space.inventory.nativeByProcessor.has(processorId)
  )
}

function missingForStart(input: {
  readonly space: SpacePlan
  readonly selection: ExecutionSelectionTuple
  readonly unselected: boolean
}): MissingForStart {
  if (input.unselected) return { kind: "selection" }
  const harness = input.selection.processorId
  if (
    !input.space.runtimeContext.processors.some(
      (processor) => processor.processorId === harness,
    )
  )
    return { kind: "harness", harness }
  const catalog = input.space.runtimeContext.internalModelCatalog
  if (catalog.discoveryInstalling.includes(harness))
    return { kind: "installing", harness }
  if (catalog.discoveryUnavailable.includes(harness))
    return { kind: "unread", harness }
  const route = input.selection.modelRouteRef
  const model = catalog.executionModels.find(
    (candidate) =>
      candidate.processorId === harness &&
      candidate.modelRouteRef.accessProviderId === route.accessProviderId &&
      candidate.modelRouteRef.routeId === route.routeId,
  )
  return model?.unavailableReason === "credential_required"
    ? {
        kind: "sign_in",
        providerId: model.credentialProviderId ?? model.accessProviderId,
        model: model.displayName,
      }
    : { kind: "model" }
}

function executorViewOf(
  selection: ExecutionSelectionTuple,
): TaskAttemptExecutor {
  return {
    kind: "agent",
    harness: selection.processorId,
    model: selection.modelRouteRef.routeId,
    thinking:
      selection.reasoning.kind === "set"
        ? selection.reasoning.value
        : "default",
    speed:
      selection.speed.kind === "standard"
        ? "standard"
        : selection.speed.serviceTierId,
  }
}

function grantFoldersOf(task: TaskView): GrantPlan["folders"] {
  return task.folderBindings.bindings
    .filter((binding) => binding.status === "active")
    .map((binding) => ({
      folderId: binding.folderId,
      mode:
        binding.kind === "workspace" && binding.access === "read_write"
          ? ("edit" as const)
          : ("read" as const),
    }))
}

function withBorrowed(
  own: GrantPlan["folders"],
  parent: TaskView | null,
  readOnly: boolean,
): GrantPlan["folders"] {
  if (parent === null) return own
  return [
    ...own,
    ...grantFoldersOf(parent)
      .filter(
        (folder) => !own.some((held) => held.folderId === folder.folderId),
      )
      .map((folder) =>
        readOnly ? { ...folder, mode: "read" as const } : folder,
      ),
  ]
}

type HarnessStart = {
  readonly start: ResolvedAttemptStartInput
  readonly attemptGrant: AttemptResourceGrant
  readonly startedAt: string
  readonly executor: TaskAttemptExecutor
}

export function harnessStartOf(
  planned: PlannedStart | UnplacedStart,
): HarnessStart {
  if ("unplaced" in planned) return planned.unplaced
  return {
    start: planned.prepared.start,
    attemptGrant: planned.prepared.attemptGrant,
    startedAt: planned.prepared.startedAt,
    executor: planned.prepared.executor,
  }
}

export function planStart(input: {
  readonly start: AttemptStartInput
  readonly task: TaskView
  readonly workspaceParent: TaskView | null
  readonly attemptId: string
  readonly grantId: string
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly space: SpacePlan
  readonly key: string | null
  readonly spacePlans: SpacePlans
  readonly effectiveSkillAdmission: Pick<
    EffectiveSkillManifestAdmissionServiceApi,
    "resolveForTask"
  >
  readonly held?: HeldSelection
}) {
  return Effect.gen(function* () {
    const task = input.task
    const space = input.space
    const attemptId = input.attemptId
    const startedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const programTask =
      task.executor?.kind === "program" &&
      input.start.executionKind === "primary_task"
    const needsProcessorSelection =
      !programTask &&
      (!("provider" in input.start) ||
        input.start.provider.kind === "processor" ||
        input.start.provider.kind === "task_processor")
    const listed = listedStartOf(input.start, task, space)
    const restriction = yield* startRestrictionOf(task, listed)
    const allowed =
      restriction.allowed === undefined ? undefined : [...restriction.allowed]
    const authorityRefs = [...new Set(listed.authorityRefs ?? [])]
    const requestedCeilings = decodeRequestedCeilings(
      listed.input.requestedResourceCeilings,
    )
    const issued = yield* issueAttemptGrant({
      task,
      grantId: input.grantId,
      attemptId,
      authorityRefs,
      capabilityCeiling: listed.capabilityCeiling ?? [],
      requestedDeadlineAt: listed.deadlineAt ?? null,
      cancellationRef: listed.cancellationRef ?? `cancellation:${attemptId}`,
      issuedAt: startedAt,
      ...(Option.isSome(requestedCeilings)
        ? { requestedCeilings: requestedCeilings.value }
        : {}),
    })
    const attemptGrant = issued.grant
    const start: AttemptStartInput = { ...listed, authorityRefs }
    const keeps = input.key !== null
    const planWith = (
      promptRef: string,
      executor: PlannedExecutor,
      tools: ReadonlyArray<string>,
    ) =>
      planAttempt({
        grantId: input.grantId,
        executor,
        goalRevision: task.goalRef.revisionId,
        account: space.account,
        promptRef,
        tools: [...attemptGrant.capabilityCeiling, ...tools],
        folders: withBorrowed(
          grantFoldersOf(task),
          input.workspaceParent,
          task.place?.readOnly === true,
        ),
        budgets: Object.entries(attemptGrant.ceilings).flatMap(
          ([name, limit]) =>
            typeof limit === "number" ? [{ name, limit }] : [],
        ),
        authorityRefs: attemptGrant.authorityRefs,
      })
    const defaults =
      allowed === undefined
        ? space.defaults
        : executionDefaultsLimitedTo(space.defaults, allowed)
    const llmExecution = (catalog: HeldExecutionCatalog) =>
      resolveLlmExecution({
        catalog,
        ...(defaults === undefined ? {} : { executionDefaults: defaults }),
      }).pipe(
        Effect.mapError(
          planFailure("The harnesses llm() may reach could not be resolved."),
        ),
      )
    let processorExecution: ProcessorExecutionCommit | null = null
    let processor: DistributionProcessor | null = null
    let executor: TaskAttemptExecutor
    let sessionTools: ReadonlyArray<string> = []
    let definitionSelection: CommittedExecutionSelection | null = null
    let resolved: ResolvedAttemptStartInput
    if (needsProcessorSelection) {
      const catalog = space.heldCatalog
      const llmCatalog = space.llmCatalog
      const rulesVersionId = space.rulesVersionId
      if (catalog === null || llmCatalog === null || rulesVersionId === null)
        return yield* refusedPlan(
          "An agent Attempt requires its Task's pinned Space rules.",
        )
      const chose =
        input.held !== undefined &&
        sameCanonicalJson(input.held.allowed, allowed ?? null)
          ? input.held.chose
          : yield* selectionChoiceOf({
              start,
              task,
              space,
              defaults,
              spacePlans: input.spacePlans,
            })
      const authored = chose.authored
      definitionSelection = chose.resolved
      if (authored === undefined)
        return yield* refusedPlan(
          "A utility Attempt requires the selection it was started with.",
        )
      if (
        allowed !== undefined &&
        authored.selection !== undefined &&
        !allowed.includes(authored.selection.processorId)
      )
        return yield* noHarnessAndModelConnected()
      if (
        start.executionKind === "primary_task" &&
        authored.selection !== undefined &&
        (chose.unselected ||
          harnessMissing({ space, catalog, selection: authored.selection }))
      ) {
        const named = authored.selection
        const unplaced: UnplacedStart = {
          task,
          plan: planWith(
            (yield* space.prompt("native")).promptRef,
            {
              executorId: named.processorId,
              modelId: named.modelRouteRef.routeId,
              selection: named,
            },
            space.tools.publishedCallables.map((callable) => callable.address),
          ),
          readSpaces: restriction.added,
          definitionSelection,
          unplaced: {
            start: yield* materializeProcessorStart({
              start,
              selection: {
                execution: named,
                modelId: named.modelRouteRef.routeId,
              },
              attemptId,
            }).pipe(
              Effect.mapError(
                planFailure("The Task's start could not be planned."),
              ),
            ),
            attemptGrant,
            startedAt,
            executor: executorViewOf(named),
            missing: missingForStart({
              space,
              selection: named,
              unselected: chose.unselected,
            }),
          },
        }
        return unplaced
      }
      const chosen = yield* processorExecutionOf({
        start,
        task,
        attemptId,
        authored,
        space,
        catalog,
        rulesVersionId,
        attemptGrant,
        keeps,
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SchedulerLifecycleError
            ? cause
            : planFailure("The Task's harness and model could not be planned.")(
                cause,
              ),
        ),
      )
      processorExecution = chosen.processorExecution
      processor = chosen.processor
      executor = executorViewOf(processorExecution.decision.selection.execution)
      sessionTools = processorExecution.callableRoster.callables.map(
        (callable) => callable.address,
      )
      resolved = yield* materializeProcessorStart({
        start:
          processorExecution.modelToolExposure === undefined
            ? start
            : {
                ...start,
                input: {
                  ...start.input,
                  programTaskInput: yield* buildProgramTaskInput({
                    task,
                    dependencyResults: start.input.dependencyResults,
                    triggerEvent: start.input.triggerEvent,
                  }),
                  llmExecution: yield* llmExecution(llmCatalog),
                },
              },
        selection: processorExecution.decision.selection,
        attemptId,
      }).pipe(
        Effect.mapError(planFailure("The Task's start could not be planned.")),
      )
    } else if (programTask) {
      const program = yield* prepareProgramTaskStart({
        task,
        start,
        webAccess: space.webAccess,
      }).pipe(
        Effect.mapError(
          planFailure("The program Task's start could not be planned."),
        ),
      )
      const prepared = program.start
      executor = { kind: "program", language: program.language }
      sessionTools = program.tools
      const codeMode = Schema.decodeUnknownOption(TaskProgramSchema)(
        task.executor,
      ).pipe(Option.exists((program) => program.language === "code_mode"))
      const llm =
        codeMode && space.llmCatalog !== null
          ? yield* llmExecution(space.llmCatalog).pipe(
              Effect.map(Option.some),
              Effect.catch((cause) =>
                Effect.logWarning(
                  "The program starts without llm(); a call to it is refused with llm_unavailable.",
                  { taskId: task.taskId, cause: cause.message },
                ).pipe(Effect.as(Option.none())),
              ),
            )
          : Option.none()
      resolved = Option.isNone(llm)
        ? prepared
        : { ...prepared, input: { ...prepared.input, llmExecution: llm.value } }
    } else {
      if (!("provider" in start))
        return yield* refusedPlan(
          "An unresolved execution target cannot be planned.",
        )
      return yield* refusedPlan(
        `This start names provider ${start.provider.providerId} directly and is not its Task's own program start, so no executor was prepared for it.`,
      )
    }
    const skillsKey = keeps
      ? canonicalJson({
          owner: input.ownerPrincipal,
          personId: task.identity.personId,
          requested:
            resolved.input[PREPARED_SKILL_SELECTION_REQUEST_INPUT_KEY] ?? null,
          authored:
            resolved.input[EFFECTIVE_SKILL_MANIFEST_RESERVED_INPUT_KEY] ?? null,
          submitted:
            initialTaskTurn(task)?.submission.metadata?.[
              PREPARED_SKILL_SELECTION_REQUEST_INPUT_KEY
            ] ?? null,
          authorityRefs: authorityRefsKey(attemptGrant.authorityRefs),
        })
      : null
    const keptSkills =
      skillsKey === null ? undefined : space.kept.skills.get(skillsKey)
    const effectiveSkillManifest =
      keptSkills ??
      (yield* input.effectiveSkillAdmission.resolveForTask({
        taskId: task.taskId,
        attemptInput: resolved.input,
        apiAccessPlugins: apiAccessPlugins(
          space.runtimeContext.pluginRuntimeSources,
        ),
      }))
    if (skillsKey !== null && keptSkills === undefined)
      space.kept.skills.set(skillsKey, effectiveSkillManifest)
    const selection = processorExecution?.decision.selection
    const prompt = yield* space.prompt(
      processorExecution?.modelToolExposure?.tools.some(
        (tool) => tool.name === CODE_MODE_PROGRAM_TOOL,
      )
        ? "program"
        : "native",
    )
    const plan = planWith(
      prompt.promptRef,
      {
        executorId: resolved.provider.providerId,
        modelId: selection?.modelId ?? null,
        selection: selection?.execution ?? null,
      },
      sessionTools,
    )
    const planned: PlannedStart = {
      task,
      space,
      plan,
      readSpaces: restriction.added,
      definitionSelection,
      key:
        input.key === null || definitionSelection === null
          ? input.key
          : planKeyOf({
              start: input.start,
              task: { ...task, executionSelection: definitionSelection },
              ownerPrincipal: input.ownerPrincipal,
              space,
            }),
      prepared: {
        effectiveSkillManifest,
        start: resolved,
        processorExecution,
        processor,
        executor,
        attemptGrant,
        budgetFigures: issued.budgetFigures,
        runtimeContext: space.runtimeContext,
        ownerPrincipal: input.ownerPrincipal,
        system: prompt.system,
        placeSections: space.placeSections,
        agentHarnesses: space.agentHarnesses,
        rules: space.rules,
        attemptId,
        startedAt,
      },
    }
    return planned
  })
}
