import { sha256Hex } from "#outer/crypto/hash"
import { outerTaskTriggerSources } from "#outer/database/task-schema"
import { preparedHostSources } from "#outer/ingress/host-sources"
import { admitSourceArrival } from "#outer/ingress/source-intake"
import { TaskCommandService } from "#outer/task/commands/service"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  EventSourceProblem,
  EventSources,
  type SourceOccurrence,
  type SubscribedSource,
} from "#outer/task/triggers/event-source"
import {
  recordedTriggerEvents,
  taskSeatedHere,
} from "#outer/task/triggers/task-triggers"
import {
  INGRESS_ARRIVAL_SCHEMA_VERSION,
  type IngressArrivalAdmissionInput,
} from "@outer/gate/contracts/ingress-arrival"
import type { TaskView } from "@outer/gate/contracts/task"
import {
  TASK_MCP_EVENT_SOURCE,
  taskTriggerSubscriptionJson,
  type TaskTrigger,
  type TaskTriggerStatus,
} from "@outer/gate/contracts/task-trigger"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import * as Crypto from "@outer/utils/crypto"
import { and, eq } from "drizzle-orm"
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Fiber,
  Option,
  Schema,
  Stream,
} from "effect"

const POLL_FLOOR_MS = 5_000
const POLL_CEILING_MS = 15 * 60_000
const POLL_DEFAULT_MS = 30_000
const MAX_AGE_MS = 24 * 60 * 60_000
const HEARTBEAT_MS = 15_000
const MISSED_HEARTBEATS = 3
const RECHECK_MS = 30_000
const PAUSED_FIRST_MS = 1_000
const POLL_ANSWER_MS = 15_000
const SEAT_RECHECK_MS = 5 * 60_000
const RETRY_FIRST_MS = 2_000
const RETRY_CEILING_MS = 15 * 60_000
const MCP_EVENT_SOURCE_TEXT = `"event":"${TASK_MCP_EVENT_SOURCE.event}"`

type SeatSeen = {
  here: boolean
  at: number
  task: TaskView | undefined
  commits: number
  held: boolean
}

type Subscription = {
  readonly taskId: string
  readonly triggerKey: string
}

const decodeCursorPayload = Schema.decodeUnknownOption(
  Schema.Struct({ cursor: Schema.optional(Schema.String) }),
)

function subscriptionKey(input: Subscription) {
  return `${input.taskId}\u0000${input.triggerKey}`
}

function identityNamespace(input: Subscription) {
  return `task-mcp:${input.taskId}:${input.triggerKey}`
}

function clampPoll(nextPollMs: number | null) {
  return Math.min(
    POLL_CEILING_MS,
    Math.max(POLL_FLOOR_MS, nextPollMs ?? POLL_DEFAULT_MS),
  )
}

function canonicalTime(value: string, fallback: string) {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback
}

function heldBack(task: TaskView) {
  return Effect.gen(function* () {
    if (task.status === "stopped") return true
    if (task.rootRef.taskId === task.taskId) return false
    const root = yield* (yield* TaskQueryService).getTask(task.rootRef.taskId)
    return Option.isSome(root) && root.value.status === "stopped"
  })
}

const lastDeliveredCursor = (task: TaskView, triggerKey: string) =>
  recordedTriggerEvents(task).pipe(
    Effect.map((events) =>
      events
        .filter(
          (recorded) =>
            recorded.value.trigger === triggerKey &&
            recorded.event.kind === "source",
        )
        .toSorted((left, right) =>
          left.authoredAt.localeCompare(right.authoredAt),
        )
        .flatMap((recorded) =>
          recorded.event.kind === "source"
            ? Option.toArray(
                Option.flatMap(
                  decodeCursorPayload(recorded.event.payload),
                  (payload) => Option.fromNullishOr(payload.cursor),
                ),
              )
            : [],
        )
        .at(-1),
    ),
  )

export const startEventSubscriptions = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const tasks = yield* OuterTaskRepository
  const queries = yield* TaskQueryService
  const commands = yield* TaskCommandService
  const sources = yield* EventSources
  const crypto = yield* Crypto.Crypto
  const seatContext = yield* Effect.context<
    | Effect.Services<ReturnType<typeof taskSeatedHere>>
    | Effect.Services<ReturnType<typeof admitSourceArrival>>
    | Effect.Services<ReturnType<typeof recordedTriggerEvents>>
  >()
  const scope = yield* Effect.scope
  const running = new Map<
    string,
    { readonly fiber: Fiber.Fiber<void>; readonly signature: string }
  >()
  const prepared = yield* preparedHostSources.pipe(
    Effect.provideService(Crypto.Crypto, crypto),
  )

  const readTask = (taskId: string) =>
    queries.getTask(taskId).pipe(Effect.map(Option.getOrUndefined))
  const committedTasks = new Map<string, number>()
  const heldTask = (subscription: Subscription, seen: SeatSeen) =>
    Effect.gen(function* () {
      const commits = committedTasks.get(subscription.taskId) ?? 0
      const kept = seen.task
      if (kept !== undefined && seen.commits === commits) return kept
      const task = yield* readTask(subscription.taskId)
      seen.task = task
      seen.commits = commits
      seen.held = task === undefined ? false : yield* heldBack(task)
      return task
    })

  const subscribedTrigger = (task: TaskView | undefined, triggerKey: string) =>
    task === undefined || task.settlement?.lifecycle === "terminal"
      ? undefined
      : task.triggers?.find(
          (trigger) =>
            trigger.key === triggerKey && sources.subscribes(trigger),
        )

  const changeTrigger = (
    subscription: Subscription,
    change: (trigger: TaskTrigger) => TaskTrigger,
  ) =>
    commands.replaceTriggers({
      taskId: subscription.taskId,
      change: (triggers) =>
        triggers.map((trigger) =>
          trigger.key === subscription.triggerKey ? change(trigger) : trigger,
        ),
    })

  const showStatus = (
    subscription: Subscription,
    status: Omit<TaskTriggerStatus, "at"> | undefined,
  ) =>
    Effect.gen(function* () {
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      yield* changeTrigger(subscription, (trigger) => {
        const shown = trigger.status
        if (
          status === undefined
            ? shown === undefined || shown.state === "gap"
            : shown?.state === status.state && shown.message === status.message
        )
          return trigger
        if (status === undefined) {
          const { status: _status, ...rest } = trigger
          return rest
        }
        return { ...trigger, status: { ...status, at } }
      })
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("An MCP event trigger's status was not shown.", {
              ...subscription,
              cause: Cause.pretty(cause),
            }),
      ),
    )

  const recordStart = (subscription: Subscription, cursor: string) =>
    changeTrigger(subscription, (trigger) =>
      trigger.source.kind !== "source" ||
      trigger.source.mcp === undefined ||
      trigger.source.mcp.from !== undefined
        ? trigger
        : {
            ...trigger,
            source: {
              ...trigger.source,
              mcp: { ...trigger.source.mcp, from: cursor },
            },
          },
    )

  const deliver = (input: {
    readonly task: TaskView
    readonly trigger: TaskTrigger
    readonly source: SubscribedSource
    readonly occurrence: SourceOccurrence
    readonly cursor: string | null
    readonly gap: boolean
  }) =>
    Effect.gen(function* () {
      const fingerprints = prepared.sourceFingerprints.find(
        (source) =>
          source.bundle === input.source.bundle &&
          source.event === input.source.event,
      )
      if (fingerprints === undefined)
        return yield* Effect.die(
          `No host source ${input.source.bundle}/${input.source.event}.`,
        )
      const subscription = {
        taskId: input.task.taskId,
        triggerKey: input.trigger.key,
      }
      const now = new Date(yield* Clock.currentTimeMillis).toISOString()
      const value = input.source.payloadOf({
        occurrence: input.occurrence,
        cursor: input.cursor,
        gap: input.gap,
      })
      const body = canonicalJson(value)
      const arrival: IngressArrivalAdmissionInput = {
        schemaVersion: INGRESS_ARRIVAL_SCHEMA_VERSION,
        taskWebhook: {
          taskId: input.task.taskId,
          triggerKey: input.trigger.key,
          spaceId: input.task.spaceRef.spaceId,
          sourceJson: taskTriggerSubscriptionJson(input.trigger.source),
        },
        ownerPrincipalRef: `principal:person:${input.task.identity.personId}`,
        sourceInstanceRef: identityNamespace(subscription),
        connectionRef: null,
        artifact: {
          publisher: input.source.bundle,
          publisherGeneration: 1,
          artifactFingerprint: null,
        },
        source: {
          bundle: input.source.bundle,
          event: input.source.event,
          surfaceFingerprint: fingerprints.surfaceFingerprint,
          payloadSchemaFingerprint: fingerprints.payloadSchemaFingerprint,
        },
        identity: {
          namespace: identityNamespace(subscription),
          externalEventId: input.occurrence.eventId,
          revisionId: input.occurrence.eventId,
        },
        occurredAt: canonicalTime(input.occurrence.timestamp, now),
        receivedAt: now,
        subject: input.occurrence.eventId,
        exchange: null,
        actor: null,
        payload: {
          kind: "inline_json",
          digest: `sha256:${yield* sha256Hex([body]).pipe(Effect.provideService(Crypto.Crypto, crypto))}`,
          sizeBytes: new TextEncoder().encode(body).byteLength,
          value: yield* Schema.decodeUnknownEffect(
            Schema.Record(Schema.String, Schema.MutableJson),
          )(value),
        },
        trust: {
          sourceAuthenticationRef: input.source.bundle,
          providerProofRef: null,
          taint: "external",
        },
        configuration: {
          artifactGeneration: 1,
          runtimeGeneration: 1,
          subscription: { kind: "host" },
        },
        causation: { kind: "external_root", depth: 0 },
      }
      return yield* admitSourceArrival(arrival)
    })

  const seatOf = (subscription: Subscription, seen: SeatSeen) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      if (seen.here && now - seen.at < SEAT_RECHECK_MS) return true
      const here = yield* taskSeatedHere(subscription.taskId)
      seen.here = here
      seen.at = now
      return here
    })

  const ready = (subscription: Subscription, seen: SeatSeen) =>
    Effect.gen(function* () {
      const task = yield* heldTask(subscription, seen)
      const trigger = subscribedTrigger(task, subscription.triggerKey)
      if (task === undefined || trigger === undefined) return "gone" as const
      if (!(yield* seatOf(subscription, seen))) return "elsewhere" as const
      if (seen.held) return "held" as const
      return { task, trigger }
    })

  const subscription = (subscribed: Subscription, signature: string) =>
    Effect.gen(function* () {
      let cursor: string | null | undefined
      let started = false
      let gap = false
      let failures = 0
      let paused = 0
      let held:
        | {
            readonly task: TaskView
            readonly at: number
            readonly source: SubscribedSource
          }
        | undefined
      const seen: SeatSeen = {
        here: false,
        at: 0,
        task: undefined,
        commits: -1,
        held: false,
      }
      let listening: "poll" | "push" | undefined
      const listens = (mode: "poll" | "push") =>
        listening === mode
          ? Effect.void
          : Effect.sync(() => {
              listening = mode
            }).pipe(
              Effect.andThen(
                Effect.logInfo(
                  `An MCP event subscription listens by ${mode} for trigger ${subscribed.triggerKey}.`,
                  { code: "mcp_event_subscription_listening", ...subscribed },
                ),
              ),
            )
      const retryIn = (problem: EventSourceProblem) =>
        problem.retryAfterMs ??
        Math.min(RETRY_CEILING_MS, RETRY_FIRST_MS * 2 ** Math.min(failures, 12))
      const problemShown = (problem: EventSourceProblem) =>
        Effect.gen(function* () {
          failures += 1
          if (problem.kind === "stopped") {
            yield* showStatus(subscribed, {
              state: "stopped",
              message: problem.message,
            })
            return "stopped" as const
          }
          if (
            problem.kind === "needs_sign_in" ||
            problem.kind === "rate_limited"
          )
            yield* showStatus(subscribed, {
              state:
                problem.kind === "needs_sign_in"
                  ? "needs_sign_in"
                  : "backing_off",
              message: problem.message,
            })
          else
            yield* Effect.logInfo("An MCP event subscription will try again.", {
              ...subscribed,
              problem: problem.message,
            })
          yield* Effect.sleep(Duration.millis(retryIn(problem)))
          return "retry" as const
        })
      const heard = (input: {
        readonly task: TaskView
        readonly trigger: TaskTrigger
        readonly source: SubscribedSource
        readonly occurrence: SourceOccurrence
        readonly cursor: string | null
      }) =>
        Effect.gen(function* () {
          yield* Effect.uninterruptible(deliver({ ...input, gap }))
          gap = false
          if (input.cursor !== null) cursor = input.cursor
        })
      const moved = (
        next: string | null,
        truncated: boolean,
        advanceCursor: boolean,
      ) =>
        Effect.gen(function* () {
          if (truncated && cursor !== null && cursor !== undefined) {
            gap = true
            yield* showStatus(subscribed, {
              state: "gap",
              message:
                "The server skipped events it could no longer replay; the next event carries gap: true.",
            })
          }
          if (next !== null && !started && advanceCursor) {
            started = true
            yield* recordStart(subscribed, next)
          }
          if (next !== null && advanceCursor) cursor = next
        })
      const pollOnce = (ok: {
        readonly task: TaskView
        readonly trigger: TaskTrigger
        readonly source: SubscribedSource
      }) =>
        Effect.gen(function* () {
          const polled = yield* ok.source
            .poll({ cursor: cursor ?? null, maxAgeMs: MAX_AGE_MS })
            .pipe(
              Effect.timeoutOrElse({
                duration: Duration.millis(POLL_ANSWER_MS),
                orElse: () =>
                  Effect.fail(
                    new EventSourceProblem({
                      kind: "unavailable",
                      message: `The server did not answer a poll within ${POLL_ANSWER_MS / 1000} s.`,
                    }),
                  ),
              }),
            )
          yield* moved(
            polled.cursor,
            polled.truncated,
            polled.events.length === 0,
          )
          yield* listens("poll")
          for (const occurrence of polled.events)
            yield* heard({
              ...ok,
              occurrence,
              cursor: occurrence.cursor ?? null,
            })
          if (polled.events.length > 0 && polled.cursor !== null) {
            if (!started) {
              started = true
              yield* recordStart(subscribed, polled.cursor)
            }
            cursor = polled.cursor
          }
          return polled.hasMore ? 0 : clampPoll(polled.nextPollMs)
        })
      const streamOnce = (ok: {
        readonly task: TaskView
        readonly trigger: TaskTrigger
        readonly source: SubscribedSource
        readonly stream: NonNullable<SubscribedSource["stream"]>
      }) =>
        Effect.gen(function* () {
          let heardAt = yield* Clock.currentTimeMillis
          let heartbeatMs = HEARTBEAT_MS
          const frames = ok
            .stream({
              cursor: cursor ?? null,
              maxAgeMs: MAX_AGE_MS,
              heartbeatMs: HEARTBEAT_MS,
            })
            .pipe(
              Stream.runForEach((frame) =>
                Effect.gen(function* () {
                  heardAt = yield* Clock.currentTimeMillis
                  if (frame.kind === "active") {
                    if (frame.heartbeatMs !== null)
                      heartbeatMs = frame.heartbeatMs
                    yield* moved(frame.cursor, frame.truncated, true)
                    yield* listens("push")
                    return
                  }
                  if (frame.kind === "heartbeat") {
                    if (frame.cursor !== null) cursor = frame.cursor
                    return
                  }
                  if (frame.kind === "error") {
                    yield* Effect.logInfo(
                      "An MCP event stream reported a passing error.",
                      { ...subscribed, message: frame.message },
                    )
                    return
                  }
                  yield* heard({
                    ...ok,
                    occurrence: frame.occurrence,
                    cursor: frame.occurrence.cursor,
                  })
                }),
              ),
            )
          const watch = Effect.gen(function* () {
            while (true) {
              yield* Effect.sleep(
                Duration.millis(Math.min(heartbeatMs, RECHECK_MS)),
              )
              const now = yield* Clock.currentTimeMillis
              if (now - heardAt > MISSED_HEARTBEATS * heartbeatMs)
                return yield* Effect.logInfo(
                  "An MCP event stream went quiet past three heartbeats, so it opens again from its cursor.",
                  { code: "mcp_event_stream_quiet", ...subscribed },
                )
              const still = yield* ready(subscribed, seen)
              if (typeof still === "string")
                return yield* Effect.logInfo(
                  "An MCP event stream closes, since its Task no longer listens here.",
                  {
                    code: "mcp_event_stream_closed",
                    ...subscribed,
                    why: still,
                  },
                )
            }
          })
          yield* Effect.raceFirst(frames, watch)
        })
      while (true) {
        const ok = yield* ready(subscribed, seen)
        if (ok === "gone") return
        if (ok === "elsewhere" || ok === "held") {
          if (paused === 0)
            yield* Effect.logInfo(
              "An MCP event subscription pauses: its Task is held or seated on another computer.",
              { code: "mcp_event_subscription_paused", ...subscribed, why: ok },
            )
          cursor = undefined
          listening = undefined
          paused += 1
          yield* Effect.sleep(
            Duration.millis(
              Math.min(RECHECK_MS, PAUSED_FIRST_MS * 2 ** paused),
            ),
          )
          continue
        }
        paused = 0
        if (cursor === undefined) {
          const from =
            ok.trigger.source.kind === "source"
              ? ok.trigger.source.mcp?.from
              : undefined
          started = from !== undefined
          cursor =
            (yield* lastDeliveredCursor(ok.task, ok.trigger.key)) ??
            from ??
            null
        }
        const now = yield* Clock.currentTimeMillis
        if (
          held === undefined ||
          held.task !== ok.task ||
          now - held.at >= SEAT_RECHECK_MS
        ) {
          const resolved = yield* sources.resolve(ok).pipe(Effect.result)
          if (resolved._tag === "Failure") {
            held = undefined
            if ((yield* problemShown(resolved.failure)) === "stopped") return
            continue
          }
          held = { task: ok.task, at: now, source: resolved.success }
        }
        const source = held.source
        const stream = source.stream
        const ran = yield* (
          stream === undefined
            ? pollOnce({ ...ok, source })
            : streamOnce({ ...ok, source, stream }).pipe(Effect.as(0))
        ).pipe(
          Effect.mapError((failure) =>
            failure instanceof EventSourceProblem
              ? failure
              : new EventSourceProblem({
                  kind: "unavailable",
                  message: `An event could not be handed to its Task, so it is asked for again: ${failure.message}`,
                }),
          ),
          Effect.result,
        )
        if (ran._tag === "Failure") {
          held = undefined
          if ((yield* problemShown(ran.failure)) === "stopped") return
          continue
        }
        if (failures > 0) {
          failures = 0
          yield* showStatus(subscribed, undefined)
        }
        if (ran.success > 0) yield* Effect.sleep(Duration.millis(ran.success))
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning(
              "An MCP event subscription ended on a fault; the next change to its Task starts it again.",
              { ...subscribed, cause: Cause.pretty(cause) },
            ),
      ),
      Effect.asVoid,
      Effect.ensuring(
        Effect.sync(() => {
          const entry = running.get(subscriptionKey(subscribed))
          if (entry !== undefined && entry.signature === signature) {
            running.delete(subscriptionKey(subscribed))
          }
        }),
      ),
      Effect.provideContext(seatContext),
    )

  const reconcile = (taskId: string) =>
    Effect.gen(function* () {
      const task = yield* readTask(taskId)
      const wanted = new Map(
        task === undefined || task.settlement?.lifecycle === "terminal"
          ? []
          : (task.triggers ?? [])
              .filter((trigger) => sources.subscribes(trigger))
              .map(
                (trigger) =>
                  [
                    subscriptionKey({ taskId, triggerKey: trigger.key }),
                    taskTriggerSubscriptionJson(trigger.source),
                  ] as const,
              ),
      )
      for (const [key, entry] of running)
        if (
          key.startsWith(`${taskId}\u0000`) &&
          wanted.get(key) !== entry.signature
        ) {
          running.delete(key)
          yield* Fiber.interrupt(entry.fiber)
        }
      for (const [key, signature] of wanted) {
        if (running.has(key)) continue
        const triggerKey = key.slice(taskId.length + 1)
        const fiber = yield* subscription(
          { taskId, triggerKey },
          signature,
        ).pipe(Effect.forkIn(scope))
        running.set(key, { fiber, signature })
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "A Task's MCP event subscriptions were not brought up to date.",
              {
                taskId,
                cause: Cause.pretty(cause),
              },
            ),
      ),
    )

  const subscribed = yield* database.db
    .selectDistinct({ taskId: outerTaskTriggerSources.taskId })
    .from(outerTaskTriggerSources)
    .where(
      and(
        eq(outerTaskTriggerSources.sourceKind, "source"),
        eq(
          outerTaskTriggerSources.sourceRef,
          `${TASK_MCP_EVENT_SOURCE.bundle}:${TASK_MCP_EVENT_SOURCE.event}`,
        ),
      ),
    )
    .all()
  yield* Effect.forEach(subscribed, ({ taskId }) => reconcile(taskId), {
    discard: true,
  })
  yield* tasks.committed.pipe(
    Stream.runForEach((taskId) =>
      [...running.keys()].some((key) => key.startsWith(`${taskId}\u0000`))
        ? Effect.sync(() => {
            committedTasks.set(taskId, (committedTasks.get(taskId) ?? 0) + 1)
          }).pipe(Effect.andThen(reconcile(taskId)))
        : cachedTaskRow(database, taskId).pipe(
            Effect.flatMap((held) =>
              held?.row.definitionJson.includes(MCP_EVENT_SOURCE_TEXT) === true
                ? reconcile(taskId)
                : Effect.void,
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.void,
            ),
          ),
    ),
    Effect.interruptible,
    Effect.forkScoped,
  )
})
