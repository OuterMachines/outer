import { Effect } from "effect"
import {
  type TaskBranchesApi,
  TaskBranchRefused,
} from "#outer/folders/branches/task-branches-api"

const unavailable = Effect.fail(
  new TaskBranchRefused({
    code: "unsupported",
    message: "This computer does not keep Tasks' branches.",
  }),
)

export const TASK_BRANCHES_UNAVAILABLE: TaskBranchesApi = {
  start: () => unavailable,
  land: () => unavailable,
  headOf: () => unavailable,
  pullHeads: () => Effect.succeed(new Map()),
  deleteLine: () => unavailable,
  answer: () =>
    Effect.succeed({
      kind: "refused",
      code: "waits",
      message: "This computer does not keep Tasks' branches yet.",
    }),
}
