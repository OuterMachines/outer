import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { desc, eq } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { TaskPlaceRecordSchema } from "#outer/place/repository"
import { outerTaskPlaces } from "#outer/database/execution-host-schema"
import { liveCopiesOf } from "#outer/folders/copy-on-edit/copies"
import { openWorkspaceChildren } from "#outer/execution-host/parent-workspace"
import { TaskQueryService } from "#outer/task/queries/service"

const decodePlaceRecord = Schema.decodeUnknownEffect(
  Schema.fromJsonString(TaskPlaceRecordSchema),
)
type TaskPlaceHandOffApi = {
  readonly keptForChild: (taskId: string) => Effect.Effect<string | null>
}

export class TaskPlaceHandOff extends Context.Service<
  TaskPlaceHandOff,
  TaskPlaceHandOffApi
>()("@outer/distro/TaskPlaceHandOff") {}

export const taskPlaceHandOffLayer = Layer.effect(
  TaskPlaceHandOff,
  Effect.gen(function* () {
    const tasks = yield* TaskQueryService
    const database = yield* SqliteGatewayDatabase
    const keptForChild: TaskPlaceHandOffApi["keptForChild"] = (taskId) =>
      Effect.gen(function* () {
        const children = yield* openWorkspaceChildren({
          database,
          tasks,
          parentTaskId: taskId,
        })
        if (children.length === 0) return null
        const edits = yield* liveCopiesOf(taskId).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
        )
        if (edits.length === 0) return null
        const recorded = yield* database.db
          .select({ recordJson: outerTaskPlaces.recordJson })
          .from(outerTaskPlaces)
          .where(eq(outerTaskPlaces.taskId, taskId))
          .orderBy(desc(outerTaskPlaces.generation))
          .limit(1)
          .get()
        if (recorded === undefined) return null
        return (yield* decodePlaceRecord(recorded.recordJson)).binding.placeId
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A Task's place was not kept because whether a child runs in its workspace could not be read.",
            cause,
          ).pipe(Effect.as(null)),
        ),
      )

    return TaskPlaceHandOff.of({ keptForChild })
  }),
)
