import type { AttemptPromptPlaceContext } from "#outer/instruction/plugin-sections"
import { automaticChild } from "#outer/task/core/agent-child"
import type { AttemptPlacement } from "#outer/execution-host/surface-selection-service"
import { conversationProcessIdentity } from "#outer/task/invocation/runtime/conversation-process-identity"
import {
  decodeCommittedLlmExecution,
  llmHarnessesBeyond,
} from "#outer/task/invocation/runtime/llm-execution"
import { captureFolderPreparationAuthority } from "#outer/folders/preparation-authority"
import type { PreparedAttemptStart } from "#outer/task/invocation/scheduler-internal/start-plan"
import { decodeAttemptInputPlace } from "@outer/gate/contracts/place"
import { taskRunsIsolatedOnly } from "#outer/execution-host/task-place"
import { type ResolvedAttemptStartInput } from "@outer/gate/contracts"
import { type TaskPlaceBinding } from "@outer/gate/contracts/place"
import type { TaskView } from "@outer/gate/contracts/task"
import {
  PublishedCallableSchema,
  type PublishedCallable,
} from "@outer/services/tool"
import { Effect, Option, Schema, type Types } from "effect"
import type { ExecutionHostedRunnerServiceApi } from "#outer/execution-host/runner-host"
import type { LocalComputerIdentityApi } from "#outer/computers/local-computer-identity"
import type { OuterSpacesRepositoryApi } from "#outer/spaces/repository"
import type { TaskServiceApi } from "#outer/roots/service"
import type { ProcessorExecutionCommit } from "@outer/gate/contracts/execution-selection"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import type { AttemptConversationEvidenceProgramApi } from "#outer/task/invocation/scheduler-programs/conversation-evidence"
import {
  attemptExecutionOf,
  modelToolDefinitionsFromInvocationInput,
} from "#outer/task/invocation/scheduler-internal/attempt-input"
import {
  recordValue,
  stringFromAttemptInput,
  valueFromAttemptInput,
} from "#outer/task/invocation/scheduler-internal/coerce"

import {
  type AttemptRuntimePackSourceInput,
  type AttemptRuntimePackBindingServiceApi,
} from "#outer/task/invocation/runtime/runtime-pack-binding"
import type { BoundSpaceRuntimeContextMapApi } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import { spaceRuntimeContextRevision } from "#outer/task/invocation/runtime/space-runtime-context-revision"
import type { TaskAttemptRunProfileServiceApi } from "#outer/task/invocation/run-profile"
import type { TaskQueryApi } from "#outer/task/queries/service"
import { SchedulerLifecycleError } from "#outer/task/errors"
import { makeAttemptPromptProgram } from "#outer/task/invocation/scheduler-programs/attempt-prompt"

type AttemptAdmissionServices = {
  readonly taskQueries: TaskQueryApi
  readonly taskTrees: TaskServiceApi
  readonly conversationEvidenceProgram: AttemptConversationEvidenceProgramApi
  readonly spaces: Option.Option<OuterSpacesRepositoryApi>
  readonly runtimePackBindings: AttemptRuntimePackBindingServiceApi
  readonly runProfile: TaskAttemptRunProfileServiceApi
  readonly localComputerIdentity: LocalComputerIdentityApi
  readonly spaceRuntimeContextMap: BoundSpaceRuntimeContextMapApi
  readonly hostedRunner: ExecutionHostedRunnerServiceApi
  readonly prepareAttemptPrompt: ReturnType<typeof makeAttemptPromptProgram>
}

function commitAttemptCallableGrant(
  start: ResolvedAttemptStartInput,
  processorExecution: ProcessorExecutionCommit | null = null,
) {
  return Effect.gen(function* () {
    const providerKind = start.provider.kind
    const processorInput =
      providerKind === "processor" || providerKind === "task_processor"
    if (
      !processorInput &&
      providerKind !== "model" &&
      providerKind !== "realtime"
    )
      return start
    const existing = yield* Schema.decodeUnknownEffect(
      Schema.Array(PublishedCallableSchema),
      { onExcessProperty: "error" },
    )(valueFromAttemptInput(start.input, "publishedCallables") ?? [])
    const admitted = new Map<string, PublishedCallable>()
    const rosterAddresses =
      processorExecution === null
        ? undefined
        : new Set(
            processorExecution.callableRoster.callables.map(
              (callable) => callable.address,
            ),
          )
    for (const callable of existing) {
      if (
        rosterAddresses !== undefined &&
        !rosterAddresses.has(callable.address)
      )
        continue
      const prior = admitted.get(callable.address)
      if (prior && canonicalJson(prior) !== canonicalJson(callable))
        return yield* Effect.fail(
          new SchedulerLifecycleError({
            message: `Invocation callable grant contains conflicting declarations for ${callable.address}.`,
            module: "task.scheduler",
          }),
        )
      admitted.set(callable.address, callable)
    }
    const publishedCallables = [...admitted.values()]
    if (!processorInput)
      return { ...start, input: { ...start.input, publishedCallables } }
    const metadata = recordValue(start.input.metadata)
    const { publishedCallables: _priorCallables, ...processorFields } =
      start.input
    return {
      ...start,
      input: {
        ...processorFields,
        metadata: {
          ...metadata,
          schedulerInternalTransport: {
            ...recordValue(metadata.schedulerInternalTransport),
            publishedCallables,
          },
        },
      },
    }
  })
}

export function makeAttemptPlacementRequest(
  services: Pick<AttemptAdmissionServices, "spaces" | "runtimePackBindings">,
) {
  const { spaces, runtimePackBindings } = services
  const keptPlans = new Map<
    string,
    {
      readonly key: string
      readonly plan: Effect.Success<
        ReturnType<AttemptRuntimePackBindingServiceApi["plan"]>
      >
    }
  >()
  return (input: {
    readonly start: ResolvedAttemptStartInput
    readonly preparedStart: PreparedAttemptStart
    readonly task: TaskView
    readonly operationHash: string
  }) =>
    Effect.gen(function* () {
      const task = input.task
      const prepared = input.preparedStart
      const attemptId = prepared.attemptId
      const processorExecution = prepared.processorExecution
      const effectiveSkillManifest = prepared.effectiveSkillManifest
      const ownerPrincipal = prepared.ownerPrincipal
      const runtimeContext = prepared.runtimeContext
      const committedStart: ResolvedAttemptStartInput =
        yield* commitAttemptCallableGrant(input.start, processorExecution)
      const persistedSpace = Option.isSome(spaces)
        ? yield* spaces.value
            .getUserSpaceById(ownerPrincipal, task.identity.spaceId)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new SchedulerLifecycleError({
                    message: `Attempt ${attemptId} Space identity could not be resolved before runtime-pack admission.`,
                    module: "task.scheduler",
                    cause,
                  }),
              ),
            )
        : null
      const runtimePackProcessorId = stringFromAttemptInput(
        committedStart.input,
        "processorId",
      )
      let runtimePackSourceInput: AttemptRuntimePackSourceInput = {
        effectiveSkillManifest,
        attemptId,
        taskId: task.taskId,
        personId: task.identity.personId,
        spaceId: persistedSpace?.id ?? task.identity.spaceId,
        ownerPrincipal,
        provider: committedStart.provider,
        runtimeContext,
        conversationProcessIdentity: conversationProcessIdentity({
          task,
          execution: processorExecution,
        }),
        folderSources: task.folderBindings.bindings
          .filter((binding) => binding.status === "active")
          .map((binding) => binding.registration.source),
      }
      if (runtimePackProcessorId) {
        runtimePackSourceInput = {
          ...runtimePackSourceInput,
          processorId: runtimePackProcessorId,
        }
      }
      const llmExecution = decodeCommittedLlmExecution(
        valueFromAttemptInput(committedStart.input, "llmExecution"),
      )
      const llmProcessorIds = Option.match(llmExecution, {
        onNone: () => [],
        onSome: (execution) =>
          llmHarnessesBeyond(execution, runtimePackProcessorId ?? undefined),
      })
      if (llmProcessorIds.length > 0)
        runtimePackSourceInput = { ...runtimePackSourceInput, llmProcessorIds }
      const { attemptId: _attemptId, ...planned } = runtimePackSourceInput
      const planSlot = canonicalJson([
        planned.personId,
        planned.spaceId,
        runtimePackProcessorId ?? planned.provider.providerId,
      ])
      const planKey = canonicalJson({
        context: yield* spaceRuntimeContextRevision(runtimeContext),
        provider: planned.provider,
        processorId: planned.processorId ?? null,
        llmProcessorIds: planned.llmProcessorIds ?? [],
        folderSources: planned.folderSources ?? [],
        skills: planned.effectiveSkillManifest?.digest ?? null,
      })
      const keptPlan = keptPlans.get(planSlot)
      const plannedRuntimePacks =
        keptPlan !== undefined && keptPlan.key === planKey
          ? keptPlan.plan
          : yield* runtimePackBindings.plan(planned).pipe(
              Effect.tap((plan) =>
                Effect.sync(() =>
                  keptPlans.set(planSlot, { key: planKey, plan }),
                ),
              ),
              Effect.mapError(
                (cause) =>
                  new SchedulerLifecycleError({
                    message: `Attempt ${attemptId} runtime-pack requirements could not be frozen before placement: ${cause.message}`,
                    module: "task.scheduler",
                    cause,
                  }),
              ),
            )
      const stepPlace = decodeAttemptInputPlace(input.start.input)
      if (Option.isNone(stepPlace))
        return yield* Effect.fail(
          new SchedulerLifecycleError({
            message: `Attempt ${attemptId} names a step place that is not a pinned place choice.`,
            module: "task.scheduler",
          }),
        )
      const packet = taskRunsIsolatedOnly(task)
      const placement: Types.Mutable<AttemptPlacement> = {
        spaceId: task.spaceRef.spaceId,
        packet,
      }
      if (stepPlace.value.place !== undefined)
        placement.place = stepPlace.value.place
      if (
        automaticChild(task.origin) &&
        task.taskId !== task.rootRef.taskId &&
        (task.executor?.kind ?? "agent") === "agent" &&
        !task.standing &&
        !task.place?.parentWorkspace
      )
        placement.coLocate = true
      return {
        persistedSpace,
        runtimePackSourceInput,
        runtimePackProcessorId,
        llmExecution,
        plannedRuntimePacks,
        packet,
        placement,
        operationRef: {
          operationId: `invocation-attempt-operation:${attemptId}`,
          operationHash: input.operationHash,
          rootId: task.rootRef.taskId,
          taskId: task.taskId,
          attemptId,
        },
      }
    })
}

export type AttemptPlacementRequest = Effect.Success<
  ReturnType<ReturnType<typeof makeAttemptPlacementRequest>>
>

export type HarnessSessionCommit = Effect.Success<
  ReturnType<ReturnType<typeof makeHarnessSessionCommit>>
>

export function makeHarnessSessionCommit(
  services: Pick<AttemptAdmissionServices, "prepareAttemptPrompt">,
) {
  return (input: {
    readonly preparedStart: PreparedAttemptStart
    readonly task: TaskView
    readonly place: TaskPlaceBinding
    readonly attemptPlace?: AttemptPromptPlaceContext | undefined
    readonly sessionKey: string
    readonly unreachableServices: ReadonlyArray<string>
  }) =>
    Effect.gen(function* () {
      const task = input.task
      const prepared = input.preparedStart
      const attemptGrant = {
        ...prepared.attemptGrant,
        attemptRef: {
          ...prepared.attemptGrant.attemptRef,
          attemptId: input.sessionKey,
        },
      }
      const processorExecution = prepared.processorExecution
      const start = yield* commitAttemptCallableGrant(
        prepared.start,
        processorExecution,
      )
      const { instructionCommit, folderAuthoritySnapshot } =
        yield* services.prepareAttemptPrompt({
          folderPreparationAuthority: yield* captureFolderPreparationAuthority(
            prepared.runtimeContext,
          ),
          taskPlaceBinding: input.place,
          processorExecution,
          start,
          task,
          attemptId: input.sessionKey,
          goalRevisionId: task.goalRef.revisionId,
          admittedAt: prepared.startedAt,
          attemptGrant,
          evidenceRefs: start.evidenceRefs,
          effectiveSkillManifest: prepared.effectiveSkillManifest,
          modelToolDefinitions: modelToolDefinitionsFromInvocationInput(
            start.input,
          ),
          system: prepared.system,
          placeSections: prepared.placeSections,
          attemptPlace: input.attemptPlace,
          agentHarnesses: prepared.agentHarnesses,
          unreachableServices: input.unreachableServices,
        })
      return {
        sessionKey: input.sessionKey,
        start,
        execution: attemptExecutionOf(start, task, attemptGrant),
        processorExecution,
        effectiveSkillManifest: prepared.effectiveSkillManifest,
        folderAuthoritySnapshot,
        instructionDeliveryArtifact:
          instructionCommit.instructionDeliveryArtifact,
      }
    })
}
