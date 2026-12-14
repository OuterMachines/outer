import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { OUTER_VM_HANDLE_SERVER_ID } from "@outer/gate/contracts/handles"
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { Effect, Random } from "effect"
import {
  outerHandleAttachments,
  outerHandles,
} from "#outer/database/handle-schema"

type PlaceVmRecord = {
  readonly name: string
  readonly placeId: string
  readonly spaceId: string
  readonly personId: string
  readonly madeBy: string
  readonly restricted: boolean
  readonly madeAtMillis: number
  readonly goneAtMillis: number | null
}

type PlaceVmHoldKind = "use" | "claim"

type PlaceVmHoldRecord = {
  readonly vmName: string
  readonly taskId: string
  readonly kind: PlaceVmHoldKind
  readonly heldAtMillis: number
  readonly usedAtMillis: number
}

const VM_NAME_LETTERS = "abcdefghijkmnpqrstuvwxyz23456789"

function toVmRecord(row: typeof outerHandles.$inferSelect): PlaceVmRecord {
  return {
    name: row.handleId,
    placeId: row.placeKey ?? "",
    spaceId: row.spaceId,
    personId: row.personId,
    madeBy: row.madeByTaskId,
    restricted: row.restricted,
    madeAtMillis: row.createdAtMillis,
    goneAtMillis: row.goneAtMillis,
  }
}

function toVmHoldRecord(
  row: typeof outerHandleAttachments.$inferSelect,
): PlaceVmHoldRecord {
  return {
    vmName: row.handleId,
    taskId: row.taskId,
    kind: row.role === "use" ? "use" : "claim",
    heldAtMillis: row.attachedAtMillis,
    usedAtMillis: row.usedAtMillis,
  }
}

export function placeVmNamed(
  database: SqliteGatewayDatabaseService,
  name: string,
) {
  return database.db
    .select()
    .from(outerHandles)
    .where(
      and(
        eq(outerHandles.serverId, OUTER_VM_HANDLE_SERVER_ID),
        eq(outerHandles.handleId, name),
      ),
    )
    .all()
    .pipe(
      Effect.map((rows) =>
        rows[0] === undefined ? undefined : toVmRecord(rows[0]),
      ),
    )
}

export function placeVmsOfSpace(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return database.db
    .select()
    .from(outerHandles)
    .where(
      and(
        eq(outerHandles.serverId, OUTER_VM_HANDLE_SERVER_ID),
        eq(outerHandles.spaceId, spaceId),
        isNull(outerHandles.goneAtMillis),
      ),
    )
    .orderBy(outerHandles.createdAtMillis)
    .all()
    .pipe(Effect.map((rows) => rows.map(toVmRecord)))
}

export function livePlaceVms(database: SqliteGatewayDatabaseService) {
  return database.db
    .select()
    .from(outerHandles)
    .where(
      and(
        eq(outerHandles.serverId, OUTER_VM_HANDLE_SERVER_ID),
        isNull(outerHandles.goneAtMillis),
      ),
    )
    .all()
    .pipe(Effect.map((rows) => rows.map(toVmRecord)))
}

export function holdsOfPlaceVm(
  database: SqliteGatewayDatabaseService,
  name: string,
) {
  return database.db
    .select()
    .from(outerHandleAttachments)
    .where(
      and(
        eq(outerHandleAttachments.serverId, OUTER_VM_HANDLE_SERVER_ID),
        eq(outerHandleAttachments.handleId, name),
        isNull(outerHandleAttachments.detachedReason),
      ),
    )
    .orderBy(outerHandleAttachments.attachedAtMillis)
    .all()
    .pipe(Effect.map((rows) => rows.map(toVmHoldRecord)))
}

export function placeVmsHeldBy(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select({ vm: outerHandles, hold: outerHandleAttachments })
    .from(outerHandleAttachments)
    .innerJoin(
      outerHandles,
      and(
        eq(outerHandles.serverId, outerHandleAttachments.serverId),
        eq(outerHandles.handleId, outerHandleAttachments.handleId),
      ),
    )
    .where(
      and(
        eq(outerHandleAttachments.serverId, OUTER_VM_HANDLE_SERVER_ID),
        eq(outerHandleAttachments.taskId, taskId),
        isNull(outerHandleAttachments.detachedReason),
        isNull(outerHandles.goneAtMillis),
      ),
    )
    .orderBy(desc(outerHandleAttachments.usedAtMillis))
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          vm: toVmRecord(row.vm),
          hold: toVmHoldRecord(row.hold),
        })),
      ),
    )
}

export function freshPlaceVmName(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    for (let length = 3; ; length += 1)
      for (let tried = 0; tried < 8; tried += 1) {
        const letters: Array<string> = []
        for (let at = 0; at < length; at += 1)
          letters.push(
            VM_NAME_LETTERS[
              yield* Random.nextIntBetween(0, VM_NAME_LETTERS.length)
            ] ?? "x",
          )
        const name = `vm-${letters.join("")}`
        if ((yield* placeVmNamed(database, name)) === undefined) return name
      }
  })
}

export function recordPlaceVm(
  database: SqliteGatewayDatabaseService,
  vm: Omit<PlaceVmRecord, "goneAtMillis">,
) {
  return database.db
    .insert(outerHandles)
    .values({
      serverId: OUTER_VM_HANDLE_SERVER_ID,
      handleId: vm.name,
      pluginId: null,
      kind: "vm",
      spaceId: vm.spaceId,
      personId: vm.personId,
      madeByTaskId: vm.madeBy,
      restricted: vm.restricted,
      locationKind: "place",
      placeKey: vm.placeId,
      vm: vm.name,
      label: vm.name,
      mode: null,
      argument: null,
      listTool: null,
      wakeTool: null,
      sharing: "space_person",
      destroyWhen: "no_holders",
      blocksSettle: false,
      metadataJson: null,
      createdAtMillis: vm.madeAtMillis,
      endedReason: null,
      goneAtMillis: null,
    })
    .run()
}

export function holdPlaceVm(
  database: SqliteGatewayDatabaseService,
  hold: {
    readonly vmName: string
    readonly taskId: string
    readonly kind: PlaceVmHoldKind
    readonly at: number
  },
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const [active] = yield* database.db
        .select({ taskId: taskRows.taskId })
        .from(taskRows)
        .where(
          and(
            eq(taskRows.taskId, hold.taskId),
            sql`json_extract(${taskRows.settlementJson}, '$.lifecycle') IS NOT 'terminal'`,
          ),
        )
        .all()
      if (!active)
        return yield* Effect.fail(
          new Error("The Task no longer accepts VM holds."),
        )
      const vm = yield* placeVmNamed(database, hold.vmName)
      if (!vm || vm.goneAtMillis !== null)
        return yield* Effect.fail(
          new Error("The named VM is no longer available."),
        )
      const known = (yield* database.db
        .select()
        .from(outerHandleAttachments)
        .where(
          and(
            eq(outerHandleAttachments.serverId, OUTER_VM_HANDLE_SERVER_ID),
            eq(outerHandleAttachments.handleId, hold.vmName),
            eq(outerHandleAttachments.taskId, hold.taskId),
          ),
        )
        .all())[0]
      if (known === undefined) {
        yield* database.db
          .insert(outerHandleAttachments)
          .values({
            serverId: OUTER_VM_HANDLE_SERVER_ID,
            handleId: hold.vmName,
            taskId: hold.taskId,
            role: hold.kind,
            inherit: "none",
            releaseOn: "task_end",
            attachedAtMillis: hold.at,
            usedAtMillis: hold.at,
            detachedReason: null,
            stopOwedWhy: null,
            endedListed: false,
          })
          .run()
        return hold.kind
      }
      const kind =
        known.detachedReason === null && known.role === "use"
          ? "use"
          : hold.kind
      yield* database.db
        .update(outerHandleAttachments)
        .set({
          role: kind,
          usedAtMillis: hold.at,
          detachedReason: null,
          stopOwedWhy: null,
          endedListed: false,
        })
        .where(
          and(
            eq(outerHandleAttachments.serverId, OUTER_VM_HANDLE_SERVER_ID),
            eq(outerHandleAttachments.handleId, hold.vmName),
            eq(outerHandleAttachments.taskId, hold.taskId),
          ),
        )
        .run()
      return kind
    }),
    database,
  )
}

export function usedPlaceVm(
  database: SqliteGatewayDatabaseService,
  input: { readonly vmName: string; readonly taskId: string; at: number },
) {
  return database.db
    .update(outerHandleAttachments)
    .set({ usedAtMillis: input.at })
    .where(
      and(
        eq(outerHandleAttachments.serverId, OUTER_VM_HANDLE_SERVER_ID),
        eq(outerHandleAttachments.handleId, input.vmName),
        eq(outerHandleAttachments.taskId, input.taskId),
      ),
    )
    .run()
}

export function releaseTaskPlaceVms(
  database: SqliteGatewayDatabaseService,
  taskId: string,
  at: number,
  only?: { readonly placeId: string; readonly vm?: string | undefined },
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const held = yield* database.db
        .delete(outerHandleAttachments)
        .where(
          and(
            eq(outerHandleAttachments.serverId, OUTER_VM_HANDLE_SERVER_ID),
            eq(outerHandleAttachments.taskId, taskId),
            only &&
              inArray(
                outerHandleAttachments.handleId,
                database.db
                  .select({ id: outerHandles.handleId })
                  .from(outerHandles)
                  .where(
                    and(
                      eq(outerHandles.serverId, OUTER_VM_HANDLE_SERVER_ID),
                      eq(outerHandles.placeKey, only.placeId),
                      only.vm === undefined
                        ? undefined
                        : eq(outerHandles.handleId, only.vm),
                      isNull(outerHandles.goneAtMillis),
                    ),
                  ),
              ),
          ),
        )
        .returning({ name: outerHandleAttachments.handleId })
        .all()
      for (const { name } of held) yield* placeVmGone(database, { name, at })
      return held.map(({ name }) => name)
    }),
    database,
  )
}

export function taskIdsHoldingPlaceVms(database: SqliteGatewayDatabaseService) {
  return database.db
    .selectDistinct({ taskId: outerHandleAttachments.taskId })
    .from(outerHandleAttachments)
    .where(eq(outerHandleAttachments.serverId, OUTER_VM_HANDLE_SERVER_ID))
    .all()
    .pipe(Effect.map((rows) => rows.map((row) => row.taskId)))
}

export function placeVmGone(
  database: SqliteGatewayDatabaseService,
  input: { readonly name: string; readonly at: number },
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      if ((yield* holdsOfPlaceVm(database, input.name)).length) return false
      yield* database.db
        .delete(outerHandleAttachments)
        .where(
          and(
            eq(outerHandleAttachments.serverId, OUTER_VM_HANDLE_SERVER_ID),
            eq(outerHandleAttachments.handleId, input.name),
          ),
        )
        .run()
      yield* database.db
        .update(outerHandles)
        .set({ endedReason: "gone", goneAtMillis: input.at })
        .where(
          and(
            eq(outerHandles.serverId, OUTER_VM_HANDLE_SERVER_ID),
            eq(outerHandles.handleId, input.name),
            isNull(outerHandles.goneAtMillis),
          ),
        )
        .run()
      return true
    }),
    database,
  )
}
