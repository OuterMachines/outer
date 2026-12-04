import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { TASK_WORKSPACE } from "@outer/gate/contracts/space-folders"
import { hostProcessFingerprint } from "@outer/services/host-process"
import { PlacePreparationInputSchema } from "@outer/services/place"
import { like } from "drizzle-orm"
import { Effect, FileSystem, Option, Path, Schema } from "effect"
import { outerTaskPlaces } from "#outer/database/execution-host-schema"
import {
  taskOfPlaceSlot,
  TASK_PLACE_SLOT_SEPARATOR,
} from "#outer/place/place-slot"
import type { TaskQueryService } from "#outer/task/queries/service"

const decodePreparedPlace = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      preparation: Schema.Struct({
        ownerPrincipal: PlacePreparationInputSchema.fields.ownerPrincipal,
      }),
    }),
  ),
)

export function hostedFolderRoot(
  path: Path.Path,
  placesRoot: string,
  folder: string,
) {
  const root = path.dirname(folder)
  return path.basename(folder) === TASK_WORKSPACE &&
    root.startsWith(`${placesRoot}/`)
    ? root
    : undefined
}

const ranOnlyElsewhere = (
  queries: Pick<typeof TaskQueryService.Service, "getTask">,
  taskId: string,
  localComputer: string,
) =>
  queries.getTask(taskId).pipe(
    Effect.map(
      Option.exists(
        (task) =>
          task.attempts.length > 0 &&
          task.attempts.every(
            (attempt) =>
              attempt.place?.host !== undefined &&
              attempt.place.host.computerId !== localComputer,
          ),
      ),
    ),
    Effect.orElseSucceed(() => false),
  )

export function hostedFoldersHeld(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly queries: Pick<typeof TaskQueryService.Service, "getTask">
  readonly localComputer: string
  readonly placesRoot: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const rows = yield* input.database.db
      .select({
        slot: outerTaskPlaces.taskId,
        record: outerTaskPlaces.recordJson,
      })
      .from(outerTaskPlaces)
      .where(like(outerTaskPlaces.taskId, `%${TASK_PLACE_SLOT_SEPARATOR}%`))
      .all()
    if (rows.length === 0) return []
    const parents = [
      input.placesRoot,
      ...(yield* fileSystem
        .readDirectory(input.placesRoot)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).map(
        (name) => path.join(input.placesRoot, name),
      ),
    ]
    const held = new Map<string, { taskId: string; folder: string }>()
    for (const row of rows) {
      const at = taskOfPlaceSlot(row.slot)
      const prepared = yield* decodePreparedPlace(row.record).pipe(
        Effect.option,
      )
      if (at === null || Option.isNone(prepared)) continue
      const segment = (yield* hostProcessFingerprint({
        taskId: row.slot,
        owner: prepared.value.preparation.ownerPrincipal,
      })).slice("sha256:".length)
      for (const parent of parents) {
        const folder = path.join(parent, segment, TASK_WORKSPACE)
        if (held.has(folder) || !(yield* fileSystem.exists(folder))) continue
        if (
          yield* ranOnlyElsewhere(input.queries, at.taskId, input.localComputer)
        )
          held.set(folder, { taskId: at.taskId, folder })
      }
    }
    return [...held.values()]
  })
}
