import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { TaskView } from "@outer/gate/contracts/task"
import { Data, Effect, Option } from "effect"
import { FleetPeerSyncLifecycle } from "#outer/fleet/peer-sync-lifecycle"
import { resolveSharedSpaceTaskReadability } from "#outer/roots/shared-space-visibility"
import { TaskQueryService } from "#outer/task/queries/service"

export class DependencyUnreadable extends Data.TaggedError(
  "DependencyUnreadable",
)<{
  readonly taskId: string
  readonly message: string
}> {}

type DependencyRead = {
  readonly taskId: string
  readonly spaceId: string
  readonly reader: OwnerPrincipalRef | undefined
}

export function readableDependency(
  input: DependencyRead,
): Effect.Effect<
  TaskView,
  DependencyUnreadable,
  | TaskQueryService
  | Effect.Services<ReturnType<typeof resolveSharedSpaceTaskReadability>>
> {
  return Effect.gen(function* () {
    const unreadable = new DependencyUnreadable({
      taskId: input.taskId,
      message: `dependency_unreadable: Task ${input.taskId} is not a Task its creator can read.`,
    })
    const upstream = yield* (yield* TaskQueryService)
      .getTask(input.taskId)
      .pipe(Effect.mapError(() => unreadable))
    if (Option.isNone(upstream)) return yield* unreadable
    if (upstream.value.spaceRef.spaceId === input.spaceId) return upstream.value
    if (input.reader === undefined) return yield* unreadable
    const visible = yield* resolveSharedSpaceTaskReadability({
      rootId: upstream.value.rootRef.taskId,
      viewer: input.reader,
    }).pipe(Effect.mapError(() => unreadable))
    return Option.isSome(visible) ? upstream.value : yield* unreadable
  })
}

export function readableDependencyFromPairedComputers(input: DependencyRead) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const here = queries
      .getTask(input.taskId)
      .pipe(Effect.orElseSucceed(() => Option.none<TaskView>()))
    if (Option.isSome(yield* here)) return yield* readableDependency(input)
    const sync = yield* Effect.serviceOption(FleetPeerSyncLifecycle)
    const away = Option.isNone(sync)
      ? []
      : yield* sync.value
          .pullTasks({ spaceId: input.spaceId, taskIds: [input.taskId] })
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    return yield* readableDependency(input).pipe(
      Effect.catchTag("DependencyUnreadable", (unreadable) =>
        Effect.gen(function* () {
          if (away.length === 0 || Option.isSome(yield* here))
            return yield* unreadable
          const named = away.join(" and ")
          return yield* new DependencyUnreadable({
            taskId: input.taskId,
            message: `dependency_unreadable: Task ${input.taskId} is not on this computer, and ${named}, which may hold it, is away; it can be depended on here once ${named} is back.`,
          })
        }),
      ),
    )
  })
}
