import type { CacheConfig } from "drizzle-orm/cache/core/types"
import {
  applyEffectWrapper,
  type QueryEffectHKTBase,
} from "drizzle-orm/effect-core/query-effect"
import { entityKind, is } from "drizzle-orm/entity"
import type {
  BuildSubquerySelection,
  GetSelectTableName,
  GetSelectTableSelection,
  JoinNullability,
  SelectMode,
  SelectResult,
} from "drizzle-orm/query-builders/select.types"
import type { ColumnsSelection, SQLWrapper } from "drizzle-orm/sql/sql"
import { SQL, sql } from "drizzle-orm/sql/sql"
import type { SQLiteDialect } from "drizzle-orm/sqlite-core/dialect"
import { SQLiteSelectQueryBuilderBase } from "drizzle-orm/sqlite-core/query-builders/select"
import type {
  CreateSQLiteSelectFromBuilderMode,
  SelectedFields,
  SelectedFieldsOrdered,
  SQLiteSelectConfig,
  SQLiteSelectHKTBase,
} from "drizzle-orm/sqlite-core/query-builders/select.types"
import { SQLiteTable } from "drizzle-orm/sqlite-core/table"
import { SQLiteViewBase } from "drizzle-orm/sqlite-core/view-base"
import { Subquery } from "drizzle-orm/subquery"
import { type Assume, getTableColumns } from "drizzle-orm/utils"
import type * as Effect from "effect/Effect"
import {
  getViewSelectedFieldsRuntime,
  orderSelectedFields,
} from "../../internal/drizzle-utils.js"
import type {
  SQLiteEffectPreparedQuery,
  SQLiteEffectSession,
} from "./session.js"

type WholeTableSelection = {
  readonly ordered: SelectedFieldsOrdered
  readonly selection: SelectedFieldsOrdered
}

const wholeTableSelections = new WeakMap<object, WholeTableSelection | null>()

export type SQLiteEffectSelectPrepare<
  T extends AnySQLiteEffectSelect,
  TEffectHKT extends QueryEffectHKTBase = QueryEffectHKTBase,
> = SQLiteEffectPreparedQuery<
  {
    type: "async"
    run: T["_"]["runResult"]
    all: T["_"]["result"]
    get: T["_"]["result"][number] | undefined
    values: any[][]
    execute: T["_"]["result"]
  },
  TEffectHKT
>

export class SQLiteEffectSelectBuilder<
  TSelection extends SelectedFields | undefined,
  TRunResult,
  TEffectHKT extends QueryEffectHKTBase = QueryEffectHKTBase,
  TBuilderMode extends "db" | "qb" = "db",
> {
  static readonly [entityKind]: string = "SQLiteEffectSelectBuilder"

  private fields: TSelection
  private session: SQLiteEffectSession<TEffectHKT, TRunResult, any> | undefined
  private dialect: SQLiteDialect
  private withList: Subquery[] | undefined
  private distinct: boolean | undefined

  constructor(config: {
    fields: TSelection
    session: SQLiteEffectSession<TEffectHKT, TRunResult, any> | undefined
    dialect: SQLiteDialect
    withList?: Subquery[]
    distinct?: boolean
  }) {
    this.fields = config.fields
    this.session = config.session
    this.dialect = config.dialect
    this.withList = config.withList
    this.distinct = config.distinct
  }

  from<TFrom extends SQLiteTable | Subquery | SQLiteViewBase | SQL>(
    source: TFrom,
  ): TBuilderMode extends "db"
    ? SQLiteEffectSelectBase<
        GetSelectTableName<TFrom>,
        TRunResult,
        TSelection extends undefined
          ? GetSelectTableSelection<TFrom>
          : TSelection,
        TSelection extends undefined ? "single" : "partial",
        GetSelectTableName<TFrom> extends string
          ? Record<GetSelectTableName<TFrom>, "not-null">
          : {},
        false,
        never,
        SelectResult<
          TSelection extends undefined
            ? GetSelectTableSelection<TFrom>
            : TSelection,
          TSelection extends undefined ? "single" : "partial",
          GetSelectTableName<TFrom> extends string
            ? Record<GetSelectTableName<TFrom>, "not-null">
            : {}
        >[],
        BuildSubquerySelection<
          TSelection extends undefined
            ? GetSelectTableSelection<TFrom>
            : TSelection,
          GetSelectTableName<TFrom> extends string
            ? Record<GetSelectTableName<TFrom>, "not-null">
            : {}
        >,
        TEffectHKT
      >
    : CreateSQLiteSelectFromBuilderMode<
        TBuilderMode,
        GetSelectTableName<TFrom>,
        "async",
        TRunResult,
        TSelection extends undefined
          ? GetSelectTableSelection<TFrom>
          : TSelection,
        TSelection extends undefined ? "single" : "partial"
      > {
    const isPartialSelect = !!this.fields

    let fields: SelectedFields
    if (this.fields) {
      fields = this.fields
    } else if (is(source, Subquery)) {
      // SAFETY: Drizzle's Subquery proxy exposes every key declared by `_.selectedFields` as the corresponding selected field at runtime.
      const selectedSource = source as Subquery & SelectedFields
      fields = Object.fromEntries(
        Object.keys(source._.selectedFields).map((key) => [
          key,
          selectedSource[key]!,
        ]),
      )
    } else if (is(source, SQLiteViewBase)) {
      // SAFETY: `getViewSelectedFieldsRuntime` reads Drizzle's view config symbol, whose selected-fields record is the runtime representation of `SelectedFields`.
      fields = getViewSelectedFieldsRuntime(source)
        .selectedFields as SelectedFields
    } else if (is(source, SQL)) {
      fields = {}
    } else {
      fields = getTableColumns(source)
    }

    // SAFETY: The builder constructor preserves the source-derived selection and session HKT; the casts restore Drizzle's conditional builder-mode return type erased at runtime.
    return new SQLiteEffectSelectBase({
      table: source,
      fields,
      isPartialSelect,
      session: this.session as any,
      dialect: this.dialect,
      withList: this.withList,
      distinct: this.distinct,
    }) as any
  }
}

export interface SQLiteEffectSelectHKT<
  TEffectHKT extends QueryEffectHKTBase = QueryEffectHKTBase,
> extends SQLiteSelectHKTBase {
  _type: SQLiteEffectSelectBase<
    this["tableName"],
    this["runResult"],
    Assume<this["selection"], ColumnsSelection>,
    this["selectMode"],
    Assume<this["nullabilityMap"], Record<string, JoinNullability>>,
    this["dynamic"],
    this["excludedMethods"],
    Assume<this["result"], any[]>,
    Assume<this["selectedFields"], ColumnsSelection>,
    TEffectHKT
  >
}

export interface SQLiteEffectSelectBase<
  TTableName extends string | undefined,
  TRunResult,
  TSelection extends ColumnsSelection,
  TSelectMode extends SelectMode = "single",
  TNullabilityMap extends Record<string, JoinNullability> =
    TTableName extends string ? Record<TTableName, "not-null"> : {},
  TDynamic extends boolean = false,
  TExcludedMethods extends string = never,
  TResult extends any[] = SelectResult<
    TSelection,
    TSelectMode,
    TNullabilityMap
  >[],
  TSelectedFields extends ColumnsSelection = BuildSubquerySelection<
    TSelection,
    TNullabilityMap
  >,
  TEffectHKT extends QueryEffectHKTBase = QueryEffectHKTBase,
>
  extends
    SQLiteSelectQueryBuilderBase<
      SQLiteEffectSelectHKT<TEffectHKT>,
      TTableName,
      "async",
      TRunResult,
      TSelection,
      TSelectMode,
      TNullabilityMap,
      TDynamic,
      TExcludedMethods,
      TResult,
      TSelectedFields
    >,
    Effect.Effect<TResult, TEffectHKT["error"], TEffectHKT["context"]> {}

export class SQLiteEffectSelectBase<
  TTableName extends string | undefined,
  TRunResult,
  TSelection extends ColumnsSelection,
  TSelectMode extends SelectMode = "single",
  TNullabilityMap extends Record<string, JoinNullability> =
    TTableName extends string ? Record<TTableName, "not-null"> : {},
  TDynamic extends boolean = false,
  TExcludedMethods extends string = never,
  TResult extends any[] = SelectResult<
    TSelection,
    TSelectMode,
    TNullabilityMap
  >[],
  TSelectedFields extends ColumnsSelection = BuildSubquerySelection<
    TSelection,
    TNullabilityMap
  >,
  TEffectHKT extends QueryEffectHKTBase = QueryEffectHKTBase,
>
  extends SQLiteSelectQueryBuilderBase<
    SQLiteEffectSelectHKT<TEffectHKT>,
    TTableName,
    "async",
    TRunResult,
    TSelection,
    TSelectMode,
    TNullabilityMap,
    TDynamic,
    TExcludedMethods,
    TResult,
    TSelectedFields
  >
  implements SQLWrapper
{
  static override readonly [entityKind]: string = "SQLiteEffectSelect"

  private get effectConfig(): SQLiteSelectConfig {
    // SAFETY: The Drizzle base class owns the runtime `config` field, but declares it private; this subclass reads that same stable field without mutating its representation.
    const owner = this as any
    return owner.config
  }

  /** @internal */
  getSQL(): SQL {
    return this.dialect.buildSelectQuery(this.effectConfig)
  }

  private wholeTableSelection(): WholeTableSelection | null {
    // SAFETY: The Drizzle base classes own the runtime `isPartialSelect` field and the dialect's `buildSelection` method, but declare them private; this subclass reads the field and calls the method with the ordered fields it was declared to take.
    const owner = this as any
    const config = this.effectConfig
    if (
      owner.isPartialSelect ||
      (config.joins !== undefined && config.joins.length > 0) ||
      !(config.table instanceof SQLiteTable)
    )
      return null
    const known = wholeTableSelections.get(config.table)
    if (known !== undefined) return known
    // SAFETY: This config's fields originate from the `SelectedFields` branches in `SQLiteEffectSelectBuilder.from`; the Drizzle base config widens them to its runtime storage record.
    const ordered = orderSelectedFields(config.fields as SelectedFields)
    const built = this.dialect.sqlToQuery(
      owner.dialect.buildSelection(ordered, { isSingleTable: true }),
    )
    const held: WholeTableSelection | null =
      built.params.length > 0
        ? null
        : { ordered, selection: [{ path: [], field: sql.raw(built.sql) }] }
    wholeTableSelections.set(config.table, held)
    return held
  }

  /** @internal */
  _prepare(isOneTimeQuery = true): SQLiteEffectSelectPrepare<this, TEffectHKT> {
    if (!this.session) {
      throw new Error(
        "Cannot execute a query on a query builder. Please use a database instance instead.",
      )
    }
    // SAFETY: The missing-session branch above proves a database-backed Effect session; the base class erases only its concrete Effect HKT and run-result parameters.
    // SAFETY: `SQLiteEffectSelectBuilder` installs `SQLiteEffectSession` into the Drizzle base slot, so the runtime value has the Effect session methods hidden by the base declaration.
    const session: SQLiteEffectSession<TEffectHKT, TRunResult, any> = this
      .session as any
    const whole = this.wholeTableSelection()
    const query = session[
      isOneTimeQuery ? "prepareOneTimeQuery" : "prepareQuery"
    ](
      this.dialect.sqlToQuery(
        whole === null
          ? this.getSQL()
          : this.dialect.buildSelectQuery({
              ...this.effectConfig,
              fieldsFlat: whole.selection,
            }),
      ),
      whole?.ordered ??
        // SAFETY: This config's fields originate from the `SelectedFields` branches in `SQLiteEffectSelectBuilder.from`; the Drizzle base config widens them to its runtime storage record.
        orderSelectedFields(this.effectConfig.fields as SelectedFields),
      "all",
      undefined,
      {
        type: "select",
        tables: [...this.usedTables],
      },
      this.cacheConfig,
    )
    query.joinsNotNullableMap = this.joinsNotNullableMap
    // SAFETY: The prepared query was built from this selection and receives this builder's join-nullability map before being exposed as `prepare()`'s exact return type.
    return query as ReturnType<this["prepare"]>
  }

  $withCache(
    config?:
      | { config?: CacheConfig; tag?: string; autoInvalidate?: boolean }
      | false,
  ) {
    this.cacheConfig =
      config === undefined
        ? { config: {}, enabled: true, autoInvalidate: true }
        : config === false
          ? { enabled: false }
          : { enabled: true, autoInvalidate: true, ...config }
    return this
  }

  prepare(): SQLiteEffectSelectPrepare<this, TEffectHKT> {
    return this._prepare(false)
  }

  run: ReturnType<this["prepare"]>["run"] = (placeholderValues) => {
    return this._prepare().run(placeholderValues)
  }

  all: ReturnType<this["prepare"]>["all"] = (placeholderValues) => {
    return this._prepare().all(placeholderValues)
  }

  get: ReturnType<this["prepare"]>["get"] = (placeholderValues) => {
    return this._prepare().get(placeholderValues)
  }

  values: ReturnType<this["prepare"]>["values"] = (placeholderValues) => {
    return this._prepare().values(placeholderValues)
  }

  execute: ReturnType<this["prepare"]>["execute"] = (placeholderValues) => {
    return this._prepare().execute(placeholderValues)
  }
}

applyEffectWrapper(SQLiteEffectSelectBase)

export type AnySQLiteEffectSelect = SQLiteEffectSelectBase<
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
