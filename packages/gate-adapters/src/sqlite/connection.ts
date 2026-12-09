import { gatewayStateCurrentSchemaModule } from "#gate-adapters/sqlite/schema"
import { EffectDrizzleSqlite } from "@outer/effect-drizzle-sqlite"
import { BunSqliteClient } from "@outer/effect-sqlite-bun"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { sql } from "drizzle-orm"
import { Data, Effect, Context as EffectContext, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { SqlClient } from "effect/sql/SqlClient"
import * as SqlClientContext from "effect/sql/SqlClient"
import type { SqliteGatewayDrizzleDatabase } from "#gate-adapters/sqlite/state-store"

type SqliteDatabaseOptions = {
  readonly path?: string
  readonly pathEnv?: string
  readonly runtimeRootEnv?: string
  readonly filename?: string
  /**
   * Opens an existing database without materializing adapter metadata or
   * issuing any database write. Operator diagnostics use this mode so a
   * preflight/verification command remains read-only by construction.
   */
  readonly readonly?: boolean | "immutable"
  readonly beforeExecute?: BunSqliteClient.SqliteClientConfig["beforeExecute"]
}

export type SqliteGatewayDatabaseService = {
  readonly path: string
  readonly client: SqlClient
  readonly db: SqliteGatewayDrizzleDatabase
  readonly onCommittedWrites: BunSqliteClient.SqliteClient["onCommittedWrites"]
  readonly onWritesAhead: BunSqliteClient.SqliteClient["onWritesAhead"]
  readonly pendingWrites: BunSqliteClient.SqliteClient["pendingWrites"]
  readonly pendingWrittenAt: BunSqliteClient.SqliteClient["pendingWrittenAt"]
  readonly writeSequence: BunSqliteClient.SqliteClient["writeSequence"]
}

export class SqliteGatewayDatabase extends EffectContext.Service<
  SqliteGatewayDatabase,
  SqliteGatewayDatabaseService
>()("@outer/gate-adapters/SqliteGatewayDatabase") {}

const SQLITE_IN_MEMORY_PATH = ":memory:"
const SQLITE_BUSY_TIMEOUT_MS = 5000
const SQLITE_READ_CONNECTIONS = 4

function sqlitePathFromEnv(input: SqliteDatabaseOptions): string | undefined {
  if (input.path) return input.path
  if (input.pathEnv && process.env[input.pathEnv]) {
    return process.env[input.pathEnv]
  }
  if (process.env.OUTER_GATEWAY_SQLITE_PATH) {
    return process.env.OUTER_GATEWAY_SQLITE_PATH
  }
  return undefined
}

/** Resolves the exact database file without opening or materializing it. */
export function resolveSqliteGatewayDatabasePath(input: SqliteDatabaseOptions) {
  return Effect.gen(function* () {
    const path = yield* Path
    const configuredPath = sqlitePathFromEnv(input)
    if (configuredPath === SQLITE_IN_MEMORY_PATH) return SQLITE_IN_MEMORY_PATH
    if (configuredPath) return path.resolve(configuredPath)

    const runtimeRootEnv = input.runtimeRootEnv ?? "OUTER_RUNTIME_ROOT"
    const runtimeRoot =
      process.env[runtimeRootEnv] ?? path.join(process.cwd(), ".outer")
    return path.resolve(runtimeRoot, input.filename ?? "gateway.sqlite")
  })
}

function immutableSqliteUri(sqlitePath: string) {
  return Effect.gen(function* () {
    const url = yield* (yield* Path).toFileUrl(sqlitePath)
    url.searchParams.set("immutable", "1")
    return url.href
  })
}

function ensureSqliteDirectory(sqlitePath: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    yield* fs.makeDirectory(path.dirname(sqlitePath), { recursive: true })
  })
}

function materializeGatewaySchema(db: SqliteGatewayDrizzleDatabase) {
  return Effect.gen(function* () {
    const existing = yield* db.all<{ readonly name: string }>(sql`
      SELECT name
      FROM sqlite_schema
      WHERE name NOT LIKE 'sqlite_%'
      ORDER BY name
      LIMIT 1
    `)
    // The adapter may bootstrap only a truly empty catalog. Product current-
    // schema installation owns the remaining catalog and recognizes this one
    // exact bootstrap object. Any retained object must reach that validator
    // byte-for-byte; creating metadata beside it would mutate a stale or
    // foreign root before typed refusal.
    if (existing.length > 0) return
    yield* Effect.forEach(
      gatewayStateCurrentSchemaModule.statements,
      ({ statement }) => db.run(statement),
      { discard: true },
    )
  })
}

export const SqliteReadOnlyTransaction = BunSqliteClient.ReadOnlyTransaction

export const SqliteReadOnlyWork = BunSqliteClient.ReadOnlyWork

export const SQLITE_ANY_TABLE = BunSqliteClient.ANY_TABLE

export const SqliteTablesRead = BunSqliteClient.TablesRead

export const SqliteReadSnapshot = EffectContext.Reference<boolean>(
  "@outer/gate-adapters/SqliteReadSnapshot",
  { defaultValue: () => false },
)

export class SqliteReadSnapshotMutationError extends Data.TaggedError(
  "SqliteReadSnapshotMutationError",
)<{ readonly message: string }> {}

const isReadSnapshotControl = (source: string) =>
  /^(?:begin deferred|commit|rollback|savepoint effect_sql_\d+|release savepoint effect_sql_\d+|rollback to savepoint effect_sql_\d+)\s*;?$/i.test(
    source.trim(),
  )

function sqliteBeforeExecute(input: {
  readonly beforeExecute?: BunSqliteClient.SqliteClientConfig["beforeExecute"]
}): BunSqliteClient.SqliteClientConfig["beforeExecute"] | undefined {
  return (executeInput) =>
    input.beforeExecute === undefined &&
    BunSqliteClient.isReadOnlySql(executeInput.sql)
      ? Effect.void
      : Effect.gen(function* () {
          const snapshot = yield* SqliteReadSnapshot
          if (
            snapshot &&
            !BunSqliteClient.isReadOnlySql(executeInput.sql) &&
            !isReadSnapshotControl(executeInput.sql)
          )
            return yield* Effect.die(
              new SqliteReadSnapshotMutationError({
                message: "A read snapshot cannot execute a SQLite mutation.",
              }),
            )
          if (input.beforeExecute) yield* input.beforeExecute(executeInput)
          return undefined
        })
}

export function sqliteStateStoreLayer(input: SqliteDatabaseOptions) {
  return Layer.effectContext(
    Effect.gen(function* () {
      const sqlitePath = yield* resolveSqliteGatewayDatabasePath(input)
      const isInMemory = sqlitePath === SQLITE_IN_MEMORY_PATH
      const readonly = input.readonly === true || input.readonly === "immutable"
      if (!readonly && !isInMemory) {
        yield* ensureSqliteDirectory(sqlitePath)
      }
      const sqliteClientOptions = {
        filename:
          input.readonly === "immutable"
            ? yield* immutableSqliteUri(sqlitePath)
            : sqlitePath,
        readonly: readonly ? true : undefined,
        disableWAL: readonly || isInMemory ? true : undefined,
        timeout: SQLITE_BUSY_TIMEOUT_MS,
        readConnections: readonly || isInMemory ? 0 : SQLITE_READ_CONNECTIONS,
        beforeExecute: sqliteBeforeExecute({
          beforeExecute: input.beforeExecute,
        }),
      } satisfies BunSqliteClient.SqliteClientConfig
      const sqliteClientContext = yield* Layer.build(
        BunSqliteClient.layer(sqliteClientOptions),
      )
      const client = EffectContext.get(
        sqliteClientContext,
        SqlClientContext.SqlClient,
      )
      const bunClient = EffectContext.get(
        sqliteClientContext,
        BunSqliteClient.SqliteClient,
      )
      const db = yield* EffectDrizzleSqlite.makeWithDefaults().pipe(
        Effect.provideService(SqlClientContext.SqlClient, client),
      )
      if (!readonly) {
        yield* db.run(sql`PRAGMA synchronous = NORMAL`)
      }
      yield* db.run(sql`PRAGMA foreign_keys = ON`)
      if (!readonly) {
        yield* materializeGatewaySchema(db)
      }
      return EffectContext.make(
        SqliteGatewayDatabase,
        SqliteGatewayDatabase.of({
          path: sqlitePath,
          client,
          db,
          onCommittedWrites: bunClient.onCommittedWrites,
          onWritesAhead: bunClient.onWritesAhead,
          pendingWrites: bunClient.pendingWrites,
          pendingWrittenAt: bunClient.pendingWrittenAt,
          writeSequence: bunClient.writeSequence,
        }),
      )
    }),
  ).pipe(
    Layer.provideMerge(BunFileSystem.layer),
    Layer.provideMerge(BunPath.layer),
  )
}
