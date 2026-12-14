import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { SealedEditCopy, TaskRecord } from "@outer/gate/contracts/task"
import { and, eq, inArray, isNull } from "drizzle-orm"
import { Duration, Effect, Option } from "effect"
import { storeFailure } from "#outer/execution-core/rows"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  TaskCopyPlaces,
  type TaskCopyPlacesApi,
} from "#outer/folders/copy-on-edit/task-copy-places"
import type { TaskMerges } from "#outer/folders/service"
import type { UnmergedChanges } from "#outer/folders/task-merge-types"
import {
  folderNameIn,
  namedPaths,
  unmergedText,
} from "#outer/task/core/merge-turns"

type UnmergedTask = Pick<TaskRecord, "taskId" | "folderBindings">

type UnmergedWithin = {
  readonly own: UnmergedChanges
  readonly waits: boolean
  readonly text: string
  readonly away: ReadonlyArray<string>
}

const PLACE_SYNC_FOR_UNMERGED_WITHIN = Duration.seconds(15)

function placesAway(
  places:
    | Pick<TaskCopyPlacesApi, "unresolvedIn" | "heldBy" | "sync">
    | undefined,
  taskId: string,
) {
  return Effect.gen(function* () {
    const away: Array<string> = []
    if (places === undefined) return away
    for (const place of yield* places.heldBy(taskId)) {
      if (place.kind !== "copied_in" || away.includes(place.placeId)) continue
      const synced = yield* places
        .sync({ taskId: place.taskId, placeId: place.placeId })
        .pipe(
          Effect.timeoutOption(PLACE_SYNC_FOR_UNMERGED_WITHIN),
          Effect.result,
        )
      if (synced._tag === "Success" && Option.isSome(synced.success)) continue
      yield* Effect.logWarning(
        "A place that holds a Task's copy could not be reached, so what it changed since its last command came back was not brought in.",
        {
          taskId,
          placeId: place.placeId,
          message:
            synced._tag === "Failure"
              ? synced.failure.message
              : `it did not answer within ${String(Duration.toMillis(PLACE_SYNC_FOR_UNMERGED_WITHIN))} ms`,
        },
      )
      away.push(place.placeId)
    }
    return away
  })
}

export function doneTasksBelow(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const below: Array<{ readonly taskId: string; readonly title: string }> = []
    for (let level = [taskId]; level.length > 0; ) {
      const children = yield* database.db
        .select({ taskId: taskRows.taskId, title: taskRows.title })
        .from(taskRows)
        .where(
          and(
            inArray(taskRows.parentId, level),
            isNull(taskRows.settlementJson),
            eq(taskRows.detached, false),
            inArray(taskRows.status, ["done", "finishing"]),
          ),
        )
        .all()
        .pipe(
          Effect.mapError(
            storeFailure("The done Tasks below the Task are unreadable."),
          ),
        )
      const fresh = children.filter(
        (child) => !below.some((held) => held.taskId === child.taskId),
      )
      for (const child of fresh)
        below.push({
          taskId: child.taskId,
          title: child.title?.trim() || child.taskId,
        })
      level = fresh.map((child) => child.taskId)
    }
    return below
  })
}

export function unmergedWithin<E>(input: {
  readonly merges: TaskMerges
  readonly task: UnmergedTask
  readonly sealed?: ReadonlyArray<SealedEditCopy> | undefined
  readonly places?:
    | Pick<TaskCopyPlacesApi, "unresolvedIn" | "heldBy" | "sync" | "nameOf">
    | undefined
  readonly recordOf: (
    taskId: string,
  ) => Effect.Effect<UnmergedTask | undefined, E>
}) {
  return Effect.gen(function* () {
    const places =
      input.places ??
      Option.getOrUndefined(yield* Effect.serviceOption(TaskCopyPlaces))
    const nameOf = (placeId: string) =>
      places === undefined
        ? Effect.succeed(placeId)
        : places.nameOf(input.task.taskId, placeId)
    const away = yield* Effect.forEach(
      yield* placesAway(places, input.task.taskId),
      nameOf,
    )
    const own = yield* input.merges.unmerged({
      taskId: input.task.taskId,
      sealed: input.sealed,
    })
    const untaken = yield* Effect.forEach(
      places === undefined ? [] : yield* places.unresolvedIn(input.task.taskId),
      (held) =>
        nameOf(held.placeId).pipe(
          Effect.map((placeId) => ({ ...held, placeId })),
        ),
    )
    const parts = [
      ...(own.folders.length === 0 ? [] : [unmergedText(input.task, own)]),
      ...[...new Set(untaken.map((held) => held.placeId))].map(
        (placeId) =>
          `in ${placeId}, changed both there and in the Task's copy: ${namedPaths(
            untaken.flatMap((held) =>
              held.placeId === placeId
                ? [`${folderNameIn(input.task, held.folderId)}/${held.path}`]
                : [],
            ),
          )}`,
      ),
    ]
    for (const child of yield* doneTasksBelow(input.task.taskId)) {
      const record = yield* input.recordOf(child.taskId)
      if (record === undefined) continue
      const held = yield* input.merges.unmerged({ taskId: child.taskId })
      const lines = [
        ...(held.folders.length === 0 ? [] : [unmergedText(record, held)]),
        ...(held.waiting.length === 0 ? [] : ["a merge that waits to land"]),
      ]
      if (lines.length > 0)
        parts.push(
          `the done Task "${child.title}" (${child.taskId}): ${lines.join("; ")}`,
        )
    }
    return {
      own,
      waits: own.waiting.length > 0,
      text: parts.join("; "),
      away,
    } satisfies UnmergedWithin
  }).pipe(Effect.withSpan("task.unmerged_within"))
}
