import {
  GatewayEventBus,
  GatewayEventBusReplayCollisionError,
  type GatewayRecord,
  type GatewayUnknownValue,
  type RuntimeEventEnvelope,
  RuntimeEventEnvelopeSchema,
} from "@outer/gate"
import {
  DEFAULT_RESOURCE_LIVE_DIFF_BUDGET,
  FolderLiveDiffFrameSchema,
} from "@outer/gate/contracts/space-folders"
import {
  Effect,
  Layer,
  Option,
  Predicate,
  PubSub,
  Schema,
  Stream,
} from "effect"
import {
  OuterTelemetryService,
  type OuterTelemetryServiceApi,
} from "#outer/telemetry/service"
import { OuterRuntimeEventRepository } from "#outer/runtime/event-repository"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"

const MAX_REPLAY_EVENTS = 2_000
const LIVE_EVENT_CAPACITY = 2_048

function canonicalRuntimeEventValue(
  value: GatewayUnknownValue,
): GatewayUnknownValue {
  if (Array.isArray(value)) return value.map(canonicalRuntimeEventValue)
  if (!Predicate.isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalRuntimeEventValue(entry)]),
  )
}

function sameRuntimeEvent(
  left: RuntimeEventEnvelope,
  right: RuntimeEventEnvelope,
) {
  return (
    JSON.stringify(canonicalRuntimeEventValue(left)) ===
    JSON.stringify(canonicalRuntimeEventValue(right))
  )
}

function eventMatches(input: {
  readonly event: RuntimeEventEnvelope
  readonly personId: string
  readonly topic?: string
}): boolean {
  if (input.event.personId !== input.personId) {
    return false
  }
  return !input.topic || input.event.type === input.topic
}

const ANALYTICS_RUNTIME_EVENT_TYPES = new Set([
  "runtime.invocation.started",
  "runtime.invocation.finished",
  "runtime.invocation.failed",
  "runtime.user_runtime.ready",
  "runtime.user_runtime.failed",
  "runtime.user_runtime.stopped",
  "runtime.user_runtime.restarted",
  "runtime.plugin_runtime.started",
  "runtime.plugin_runtime.start_failed",
  "runtime.plugin_runtime.stopped",
  "runtime.app_ingress.completed",
  "runtime.app_ingress.failed",
  "runtime.app_ingress.dropped",
  "runtime.app_event.completed",
  "runtime.app_event.failed",
])

type RuntimeEventTelemetryProperty = string | number | boolean | null

type RuntimeEventTelemetryProperties = {
  eventType: string
  source: string
  personId: string
  requestId?: string
  runId?: string
  threadId?: string
  chatJid?: string
  connectionId?: string
  spaceId?: string
  status?: RuntimeEventTelemetryProperty
  reason?: RuntimeEventTelemetryProperty
  providerId?: RuntimeEventTelemetryProperty
  moduleId?: RuntimeEventTelemetryProperty
  pluginId?: RuntimeEventTelemetryProperty
  serviceId?: RuntimeEventTelemetryProperty
  appId?: RuntimeEventTelemetryProperty
  durationMs?: RuntimeEventTelemetryProperty
}

function primitiveProperty(
  record: GatewayRecord,
  key: string,
): RuntimeEventTelemetryProperty | undefined {
  const value = record[key]
  if (
    Predicate.isString(value) ||
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value) ||
    value === null
  ) {
    return value
  }
  return undefined
}

function runtimeEventTelemetryProperties(event: RuntimeEventEnvelope) {
  const properties = event.properties ?? {}
  const telemetryProperties: RuntimeEventTelemetryProperties = {
    eventType: event.type,
    source: event.source,
    personId: event.personId,
  }
  if (event.requestId) telemetryProperties.requestId = event.requestId
  if (event.runId) telemetryProperties.runId = event.runId
  if (event.threadId) telemetryProperties.threadId = event.threadId
  if (event.chatJid) telemetryProperties.chatJid = event.chatJid
  if (event.connectionId) telemetryProperties.connectionId = event.connectionId
  if (event.spaceId) telemetryProperties.spaceId = event.spaceId
  for (const key of [
    "status",
    "reason",
    "providerId",
    "moduleId",
    "pluginId",
    "serviceId",
    "appId",
    "durationMs",
  ] as const) {
    const value = primitiveProperty(properties, key)
    if (value !== undefined) telemetryProperties[key] = value
  }
  return telemetryProperties
}

function captureRuntimeEventAnalytics(
  telemetry: OuterTelemetryServiceApi,
  event: RuntimeEventEnvelope,
) {
  if (!ANALYTICS_RUNTIME_EVENT_TYPES.has(event.type)) {
    return Effect.void
  }
  return Effect.gen(function* () {
    yield* telemetry.captureOperationalEvent({
      event: event.type,
      properties: runtimeEventTelemetryProperties(event),
    })
  })
}

export const outerGatewayEventBusLayer = Layer.effect(
  GatewayEventBus,
  Effect.gen(function* () {
    const events =
      yield* PubSub.sliding<RuntimeEventEnvelope>(LIVE_EVENT_CAPACITY)
    const transientDiffLanes = new Map<string, RuntimeEventEnvelope[]>()
    const maxTransientDiffLanes = 256
    const runtimeEvents = yield* OuterRuntimeEventRepository
    const telemetry = yield* OuterTelemetryService
    const database = yield* SqliteGatewayDatabase
    yield* Effect.addFinalizer(() => PubSub.shutdown(events))

    const decodeEvent = Schema.decodeUnknownEffect(RuntimeEventEnvelopeSchema)
    const validateEvent = (event: RuntimeEventEnvelope) => decodeEvent(event)

    return GatewayEventBus.of({
      publish: (event) =>
        Effect.gen(function* () {
          const parsed = yield* validateEvent({
            ...event,
            personId: event.personId,
          })
          const appended = yield* runtimeEvents.appendRuntimeEvent({
            event: parsed,
            maxReplayEvents: MAX_REPLAY_EVENTS,
          })
          if (!appended.inserted) {
            if (!sameRuntimeEvent(appended.event, parsed)) {
              yield* Effect.fail(
                new GatewayEventBusReplayCollisionError({
                  eventId: parsed.eventId,
                  message: `Runtime event ID ${parsed.eventId} is already bound to a different event.`,
                }),
              )
            }
          } else {
            yield* afterSqliteTransactionCommit(
              captureRuntimeEventAnalytics(telemetry, parsed).pipe(
                Effect.ignore,
                Effect.andThen(PubSub.publish(events, parsed)),
                Effect.asVoid,
              ),
              database,
              `runtime-event:${parsed.eventId}`,
            )
          }
        }),
      publishTransient: (event) =>
        Effect.gen(function* () {
          const parsed = yield* validateEvent({
            ...event,
            personId: event.personId,
          })
          if (parsed.type === "folder.diff.live") {
            const frame = Schema.decodeUnknownOption(FolderLiveDiffFrameSchema)(
              parsed.properties?.frame,
            )
            if (Option.isSome(frame)) {
              const laneKey = [
                parsed.personId,
                frame.value.taskRef.taskId,
                frame.value.attemptId,
                frame.value.workspaceId,
                frame.value.folderId,
              ].join("\u0000")
              const lane = transientDiffLanes.get(laneKey) ?? []
              lane.push(parsed)
              if (
                lane.length > DEFAULT_RESOURCE_LIVE_DIFF_BUDGET.ringBufferFrames
              ) {
                lane.splice(
                  0,
                  lane.length -
                    DEFAULT_RESOURCE_LIVE_DIFF_BUDGET.ringBufferFrames,
                )
              }
              transientDiffLanes.delete(laneKey)
              transientDiffLanes.set(laneKey, lane)
              while (transientDiffLanes.size > maxTransientDiffLanes) {
                const oldest = transientDiffLanes.keys().next().value
                if (oldest === undefined) break
                transientDiffLanes.delete(oldest)
              }
            }
          }
          yield* PubSub.publish(events, parsed)
        }),
      publishThreadLive: (input) =>
        Effect.gen(function* () {
          const parsed = yield* validateEvent({
            ...input.event,
            personId: input.event.personId,
          })
          yield* PubSub.publish(events, parsed)
        }),
      replay: (input) =>
        Effect.gen(function* () {
          return yield* runtimeEvents.replayRuntimeEvents({
            personId: input.personId,
            topic: input.topic,
          })
        }),
      subscribe: (input) => {
        const recentTransient = [...transientDiffLanes.values()]
          .flat()
          .filter((event) =>
            eventMatches({
              event,
              personId: input.personId,
              topic: input.topic,
            }),
          )
        const live = Stream.fromPubSub(events).pipe(
          Stream.filter((event) =>
            eventMatches({
              event,
              personId: input.personId,
              topic: input.topic,
            }),
          ),
        )
        return Stream.merge(Stream.fromIterable(recentTransient), live)
      },
    })
  }),
)
