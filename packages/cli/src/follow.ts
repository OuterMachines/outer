import { inspectionEvents } from "@outer/api-client/inspector/transport"
import { TaskBudgetUseSchema } from "@outer/gate/contracts/task-execution"
import {
  TaskTranscriptSchema,
  type TaskTranscriptItem,
} from "@outer/gate/contracts/task-transcript"
import { Clock, Effect, Option, Schema, Stream } from "effect"
import {
  bold,
  cliError,
  dim,
  NOT_SIGNED_IN,
  writeErr,
  writeJson,
  writeOut,
} from "#cli/output"
import { decodeData, type Session } from "#cli/session"

const TaskStatusSchema = Schema.Struct({
  task: Schema.Struct({
    status: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    budgetUse: Schema.optional(Schema.Array(TaskBudgetUseSchema)),
    settlement: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          terminalOutcome: Schema.optional(
            Schema.Struct({ summary: Schema.optional(Schema.String) }),
          ),
        }),
      ),
    ),
  }),
})

const FINISHED = new Set(["settled", "done", "up_to_date", "watching"])
const FAILED = new Set(["failed", "canceled", "stopped"])

export function readTaskStatus(session: Session, taskId: string) {
  return session
    .call("task.get", { path: { taskId } })
    .pipe(Effect.flatMap((data) => decodeData(TaskStatusSchema, data)))
}

export function readTranscript(
  session: Session,
  taskId: string,
  after: string | undefined,
) {
  return session
    .call(
      "task.transcript",
      after === undefined
        ? { path: { taskId } }
        : { path: { taskId }, query: { after } },
    )
    .pipe(Effect.flatMap((data) => decodeData(TaskTranscriptSchema, data)))
}

type FollowOutput = {
  readonly json: boolean
  readonly color: boolean
}

function describeItem(item: TaskTranscriptItem, output: FollowOutput) {
  switch (item.kind) {
    case "turn":
      return item.person === undefined
        ? undefined
        : {
            stream: "err" as const,
            text: dim(`> ${item.summary}`, output.color),
          }
    case "message":
      return item.text === null
        ? undefined
        : { stream: "out" as const, text: item.text }
    case "tool_call":
      return {
        stream: "err" as const,
        text: dim(
          `· ${item.name} ${item.status} ${(item.durationMs / 1000).toFixed(1)} s`,
          output.color,
        ),
      }
    default:
      return undefined
  }
}

function itemEvent(item: TaskTranscriptItem): Schema.Json | undefined {
  switch (item.kind) {
    case "turn":
      return {
        type: "turn",
        taskId: item.taskId,
        at: item.authoredAt,
        text: item.summary,
        fromPerson: item.person !== undefined,
      }
    case "message":
      return {
        type: "message",
        taskId: item.taskId,
        at: item.authoredAt,
        text: item.text,
      }
    case "tool_call":
      return {
        type: "tool",
        taskId: item.taskId,
        at: item.authoredAt,
        name: item.name,
        status: item.status,
        durationMs: item.durationMs,
      }
    default:
      return undefined
  }
}

function emitItem(item: TaskTranscriptItem, output: FollowOutput) {
  if (output.json) {
    const event = itemEvent(item)
    return event === undefined ? Effect.void : writeJson(event)
  }
  const line = describeItem(item, output)
  if (line === undefined) return Effect.void
  return line.stream === "out" ? writeOut(line.text) : writeErr(line.text)
}

export function followTask(input: {
  readonly session: Session
  readonly taskId: string
  readonly since?: number
  readonly output: FollowOutput
}) {
  return Effect.gen(function* () {
    const { session, taskId, output } = input
    if (session.token === undefined)
      return yield* cliError("not_signed_in", NOT_SIGNED_IN)
    const connection = {
      origin: session.connection.gatewayUrl,
      token: session.token,
    }
    let cursor: string | undefined = undefined
    const since = input.since ?? 0
    const isNew = (at: string) => Date.parse(at) >= since
    let printedMessage = false
    let announcedWaiting = false
    const shownThreads = new Set<string>()
    const emittedItems = new Set<string>()
    const unseenTurns = new Set<string>()
    const step = Effect.gen(function* () {
      const transcript = yield* readTranscript(session, taskId, cursor)
      cursor = transcript.cursor
      for (const item of transcript.items) {
        const itemKey = `${item.entryRef.kind}:${item.entryRef.taskId}:${item.entryRef.evidenceId}`
        if (item.kind === "turn" && item.person !== undefined) {
          if (!item.seen) unseenTurns.add(itemKey)
          else unseenTurns.delete(itemKey)
        }
        if (!isNew(item.authoredAt)) continue
        if (emittedItems.has(itemKey)) continue
        emittedItems.add(itemKey)
        if (item.kind === "message" && item.text !== null) printedMessage = true
        yield* emitItem(item, output)
      }
      for (const thread of transcript.threads) {
        if (shownThreads.has(thread.taskId)) continue
        shownThreads.add(thread.taskId)
        if (!isNew(thread.createdAt)) continue
        yield* output.json
          ? writeJson({ type: "thread", taskId: thread.taskId, parent: taskId })
          : writeErr(
              dim(
                `↳ child task ${thread.taskId}: outer task follow ${thread.taskId}`,
                output.color,
              ),
            )
      }
      const view = yield* readTaskStatus(session, taskId)
      const status = view.task.status ?? "running"
      if (status === "waiting" && !announcedWaiting) {
        announcedWaiting = true
        yield* output.json
          ? writeJson({ type: "waiting", taskId })
          : writeErr(
              dim(
                "Waiting: it may be asking you something in Outer.",
                output.color,
              ),
            )
      }
      if (status !== "waiting") announcedWaiting = false
      if (unseenTurns.size > 0) return Option.none<string>()
      if (FINISHED.has(status) || FAILED.has(status)) {
        const summary = view.task.settlement?.terminalOutcome?.summary
        if (!printedMessage && summary !== undefined && !output.json)
          yield* writeOut(summary)
        return Option.some(status)
      }
      return Option.none<string>()
    })
    const first = yield* step
    let finished = first
    while (Option.isNone(finished)) {
      const ticks = Stream.tick("2 seconds").pipe(Stream.map(() => undefined))
      const events = inspectionEvents(
        connection,
        `/gateway/v1/internal/tasks/${encodeURIComponent(taskId)}/inspection/watch`,
      ).pipe(
        Stream.map(() => undefined),
        Stream.catch(() => Stream.empty),
      )
      finished = yield* Stream.merge(events, ticks).pipe(
        Stream.mapEffect(() => step),
        Stream.filter(Option.isSome),
        Stream.runHead,
        Effect.map(Option.flatten),
      )
    }
    const status = finished.value
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    if (output.json) yield* writeJson({ type: "finished", taskId, status, at })
    else
      yield* writeErr(
        dim(`${bold(status, output.color)} · ${taskId}`, output.color),
      )
    if (FAILED.has(status))
      return yield* cliError("task_failed", `The Task ended ${status}.`)
    return status
  })
}
