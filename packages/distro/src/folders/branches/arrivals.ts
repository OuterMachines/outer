import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Effect, PubSub } from "effect"
import { ExecutionCoreStoreError } from "#outer/execution-core/ports"
import { taskBranchArrivals } from "#outer/folders/branches/schema"

export type BranchArrival = typeof taskBranchArrivals.$inferSelect

const failed = (message: string) => (cause: unknown) =>
  new ExecutionCoreStoreError({ message, cause })

export function arrivalsOf(input: {
  readonly parentTaskId: string
  readonly folderId?: string | undefined
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select()
      .from(taskBranchArrivals)
      .where(
        and(
          eq(taskBranchArrivals.parentTaskId, input.parentTaskId),
          input.folderId === undefined
            ? undefined
            : eq(taskBranchArrivals.folderId, input.folderId),
        ),
      )
      .orderBy(
        asc(taskBranchArrivals.createdAt),
        asc(taskBranchArrivals.arrivalId),
      )
      .all()
      .pipe(
        Effect.mapError(
          failed(
            "The work that arrived on the Task's branch could not be read.",
          ),
        ),
      )
  })
}

export function insertArrival(arrival: BranchArrival) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .insert(taskBranchArrivals)
      .values(arrival)
      .onConflictDoNothing()
      .run()
      .pipe(
        Effect.mapError(
          failed("The work for the Task's branch could not be recorded."),
        ),
      )
  })
}

export function removeArrivals(arrivalIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (arrivalIds.length === 0) return
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(taskBranchArrivals)
      .where(inArray(taskBranchArrivals.arrivalId, [...arrivalIds]))
      .run()
      .pipe(
        Effect.mapError(
          failed(
            "The work taken from the Task's branch could not be taken off it.",
          ),
        ),
      )
  })
}

export function dropArrivalsOf(parentTaskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(taskBranchArrivals)
      .where(eq(taskBranchArrivals.parentTaskId, parentTaskId))
      .run()
      .pipe(
        Effect.mapError(
          failed(
            "The work that arrived on the ended Task's branch could not be removed.",
          ),
        ),
      )
  })
}

export function dropArrivalsOfFolder(parentTaskId: string, folderId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(taskBranchArrivals)
      .where(
        and(
          eq(taskBranchArrivals.parentTaskId, parentTaskId),
          eq(taskBranchArrivals.folderId, folderId),
        ),
      )
      .run()
      .pipe(
        Effect.mapError(
          failed(
            "The work that arrived on the dropped branch could not be removed.",
          ),
        ),
      )
  })
}

export function carryArrivals(input: {
  readonly from: string
  readonly to: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(taskBranchArrivals)
      .set({ parentTaskId: input.to })
      .where(eq(taskBranchArrivals.parentTaskId, input.from))
      .run()
      .pipe(
        Effect.mapError(
          failed(
            "The work that arrived on the Task's branch could not be carried to its next Task.",
          ),
        ),
      )
  })
}

export function arrivalCopyId(input: {
  readonly parentTaskId: string
  readonly folderId: string
}) {
  return `arrivals:${input.parentTaskId}:${input.folderId}`
}

export function allArrivals() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select()
      .from(taskBranchArrivals)
      .orderBy(asc(taskBranchArrivals.createdAt))
      .all()
      .pipe(
        Effect.mapError(
          failed("The work that arrived on Tasks' branches could not be read."),
        ),
      )
  })
}

const arrivalHubs = new WeakMap<object, PubSub.PubSub<BranchArrival>>()

export function openBranchArrivalHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = arrivalHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<BranchArrival>()
    const raced = arrivalHubs.get(database.db)
    if (raced !== undefined) return raced
    arrivalHubs.set(database.db, hub)
    return hub
  })
}

export function announceBranchArrival(
  database: SqliteGatewayDatabaseService,
  arrival: BranchArrival,
) {
  const hub = arrivalHubs.get(database.db)
  return hub === undefined
    ? Effect.void
    : PubSub.publish(hub, arrival).pipe(Effect.asVoid)
}
