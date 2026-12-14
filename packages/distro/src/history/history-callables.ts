import {
  OuterTaskToolNames,
  outerTaskToolAddress,
  publishedToolInputJsonSchema,
  QueryHistoryInputSchema,
  SearchHistoryInputSchema,
} from "@outer/gate/contracts/task-tools"
import {
  decodePublishedCallable,
  fittedOuterToolDescription,
  type PublishedCallable,
} from "@outer/services/tool"
import type * as Crypto from "@outer/utils/crypto"
import { Duration, Effect, Predicate, Schema } from "effect"
import type { HistoryRun, HistoryRunAsk } from "#outer/history/history-query"
import type { HistoryProgress } from "#outer/history/history-service"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

const HistoryProviderId = "task-history"

const SEARCH_DEADLINE = Duration.seconds(10)
const QUERY_DEADLINE = Duration.seconds(10)
const QUERY_ROWS = 200
const QUERY_BYTES = 64 * 1024
const SEARCH_LIMIT = 10

const WORDS = /[\p{L}\p{N}_]+/gu
const TERMS = /"([^"]*)"|([^\s"]+)/gu

type Reader = TaskPublishedToolInvocationInput["task"]

type HistoryState = {
  filled: boolean
  through?: string | null
  tasksLeft?: number
  behind?: string
}

type HistoryHit = {
  taskId: Schema.Json
  position: Schema.Json
  at: Schema.Json
  kind: Schema.Json
  spaceId: Schema.Json
  excerpt: Schema.Json
  tool?: Schema.Json
  heldOn?: Schema.Json
}

type HistoryToolDependencies = {
  readonly run: (input: {
    readonly personId: string
    readonly ask: HistoryRunAsk
    readonly deadline: Duration.Duration
    readonly waitForFill: boolean
  }) => Effect.Effect<HistoryRun, Error>
  readonly readableSpaces: (
    personId: string,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly spaceId: string; readonly slug: string }>,
    Error
  >
  readonly recordTasksRead: (input: {
    readonly reader: Reader
    readonly taskIds: ReadonlyArray<string>
    readonly processorId?: string
  }) => Effect.Effect<void, Error, Crypto.Crypto>
  readonly recordSpacesRead: (input: {
    readonly reader: Reader
    readonly spaceIds: ReadonlyArray<string>
    readonly processorId?: string
  }) => Effect.Effect<void, Error, Crypto.Crypto>
}

function historyCallable(input: {
  readonly name:
    | typeof OuterTaskToolNames.searchHistory
    | typeof OuterTaskToolNames.queryHistory
  readonly description: string
  readonly inputSchema: object
}) {
  return decodePublishedCallable({
    schemaVersion: 1,
    kind: "published_callable",
    protocol: { id: "outer.tool", version: "1.0.0" },
    address: outerTaskToolAddress(input.name),
    name: input.name,
    description: fittedOuterToolDescription({
      tool: input.name,
      description: input.description,
    }),
    effects: "read_only",
    consequence: "inconsequential",
    inputSchema: input.inputSchema,
    outputSchema: {
      type: "object",
      properties: { summary: { type: "string" } },
      additionalProperties: true,
    },
    authority: { kind: "preflight" },
    provenance: {
      publisher: {
        kind: "dynamic_source",
        sourceKind: "runtime_provider",
        sourceId: HistoryProviderId,
        providerId: HistoryProviderId,
        sourceAddress: `outer://system/task/dynamic-sources/runtime-provider/${HistoryProviderId}`,
      },
    },
    visibility: "system",
  })
}

const SearchHistoryCallable = historyCallable({
  name: OuterTaskToolNames.searchHistory,
  description:
    "Search what was said and done in Tasks you can read: turns, messages, the reply ending each turn, tool calls and their output. Ranked excerpts, each with its taskId and position; tools.tasks.read with taskId and around: position opens it. Reading another Space counts as reading it.",
  inputSchema: publishedToolInputJsonSchema(SearchHistoryInputSchema),
})

const QueryHistoryCallable = historyCallable({
  name: OuterTaskToolNames.queryHistory,
  description:
    "One read-only SQLite SELECT over this Space's history, or spaces': tasks(task_id, space_id, parent_id, root_id, short_id, title, status, started_by, created_at, updated_at, outcome_kind, outcome_summary) and entries(task_id, space_id, entry_id, position, at, kind: turn|message|tool|reply (a turn's last text), author, tool, held_on, text). tools.tasks.read {taskId, around: position} opens one. At most 200 rows, 64 KB, 10 s. Reading another Space counts as reading it.",
  inputSchema: publishedToolInputJsonSchema(QueryHistoryInputSchema),
})

export function historyPublishedCallables(): ReadonlyArray<PublishedCallable> {
  return [SearchHistoryCallable, QueryHistoryCallable]
}

export function isHistoryCallable(callable: PublishedCallable) {
  return historyPublishedCallables().some(
    (known) =>
      known.address === callable.address &&
      canonicalJson(known) === canonicalJson(callable),
  )
}

export function historyMatch(query: string) {
  const terms: Array<string> = []
  for (const found of query.matchAll(TERMS)) {
    const words = (found[1] ?? found[2] ?? "").match(WORDS) ?? []
    if (words.length > 0) terms.push(`"${words.join(" ")}"`)
  }
  return terms.join(" ")
}

function partialNotice(progress: HistoryProgress) {
  return progress.filled
    ? ""
    : ` The history is still being made, and ${progress.tasksLeft} Task(s) are not in it yet, so this answer may be missing what they hold.`
}

function historyState(progress: HistoryProgress) {
  const state: HistoryState = { filled: progress.filled }
  if (!progress.filled) {
    state.through = progress.through
    state.tasksLeft = progress.tasksLeft
  }
  if (!progress.current)
    state.behind = "What changed in the last few seconds may be missing."
  return state
}

function resolveSpaces(input: {
  readonly dependencies: HistoryToolDependencies
  readonly reader: Reader
  readonly named: ReadonlyArray<string> | undefined
}) {
  return Effect.gen(function* () {
    const readable = yield* input.dependencies.readableSpaces(
      input.reader.identity.personId,
    )
    if (input.named === undefined) return undefined
    return yield* Effect.forEach(input.named, (name) => {
      const found = readable.find(
        (space) => space.spaceId === name || space.slug === name,
      )
      return found === undefined
        ? Effect.fail(
            new Error(`Space "${name}" is not one your person can read.`),
          )
        : Effect.succeed(found.spaceId)
    })
  })
}

function answered(run: HistoryRun) {
  return run.answer.ok
    ? Effect.succeed(run.answer)
    : Effect.fail(new Error(run.answer.reason))
}

function searchHistory(
  dependencies: HistoryToolDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(SearchHistoryInputSchema)(
      invocation.arguments,
      { onExcessProperty: "error" },
    )
    const reader = invocation.task
    const match = historyMatch(request.query)
    if (match.length === 0)
      return yield* Effect.fail(new Error("The query holds no words to find."))
    const readable = yield* dependencies.readableSpaces(
      reader.identity.personId,
    )
    const spaces =
      request.spaces === undefined
        ? readable.map((space) => space.spaceId)
        : yield* resolveSpaces({
            dependencies,
            reader,
            named: request.spaces,
          })
    if (spaces !== undefined && spaces.length === 0) {
      return {
        summary: "Found 0 entries in 0 ms.",
        evidenceRefs: [],
        output: { hits: [], history: { filled: true } },
      }
    }
    const run = yield* dependencies.run({
      personId: reader.identity.personId,
      ask: {
        mode: "search",
        spaces: spaces ?? [],
        audience: "person",
        match,
        taskIds: request.taskId === undefined ? null : [request.taskId],
        kinds: request.kinds ?? null,
        after: request.after ?? null,
        before: request.before ?? null,
        limit: request.limit ?? SEARCH_LIMIT,
      },
      deadline: SEARCH_DEADLINE,
      waitForFill: true,
    })
    const found = yield* answered(run)
    const hits = found.rows.map((row) => {
      const [taskId, spaceId, position, at, kind, , tool, heldOn, , excerpt] =
        row
      const hit: HistoryHit = {
        taskId: taskId ?? null,
        position: position ?? null,
        at: at ?? null,
        kind: kind ?? null,
        spaceId: spaceId ?? null,
        excerpt: excerpt ?? null,
      }
      if (tool !== null && tool !== undefined) hit.tool = tool
      if (heldOn !== null && heldOn !== undefined) hit.heldOn = heldOn
      return hit
    })
    yield* dependencies.recordTasksRead({
      reader,
      taskIds: [
        ...new Set(
          hits.flatMap((hit) =>
            Predicate.isString(hit.taskId) ? [hit.taskId] : [],
          ),
        ),
      ],
      ...(invocation.caller.processorId === undefined
        ? {}
        : { processorId: invocation.caller.processorId }),
    })
    return {
      summary: `Found ${hits.length} entr${hits.length === 1 ? "y" : "ies"} in ${run.elapsedMs} ms.${partialNotice(run.progress)}`,
      evidenceRefs: [],
      output: { hits, history: historyState(run.progress) },
    }
  })
}

function queryHistory(
  dependencies: HistoryToolDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(QueryHistoryInputSchema)(
      invocation.arguments,
      { onExcessProperty: "error" },
    )
    const reader = invocation.task
    const spaces = (yield* resolveSpaces({
      dependencies,
      reader,
      named: request.spaces,
    })) ?? [reader.identity.spaceId]
    const run = yield* dependencies.run({
      personId: reader.identity.personId,
      ask: {
        mode: "query",
        spaces,
        audience: "person",
        sql: request.sql,
        maxRows: QUERY_ROWS,
        maxBytes: QUERY_BYTES,
      },
      deadline: QUERY_DEADLINE,
      waitForFill: true,
    })
    const found = yield* answered(run)
    yield* dependencies.recordSpacesRead({
      reader,
      spaceIds: spaces,
      ...(invocation.caller.processorId === undefined
        ? {}
        : { processorId: invocation.caller.processorId }),
    })
    return {
      summary: `Read ${found.rows.length} row${found.rows.length === 1 ? "" : "s"}${found.truncated ? ", cut short" : ""} in ${run.elapsedMs} ms.${partialNotice(run.progress)}`,
      evidenceRefs: [],
      output: {
        columns: found.columns,
        rows: found.rows,
        truncated: found.truncated,
        history: historyState(run.progress),
      },
    }
  })
}

export function historyCallableHandler(dependencies: HistoryToolDependencies) {
  return (invocation: TaskPublishedToolInvocationInput) =>
    Effect.gen(function* () {
      if (invocation.callable.name === OuterTaskToolNames.searchHistory)
        return yield* searchHistory(dependencies, invocation)
      return yield* queryHistory(dependencies, invocation)
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
      ),
    )
}
