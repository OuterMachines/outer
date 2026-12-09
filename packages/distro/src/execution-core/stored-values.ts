import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, asc, eq } from "drizzle-orm"
import { Data, Effect, Option, Schema } from "effect"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import type { ExecutionCoreStoreError } from "#outer/execution-core/ports"
import { grantIsLive } from "#outer/execution-core/record"
import { nowIso, readAttempt, storeFailure } from "#outer/execution-core/rows"
import {
  executionAttempts,
  executionStoredValues,
} from "#outer/execution-core/schema"

const StoredValueKeySchema = Schema.String.check(Schema.isPattern(/^[^{}\s]+$/))

const StoredValueJson = Schema.fromJsonString(Schema.Json)
const encodeValue = Schema.encodeEffect(StoredValueJson)
const decodeValue = Schema.decodeUnknownEffect(StoredValueJson)
const decodeKey = Schema.decodeUnknownEffect(StoredValueKeySchema)

export class StoredValueRefused extends Data.TaggedError("StoredValueRefused")<{
  readonly reason: "attempt_ended" | "key_invalid"
  readonly message: string
}> {}

export type StoredValueLoad =
  | { readonly found: false }
  | { readonly found: true; readonly value: Schema.Json }

export type StoredValueRow = {
  readonly key: string
  readonly valueJson: string
  readonly attemptId: string
  readonly storedAt: string
}

export type StoredValuesApi = {
  readonly rows: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<StoredValueRow>, ExecutionCoreStoreError>
  readonly takeUp: (input: {
    readonly taskId: string
    readonly rows: ReadonlyArray<StoredValueRow>
  }) => Effect.Effect<void, ExecutionCoreStoreError | StoredValueRefused>
  readonly keys: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<string>, ExecutionCoreStoreError>
  readonly load: (input: {
    readonly taskId: string
    readonly key: string
  }) => Effect.Effect<StoredValueLoad, ExecutionCoreStoreError>
  readonly store: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly key: string
    readonly value: Schema.Json
  }) => Effect.Effect<void, ExecutionCoreStoreError | StoredValueRefused>
  readonly retire: (
    taskId: string,
  ) => Effect.Effect<void, ExecutionCoreStoreError>
}

export function makeStoredValues(
  database: SqliteGatewayDatabaseService,
): StoredValuesApi {
  const provided = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    effect.pipe(Effect.provideService(SqliteGatewayDatabase, database))

  const keys: StoredValuesApi["keys"] = (taskId) =>
    database.db
      .select({ key: executionStoredValues.key })
      .from(executionStoredValues)
      .where(eq(executionStoredValues.taskId, taskId))
      .orderBy(asc(executionStoredValues.key))
      .all()
      .pipe(
        Effect.map((rows) => rows.map((row) => row.key)),
        Effect.mapError(
          storeFailure("The Task's stored values are unreadable."),
        ),
      )

  const rows: StoredValuesApi["rows"] = (taskId) =>
    database.db
      .select({
        key: executionStoredValues.key,
        valueJson: executionStoredValues.valueJson,
        attemptId: executionStoredValues.attemptId,
        storedAt: executionStoredValues.storedAt,
      })
      .from(executionStoredValues)
      .where(eq(executionStoredValues.taskId, taskId))
      .orderBy(asc(executionStoredValues.key))
      .all()
      .pipe(
        Effect.mapError(
          storeFailure("The Task's stored values are unreadable."),
        ),
      )

  const takeUp: StoredValuesApi["takeUp"] = (input) =>
    Effect.gen(function* () {
      for (const row of input.rows) {
        yield* decodeKey(row.key).pipe(
          Effect.mapError(
            () =>
              new StoredValueRefused({
                reason: "key_invalid",
                message: `A stored value's key has no spaces or braces; ${JSON.stringify(row.key)} has.`,
              }),
          ),
        )
        yield* decodeValue(row.valueJson).pipe(
          Effect.mapError(storeFailure("A carried stored value is not JSON.")),
        )
      }
      const attemptNumber = (attemptId: string) =>
        database.db
          .select({ number: executionAttempts.number })
          .from(executionAttempts)
          .where(eq(executionAttempts.attemptId, attemptId))
          .get()
          .pipe(Effect.map((found) => found?.number))
      const keptHereIsNewer = (row: StoredValueRow) =>
        Effect.gen(function* () {
          const here = yield* database.db
            .select({
              attemptId: executionStoredValues.attemptId,
              storedAt: executionStoredValues.storedAt,
            })
            .from(executionStoredValues)
            .where(
              and(
                eq(executionStoredValues.taskId, input.taskId),
                eq(executionStoredValues.key, row.key),
              ),
            )
            .get()
          if (here === undefined || here.attemptId === row.attemptId)
            return false
          const ranHere = yield* attemptNumber(here.attemptId)
          const ranThere = yield* attemptNumber(row.attemptId)
          return ranHere !== undefined && ranThere !== undefined
            ? ranHere > ranThere
            : here.storedAt > row.storedAt
        })
      yield* provided(
        withSqliteTransaction(
          Effect.forEach(
            input.rows,
            (row) =>
              Effect.gen(function* () {
                if (yield* keptHereIsNewer(row)) return
                yield* database.db
                  .insert(executionStoredValues)
                  .values({ taskId: input.taskId, ...row })
                  .onConflictDoUpdate({
                    target: [
                      executionStoredValues.taskId,
                      executionStoredValues.key,
                    ],
                    set: {
                      valueJson: row.valueJson,
                      attemptId: row.attemptId,
                      storedAt: row.storedAt,
                    },
                  })
                  .run()
              }),
            { discard: true },
          ).pipe(
            Effect.mapError(
              storeFailure("The carried stored values could not be committed."),
            ),
          ),
          database,
        ),
      )
    })

  const load: StoredValuesApi["load"] = (input) =>
    Effect.gen(function* () {
      const row = yield* database.db
        .select({ valueJson: executionStoredValues.valueJson })
        .from(executionStoredValues)
        .where(
          and(
            eq(executionStoredValues.taskId, input.taskId),
            eq(executionStoredValues.key, input.key),
          ),
        )
        .get()
        .pipe(
          Effect.mapError(
            storeFailure("The Task's stored value is unreadable."),
          ),
        )
      if (row === undefined) return { found: false } as const
      const value = yield* decodeValue(row.valueJson).pipe(
        Effect.mapError(storeFailure("The Task's stored value is not JSON.")),
      )
      return { found: true, value } as const
    })

  const store: StoredValuesApi["store"] = (input) =>
    Effect.gen(function* () {
      const key = yield* decodeKey(input.key).pipe(
        Effect.mapError(
          () =>
            new StoredValueRefused({
              reason: "key_invalid",
              message: `A stored value's key has no spaces or braces; ${JSON.stringify(input.key)} has.`,
            }),
        ),
      )
      const valueJson = yield* encodeValue(input.value).pipe(
        Effect.mapError(storeFailure("The stored value is not JSON.")),
      )
      const at = yield* nowIso
      yield* provided(
        withSqliteTransaction(
          Effect.gen(function* () {
            const attempt = yield* readAttempt(input.attemptId)
            if (
              Option.isNone(attempt) ||
              attempt.value.taskId !== input.taskId ||
              !(yield* grantIsLive(input.attemptId))
            )
              return yield* new StoredValueRefused({
                reason: "attempt_ended",
                message: `Attempt ${input.attemptId} is not a live Attempt of Task ${input.taskId}, so it stores nothing.`,
              })
            yield* database.db
              .insert(executionStoredValues)
              .values({
                taskId: input.taskId,
                key,
                valueJson,
                attemptId: input.attemptId,
                storedAt: at,
              })
              .onConflictDoUpdate({
                target: [
                  executionStoredValues.taskId,
                  executionStoredValues.key,
                ],
                set: { valueJson, attemptId: input.attemptId, storedAt: at },
              })
              .run()
              .pipe(
                Effect.mapError(
                  storeFailure("The stored value could not be committed."),
                ),
              )
            return yield* Effect.void
          }),
          database,
        ),
      )
    })

  const retire: StoredValuesApi["retire"] = (taskId) =>
    database.db
      .delete(executionStoredValues)
      .where(eq(executionStoredValues.taskId, taskId))
      .run()
      .pipe(
        Effect.asVoid,
        Effect.mapError(
          storeFailure(
            "The retired Task's stored values could not be removed.",
          ),
        ),
      )

  return { rows, takeUp, keys, load, store, retire }
}
