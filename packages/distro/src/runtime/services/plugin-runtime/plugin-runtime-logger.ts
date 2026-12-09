import {
  Cause,
  Clock,
  Context,
  Effect,
  Inspectable,
  Layer,
  Schema,
} from "effect"
import * as EffectLogger from "../../../effect/logger.js"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const SLOW_VISIBLE_DURATION_MS = 1_000

const PluginRuntimeLogLevelSchema = Schema.Literals([
  "debug",
  "info",
  "warn",
  "error",
])

const PluginRuntimeLogPhaseSchema = Schema.Literals([
  "artifact.read",
  "artifact.validate",
  "artifact.index",
  "artifact.install",
  "host.spawn",
  "host.ready",
  "host.exit",
  "host.recycle",
  "adapter.closed",
  "plugin.admit",
  "plugin.load.start",
  "plugin.load.ok",
  "plugin.load.fail",
  "plugin.stray_error",
  "plugin.reload.start",
  "plugin.activate",
  "plugin.deactivate",
  "protocol.request",
  "protocol.response",
  "protocol.timeout",
  "protocol.decode",
  "protocol.fail",
  "service.call.start",
  "service.call.ok",
  "service.call.fail",
  "service.stream.open",
  "service.stream.next",
  "service.stream.error",
  "service.stream.complete",
  "service.stream.close",
  "provider.call.fail",
  "provider.stream.error",
  "plugin.stdout",
  "plugin.stderr",
])

export const PluginRuntimeLogEventSchema = Schema.Struct({
  level: PluginRuntimeLogLevelSchema,
  phase: PluginRuntimeLogPhaseSchema,
  pluginKey: Schema.optional(NonEmptyStringSchema),
  pluginId: Schema.optional(NonEmptyStringSchema),
  scopeKey: Schema.optional(NonEmptyStringSchema),
  requestId: Schema.optional(NonEmptyStringSchema),
  streamId: Schema.optional(NonEmptyStringSchema),
  target: Schema.optional(NonEmptyStringSchema),
  operation: Schema.optional(NonEmptyStringSchema),
  durationMs: Schema.optional(Schema.Number),
  imageFingerprint: Schema.optional(NonEmptyStringSchema),
  artifactFingerprint: Schema.optional(NonEmptyStringSchema),
  principalFingerprint: Schema.optional(NonEmptyStringSchema),
  entrypoint: Schema.optional(NonEmptyStringSchema),
  message: Schema.optional(NonEmptyStringSchema),
  errorCode: Schema.optional(NonEmptyStringSchema),
  errorMessage: Schema.optional(NonEmptyStringSchema),
  errorData: Schema.optional(Schema.Unknown),
  method: Schema.optional(NonEmptyStringSchema),
  pid: Schema.optional(Schema.Number),
  processTitle: Schema.optional(NonEmptyStringSchema),
  pendingRequestCount: Schema.optional(Schema.Number),
  linePreview: Schema.optional(Schema.String),
  artifactRoot: Schema.optional(NonEmptyStringSchema),
  imageRoot: Schema.optional(NonEmptyStringSchema),
  contributionCount: Schema.optional(Schema.Number),
  seq: Schema.optional(Schema.Number),
  proxyName: Schema.optional(NonEmptyStringSchema),
})

export type PluginRuntimeLogEvent = Schema.Schema.Type<
  typeof PluginRuntimeLogEventSchema
>
export type PluginRuntimeLogFields = Omit<PluginRuntimeLogEvent, "level">

export type PluginRuntimeLoggerApi = {
  readonly debug: (fields: PluginRuntimeLogFields) => Effect.Effect<void>
  readonly info: (fields: PluginRuntimeLogFields) => Effect.Effect<void>
  readonly warn: (fields: PluginRuntimeLogFields) => Effect.Effect<void>
  readonly error: (fields: PluginRuntimeLogFields) => Effect.Effect<void>
  readonly time: <A, E, R>(
    fields: PluginRuntimeLogFields,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
}

export class PluginRuntimeLogger extends Context.Service<
  PluginRuntimeLogger,
  PluginRuntimeLoggerApi
>()("@outer/distro/PluginRuntimeLogger") {}

function errorFields<E>(cause: Cause.Cause<E>) {
  const failure = Cause.findErrorOption(cause)
  if (failure._tag === "Some" && failure.value instanceof Error) {
    return {
      errorCode: failure.value.name,
      errorMessage: failure.value.message,
    }
  }
  return {
    errorMessage: Cause.pretty(cause),
  }
}

function compactEvent(event: PluginRuntimeLogEvent) {
  return Schema.decodeUnknownSync(PluginRuntimeLogEventSchema)(
    Object.fromEntries(
      Object.entries(event).filter(([, value]) => value !== undefined),
    ),
  )
}

function validateEvent(event: PluginRuntimeLogEvent) {
  return Schema.decodeUnknownEffect(PluginRuntimeLogEventSchema)(event).pipe(
    Effect.orDie,
    Effect.map(compactEvent),
  )
}

function outputLevelForEvent(event: PluginRuntimeLogEvent) {
  if (event.level !== "info") return event.level
  switch (event.phase) {
    case "plugin.admit":
    case "plugin.load.start":
    case "plugin.load.ok":
    case "protocol.request":
    case "service.call.start":
      return "debug"
    case "protocol.response":
    case "service.call.ok":
      return (event.durationMs ?? 0) >= SLOW_VISIBLE_DURATION_MS
        ? "info"
        : "debug"
    default:
      return event.level
  }
}

function createLogger(
  write: (event: PluginRuntimeLogEvent) => Effect.Effect<void>,
): PluginRuntimeLoggerApi {
  const emit =
    (level: PluginRuntimeLogEvent["level"]) =>
    (fields: PluginRuntimeLogFields) =>
      validateEvent({ ...fields, level }).pipe(Effect.flatMap(write))

  return {
    debug: emit("debug"),
    info: emit("info"),
    warn: emit("warn"),
    error: emit("error"),
    time: (fields, effect) =>
      Effect.gen(function* () {
        const start = yield* Clock.currentTimeMillis
        const result = yield* Effect.exit(effect)
        const durationMs = (yield* Clock.currentTimeMillis) - start
        if (result._tag === "Success") {
          yield* emit("info")({ ...fields, durationMs })
          return result.value
        }
        yield* emit("error")({
          ...fields,
          durationMs,
          ...errorFields(result.cause),
        })
        return yield* Effect.failCause(result.cause)
      }),
  }
}

export const PluginRuntimeLoggerLive = Layer.succeed(
  PluginRuntimeLogger,
  PluginRuntimeLogger.of(
    createLogger((event) => {
      const log = EffectLogger.create({ service: "plugin-runtime" })
      const { level: originalLevel, message, errorData, ...fields } = event
      void originalLevel
      const logFields =
        errorData === undefined
          ? fields
          : { ...fields, errorData: Inspectable.toStringUnknown(errorData) }
      const level = outputLevelForEvent(event)
      const text = message ?? event.phase
      switch (level) {
        case "debug":
          return log.debug(text, logFields)
        case "warn":
          return log.warn(text, logFields)
        case "error":
          return log.error(text, logFields)
        default:
          return log.info(text, logFields)
      }
    }),
  ),
)
