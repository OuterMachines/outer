import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { TaskView } from "@outer/gate/contracts/task"
import { Context, Effect, Layer, Option } from "effect"
import type { ExecutionSelectionChoice } from "#outer/spaces/execution-selection-policy"
import type { SpaceAgentHarness } from "#outer/spaces/space-agent-harnesses"
import type { SchedulerLifecycleError } from "#outer/task/errors"

export type TaskSelectionSubject = {
  readonly spaceId: string
  readonly personId: string
  readonly ownerPrincipal: OwnerPrincipalRef
}

export type SpaceRuleFile = {
  readonly path: string
  readonly content: string
}

type TaskSelectionRequest = TaskSelectionSubject & {
  readonly taskId: string
  readonly named: ExecutionSelectionTuple | undefined
  readonly deferrable: boolean
}

type TaskSelectionResolver = {
  readonly readyForChild: (task: TaskView) => Effect.Effect<boolean>
  readonly prepare: (subject: TaskSelectionSubject) => Effect.Effect<void>
  readonly needsSetup: (subject: TaskSelectionSubject) => Effect.Effect<boolean>
  readonly harnesses: (
    subject: TaskSelectionSubject,
  ) => Effect.Effect<ReadonlyArray<SpaceAgentHarness>, SchedulerLifecycleError>
  readonly defaultOf: (
    subject: TaskSelectionSubject,
  ) => Effect.Effect<
    Option.Option<ExecutionSelectionChoice>,
    SchedulerLifecycleError
  >
  readonly ruleFiles: (
    subject: TaskSelectionSubject,
  ) => Effect.Effect<ReadonlyArray<SpaceRuleFile>, SchedulerLifecycleError>
  readonly resolve: (
    request: TaskSelectionRequest,
  ) => Effect.Effect<
    Option.Option<ExecutionSelectionChoice>,
    SchedulerLifecycleError
  >
}

export class TaskSelection extends Context.Service<
  TaskSelection,
  TaskSelectionResolver & {
    readonly bind: (resolver: TaskSelectionResolver) => Effect.Effect<void>
  }
>()("@outer/distro/TaskSelection") {}

export const taskSelectionLayer = Layer.sync(TaskSelection, () => {
  let bound: TaskSelectionResolver | undefined
  return TaskSelection.of({
    bind: (resolver) =>
      Effect.sync(() => {
        bound = resolver
      }),
    prepare: (subject) =>
      Effect.suspend(() =>
        bound === undefined ? Effect.void : bound.prepare(subject),
      ),
    readyForChild: (task) =>
      Effect.suspend(() =>
        bound === undefined ? Effect.succeed(false) : bound.readyForChild(task),
      ),
    needsSetup: (subject) =>
      Effect.suspend(() =>
        bound === undefined ? Effect.succeed(false) : bound.needsSetup(subject),
      ),
    harnesses: (subject) =>
      Effect.suspend(() =>
        bound === undefined ? Effect.succeed([]) : bound.harnesses(subject),
      ),
    defaultOf: (subject) =>
      Effect.suspend(() =>
        bound === undefined ? Effect.succeedNone : bound.defaultOf(subject),
      ),
    ruleFiles: (subject) =>
      Effect.suspend(() =>
        bound === undefined ? Effect.succeed([]) : bound.ruleFiles(subject),
      ),
    resolve: (request) =>
      Effect.suspend(() =>
        bound === undefined ? Effect.succeedNone : bound.resolve(request),
      ),
  })
})
