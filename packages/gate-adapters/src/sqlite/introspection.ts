import { sql } from "drizzle-orm"
import { Effect, Schema } from "effect"
import type { SqliteGatewayDrizzleDatabase } from "./state-store.js"

const SqliteTableColumn = Schema.Struct({
  name: Schema.String,
})

const decodeIdentifier = Schema.decodeUnknownEffect(Schema.NonEmptyString)
const decodeTableColumns = Schema.decodeUnknownEffect(
  Schema.Array(SqliteTableColumn),
)

function quoteSqliteIdentifier(identifier: string) {
  return `"${identifier.replaceAll('"', '""')}"`
}

export function sqliteTableColumns(
  db: SqliteGatewayDrizzleDatabase,
  tableName: string,
) {
  return Effect.gen(function* () {
    const decodedTableName = yield* decodeIdentifier(tableName)
    const rows = yield* db.all(
      sql.raw(`PRAGMA table_info(${quoteSqliteIdentifier(decodedTableName)})`),
    )
    return yield* decodeTableColumns(rows)
  })
}

export function sqliteTableColumnNames(
  db: SqliteGatewayDrizzleDatabase,
  tableName: string,
) {
  return sqliteTableColumns(db, tableName).pipe(
    Effect.map((columns) => new Set(columns.map((column) => column.name))),
  )
}

export function sqliteTableHasColumn(
  db: SqliteGatewayDrizzleDatabase,
  tableName: string,
  columnName: string,
) {
  return sqliteTableColumnNames(db, tableName).pipe(
    Effect.map((columns) => columns.has(columnName)),
  )
}
