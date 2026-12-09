import {
  ConversationMatchSchema,
  conversationImages,
  matchesConversation,
  textOccurrences,
  type Conversation,
  type ScriptedModelArrival,
  type ScriptedModelRequest,
  type ScriptedModelServer,
  type ScriptedStep,
  type CacheReuse,
  type StatedUsage,
} from "#environment-driver/model-server"
import { Effect, Option, Schema } from "effect"

const SUMMARY_LIMIT = 128
export const GATEWAY_TASK_FOLDER_DEADLINE = "10 seconds"

export const ModelRequestSelectionSchema = Schema.Struct({
  taskId: Schema.optional(Schema.NonEmptyString),
  taskIds: Schema.optional(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(64)),
  ),
  match: Schema.optional(ConversationMatchSchema),
  occurrencesOf: Schema.optional(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(8)),
  ),
})
type ModelRequestSelection = typeof ModelRequestSelectionSchema.Type

type Arrival = {
  readonly requestId: string
  readonly receivedAt: number
  readonly gateway: string | null
  readonly taskId: string | null
  readonly conversation: Conversation
}

export function selectsModelRequests(selection: ModelRequestSelection) {
  return (
    selection.taskId !== undefined ||
    selection.taskIds !== undefined ||
    selection.match !== undefined ||
    selection.occurrencesOf !== undefined
  )
}

function asksForTaskFolder(
  conversation: Conversation,
  taskFolder: ReadonlyArray<string>,
) {
  return conversation.messages.some(
    (message) =>
      message.role === "user" &&
      message.parts.some(
        (part) =>
          part.kind === "text" &&
          taskFolder.some((folder) => part.text.includes(folder)),
      ),
  )
}

type TaskFolders = {
  readonly taskId: string
  readonly folders: ReadonlyArray<string>
}

export type GatewayTaskFolderReader = {
  readonly gateway: string
  readonly read: (
    taskId: string,
  ) => Effect.Effect<Option.Option<ReadonlyArray<string>>>
}

function readGatewayTaskFolders(
  reader: GatewayTaskFolderReader,
  taskIds: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const folders = new Map<string, ReadonlyArray<string>>()
    for (const taskId of taskIds) {
      const read = yield* reader.read(taskId)
      if (Option.isNone(read)) return { answered: false, folders }
      folders.set(taskId, read.value)
    }
    return { answered: true, folders }
  }).pipe(Effect.map((read) => ({ gateway: reader.gateway, ...read })))
}

function readTaskFolders(
  readers: ReadonlyArray<GatewayTaskFolderReader>,
  taskIds: ReadonlyArray<string>,
) {
  return Effect.forEach(
    readers,
    (reader) => readGatewayTaskFolders(reader, taskIds),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map((read) => ({
      listed: taskIds.map(
        (taskId): TaskFolders => ({
          taskId,
          folders: read.flatMap((gateway) => gateway.folders.get(taskId) ?? []),
        }),
      ),
      unavailable: read.flatMap((gateway) =>
        gateway.answered ? [] : [gateway.gateway],
      ),
    })),
  )
}

type Replied = {
  readonly requestId: string
  readonly conversation: Conversation
  readonly reply: ReadonlyArray<ScriptedStep>
}

type RequestLineage = {
  readonly find: <A>(
    conversation: Conversation,
    pick: (link: Conversation) => A | undefined,
  ) => A | undefined
}

export function requestLineage(
  replied: ReadonlyArray<Replied>,
): RequestLineage {
  const madeBy = new Map<string, Replied>()
  for (const request of replied)
    for (const step of request.reply)
      if (step.kind === "tool_call") madeBy.set(step.id, request)
  const continued = (conversation: Conversation) =>
    conversation.messages
      .flatMap((message) => message.parts)
      .flatMap((part) =>
        part.kind === "tool_call" || part.kind === "tool_result"
          ? [madeBy.get(part.id)]
          : [],
      )
      .findLast((made) => made !== undefined)
  const find: RequestLineage["find"] = (conversation, pick) => {
    const walked = new Set<string>()
    const walk = (link: Conversation): ReturnType<typeof pick> => {
      const found = pick(link)
      if (found !== undefined) return found
      const earlier = continued(link)
      if (earlier === undefined || walked.has(earlier.requestId))
        return undefined
      walked.add(earlier.requestId)
      return walk(earlier.conversation)
    }
    return walk(conversation)
  }
  return { find }
}

export function askedByTask(
  arrival: Pick<Arrival, "taskId" | "conversation">,
  taskId: string,
) {
  return arrival.taskId === taskId && arrival.conversation.messages.length > 0
}

export function belongsToTaskFolder(
  lineage: RequestLineage,
  conversation: Conversation,
  taskFolder: ReadonlyArray<string>,
) {
  return (
    lineage.find(conversation, (link) =>
      asksForTaskFolder(link, taskFolder) ? true : undefined,
    ) === true
  )
}

export function withoutBody(input: {
  readonly arrivals: ReadonlyArray<ScriptedModelArrival>
  readonly answered: ReadonlyArray<ScriptedModelRequest>
}) {
  const kept = new Set(input.answered.map((request) => request.requestId))
  return input.arrivals.filter(
    (arrival) => arrival.status !== null && !kept.has(arrival.requestId),
  )
}

export function readModelRequests(
  model: Pick<
    ScriptedModelServer,
    "requests" | "unanswered" | "arrivals" | "arrivalsForgotten"
  >,
  selection: ModelRequestSelection,
  scope: "held" | "arrived",
  readers: ReadonlyArray<GatewayTaskFolderReader>,
) {
  return Effect.gen(function* () {
    const reading = yield* readTaskFolders(readers, [
      ...new Set([
        ...(selection.taskId === undefined ? [] : [selection.taskId]),
        ...(selection.taskIds ?? []),
      ]),
    ])
    const foldersOf = (taskId: string) =>
      reading.listed.find((task) => task.taskId === taskId)?.folders ?? []
    const unanswered = yield* model.unanswered
    const answered = yield* model.requests
    const arrivals = scope === "held" ? [] : yield* model.arrivals
    const known = new Set([
      ...answered.map((request) => request.requestId),
      ...unanswered.map((request) => request.requestId),
    ])
    const cutOff = arrivals.filter(
      (arrival) =>
        arrival.status === null &&
        !known.has(arrival.requestId) &&
        (selection.taskId === undefined || arrival.taskId === selection.taskId),
    )
    return summarizeModelRequests({
      cutOff,
      selection,
      taskFolder:
        selection.taskId === undefined
          ? undefined
          : foldersOf(selection.taskId),
      listed: (selection.taskIds ?? []).map((taskId) => ({
        taskId,
        folders: foldersOf(taskId),
      })),
      unavailable: reading.unavailable,
      lineage: requestLineage(answered),
      evicted:
        scope === "held"
          ? []
          : withoutBody({ arrivals: yield* model.arrivals, answered }),
      forgotten: scope === "held" ? 0 : yield* model.arrivalsForgotten,
      unanswered:
        scope === "held"
          ? unanswered.filter((request) => request.held)
          : unanswered,
      answered: scope === "held" ? [] : answered,
    })
  })
}

function summarizeModelRequests(input: {
  readonly cutOff: ReadonlyArray<ScriptedModelArrival>
  readonly selection: ModelRequestSelection
  readonly taskFolder: ReadonlyArray<string> | undefined
  readonly listed: ReadonlyArray<TaskFolders>
  readonly unavailable: ReadonlyArray<string>
  readonly lineage: RequestLineage
  readonly evicted: ReadonlyArray<ScriptedModelArrival>
  readonly forgotten: number
  readonly unanswered: ReadonlyArray<Arrival & { readonly held: boolean }>
  readonly answered: ReadonlyArray<
    Arrival & {
      readonly status: number
      readonly model: string | undefined
      readonly matchedRuleId?: string
      readonly cache?: CacheReuse
      readonly usage?: StatedUsage | null
    }
  >
}) {
  const taskOf = (arrival: Arrival) =>
    input.lineage.find(
      arrival.conversation,
      (link) =>
        input.listed.find((task) => asksForTaskFolder(link, task.folders))
          ?.taskId,
    ) ??
    input.listed.find((task) => askedByTask(arrival, task.taskId))?.taskId ??
    null
  const selected = (arrival: Arrival) =>
    (input.taskFolder === undefined ||
      (input.selection.taskId !== undefined &&
        askedByTask(arrival, input.selection.taskId)) ||
      belongsToTaskFolder(
        input.lineage,
        arrival.conversation,
        input.taskFolder,
      )) &&
    (input.selection.taskIds === undefined || taskOf(arrival) !== null) &&
    (input.selection.match === undefined ||
      matchesConversation(arrival.conversation, input.selection.match))
  const describe = (arrival: Arrival) => ({
    requestId: arrival.requestId,
    taskId: input.selection.taskId ?? taskOf(arrival),
    gateway: arrival.gateway,
    receivedAt: arrival.receivedAt,
    messages: arrival.conversation.messages.length,
    images: conversationImages(arrival.conversation),
    occurrences: (input.selection.occurrencesOf ?? []).map((text) => ({
      text,
      count: textOccurrences(arrival.conversation, text),
    })),
  })
  const answered = input.answered.filter(selected)
  const recorded = new Set(answered.map((request) => request.requestId))
  const unanswered = input.unanswered.filter(
    (request) => selected(request) && !recorded.has(request.requestId),
  )
  const requests = [
    ...answered.map((request) => ({
      ...describe(request),
      state: "answered",
      status: request.status,
      model: request.model ?? null,
      matchedRuleId: request.matchedRuleId ?? null,
      cache: request.cache ?? null,
      usage: request.usage ?? null,
    })),
    ...unanswered.map((request) => ({
      ...describe(request),
      state: request.held ? "held" : "answering",
      status: null,
      model: null,
      matchedRuleId: null,
      cache: null,
      usage: null,
    })),
  ].sort((left, right) => left.receivedAt - right.receivedAt)
  return {
    source: "scripted_model_server",
    count: requests.length,
    answered: answered.length,
    unanswered: unanswered.length,
    evicted: input.evicted.length + input.forgotten,
    evictedRequests: input.evicted.slice(-SUMMARY_LIMIT).map((arrival) => ({
      requestId: arrival.requestId,
      taskId: arrival.taskId,
      gateway: arrival.gateway,
      receivedAt: arrival.receivedAt,
    })),
    cutOff: input.cutOff.length,
    cutOffRequests: input.cutOff.slice(-SUMMARY_LIMIT).map((arrival) => ({
      requestId: arrival.requestId,
      taskId: arrival.taskId,
      gateway: arrival.gateway,
      receivedAt: arrival.receivedAt,
    })),
    unavailable: input.unavailable,
    truncated: requests.length > SUMMARY_LIMIT,
    requests: requests.slice(-SUMMARY_LIMIT),
  }
}
