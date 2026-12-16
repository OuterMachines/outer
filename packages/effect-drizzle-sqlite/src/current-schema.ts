import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import { is, SQL, sql } from "drizzle-orm"
import { getTableConfig, type SQLiteTable } from "drizzle-orm/sqlite-core"
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core/dialect"
import { Cause, Data, Effect, Predicate } from "effect"
import type { SqlError } from "effect/sql/SqlError"
import type { EmptyRelations } from "drizzle-orm/relations"
import type { EffectSQLiteDatabase } from "#effect-drizzle-sqlite/effect-sqlite/driver"
import type { EffectSQLiteTransaction } from "#effect-drizzle-sqlite/effect-sqlite/session"

const IDENTITY_TABLE = "_outer_current_schema_identity"
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/u
const SCHEMA_ID = /^[a-z0-9][a-z0-9._/-]*$/u

type CurrentSchemaFingerprintInput = Parameters<typeof JSON.stringify>[0]

/**
 * The query surface the current-schema installer and validator consume. The
 * Effect Drizzle adapter (`EffectSQLiteDatabase`) satisfies it directly;
 * companions over synchronous Drizzle drivers adapt their database to it.
 */
export interface CurrentSchemaExecutor<
  E = unknown,
  RunResult = unknown,
  TransactionError = E,
> {
  readonly all: <T = unknown>(query: SQL) => Effect.Effect<ReadonlyArray<T>, E>
  readonly values: <T extends unknown[] = unknown[]>(
    query: SQL,
  ) => Effect.Effect<ReadonlyArray<T>, E>
  readonly run: (query: SQL) => Effect.Effect<RunResult, E>
  readonly transaction: <A, E2>(
    body: (
      tx: CurrentSchemaExecutor<E, RunResult, TransactionError>,
    ) => Effect.Effect<A, E2>,
  ) => Effect.Effect<A, E2 | TransactionError>
}

type CurrentSchemaQuerier<E> = Pick<
  CurrentSchemaExecutor<E>,
  "all" | "values" | "run"
>

type EffectSQLiteQueryError = Effect.Error<
  ReturnType<EffectSQLiteDatabase["all"]>
>

export type CurrentSchemaObjectType = "table" | "index" | "trigger" | "view"

export type CurrentSchemaObject = {
  readonly type: CurrentSchemaObjectType
  readonly name: string
  readonly tableName: string
}

export type CurrentSchemaStatement = {
  readonly id: string
  readonly owner: string
  readonly object: CurrentSchemaObject
  readonly statement: SQL
  readonly sqliteExtension?: {
    readonly generatedObjects?: ReadonlyArray<{
      readonly object: CurrentSchemaObject
      readonly statement: SQL
    }>
    readonly id: string
  }
}

export type CurrentSchemaModule = {
  readonly id: string
  readonly owner: string
  readonly tables?: ReadonlyArray<SQLiteTable>
  readonly statements: ReadonlyArray<
    Omit<CurrentSchemaStatement, "owner"> & { readonly owner?: string }
  >
}

function renderSqlFragment(fragment: SQL) {
  const query = new SQLiteAsyncDialect().sqlToQuery(fragment)
  if (query.params.length > 0) {
    throw error(
      "nondeterministic_sql",
      "Drizzle current-schema metadata contains runtime parameters.",
    )
  }
  return query.sql
}

function renderDefault(value: unknown) {
  if (Predicate.isNumber(value)) return String(value)
  if (Predicate.isBoolean(value)) return value ? "1" : "0"
  if (Predicate.isString(value)) return `'${value.replaceAll("'", "''")}'`
  if (is(value, SQL)) return renderSqlFragment(value)
  throw error(
    "nondeterministic_sql",
    "Drizzle current-schema column has an unsupported default.",
  )
}

/** Compiles canonical SQLite DDL directly from Drizzle table declarations. */
export function currentSchemaModuleFromDrizzleTables(input: {
  readonly id: string
  readonly owner: string
  readonly tables: ReadonlyArray<SQLiteTable>
  readonly ifNotExists?: boolean
}): CurrentSchemaModule {
  const guard = input.ifNotExists ? "IF NOT EXISTS " : ""
  const statements: CurrentSchemaModule["statements"][number][] = []
  for (const table of input.tables) {
    const config = getTableConfig(table)
    const columns = config.columns.map((column) => {
      const parts = [quoteIdentifier(column.name), column.getSQLType()]
      if (column.primary) parts.push("PRIMARY KEY")
      if ("autoIncrement" in column && column.autoIncrement) {
        parts.push("AUTOINCREMENT")
      }
      if (column.notNull) parts.push("NOT NULL")
      if (column.isUnique) parts.push("UNIQUE")
      if (column.default !== undefined) {
        parts.push("DEFAULT", renderDefault(column.default))
      }
      return parts.join(" ")
    })
    const primaryKeys = config.primaryKeys.map(
      (primaryKey) =>
        `CONSTRAINT ${quoteIdentifier(primaryKey.getName())} PRIMARY KEY (${primaryKey.columns
          .map(({ name }) => quoteIdentifier(name))
          .join(", ")})`,
    )
    const uniqueConstraints = config.uniqueConstraints.map(
      (constraint) =>
        `CONSTRAINT ${quoteIdentifier(constraint.name)} UNIQUE (${constraint.columns
          .map(({ name }) => quoteIdentifier(name))
          .join(", ")})`,
    )
    const foreignKeys = config.foreignKeys.map((foreignKey) => {
      const reference = foreignKey.reference()
      const foreignTableName = getTableConfig(reference.foreignTable).name
      return [
        `CONSTRAINT ${quoteIdentifier(foreignKey.getName())}`,
        `FOREIGN KEY (${reference.columns
          .map(({ name }) => quoteIdentifier(name))
          .join(", ")})`,
        `REFERENCES ${quoteIdentifier(foreignTableName)} (${reference.foreignColumns
          .map(({ name }) => quoteIdentifier(name))
          .join(", ")})`,
        ...(foreignKey.onUpdate
          ? [`ON UPDATE ${foreignKey.onUpdate.toUpperCase()}`]
          : []),
        ...(foreignKey.onDelete
          ? [`ON DELETE ${foreignKey.onDelete.toUpperCase()}`]
          : []),
      ].join(" ")
    })
    const checks = config.checks.map(
      (check) =>
        `CONSTRAINT ${quoteIdentifier(check.name)} CHECK (${renderSqlFragment(check.value)})`,
    )
    const tableSql = `CREATE TABLE ${guard}${quoteIdentifier(config.name)} (${[
      ...columns,
      ...primaryKeys,
      ...uniqueConstraints,
      ...foreignKeys,
      ...checks,
    ].join(", ")})`
    statements.push({
      id: `${input.id}.table.${config.name}`,
      object: { type: "table", name: config.name, tableName: config.name },
      statement: sql.raw(tableSql),
    })
    for (const index of config.indexes) {
      const indexSql = `CREATE ${index.config.unique ? "UNIQUE " : ""}INDEX ${guard}${quoteIdentifier(index.config.name)} ON ${quoteIdentifier(config.name)} (${index.config.columns
        .map((column) => {
          if ("name" in column && typeof column.name === "string") {
            return quoteIdentifier(column.name)
          }
          if (is(column, SQL)) return renderSqlFragment(column)
          throw error(
            "invalid_definition",
            `Index ${index.config.name} contains an expression that is neither a column nor SQL.`,
          )
        })
        .join(
          ", ",
        )})${index.config.where ? ` WHERE ${renderSqlFragment(index.config.where)}` : ""}`
      statements.push({
        id: `${input.id}.index.${index.config.name}`,
        object: {
          type: "index",
          name: index.config.name,
          tableName: config.name,
        },
        statement: sql.raw(indexSql),
      })
    }
  }
  return {
    id: input.id,
    owner: input.owner,
    tables: input.tables,
    statements,
  }
}

export type CompiledCurrentSchemaStatement = Omit<
  CurrentSchemaStatement,
  "statement" | "sqliteExtension"
> & {
  readonly sql: string
  readonly sqliteExtensionFingerprint?: string
  readonly generatedCatalog?: ReadonlyArray<CurrentSchemaCatalogEntry>
}

export type CurrentSchemaCatalogEntry = CurrentSchemaObject & {
  readonly sql: string
}

export type CurrentSchemaBundle = {
  readonly schemaId: string
  readonly generation: number
  readonly bootstrapObjects: ReadonlyArray<string>
  readonly statements: ReadonlyArray<CompiledCurrentSchemaStatement>
  readonly catalog: ReadonlyArray<CurrentSchemaCatalogEntry>
  readonly catalogFingerprint: string
}

export type CurrentSchemaDisposition =
  | "empty"
  | "exact"
  | "stale"
  | "future"
  | "foreign"
  | "divergent"
  | "corrupt"

export class CurrentSchemaError extends Data.TaggedError("CurrentSchemaError")<{
  readonly code:
    | "invalid_definition"
    | "duplicate_object"
    | "unresolved_foreign_key"
    | "nondeterministic_sql"
    | "unowned_extension"
    | "stale_catalog"
    | "future_catalog"
    | "foreign_catalog"
    | "divergent_catalog"
    | "corrupt_catalog"
    | "install_failed"
    | "migration_failed"
  readonly disposition?: Exclude<CurrentSchemaDisposition, "empty" | "exact">
  readonly message: string
  readonly step?: CurrentSchemaUpgradeStep
  readonly cause?: unknown
}> {}

export type CurrentSchemaUpgradeStep = {
  readonly fromGeneration: number
  readonly generation: number
  readonly name: string
}

function error(
  code: CurrentSchemaError["code"],
  message: string,
  options: {
    readonly disposition?: Exclude<CurrentSchemaDisposition, "empty" | "exact">
    readonly step?: CurrentSchemaUpgradeStep
    readonly cause?: unknown
  } = {},
) {
  return new CurrentSchemaError({ code, message, ...options })
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`
}

export function normalizeCurrentSchemaSql(source: string) {
  const output: string[] = []
  let quote: "'" | '"' | "`" | "]" | undefined
  let pendingSpace = false
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (!character) continue
    if (quote) {
      output.push(character)
      if (quote === "]" ? character === "]" : character === quote) {
        const next = source[index + 1]
        if (quote !== "]" && next === quote) {
          output.push(next)
          index += 1
        } else {
          quote = undefined
        }
      }
      continue
    }
    if (character === "'" || character === '"' || character === "`") {
      if (pendingSpace && output.length > 0) output.push(" ")
      pendingSpace = false
      quote = character
      output.push(character)
      continue
    }
    if (character === "[") {
      if (pendingSpace && output.length > 0) output.push(" ")
      pendingSpace = false
      quote = "]"
      output.push(character)
      continue
    }
    if (/\s/u.test(character)) {
      pendingSpace = true
      continue
    }
    if (character === ";" && source.slice(index + 1).trim().length === 0) {
      pendingSpace = false
      continue
    }
    if (pendingSpace && output.length > 0 && !/[(),]/u.test(character)) {
      const previous = output[output.length - 1]
      if (previous && !/[(),]/u.test(previous)) output.push(" ")
    }
    pendingSpace = false
    if (/[(),]/u.test(character) && output[output.length - 1] === " ") {
      output.pop()
    }
    output.push(character.toLowerCase())
  }
  return output.join("").trim()
}

function fingerprint(value: CurrentSchemaFingerprintInput) {
  return `sha256:${bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))))}`
}

function catalogPayload(catalog: ReadonlyArray<CurrentSchemaCatalogEntry>) {
  return [...catalog]
    .sort(
      (left, right) =>
        typeOrder[left.type] - typeOrder[right.type] ||
        left.name.localeCompare(right.name),
    )
    .map(({ type, name, tableName, sql: statement }) => ({
      type,
      name,
      tableName,
      sql: statement,
    }))
}

function catalogFingerprint(catalog: ReadonlyArray<CurrentSchemaCatalogEntry>) {
  return fingerprint(catalogPayload(catalog))
}

function currentSchemaFingerprint(
  input: {
    readonly schemaId: string
    readonly generation: number
    readonly statements: ReadonlyArray<CompiledCurrentSchemaStatement>
  },
  catalog: ReadonlyArray<CurrentSchemaCatalogEntry>,
) {
  return fingerprint({
    schemaId: input.schemaId,
    generation: input.generation,
    catalog: catalogPayload(catalog),
    sqliteExtensions: input.statements
      .filter(
        (
          statement,
        ): statement is CompiledCurrentSchemaStatement & {
          readonly sqliteExtensionFingerprint: string
        } => Boolean(statement.sqliteExtensionFingerprint),
      )
      .map(({ id, owner, object, sqliteExtensionFingerprint }) => ({
        id,
        owner,
        object,
        fingerprint: sqliteExtensionFingerprint,
      })),
  })
}

function validateIdentifier(value: string, label: string) {
  if (!IDENTIFIER.test(value)) {
    throw error("invalid_definition", `${label} must be a SQLite identifier.`)
  }
}

function validateDefinition(input: {
  readonly schemaId: string
  readonly generation: number
  readonly modules: ReadonlyArray<CurrentSchemaModule>
}) {
  if (!SCHEMA_ID.test(input.schemaId)) {
    throw error(
      "invalid_definition",
      "schemaId must be a stable lowercase identifier.",
    )
  }
  if (!Number.isSafeInteger(input.generation) || input.generation < 1) {
    throw error(
      "invalid_definition",
      "generation must be a positive safe integer.",
    )
  }
  if (input.modules.length === 0) {
    throw error(
      "invalid_definition",
      "A current-schema bundle needs at least one module.",
    )
  }
}

function compileStatement(
  input: CurrentSchemaStatement,
): CompiledCurrentSchemaStatement {
  if (!input.id.trim() || !input.owner.trim()) {
    throw error(
      "invalid_definition",
      "Every statement needs a stable id and owner.",
    )
  }
  validateIdentifier(input.object.name, "object name")
  validateIdentifier(input.object.tableName, "object tableName")
  const query = new SQLiteAsyncDialect().sqlToQuery(input.statement)
  if (query.params.length > 0) {
    throw error(
      "nondeterministic_sql",
      `Current-schema statement ${input.id} contains runtime parameters.`,
    )
  }
  const normalized = normalizeCurrentSchemaSql(query.sql)
  const createsDeclaredType =
    input.object.type === "index"
      ? /^create (?:unique )?index /u.test(normalized)
      : input.object.type === "table"
        ? /^create (?:virtual )?table /u.test(normalized)
        : normalized.startsWith(`create ${input.object.type} `)
  if (!createsDeclaredType) {
    throw error(
      "invalid_definition",
      `Statement ${input.id} does not create its declared ${input.object.type}.`,
    )
  }
  if (/\b(?:alter|drop)\s+(?:table|index|trigger|view)\b/u.test(normalized)) {
    throw error(
      "invalid_definition",
      `Statement ${input.id} contains upgrade or demolition DDL.`,
    )
  }
  if (input.sqliteExtension && !input.sqliteExtension.id.trim()) {
    throw error(
      "unowned_extension",
      `SQLite-only statement ${input.id} needs an extension identity.`,
    )
  }
  const generatedCatalog = input.sqliteExtension?.generatedObjects?.map(
    (generated) => {
      const compiled = compileStatement({
        id: `${input.id}.${generated.object.name}`,
        owner: input.owner,
        ...generated,
      })
      return { ...compiled.object, sql: compiled.sql }
    },
  )
  let compiled: CompiledCurrentSchemaStatement = {
    id: input.id,
    owner: input.owner,
    object: input.object,
    sql: normalized,
  }
  if (generatedCatalog) compiled = { ...compiled, generatedCatalog }
  if (input.sqliteExtension) {
    compiled = {
      ...compiled,
      sqliteExtensionFingerprint: fingerprint({
        id: input.sqliteExtension.id,
        owner: input.owner,
        sql: normalized,
      }),
    }
  }
  return compiled
}

function referencedTables(statement: string) {
  return [...statement.matchAll(/\breferences\s+["`[]?([a-z_][a-z0-9_]*)/giu)]
    .map((match) => match[1]?.toLowerCase())
    .filter((name): name is string => Boolean(name))
}

const typeOrder = {
  table: 0,
  index: 1,
  trigger: 2,
  view: 3,
} satisfies Record<CurrentSchemaObjectType, number>

const identityStatement: CompiledCurrentSchemaStatement = {
  id: "current-schema.identity",
  owner: "@outer/effect-drizzle-sqlite",
  object: { type: "table", name: IDENTITY_TABLE, tableName: IDENTITY_TABLE },
  sql: normalizeCurrentSchemaSql(`
    CREATE TABLE ${quoteIdentifier(IDENTITY_TABLE)} (
      schema_id TEXT PRIMARY KEY NOT NULL,
      generation INTEGER NOT NULL CHECK(generation >= 1),
      catalog_fingerprint TEXT NOT NULL
    )
  `),
}

export function compileCurrentSchema(input: {
  readonly schemaId: string
  readonly generation: number
  readonly bootstrapObjects?: ReadonlyArray<string>
  readonly modules: ReadonlyArray<CurrentSchemaModule>
}) {
  return Effect.try({
    try: () => {
      validateDefinition(input)
      const moduleIds = new Set<string>()
      const statements: CompiledCurrentSchemaStatement[] = [identityStatement]
      for (const module of input.modules) {
        if (
          !module.id.trim() ||
          !module.owner.trim() ||
          moduleIds.has(module.id)
        ) {
          throw error(
            "invalid_definition",
            `Schema module ${module.id || "<empty>"} is missing identity/owner or is duplicated.`,
          )
        }
        moduleIds.add(module.id)
        statements.push(
          ...module.statements.map((statement) =>
            compileStatement({
              ...statement,
              owner: statement.owner ?? module.owner,
            }),
          ),
        )
      }
      const physicalObjects = statements.flatMap((statement) => [
        statement,
        ...(statement.generatedCatalog ?? []).map((entry) => ({
          id: `${statement.id}.${entry.name}`,
          owner: statement.owner,
          object: entry,
          sql: entry.sql,
        })),
      ])
      const seen = new Map<string, string>()
      for (const statement of physicalObjects) {
        const key = `${statement.object.type}:${statement.object.name.toLowerCase()}`
        const previous = seen.get(key)
        if (previous) {
          throw error(
            "duplicate_object",
            `Physical object ${key} is owned by both ${previous} and ${statement.owner}.`,
          )
        }
        seen.set(key, statement.owner)
      }
      const tableNames = new Set(
        physicalObjects
          .filter(({ object }) => object.type === "table")
          .map(({ object }) => object.name.toLowerCase()),
      )
      for (const statement of physicalObjects) {
        for (const target of referencedTables(statement.sql)) {
          if (!tableNames.has(target)) {
            throw error(
              "unresolved_foreign_key",
              `Statement ${statement.id} references unregistered table ${target}.`,
            )
          }
        }
      }
      const bootstrapObjects = [...new Set(input.bootstrapObjects ?? [])].sort(
        (left, right) => left.localeCompare(right),
      )
      for (const name of bootstrapObjects) {
        validateIdentifier(name, "bootstrap object")
        if (!statements.some(({ object }) => object.name === name)) {
          throw error(
            "invalid_definition",
            `Bootstrap object ${name} is not part of the compiled catalog.`,
          )
        }
      }
      statements.sort(
        (left, right) =>
          typeOrder[left.object.type] - typeOrder[right.object.type] ||
          left.object.name.localeCompare(right.object.name) ||
          left.id.localeCompare(right.id),
      )
      const catalog = statements.flatMap(
        ({ object, sql: statement, generatedCatalog }) => [
          { ...object, sql: statement },
          ...(generatedCatalog ?? []),
        ],
      )
      return {
        schemaId: input.schemaId,
        generation: input.generation,
        bootstrapObjects,
        statements,
        catalog,
        catalogFingerprint: currentSchemaFingerprint(
          {
            schemaId: input.schemaId,
            generation: input.generation,
            statements,
          },
          catalog,
        ),
      } satisfies CurrentSchemaBundle
    },
    catch: (cause) =>
      cause instanceof CurrentSchemaError
        ? cause
        : error("invalid_definition", "Current-schema compilation failed.", {
            cause,
          }),
  })
}

type CatalogRow = {
  readonly type: CurrentSchemaObjectType
  readonly name: string
  readonly tableName: string
  readonly sql: string | null
}

function readCatalog<E>(db: CurrentSchemaQuerier<E>) {
  return db
    .all<CatalogRow>(sql`
    SELECT type, name, tbl_name AS tableName, sql
    FROM sqlite_schema
    WHERE name NOT LIKE 'sqlite_%'
      AND sql IS NOT NULL
    ORDER BY type, name
  `)
    .pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          type: row.type,
          name: row.name,
          tableName: row.tableName,
          sql: normalizeCurrentSchemaSql(row.sql ?? ""),
        })),
      ),
    )
}

export type CurrentSchemaStoreCheck = "read_every_page" | "catalog_only"

function inspectIntegrity<E>(db: CurrentSchemaQuerier<E>) {
  return db.values<[string]>(sql`PRAGMA quick_check`).pipe(
    Effect.map(
      (rows) => rows.length === 1 && rows[0]?.[0]?.toLowerCase() === "ok",
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(false),
    ),
  )
}

function requireIntactStore<E>(
  db: CurrentSchemaQuerier<E>,
  check: CurrentSchemaStoreCheck,
) {
  return Effect.gen(function* () {
    if (check === "catalog_only" || (yield* inspectIntegrity(db))) return
    yield* Effect.fail(
      error("corrupt_catalog", "SQLite integrity check failed.", {
        disposition: "corrupt",
      }),
    )
  })
}

function mismatch(
  disposition: Exclude<CurrentSchemaDisposition, "empty" | "exact" | "corrupt">,
  bundle: CurrentSchemaBundle,
  storeGeneration?: number,
) {
  // SAFETY: every accepted disposition has the corresponding catalog error code
  // in CurrentSchemaError's closed code union.
  const code = `${disposition}_catalog` as CurrentSchemaError["code"]
  const store =
    storeGeneration === undefined
      ? ""
      : ` The data is ${bundle.schemaId} generation ${storeGeneration}.`
  const reason = {
    future: `This data is from a newer Outer: update Outer. This Outer reads ${bundle.schemaId} up to generation ${bundle.generation}.`,
    stale: `This data is from an older Outer that this Outer cannot update to ${bundle.schemaId} generation ${bundle.generation}.`,
    foreign: `This data is not ${bundle.schemaId} data.`,
    divergent: `This data does not have the layout of its generation; expected ${bundle.schemaId}@${bundle.generation} (${bundle.catalogFingerprint}).`,
  }[disposition]
  return error(code, `${reason}${store}`, { disposition })
}

function classifyWithoutIdentity(
  actual: ReadonlyArray<CurrentSchemaCatalogEntry>,
  bundle: CurrentSchemaBundle,
) {
  const expectedNames = new Set(bundle.catalog.map(({ name }) => name))
  const actualNames = new Set(actual.map(({ name }) => name))
  const overlap = [...actualNames].filter((name) => expectedNames.has(name))
  if (overlap.length === 0) return "foreign" as const
  const unexpected = [...actualNames].filter((name) => !expectedNames.has(name))
  return unexpected.length === 0 && actualNames.size < expectedNames.size
    ? ("stale" as const)
    : ("divergent" as const)
}

function readIdentity<E>(db: CurrentSchemaQuerier<E>) {
  return db.all<{
    readonly schemaId: string
    readonly generation: number
    readonly catalogFingerprint: string
  }>(
    sql.raw(`
    SELECT schema_id AS schemaId,
           generation,
           catalog_fingerprint AS catalogFingerprint
    FROM ${quoteIdentifier(IDENTITY_TABLE)}
  `),
  )
}

function readStoreIdentity<E>(
  db: CurrentSchemaQuerier<E>,
  bundle: CurrentSchemaBundle,
  actual: ReadonlyArray<CurrentSchemaCatalogEntry>,
) {
  const hasIdentity = actual.some(({ name }) => name === IDENTITY_TABLE)
  if (!hasIdentity) {
    return Effect.fail(
      mismatch(classifyWithoutIdentity(actual, bundle), bundle),
    )
  }
  return readIdentity(db).pipe(
    Effect.mapError((cause) =>
      error("corrupt_catalog", "Current-schema identity could not be read.", {
        disposition: "corrupt",
        cause,
      }),
    ),
    Effect.flatMap((rows) => {
      const identity = rows[0]
      if (rows.length !== 1 || !identity) {
        return Effect.fail(
          error(
            "corrupt_catalog",
            "Current-schema identity is missing or ambiguous.",
            { disposition: "corrupt" },
          ),
        )
      }
      if (identity.schemaId !== bundle.schemaId) {
        return Effect.fail(mismatch("foreign", bundle))
      }
      return Effect.succeed(identity)
    }),
  )
}

function validateExisting<E>(
  db: CurrentSchemaQuerier<E>,
  bundle: CurrentSchemaBundle,
  actual: ReadonlyArray<CurrentSchemaCatalogEntry>,
) {
  return readStoreIdentity(db, bundle, actual).pipe(
    Effect.flatMap((identity) => {
      if (identity.generation < bundle.generation) {
        return Effect.fail(mismatch("stale", bundle, identity.generation))
      }
      if (identity.generation > bundle.generation) {
        return Effect.fail(mismatch("future", bundle, identity.generation))
      }
      if (
        identity.catalogFingerprint !== bundle.catalogFingerprint ||
        currentSchemaFingerprint(bundle, actual) !== bundle.catalogFingerprint
      ) {
        return Effect.fail(mismatch("divergent", bundle, identity.generation))
      }
      return Effect.succeed({
        disposition: "exact" as const,
        catalogFingerprint: bundle.catalogFingerprint,
        installed: false,
      })
    }),
  )
}

/**
 * Inspects an existing database against the compiled bundle without ever
 * installing, upgrading or repairing schema. A store of an earlier generation
 * of the same schema is reported as older for `upgradeCurrentSchema`; every
 * other store must match the bundle exactly. Lifecycle consumers use this
 * before backup, restore, relocation, or write-authority acquisition.
 */
export function inspectCurrentSchema(
  db: EffectSQLiteDatabase,
  bundle: CurrentSchemaBundle,
  check: CurrentSchemaStoreCheck = "read_every_page",
  refusalForCatalog?: (catalogFingerprint: string) => string | undefined,
) {
  return Effect.gen(function* () {
    yield* requireIntactStore(db, check)
    const actual = yield* readCatalog(db)
    if (actual.length === 0) {
      return yield* Effect.fail(mismatch("stale", bundle))
    }
    const identity = yield* readStoreIdentity(db, bundle, actual)
    const refusal = refusalForCatalog?.(identity.catalogFingerprint)
    if (refusal !== undefined)
      return yield* Effect.fail(
        error("stale_catalog", refusal, { disposition: "stale" }),
      )
    if (identity.generation < bundle.generation) {
      return {
        disposition: "older" as const,
        generation: identity.generation,
      }
    }
    return yield* validateExisting(db, bundle, actual)
  })
}

export type CurrentSchemaGeneration = {
  readonly generation: number
  readonly name: string
  readonly catalogFingerprint: string
  readonly statements: ReadonlyArray<string>
}

export type CurrentSchemaDataStep = (
  tx: EffectSQLiteTransaction<EmptyRelations>,
) => Effect.Effect<void, EffectSQLiteQueryError>

function causeMessage(cause: unknown): string {
  if (Cause.isCause(cause)) return causeMessage(Cause.squash(cause))
  if (Predicate.hasProperty(cause, "cause") && cause.cause !== undefined)
    return causeMessage(cause.cause)
  if (
    Predicate.hasProperty(cause, "message") &&
    Predicate.isString(cause.message)
  )
    return cause.message
  return String(cause)
}

function fingerprintAt(
  schemaId: string,
  generation: number,
  catalog: ReadonlyArray<CurrentSchemaCatalogEntry>,
) {
  return currentSchemaFingerprint(
    { schemaId, generation, statements: [] },
    catalog,
  )
}

function applyGeneration(input: {
  readonly db: EffectSQLiteDatabase
  readonly schemaId: string
  readonly generation: CurrentSchemaGeneration
  readonly dataStep: CurrentSchemaDataStep | undefined
}) {
  const step: CurrentSchemaUpgradeStep = {
    fromGeneration: input.generation.generation - 1,
    generation: input.generation.generation,
    name: input.generation.name,
  }
  const failed = (reason: string, cause?: unknown) =>
    error(
      "migration_failed",
      `Updating ${input.schemaId} from generation ${step.fromGeneration} to ${step.generation} failed at ${step.name}: ${reason.endsWith(".") ? reason : `${reason}.`}`,
      { disposition: "stale", step, cause },
    )
  return input.db
    .transaction((tx) =>
      Effect.gen(function* () {
        for (const statement of input.generation.statements) {
          yield* tx.run(sql.raw(statement))
        }
        if (input.dataStep !== undefined) yield* input.dataStep(tx)
        const violations = yield* tx.all(sql`PRAGMA foreign_key_check`)
        if (violations.length > 0) {
          yield* Effect.fail(
            failed(`${violations.length} rows break a foreign key.`),
          )
        }
        const migrated = yield* readCatalog(tx)
        if (
          fingerprintAt(input.schemaId, step.generation, migrated) !==
          input.generation.catalogFingerprint
        ) {
          yield* Effect.fail(
            failed(
              `the layout it left is not generation ${step.generation}'s.`,
              migrated,
            ),
          )
        }
        yield* tx.run(
          sql.raw(`
            UPDATE ${quoteIdentifier(IDENTITY_TABLE)}
            SET generation = ${step.generation},
                catalog_fingerprint = '${input.generation.catalogFingerprint}'
          `),
        )
      }),
    )
    .pipe(
      Effect.mapError((cause) =>
        cause instanceof CurrentSchemaError
          ? cause
          : failed(causeMessage(cause), cause),
      ),
      Effect.catchDefect((defect) =>
        Effect.fail(failed(causeMessage(defect), defect)),
      ),
    )
}

export function upgradeCurrentSchema(input: {
  readonly db: EffectSQLiteDatabase
  readonly bundle: CurrentSchemaBundle
  readonly generations: ReadonlyArray<CurrentSchemaGeneration>
  readonly dataSteps: ReadonlyMap<string, CurrentSchemaDataStep>
}) {
  const { db, bundle } = input
  return Effect.gen(function* () {
    yield* requireIntactStore(db, "read_every_page")
    const actual = yield* readCatalog(db)
    const identity = yield* readStoreIdentity(db, bundle, actual)
    if (identity.generation >= bundle.generation) {
      yield* validateExisting(db, bundle, actual)
      return {
        fromGeneration: identity.generation,
        generation: bundle.generation,
      }
    }
    const start = input.generations.find(
      ({ generation }) => generation === identity.generation,
    )
    if (start === undefined) {
      return yield* Effect.fail(mismatch("stale", bundle, identity.generation))
    }
    if (
      identity.catalogFingerprint !== start.catalogFingerprint ||
      fingerprintAt(bundle.schemaId, identity.generation, actual) !==
        start.catalogFingerprint
    ) {
      return yield* Effect.fail(
        error(
          "divergent_catalog",
          `This data does not have the layout of ${bundle.schemaId} generation ${identity.generation}, so it cannot be updated.`,
          { disposition: "divergent" },
        ),
      )
    }
    const steps = [...input.generations]
      .filter(
        ({ generation }) =>
          generation > identity.generation && generation <= bundle.generation,
      )
      .sort((left, right) => left.generation - right.generation)
    if (
      steps.length !== bundle.generation - identity.generation ||
      steps.some(
        ({ generation }, index) =>
          generation !== identity.generation + index + 1,
      )
    ) {
      return yield* Effect.fail(mismatch("stale", bundle, identity.generation))
    }
    // SAFETY: SQLite ignores foreign_keys inside a transaction, and a
    // drizzle-kit table rebuild drops and renames a table that others
    // reference; each generation's own foreign_key_check keeps it whole.
    yield* db.run(sql`PRAGMA foreign_keys = OFF`)
    const upgradeExit = yield* Effect.exit(
      Effect.forEach(
        steps,
        (generation) =>
          applyGeneration({
            db,
            schemaId: bundle.schemaId,
            generation,
            dataStep: input.dataSteps.get(generation.name),
          }),
        { discard: true },
      ),
    )
    const restoreForeignKeysExit = yield* Effect.exit(
      db.run(sql`PRAGMA foreign_keys = ON`),
    )
    if (upgradeExit._tag === "Failure") {
      return yield* Effect.failCause(upgradeExit.cause)
    }
    if (restoreForeignKeysExit._tag === "Failure") {
      return yield* Effect.failCause(restoreForeignKeysExit.cause)
    }
    yield* validateExisting(db, bundle, yield* readCatalog(db))
    return {
      fromGeneration: identity.generation,
      generation: bundle.generation,
    }
  })
}

export function installOrValidateCurrentSchema(
  db: EffectSQLiteDatabase,
  bundle: CurrentSchemaBundle,
  check: CurrentSchemaStoreCheck = "read_every_page",
) {
  return installOrValidateCurrentSchemaWith<
    EffectSQLiteQueryError,
    unknown,
    SqlError
  >(db, bundle, check)
}

/**
 * The structural form of the installer for companions whose local store is a
 * synchronous Drizzle driver adapted to `CurrentSchemaExecutor`; the Effect
 * Drizzle adapter consumes `installOrValidateCurrentSchema` directly.
 */
export function installOrValidateCurrentSchemaWith<
  E,
  RunResult = unknown,
  TransactionError = E,
>(
  db: CurrentSchemaExecutor<E, RunResult, TransactionError>,
  bundle: CurrentSchemaBundle,
  check: CurrentSchemaStoreCheck = "read_every_page",
) {
  return Effect.gen(function* () {
    yield* requireIntactStore(db, check)
    const actual = yield* readCatalog(db)
    const bootstrapCatalog = bundle.catalog.filter(({ name }) =>
      bundle.bootstrapObjects.includes(name),
    )
    const isExactBootstrap =
      actual.length > 0 &&
      actual.length === bootstrapCatalog.length &&
      catalogFingerprint(actual) === catalogFingerprint(bootstrapCatalog)
    if (actual.length > 0 && !isExactBootstrap) {
      return yield* validateExisting(db, bundle, actual)
    }

    return yield* db
      .transaction((tx) =>
        Effect.gen(function* () {
          const currentActual = yield* readCatalog(tx)
          const currentExactBootstrap =
            currentActual.length > 0 &&
            currentActual.length === bootstrapCatalog.length &&
            catalogFingerprint(currentActual) ===
              catalogFingerprint(bootstrapCatalog)
          if (currentActual.length > 0 && !currentExactBootstrap) {
            return yield* validateExisting(tx, bundle, currentActual)
          }
          for (const statement of bundle.statements) {
            if (
              currentExactBootstrap &&
              bundle.bootstrapObjects.includes(statement.object.name)
            ) {
              continue
            }
            yield* tx.run(sql.raw(statement.sql))
          }
          yield* tx.run(
            sql.raw(`
          INSERT INTO ${quoteIdentifier(IDENTITY_TABLE)}
            (schema_id, generation, catalog_fingerprint)
          VALUES (
            '${bundle.schemaId.replaceAll("'", "''")}',
            ${bundle.generation},
            '${bundle.catalogFingerprint}'
          )
        `),
          )
          const installed = yield* readCatalog(tx)
          if (
            currentSchemaFingerprint(bundle, installed) !==
            bundle.catalogFingerprint
          ) {
            return yield* Effect.fail(
              error(
                "install_failed",
                "Prepared statements did not produce the compiled current catalog.",
                { cause: installed },
              ),
            )
          }
          return {
            disposition: "empty" as const,
            catalogFingerprint: bundle.catalogFingerprint,
            installed: true,
          }
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof CurrentSchemaError
            ? cause
            : error("install_failed", "Current-schema transaction failed.", {
                cause,
              }),
        ),
      )
  })
}
