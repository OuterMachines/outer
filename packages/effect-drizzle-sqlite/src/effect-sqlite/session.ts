import type { EffectCacheShape as DrizzleEffectCache } from "drizzle-orm/cache/core/cache-effect"
import type { WithCacheConfig } from "drizzle-orm/cache/core/types"
import type { EffectDrizzleQueryError } from "drizzle-orm/effect-core/errors"
import type { EffectLoggerShape as DrizzleEffectLogger } from "drizzle-orm/effect-core/logger"
import type { QueryEffectHKTBase } from "drizzle-orm/effect-core/query-effect"
import { entityKind } from "drizzle-orm/entity"
import type {
  AnyRelations,
  RelationalQueryMapperConfig,
} from "drizzle-orm/relations"
import type { Query } from "drizzle-orm/sql/sql"
import type { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core/dialect"
import type { SelectedFieldsOrdered } from "drizzle-orm/sqlite-core/query-builders/select.types"
import type {
  PreparedQueryConfig,
  SQLiteExecuteMethod,
  SQLiteTransactionConfig,
} from "drizzle-orm/sqlite-core/session"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import type { SqlClient, TransactionConnection } from "effect/sql/SqlClient"
import type { Connection } from "effect/sql/SqlConnection"
import { SqlError, UnknownError } from "effect/sql/SqlError"
import {
  SQLiteEffectPreparedQuery,
  SQLiteEffectSession,
  SQLiteEffectTransaction,
} from "../sqlite-core/effect/session.js"

export interface EffectSQLiteQueryEffectHKT extends QueryEffectHKTBase {
  readonly error: EffectDrizzleQueryError
  readonly context: never
}

export type EffectSQLiteRunResult = readonly never[]

type DrizzleQueryParameters = Query["params"]

type TransactionToken = {
  readonly client: SqlClient
  readonly semaphore: Semaphore.Semaphore
  closed: boolean
}

const openTransactions = new WeakSet<TransactionToken>()
type TransactionMarker = TransactionConnection.Service

const transactionOfMarker = new WeakMap<TransactionMarker, TransactionToken>()

const VALID_BEGIN_BEHAVIORS = new Set(["deferred", "immediate", "exclusive"])

function transactionEndedError(): SqlError {
  return new SqlError({
    reason: new UnknownError({
      cause: new Error("SQLite transaction has already ended"),
      message: "SQLite transaction has already ended",
    }),
  })
}

function isNoActiveTransactionError(error: SqlError): boolean {
  const text = `${error.message} ${String(error.cause ?? "")}`.toLowerCase()
  return (
    text.includes("no transaction is active") ||
    text.includes("no such savepoint") ||
    text.includes("has already ended")
  )
}

function beginningAtFirstStatement(
  connection: Connection,
  begin: Effect.Effect<void, SqlError>,
) {
  let begun = false
  let closed = false
  const once = Semaphore.makeUnsafe(1)
  const opened: Effect.Effect<void, SqlError> = Effect.suspend(() => {
    if (closed) return Effect.fail(transactionEndedError())
    if (begun) return Effect.void
    return once.withPermits(1)(
      Effect.suspend(() => {
        if (closed) return Effect.fail(transactionEndedError())
        if (begun) return Effect.void
        return Effect.uninterruptible(
          Effect.tap(
            begin,
            Effect.sync(() => {
              begun = true
            }),
          ),
        )
      }),
    )
  })
  const guardClosed = <A>(effect: Effect.Effect<A, SqlError>) =>
    Effect.suspend(() =>
      closed
        ? Effect.fail(transactionEndedError())
        : Effect.andThen(opened, effect),
    )
  const opening: Connection = {
    execute: (sql, params, transformRows) =>
      guardClosed(connection.execute(sql, params, transformRows)),
    executeRaw: (sql, params) =>
      guardClosed(connection.executeRaw(sql, params)),
    executeStream: (sql, params, transformRows) =>
      Stream.unwrap(
        guardClosed(
          Effect.succeed(connection.executeStream(sql, params, transformRows)),
        ),
      ),
    executeValues: (sql, params) =>
      guardClosed(connection.executeValues(sql, params)),
    executeValuesUnprepared: (sql, params) =>
      guardClosed(connection.executeValuesUnprepared(sql, params)),
    executeUnprepared: (sql, params, transformRows) =>
      guardClosed(connection.executeUnprepared(sql, params, transformRows)),
  }
  return {
    connection: opening,
    begun: () => begun,
    close: () => {
      closed = true
    },
  }
}

function openTransactionOf(client: SqlClient, marker: TransactionMarker) {
  const token = transactionOfMarker.get(marker)
  return token !== undefined &&
    token.client === client &&
    !token.closed &&
    openTransactions.has(token)
    ? token
    : undefined
}
type DrizzleCustomResultMapper = NonNullable<
  Parameters<
    SQLiteEffectSession<
      EffectSQLiteQueryEffectHKT,
      EffectSQLiteRunResult,
      AnyRelations
    >["prepareQuery"]
  >[3]
>
type DrizzleRelationalResultMapper = Parameters<
  SQLiteEffectSession<
    EffectSQLiteQueryEffectHKT,
    EffectSQLiteRunResult,
    AnyRelations
  >["prepareRelationalQuery"]
>[3]

export interface EffectSQLiteSessionOptions {
  logger: DrizzleEffectLogger
  cache: DrizzleEffectCache
  useJitMappers?: boolean
}

export class EffectSQLiteSession<
  TRelations extends AnyRelations,
> extends SQLiteEffectSession<
  EffectSQLiteQueryEffectHKT,
  EffectSQLiteRunResult,
  TRelations
> {
  static override readonly [entityKind]: string = "EffectSQLiteSession"

  constructor(
    private client: SqlClient,
    dialect: SQLiteAsyncDialect,
    protected relations: TRelations,
    private options: EffectSQLiteSessionOptions,
  ) {
    super(dialect)
  }

  override prepareQuery<T extends PreparedQueryConfig = PreparedQueryConfig>(
    query: Query,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    customResultMapper?: DrizzleCustomResultMapper,
    queryMetadata?: {
      type: "select" | "update" | "delete" | "insert"
      tables: string[]
    },
    cacheConfig?: WithCacheConfig,
  ): SQLiteEffectPreparedQuery<T, EffectSQLiteQueryEffectHKT> {
    return new SQLiteEffectPreparedQuery<T, EffectSQLiteQueryEffectHKT>(
      (params, method) => this.execute(query, params, method),
      query,
      this.options.logger,
      this.options.cache,
      queryMetadata,
      cacheConfig,
      fields,
      executeMethod,
      this.options.useJitMappers,
      customResultMapper,
      undefined,
      undefined,
      this.isInTransaction(),
    )
  }

  override prepareRelationalQuery<
    T extends PreparedQueryConfig = PreparedQueryConfig,
  >(
    query: Query,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    customResultMapper: DrizzleRelationalResultMapper,
    config: RelationalQueryMapperConfig,
  ): SQLiteEffectPreparedQuery<T, EffectSQLiteQueryEffectHKT, true> {
    return new SQLiteEffectPreparedQuery<T, EffectSQLiteQueryEffectHKT, true>(
      (params, method) => this.execute(query, params, method),
      query,
      this.options.logger,
      this.options.cache,
      undefined,
      undefined,
      fields,
      executeMethod,
      this.options.useJitMappers,
      customResultMapper,
      true,
      config,
      this.isInTransaction(),
    )
  }

  private execute(
    query: Query,
    params: DrizzleQueryParameters,
    method: SQLiteExecuteMethod | "values",
  ) {
    const statement = this.client.unsafe(query.sql, params)
    if (method === "values") return statement.values
    if (method === "get")
      return statement.withoutTransform.pipe(Effect.map((rows) => rows[0]))
    return statement.withoutTransform
  }

  private isInTransaction() {
    return Effect.serviceOption(this.client.transactionService).pipe(
      Effect.map(
        (option) =>
          option._tag === "Some" &&
          openTransactionOf(this.client, option.value) !== undefined,
      ),
    )
  }

  private executeTransactionStatement(
    connection: Effect.Success<SqlClient["reserve"]>,
    query: string,
  ) {
    return connection
      .executeUnprepared(query, [], undefined)
      .pipe(Effect.asVoid)
  }

  private withTransaction<A, E, R>(
    effect: Effect.Effect<A, E, R>,
    config: SQLiteTransactionConfig | undefined,
  ) {
    const behavior = config?.behavior ?? "deferred"
    if (!VALID_BEGIN_BEHAVIORS.has(behavior)) {
      return Effect.fail(
        new SqlError({
          reason: new UnknownError({
            cause: new Error(
              `Invalid SQLite transaction behavior: ${behavior}`,
            ),
            message: `Invalid SQLite transaction behavior: ${behavior}`,
          }),
        }),
      )
    }
    return Effect.uninterruptibleMask((restore) =>
      Effect.withFiber<A, E | SqlError, R>((fiber) => {
        const services = fiber.context
        const client = this.client
        const carried = Context.getOption(services, client.transactionService)
        let joined: TransactionToken | undefined
        let connectionOption: Option.Option<TransactionMarker> = Option.none()
        if (carried._tag === "Some") {
          const existing = transactionOfMarker.get(carried.value)
          if (existing !== undefined) {
            if (
              existing.client === client &&
              !existing.closed &&
              openTransactions.has(existing)
            ) {
              joined = existing
              connectionOption = carried
            }
          } else {
            // Nested inside an active SqlClient.withTransaction; reuse its connection instead of deadlocking.
            const externalToken: TransactionToken = {
              client,
              semaphore: Semaphore.makeUnsafe(1),
              closed: false,
            }
            transactionOfMarker.set(carried.value, externalToken)
            openTransactions.add(externalToken)
            joined = externalToken
            connectionOption = carried
          }
        }
        const connection: Effect.Effect<
          readonly [
            Scope.Closeable | undefined,
            Effect.Success<SqlClient["reserve"]>,
          ],
          SqlError
        > =
          connectionOption._tag === "Some"
            ? Effect.succeed([undefined, connectionOption.value[0]] as const)
            : Scope.make().pipe(
                Effect.flatMap((scope) =>
                  restore(Scope.provide(this.client.reserve, scope)).pipe(
                    Effect.map((conn) => [scope, conn] as const),
                    Effect.onError((cause) =>
                      Scope.close(scope, Exit.failCause(cause)),
                    ),
                  ),
                ),
              )
        const id =
          connectionOption._tag === "Some" ? connectionOption.value[1] + 1 : 0

        return connection.pipe(
          Effect.flatMap(([scope, conn]) => {
            const root =
              id === 0
                ? beginningAtFirstStatement(
                    conn,
                    this.executeTransactionStatement(conn, `begin ${behavior}`),
                  )
                : undefined
            const begun = () => root === undefined || root.begun()
            const token: TransactionToken = joined ?? {
              client,
              semaphore: Semaphore.makeUnsafe(1),
              closed: false,
            }
            const runTransactionBody = (
              root === undefined
                ? Effect.suspend(() =>
                    token.closed
                      ? Effect.fail(transactionEndedError())
                      : this.executeTransactionStatement(
                          conn,
                          `savepoint effect_sql_${id}`,
                        ),
                  )
                : Effect.void
            ).pipe(
              Effect.flatMap(() => {
                const marker = [root?.connection ?? conn, id] as const
                transactionOfMarker.set(marker, token)
                if (joined === undefined) openTransactions.add(token)
                const ended = Effect.sync(() => {
                  if (joined === undefined) {
                    token.closed = true
                    openTransactions.delete(token)
                    root?.close()
                  }
                })
                return Effect.provideService(
                  restore(effect),
                  client.transactionService,
                  marker,
                ).pipe(
                  Effect.exit,
                  Effect.flatMap((exit) => {
                    const safeRollback = (
                      stmt: Effect.Effect<void, SqlError>,
                    ) =>
                      stmt.pipe(
                        Effect.catch((rollbackErr) =>
                          isNoActiveTransactionError(rollbackErr)
                            ? Effect.void
                            : Effect.void,
                        ),
                      )
                    const finalize =
                      !begun() || token.closed
                        ? Effect.void
                        : Exit.isSuccess(exit)
                          ? id === 0
                            ? this.executeTransactionStatement(
                                conn,
                                "commit",
                              ).pipe(
                                // SQLite keeps the transaction open after deferred constraint commit failures.
                                Effect.catch((error) =>
                                  this.executeTransactionStatement(
                                    conn,
                                    "rollback",
                                  ).pipe(
                                    Effect.catch((rollbackErr) =>
                                      isNoActiveTransactionError(rollbackErr)
                                        ? Effect.void
                                        : Effect.failCause(
                                            Cause.combine(
                                              Cause.fail(error),
                                              Cause.die(rollbackErr),
                                            ),
                                          ),
                                    ),
                                    Effect.andThen(Effect.fail(error)),
                                  ),
                                ),
                              )
                            : this.executeTransactionStatement(
                                conn,
                                `release savepoint effect_sql_${id}`,
                              )
                          : id === 0
                            ? safeRollback(
                                this.executeTransactionStatement(
                                  conn,
                                  "rollback",
                                ),
                              )
                            : safeRollback(
                                this.executeTransactionStatement(
                                  conn,
                                  `rollback to savepoint effect_sql_${id}`,
                                ).pipe(
                                  Effect.andThen(
                                    this.executeTransactionStatement(
                                      conn,
                                      `release savepoint effect_sql_${id}`,
                                    ),
                                  ),
                                ),
                              )

                    return finalize.pipe(
                      Effect.ensuring(ended),
                      Effect.flatMap(() => exit),
                    )
                  }),
                )
              }),
            )

            const transaction =
              id > 0
                ? restore(
                    token.semaphore.withPermits(1)(
                      Effect.uninterruptible(runTransactionBody),
                    ),
                  )
                : runTransactionBody

            return scope === undefined
              ? transaction
              : transaction.pipe(
                  Effect.onExit((exit) => Scope.close(scope, exit)),
                )
          }),
        )
      }),
    )
  }

  override transaction<A, E, R>(
    transaction: (
      tx: EffectSQLiteTransaction<TRelations>,
    ) => Effect.Effect<A, E, R>,
    config?: SQLiteTransactionConfig,
  ): Effect.Effect<A, E | SqlError, R> {
    const { dialect, relations } = this

    return this.withTransaction(
      Effect.gen({ self: this }, function* () {
        const tx = new EffectSQLiteTransaction<TRelations>(
          dialect,
          this,
          relations,
        )

        return yield* transaction(tx)
      }),
      config,
    )
  }
}

export class EffectSQLiteTransaction<
  TRelations extends AnyRelations,
> extends SQLiteEffectTransaction<
  EffectSQLiteQueryEffectHKT,
  EffectSQLiteRunResult,
  TRelations
> {
  static override readonly [entityKind]: string = "EffectSQLiteTransaction"

  override transaction: <A, E, R>(
    transaction: (
      tx: SQLiteEffectTransaction<
        EffectSQLiteQueryEffectHKT,
        EffectSQLiteRunResult,
        TRelations
      >,
    ) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, SqlError | E, R> = (tx) => this.session.transaction(tx)
}
