import { eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { noteTablesRead } from "#outer/database/table-read-cache"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"

const SPACE_IDENTITIES_KEPT = 1024
const SPACE_IDENTITY_TABLES = ["outer_user_spaces"]

type StoredSpaceIdentity = {
  readonly spaceId: string
  readonly slug: string
  readonly ownerKind: (typeof outerUserSpaces.$inferSelect)["ownerPrincipalKind"]
  readonly ownerId: string
}

type HeldIdentities = {
  forgotten: number
  readonly byId: Map<string, StoredSpaceIdentity>
}

const heldIdentities = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  HeldIdentities
>()

function identitiesOf(database: Pick<SqliteGatewayDatabaseService, "db">) {
  const held = heldIdentities.get(database.db)
  if (held !== undefined) return held
  const made: HeldIdentities = { forgotten: 0, byId: new Map() }
  heldIdentities.set(database.db, made)
  return made
}

export function forgetSpaceIdentity(
  database: Pick<SqliteGatewayDatabaseService, "db">,
  spaceId: string,
) {
  const held = identitiesOf(database)
  held.forgotten += 1
  held.byId.delete(spaceId)
}

export function readSpaceIdentity(
  database: Pick<SqliteGatewayDatabaseService, "db">,
  spaceId: string,
) {
  return Effect.gen(function* () {
    const held = identitiesOf(database)
    const known = held.byId.get(spaceId)
    if (known !== undefined) {
      yield* noteTablesRead(SPACE_IDENTITY_TABLES)
      return known
    }
    const forgotten = held.forgotten
    const row = yield* database.db
      .select({
        spaceId: outerUserSpaces.id,
        slug: outerUserSpaces.slug,
        ownerKind: outerUserSpaces.ownerPrincipalKind,
        ownerId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, spaceId))
      .get()
    if (row === undefined) return undefined
    const active = yield* SqliteTransactionContext
    if (
      (Option.isSome(active) &&
        active.value.database === database.db &&
        !active.value.readOnly) ||
      held.forgotten !== forgotten
    )
      return row
    held.byId.set(spaceId, row)
    if (held.byId.size > SPACE_IDENTITIES_KEPT) {
      const oldest = held.byId.keys().next()
      if (oldest.done !== true) held.byId.delete(oldest.value)
    }
    return row
  })
}
