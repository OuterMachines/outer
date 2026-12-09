import type { MutationOption } from "drizzle-orm/cache/core/cache"
import type { EffectCacheShape as EffectCacheContract } from "drizzle-orm/cache/core/cache-effect"
import type { QueryEffectHKTBase } from "drizzle-orm/effect-core/query-effect"
import { entityKind } from "drizzle-orm/entity"
import type { TypedQueryBuilder } from "drizzle-orm/query-builders/query-builder"
import type { AnyRelations, EmptyRelations } from "drizzle-orm/relations"
import { SelectionProxyHandler } from "drizzle-orm/selection-proxy"
import {
  type ColumnsSelection,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm/sql/sql"
import type { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core/dialect"
import { QueryBuilder } from "drizzle-orm/sqlite-core/query-builders/query-builder"
import type { SelectedFields } from "drizzle-orm/sqlite-core/query-builders/select.types"
import type { SQLiteTransactionConfig } from "drizzle-orm/sqlite-core/session"
import type { WithBuilder } from "drizzle-orm/sqlite-core/subquery"
import type { SQLiteTable } from "drizzle-orm/sqlite-core/table"
import type { SQLiteViewBase } from "drizzle-orm/sqlite-core/view-base"
import { WithSubquery } from "drizzle-orm/subquery"
import { Effect, Predicate } from "effect"
import type { SqlError } from "effect/sql/SqlError"
import { SQLiteEffectCountBuilder } from "./count.js"
import { SQLiteEffectDeleteBase } from "./delete.js"
import { SQLiteEffectInsertBuilder } from "./insert.js"
import { SQLiteEffectRelationalQueryBuilder } from "./query.js"
import { SQLiteEffectRaw } from "./raw.js"
import type { SQLiteEffectSelectBase } from "./select.js"
import { SQLiteEffectSelectBuilder } from "./select.js"
import type { SQLiteEffectSession, SQLiteEffectTransaction } from "./session.js"
import { SQLiteEffectUpdateBuilder } from "./update.js"

export class SQLiteEffectDatabase<
  TEffectHKT extends QueryEffectHKTBase,
  TRunResult,
  TRelations extends AnyRelations = EmptyRelations,
> {
  static readonly [entityKind]: string = "SQLiteEffectDatabase"

  declare readonly _: {
    readonly relations: TRelations
    readonly session: SQLiteEffectSession<TEffectHKT, TRunResult, TRelations>
  }

  query: {
    [K in keyof TRelations]: SQLiteEffectRelationalQueryBuilder<
      TRelations,
      TRelations[K],
      TEffectHKT
    >
  }

  constructor(
    /** @internal */
    readonly dialect: SQLiteAsyncDialect,
    /** @internal */
    readonly session: SQLiteEffectSession<TEffectHKT, TRunResult, TRelations>,
    relations: TRelations,
    readonly rowModeRQB?: boolean,
    readonly forbidJsonb?: boolean,
  ) {
    this._ = {
      relations,
      session,
    }

    // SAFETY: The loop below populates one relational builder for every key in the complete `relations` contract before the database instance escapes construction.
    this.query = {} as (typeof this)["query"]
    for (const [tableName, relation] of Object.entries(relations)) {
      // SAFETY: This widened query view has the same runtime key/value representation and is used only to populate the corresponding relation entry during construction.
      const queryRegistry = this.query as SQLiteEffectDatabase<
        TEffectHKT,
        TRunResult,
        AnyRelations
      >["query"]
      queryRegistry[tableName] = new SQLiteEffectRelationalQueryBuilder(
        relations,
        // SAFETY: Every relation entry names a relation in the same normalized map, and normalized relation configs always own a SQLite table.
        relations[relation.name]!.table as SQLiteTable,
        relation,
        dialect,
        session,
        rowModeRQB,
        forbidJsonb,
      )
    }

    this.$cache = {
      invalidate: (_params: MutationOption) => Effect.void,
    }
  }

  $with: WithBuilder = (alias: string, selection?: ColumnsSelection) => {
    const as = (
      qb:
        | TypedQueryBuilder<ColumnsSelection | undefined>
        | SQL
        | ((
            qb: QueryBuilder,
          ) => TypedQueryBuilder<ColumnsSelection | undefined> | SQL),
    ) => {
      if (typeof qb === "function") {
        qb = qb(new QueryBuilder(this.dialect))
      }

      return new Proxy(
        new WithSubquery(
          qb.getSQL(),
          selection ??
            (Predicate.hasProperty(qb, "getSelectedFields") &&
            Predicate.isFunction(qb.getSelectedFields)
              ? (qb.getSelectedFields() ?? {})
              : {}),
          alias,
          true,
        ),
        new SelectionProxyHandler({
          alias,
          sqlAliasedBehavior: "alias",
          sqlBehavior: "error",
        }),
      )
    }
    return { as }
  }

  $cache: { invalidate: EffectCacheContract["onMutate"] }

  $count(
    source: SQLiteTable | SQLiteViewBase | SQL | SQLWrapper,
    filters?: SQL,
  ) {
    return new SQLiteEffectCountBuilder({
      source,
      filters,
      session: this.session,
    })
  }

  with(...queries: WithSubquery[]) {
    const { session, dialect } = this

    function select(): SQLiteEffectSelectBuilder<
      undefined,
      TRunResult,
      TEffectHKT
    >
    function select<TSelection extends SelectedFields>(
      fields: TSelection,
    ): SQLiteEffectSelectBuilder<TSelection, TRunResult, TEffectHKT>
    function select(
      fields?: SelectedFields,
    ): SQLiteEffectSelectBuilder<
      SelectedFields | undefined,
      TRunResult,
      TEffectHKT
    > {
      return new SQLiteEffectSelectBuilder({
        fields: fields ?? undefined,
        session,
        dialect,
        withList: queries,
      })
    }

    function selectDistinct(): SQLiteEffectSelectBuilder<
      undefined,
      TRunResult,
      TEffectHKT
    >
    function selectDistinct<TSelection extends SelectedFields>(
      fields: TSelection,
    ): SQLiteEffectSelectBuilder<TSelection, TRunResult, TEffectHKT>
    function selectDistinct(
      fields?: SelectedFields,
    ): SQLiteEffectSelectBuilder<
      SelectedFields | undefined,
      TRunResult,
      TEffectHKT
    > {
      return new SQLiteEffectSelectBuilder({
        fields: fields ?? undefined,
        session,
        dialect,
        withList: queries,
        distinct: true,
      })
    }

    function update<TTable extends SQLiteTable>(
      table: TTable,
    ): SQLiteEffectUpdateBuilder<TTable, TRunResult, TEffectHKT> {
      return new SQLiteEffectUpdateBuilder(table, session, dialect, queries)
    }

    function insert<TTable extends SQLiteTable>(
      into: TTable,
    ): SQLiteEffectInsertBuilder<TTable, TRunResult, TEffectHKT> {
      return new SQLiteEffectInsertBuilder(into, session, dialect, queries)
    }

    function delete_<TTable extends SQLiteTable>(
      from: TTable,
    ): SQLiteEffectDeleteBase<
      TTable,
      TRunResult,
      undefined,
      false,
      never,
      TEffectHKT
    > {
      return new SQLiteEffectDeleteBase(from, session, dialect, queries)
    }

    return { select, selectDistinct, update, insert, delete: delete_ }
  }

  select(): SQLiteEffectSelectBuilder<undefined, TRunResult, TEffectHKT>
  select<TSelection extends SelectedFields>(
    fields: TSelection,
  ): SQLiteEffectSelectBuilder<TSelection, TRunResult, TEffectHKT>
  select(
    fields?: SelectedFields,
  ): SQLiteEffectSelectBuilder<
    SelectedFields | undefined,
    TRunResult,
    TEffectHKT
  > {
    return new SQLiteEffectSelectBuilder({
      fields: fields ?? undefined,
      session: this.session,
      dialect: this.dialect,
    })
  }

  selectDistinct(): SQLiteEffectSelectBuilder<undefined, TRunResult, TEffectHKT>
  selectDistinct<TSelection extends SelectedFields>(
    fields: TSelection,
  ): SQLiteEffectSelectBuilder<TSelection, TRunResult, TEffectHKT>
  selectDistinct(
    fields?: SelectedFields,
  ): SQLiteEffectSelectBuilder<
    SelectedFields | undefined,
    TRunResult,
    TEffectHKT
  > {
    return new SQLiteEffectSelectBuilder({
      fields: fields ?? undefined,
      session: this.session,
      dialect: this.dialect,
      distinct: true,
    })
  }

  update<TTable extends SQLiteTable>(
    table: TTable,
  ): SQLiteEffectUpdateBuilder<TTable, TRunResult, TEffectHKT> {
    return new SQLiteEffectUpdateBuilder(table, this.session, this.dialect)
  }

  insert<TTable extends SQLiteTable>(
    into: TTable,
  ): SQLiteEffectInsertBuilder<TTable, TRunResult, TEffectHKT> {
    return new SQLiteEffectInsertBuilder(into, this.session, this.dialect)
  }

  delete<TTable extends SQLiteTable>(
    from: TTable,
  ): SQLiteEffectDeleteBase<
    TTable,
    TRunResult,
    undefined,
    false,
    never,
    TEffectHKT
  > {
    return new SQLiteEffectDeleteBase(from, this.session, this.dialect)
  }

  private raw<TResult>(
    query: SQLWrapper | string,
    action: "all" | "get" | "run" | "values",
    execute: (
      query: SQL,
    ) => Effect.Effect<TResult, TEffectHKT["error"], TEffectHKT["context"]>,
  ): SQLiteEffectRaw<TResult, TEffectHKT> {
    const sequel = typeof query === "string" ? sql.raw(query) : query.getSQL()
    return new SQLiteEffectRaw(
      () => execute(sequel),
      () => sequel,
      action,
      this.dialect,
      (result) => result,
    )
  }

  run(query: SQLWrapper | string): SQLiteEffectRaw<TRunResult, TEffectHKT> {
    return this.raw(query, "run", (sequel) => this.session.run(sequel))
  }

  all<T = unknown>(
    query: SQLWrapper | string,
  ): SQLiteEffectRaw<T[], TEffectHKT> {
    return this.raw(query, "all", (sequel) => this.session.all(sequel))
  }

  get<T = unknown>(
    query: SQLWrapper | string,
  ): SQLiteEffectRaw<T | undefined, TEffectHKT> {
    return this.raw(query, "get", (sequel) => this.session.get(sequel))
  }

  values<T extends unknown[] = unknown[]>(
    query: SQLWrapper | string,
  ): SQLiteEffectRaw<T[], TEffectHKT> {
    return this.raw(query, "values", (sequel) => this.session.values(sequel))
  }

  transaction: <A, E, R>(
    transaction: (
      tx: SQLiteEffectTransaction<TEffectHKT, TRunResult, TRelations>,
    ) => Effect.Effect<A, E, R>,
    config?: SQLiteTransactionConfig,
  ) => Effect.Effect<A, E | SqlError, R> = (tx, config) =>
    this.session.transaction(tx, config)
}

export type SQLiteEffectWithReplicas<Q> = Q & { $primary: Q; $replicas: Q[] }

export const withReplicas = <
  TEffectHKT extends QueryEffectHKTBase,
  TRunResult,
  TRelations extends AnyRelations,
  Q extends SQLiteEffectDatabase<TEffectHKT, TRunResult, TRelations>,
>(
  primary: Q,
  replicas: [Q, ...Q[]],
  getReplica: (replicas: Q[]) => Q = () =>
    replicas[Math.floor(Math.random() * replicas.length)]!,
): SQLiteEffectWithReplicas<Q> => {
  const select: Q["select"] = (...args: []) =>
    getReplica(replicas).select(...args)
  const selectDistinct: Q["selectDistinct"] = (...args: []) =>
    getReplica(replicas).selectDistinct(...args)
  const $count: Q["$count"] = (...args: [any]) =>
    getReplica(replicas).$count(...args)
  const _with: Q["with"] = (...args: []) => getReplica(replicas).with(...args)
  // SAFETY: Both arities delegate unchanged to the selected replica's `$with`; the assertion preserves Q's overload set, which a rest-union implementation cannot express directly.
  const $with = ((...args: [string] | [string, ColumnsSelection]) =>
    args.length === 1
      ? getReplica(replicas).$with(args[0])
      : getReplica(replicas).$with(args[0], args[1])) as Q["$with"]

  const update: Q["update"] = (...args: [any]) => primary.update(...args)
  const insert: Q["insert"] = (...args: [any]) => primary.insert(...args)
  const $delete: Q["delete"] = (...args: [any]) => primary.delete(...args)
  const run: Q["run"] = (...args: [any]) => primary.run(...args)
  const all: Q["all"] = (...args: [any]) => primary.all(...args)
  const get: Q["get"] = (...args: [any]) => primary.get(...args)
  const values: Q["values"] = (...args: [any]) => primary.values(...args)
  const transaction: Q["transaction"] = (...args: [any]) =>
    primary.transaction(...args)

  return Object.defineProperty(
    Object.assign({}, primary, {
      update,
      insert,
      delete: $delete,
      run,
      all,
      get,
      values,
      transaction,
      $primary: primary,
      $replicas: replicas,
      select,
      selectDistinct,
      $count,
      $with,
      with: _with,
    }),
    "query",
    {
      get: () => getReplica(replicas).query,
      enumerable: true,
      configurable: true,
    },
  )
}

export type AnySQLiteEffectDatabase = SQLiteEffectDatabase<any, any, any>
export type AnySQLiteEffectSelectBase = SQLiteEffectSelectBase<
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any,
  any
>
