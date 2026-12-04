import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { BunRuntime } from "@effect/platform-bun"
import {
  SqliteGatewayDatabase,
  sqliteStateStoreLayer,
} from "@outer/gate-adapters/sqlite"
import { normalizeCurrentSchemaSql } from "@outer/effect-drizzle-sqlite/current-schema"
import { getTableColumns, getTableName, sql } from "drizzle-orm"
import { Data, Effect, Schema, Struct } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  type DistroCurrentSchemaOwner,
  distroSchemaDiscoveryMaterializers,
  undiscoveredDeclarativeModuleIds,
} from "#outer/database/current-schema/discovery-materializers"
import { productStoreDataSteps } from "#outer/database/current-schema/data-steps"
import {
  compileDistroDeclaredSchema,
  compileDistroRosterSchema,
  DISTRO_BOOTSTRAP_OBJECTS,
  DISTRO_BOOTSTRAP_SCHEMA_MODULE_ID,
  type DistroCurrentSchemaInventory,
  type DistroCurrentSchemaRosterModule,
  type DistroCurrentSchemaRosterObject,
} from "#outer/database/current-schema/roster"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { taskRowJsonColumns } from "#outer/execution-core/task-rows"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  breakingStoredColumnChanges,
  ContractProjectionSchema,
  projectStoredColumns,
} from "#outer/gateway/http/contract-baseline"
import * as BunServices from "@outer/utils/bun-services"

const SCHEMA_ID = "outer.product-store"
const BREAKPOINT = "--> statement-breakpoint"
const GENERATE_COMMAND =
  "bun run --cwd packages/distro generate:current-schema-roster"

class RosterError extends Data.TaggedError("RosterError")<{
  readonly message: string
}> {}

const SealedSchema = Schema.Struct({
  generation: Schema.Number,
  migrations: Schema.Record(Schema.String, Schema.String),
})

const SnapshotSchema = Schema.Struct({
  ddl: Schema.Array(Schema.Unknown),
})

const decodeJson = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  schema: S,
  text: string,
) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text)

type CatalogRow = DistroCurrentSchemaRosterObject

type GeneratedModule = DistroCurrentSchemaRosterModule & {
  readonly owner: DistroCurrentSchemaOwner | "gateway-adapter"
}

const readCatalog = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  return yield* database.db.all<CatalogRow>(sql`
    SELECT type, name, tbl_name AS tableName, sql
    FROM sqlite_schema
    WHERE name NOT LIKE 'sqlite_%'
      AND sql IS NOT NULL
    ORDER BY type, name
  `)
})

const inMemory = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(sqliteStateStoreLayer({ path: ":memory:" })),
    Effect.scoped,
  )

const declaredModules = inMemory(
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const initial = yield* readCatalog
    const claimed = new Set(initial.map(({ name }) => name))
    const modules: GeneratedModule[] = [
      {
        id: DISTRO_BOOTSTRAP_SCHEMA_MODULE_ID,
        owner: "gateway-adapter",
        source: "@outer/gate-adapters/sqlite",
        objects: initial,
      },
    ]
    const undiscovered = undiscoveredDeclarativeModuleIds()
    if (undiscovered.length > 0) {
      return yield* new RosterError({
        message: `Declarative current-schema modules without a discovery source: ${undiscovered.join(", ")}`,
      })
    }
    yield* compileDistroDeclaredSchema()
    yield* withSqliteTransaction(
      Effect.gen(function* () {
        for (const materializer of distroSchemaDiscoveryMaterializers) {
          for (const { statement } of materializer.module.statements) {
            yield* database.db.run(statement)
          }
          const objects = (yield* readCatalog).filter(
            ({ name }) => !claimed.has(name),
          )
          for (const object of objects) claimed.add(object.name)
          modules.push({
            id: materializer.id,
            owner: materializer.owner,
            source: materializer.source,
            objects,
          })
        }
      }),
      database,
    )
    const finalCatalog = yield* readCatalog
    if (claimed.size !== finalCatalog.length) {
      return yield* new RosterError({
        message: `Current-schema discovery claimed ${claimed.size} of ${finalCatalog.length} objects.`,
      })
    }
    const ids = distroSchemaDiscoveryMaterializers.map(({ id }) => id)
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index)
    if (duplicates.length > 0) {
      return yield* new RosterError({
        message: `Duplicate discovery materializer ids: ${duplicates.join(", ")}`,
      })
    }
    return modules
  }),
)

const paths = Effect.gen(function* () {
  const path = yield* Path
  const root = yield* path.fromFileUrl(new URL("..", import.meta.url))
  const currentSchema = path.join(root, "src/database/current-schema")
  return {
    root,
    roster: path.join(currentSchema, "generated-roster.json"),
    migrations: path.join(currentSchema, "migrations"),
    sealed: path.join(currentSchema, "migrations/sealed.json"),
    jsonColumns: path.join(currentSchema, "migrations/json-columns.json"),
    drizzleSchema: path.join(currentSchema, "drizzle-kit-schema.ts"),
    drizzleKit: path.join(root, "node_modules/drizzle-kit/bin.cjs"),
  }
})

const drizzleKit = (input: {
  readonly out: string
  readonly name?: string
  readonly custom?: boolean
  readonly interactive: boolean
}) =>
  Effect.gen(function* () {
    const where = yield* paths
    const environment = yield* makeHostProcessEnvironment({
      purpose: "artifact_builder",
      managedPlatform: process.env,
    })
    const child = yield* spawnProjectedCommand(
      makeProjectedCommand(
        process.execPath,
        [
          "--conditions=development",
          where.drizzleKit,
          "generate",
          "--dialect",
          "sqlite",
          "--schema",
          where.drizzleSchema,
          "--out",
          input.out,
          ...(input.name === undefined ? [] : ["--name", input.name]),
          ...(input.custom === true ? ["--custom"] : []),
        ],
        {
          environmentProjection: environment,
          cwd: where.root,
          stdin: input.interactive ? "inherit" : "ignore",
          stdout: input.interactive ? "inherit" : "ignore",
          stderr: "inherit",
        },
      ),
    )
    const exitCode = yield* child.exitCode
    if (exitCode !== 0) {
      yield* new RosterError({
        message: `drizzle-kit generate exited with code ${exitCode}.`,
      })
    }
  }).pipe(Effect.scoped)

const migrationFolders = Effect.gen(function* () {
  const fs = yield* FileSystem
  const path = yield* Path
  const where = yield* paths
  const entries = yield* fs.readDirectory(where.migrations)
  const folders: string[] = []
  for (const entry of entries) {
    const info = yield* fs.stat(path.join(where.migrations, entry))
    if (info.type === "Directory") folders.push(entry)
  }
  return folders.sort((left, right) => left.localeCompare(right))
})

const folderFile = (folder: string, file: string) =>
  Effect.gen(function* () {
    const path = yield* Path
    return path.join((yield* paths).migrations, folder, file)
  })

const statementsOf = (folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const text = yield* fs.readFileString(
      yield* folderFile(folder, "migration.sql"),
    )
    return text
      .split(BREAKPOINT)
      .map((statement) => statement.trim())
      .filter(
        (statement) => statement.replace(/^--.*$/gmu, "").trim().length > 0,
      )
  })

const migrationDigest = (folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const hasher = new Bun.CryptoHasher("sha256")
    for (const file of ["migration.sql", "data.ts"]) {
      const location = yield* folderFile(folder, file)
      if (yield* fs.exists(location)) {
        hasher.update(`${file}\n`)
        hasher.update(yield* fs.readFile(location))
      }
    }
    return `sha256:${hasher.digest("hex")}`
  })

const replay = (folders: ReadonlyArray<string>) =>
  inMemory(
    Effect.gen(function* () {
      const database = yield* SqliteGatewayDatabase
      const catalogs: Array<ReadonlyArray<CatalogRow>> = []
      yield* database.db.run(sql`PRAGMA foreign_keys = OFF`)
      for (const folder of folders) {
        for (const statement of yield* statementsOf(folder)) {
          yield* database.db.run(sql.raw(statement)).pipe(
            Effect.mapError(
              (cause) =>
                new RosterError({
                  message: `Migration ${folder} does not apply: ${cause.message}\n${statement}`,
                }),
            ),
          )
        }
        catalogs.push(yield* readCatalog)
      }
      return catalogs
    }),
  )

const generationOfCatalog = (
  generation: number,
  catalog: ReadonlyArray<CatalogRow>,
) =>
  compileDistroRosterSchema({
    schemaId: SCHEMA_ID,
    generation,
    modules: [
      {
        id: "replay",
        owner: "replay",
        source: "replay",
        objects: catalog,
      },
    ],
  })

const assignToModules = (
  declared: ReadonlyArray<GeneratedModule>,
  catalog: ReadonlyArray<CatalogRow>,
) =>
  Effect.gen(function* () {
    const moduleOf = new Map(
      declared.flatMap((module) =>
        module.objects.map((object) => [object.name, module.id] as const),
      ),
    )
    const undeclared = catalog.filter(({ name }) => !moduleOf.has(name))
    const present = new Set(catalog.map(({ name }) => name))
    const missing = [...moduleOf.keys()].filter((name) => !present.has(name))
    if (undeclared.length > 0 || missing.length > 0) {
      return yield* new RosterError({
        message: `The migrations do not reach the declared layout. Only in the migrations: ${undeclared.map(({ name }) => name).join(", ") || "none"}. Only declared: ${missing.join(", ") || "none"}. Run ${GENERATE_COMMAND}.`,
      })
    }
    return declared.map((module) => ({
      id: module.id,
      owner: module.owner,
      source: module.source,
      objects: catalog.filter(({ name }) => moduleOf.get(name) === module.id),
    }))
  })

const triggerReconciliation = (
  declared: ReadonlyArray<GeneratedModule>,
  catalog: ReadonlyArray<CatalogRow>,
) => {
  const wanted = new Map(
    declared
      .flatMap((module) => module.objects)
      .filter(({ type }) => type === "trigger")
      .map((object) => [object.name, object.sql] as const),
  )
  const stored = new Map(
    catalog
      .filter(({ type }) => type === "trigger")
      .map((object) => [object.name, object.sql] as const),
  )
  const statements: string[] = []
  for (const [name, statement] of stored) {
    const declaredStatement = wanted.get(name)
    if (
      declaredStatement === undefined ||
      normalizeCurrentSchemaSql(declaredStatement) !==
        normalizeCurrentSchemaSql(statement)
    )
      statements.push(`DROP TRIGGER \`${name}\`;`)
  }
  for (const [name, statement] of wanted) {
    const storedStatement = stored.get(name)
    if (
      storedStatement === undefined ||
      normalizeCurrentSchemaSql(storedStatement) !==
        normalizeCurrentSchemaSql(statement)
    )
      statements.push(`${statement};`)
  }
  return statements
}

const taskJsonColumns = Effect.suspend(() => {
  const columns = getTableColumns(taskRows)
  return projectStoredColumns(
    Object.fromEntries(
      Struct.keys(taskRowJsonColumns).map((field) => [
        `${getTableName(taskRows)}.${columns[field].name}`,
        taskRowJsonColumns[field],
      ]),
    ),
  )
})

const rosterText = (roster: DistroCurrentSchemaInventory) =>
  `${JSON.stringify(roster, null, 2)}\n`

const unsealedRoster = Effect.gen(function* () {
  const modules = yield* declaredModules
  return {
    schemaId: SCHEMA_ID,
    generation: 1,
    objectCount: modules.reduce(
      (count, module) => count + module.objects.length,
      0,
    ),
    generations: [],
    modules,
  } satisfies DistroCurrentSchemaInventory
})

const replayState = (folders: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const declared = yield* declaredModules
    const catalogs = yield* replay(folders)
    const current = catalogs[catalogs.length - 1] ?? []
    return {
      declared,
      catalogs,
      current,
      reconciliation: triggerReconciliation(declared, current),
    }
  })

const ColumnInfoSchema = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  required: Schema.Number,
  defaultValue: Schema.NullOr(Schema.String),
  primaryKey: Schema.Number,
})

const tableColumns = (catalog: ReadonlyArray<CatalogRow>) =>
  inMemory(
    Effect.gen(function* () {
      const database = yield* SqliteGatewayDatabase
      const tables = catalog.filter(({ type }) => type === "table")
      const present = new Set((yield* readCatalog).map(({ name }) => name))
      for (const table of tables)
        if (!present.has(table.name)) yield* database.db.run(sql.raw(table.sql))
      const columns = new Map<string, string>()
      for (const table of tables) {
        const rows = yield* database.db.all(
          sql`SELECT name, type, "notnull" AS required, dflt_value AS defaultValue, pk AS primaryKey FROM pragma_table_xinfo(${table.name})`,
        )
        for (const column of yield* Schema.decodeUnknownEffect(
          Schema.Array(ColumnInfoSchema),
        )(rows))
          columns.set(
            `${table.name}.${column.name}`,
            `${column.type}${column.required === 1 ? " NOT NULL" : ""}${column.defaultValue === null ? "" : ` DEFAULT ${column.defaultValue}`}${column.primaryKey > 0 ? ` PRIMARY KEY ${column.primaryKey}` : ""}`,
          )
      }
      return columns
    }),
  )

const requireDeclaredColumns = (
  declared: ReadonlyArray<GeneratedModule>,
  catalog: ReadonlyArray<CatalogRow>,
) =>
  Effect.gen(function* () {
    const wanted = yield* tableColumns(
      declared.flatMap((module) => module.objects),
    )
    const reached = yield* tableColumns(catalog)
    const differing = [...new Set([...wanted.keys(), ...reached.keys()])]
      .filter((column) => wanted.get(column) !== reached.get(column))
      .map(
        (column) =>
          `${column} is declared ${wanted.get(column) ?? "absent"} and the migrations leave it ${reached.get(column) ?? "absent"}`,
      )
    if (differing.length > 0) {
      return yield* new RosterError({
        message: `The migrations do not reach the declared columns: ${differing.join("; ")}. Run ${GENERATE_COMMAND}.`,
      })
    }
    return yield* Effect.void
  })

const keepPrimaryKeysNotNull = (folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const location = yield* folderFile(folder, "migration.sql")
    const text = yield* fs.readFileString(location)
    const kept = text
      .split(BREAKPOINT)
      .map((statement) =>
        /^\s*CREATE TABLE `/u.test(statement)
          ? statement.replace(
              /^(\t`[^`]+` text PRIMARY KEY)(,?)$/gmu,
              "$1 NOT NULL$2",
            )
          : statement,
      )
      .join(BREAKPOINT)
    if (kept !== text) yield* fs.writeFileString(location, kept)
  })

const sealedRoster = (
  folders: ReadonlyArray<string>,
  state: Effect.Success<ReturnType<typeof replayState>>,
) =>
  Effect.gen(function* () {
    yield* requireDeclaredColumns(state.declared, state.current)
    const generations = []
    for (const [index, folder] of folders.entries()) {
      const bundle = yield* generationOfCatalog(
        index + 1,
        state.catalogs[index] ?? [],
      )
      generations.push({
        generation: index + 1,
        name: folder,
        catalogFingerprint: bundle.catalogFingerprint,
        statements: index === 0 ? [] : yield* statementsOf(folder),
      })
    }
    return {
      schemaId: SCHEMA_ID,
      generation: folders.length,
      objectCount: state.current.length,
      generations,
      modules: yield* assignToModules(state.declared, state.current),
    } satisfies DistroCurrentSchemaInventory
  })

const keepLatestSnapshot = Effect.gen(function* () {
  const fs = yield* FileSystem
  const folders = yield* migrationFolders
  for (const folder of folders.slice(0, -1)) {
    yield* fs.remove(yield* folderFile(folder, "snapshot.json"), {
      force: true,
    })
  }
  const latest = yield* folderFile(folders.at(-1) ?? "", "snapshot.json")
  const snapshot = yield* decodeJson(
    Schema.Unknown,
    yield* fs.readFileString(latest),
  )
  yield* fs.writeFileString(latest, `${JSON.stringify(snapshot, null, 2)}\n`)
})

const sealedState = Effect.gen(function* () {
  const fs = yield* FileSystem
  const where = yield* paths
  return yield* decodeJson(SealedSchema, yield* fs.readFileString(where.sealed))
})

const writeRoster = (roster: DistroCurrentSchemaInventory) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const where = yield* paths
    yield* fs.writeFileString(where.roster, rosterText(roster))
    yield* Effect.log(
      `Wrote ${where.roster}: ${roster.schemaId} generation ${roster.generation}, ${roster.objectCount} objects.`,
    )
  })

const argument = (name: string) => {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

const generate = Effect.gen(function* () {
  const fs = yield* FileSystem
  const where = yield* paths
  if (!(yield* fs.exists(where.migrations))) {
    return yield* writeRoster(yield* unsealedRoster)
  }
  const name = argument("--name")
  const sealed = yield* sealedState
  const known = new Set(
    (yield* decodeJson(
      Schema.Struct({
        generations: Schema.Array(Schema.Struct({ name: Schema.String })),
      }),
      yield* fs.readFileString(where.roster),
    )).generations.map((generation) => generation.name),
  )
  const unsealedNew = (folder: string | undefined) =>
    folder !== undefined &&
    !known.has(folder) &&
    !Object.hasOwn(sealed.migrations, folder)
      ? folder
      : undefined
  yield* drizzleKit({
    out: where.migrations,
    ...(name === undefined ? {} : { name }),
    interactive: true,
  })
  if (
    process.argv.includes("--data") &&
    unsealedNew((yield* migrationFolders).at(-1)) === undefined
  )
    yield* drizzleKit({
      out: where.migrations,
      name: name ?? "data",
      custom: true,
      interactive: true,
    })
  let folders = yield* migrationFolders
  for (const folder of folders)
    if (!Object.hasOwn(sealed.migrations, folder))
      yield* keepPrimaryKeysNotNull(folder)
  const first = yield* replayState(folders)
  if (first.reconciliation.length > 0) {
    if (unsealedNew(folders.at(-1)) === undefined) {
      yield* drizzleKit({
        out: where.migrations,
        name: name ?? "triggers",
        custom: true,
        interactive: true,
      })
      folders = yield* migrationFolders
    }
    const created = unsealedNew(folders.at(-1))
    if (created === undefined) {
      return yield* new RosterError({
        message: "The trigger changes have no unsealed migration to go in.",
      })
    }
    const location = yield* folderFile(created, "migration.sql")
    const existing = (yield* fs.readFileString(location)).trimEnd()
    yield* fs.writeFileString(
      location,
      `${[...(existing.length > 0 ? [existing] : []), ...first.reconciliation].join(`${BREAKPOINT}\n`)}\n`,
    )
  }
  const final = yield* replayState(folders)
  if (final.reconciliation.length > 0) {
    return yield* new RosterError({
      message: `The declared triggers still differ from the migrations: ${final.reconciliation.join(" ")}`,
    })
  }
  yield* writeRoster(yield* sealedRoster(folders, final))
  return yield* keepLatestSnapshot
})

const comparableSnapshot = (text: string) =>
  decodeJson(SnapshotSchema, text).pipe(
    Effect.map(({ ddl }) =>
      ddl
        .map((entity) => JSON.stringify(entity))
        .sort((left, right) => left.localeCompare(right)),
    ),
  )

const check = Effect.gen(function* () {
  const fs = yield* FileSystem
  const path = yield* Path
  const where = yield* paths
  const committed = yield* fs.readFileString(where.roster)
  if (!(yield* fs.exists(where.migrations))) {
    if (rosterText(yield* unsealedRoster) !== committed) {
      return yield* new RosterError({
        message: `The store roster is out of date with the declared schema. Run ${GENERATE_COMMAND}.`,
      })
    }
    return yield* Effect.log(
      "Store roster: no sealed baseline yet, so a layout change needs no migration and a Task JSON column change no data step before the first release cut; a store of another layout is reset.",
    )
  }
  const sealed = yield* sealedState
  const folders = yield* migrationFolders
  for (const [folder, digest] of Object.entries(sealed.migrations)) {
    if (
      !folders.includes(folder) ||
      (yield* migrationDigest(folder)) !== digest
    ) {
      return yield* new RosterError({
        message: `Sealed migration ${folder} was changed or removed; a released migration never changes. Restore it and make a new migration.`,
      })
    }
  }
  const snapshots: string[] = []
  for (const folder of folders) {
    if (yield* fs.exists(yield* folderFile(folder, "snapshot.json")))
      snapshots.push(folder)
  }
  if (snapshots.length !== 1 || snapshots[0] !== folders.at(-1)) {
    return yield* new RosterError({
      message: `Migrations ${snapshots.join(" and ")} keep a layout snapshot; only the latest migration keeps one. Two migrations made from the same generation are joined by deleting the later unsealed one and running ${GENERATE_COMMAND} again.`,
    })
  }
  const latest = yield* fs.readFileString(
    yield* folderFile(snapshots[0] ?? "", "snapshot.json"),
  )
  const scratch = yield* fs.makeTempDirectoryScoped({
    prefix: "store-roster-check-",
  })
  yield* drizzleKit({ out: scratch, name: "declared", interactive: false })
  const [declaredFolder] = yield* fs.readDirectory(scratch)
  const declaredSnapshot = yield* fs.readFileString(
    path.join(scratch, declaredFolder ?? "", "snapshot.json"),
  )
  const left = yield* comparableSnapshot(latest)
  const right = yield* comparableSnapshot(declaredSnapshot)
  if (JSON.stringify(left) !== JSON.stringify(right)) {
    return yield* new RosterError({
      message: `A table layout change has no migration from generation ${folders.length}. Run ${GENERATE_COMMAND}.`,
    })
  }
  const state = yield* replayState(folders)
  if (state.reconciliation.length > 0) {
    return yield* new RosterError({
      message: `A trigger change has no migration from generation ${folders.length}. Run ${GENERATE_COMMAND}.`,
    })
  }
  if (rosterText(yield* sealedRoster(folders, state)) !== committed) {
    return yield* new RosterError({
      message: `The store roster is out of date with its migrations. Run ${GENERATE_COMMAND}.`,
    })
  }
  const dataFolders: string[] = []
  for (const folder of folders) {
    if (yield* fs.exists(yield* folderFile(folder, "data.ts")))
      dataFolders.push(folder)
  }
  const named = [...productStoreDataSteps.keys()].sort((a, b) =>
    a.localeCompare(b),
  )
  if (JSON.stringify(named) !== JSON.stringify(dataFolders)) {
    return yield* new RosterError({
      message: `The data steps listed in data-steps.ts (${named.join(", ") || "none"}) are not the migrations with a data.ts (${dataFolders.join(", ") || "none"}).`,
    })
  }
  if (!(yield* fs.exists(where.jsonColumns))) {
    return yield* new RosterError({
      message: `The sealed store has no Task JSON column baseline, ${where.jsonColumns}; the release cut writes it.`,
    })
  }
  const sealedColumns = yield* decodeJson(
    ContractProjectionSchema,
    yield* fs.readFileString(where.jsonColumns),
  )
  const currentColumns = yield* taskJsonColumns
  const columnNames = new Set(
    Object.keys(currentColumns.messages).map((key) =>
      key.slice("column:".length, key.lastIndexOf(" ")),
    ),
  )
  const rewritten = new Set<string>()
  for (const [folder, step] of productStoreDataSteps) {
    for (const column of step.rewrites) {
      if (!columnNames.has(column)) {
        return yield* new RosterError({
          message: `The data step of ${folder} rewrites ${column}, which is not a Task JSON column: ${[...columnNames].join(", ")}.`,
        })
      }
      if (!Object.hasOwn(sealed.migrations, folder)) rewritten.add(column)
    }
  }
  const unrewritten = breakingStoredColumnChanges(
    sealedColumns,
    currentColumns,
  ).filter(
    (broken) => columnNames.has(broken.column) && !rewritten.has(broken.column),
  )
  if (unrewritten.length > 0) {
    return yield* new RosterError({
      message: `A breaking Task JSON column change has no data step after generation ${sealed.generation} that rewrites its rows: ${unrewritten.map((broken) => `${broken.column} ${broken.pointer || "(whole value)"}: ${broken.change}`).join("; ")}. Make a migration with ${GENERATE_COMMAND} -- --data --name <name>, write its data.ts, and list its step in data-steps.ts with the columns it rewrites.`,
    })
  }
  return yield* Effect.log(
    `Store roster: sealed at generation ${sealed.generation}; generation ${folders.length} with a migration for every layout change and a data step for every breaking Task JSON column change.`,
  )
}).pipe(Effect.scoped)

const seal = Effect.gen(function* () {
  const fs = yield* FileSystem
  const where = yield* paths
  if (!(yield* fs.exists(where.migrations))) {
    const unsealed = yield* unsealedRoster
    if (rosterText(unsealed) !== (yield* fs.readFileString(where.roster))) {
      return yield* new RosterError({
        message: `The store roster is out of date. Run ${GENERATE_COMMAND} before the release cut.`,
      })
    }
    yield* fs.makeDirectory(where.migrations, { recursive: true })
    yield* drizzleKit({
      out: where.migrations,
      name: "baseline",
      interactive: false,
    })
    const [baseline] = yield* migrationFolders
    if (baseline === undefined) {
      return yield* new RosterError({
        message: "drizzle-kit made no baseline migration.",
      })
    }
    yield* keepLatestSnapshot
    const order = { table: 0, index: 1, trigger: 2, view: 3 }
    const statements = unsealed.modules
      .flatMap((module) => module.objects)
      .filter(({ name }) => !DISTRO_BOOTSTRAP_OBJECTS.includes(name))
      .sort(
        (left, right) =>
          order[left.type] - order[right.type] ||
          left.name.localeCompare(right.name),
      )
      .map((object) => object.sql)
    yield* fs.writeFileString(
      yield* folderFile(baseline, "migration.sql"),
      `${statements.join(`;\n${BREAKPOINT}\n`)};\n`,
    )
    const built = yield* sealedRoster(
      [baseline],
      yield* replayState([baseline]),
    )
    const before = yield* generationOfCatalog(
      1,
      unsealed.modules.flatMap((module) => module.objects),
    )
    if (
      built.generations[0]?.catalogFingerprint !== before.catalogFingerprint
    ) {
      return yield* new RosterError({
        message: "The sealed baseline does not reproduce the store layout.",
      })
    }
    yield* writeRoster(built)
  } else {
    yield* check
  }
  const folders = yield* migrationFolders
  const migrations: Record<string, string> = {}
  for (const folder of folders)
    migrations[folder] = yield* migrationDigest(folder)
  yield* fs.writeFileString(
    where.sealed,
    `${JSON.stringify({ generation: folders.length, migrations }, null, 2)}\n`,
  )
  yield* fs.writeFileString(
    where.jsonColumns,
    `${JSON.stringify(yield* taskJsonColumns, null, 2)}\n`,
  )
  return yield* Effect.log(
    `Sealed ${SCHEMA_ID} generation ${folders.length} as released.`,
  )
})

const mode = process.argv.includes("--check")
  ? check
  : process.argv.includes("--seal")
    ? seal
    : generate

BunRuntime.runMain(mode.pipe(Effect.provide(BunServices.layer)))
