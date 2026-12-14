import { Effect, Option } from "effect"
import type { PrepareAttemptPromptInput } from "@outer/invocation-kernel/scheduler/ports/admission"
import { buildAttemptPrompt } from "#outer/instruction/attempt-commit"
import type { AttemptProvisionAuthorityApi } from "#outer/task/invocation/attempt-provision-authority"
import { grantedToolRefs } from "#outer/instruction/tool-sections"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"
import type { TaskReferenceResolverServiceApi } from "#outer/task/composition/reference-resolution"
import { SchedulerLifecycleError } from "#outer/task/errors"
import { attemptResourceAuthoritySnapshot } from "#outer/task/invocation/folder-authority-snapshot"
import type { CompiledInstructions } from "#outer/instruction/compiler"
import type {
  AttemptPromptPlaceContext,
  PlacePromptCandidate,
} from "#outer/instruction/plugin-sections"
import type { LeftOutFolder } from "#outer/task/invocation/runtime/runtime-pack-binding"
import { sentFromAnotherSpace } from "#outer/task/core/started-from"
import type { TaskQueryApi } from "#outer/task/queries/service"
import type { SpaceAgentHarness } from "#outer/spaces/space-agent-harnesses"

type Services = {
  readonly resolver: TaskReferenceResolverServiceApi
  readonly provisionAuthority: AttemptProvisionAuthorityApi
  readonly resourceRuntime: Option.Option<SpaceFolderRuntimeServiceApi>
  readonly leftOutFolders: (taskId: string) => ReadonlyArray<LeftOutFolder>
  readonly taskQueries: Pick<TaskQueryApi, "getTask">
}

type AttemptPromptProgramInput = PrepareAttemptPromptInput & {
  readonly system: CompiledInstructions
  readonly placeSections?: ReadonlyArray<PlacePromptCandidate>
  readonly attemptPlace?: AttemptPromptPlaceContext | undefined
  readonly agentHarnesses: ReadonlyArray<SpaceAgentHarness>
  readonly unreachableServices: ReadonlyArray<string>
}

function prepareFolderAuthoritySnapshotForAdmission(
  input: Pick<
    PrepareAttemptPromptInput,
    "task" | "attemptId" | "taskPlaceBinding" | "folderPreparationAuthority"
  > & {
    readonly resourceUsage?: "none"
  },
) {
  return attemptResourceAuthoritySnapshot({
    taskId: input.task.taskId,
    attemptId: input.attemptId,
    bindingSet: input.task.folderBindings,
    ...(input.resourceUsage === "none" ? { resourceUsage: "none" } : {}),
    preparationAuthority: input.folderPreparationAuthority,
    taskPlaceBinding: input.taskPlaceBinding,
    workspaceContinuations: [],
  })
}

export function makeAttemptPromptProgram(services: Services) {
  return (input: AttemptPromptProgramInput) =>
    Effect.gen(function* () {
      const folderAuthoritySnapshot =
        yield* prepareFolderAuthoritySnapshotForAdmission({
          task: input.task,
          folderPreparationAuthority: input.folderPreparationAuthority,
          attemptId: input.attemptId,
          taskPlaceBinding: input.taskPlaceBinding,
        })
      const referencedTaskParts =
        yield* services.resolver.resolveInstructionParts({
          taskId: input.task.taskId,
        })
      yield* services.provisionAuthority.authorizeUse({
        taskId: input.task.taskId,
        purpose: "dispatch",
        evaluatedAt: input.admittedAt,
      })
      const instructionCommit = yield* buildAttemptPrompt({
        processorExecution: input.processorExecution,
        start: input.start,
        task: input.task,
        attemptGrant: input.attemptGrant,
        system: input.system,
        placeSections: input.placeSections ?? [],
        attemptPlace: input.attemptPlace,
        referencedTask: referencedTaskParts,
        grantedTools: grantedToolRefs(input.modelToolDefinitions),
        leftOutFolders: services.leftOutFolders(input.task.taskId),
        unreachableServices: input.unreachableServices,
        agentHarnesses: input.agentHarnesses,
        sentFromAnotherSpace: yield* sentFromAnotherSpace({
          task: input.task,
          taskOf: services.taskQueries.getTask,
        }),
      })
      return {
        instructionCommit,
        folderAuthoritySnapshot,
      }
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof SchedulerLifecycleError
          ? cause
          : new SchedulerLifecycleError({
              message: `Attempt ${input.attemptId}'s prompt could not be built.`,
              module: "task.scheduler",
              cause,
            }),
      ),
    )
}
