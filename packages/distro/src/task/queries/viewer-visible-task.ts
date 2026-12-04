import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { TaskView } from "@outer/gate/contracts/task"
import { Effect, Option } from "effect"
import type { JournalHistoryReader } from "#outer/journal/read"
import { resolveSharedSpaceTaskReadability } from "#outer/roots/shared-space-visibility"
import type { TaskViewWindow } from "#outer/task/projections/content"
import type { TaskQueryApi } from "#outer/task/queries/service"

function ownerVisibleTask(input: {
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly queries: TaskQueryApi
  readonly taskId: string
  readonly reader?: JournalHistoryReader | undefined
  readonly window?: TaskViewWindow | undefined
}) {
  return input.queries
    .getTaskForOwner({
      taskId: input.taskId,
      ownerPrincipal: input.ownerPrincipal,
      reader: input.reader,
      window: input.window,
    })
    .pipe(
      Effect.catchTag("TaskTenancyOwnerFailure", () =>
        Effect.succeed(Option.none()),
      ),
    )
}

export function viewerVisibleTask(input: {
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly queries: TaskQueryApi
  readonly taskId: string
  readonly reader?: JournalHistoryReader | undefined
  readonly window?: TaskViewWindow | undefined
}) {
  return Effect.gen(function* () {
    const owned = yield* ownerVisibleTask(input)
    if (Option.isSome(owned)) return owned
    const task = yield* input.queries.getTaskRecord(input.taskId)
    if (Option.isNone(task)) return Option.none<TaskView>()
    const visibility = yield* resolveSharedSpaceTaskReadability({
      rootId: task.value.rootRef.taskId,
      viewer: input.ownerPrincipal,
    })
    if (Option.isNone(visibility) || visibility.value.access !== "space_member")
      return Option.none<TaskView>()
    return yield* ownerVisibleTask({
      ...input,
      ownerPrincipal: visibility.value.tenancyOwner,
    })
  })
}
