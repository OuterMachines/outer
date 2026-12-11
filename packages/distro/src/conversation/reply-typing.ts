import {
  GatewayEventBus,
  type GatewayEventBusApi,
} from "@outer/gate/contracts/event-bus"
import type { ModelTurnEvent } from "@outer/gate/contracts/model"
import {
  RUNTIME_EVENT_TASK_REPLY_TYPING,
  type TaskReplyTyping,
} from "@outer/gate/contracts/runtime-rpc"
import {
  TASK_THREAD_ANCHOR_KEY,
  TaskThreadAnchorSchema,
} from "@outer/gate/contracts/task-transcript"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, sql } from "drizzle-orm"
import { Cause, Effect, Option, Predicate, Schema } from "effect"
import { conversationTurnKind } from "#outer/conversation/conversation-kinds"
import { restoredConversationOf } from "#outer/conversation/conversation-reader"
import { personLineThread } from "#outer/conversation/person-line"
import { consumedInputsOfAttempt } from "#outer/execution-core/rows"
import { readSpaceReaders } from "#outer/journal/read"
import {
  outerRecords,
  recordEntryValuePath,
  recordTakesEffect,
} from "#outer/lead/records-schema"
import { createRuntimeEvent } from "#outer/runtime/events"
import { OuterChannelRepository } from "#outer/runtime/channel-repository"
import { publishToTaskSpaceReaders } from "#outer/spaces/space-reader-events"
import { publishChannelTyping } from "#outer/task/emission/channel-runtime-delivery"
import {
  originDelivery,
  storedTask,
  taskDeliveryOf,
} from "#outer/task/composition/task-delivery"
import type { StoredTask } from "#outer/task/persistence/task-attempts"

export type ReplyTypingExplicitDestination =
  | { readonly kind: "app" }
  | { readonly kind: "channel_name"; readonly channel: string }
  | {
      readonly kind: "channel"
      readonly channel: string
      readonly thread: string
    }

type ReplyTypingTarget =
  | { readonly kind: "app" }
  | {
      readonly kind: "channel"
      readonly personId: string
      readonly chatJid: string
    }

const activeTargetsByBus = new WeakMap<
  GatewayEventBusApi,
  Map<string, ReplyTypingTarget>
>()
const clearedKeysByBus = new WeakMap<GatewayEventBusApi, Set<string>>()
const CLEARED_KEYS_LIMIT = 512

function activeTargetsFor(bus: GatewayEventBusApi) {
  let targets = activeTargetsByBus.get(bus)
  if (targets === undefined) {
    targets = new Map()
    activeTargetsByBus.set(bus, targets)
  }
  return targets
}

function clearedKeysFor(bus: GatewayEventBusApi) {
  let cleared = clearedKeysByBus.get(bus)
  if (cleared === undefined) {
    cleared = new Set()
    clearedKeysByBus.set(bus, cleared)
  }
  return cleared
}

function rememberClearedKey(cleared: Set<string>, key: string) {
  if (cleared.size >= CLEARED_KEYS_LIMIT) {
    const oldest = cleared.values().next().value
    if (oldest !== undefined) cleared.delete(oldest)
  }
  cleared.add(key)
}

function typingSignalKey(
  signal: Pick<TaskReplyTyping, "taskId" | "attemptId" | "toolCallId">,
) {
  return `${signal.taskId}\0${signal.attemptId}\0${signal.toolCallId}`
}

function sameTypingTarget(
  left: ReplyTypingTarget,
  right: Option.Option<ReplyTypingTarget>,
) {
  if (Option.isNone(right)) return false
  if (left.kind !== right.value.kind) return false
  if (left.kind === "app") return true
  return (
    right.value.kind === "channel" &&
    left.personId === right.value.personId &&
    left.chatJid === right.value.chatJid
  )
}

const decodeThreadAnchor = Schema.decodeUnknownOption(TaskThreadAnchorSchema)

function turnColumn(path: `$.${string}`) {
  return sql<
    string | null
  >`json_extract(${outerRecords.recordJson}, ${recordEntryValuePath(path)})`
}

function readTurnChannelSource(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
  readonly turnId: string
}) {
  return Effect.gen(function* () {
    const row = yield* input.database.db
      .select({
        fromKind: turnColumn("$.frame.origin.from.kind"),
        thread: turnColumn("$.frame.origin.from.thread"),
        authorKind: sql<
          string | null
        >`json_extract(${outerRecords.recordJson}, '$.body.value.author.kind')`,
      })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.scopeKind, "space"),
          eq(outerRecords.scopeIdentityId, input.task.identity.spaceId),
          eq(outerRecords.recordFamily, "conversation"),
          inArray(outerRecords.recordSchemaVersion, [
            ...conversationTurnKind.recordSchemaVersions,
          ]),
          eq(outerRecords.recordRef, input.task.taskId),
          sql`${turnColumn("$.turnId")} = ${input.turnId}`,
          recordTakesEffect,
        ),
      )
      .orderBy(desc(outerRecords.position))
      .limit(1)
      .get()
    if (row !== undefined) {
      return {
        fromKind: row.fromKind,
        thread: row.thread,
        authorKind: row.authorKind,
      }
    }
    const restored = restoredConversationOf(input.task.metadata)?.turns.find(
      (turn) => turn.turnId === input.turnId,
    )
    if (restored === undefined) return undefined
    const restoredRow = yield* input.database.db
      .select({
        fromKind: turnColumn("$.frame.origin.from.kind"),
        thread: turnColumn("$.frame.origin.from.thread"),
        authorKind: sql<
          string | null
        >`json_extract(${outerRecords.recordJson}, '$.body.value.author.kind')`,
      })
      .from(outerRecords)
      .where(
        and(eq(outerRecords.recordId, restored.entryId), recordTakesEffect),
      )
      .limit(1)
      .get()
    if (restoredRow === undefined) return undefined
    return {
      fromKind: restoredRow.fromKind,
      thread: restoredRow.thread,
      authorKind: restoredRow.authorKind,
    }
  })
}

function resolveReplyTypingTarget(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly signal: TaskReplyTyping
  readonly destination?: ReplyTypingExplicitDestination | undefined
}) {
  return Effect.gen(function* () {
    const getTask = (taskId: string) => storedTask(input.database, taskId)
    const task = yield* getTask(input.signal.taskId)
    if (Option.isNone(task)) return Option.none<ReplyTypingTarget>()
    const personId = task.value.identity.personId
    if (input.destination !== undefined) {
      if (input.destination.kind === "app")
        return Option.some<ReplyTypingTarget>({ kind: "app" })
      if (input.destination.kind === "channel")
        return Option.some<ReplyTypingTarget>({
          kind: "channel",
          personId,
          chatJid: input.destination.thread,
        })
      const thread = yield* personLineThread({
        database: input.database,
        spaceId: task.value.identity.spaceId,
        personId,
        channel: input.destination.channel,
      })
      return thread === undefined
        ? Option.none<ReplyTypingTarget>()
        : Option.some<ReplyTypingTarget>({
            kind: "channel",
            personId,
            chatJid: thread,
          })
    }
    const consumed = yield* consumedInputsOfAttempt(
      input.signal.attemptId,
    ).pipe(Effect.provideService(SqliteGatewayDatabase, input.database))
    const answeringTurn = consumed.findLast((entry) => entry.kind === "turn")
    if (answeringTurn !== undefined) {
      const turn = yield* readTurnChannelSource({
        database: input.database,
        task: task.value,
        turnId: answeringTurn.ref,
      })
      if (
        turn?.fromKind === "channel" &&
        turn.thread !== null &&
        turn.thread.trim().length > 0
      )
        return Option.some<ReplyTypingTarget>({
          kind: "channel",
          personId,
          chatJid: turn.thread,
        })
      if (turn?.authorKind === "person")
        return Option.some<ReplyTypingTarget>({ kind: "app" })
    }
    if (Option.isSome(taskDeliveryOf(task.value))) {
      const origin = yield* originDelivery({
        task: task.value,
        taskQueries: { getTask },
      })
      return Option.map(
        origin,
        (found): ReplyTypingTarget => ({
          kind: "channel",
          personId,
          chatJid: found.delivery.thread,
        }),
      )
    }
    const attempt = task.value.attempts.find(
      (entry) => entry.attemptId === input.signal.attemptId,
    )
    const resultTaskId = attempt?.dependencyResults?.at(-1)?.taskId
    if (resultTaskId !== undefined) {
      const child = yield* getTask(resultTaskId)
      const anchor = Option.isSome(child)
        ? Option.getOrUndefined(
            decodeThreadAnchor(child.value.metadata?.[TASK_THREAD_ANCHOR_KEY]),
          )
        : undefined
      if (anchor?.taskId === task.value.taskId) {
        const turn = yield* readTurnChannelSource({
          database: input.database,
          task: task.value,
          turnId: anchor.turnId,
        })
        if (
          turn?.fromKind === "channel" &&
          turn.thread !== null &&
          turn.thread.trim().length > 0
        )
          return Option.some<ReplyTypingTarget>({
            kind: "channel",
            personId,
            chatJid: turn.thread,
          })
      }
    }
    return Option.some<ReplyTypingTarget>({ kind: "app" })
  })
}

export const makeReplyTypingPublisher = Effect.gen(function* () {
  const bus = yield* Effect.serviceOption(GatewayEventBus)
  const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
  const channels = yield* Effect.serviceOption(OuterChannelRepository)
  return (
    signal: TaskReplyTyping,
    destination?: ReplyTypingExplicitDestination,
  ): Effect.Effect<void> => {
    if (Option.isNone(bus) || Option.isNone(database)) return Effect.void
    const publishTo = (target: ReplyTypingTarget, active: boolean) => {
      if (target.kind === "channel") {
        if (Option.isNone(channels)) return Effect.void
        return publishChannelTyping({
          eventBus: bus.value,
          channels: channels.value,
          personId: target.personId,
          chatJid: target.chatJid,
          isTyping: active,
          outboundId: `reply-typing:${signal.taskId}/${signal.toolCallId}/${active ? "on" : "off"}`,
          source: "conversation",
        }).pipe(Effect.asVoid)
      }
      return publishToTaskSpaceReaders({
        bus: bus.value,
        database: database.value,
        reader: {
          spaceReaders: (spaceId) => readSpaceReaders(database.value, spaceId),
        },
        taskId: signal.taskId,
        event: ({ personId, spaceId }) =>
          createRuntimeEvent({
            personId,
            spaceId,
            type: RUNTIME_EVENT_TASK_REPLY_TYPING,
            source: "conversation",
            properties: { ...signal, active },
          }),
      })
    }
    const activeTargets = activeTargetsFor(bus.value)
    const clearedKeys = clearedKeysFor(bus.value)
    const key = typingSignalKey(signal)
    return Effect.gen(function* () {
      if (signal.active) {
        clearedKeys.delete(key)
        const target = yield* resolveReplyTypingTarget({
          database: database.value,
          signal,
          destination,
        })
        const previous = activeTargets.get(key)
        if (previous !== undefined && sameTypingTarget(previous, target)) return
        if (previous !== undefined) {
          activeTargets.delete(key)
          yield* publishTo(previous, false)
        }
        if (Option.isNone(target)) return
        activeTargets.set(key, target.value)
        yield* publishTo(target.value, true)
        return
      }
      const previous = activeTargets.get(key)
      if (previous !== undefined) {
        activeTargets.delete(key)
        rememberClearedKey(clearedKeys, key)
        yield* publishTo(previous, false)
        return
      }
      if (clearedKeys.has(key) || destination === undefined) return
      rememberClearedKey(clearedKeys, key)
      const fallback = yield* resolveReplyTypingTarget({
        database: database.value,
        signal,
        destination,
      })
      if (Option.isSome(fallback)) yield* publishTo(fallback.value, false)
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "The reply typing update could not be published.",
              cause,
            ),
      ),
    )
  }
})

const ExplicitReplyInputSchema = Schema.Struct({
  channel: Schema.optional(Schema.Unknown),
  to: Schema.optional(
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("channel"),
        channel: Schema.NonEmptyString,
        thread: Schema.NonEmptyString,
      }),
      Schema.Struct({
        kind: Schema.Literal("conversation"),
        taskId: Schema.NonEmptyString,
      }),
    ]),
  ),
})
const decodeExplicitReplyInput = Schema.decodeUnknownOption(
  ExplicitReplyInputSchema,
)
const decodeExplicitReplyJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(ExplicitReplyInputSchema),
)

function explicitDestinationOf(
  input: unknown,
): ReplyTypingExplicitDestination | undefined {
  const decoded = Predicate.isString(input)
    ? decodeExplicitReplyJson(input)
    : decodeExplicitReplyInput(input)
  if (Option.isNone(decoded)) return undefined
  if (
    Predicate.isString(decoded.value.channel) &&
    decoded.value.channel.trim().length > 0
  )
    return { kind: "channel_name", channel: decoded.value.channel.trim() }
  if (decoded.value.to?.kind === "channel")
    return {
      kind: "channel",
      channel: decoded.value.to.channel,
      thread: decoded.value.to.thread,
    }
  if (decoded.value.to?.kind === "conversation") return { kind: "app" }
  return undefined
}

const ToolPartSchema = Schema.Struct({
  type: Schema.Literal("tool"),
  tool: Schema.String,
  callID: Schema.NonEmptyString,
  state: Schema.optional(
    Schema.Struct({ input: Schema.optional(Schema.Json) }),
  ),
})
const StartedToolSchema = Schema.Struct({
  type: Schema.Literal("part.started"),
  fields: Schema.Struct({
    metadata: Schema.fromJsonString(ToolPartSchema),
    input: Schema.optional(Schema.String),
  }),
})
const CompletedToolSchema = Schema.Struct({
  type: Schema.Literal("part.completed"),
  final: ToolPartSchema,
})

export const isReplyTool = (name: string) =>
  name === "send_message" ||
  name === "mcp__outer__send_message" ||
  name === "outer_send_message" ||
  name === "outer/send_message"

export const makeReplyTypingObserver = (input: {
  readonly taskId: string
  readonly attemptId: string
  readonly publish: (
    signal: TaskReplyTyping,
    destination?: ReplyTypingExplicitDestination,
  ) => Effect.Effect<void>
}) => {
  const active = new Set<string>()
  const update = (
    toolCallId: string,
    typing: boolean,
    destination?: ReplyTypingExplicitDestination,
  ) =>
    Effect.suspend(() => {
      if (typing && active.has(toolCallId) && destination === undefined)
        return Effect.void
      if (!typing && !active.has(toolCallId)) return Effect.void
      if (typing) active.add(toolCallId)
      else active.delete(toolCallId)
      return input.publish(
        {
          taskId: input.taskId,
          attemptId: input.attemptId,
          toolCallId,
          active: typing,
        },
        destination,
      )
    })
  return {
    update,
    model: (event: ModelTurnEvent) =>
      event.kind === "tool_call_delta" &&
      event.name !== undefined &&
      isReplyTool(event.name)
        ? update(event.toolCallId, true)
        : Effect.void,
    harness: (event: unknown) => {
      const started = Schema.decodeUnknownOption(StartedToolSchema)(event)
      if (
        Option.isSome(started) &&
        isReplyTool(started.value.fields.metadata.tool)
      ) {
        const destination = explicitDestinationOf(
          started.value.fields.input ??
            started.value.fields.metadata.state?.input,
        )
        return update(started.value.fields.metadata.callID, true, destination)
      }
      const completed = Schema.decodeUnknownOption(CompletedToolSchema)(event)
      return Option.isSome(completed)
        ? update(completed.value.final.callID, false)
        : Effect.void
    },
    clear: Effect.suspend(() =>
      Effect.forEach([...active], (id) => update(id, false), { discard: true }),
    ),
  }
}
