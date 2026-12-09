import {
  CurrentSchemaError,
  type CurrentSchemaStoreCheck,
  type CurrentSchemaUpgradeStep,
  inspectCurrentSchema,
  upgradeCurrentSchema,
} from "@outer/effect-drizzle-sqlite/current-schema"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
  sqliteStateStoreLayer,
} from "@outer/gate-adapters/sqlite"
import { sql } from "drizzle-orm"
import { Data, Effect, Option, Ref, Result, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { productStoreDataSteps } from "#outer/database/current-schema/data-steps"
import {
  compileDistroCurrentSchema,
  distroCurrentSchemaGenerations,
} from "#outer/database/current-schema/roster"
import { preLeadStoreRefusal } from "#outer/database/pre-lead-store"

export type DistroCurrentSchemaIdentity = {
  readonly schemaId: string
  readonly generation: number
  readonly catalogFingerprint: string
}

type DistroCurrentSchemaInspection =
  | { readonly disposition: "empty" }
  | {
      readonly disposition: "exact"
      readonly identity: DistroCurrentSchemaIdentity
    }
  | { readonly disposition: "older"; readonly generation: number }

export class DistroCurrentSchemaLifecycleError extends Data.TaggedError(
  "DistroCurrentSchemaLifecycleError",
)<{
  readonly code: "empty_catalog" | "catalog_refused" | "update_failed"
  readonly message: string
  readonly path?: string
  readonly step?: CurrentSchemaUpgradeStep
  readonly cause?: unknown
}> {}

const UNKNOWN_CURRENT_SCHEMA_FAILURE = "Unknown current-schema failure."

const FailureDiagnosticSchema = Schema.Struct({
  _tag: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
})

const serializedFailure = Option.liftThrowable(
  (diagnostic: typeof FailureDiagnosticSchema.Type) =>
    JSON.stringify(diagnostic),
)

function currentSchemaFailureMessage(cause: unknown) {
  if (
    cause instanceof CurrentSchemaError ||
    cause instanceof DistroCurrentSchemaLifecycleError
  )
    return cause.message
  if (Schema.is(Schema.String)(cause)) return cause
  if (!Schema.is(FailureDiagnosticSchema)(cause)) {
    return JSON.stringify(cause) ?? UNKNOWN_CURRENT_SCHEMA_FAILURE
  }
  const tag = cause._tag ? `${cause._tag}: ` : ""
  const message =
    cause.message ||
    Option.getOrElse(
      serializedFailure(cause),
      () => UNKNOWN_CURRENT_SCHEMA_FAILURE,
    )
  return `${tag}${message}`
}

export function distroCurrentSchemaIdentity() {
  return compileDistroCurrentSchema().pipe(
    Effect.map(
      (bundle): DistroCurrentSchemaIdentity => ({
        schemaId: bundle.schemaId,
        generation: bundle.generation,
        catalogFingerprint: bundle.catalogFingerprint,
      }),
    ),
  )
}

function inspectDistroCurrentSchema(
  database: SqliteGatewayDatabaseService,
  check: CurrentSchemaStoreCheck = "read_every_page",
): Effect.Effect<
  DistroCurrentSchemaInspection,
  DistroCurrentSchemaLifecycleError
> {
  return Effect.gen(function* () {
    const catalog = yield* database.db.get<{ readonly count: number }>(
      sql.raw(
        "SELECT count(*) AS count FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'",
      ),
    )
    if ((catalog?.count ?? 0) === 0) {
      return { disposition: "empty" as const }
    }
    const bundle = yield* compileDistroCurrentSchema()
    const inspection = yield* inspectCurrentSchema(
      database.db,
      bundle,
      check,
      preLeadStoreRefusal,
    )
    if (inspection.disposition === "older") return inspection
    return {
      disposition: "exact" as const,
      identity: {
        schemaId: bundle.schemaId,
        generation: bundle.generation,
        catalogFingerprint: bundle.catalogFingerprint,
      },
    }
  }).pipe(
    Effect.mapError(
      (cause) =>
        new DistroCurrentSchemaLifecycleError({
          code: "catalog_refused",
          message: currentSchemaFailureMessage(cause),
          path: database.path,
          cause,
        }),
    ),
  )
}

export function requireExactDistroCurrentSchema(
  database: SqliteGatewayDatabaseService,
) {
  return inspectDistroCurrentSchema(database).pipe(
    Effect.flatMap((inspection) => {
      if (inspection.disposition === "exact")
        return Effect.succeed(inspection.identity)
      return Effect.fail(
        inspection.disposition === "empty"
          ? new DistroCurrentSchemaLifecycleError({
              code: "empty_catalog",
              message:
                "An empty database is not a valid backup or relocation source.",
              path: database.path,
            })
          : new DistroCurrentSchemaLifecycleError({
              code: "catalog_refused",
              message: `This data is generation ${inspection.generation}; it is updated when the Gateway next starts.`,
              path: database.path,
            }),
      )
    }),
  )
}

function storeHasSidecars(path: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    for (const sidecar of ["-wal", "-shm"])
      if (yield* fileSystem.exists(`${path}${sidecar}`)) return true
    return false
  })
}

function inspectStoreAt(
  path: string,
  readonly: true | "immutable",
  check: CurrentSchemaStoreCheck,
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const database = yield* SqliteGatewayDatabase
      return yield* inspectDistroCurrentSchema(database, check)
    }).pipe(Effect.provide(sqliteStateStoreLayer({ path, readonly }))),
  )
}

function inspectStoreReadOnly(path: string, check: CurrentSchemaStoreCheck) {
  return Effect.gen(function* () {
    if (yield* storeHasSidecars(path))
      return yield* inspectStoreAt(path, true, check)
    const unheld = yield* Effect.result(
      inspectStoreAt(path, "immutable", check),
    )
    if (yield* storeHasSidecars(path))
      return yield* inspectStoreAt(path, true, check)
    if (Result.isSuccess(unheld)) return unheld.success
    if (
      unheld.failure instanceof DistroCurrentSchemaLifecycleError &&
      unheld.failure.cause instanceof CurrentSchemaError &&
      unheld.failure.cause.code === "stale_catalog"
    )
      return yield* Effect.fail(unheld.failure)
    return yield* inspectStoreAt(path, true, check)
  })
}

export function preflightDistroCurrentSchemaPath(input: {
  readonly path: string
  readonly allowEmpty: boolean
  readonly check?: CurrentSchemaStoreCheck
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    if (!(yield* fileSystem.exists(input.path))) {
      if (input.allowEmpty) {
        return { disposition: "empty" as const }
      }
      return yield* Effect.fail(
        new DistroCurrentSchemaLifecycleError({
          code: "empty_catalog",
          message:
            "The exact current-schema database must exist before this lifecycle operation.",
          path: input.path,
        }),
      )
    }
    const inspection = yield* inspectStoreReadOnly(
      input.path,
      input.check ?? "read_every_page",
    )
    if (inspection.disposition === "empty" && !input.allowEmpty) {
      return yield* Effect.fail(
        new DistroCurrentSchemaLifecycleError({
          code: "empty_catalog",
          message:
            "An empty database is not a valid backup or relocation source.",
          path: input.path,
        }),
      )
    }
    return inspection
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof DistroCurrentSchemaLifecycleError
        ? cause
        : new DistroCurrentSchemaLifecycleError({
            code: "catalog_refused",
            message: "Distro current-schema preflight failed.",
            path: input.path,
            cause,
          }),
    ),
  )
}

class StoreHeldInItsMainFile extends Data.Class<{
  readonly databasePath: string
}> {}

function checkpointStoreIntoItsMainFile(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly databasePath: string
}) {
  return Effect.gen(function* () {
    const checkpoint = yield* input.database.db.get<{ readonly busy: number }>(
      sql`PRAGMA wal_checkpoint(TRUNCATE)`,
    )
    if (checkpoint?.busy !== 0)
      return yield* new DistroCurrentSchemaLifecycleError({
        code: "update_failed",
        message:
          "The data could not be copied aside before the update, because another connection was still reading it.",
        path: input.databasePath,
      })
    return new StoreHeldInItsMainFile({ databasePath: input.databasePath })
  })
}

function copyWholeStoreAside(input: {
  readonly store: StoreHeldInItsMainFile
  readonly copying: string
  readonly aside: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    yield* fileSystem.copyFile(input.store.databasePath, input.copying)
    yield* fileSystem.rename(input.copying, input.aside)
  })
}

function updateCopyPaths(databasePath: string) {
  const aside = `${databasePath}.before-update`
  return { aside, copying: `${aside}.copying` }
}

export function removeDistroCurrentSchemaUpdateCopy(databasePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const { aside, copying } = updateCopyPaths(databasePath)
    yield* fileSystem.remove(aside, { force: true })
    yield* fileSystem.remove(copying, { force: true })
  })
}

export function upgradeDistroCurrentSchemaPath(databasePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const { aside, copying } = updateCopyPaths(databasePath)
    const putBack = Effect.gen(function* () {
      for (const sidecar of ["-wal", "-shm"]) {
        yield* fileSystem.remove(`${databasePath}${sidecar}`, { force: true })
      }
      yield* fileSystem.rename(aside, databasePath)
    })
    const putBackCutOff = fileSystem
      .exists(aside)
      .pipe(Effect.flatMap((exists) => (exists ? putBack : Effect.void)))
    yield* putBackCutOff.pipe(
      Effect.mapError(
        (cause) =>
          new DistroCurrentSchemaLifecycleError({
            code: "update_failed",
            message: `An earlier update was cut off, and the copy taken before it, ${aside}, could not be put back: ${currentSchemaFailureMessage(cause)}`,
            path: databasePath,
            cause,
          }),
      ),
    )
    const copied = yield* Ref.make(false)
    const update = Effect.gen(function* () {
      const bundle = yield* compileDistroCurrentSchema()
      const database = yield* SqliteGatewayDatabase
      const store = yield* checkpointStoreIntoItsMainFile({
        database,
        databasePath,
      })
      yield* copyWholeStoreAside({ store, copying, aside })
      yield* Ref.set(copied, true)
      return yield* upgradeCurrentSchema({
        db: database.db,
        bundle,
        generations: distroCurrentSchemaGenerations,
        dataSteps: new Map(
          [...productStoreDataSteps].map(([name, step]) => [name, step.run]),
        ),
      })
    }).pipe(
      Effect.provide(sqliteStateStoreLayer({ path: databasePath })),
      Effect.scoped,
    )
    const restore = (cause: unknown) =>
      Effect.gen(function* () {
        const reason = currentSchemaFailureMessage(cause)
        const step =
          cause instanceof CurrentSchemaError && cause.step !== undefined
            ? { step: cause.step }
            : {}
        const restored = yield* Ref.get(copied)
        if (restored) {
          yield* putBack.pipe(
            Effect.mapError(
              (failure) =>
                new DistroCurrentSchemaLifecycleError({
                  code: "update_failed",
                  message: `${reason} The data could not be put back; the copy taken before the update is ${aside}.`,
                  path: databasePath,
                  ...step,
                  cause: failure,
                }),
            ),
          )
        }
        return yield* new DistroCurrentSchemaLifecycleError({
          code: "update_failed",
          message: restored
            ? `${reason} The data was put back as it was before the update.`
            : reason,
          path: databasePath,
          ...step,
          cause,
        })
      })
    const updated = yield* update.pipe(Effect.catch(restore))
    yield* fileSystem.remove(aside, { force: true }).pipe(Effect.ignore)
    return updated
  })
}
