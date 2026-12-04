import type { TaskView } from "@outer/gate/contracts/task"
import { Effect, Option } from "effect"
import { conversationRootOf } from "#outer/spaces/default-root"
import { raiseToConversation } from "#outer/task/core/raise-routing"

export function tellConversationOfMerge(input: {
  readonly task: Pick<
    TaskView,
    "taskId" | "identity" | "rootRef" | "standing" | "title" | "shortId"
  >
  readonly attemptId: string | null
  readonly summary: string
  readonly key: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const own =
      input.task.rootRef.taskId === input.task.taskId &&
      Option.isSome(yield* conversationRootOf(input.task.taskId))
    if (own) return
    yield* raiseToConversation({
      raiser: input.task,
      attemptId: input.attemptId,
      summary: input.summary,
      key: input.key,
      at: input.at,
    })
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "The Space's conversation was not told of a Task's merge.",
        { taskId: input.task.taskId, cause },
      ),
    ),
  )
}
