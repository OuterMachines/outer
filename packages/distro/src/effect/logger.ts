import {
  Cause,
  Effect,
  Inspectable,
  Layer,
  Logger,
  Option,
  References,
  Schema,
} from "effect"
import * as Log from "#outer/util/log"

type LogFieldValue = string | number | boolean | null | undefined
type Fields = Record<string, LogFieldValue>
const decodeLogField = Schema.decodeUnknownOption(
  Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
)
const decodeService = Schema.decodeUnknownOption(Schema.String)

export interface Handle {
  readonly debug: (msg?: string, extra?: Fields) => Effect.Effect<void>
  readonly info: (msg?: string, extra?: Fields) => Effect.Effect<void>
  readonly warn: (msg?: string, extra?: Fields) => Effect.Effect<void>
  readonly error: (msg?: string, extra?: Fields) => Effect.Effect<void>
  readonly with: (extra: Fields) => Handle
}

const clean = (input?: Fields): Fields =>
  Object.fromEntries(
    Object.entries(input ?? {}).filter(
      (entry) => entry[1] !== undefined && entry[1] !== null,
    ),
  )

const call = (
  run: (msg?: string) => Effect.Effect<void>,
  base: Fields,
  msg?: string,
  extra?: Fields,
) => {
  const annotations = clean({ ...base, ...extra })
  const effect = run(msg)
  return Object.keys(annotations).length
    ? Effect.annotateLogs(effect, annotations)
    : effect
}

const logger = Logger.make((options) => {
  const extra: Fields = {}
  for (const [key, value] of Object.entries(
    options.fiber.getRef(References.CurrentLogAnnotations),
  )) {
    if (value === undefined || value === null) continue
    const decoded = decodeLogField(value)
    extra[key] = Option.isSome(decoded)
      ? decoded.value
      : Inspectable.toStringUnknown(value, 0)
  }
  const now = options.date.getTime()
  for (const [key, start] of options.fiber.getRef(References.CurrentLogSpans)) {
    extra[`logSpan.${key}`] = `${now - start}ms`
  }
  if (options.cause.reasons.length > 0) {
    extra.cause = Cause.pretty(options.cause)
  }

  const service = decodeService(extra.service)
  const fields: Fields = Option.isSome(service)
    ? { service: service.value, ...extra }
    : { service: "default", ...extra }
  const message = Array.isArray(options.message)
    ? options.message
        .map((item) => Inspectable.toStringUnknown(item, 0))
        .join(" ")
    : options.message === undefined
      ? ""
      : Inspectable.toStringUnknown(options.message, 0)

  switch (options.logLevel) {
    case "Trace":
    case "Debug":
      return Log.writeUnfiltered("DEBUG", message, fields)
    case "Warn":
      return Log.writeUnfiltered("WARN", message, fields)
    case "Error":
    case "Fatal":
      return Log.writeUnfiltered("ERROR", message, fields)
    default:
      return Log.writeUnfiltered("INFO", message, fields)
  }
})

const minimumLogLevel = () =>
  process.env.LOG_LEVEL?.trim().toLowerCase() === "debug"
    ? ("Debug" as const)
    : ("Info" as const)

export const layer = Layer.merge(
  Logger.layer([logger], { mergeWithExisting: false }),
  Layer.sync(References.MinimumLogLevel, minimumLogLevel),
)

export const create = (base: Fields = {}): Handle => ({
  debug: (msg, extra) =>
    call((item) => Effect.logDebug(item), base, msg, extra),
  info: (msg, extra) => call((item) => Effect.logInfo(item), base, msg, extra),
  warn: (msg, extra) =>
    call((item) => Effect.logWarning(item), base, msg, extra),
  error: (msg, extra) =>
    call((item) => Effect.logError(item), base, msg, extra),
  with: (extra) => create({ ...base, ...extra }),
})
