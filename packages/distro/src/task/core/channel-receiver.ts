import {
  CHANNEL_RECEIVE_RUN_LIMIT_MS,
  CHANNEL_RECEIVE_WINDOW_MS,
  RECEIVE_MESSAGES_TOOL,
  RECEIVE_MESSAGES_TOOL_ADDRESS,
  ReceiveMessagesInputSchema,
  type ReceiveMessagesResult,
  receiveWindowEndsAttempt,
  taskReceivesChannel,
} from "@outer/gate/contracts/channel-receiver"
import type { TaskView } from "@outer/gate/contracts/task"
import { publishedToolInputJsonSchema } from "@outer/gate/contracts/task-tools"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import type { SandboxExecutionSurfaceExecution } from "@outer/services/sandbox"
import {
  decodePublishedCallable,
  type PublishedCallable,
} from "@outer/services/tool"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Duration, Effect, Option } from "effect"
import {
  APP_NOT_CONNECTED,
  type ChannelReceiveEnded,
  ChannelReceiveSockets,
  ChannelReceiveUnavailable,
} from "#outer/apps/channel-receive-sockets"
import {
  watchSeatHeard,
  watchTaskCommits,
} from "#outer/task/core/seat-heard-wait"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import { pluginAwaitingItsAccount } from "#outer/plugins/plugin-set-up-by"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import { PluginRuntimeLifecycleService } from "#outer/runtime/services/plugin-runtime-service"

const ChannelReceiverProviderId = "channel-receiver"

const CATCH_UP_OVERLAP_MS = 60_000
const APP_ARRIVAL_WAIT_MS = 30_000
const APP_FAILURE_RETRY = "1 second"
const SEAT_WRITE_SPACING = "1 second"
const QUICK_FAILURE_MILLIS = 10_000
const SHORTEST_WINDOW_MS = 60_000

export const CANNOT_RECEIVE_HERE =
  "This computer cannot receive for this channel now"
export function receiverCouldNotReceive(
  task: Pick<TaskView, "metadata">,
  summary: string | null | undefined,
) {
  return (
    taskReceivesChannel(task) !== undefined &&
    (summary ?? "").includes(CANNOT_RECEIVE_HERE)
  )
}

const CATCH_UP_WITHIN_MS = 20_000

const receiverCallable = decodePublishedCallable({
  schemaVersion: 1,
  kind: "published_callable",
  protocol: { id: "outer.tool", version: "1.0.0" },
  address: RECEIVE_MESSAGES_TOOL_ADDRESS,
  name: RECEIVE_MESSAGES_TOOL,
  description:
    "Receives this channel's messages on this computer for one window, handing each to the Task it is for, and answers how the window ended. Only a channel's receiver Task has it.",
  effects: "read_only",
  consequence: "inconsequential",
  inputSchema: publishedToolInputJsonSchema(ReceiveMessagesInputSchema),
  outputSchema: {
    type: "object",
    properties: {
      outcome: {
        type: "string",
        enum: [
          "elapsed",
          "stopped",
          "conflict",
          "failed",
          "moved",
          "unavailable",
        ],
      },
      received: { type: "number" },
      summary: { type: "string" },
    },
    required: ["outcome", "received", "summary"],
    additionalProperties: false,
  },
  authority: { kind: "preflight" },
  provenance: {
    publisher: {
      kind: "dynamic_source",
      sourceKind: "runtime_provider",
      sourceId: ChannelReceiverProviderId,
      providerId: ChannelReceiverProviderId,
      sourceAddress: `outer://system/task/dynamic-sources/runtime-provider/${ChannelReceiverProviderId}`,
    },
  },
  visibility: "system",
})

export function receiverPublishedCallables(
  task: Option.Option<Pick<TaskView, "metadata">>,
): ReadonlyArray<PublishedCallable> {
  return Option.isSome(task) && taskReceivesChannel(task.value) !== undefined
    ? [receiverCallable]
    : []
}

export function isReceiverCallable(callable: PublishedCallable) {
  return (
    callable.address === receiverCallable.address &&
    canonicalJson(callable) === canonicalJson(receiverCallable)
  )
}

export function receiverRunLimit(
  task: Pick<TaskView, "metadata">,
  surface: SandboxExecutionSurfaceExecution | undefined,
): SandboxExecutionSurfaceExecution | undefined {
  if (surface === undefined || taskReceivesChannel(task) === undefined)
    return surface
  return {
    ...surface,
    runnerConfig: {
      ...surface.runnerConfig,
      timeoutMs: CHANNEL_RECEIVE_RUN_LIMIT_MS,
    },
  }
}

type ChannelReceiverDependencies = {
  readonly database: SqliteGatewayDatabaseService
  readonly person: (task: StoredTask) => Effect.Effect<string, Error>
  readonly task: (taskId: string) => Effect.Effect<Option.Option<TaskView>>
  readonly seat: (taskId: string) => Effect.Effect<ReceiverSeat>
}

type ReceiverSeat = "here" | "catching_up" | "elsewhere"

const LIVE_ATTEMPT_STATUSES: ReadonlySet<string> = new Set([
  "planned",
  "queued",
  "running",
  "waiting",
  "blocked",
])

function attemptStillLive(task: Pick<TaskView, "attempts">, attemptId: string) {
  const attempt = task.attempts.find(
    (candidate) => candidate.attemptId === attemptId,
  )
  return attempt === undefined || LIVE_ATTEMPT_STATUSES.has(attempt.status)
}

function placeOf(task: Pick<TaskView, "place">) {
  return canonicalJson(task.place ?? null)
}

function catchUpFrom(task: TaskView, attemptId: string) {
  const previous = task.attempts
    .filter((attempt) => attempt.attemptId !== attemptId)
    .map((attempt) => Date.parse(attempt.metrics.time.startedAt))
    .filter(Number.isFinite)
    .reduce((latest, at) => Math.max(latest, at), Number.NEGATIVE_INFINITY)
  return Number.isFinite(previous)
    ? new Date(previous - CATCH_UP_OVERLAP_MS).toISOString()
    : undefined
}

function summaryOf(channelId: string, ended: ChannelReceiveEnded) {
  const counted = `${ended.received} message${ended.received === 1 ? "" : "s"}`
  switch (ended.outcome) {
    case "elapsed":
      return `Received ${counted} on ${channelId} in this window.`
    case "stopped":
      return (
        ended.message ?? `Stopped receiving on ${channelId} after ${counted}.`
      )
    case "conflict":
      return (
        ended.message ??
        `Another computer is receiving for this ${channelId} binding, so this computer stopped.`
      )
    case "failed":
      return ended.message ?? `Receiving on ${channelId} failed.`
  }
  return ended.outcome satisfies never
}

function quietEnd(ended: { readonly output: ReceiveMessagesResult }) {
  return ended.output.outcome === "stopped" || ended.output.outcome === "moved"
}

const result = (value: ReceiveMessagesResult) => ({
  summary: value.summary,
  output: value,
})

export function receiveMessagesHandler(
  dependencies: ChannelReceiverDependencies,
) {
  return (invocation: TaskPublishedToolInvocationInput) =>
    Effect.gen(function* () {
      const taskId = invocation.task.taskId
      const channelId = taskReceivesChannel(invocation.task)
      if (channelId === undefined)
        return yield* Effect.fail(
          new Error("Only a channel's receiver Task receives messages."),
        )
      const sockets = yield* ChannelReceiveSockets
      const read = yield* dependencies.task(taskId)
      if (Option.isNone(read))
        return yield* Effect.fail(
          new Error(`Task ${taskId} is not readable on this computer.`),
        )
      const personId = yield* dependencies.person(invocation.task)
      const startedPlace = placeOf(read.value)
      const movedAway = result({
        outcome: "moved",
        received: 0,
        summary: `This receiver's Attempt no longer runs on this computer, so it stopped receiving on ${channelId} here.`,
      })
      const seatWithin = (millis: number | undefined) =>
        Effect.scoped(
          Effect.gen(function* () {
            const heard = yield* watchSeatHeard(dependencies.database)
            const until =
              millis === undefined
                ? undefined
                : (yield* Clock.currentTimeMillis) + millis
            while (true) {
              const seat = yield* dependencies.seat(taskId)
              if (seat !== "catching_up") return seat
              if (until === undefined) {
                yield* heard.caughtUp
                continue
              }
              const left = until - (yield* Clock.currentTimeMillis)
              if (left <= 0) return seat
              yield* Effect.timeoutOption(heard.caughtUp, Duration.millis(left))
            }
          }),
        )
      if ((yield* seatWithin(undefined)) === "elsewhere") return movedAway
      const moved = Effect.scoped(
        Effect.gen(function* () {
          const heard = yield* watchSeatHeard(dependencies.database)
          const committed = yield* watchTaskCommits(
            dependencies.database,
            taskId,
          )
          while (true) {
            const woke = yield* Effect.raceFirst(
              heard.written.pipe(Effect.as("seat" as const)),
              committed.pipe(Effect.as("task" as const)),
            )
            if (woke === "task") {
              const now = yield* dependencies.task(taskId)
              if (
                Option.isNone(now) ||
                placeOf(now.value) !== startedPlace ||
                !attemptStillLive(now.value, invocation.caller.attemptId)
              )
                return movedAway
              continue
            }
            yield* Effect.sleep(SEAT_WRITE_SPACING)
            const seat = yield* seatWithin(CATCH_UP_WITHIN_MS)
            if (seat === "elsewhere") return movedAway
            if (seat === "catching_up")
              return result({
                outcome: "stopped",
                received: 0,
                summary: `This computer has not heard from its other computers since they may have taken this receiver over, so it stopped receiving on ${channelId} until it knows.`,
              })
          }
        }),
      )
      const window = (since: string | undefined, windowMs: number) =>
        sockets
          .receive({
            personId,
            channelId,
            spaceId: read.value.spaceRef.spaceId,
            windowMs,
            ...(since === undefined ? {} : { since }),
          })
          .pipe(
            Effect.map((ended) => ({
              appClosed: ended.appClosed === true,
              ...result({
                outcome: ended.outcome,
                received: ended.received,
                summary: summaryOf(channelId, ended),
              }),
            })),
          )
      const since = catchUpFrom(read.value, invocation.caller.attemptId)
      const pluginId = read.value.declaration?.plugin
      const lifecycle = yield* Effect.serviceOption(
        PluginRuntimeLifecycleService,
      )
      const appStartingHere =
        pluginId === undefined || Option.isNone(lifecycle)
          ? Effect.succeed(Option.none<Effect.Effect<void>>())
          : lifecycle.value.startingManagedApps({ personId, pluginId })
      const awaitingAccount =
        pluginId === undefined
          ? Effect.succeedNone
          : pluginAwaitingItsAccount({ personId, pluginId }).pipe(
              Effect.provideService(
                SqliteGatewayDatabase,
                dependencies.database,
              ),
            )
      const callStartedAt = yield* Clock.currentTimeMillis
      const callEndsAt = callStartedAt + CHANNEL_RECEIVE_WINDOW_MS
      let deadline = callStartedAt + APP_ARRIVAL_WAIT_MS
      let receivedEarlier = 0
      const received = Effect.gen(function* () {
        while (true) {
          const openedAt = yield* Clock.currentTimeMillis
          const left = callEndsAt - openedAt
          if (left < SHORTEST_WINDOW_MS)
            return result({
              outcome: "elapsed",
              received: receivedEarlier,
              summary: summaryOf(channelId, {
                outcome: "elapsed",
                received: receivedEarlier,
              }),
            })
          const tried = yield* Effect.result(window(since, left))
          const now = yield* Clock.currentTimeMillis
          if (tried._tag === "Success" && tried.success.appClosed) {
            yield* Effect.logInfo(
              "A channel's app closed its connection to Outer while its receiver received; the receiver receives again as soon as the app connects.",
              {
                code: "receiver_app_closed",
                taskId,
                channelId,
                afterMs: now - openedAt,
              },
            )
            receivedEarlier += tried.success.output.received
            const back = yield* sockets
              .untilConnected({ personId, channelId })
              .pipe(Effect.timeoutOption(Duration.millis(APP_ARRIVAL_WAIT_MS)))
            if (Option.isSome(back)) continue
            return result({
              outcome: "unavailable",
              received: tried.success.output.received,
              summary: `${CANNOT_RECEIVE_HERE}: The ${channelId} app ${APP_NOT_CONNECTED} on this computer: it closed its connection while receiving and did not connect again within ${APP_ARRIVAL_WAIT_MS / 1000} seconds.`,
            })
          }
          if (tried._tag === "Success") {
            const ended = tried.success.output
            return ended.outcome === "failed" &&
              ended.received === 0 &&
              now - openedAt < QUICK_FAILURE_MILLIS
              ? result({
                  outcome: "unavailable",
                  received: 0,
                  summary: `${CANNOT_RECEIVE_HERE}: ${ended.summary}`,
                })
              : result(ended)
          }
          if (now >= deadline) {
            const starting = yield* appStartingHere
            if (Option.isSome(starting)) {
              yield* Effect.raceFirst(
                starting.value,
                sockets.untilConnected({ personId, channelId }),
              ).pipe(
                Effect.timeoutOption(
                  Duration.millis(Math.max(0, callEndsAt - now)),
                ),
              )
              deadline = (yield* Clock.currentTimeMillis) + APP_ARRIVAL_WAIT_MS
              continue
            }
          }
          if (now >= deadline) {
            const awaiting = yield* awaitingAccount
            return result({
              outcome: "unavailable",
              received: 0,
              summary: `${CANNOT_RECEIVE_HERE}: ${
                Option.isSome(awaiting)
                  ? `The ${channelId} app ${APP_NOT_CONNECTED} on this computer: ${awaiting.value} has no account yet, and its app starts once the person adds one.`
                  : tried.failure.message
              }`,
            })
          }
          yield* tried.failure instanceof ChannelReceiveUnavailable
            ? sockets
                .untilConnected({ personId, channelId })
                .pipe(Effect.timeoutOption(Duration.millis(deadline - now)))
            : Effect.sleep(APP_FAILURE_RETRY)
        }
      })
      const ended = yield* Effect.raceFirst(received, moved)
      if (receiveWindowEndsAttempt(ended.output.outcome) && !quietEnd(ended)) {
        yield* Effect.logWarning(
          "A channel receiver's receive window failed, so its Attempt ends; the reason is on this line.",
          {
            code: "receiver_attempt_failed",
            taskId,
            channelId,
            outcome: ended.output.outcome,
            reason: ended.summary,
          },
        )
        return yield* Effect.fail(new Error(ended.summary))
      }
      return ended
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
      ),
    )
}
