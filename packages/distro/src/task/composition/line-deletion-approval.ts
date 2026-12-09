import { Effect, Option } from "effect"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { authorizeOuterPermission } from "#outer/runtime/services/permission-authorization"
import {
  lineDeletionSaid,
  type TaskFilesLines,
} from "#outer/task/composition/task-files-lines"

const DELETE_LINE_PERMISSION = "delete_branch"

export function approveLineDeletion(
  input: Parameters<TaskFilesLines["approve"]>[0],
) {
  return Effect.gen(function* () {
    const { invocation, line } = input
    const eventBus = yield* Effect.serviceOption(GatewayEventBus)
    if (Option.isNone(eventBus) || invocation.caller.attemptId === undefined)
      return { allowed: false, message: "nobody can be asked from here." }
    const asked = {
      folder: input.folder,
      [line.key]: line.name,
      revision: input.revision,
      notIn: input.into,
      commitCount: input.commitCount,
      commits: input.commits,
    }
    return yield* authorizeOuterPermission({
      eventBus: eventBus.value,
      asksAlways: true,
      request: {
        personId: invocation.task.identity.personId,
        permission: DELETE_LINE_PERMISSION,
        patterns: [JSON.stringify(asked)],
        title: `Delete a ${line.key}`,
        message: lineDeletionSaid(input),
        source: "task_files_drop",
        metadata: {
          taskId: invocation.task.taskId,
          attemptId: invocation.caller.attemptId,
          toolName: "task_files drop",
        },
      },
    })
  })
}
