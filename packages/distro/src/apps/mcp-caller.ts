import type { McpCallingAttempt } from "@outer/gate/contracts/mcp"
import { Data, Effect, Option, Schema } from "effect"
import { liveAttemptOf } from "#outer/execution-core/live-attempt"
import { TaskQueryService } from "#outer/task/queries/service"

const NonEmptyTrimmedStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const McpCallerSchema = Schema.Struct({
  taskId: NonEmptyTrimmedStringSchema,
  attemptId: NonEmptyTrimmedStringSchema,
  grantId: NonEmptyTrimmedStringSchema,
  rootTaskId: NonEmptyTrimmedStringSchema,
  personId: NonEmptyTrimmedStringSchema,
  spaceId: NonEmptyTrimmedStringSchema,
  tools: Schema.Array(Schema.String),
})
export type McpCaller = Schema.Schema.Type<typeof McpCallerSchema>

export class McpCallerRefused extends Data.TaggedError("McpCallerRefused")<{
  readonly code: "attempt_ended" | "task_not_here"
  readonly message: string
}> {}

export function mcpCallerOf(attempt: McpCallingAttempt) {
  return Effect.gen(function* () {
    const live = yield* liveAttemptOf(attempt)
    if (Option.isNone(live))
      return yield* new McpCallerRefused({
        code: "attempt_ended",
        message:
          "The Attempt making this MCP call has ended, so its grant no longer reaches Outer.",
      })
    const task = yield* (yield* TaskQueryService).getTask(
      live.value.attempt.taskId,
    )
    if (Option.isNone(task))
      return yield* new McpCallerRefused({
        code: "task_not_here",
        message: "The Task making this MCP call is not held here.",
      })
    const caller: McpCaller = {
      taskId: task.value.taskId,
      attemptId: live.value.attempt.attemptId,
      grantId: live.value.grant.grantId,
      rootTaskId: task.value.rootRef.taskId,
      personId: task.value.identity.personId,
      spaceId: task.value.spaceRef.spaceId,
      tools: live.value.grant.tools,
    }
    return caller
  })
}
