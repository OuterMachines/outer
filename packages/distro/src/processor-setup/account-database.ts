import {
  SqliteGatewayDatabase,
  sqliteStateStoreLayer,
} from "@outer/gate-adapters/sqlite"
import { asc, desc, eq } from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Effect, Option, Schema } from "effect"

const databaseTables = sqliteTable("sqlite_master", { name: text("name") })

const importedCredentialTable = sqliteTable("credential", {
  id: text("id").primaryKey(),
  providerId: text("integration_id"),
  value: text("value").notNull(),
  active: integer("active"),
  createdAt: integer("time_created"),
})

const decodeValue = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
)

export function readAccountDatabase(filename: string) {
  return Effect.scoped(
    Effect.gen(function* () {
      const db = (yield* SqliteGatewayDatabase).db
      const table = yield* db
        .select()
        .from(databaseTables)
        .where(eq(databaseTables.name, "credential"))
        .get()
      if (!table) return Option.none<string>()
      const rows = yield* db
        .select()
        .from(importedCredentialTable)
        .orderBy(
          desc(importedCredentialTable.active),
          asc(importedCredentialTable.createdAt),
          asc(importedCredentialTable.id),
        )
        .limit(1024)
        .all()
      const entries = rows.flatMap((row) => {
        const value = decodeValue(row.value)
        return row.providerId && Option.isSome(value)
          ? [{ providerId: row.providerId, value: value.value }]
          : []
      })
      return Option.some(JSON.stringify(entries))
    }).pipe(
      Effect.provide(sqliteStateStoreLayer({ path: filename, readonly: true })),
    ),
  ).pipe(Effect.orElseSucceed(() => Option.some("[]")))
}
