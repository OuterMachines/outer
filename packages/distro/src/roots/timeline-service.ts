import { TaskSnapshotSchema } from "@outer/gate/contracts/task-commands"
import type { TaskTimeline } from "@outer/gate/contracts/task-tree"
import { Effect, Context, Layer, Schema } from "effect"

const TaskTimelineProjectionInputSchema = Schema.Struct({
  taskTree: TaskSnapshotSchema,
})
type TaskTimelineProjectionInput = Schema.Schema.Type<
  typeof TaskTimelineProjectionInputSchema
>
type TaskTimelineServiceApi = {
  readonly project: (
    input: TaskTimelineProjectionInput,
  ) => Effect.Effect<TaskTimeline>
}
export class TaskTimelineService extends Context.Service<
  TaskTimelineService,
  TaskTimelineServiceApi
>()("@outer/distro/TaskTimelineService") {}
export function projectTaskTimelineFromRoot(
  taskTree: Schema.Codec.Encoded<typeof TaskSnapshotSchema>,
): TaskTimeline {
  return {
    rootId: taskTree.root.rootId,
    graph: taskTree.graph,
    tasks: taskTree.tasks,
  }
}
export const taskTimelineServiceLayer = Layer.succeed(
  TaskTimelineService,
  TaskTimelineService.of({
    project: (input) =>
      Effect.succeed(projectTaskTimelineFromRoot(input.taskTree)),
  }),
)
