import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, isNull, ne, or } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerPlaceInstances,
  outerPlaceProcesses,
} from "#outer/database/joined-place-schema"

export type PlaceInstanceRecord = typeof outerPlaceInstances.$inferSelect
type PlaceInstanceState = PlaceInstanceRecord["state"]
export type PlaceProcessRecord = typeof outerPlaceProcesses.$inferSelect
type PlaceProcessDelivery = NonNullable<PlaceProcessRecord["delivery"]>

export const insertPlaceInstance = (
  database: SqliteGatewayDatabaseService,
  record: PlaceInstanceRecord,
) => database.db.insert(outerPlaceInstances).values(record).run()

export const placeInstanceById = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
) =>
  database.db
    .select()
    .from(outerPlaceInstances)
    .where(eq(outerPlaceInstances.instanceId, instanceId))
    .get()

export const livePlaceInstances = (
  database: SqliteGatewayDatabaseService,
  instanceKey?: string,
) =>
  database.db
    .select()
    .from(outerPlaceInstances)
    .where(
      and(
        ne(outerPlaceInstances.state, "gone"),
        instanceKey === undefined
          ? undefined
          : eq(outerPlaceInstances.instanceKey, instanceKey),
      ),
    )
    .all()

export const setPlaceInstanceProcess = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly instanceId: string
    readonly processId: number
    readonly birthIdentity: string
  },
) =>
  database.db
    .update(outerPlaceInstances)
    .set({ processId: input.processId, birthIdentity: input.birthIdentity })
    .where(eq(outerPlaceInstances.instanceId, input.instanceId))
    .run()

export const setPlaceInstanceFence = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
  fenceJson: string,
) =>
  database.db
    .update(outerPlaceInstances)
    .set({ fenceJson })
    .where(eq(outerPlaceInstances.instanceId, instanceId))
    .run()

export const setPlaceInstanceState = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly instanceId: string
    readonly state: PlaceInstanceState
    readonly atMillis: number
    readonly goneReason?: string
  },
) =>
  database.db
    .update(outerPlaceInstances)
    .set(
      input.state === "gone"
        ? {
            state: input.state,
            goneAtMillis: input.atMillis,
            goneReason: input.goneReason ?? null,
          }
        : { state: input.state, seenAtMillis: input.atMillis },
    )
    .where(eq(outerPlaceInstances.instanceId, input.instanceId))
    .run()

export const forgetGonePlaceInstances = (
  database: SqliteGatewayDatabaseService,
) =>
  database.db
    .delete(outerPlaceInstances)
    .where(eq(outerPlaceInstances.state, "gone"))
    .run()

export const insertPlaceProcess = (
  database: SqliteGatewayDatabaseService,
  record: PlaceProcessRecord,
) =>
  database.db
    .insert(outerPlaceProcesses)
    .values(record)
    .onConflictDoNothing()
    .run()

export const reownPlaceProcess = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly instanceId: string
    readonly processRef: string
    readonly owner: {
      readonly taskId: string
      readonly placeId: string
      readonly attemptId?: string
      readonly toolCallId?: string
      readonly command?: string
    }
  },
) =>
  database.db
    .update(outerPlaceProcesses)
    .set({
      taskId: input.owner.taskId,
      placeId: input.owner.placeId,
      attemptId: input.owner.attemptId ?? null,
      toolCallId: input.owner.toolCallId ?? null,
      command: input.owner.command ?? null,
    })
    .where(
      and(
        eq(outerPlaceProcesses.instanceId, input.instanceId),
        eq(outerPlaceProcesses.processRef, input.processRef),
      ),
    )
    .run()

export const settlePlaceProcess = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly instanceId: string
    readonly processRef: string
    readonly state: "jobs" | "exited" | "ended"
    readonly exitJson: string | null
    readonly endedReason: string | null
  },
) =>
  database.db
    .update(outerPlaceProcesses)
    .set({
      state: input.state,
      exitJson: input.exitJson,
      endedReason: input.endedReason,
    })
    .where(
      and(
        eq(outerPlaceProcesses.instanceId, input.instanceId),
        eq(outerPlaceProcesses.processRef, input.processRef),
        inArray(
          outerPlaceProcesses.state,
          input.state === "jobs" ? ["running"] : ["running", "jobs"],
        ),
      ),
    )
    .returning()
    .all()
    .pipe(Effect.map((rows) => rows[0]))

export const runningPlaceProcesses = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
) =>
  database.db
    .select()
    .from(outerPlaceProcesses)
    .where(
      and(
        eq(outerPlaceProcesses.instanceId, instanceId),
        eq(outerPlaceProcesses.state, "running"),
      ),
    )
    .all()

export const keptJobsOf = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
) =>
  database.db
    .select()
    .from(outerPlaceProcesses)
    .where(
      and(
        eq(outerPlaceProcesses.instanceId, instanceId),
        eq(outerPlaceProcesses.state, "jobs"),
      ),
    )
    .all()

export const heldPlaceProcesses = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
) =>
  database.db
    .select()
    .from(outerPlaceProcesses)
    .where(
      and(
        eq(outerPlaceProcesses.instanceId, instanceId),
        inArray(outerPlaceProcesses.state, ["running", "jobs"]),
      ),
    )
    .all()

export const forgetPlaceProcesses = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
) =>
  database.db
    .delete(outerPlaceProcesses)
    .where(eq(outerPlaceProcesses.instanceId, instanceId))
    .run()

export const forgetGonePlaceProcesses = (
  database: SqliteGatewayDatabaseService,
) =>
  database.db
    .delete(outerPlaceProcesses)
    .where(
      inArray(
        outerPlaceProcesses.instanceId,
        database.db
          .select({ instanceId: outerPlaceInstances.instanceId })
          .from(outerPlaceInstances)
          .where(eq(outerPlaceInstances.state, "gone")),
      ),
    )
    .run()

export const runningKeptCommandsOf = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
) =>
  database.db
    .select()
    .from(outerPlaceProcesses)
    .where(
      and(
        eq(outerPlaceProcesses.taskId, taskId),
        eq(outerPlaceProcesses.role, "command"),
        eq(outerPlaceProcesses.state, "running"),
      ),
    )
    .all()

export const commandsOfPlacedAttempt = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly taskId: string
    readonly placeId: string
    readonly attemptId: string
  },
) =>
  database.db
    .select()
    .from(outerPlaceProcesses)
    .where(
      and(
        eq(outerPlaceProcesses.taskId, input.taskId),
        eq(outerPlaceProcesses.attemptId, input.attemptId),
        eq(outerPlaceProcesses.placeId, input.placeId),
        eq(outerPlaceProcesses.role, "command"),
      ),
    )
    .all()

export const keptCommandOf = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly taskId: string
    readonly toolCallId: string
    readonly exact?: PlaceProcessRecord
  },
) =>
  database.db
    .select()
    .from(outerPlaceProcesses)
    .where(
      and(
        eq(outerPlaceProcesses.taskId, input.taskId),
        eq(outerPlaceProcesses.toolCallId, input.toolCallId),
        eq(outerPlaceProcesses.role, "command"),
        input.exact &&
          eq(outerPlaceProcesses.instanceId, input.exact.instanceId),
        input.exact &&
          eq(outerPlaceProcesses.processRef, input.exact.processRef),
      ),
    )
    .get()

export const latestKeptCommandOf = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly taskId: string
    readonly toolCallIds: ReadonlyArray<string>
  },
) =>
  database.db
    .select()
    .from(outerPlaceProcesses)
    .where(
      and(
        eq(outerPlaceProcesses.taskId, input.taskId),
        inArray(outerPlaceProcesses.toolCallId, [...input.toolCallIds]),
        eq(outerPlaceProcesses.role, "command"),
      ),
    )
    .orderBy(desc(outerPlaceProcesses.startedAtMillis))
    .get()

export const claimPlaceProcessDelivery = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly instanceId: string
    readonly processRef: string
    readonly from: ReadonlyArray<PlaceProcessDelivery | null>
    readonly to: PlaceProcessDelivery
  },
) => {
  const open = input.from.filter(
    (delivery): delivery is PlaceProcessDelivery => delivery !== null,
  )
  const allowed = input.from.includes(null)
    ? or(
        isNull(outerPlaceProcesses.delivery),
        ...(open.length === 0
          ? []
          : [inArray(outerPlaceProcesses.delivery, open)]),
      )
    : inArray(outerPlaceProcesses.delivery, open)
  return database.db
    .update(outerPlaceProcesses)
    .set({ delivery: input.to })
    .where(
      and(
        eq(outerPlaceProcesses.instanceId, input.instanceId),
        eq(outerPlaceProcesses.processRef, input.processRef),
        allowed,
      ),
    )
    .returning()
    .all()
    .pipe(Effect.map((rows) => rows.length === 1))
}
