import type { TaskRecord } from "@outer/gate/contracts/task"
import { Effect } from "effect"
import { TaskPromptToolCatalogService } from "#outer/task/ingress/prompt-tool-catalog"

export function programHostCallables(
  task: Pick<TaskRecord, "taskId" | "identity">,
) {
  return Effect.gen(function* () {
    const catalog =
      yield* (yield* TaskPromptToolCatalogService).listForTaskPrompt({
        taskId: task.taskId,
        personId: task.identity.personId,
        spaceId: task.identity.spaceId,
      })
    return catalog.publishedCallables.filter(
      (callable) => callable.provenance.publisher.kind === "dynamic_source",
    )
  })
}
