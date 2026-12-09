import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  decodeTaskTenancyOwnerAssertQuery,
  decodeTaskTenancyOwnerBinding,
  decodeTaskTenancyOwnerGetQuery,
  decodeTaskTenancyOwnerListQuery,
  decodeTaskTenancyOwnerRootsQuery,
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  type TaskTenancyOwnerAtomicParticipant,
  type TaskTenancyOwnerAtomicParticipantFactory,
  type TaskTenancyOwnerBinding,
  type TaskTenancyOwnerFailure,
  type TaskTenancyOwnerGetQuery,
  type TaskTenancyOwnerQueryApi,
  TaskTenancyOwnerQueryService,
  taskTenancyOwnerMatches,
} from "@outer/gate/contracts/task-tenancy-owner"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Effect, Layer, Predicate } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { cachedRootOwner } from "#outer/task/persistence/task-space"
import { isRootRow, rootRowWhere } from "#outer/roots/root-space"

function ownerPrincipalId(ownerPrincipal: OwnerPrincipalRef): string {
  return ownerPrincipal.kind === "context_identity"
    ? ownerPrincipal.contextIdentityId
    : ownerPrincipal.collectiveContextId
}

export function spaceOwnerPrincipalOf(row: {
  readonly ownerKind: string
  readonly ownerId: string
}): OwnerPrincipalRef {
  return row.ownerKind === "collective"
    ? { kind: "collective", collectiveContextId: row.ownerId }
    : { kind: "context_identity", contextIdentityId: row.ownerId }
}

function bindingOf(row: {
  readonly rootId: string
  readonly ownerKind: string
  readonly ownerId: string
}): TaskTenancyOwnerBinding {
  return decodeTaskTenancyOwnerBinding({
    schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
    rootRef: { kind: "task", taskId: row.rootId },
    ownerPrincipal: spaceOwnerPrincipalOf(row),
  })
}

function listedBindingOf(row: {
  readonly rootId: string
  readonly ownerKind: string
  readonly ownerId: string
}): TaskTenancyOwnerBinding {
  return {
    schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
    rootRef: { kind: "task", taskId: row.rootId },
    ownerPrincipal: spaceOwnerPrincipalOf(row),
  }
}

function taskTenancyFailure(input: {
  readonly code: TaskTenancyOwnerFailure["code"]
  readonly message: string
  readonly rootRef?: TaskTenancyOwnerFailure["rootRef"]
  readonly expectedOwnerPrincipal?: OwnerPrincipalRef
  readonly actualOwnerPrincipal?: OwnerPrincipalRef
}): TaskTenancyOwnerFailure {
  return {
    _tag: "TaskTenancyOwnerFailure",
    ...input,
  }
}

function isTaskTenancyOwnerFailure(
  error: unknown,
): error is TaskTenancyOwnerFailure {
  return (
    Predicate.isObjectOrArray(error) &&
    "_tag" in error &&
    error._tag === "TaskTenancyOwnerFailure"
  )
}

function persistenceFailure(input: {
  readonly operation: string
  readonly rootRef?: TaskTenancyOwnerFailure["rootRef"]
  readonly cause: unknown
}) {
  return taskTenancyFailure({
    code: "persistence_failure",
    message: `root Task tenancy-owner ${input.operation} failed: ${String(input.cause)}`,
    ...(input.rootRef ? { rootRef: input.rootRef } : {}),
  })
}

function tryPersistence<A>(input: {
  readonly operation: string
  readonly rootRef?: TaskTenancyOwnerFailure["rootRef"]
  readonly evaluate: () => A
}) {
  return Effect.try({
    try: input.evaluate,
    catch: (cause) =>
      persistenceFailure({
        operation: input.operation,
        rootRef: input.rootRef,
        cause,
      }),
  })
}

function withPersistenceBoundary<A, E>(
  operation: string,
  rootRef: TaskTenancyOwnerFailure["rootRef"] | undefined,
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, TaskTenancyOwnerFailure> {
  return effect.pipe(
    Effect.catch((error) =>
      isTaskTenancyOwnerFailure(error)
        ? Effect.fail(error)
        : Effect.fail(persistenceFailure({ operation, rootRef, cause: error })),
    ),
  )
}

const rootSpaceOwnerColumns = {
  rootId: taskRows.rootId,
  ownerKind: outerUserSpaces.ownerPrincipalKind,
  ownerId: outerUserSpaces.ownerPrincipalId,
}

function makeTaskTenancyOwnerApi(
  database: SqliteGatewayDatabaseService,
): TaskTenancyOwnerQueryApi {
  const db = database.db

  const get: TaskTenancyOwnerQueryApi["get"] = (query) =>
    withPersistenceBoundary(
      "get",
      query.rootRef,
      Effect.gen(function* () {
        const decoded = yield* tryPersistence({
          operation: "decode get query",
          rootRef: query.rootRef,
          evaluate: () => decodeTaskTenancyOwnerGetQuery(query),
        })
        const row = yield* cachedRootOwner(
          database,
          decoded.rootRef.taskId,
          db
            .select(rootSpaceOwnerColumns)
            .from(taskRows)
            .innerJoin(
              outerUserSpaces,
              eq(outerUserSpaces.id, taskRows.spaceId),
            )
            .where(rootRowWhere(decoded.rootRef.taskId))
            .get(),
        )
        return row ? bindingOf(row) : null
      }),
    )

  const requireBinding: TaskTenancyOwnerQueryApi["require"] = (query) =>
    Effect.gen(function* () {
      const decoded = yield* tryPersistence({
        operation: "decode require query",
        rootRef: query.rootRef,
        evaluate: () => decodeTaskTenancyOwnerGetQuery(query),
      })
      const binding = yield* get(decoded)
      if (binding) return binding
      return yield* Effect.fail(
        taskTenancyFailure({
          code: "binding_missing",
          message: "The root Task has no Space whose owner holds its tenancy.",
          rootRef: decoded.rootRef,
        }),
      )
    })

  const assertOwner: TaskTenancyOwnerQueryApi["assertOwner"] = (query) =>
    withPersistenceBoundary(
      "assertOwner",
      query.rootRef,
      Effect.gen(function* () {
        const decoded = yield* tryPersistence({
          operation: "decode owner assertion",
          rootRef: query.rootRef,
          evaluate: () => decodeTaskTenancyOwnerAssertQuery(query),
        })
        const binding = yield* requireBinding({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: decoded.rootRef,
        })
        if (
          taskTenancyOwnerMatches(
            binding,
            decoded.rootRef,
            decoded.ownerPrincipal,
          )
        ) {
          return binding
        }
        return yield* Effect.fail(
          taskTenancyFailure({
            code: "owner_mismatch",
            message:
              "The requested root Task owner does not own the root Task's Space.",
            rootRef: decoded.rootRef,
            expectedOwnerPrincipal: decoded.ownerPrincipal,
            actualOwnerPrincipal: binding.ownerPrincipal,
          }),
        )
      }),
    )

  return {
    get,
    require: requireBinding,
    listByOwner: (query) =>
      withPersistenceBoundary(
        "listByOwner",
        undefined,
        Effect.gen(function* () {
          const decoded = yield* tryPersistence({
            operation: "decode owner listing query",
            evaluate: () => decodeTaskTenancyOwnerListQuery(query),
          })
          const rows = yield* db
            .select(rootSpaceOwnerColumns)
            .from(taskRows)
            .innerJoin(
              outerUserSpaces,
              eq(outerUserSpaces.id, taskRows.spaceId),
            )
            .where(
              and(
                isRootRow,
                eq(
                  outerUserSpaces.ownerPrincipalKind,
                  decoded.ownerPrincipal.kind,
                ),
                eq(
                  outerUserSpaces.ownerPrincipalId,
                  ownerPrincipalId(decoded.ownerPrincipal),
                ),
                decoded.spaceId === undefined
                  ? undefined
                  : eq(taskRows.spaceId, decoded.spaceId),
              ),
            )
            .orderBy(asc(taskRows.rootId))
            .all()
          return rows.map(listedBindingOf)
        }),
      ),
    listByRoots: (query) =>
      withPersistenceBoundary(
        "listByRoots",
        undefined,
        Effect.gen(function* () {
          const decoded = yield* tryPersistence({
            operation: "decode roots listing query",
            evaluate: () => decodeTaskTenancyOwnerRootsQuery(query),
          })
          if (decoded.rootRefs.length === 0) return []
          const rows = yield* db
            .select(rootSpaceOwnerColumns)
            .from(taskRows)
            .innerJoin(
              outerUserSpaces,
              eq(outerUserSpaces.id, taskRows.spaceId),
            )
            .where(
              and(
                isRootRow,
                inArray(
                  taskRows.taskId,
                  decoded.rootRefs.map((rootRef) => rootRef.taskId),
                ),
              ),
            )
            .all()
          return rows.map(listedBindingOf)
        }),
      ),
    assertOwner,
  }
}

export const sqliteTaskTenancyOwnerAtomicParticipantFactory: TaskTenancyOwnerAtomicParticipantFactory<SqliteGatewayDatabaseService> =
  {
    forTransaction: (database): TaskTenancyOwnerAtomicParticipant => {
      const api = makeTaskTenancyOwnerApi(database)
      return {
        get: api.get,
        assertOwner: api.assertOwner,
      }
    },
  }

export const taskTenancyOwnerRepositoryLayer = Layer.effect(
  TaskTenancyOwnerQueryService,
  Effect.map(SqliteGatewayDatabase, (database) =>
    TaskTenancyOwnerQueryService.of(makeTaskTenancyOwnerApi(database)),
  ),
)

export function requireTaskTenancyOwnerBindingWithDatabase(
  database: SqliteGatewayDatabaseService,
  query: TaskTenancyOwnerGetQuery,
) {
  return makeTaskTenancyOwnerApi(database).require(query)
}
