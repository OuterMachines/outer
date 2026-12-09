import { Database, type SQLQueryBindings } from "bun:sqlite"
import { Effect, Predicate, Schema, Stream } from "effect"
import {
  type HistoryRunnerAnswer,
  type HistoryRunnerRequest,
  HistoryRunnerRequestSchema,
} from "#outer/history/history-runner-protocol"
import { statementRefusal } from "#outer/history/history-statement"

const CELL_CHARACTERS = 8_192
const EXCERPT_TOKENS = 24

const REFUSALS = {
  empty: "The query is empty.",
  more_than_one_statement: "Only one statement runs; remove what follows it.",
  not_a_select: "Only a SELECT, or a WITH that ends in one, runs.",
  names_a_hidden_table:
    "The query may read only tasks, entries, json_each and json_tree, and names something else in a name or a string.",
  reads_a_hidden_table:
    "The query may read only tasks, entries, json_each and json_tree.",
} as const

const BTREE_OPENS = new Set(["OpenRead", "OpenWrite", "ReopenIdx"])
const DENIED_CALLS = /^(fts3_tokenizer|load_extension)\(/u

function literal(value: string) {
  return `'${value.replaceAll("'", "''")}'`
}

function scopeOf(
  request: Pick<HistoryRunnerRequest, "spaces" | "audience" | "excludeRoots">,
  table: string,
) {
  const excluded =
    request.excludeRoots === undefined || request.excludeRoots.length === 0
      ? undefined
      : `(SELECT value FROM json_each(${literal(JSON.stringify(request.excludeRoots))}))`
  const terms = [
    ...(excluded === undefined
      ? []
      : [
          `${table}.task_id NOT IN (SELECT task_id FROM main.history_tasks WHERE root_id IN ${excluded})`,
        ]),
    ...(request.spaces === null
      ? []
      : [
          `${table}.space_id IN (SELECT value FROM json_each(${literal(JSON.stringify(request.spaces))}))`,
        ]),
    ...(request.audience === "space" ? [`${table}.audience = 'space'`] : []),
  ]
  return terms.length === 0 ? "1" : terms.join(" AND ")
}

const SqliteValueSchema = Schema.Union([
  Schema.Null,
  Schema.Boolean,
  Schema.Number,
  Schema.BigInt,
  Schema.String,
  Schema.Uint8Array,
])
type SqliteValue = Schema.Schema.Type<typeof SqliteValueSchema>

const decodeRow = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, SqliteValueSchema),
)
const decodeNames = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ name: Schema.String })),
)
const decodeRoots = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ rootpage: Schema.Number })),
)
const decodeOperations = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      opcode: Schema.String,
      p2: Schema.Number,
      p3: Schema.Number,
      p4: Schema.Unknown,
    }),
  ),
)

function identifier(name: string) {
  return `"${name.replaceAll('"', '""')}"`
}

function readsOnlyTheViews(database: Database, sql: string) {
  const stub = new Database(":memory:")
  try {
    for (const view of ["tasks", "entries"]) {
      const columns = decodeNames(
        database
          .query(`SELECT name FROM pragma_table_info(?1, 'temp')`)
          .all(view),
      ).map((row) => identifier(row.name))
      stub.run(`CREATE TEMP TABLE ${view}(${columns.join(", ")})`)
    }
    const roots = new Set(
      decodeRoots(
        stub.query("SELECT rootpage FROM sqlite_temp_schema").all(),
      ).map((row) => row.rootpage),
    )
    for (const module of decodeNames(
      stub
        .query(
          "SELECT name FROM pragma_module_list UNION SELECT 'pragma_' || name FROM pragma_pragma_list UNION SELECT 'carray' EXCEPT SELECT value FROM json_each('[\"json_each\",\"json_tree\"]')",
        )
        .all(),
    ))
      stub.run(`CREATE TEMP TABLE ${identifier(module.name)}(shadow)`)
    return decodeOperations(stub.query(`EXPLAIN ${sql}`).all()).every(
      (operation) =>
        (!BTREE_OPENS.has(operation.opcode) ||
          (operation.p3 === 1 && roots.has(operation.p2))) &&
        !(Predicate.isString(operation.p4) && DENIED_CALLS.test(operation.p4)),
    )
  } finally {
    stub.close()
  }
}

function cell(value: SqliteValue): Schema.Json {
  if (value === null || Predicate.isBoolean(value)) return value
  if (Predicate.isNumber(value)) return Number.isFinite(value) ? value : null
  if (Predicate.isBigInt(value)) return value.toString()
  if (Predicate.isString(value))
    return value.length <= CELL_CHARACTERS
      ? value
      : `${value.slice(0, CELL_CHARACTERS)}… [${value.length - CELL_CHARACTERS} more characters]`
  return `(${value.byteLength} bytes)`
}

function rowsOf(input: {
  readonly database: Database
  readonly sql: string
  readonly bindings: ReadonlyArray<SQLQueryBindings>
  readonly maxRows: number
  readonly maxBytes: number
}): HistoryRunnerAnswer {
  const statement = input.database.prepare(input.sql)
  const columns = statement.columnNames
  if (columns.length === 0)
    return {
      ok: false,
      code: "refused",
      reason: "The statement returns no columns, so it is not a query.",
    }
  const rows: Array<ReadonlyArray<Schema.Json>> = []
  let bytes = 0
  let truncated = false
  for (const found of statement.iterate(...input.bindings)) {
    if (rows.length >= input.maxRows) {
      truncated = true
      break
    }
    const record = decodeRow(found)
    const row = columns.map((column) => cell(record[column] ?? null))
    const size = JSON.stringify(row).length
    if (bytes + size > input.maxBytes) {
      truncated = true
      break
    }
    bytes += size
    rows.push(row)
  }
  return { ok: true, columns, rows, truncated }
}

function openScoped(request: HistoryRunnerRequest) {
  const database = new Database(request.file, { readonly: true })
  database.run("PRAGMA temp_store = MEMORY")
  database.run(
    `CREATE TEMP VIEW tasks AS SELECT task_id, space_id, parent_id, root_id, short_id, title, status, started_by, created_at, updated_at, outcome_kind, outcome_summary FROM main.history_tasks WHERE ${scopeOf(request, "history_tasks")}`,
  )
  database.run(
    `CREATE TEMP VIEW entries AS SELECT task_id, space_id, entry_id, position, at, kind, author, tool, held_on, text FROM main.history_entries WHERE ${scopeOf(request, "history_entries")}`,
  )
  database.run("PRAGMA query_only = 1")
  return database
}

function answer(request: HistoryRunnerRequest): HistoryRunnerAnswer {
  const database = openScoped(request)
  try {
    return answerOn(database, request)
  } finally {
    database.close()
  }
}

function answerOn(
  database: Database,
  request: HistoryRunnerRequest,
): HistoryRunnerAnswer {
  if (request.mode === "query") {
    const denied = decodeNames(
      database
        .query(
          "SELECT name FROM main.sqlite_schema UNION SELECT name FROM pragma_module_list",
        )
        .all(),
    ).map((row) => row.name)
    const refusal = statementRefusal({
      source: request.sql,
      deniedNames: denied,
    })
    if (refusal !== undefined)
      return { ok: false, code: "refused", reason: REFUSALS[refusal] }
    if (!readsOnlyTheViews(database, request.sql))
      return {
        ok: false,
        code: "refused",
        reason: REFUSALS.reads_a_hidden_table,
      }
    return rowsOf({
      database,
      sql: request.sql,
      bindings: [],
      maxRows: request.maxRows,
      maxBytes: request.maxBytes,
    })
  }
  if (request.mode === "search") {
    const filters = [
      scopeOf(request, "e"),
      ...(request.taskIds === null
        ? []
        : ["e.task_id IN (SELECT value FROM json_each(?2))"]),
      ...(request.kinds === null
        ? []
        : ["e.kind IN (SELECT value FROM json_each(?3))"]),
      ...(request.after === null ? [] : ["e.at >= ?4"]),
      ...(request.before === null ? [] : ["e.at < ?5"]),
    ]
    return rowsOf({
      database,
      sql: `SELECT e.task_id, e.space_id, e.position, e.at, e.kind, e.author, e.tool, e.held_on, e.entry_id, snippet(history_entries_text, 0, '[', ']', '…', ${EXCERPT_TOKENS}) AS excerpt FROM history_entries_text JOIN history_entries e ON e.id = history_entries_text.rowid WHERE history_entries_text MATCH ?1 AND ${filters.join(" AND ")} ORDER BY bm25(history_entries_text) LIMIT ?6`,
      bindings: [
        request.match,
        JSON.stringify(request.taskIds ?? []),
        JSON.stringify(request.kinds ?? []),
        request.after ?? "",
        request.before ?? "",
        request.limit,
      ],
      maxRows: request.limit,
      maxBytes: Number.MAX_SAFE_INTEGER,
    })
  }
  const root = request.rootId === null ? "" : " AND root_id = ?2"
  return rowsOf({
    database,
    sql: `WITH said AS (SELECT e.task_id AS task_id, bm25(history_entries_text) AS rank, snippet(history_entries_text, 0, '', '', '…', ${EXCERPT_TOKENS}) AS excerpt, 'conversation' AS source FROM history_entries_text JOIN history_entries e ON e.id = history_entries_text.rowid WHERE history_entries_text MATCH ?1 AND ${scopeOf(request, "e")}), named AS (SELECT t.task_id AS task_id, bm25(history_tasks_text) AS rank, coalesce(t.title, '') || ' ' || coalesce(t.outcome_summary, '') AS excerpt, 'task' AS source FROM history_tasks_text JOIN history_tasks t ON t.id = history_tasks_text.rowid WHERE history_tasks_text MATCH ?1 AND ${scopeOf(request, "t")}), kept AS (SELECT a.task_id AS task_id, bm25(history_artifacts_text) AS rank, snippet(history_artifacts_text, -1, '', '', '…', ${EXCERPT_TOKENS}) AS excerpt, 'evidence' AS source FROM history_artifacts_text JOIN history_artifacts a ON a.id = history_artifacts_text.rowid WHERE history_artifacts_text MATCH ?1 AND ${scopeOf(request, "a")}), found AS (SELECT * FROM said UNION ALL SELECT * FROM named UNION ALL SELECT * FROM kept), best AS (SELECT task_id, min(rank) AS rank FROM found GROUP BY task_id) SELECT best.task_id, best.rank, (SELECT excerpt FROM found WHERE found.task_id = best.task_id ORDER BY rank LIMIT 1) AS excerpt, (SELECT group_concat(DISTINCT source) FROM found WHERE found.task_id = best.task_id) AS sources FROM best JOIN history_tasks h ON h.task_id = best.task_id WHERE 1${root} ORDER BY best.rank LIMIT ?3`,
    bindings: [request.match, request.rootId ?? "", request.limit],
    maxRows: request.limit,
    maxBytes: Number.MAX_SAFE_INTEGER,
  })
}

const failed = (cause: unknown): HistoryRunnerAnswer => ({
  ok: false,
  code: "failed",
  reason: cause instanceof Error ? cause.message : String(cause),
})

const answered = (input: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(HistoryRunnerRequestSchema))(
    input,
  ).pipe(
    Effect.flatMap((request) =>
      Effect.try({ try: () => answer(request), catch: (cause) => cause }),
    ),
    Effect.catch((cause) => Effect.succeed(failed(cause))),
  )

const once = Effect.promise(() => Bun.stdin.text()).pipe(
  Effect.flatMap(answered),
  Effect.flatMap((result) =>
    Effect.sync(() => process.stdout.write(JSON.stringify(result))),
  ),
)

const serve = Stream.fromReadableStream({
  evaluate: () => Bun.stdin.stream(),
  onError: (cause) => cause,
}).pipe(
  Stream.decodeText(),
  Stream.splitLines,
  Stream.filter((line) => line.length > 0),
  Stream.runForEach((line) =>
    answered(line).pipe(
      Effect.flatMap((result) =>
        Effect.sync(() => process.stdout.write(`${JSON.stringify(result)}\n`)),
      ),
    ),
  ),
  Effect.catch(() => Effect.void),
)

await Effect.runPromise(process.argv.includes("serve") ? serve : once)
