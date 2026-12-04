import type { TaskView } from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import { openWorkspaceChildren } from "#outer/execution-host/parent-workspace"
import type { TaskQueryService } from "#outer/task/queries/service"

type EndedTasks = Pick<typeof TaskQueryService.Service, "getTask">

function taskHasEnded(tasks: EndedTasks, taskId: string) {
  return tasks.getTask(taskId).pipe(
    Effect.map(
      (found: Option.Option<TaskView>) =>
        Option.isSome(found) &&
        found.value.settlement?.lifecycle === "terminal",
    ),
    Effect.orElseSucceed(() => false),
  )
}

export function workspaceHasEnded(input: {
  readonly tasks: EndedTasks
  readonly database: Option.Option<SqliteGatewayDatabaseService>
  readonly holderTaskId: string
}) {
  return Effect.gen(function* () {
    if (!(yield* taskHasEnded(input.tasks, input.holderTaskId))) return false
    if (Option.isNone(input.database)) return false
    const open = yield* openWorkspaceChildren({
      database: input.database.value,
      tasks: input.tasks,
      parentTaskId: input.holderTaskId,
    }).pipe(
      Effect.map((children) => children.length),
      Effect.orElseSucceed(() => 1),
    )
    return open === 0
  })
}
