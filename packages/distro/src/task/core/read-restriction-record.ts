import type { JournalDisclosureClass } from "@outer/gate/contracts/journal"
import {
  storedTaskOfRow,
  TaskReadRestrictionSchema,
} from "#outer/execution-core/task-rows"
import {
  TaskSpaceReadersSchema,
  type TaskSpaceReaders,
} from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { eq, inArray, sql } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { outerTaskReturns } from "#outer/database/task-return-schema"
import { journalPersistence } from "#outer/journal/entry"
import { tableReadFamily } from "#outer/database/table-read-cache"
import {
  cachedTaskRow,
  cachedTaskRows,
  heldTaskRowsWithoutReading,
} from "#outer/task/persistence/task-row-cache"
import type { HeldTaskRow } from "#outer/task/persistence/task-row-generations"
import {
  everyTaskRowChanged,
  taskRowsChanged,
} from "#outer/task/persistence/task-row-generations"

const keptAdmittedReturns =
  tableReadFamily<
    ReadonlyArray<{ readonly taskId: string; readonly valueJson: string }>
  >()

const decodeRestriction = Schema.decodeUnknownEffect(
  Schema.fromJsonString(TaskReadRestrictionSchema),
)

export function combineReadRestrictions(
  ...restrictions: ReadonlyArray<ReadonlyArray<string>>
): ReadonlyArray<string> {
  return [...new Set(restrictions.flat())].toSorted(compareCanonicalText)
}

export function readRestrictionDisclosure(
  restriction: ReadonlyArray<string>,
): JournalDisclosureClass {
  const restrictedTo = combineReadRestrictions(restriction)
  return restrictedTo.length === 0 ? "private" : { restrictedTo }
}

export function readTaskReadRestriction(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.gen(function* () {
    const held = yield* cachedTaskRow(database, taskId)
    if (held === undefined) return []
    return yield* decodeRestriction(held.row.readRestrictionJson)
  }).pipe(
    Effect.mapError(
      journalPersistence("The Task's read restriction is unreadable."),
    ),
  )
}

export type AttestedReaders = TaskSpaceReaders & {
  readonly attestedAt: string
}

export function vouchedReaders(returned: {
  readonly readers?: ReadonlyArray<TaskSpaceReaders> | undefined
  readonly settlement: { readonly recordedAt: string }
}): ReadonlyArray<AttestedReaders> {
  return (returned.readers ?? []).map((readers) => ({
    ...readers,
    attestedAt: returned.settlement.recordedAt,
  }))
}

const PLACES_READ_WHOLE = 32

const decodePlaceColumns = Schema.decodeUnknownEffect(
  Schema.Struct({
    dependsOn: Schema.fromJsonString(
      Schema.Array(Schema.Struct({ taskId: Schema.String })),
    ),
    audience: Schema.NullOr(
      Schema.fromJsonString(Schema.Array(TaskSpaceReadersSchema)),
    ),
  }),
)

const decodeAdmittedReaders = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      readers: Schema.optional(Schema.Array(TaskSpaceReadersSchema)),
      settlement: Schema.Struct({ recordedAt: Schema.String }),
    }),
  ),
)

type TaskPlace = {
  readonly spaceId: string
  readonly attested: ReadonlyArray<AttestedReaders>
  readonly dependsOn: ReadonlyArray<string>
}

export function readTaskPlaces(
  database: SqliteGatewayDatabaseService,
  taskIds: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const places = new Map<string, TaskPlace>()
    const wanted = [...new Set(taskIds)]
    if (wanted.length === 0) return places
    const { found, unheld, keeps } = yield* heldTaskRowsWithoutReading(
      database,
      wanted,
    )
    const whole = keeps && unheld.length <= PLACES_READ_WHOLE
    const fetched =
      whole && unheld.length > 0
        ? yield* cachedTaskRows(database, unheld)
        : new Map<string, HeldTaskRow>()
    const held = yield* Effect.forEach(
      [...found.values(), ...fetched.values()],
      ({ row }) =>
        storedTaskOfRow(database, row).pipe(
          Effect.map((task) => ({
            taskId: row.taskId,
            spaceId: row.spaceId,
            createdAt: row.createdAt,
            dependsOn: task.dependsOn,
            audience: task.returnTo?.route?.audience ?? null,
          })),
        ),
    )
    const read =
      whole || unheld.length === 0
        ? []
        : yield* Effect.forEach(
            yield* database.db
              .select({
                taskId: taskRows.taskId,
                spaceId: taskRows.spaceId,
                createdAt: taskRows.createdAt,
                dependsOn: taskRows.dependsOnJson,
                audience: sql<
                  string | null
                >`json_extract(${taskRows.definitionJson}, '$.returnTo.route.audience')`,
              })
              .from(taskRows)
              .where(inArray(taskRows.taskId, unheld))
              .all(),
            (row) =>
              decodePlaceColumns(row).pipe(
                Effect.map((place) => ({ ...row, ...place })),
              ),
          )
    const rows = [...held, ...read]
    if (rows.length === 0) return places
    const placed = rows.map((row) => row.taskId).toSorted(compareCanonicalText)
    const admitted = yield* keptAdmittedReturns(database).read(
      JSON.stringify(placed),
      "",
      database.db
        .select({
          taskId: outerTaskReturns.taskId,
          valueJson: outerTaskReturns.valueJson,
        })
        .from(outerTaskReturns)
        .where(inArray(outerTaskReturns.taskId, placed))
        .all(),
    )
    const admittedTo = new Map<string, Array<(typeof admitted)[number]>>()
    for (const returned of admitted) {
      const to = admittedTo.get(returned.taskId)
      if (to === undefined) admittedTo.set(returned.taskId, [returned])
      else to.push(returned)
    }
    for (const row of rows) {
      const attested = yield* Effect.forEach(
        admittedTo.get(row.taskId) ?? [],
        (returned) =>
          decodeAdmittedReaders(returned.valueJson).pipe(
            Effect.map(vouchedReaders),
          ),
      )
      places.set(row.taskId, {
        spaceId: row.spaceId,
        attested: [
          ...(row.audience ?? []).map(
            (readers): AttestedReaders => ({
              ...readers,
              attestedAt: row.createdAt,
            }),
          ),
          ...attested.flat(),
        ],
        dependsOn: row.dependsOn.map((dependency) => dependency.taskId),
      })
    }
    return places
  }).pipe(
    Effect.mapError(journalPersistence("The Task's place is unreadable.")),
  )
}

export function addTaskReadSpaces(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly spaceIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    if (input.spaceIds.length === 0) return
    const current = yield* readTaskReadRestriction(input.database, input.taskId)
    const next = combineReadRestrictions(current, input.spaceIds)
    if (next.length === current.length) return
    yield* input.database.db
      .update(taskRows)
      .set({ readRestrictionJson: JSON.stringify(next) })
      .where(eq(taskRows.taskId, input.taskId))
      .run()
      .pipe(
        Effect.mapError(
          journalPersistence(
            "The Task's read restriction could not be folded.",
          ),
        ),
      )
    yield* taskRowsChanged(input.database, [input.taskId])
  })
}

export function resetTaskReadRestrictions(
  database: SqliteGatewayDatabaseService,
) {
  return database.db
    .update(taskRows)
    .set({ readRestrictionJson: "[]" })
    .run()
    .pipe(
      Effect.andThen(everyTaskRowChanged(database)),
      Effect.mapError(
        journalPersistence("The Tasks' read restrictions could not be reset."),
      ),
    )
}
