import { Column, getColumnTable } from "drizzle-orm/column"
import { is } from "drizzle-orm/entity"
import { getViewName, Param, SQL } from "drizzle-orm/sql/sql"
import type {
  SelectedFieldsOrdered,
  SQLiteSelectConfig,
} from "drizzle-orm/sqlite-core/query-builders/select.types"
import type { SQLiteColumn } from "drizzle-orm/sqlite-core/columns/common"
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core/query-builders/update"
import type { SQLiteTable } from "drizzle-orm/sqlite-core/table"
import { SQLiteViewBase } from "drizzle-orm/sqlite-core/view-base"
import { Subquery } from "drizzle-orm/subquery"
import { getTableName, Table } from "drizzle-orm/table"
import {
  getTableColumns,
  getViewSelectedFields,
  type UpdateSet,
  type ValueOrArray,
} from "drizzle-orm/utils"
import * as Predicate from "effect/Predicate"

type DrizzleSelectedFieldMap = SQLiteSelectConfig["fields"]
type DrizzleResultValue = ReturnType<Column["mapFromDriverValue"]>
type DrizzleDriverRow = DrizzleResultValue[]
type DrizzleValueDecoder = Pick<Column, "mapFromDriverValue">
type DrizzleResultRecord = { [key: string]: DrizzleResultValue }

const DRIZZLE_TABLE_BASE_NAME = Symbol.for("drizzle:BaseName")
const DRIZZLE_TABLE_IS_ALIAS = Symbol.for("drizzle:IsAlias")

export function getTableColumnsRuntime(
  table: SQLiteTable,
): Record<string, Column> {
  return getTableColumns(table)
}

export function getTableColumnRuntime(table: SQLiteTable, key: string): Column {
  const column = getTableColumns(table)[key]
  if (column === undefined)
    throw new Error(`Drizzle table is missing runtime column "${key}"`)
  return column
}

export function getViewSelectedFieldsRuntime(view: SQLiteViewBase) {
  return {
    selectedFields: getViewSelectedFields(view),
    name: getViewName(view),
  }
}

type OrderByExpression = SQLiteColumn | SQL | SQL.Aliased

export function isOrderByCallback<TTable>(
  columns:
    | readonly [(table: TTable) => ValueOrArray<OrderByExpression>]
    | readonly OrderByExpression[],
): columns is readonly [(table: TTable) => ValueOrArray<OrderByExpression>] {
  return Predicate.isFunction(columns[0])
}

export function orderSelectedFields(
  fields: DrizzleSelectedFieldMap,
  pathPrefix?: string[],
): SelectedFieldsOrdered {
  const ordered: SelectedFieldsOrdered = []
  for (const [name, field] of Object.entries(fields)) {
    const path = pathPrefix ? [...pathPrefix, name] : [name]
    if (
      is(field, Column) ||
      is(field, SQL) ||
      is(field, SQL.Aliased) ||
      is(field, Subquery)
    ) {
      ordered.push({ path, field })
      continue
    }
    if (is(field, Table)) {
      // SAFETY: Drizzle's Table entity guard establishes the SQLiteTable runtime
      // contract used by this SQLite-only adapter.
      ordered.push(
        ...orderSelectedFields(
          getTableColumnsRuntime(field as SQLiteTable),
          path,
        ),
      )
      continue
    }
    if (!Predicate.isObject(field)) {
      throw new Error(`Drizzle selected field "${name}" is not an object`)
    }
    ordered.push(...orderSelectedFields(field, path))
  }
  return ordered
}

export function mapUpdateSet<TTable extends SQLiteTable>(
  table: TTable,
  values: SQLiteUpdateSetSource<TTable>,
) {
  const entries = Object.entries(values).filter(
    ([, value]) => value !== undefined,
  )
  if (entries.length === 0) throw new Error("No values to set")

  // SAFETY: every entry is constructed from a key in SQLiteUpdateSetSource and
  // normalized to Drizzle's SQL, Column, or Param update representation.
  return Object.fromEntries(
    entries.map(([key, value]) => [
      key,
      is(value, SQL) || is(value, Column)
        ? value
        : new Param(value, getTableColumnRuntime(table, key)),
    ]),
  ) as UpdateSet
}

function isDrizzleResultRecord(
  value: DrizzleResultValue,
): value is DrizzleResultRecord {
  return Predicate.isObject(value) && !Array.isArray(value)
}

export function mapResultRow(
  columns: SelectedFieldsOrdered,
  row: DrizzleDriverRow,
  joinsNotNullableMap: Record<string, boolean> | undefined,
) {
  const nullifyMap: Record<string, string | false> = {}
  const result: DrizzleResultRecord = {}

  columns.forEach((column, columnIndex) => {
    const decoder: DrizzleValueDecoder = is(column.field, Column)
      ? column.field
      : is(column.field, SQL)
        ? getSqlDecoder(column.field)
        : is(column.field, Subquery)
          ? getSqlDecoder(column.field._.sql)
          : getSqlDecoder(column.field.sql)
    const rawValue = row[columnIndex]
    const value =
      rawValue === null ? null : decoder.mapFromDriverValue(rawValue)
    const objectName = column.path[0]
    let node = result

    column.path.forEach((pathChunk, pathChunkIndex) => {
      if (pathChunkIndex === column.path.length - 1) {
        node[pathChunk] = value
        return
      }
      const existing = node[pathChunk]
      const next = isDrizzleResultRecord(existing) ? existing : {}
      node[pathChunk] = next
      node = next
    })

    if (
      joinsNotNullableMap &&
      is(column.field, Column) &&
      column.path.length === 2 &&
      objectName
    ) {
      const tableName = getTableName(getColumnTable(column.field))
      nullifyMap[objectName] =
        !(objectName in nullifyMap) && value === null
          ? tableName
          : typeof nullifyMap[objectName] === "string" &&
              nullifyMap[objectName] !== tableName
            ? false
            : nullifyMap[objectName]
    }
  })

  Object.entries(nullifyMap).forEach(([objectName, tableName]) => {
    if (typeof tableName === "string" && !joinsNotNullableMap?.[tableName])
      result[objectName] = null
  })

  return result
}

export function getTableLikeName(
  table: SQLiteTable | Subquery | SQLiteViewBase | SQL,
) {
  if (is(table, Subquery)) return table._.alias
  if (is(table, SQLiteViewBase)) return getViewSelectedFieldsRuntime(table).name
  if (is(table, SQL)) return undefined
  if (DRIZZLE_TABLE_IS_ALIAS in table && table[DRIZZLE_TABLE_IS_ALIAS] === true)
    return getTableName(table)
  const baseName =
    DRIZZLE_TABLE_BASE_NAME in table
      ? table[DRIZZLE_TABLE_BASE_NAME]
      : undefined
  if (!Predicate.isString(baseName)) {
    throw new Error("Drizzle table is missing its runtime name")
  }
  return baseName
}

function getSqlDecoder(statement: SQL): DrizzleValueDecoder {
  const decoder = "decoder" in statement ? statement.decoder : undefined
  if (
    !Predicate.hasProperty(decoder, "mapFromDriverValue") ||
    !Predicate.isFunction(decoder.mapFromDriverValue)
  )
    throw new Error("Drizzle SQL is missing its runtime decoder")
  const { mapFromDriverValue } = decoder
  return {
    mapFromDriverValue: (value) => mapFromDriverValue.call(decoder, value),
  }
}
