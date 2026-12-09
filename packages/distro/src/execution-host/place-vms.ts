import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, isNull } from "drizzle-orm"
import { Effect, Random } from "effect"
import {
  outerPlaceVmHolds,
  outerPlaceVms,
} from "#outer/database/place-vm-schema"

type PlaceVmRecord = typeof outerPlaceVms.$inferSelect
type PlaceVmHoldKind = "use" | "claim"

const VM_NAME_LETTERS = "abcdefghijkmnpqrstuvwxyz23456789"

export function placeVmNamed(
  database: SqliteGatewayDatabaseService,
  name: string,
) {
  return database.db
    .select()
    .from(outerPlaceVms)
    .where(eq(outerPlaceVms.name, name))
    .all()
    .pipe(Effect.map((rows) => rows[0]))
}

export function placeVmsOfSpace(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return database.db
    .select()
    .from(outerPlaceVms)
    .where(
      and(
        eq(outerPlaceVms.spaceId, spaceId),
        isNull(outerPlaceVms.goneAtMillis),
      ),
    )
    .orderBy(outerPlaceVms.madeAtMillis)
    .all()
}

export function livePlaceVms(database: SqliteGatewayDatabaseService) {
  return database.db
    .select()
    .from(outerPlaceVms)
    .where(isNull(outerPlaceVms.goneAtMillis))
    .all()
}

export function holdsOfPlaceVm(
  database: SqliteGatewayDatabaseService,
  name: string,
) {
  return database.db
    .select()
    .from(outerPlaceVmHolds)
    .where(eq(outerPlaceVmHolds.vmName, name))
    .orderBy(outerPlaceVmHolds.heldAtMillis)
    .all()
}

export function placeVmsHeldBy(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select({ vm: outerPlaceVms, hold: outerPlaceVmHolds })
    .from(outerPlaceVmHolds)
    .innerJoin(outerPlaceVms, eq(outerPlaceVms.name, outerPlaceVmHolds.vmName))
    .where(
      and(
        eq(outerPlaceVmHolds.taskId, taskId),
        isNull(outerPlaceVms.goneAtMillis),
      ),
    )
    .orderBy(desc(outerPlaceVmHolds.usedAtMillis))
    .all()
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
    .insert(outerPlaceVms)
    .values({ ...vm, goneAtMillis: null })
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
  return Effect.gen(function* () {
    const known = (yield* database.db
      .select()
      .from(outerPlaceVmHolds)
      .where(
        and(
          eq(outerPlaceVmHolds.vmName, hold.vmName),
          eq(outerPlaceVmHolds.taskId, hold.taskId),
        ),
      )
      .all())[0]
    if (known === undefined) {
      yield* database.db
        .insert(outerPlaceVmHolds)
        .values({
          vmName: hold.vmName,
          taskId: hold.taskId,
          kind: hold.kind,
          heldAtMillis: hold.at,
          usedAtMillis: hold.at,
        })
        .run()
      return hold.kind
    }
    const kind = known.kind === "use" ? "use" : hold.kind
    yield* database.db
      .update(outerPlaceVmHolds)
      .set({ kind, usedAtMillis: hold.at })
      .where(
        and(
          eq(outerPlaceVmHolds.vmName, hold.vmName),
          eq(outerPlaceVmHolds.taskId, hold.taskId),
        ),
      )
      .run()
    return kind
  })
}

export function usedPlaceVm(
  database: SqliteGatewayDatabaseService,
  input: { readonly vmName: string; readonly taskId: string; at: number },
) {
  return database.db
    .update(outerPlaceVmHolds)
    .set({ usedAtMillis: input.at })
    .where(
      and(
        eq(outerPlaceVmHolds.vmName, input.vmName),
        eq(outerPlaceVmHolds.taskId, input.taskId),
      ),
    )
    .run()
}

export function releasePlaceVm(
  database: SqliteGatewayDatabaseService,
  input: { readonly vmName: string; readonly taskId: string },
) {
  return database.db
    .delete(outerPlaceVmHolds)
    .where(
      and(
        eq(outerPlaceVmHolds.vmName, input.vmName),
        eq(outerPlaceVmHolds.taskId, input.taskId),
      ),
    )
    .run()
}

export function releaseTaskPlaceVms(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.gen(function* () {
    const held = yield* database.db
      .select()
      .from(outerPlaceVmHolds)
      .where(eq(outerPlaceVmHolds.taskId, taskId))
      .all()
    if (held.length > 0)
      yield* database.db
        .delete(outerPlaceVmHolds)
        .where(eq(outerPlaceVmHolds.taskId, taskId))
        .run()
    return held.map((hold) => hold.vmName)
  })
}

export function taskIdsHoldingPlaceVms(database: SqliteGatewayDatabaseService) {
  return database.db
    .selectDistinct({ taskId: outerPlaceVmHolds.taskId })
    .from(outerPlaceVmHolds)
    .all()
    .pipe(Effect.map((rows) => rows.map((row) => row.taskId)))
}

export function placeVmGone(
  database: SqliteGatewayDatabaseService,
  input: { readonly name: string; readonly at: number },
) {
  return Effect.gen(function* () {
    yield* database.db
      .delete(outerPlaceVmHolds)
      .where(eq(outerPlaceVmHolds.vmName, input.name))
      .run()
    yield* database.db
      .update(outerPlaceVms)
      .set({ goneAtMillis: input.at })
      .where(
        and(
          eq(outerPlaceVms.name, input.name),
          isNull(outerPlaceVms.goneAtMillis),
        ),
      )
      .run()
  })
}
