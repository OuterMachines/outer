import {
  SQLITE_ANY_TABLE,
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq, getTableName, isNull } from "drizzle-orm"
import { Cause, Effect } from "effect"
import {
  ExecutionCoreCommit,
  type RecordResult,
} from "#outer/execution-core/ports"
import { storeFailure } from "#outer/execution-core/rows"
import { resumedWhereLapsed } from "#outer/execution-core/lapsed-seat"
import {
  tableReadFamily,
  tablesReachedByWrites,
} from "#outer/database/table-read-cache"
import {
  executionAttempts,
  executionGrants,
} from "#outer/execution-core/schema"

const liveGrants = tableReadFamily<boolean>(256)

const grantsTable = getTableName(executionGrants)
const attemptsTable = getTableName(executionAttempts)
const LIVENESS_WRITES = new Set([
  SQLITE_ANY_TABLE,
  grantsTable,
  `${attemptsTable}:insert`,
  `${attemptsTable}:delete`,
  `${attemptsTable}:update:*`,
  `${attemptsTable}:update:${executionAttempts.attemptId.name}`,
  `${attemptsTable}:update:${executionAttempts.outcome.name}`,
])

const livenessWatchers = new WeakMap<object, Set<() => void>>()

function changesLiveness(written: ReadonlySet<string>) {
  for (const write of tablesReachedByWrites(written))
    if (LIVENESS_WRITES.has(write)) return true
  return false
}

export function onGrantLivenessChange(
  database: SqliteGatewayDatabaseService,
  wake: () => void,
) {
  const known = livenessWatchers.get(database.client)
  const watchers = known ?? new Set<() => void>()
  if (known === undefined) {
    livenessWatchers.set(database.client, watchers)
    database.onCommittedWrites((written) => {
      if (watchers.size === 0 || !changesLiveness(written)) return
      for (const watcher of watchers) watcher()
    })
  }
  watchers.add(wake)
  return () => {
    watchers.delete(wake)
  }
}

export function grantIsLive(attemptId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* liveGrants(database).read(
      attemptId,
      "",
      database.db
        .select({ attemptId: executionGrants.attemptId })
        .from(executionGrants)
        .innerJoin(
          executionAttempts,
          eq(executionAttempts.attemptId, executionGrants.attemptId),
        )
        .where(
          and(
            eq(executionGrants.attemptId, attemptId),
            isNull(executionAttempts.outcome),
          ),
        )
        .get()
        .pipe(
          Effect.map((row) => row !== undefined),
          Effect.mapError(
            storeFailure("The Attempt's live grant read failed."),
          ),
        ),
    )
  })
}

export function record<A, E, R>(event: {
  readonly taskId: string
  readonly attemptId: string
  readonly append: Effect.Effect<A, E, R>
}) {
  const once = Effect.gen(function* () {
    const store = yield* ExecutionCoreCommit
    return yield* store.commit(
      [event.taskId],
      Effect.gen(function* () {
        if (!(yield* grantIsLive(event.attemptId))) {
          yield* Effect.logDebug(
            "Dropped an event from an Attempt that has ended.",
            { taskId: event.taskId, attemptId: event.attemptId },
          )
          const dropped: RecordResult<A> = { kind: "dropped" }
          return dropped
        }
        const recorded: RecordResult<A> = {
          kind: "recorded",
          value: yield* event.append,
        }
        return recorded
      }),
    )
  })
  return once.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : resumedWhereLapsed(event.taskId).pipe(
            Effect.flatMap((resumed) =>
              resumed ? once : Effect.failCause(cause),
            ),
          ),
    ),
  )
}
