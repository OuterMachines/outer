import { NoopCache, strategyFor } from "drizzle-orm/cache/core/cache"
import type { EffectCacheShape as EffectQueryCache } from "drizzle-orm/cache/core/cache-effect"
import type { WithCacheConfig } from "drizzle-orm/cache/core/types"
import type { Column } from "drizzle-orm/column"
import {
  EffectDrizzleQueryError,
  EffectTransactionRollbackError,
} from "drizzle-orm/effect-core/errors"
import type { EffectLoggerShape as EffectQueryLogger } from "drizzle-orm/effect-core/logger"
import type {
  QueryEffectHKTBase,
  QueryEffectKind,
} from "drizzle-orm/effect-core/query-effect"
import { entityKind, is } from "drizzle-orm/entity"
import type {
  AnyRelations,
  EmptyRelations,
  RelationalQueryMapperConfig,
  RelationalRowsMapper,
} from "drizzle-orm/relations"
import { makeJitRqbMapper } from "drizzle-orm/relations"
import type { PreparedQuery } from "drizzle-orm/session"
import { fillPlaceholders, type Query, type SQL } from "drizzle-orm/sql/sql"
import type { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core/dialect"
import type { SelectedFieldsOrdered } from "drizzle-orm/sqlite-core/query-builders/select.types"
import type {
  PreparedQueryConfig,
  SQLiteExecuteMethod,
  SQLiteTransactionConfig,
} from "drizzle-orm/sqlite-core/session"
import {
  assertUnreachable,
  makeJitQueryMapper,
  type RowsMapper,
} from "drizzle-orm/utils"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { SqlError } from "effect/sql/SqlError"
import { mapResultRow } from "../../internal/drizzle-utils.js"
import { SQLiteEffectDatabase } from "./db.js"

type SQLiteEffectExecuteMethod = SQLiteExecuteMethod | "values"

type DriverValue = ReturnType<Column["mapFromDriverValue"]>
type DriverResult = PreparedQueryConfig["execute"]
type DriverFailure = SqlError
type DriverRow = ReturnType<typeof fillPlaceholders>
type DriverRows = Parameters<RowsMapper<DriverResult>>[0]
type RelationalDriverRows = Parameters<RelationalRowsMapper<DriverResult>>[0]
type RelationalDriverRow = RelationalDriverRows[number]
type PlaceholderValues = Parameters<typeof fillPlaceholders>[1]
type ColumnValueMapper = (value: DriverValue) => DriverValue
type ResultMapper<TRows> = {
  bivarianceHack(rows: TRows, mapColumnValue?: ColumnValueMapper): DriverResult
}["bivarianceHack"]

const DrizzleBoundaryValueSchema = Schema.Unknown
type DrizzleBoundaryValue = Schema.Schema.Type<
  typeof DrizzleBoundaryValueSchema
>

const bridgeDrizzleContract = <TTarget>(
  value: DrizzleBoundaryValue,
): TTarget => {
  // SAFETY: Drizzle selects each target type from the same prepared-query
  // configuration that produced the runtime value; this helper only restores
  // that erased generic relationship at the upstream adapter boundary.
  return value as TTarget
}

const isDefined = <A>(value: A | undefined): value is A => value !== undefined

export class SQLiteEffectPreparedQuery<
  T extends PreparedQueryConfig,
  TEffectHKT extends QueryEffectHKTBase = QueryEffectHKTBase,
  TIsRqbV2 extends boolean = false,
> implements PreparedQuery {
  static readonly [entityKind]: string = "SQLiteEffectPreparedQuery"

  /** @internal */
  joinsNotNullableMap?: Record<string, boolean>
  private jitMapper?: RowsMapper<any> | RelationalRowsMapper
  private cacheConfig: WithCacheConfig | undefined
  private effectExecuteMethod: SQLiteExecuteMethod
  private cacheIsNoop: boolean

  constructor(
    private executor: (
      params: DriverRow,
      executeMethod: SQLiteEffectExecuteMethod,
    ) => Effect.Effect<DriverResult, DriverFailure>,
    protected query: Query,
    private logger: EffectQueryLogger,
    private cache: EffectQueryCache,
    private queryMetadata:
      | {
          type: "select" | "update" | "delete" | "insert"
          tables: string[]
        }
      | undefined,
    cacheConfig: WithCacheConfig | undefined,
    private fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    private useJitMappers: boolean | undefined,
    private customResultMapper?: ResultMapper<
      TIsRqbV2 extends true ? RelationalDriverRow[] : DriverRows
    >,
    private isRqbV2Query?: TIsRqbV2,
    private rqbConfig?: RelationalQueryMapperConfig,
    private isInTransaction: Effect.Effect<boolean> = Effect.succeed(false),
  ) {
    this.effectExecuteMethod = executeMethod
    this.cacheIsNoop = is(cache.cache, NoopCache)
    this.cacheConfig =
      cache.strategy() === "all" && cacheConfig === undefined
        ? { enabled: true, autoInvalidate: true }
        : cacheConfig
    if (!this.cacheConfig?.enabled) {
      this.cacheConfig = undefined
    }
  }

  run(
    placeholderValues?: PlaceholderValues,
  ): QueryEffectKind<TEffectHKT, T["run"]>
  run(
    placeholderValues?: PlaceholderValues,
  ): QueryEffectKind<TEffectHKT, T["run"]> {
    return this.executeWithCache<T["run"]>(placeholderValues, "run")
  }

  all(
    placeholderValues?: PlaceholderValues,
  ): QueryEffectKind<TEffectHKT, T["all"]>
  all(
    placeholderValues?: PlaceholderValues,
  ): QueryEffectKind<TEffectHKT, T["all"]> {
    if (this.isRqbV2Query) return this.allRqbV2(placeholderValues)

    if (!this.fields && !this.customResultMapper) {
      return this.executeWithCache<T["all"]>(placeholderValues, "all")
    }

    return this.executeWithCache<T["values"], T["all"]>(
      placeholderValues,
      "values",
      (rows) => bridgeDrizzleContract(this.mapAllResult(rows)),
    )
  }

  get(
    placeholderValues?: PlaceholderValues,
  ): QueryEffectKind<TEffectHKT, T["get"]>
  get(
    placeholderValues?: PlaceholderValues,
  ): QueryEffectKind<TEffectHKT, T["get"]> {
    if (this.isRqbV2Query) return this.getRqbV2(placeholderValues)

    if (!this.fields && !this.customResultMapper) {
      return this.executeWithCache<T["get"]>(placeholderValues, "get")
    }

    return this.executeWithCache<T["values"], T["get"]>(
      placeholderValues,
      "values",
      (rows) => bridgeDrizzleContract(this.mapGetResult(rows)),
    )
  }

  values(
    placeholderValues?: PlaceholderValues,
  ): QueryEffectKind<TEffectHKT, T["values"]>
  values(
    placeholderValues?: PlaceholderValues,
  ): QueryEffectKind<TEffectHKT, T["values"]> {
    return this.executeWithCache<T["values"]>(placeholderValues, "values")
  }

  execute(
    placeholderValues?: PlaceholderValues,
  ): QueryEffectKind<TEffectHKT, T["execute"]>
  execute(
    placeholderValues?: PlaceholderValues,
  ): QueryEffectKind<TEffectHKT, T["execute"]> {
    return bridgeDrizzleContract(
      this[this.effectExecuteMethod](placeholderValues),
    )
  }

  mapRunResult(result: DriverResult, _isFromBatch?: boolean): DriverResult {
    return result
  }

  mapAllResult(rows: DriverResult, isFromBatch?: boolean): DriverResult {
    if (isFromBatch) {
      rows = Array.isArray(rows) ? rows : []
    }

    if (!this.fields && !this.customResultMapper) {
      return rows
    }

    if (this.isRqbV2Query) {
      const relationalRows = bridgeDrizzleContract<RelationalDriverRow[]>(rows)
      if (this.useJitMappers) {
        const mapper =
          bridgeDrizzleContract<RelationalRowsMapper<T["all"]> | undefined>(
            this.jitMapper,
          ) ??
          makeJitRqbMapper(
            bridgeDrizzleContract<RelationalQueryMapperConfig>(this.rqbConfig),
          )
        this.jitMapper = mapper
        return bridgeDrizzleContract<ResultMapper<RelationalDriverRow[]>>(
          mapper,
        )(relationalRows)
      }

      return bridgeDrizzleContract<ResultMapper<RelationalDriverRow[]>>(
        this.customResultMapper,
      )(relationalRows)
    }

    if (this.customResultMapper) {
      return this.customResultMapper(bridgeDrizzleContract<DriverRows>(rows))
    }

    const fields = bridgeDrizzleContract<SelectedFieldsOrdered>(this.fields)
    const driverRows = bridgeDrizzleContract<DriverRows>(rows)
    if (this.useJitMappers) {
      const mapper: RowsMapper<T["all"]> =
        bridgeDrizzleContract(this.jitMapper) ??
        makeJitQueryMapper(fields, this.joinsNotNullableMap)
      this.jitMapper = mapper
      return mapper(driverRows)
    }

    return driverRows.map((row) =>
      mapResultRow(fields, row, this.joinsNotNullableMap),
    )
  }

  mapGetResult(rows: DriverResult, isFromBatch?: boolean): DriverResult {
    if (isFromBatch) {
      rows = Array.isArray(rows) ? rows : []
    }

    if (!this.fields && !this.customResultMapper) {
      return Array.isArray(rows) ? rows[0] : rows
    }

    const row = Array.isArray(rows) ? rows[0] : rows
    if (!row) return undefined

    if (this.isRqbV2Query) {
      const relationalRow = bridgeDrizzleContract<RelationalDriverRow>(row)
      if (this.useJitMappers) {
        const mapper =
          bridgeDrizzleContract<RelationalRowsMapper<T["get"][]> | undefined>(
            this.jitMapper,
          ) ??
          makeJitRqbMapper<T["get"][]>(
            bridgeDrizzleContract<RelationalQueryMapperConfig>(this.rqbConfig),
          )
        this.jitMapper = mapper
        return bridgeDrizzleContract<ResultMapper<RelationalDriverRow[]>>(
          mapper,
        )([relationalRow])
      }

      return bridgeDrizzleContract<ResultMapper<RelationalDriverRow[]>>(
        this.customResultMapper,
      )([relationalRow])
    }

    if (this.customResultMapper) {
      return this.customResultMapper([bridgeDrizzleContract<DriverRow>(row)])
    }

    const fields = bridgeDrizzleContract<SelectedFieldsOrdered>(this.fields)
    const driverRow = bridgeDrizzleContract<DriverRow>(row)
    if (this.useJitMappers) {
      const mapper: RowsMapper<T["get"][]> =
        bridgeDrizzleContract(this.jitMapper) ??
        makeJitQueryMapper(fields, this.joinsNotNullableMap)
      this.jitMapper = mapper
      return mapper([driverRow])[0]
    }

    return mapResultRow(fields, driverRow, this.joinsNotNullableMap)
  }

  private allRqbV2(placeholderValues?: PlaceholderValues) {
    return this.executeWithCache<DriverValue[], T["all"]>(
      placeholderValues,
      "all",
      (rows) => bridgeDrizzleContract(this.mapAllResult(rows)),
    )
  }

  private getRqbV2(placeholderValues?: PlaceholderValues) {
    return this.executeWithCache<DriverResult, T["get"] | undefined>(
      placeholderValues,
      "get",
      (row) =>
        row === undefined
          ? undefined
          : bridgeDrizzleContract(this.mapGetResult(row)),
    )
  }

  private executeWithCache<A, B = A>(
    placeholderValues: PlaceholderValues | undefined,
    executeMethod: SQLiteEffectExecuteMethod,
    mapResult?: (result: A) => B,
  ) {
    return Effect.suspend(() => {
      const params = fillPlaceholders(
        this.query.params,
        placeholderValues ?? {},
      )
      return Effect.flatMap(this.logger.logQuery(this.query.sql, params), () =>
        this.queryWithCache(
          this.query.sql,
          params,
          Effect.suspend(() =>
            bridgeDrizzleContract<Effect.Effect<A, DriverFailure>>(
              this.executor(params, executeMethod),
            ),
          ),
          mapResult,
        ),
      )
    })
  }

  private mapCachedResult<A, B>(
    result: A,
    mapResult: ((result: A) => B) | undefined,
  ) {
    if (!mapResult) {
      return Effect.succeed(bridgeDrizzleContract<B>(result))
    }
    return Effect.try({
      try: () => mapResult(result),
      catch: (cause) => cause,
    })
  }

  private queryWithCache<A, E, R, B = A>(
    queryString: string,
    params: DriverRow,
    query: Effect.Effect<A, E, R>,
    mapResult?: (result: A) => B,
  ) {
    const asQueryError = (cause: unknown) =>
      Effect.fail(
        new EffectDrizzleQueryError({
          query: queryString,
          params,
          cause: Cause.fail(cause),
        }),
      )
    if (this.cacheIsNoop)
      return query.pipe(
        Effect.flatMap((result) => this.mapCachedResult(result, mapResult)),
        Effect.catch(asQueryError),
      )
    return Effect.gen({ self: this }, function* () {
      if (
        this.queryMetadata?.type === "select" &&
        this.cacheConfig?.enabled &&
        (yield* this.isInTransaction)
      ) {
        return yield* this.mapCachedResult(yield* query, mapResult)
      }

      const cacheStrat: Awaited<ReturnType<typeof strategyFor>> = !is(
        this.cache.cache,
        NoopCache,
      )
        ? yield* Effect.tryPromise(() =>
            strategyFor(
              queryString,
              params,
              this.queryMetadata,
              this.cacheConfig,
            ),
          )
        : { type: "skip" as const }

      if (cacheStrat.type === "skip") {
        return yield* this.mapCachedResult(yield* query, mapResult)
      }

      if (cacheStrat.type === "invalidate") {
        const result = yield* query
        yield* this.cache.onMutate({ tables: cacheStrat.tables })
        return yield* this.mapCachedResult(result, mapResult)
      }

      if (cacheStrat.type === "try") {
        if (yield* this.isInTransaction) {
          return yield* this.mapCachedResult(yield* query, mapResult)
        }

        const { tables, key, isTag, autoInvalidate, config } = cacheStrat
        const fromCache: DriverValue[] | undefined = yield* this.cache.get(
          key,
          tables,
          isTag,
          autoInvalidate,
        )

        if (isDefined(fromCache)) {
          return yield* this.mapCachedResult(
            bridgeDrizzleContract<A>(fromCache),
            mapResult,
          )
        }

        const result = yield* query

        yield* this.cache.put(
          key,
          result,
          autoInvalidate ? tables : [],
          isTag,
          config,
        )

        return yield* this.mapCachedResult(result, mapResult)
      }

      return assertUnreachable(cacheStrat)
    }).pipe(Effect.catch(asQueryError))
  }

  getQuery(): Query {
    return this.query
  }

  mapResult(response: DriverResult, isFromBatch?: boolean) {
    switch (this.effectExecuteMethod) {
      case "run": {
        return this.mapRunResult(response, isFromBatch)
      }
      case "all": {
        return this.mapAllResult(response, isFromBatch)
      }
      case "get": {
        return this.mapGetResult(response, isFromBatch)
      }
    }
    return this.effectExecuteMethod satisfies never
  }
}

export abstract class SQLiteEffectSession<
  TEffectHKT extends QueryEffectHKTBase = QueryEffectHKTBase,
  TRunResult = unknown,
  TRelations extends AnyRelations = EmptyRelations,
> {
  static readonly [entityKind]: string = "SQLiteEffectSession"

  constructor(readonly dialect: SQLiteAsyncDialect) {}

  abstract prepareQuery<T extends PreparedQueryConfig = PreparedQueryConfig>(
    query: Query,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    customResultMapper?: ResultMapper<DriverRows>,
    queryMetadata?: {
      type: "select" | "update" | "delete" | "insert"
      tables: string[]
    },
    cacheConfig?: WithCacheConfig,
  ): SQLiteEffectPreparedQuery<T, TEffectHKT>

  prepareOneTimeQuery<T extends PreparedQueryConfig = PreparedQueryConfig>(
    query: Query,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    customResultMapper?: ResultMapper<DriverRows>,
    queryMetadata?: {
      type: "select" | "update" | "delete" | "insert"
      tables: string[]
    },
    cacheConfig?: WithCacheConfig,
  ): SQLiteEffectPreparedQuery<T, TEffectHKT> {
    return this.prepareQuery(
      query,
      fields,
      executeMethod,
      customResultMapper,
      queryMetadata,
      cacheConfig,
    )
  }

  abstract prepareRelationalQuery<
    T extends PreparedQueryConfig = PreparedQueryConfig,
  >(
    query: Query,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    customResultMapper: ResultMapper<RelationalDriverRow[]>,
    config: RelationalQueryMapperConfig,
  ): SQLiteEffectPreparedQuery<T, TEffectHKT, true>

  prepareOneTimeRelationalQuery<
    T extends PreparedQueryConfig = PreparedQueryConfig,
  >(
    query: Query,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    customResultMapper: ResultMapper<RelationalDriverRow[]>,
    config: RelationalQueryMapperConfig,
  ): SQLiteEffectPreparedQuery<T, TEffectHKT, true> {
    return this.prepareRelationalQuery(
      query,
      fields,
      executeMethod,
      customResultMapper,
      config,
    )
  }

  run(query: SQL): QueryEffectKind<TEffectHKT, TRunResult>
  run(query: SQL): any {
    return this.prepareQuery<
      PreparedQueryConfig & { run: TRunResult; execute: TRunResult }
    >(this.dialect.sqlToQuery(query), undefined, "run").run()
  }

  all<T = unknown>(query: SQL): QueryEffectKind<TEffectHKT, T[]>
  all<T = unknown>(query: SQL): any {
    return this.prepareQuery<PreparedQueryConfig & { all: T[]; execute: T[] }>(
      this.dialect.sqlToQuery(query),
      undefined,
      "all",
    ).all()
  }

  get<T = unknown>(query: SQL): QueryEffectKind<TEffectHKT, T | undefined>
  get<T = unknown>(query: SQL): any {
    return this.prepareQuery<
      PreparedQueryConfig & { get: T | undefined; execute: T | undefined }
    >(this.dialect.sqlToQuery(query), undefined, "get").get()
  }

  values<T extends unknown[] = unknown[]>(
    query: SQL,
  ): QueryEffectKind<TEffectHKT, T[]>
  values<T extends unknown[] = unknown[]>(query: SQL): any {
    return this.prepareQuery<
      PreparedQueryConfig & { values: T[]; execute: T[] }
    >(this.dialect.sqlToQuery(query), undefined, "all").values()
  }

  count(query: SQL): QueryEffectKind<TEffectHKT, number>
  count(query: SQL): any {
    return this.values<[number]>(query).pipe(
      Effect.map((result) => result[0]?.[0] ?? 0),
    )
  }

  abstract transaction<A, E, R>(
    transaction: (
      tx: SQLiteEffectTransaction<TEffectHKT, TRunResult, TRelations>,
    ) => Effect.Effect<A, E, R>,
    config?: SQLiteTransactionConfig,
  ): Effect.Effect<A, E | SqlError, R>
}

export abstract class SQLiteEffectTransaction<
  TEffectHKT extends QueryEffectHKTBase,
  TRunResult,
  TRelations extends AnyRelations = EmptyRelations,
> extends SQLiteEffectDatabase<TEffectHKT, TRunResult, TRelations> {
  static override readonly [entityKind]: string = "SQLiteEffectTransaction"

  protected relations: TRelations

  constructor(
    dialect: SQLiteAsyncDialect,
    session: SQLiteEffectSession<TEffectHKT, TRunResult, TRelations>,
    relations: TRelations,
  ) {
    super(dialect, session, relations)
    this.relations = relations
  }

  rollback() {
    return new EffectTransactionRollbackError()
  }
}
