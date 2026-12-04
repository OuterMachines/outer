import type { TaskGoalRevision } from "@outer/gate/contracts/root-goal"
import { Context } from "effect"

export class TaskGraphMaterialization extends Context.Service<
  TaskGraphMaterialization,
  {
    readonly rootId: string
    readonly rootGoalRevisionId: string
    readonly taskIds: ReadonlyArray<string>
    readonly taskGoals: ReadonlyArray<TaskGoalRevision>
  }
>()("@outer/distro/TaskGraphMaterialization") {}
