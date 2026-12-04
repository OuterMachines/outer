import { Effect, Layer } from "effect"
import { outerRootRepositoryLayer } from "#outer/roots/repository"
import { taskServiceLayer } from "#outer/roots/service"
import { contentObjectsLayer } from "#outer/content-objects/content-objects"
import { resourceMeterServiceLayer } from "#outer/task/resources/meter"
import { userBudgetLedgerServiceLayer } from "#outer/task/resources/user-budget-ledger"
import { userBudgetPolicyServiceLayer } from "#outer/task/resources/user-budget-policy-service"
import { attemptRuntimePackBindingServiceLayer } from "#outer/task/invocation/runtime/runtime-pack-binding"
import { taskAttemptRunProfileServiceLayer } from "#outer/task/invocation/run-profile"
import type { HarnessSessions } from "#outer/task/invocation/harness-sessions"
import { harnessTurnsLayer } from "#outer/task/invocation/scheduler-programs/harness-turn"
import { attemptCancellationProgramLayer } from "@outer/invocation-kernel/scheduler/programs/cancellation"
import { attemptConversationEvidenceProgramLayer } from "#outer/task/invocation/scheduler-programs/conversation-evidence"
import { attemptSettlementProgramLayer } from "#outer/task/invocation/scheduler-programs/settlement"
import { turnRecordProgramLayer } from "#outer/task/invocation/scheduler-programs/turn-record"
import { toolProgramLifecycleRepositoryLayer } from "#outer/task/invocation/tool-program-lifecycle-repository"
import { toolProgramLifecycleStartupMaintenanceServiceLayer } from "#outer/task/invocation/tool-program-lifecycle-maintenance"
import { toolProgramLiveHostControlServiceLayer } from "#outer/task/invocation/tool-program-host-control"
import { toolProgramRunnerLifecycleServiceLayer } from "#outer/task/invocation/tool-program-runner-lifecycle"
import { ExecutionCoreCommit } from "#outer/execution-core/ports"
import { executionCoreComputerLayer } from "#outer/execution-core/computer"
import { TaskCommandService } from "#outer/task/commands/service"
import { journalReaderLayer } from "#outer/journal/read"
import { attemptSchedulerServiceLayerBase } from "#outer/task/invocation/scheduler"

export const executionCoreCommitLayer = Layer.effect(
  ExecutionCoreCommit,
  Effect.gen(function* () {
    const kernel = yield* TaskCommandService
    return ExecutionCoreCommit.of({
      commit: (taskIds, body) => kernel.withTaskTransactions(taskIds, body),
    })
  }),
)

const executionCoreLayer = Layer.mergeAll(
  executionCoreCommitLayer,
  executionCoreComputerLayer("5 seconds"),
)

const toolProgramHostAuthorityLayer = Layer.merge(
  toolProgramLiveHostControlServiceLayer,
  toolProgramLifecycleRepositoryLayer,
)
const toolProgramRunnerLifecycleLayer =
  toolProgramRunnerLifecycleServiceLayer.pipe(
    Layer.provideMerge(toolProgramLifecycleRepositoryLayer),
  )
const attemptSchedulerProviderAuthorityLayer = harnessTurnsLayer.pipe(
  Layer.provideMerge(attemptConversationEvidenceProgramLayer),
  Layer.provideMerge(toolProgramHostAuthorityLayer),
  Layer.provideMerge(
    toolProgramLifecycleStartupMaintenanceServiceLayer.pipe(
      Layer.provideMerge(toolProgramLifecycleRepositoryLayer),
      Layer.provideMerge(toolProgramRunnerLifecycleLayer),
    ),
  ),
  Layer.provideMerge(toolProgramRunnerLifecycleLayer),
)

const attemptSchedulerServiceLayer = attemptSchedulerServiceLayerBase
  .pipe(
    Layer.provide(journalReaderLayer),
    Layer.provideMerge(attemptCancellationProgramLayer),
    Layer.provideMerge(attemptSettlementProgramLayer),
    Layer.provideMerge(turnRecordProgramLayer),
  )
  .pipe(
    Layer.provideMerge(attemptSchedulerProviderAuthorityLayer),
    Layer.provideMerge(attemptRuntimePackBindingServiceLayer),
    Layer.provideMerge(executionCoreLayer),
  )

const taskDependenciesLayer = Layer.mergeAll(outerRootRepositoryLayer)

const attemptSchedulingTaskServiceLayer = taskServiceLayer.pipe(
  Layer.provideMerge(outerRootRepositoryLayer),
  Layer.provideMerge(taskDependenciesLayer),
)

const attemptSchedulingResourceLayer = contentObjectsLayer.pipe(
  Layer.provideMerge(resourceMeterServiceLayer),
  Layer.provideMerge(userBudgetPolicyServiceLayer),
  Layer.provideMerge(userBudgetLedgerServiceLayer),
)

export function attemptSchedulingLayerWithHarnessSessions<
  HarnessSessionsServices,
  HarnessSessionsError = never,
>(
  sessionsLayer: Layer.Layer<
    HarnessSessions,
    HarnessSessionsError,
    HarnessSessionsServices
  >,
) {
  return attemptSchedulerServiceLayer.pipe(
    Layer.provideMerge(attemptSchedulingTaskServiceLayer),
    Layer.provideMerge(sessionsLayer),
    Layer.provideMerge(taskAttemptRunProfileServiceLayer),
    Layer.provideMerge(attemptSchedulingResourceLayer),
  )
}
