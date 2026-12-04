import { storedTasksOfRows } from "#outer/execution-core/task-rows"
import type { MessageDestination } from "@outer/gate/contracts/message-send"
import { withTaskAttempts } from "#outer/task/persistence/task-attempts"
import { type TaskRecord } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { dependentsOf } from "#outer/execution-core/dependencies"
import { getTableColumns, inArray, sql } from "drizzle-orm"
import { Effect, Option } from "effect"
import type {
  ConversationItem,
  ConversationReaderApi,
} from "#outer/conversation/conversation-reader"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { originConversation } from "#outer/task/composition/message-send"
import type { TaskQueryApi } from "#outer/task/queries/service"
import { callEndOf, spokenOnCall } from "#outer/task/core/call-end"
import { liveCallTakesResult } from "#outer/task/core/progress"

type SentMarks = {
  readonly waiter?: "thread" | "chat"
  readonly here: boolean
  readonly thread: boolean
  readonly last: boolean
  readonly files: ReadonlyArray<{
    readonly taskId: string
    readonly name: string
    readonly mediaType: string
    readonly sha256: string
  }>
}

function parentOf(task: TaskRecord) {
  const parent = task.lineage?.find((link) => link.relation === "parent")
  return parent?.taskRef.kind === "task"
    ? parent.taskRef.taskId
    : task.returnTo?.taskId
}

function subtreeOf(input: {
  readonly rootId: string
  readonly tasks: ReadonlyArray<TaskRecord>
}) {
  const children = new Map<string, Array<string>>()
  for (const task of input.tasks) {
    const parent = parentOf(task)
    if (parent === undefined) continue
    children.set(parent, [...(children.get(parent) ?? []), task.taskId])
  }
  const reached = new Set<string>([input.rootId])
  const frontier = [input.rootId]
  while (frontier.length > 0) {
    const next = frontier.pop()
    for (const child of next === undefined ? [] : (children.get(next) ?? []))
      if (!reached.has(child)) {
        reached.add(child)
        frontier.push(child)
      }
  }
  return [...reached]
}

function spoken(item: ConversationItem) {
  return item.kind === "turn" && item.turn !== null && spokenOnCall(item.turn)
}

function isSend(item: ConversationItem) {
  return item.kind === "message" || spoken(item)
}

type TaskSendFacts = {
  readonly tasks: ReadonlyArray<TaskRecord>
  readonly itemsOf: (
    taskId: string,
  ) => Effect.Effect<
    ReadonlyArray<ConversationItem>,
    Effect.Error<ReturnType<ConversationReaderApi["taskConversation"]>>
  >
}

function rowsBeneath(input: {
  readonly database: SqliteGatewayDatabase["Service"]
  readonly held: ReadonlySet<string>
  readonly taskIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const reached = new Set(input.held)
    const found: Array<typeof taskRows.$inferSelect> = []
    const keep = (rows: ReadonlyArray<typeof taskRows.$inferSelect>) =>
      rows.flatMap((row) => {
        if (reached.has(row.taskId)) return []
        reached.add(row.taskId)
        found.push(row)
        return [row.taskId]
      })
    const named = input.taskIds.filter((taskId) => !reached.has(taskId))
    let frontier =
      named.length === 0
        ? []
        : keep(
            yield* input.database.db
              .select()
              .from(taskRows)
              .where(inArray(taskRows.taskId, named))
              .all(),
          )
    while (frontier.length > 0)
      frontier = keep(
        yield* input.database.db
          .select()
          .from(taskRows)
          .where(inArray(taskRows.parentId, frontier))
          .all(),
      )
    return found
  })
}

function rootRowsBeneath(input: {
  readonly database: SqliteGatewayDatabase["Service"]
  readonly rootId: string
  readonly taskIds: ReadonlyArray<string>
  readonly descend: boolean
}) {
  return Effect.gen(function* () {
    const reached = new Set<string>()
    const found: Array<{
      readonly row: typeof taskRows.$inferSelect
      readonly position: number
    }> = []
    const columns = {
      ...getTableColumns(taskRows),
      position: sql<number>`rowid`,
    }
    const keep = (
      rows: ReadonlyArray<typeof taskRows.$inferSelect & { position: number }>,
    ) =>
      rows.flatMap(({ position, ...row }) => {
        if (row.rootId !== input.rootId || reached.has(row.taskId)) return []
        reached.add(row.taskId)
        found.push({ row, position })
        return [row.taskId]
      })
    let frontier =
      input.taskIds.length === 0
        ? []
        : keep(
            yield* input.database.db
              .select(columns)
              .from(taskRows)
              .where(inArray(taskRows.taskId, [...new Set(input.taskIds)]))
              .all(),
          )
    while (input.descend && frontier.length > 0)
      frontier = keep(
        yield* input.database.db
          .select(columns)
          .from(taskRows)
          .where(inArray(taskRows.parentId, frontier))
          .all(),
      )
    return found
  })
}

export function taskSendFacts(input: {
  readonly parent: TaskRecord
  readonly childTaskIds: ReadonlyArray<string>
  readonly conversations: Pick<ConversationReaderApi, "taskConversation">
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rootId = input.parent.rootRef.taskId
    const beneath = yield* rootRowsBeneath({
      database,
      rootId,
      taskIds: input.childTaskIds,
      descend: true,
    })
    const held = new Set(beneath.map(({ row }) => row.taskId))
    const callIds = [
      ...new Set(
        (yield* dependentsOf(input.childTaskIds)).map(
          (row) => row.dependentTaskId,
        ),
      ),
    ].filter((taskId) => taskId !== input.parent.taskId && !held.has(taskId))
    const calls = yield* rootRowsBeneath({
      database,
      rootId,
      taskIds: callIds,
      descend: false,
    })
    const inRoot = [...beneath, ...calls]
      .toSorted(
        (left, right) =>
          compareCanonicalText(left.row.updatedAt, right.row.updatedAt) ||
          left.position - right.position,
      )
      .map(({ row }) => row)
    const startedElsewhere = yield* rowsBeneath({
      database,
      held: new Set([input.parent.taskId, ...inRoot.map((row) => row.taskId)]),
      taskIds: input.childTaskIds,
    })
    const tasks = yield* withTaskAttempts({
      database,
      tasks: yield* storedTasksOfRows(database, [
        ...inRoot,
        ...startedElsewhere,
      ]),
    })
    const read = new Map<string, ReadonlyArray<ConversationItem>>()
    const itemsOf = (taskId: string) =>
      Effect.gen(function* () {
        const cached = read.get(taskId)
        if (cached !== undefined) return cached
        const items = yield* input.conversations
          .taskConversation({ taskId })
          .pipe(
            Effect.catchIf(
              (cause) => cause.code === "place_missing",
              () => Effect.succeed<ReadonlyArray<ConversationItem>>([]),
            ),
          )
        read.set(taskId, items)
        return items
      })
    return { tasks, itemsOf } satisfies TaskSendFacts
  })
}

function callsOf(input: {
  readonly facts: TaskSendFacts
  readonly parent: TaskRecord
  readonly childTaskId: string
}) {
  return input.facts.tasks.filter(
    (task) =>
      task.taskId !== input.parent.taskId &&
      task.dependsOn.some((edge) => edge.taskId === input.childTaskId),
  )
}

function turnsOf(items: ReadonlyArray<ConversationItem>) {
  return items.flatMap((item) =>
    item.kind === "turn" && item.turn !== null ? [item.turn] : [],
  )
}

export function sentMarksFrom(input: {
  readonly facts: TaskSendFacts
  readonly parent: TaskRecord
  readonly childTaskIds: ReadonlyArray<string>
  readonly taskQueries: Pick<TaskQueryApi, "getTask">
}) {
  return Effect.gen(function* () {
    const marks = new Map<string, SentMarks>()
    if (input.childTaskIds.length === 0) return marks
    const origin = yield* originConversation({
      task: input.parent,
      taskQueries: input.taskQueries,
    })
    const conversation = canonicalJson(origin)
    const waiter: Pick<SentMarks, "waiter"> =
      input.parent.rootRef.taskId === input.parent.taskId
        ? {}
        : { waiter: origin.kind === "channel" ? "chat" : "thread" }
    for (const childTaskId of input.childTaskIds) {
      const subtree = subtreeOf({
        rootId: childTaskId,
        tasks: input.facts.tasks,
      })
      const sentHere = (destination: MessageDestination) =>
        canonicalJson(destination) === conversation
      const sentInThread = (destination: MessageDestination) =>
        destination.kind === "conversation" &&
        subtree.includes(destination.taskId)
      let here = false
      let thread = false
      let last = false
      const files: Array<SentMarks["files"][number]> = []
      for (const taskId of subtree) {
        const items = yield* input.facts.itemsOf(taskId)
        for (const item of items)
          if (
            item.kind === "message" &&
            item.value.taskId === taskId &&
            !sentHere(item.value.destination)
          )
            for (const file of item.files)
              if (!files.some((held) => held.sha256 === file.sha256))
                files.push({
                  taskId,
                  name: file.name,
                  mediaType: file.mediaType,
                  sha256: file.sha256,
                })
        if (
          items.some(
            (item) =>
              spoken(item) ||
              (item.kind === "message" && sentHere(item.value.destination)),
          )
        )
          here = true
        if (
          items.some(
            (item) =>
              item.kind === "message" && sentInThread(item.value.destination),
          )
        )
          thread = true
        if (taskId === childTaskId) {
          const acts = items.filter(
            (item) =>
              item.kind === "message" ||
              item.kind === "tool_call" ||
              spoken(item),
          )
          last =
            items.some(spoken) ||
            Option.match(Option.fromUndefinedOr(acts.at(-1)), {
              onNone: () => false,
              onSome: isSend,
            })
        }
      }
      let heardOnCall = false
      for (const call of callsOf({ ...input, childTaskId }))
        if (
          liveCallTakesResult({
            call,
            turns: turnsOf(yield* input.facts.itemsOf(call.taskId)),
            resultOfTaskId: childTaskId,
          })
        )
          heardOnCall = true
      marks.set(
        childTaskId,
        heardOnCall
          ? { ...waiter, here: true, thread, last: true, files }
          : { ...waiter, here, thread, last, files },
      )
    }
    return marks
  })
}

export function endedCallMissed(input: {
  readonly facts: TaskSendFacts
  readonly parent: TaskRecord
  readonly childTaskId: string
  readonly since: number
}) {
  return Effect.gen(function* () {
    for (const call of callsOf(input)) {
      const turns = turnsOf(yield* input.facts.itemsOf(call.taskId))
      const endedSince = turns.some(
        (turn) =>
          callEndOf(turn) !== undefined &&
          Date.parse(turn.appendedAt) > input.since,
      )
      if (
        endedSince &&
        !liveCallTakesResult({
          call,
          turns,
          resultOfTaskId: input.childTaskId,
        })
      )
        return true
    }
    return false
  })
}

export function childSentMarks(input: {
  readonly parent: TaskRecord
  readonly childTaskIds: ReadonlyArray<string>
  readonly taskQueries: Pick<TaskQueryApi, "getTask">
  readonly conversations: Pick<ConversationReaderApi, "taskConversation">
}) {
  return Effect.gen(function* () {
    if (input.childTaskIds.length === 0) return new Map<string, SentMarks>()
    return yield* sentMarksFrom({
      ...input,
      facts: yield* taskSendFacts(input),
    })
  })
}
