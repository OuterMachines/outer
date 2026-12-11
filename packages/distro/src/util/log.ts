import { Predicate, Schema } from "effect"

export * as Log from "./log.js"

type Level = "DEBUG" | "INFO" | "WARN" | "ERROR"
type Format = "text" | "json"

const LogFieldsSchema = Schema.Record(Schema.String, Schema.Unknown)
type DecodedLogFields = Schema.Schema.Type<typeof LogFieldsSchema>
type LogFields = {
  -readonly [Key in keyof DecodedLogFields]: DecodedLogFields[Key]
}

interface SerializedLogObject {
  readonly [key: string]: SerializedLogValue
}

type SerializedLogValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | ReadonlyArray<SerializedLogValue>
  | SerializedLogObject

type SerializedError = {
  message: string
  stack?: string
  cause?: SerializedLogValue
}

type LogLineInput = {
  readonly format: Format
  readonly level: Level
  readonly timestamp: Date
  readonly elapsedMs: number
  readonly fields: LogFields
  readonly message?: string
}

const levelPriority = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
} satisfies Record<Level, number>

let level: Level =
  process.env.LOG_LEVEL?.trim().toLowerCase() === "debug" ? "DEBUG" : "INFO"
const format = logFormatFromEnv(process.env.OUTER_LOG_FORMAT)

function shouldLog(input: Level): boolean {
  return levelPriority[input] >= levelPriority[level]
}

type Logger = {
  debug(message?: string, extra?: LogFields): void
  info(message?: string, extra?: LogFields): void
  warn(message?: string, extra?: LogFields): void
  error(message?: string, extra?: LogFields): void
  tag(key: string, value: string): Logger
  clone(): Logger
  time(
    message: string,
    extra?: LogFields,
  ): {
    stop(): void
    [Symbol.dispose](): void
  }
}

const loggers = new Map<string, Logger>()

let write = (message: string) => {
  process.stderr.write(message)
  return message.length
}

export const Default = create({ service: "default" })

export function logFormatFromEnv(value: string | undefined): Format {
  return value?.trim().toLowerCase() === "json" ? "json" : "text"
}

function formatError(error: Error, depth = 0): string {
  const result = error.message
  return error.cause instanceof Error && depth < 10
    ? `${result} Caused by: ${formatError(error.cause, depth + 1)}`
    : result
}

function formatValue(value: unknown): string {
  if (Schema.is(Schema.String)(value)) return value
  if (value instanceof Error) return formatError(value)
  if (Predicate.isObjectKeyword(value))
    return JSON.stringify(value) ?? "[Unserializable]"
  return String(value)
}

function serializeError(error: Error, depth = 0) {
  const result: SerializedError = {
    message: error.message,
  }
  if (error.stack) result.stack = error.stack
  if (error.cause !== undefined && depth < 10) {
    result.cause = serializeJsonValue(error.cause, depth + 1)
  }
  return result
}

function serializeJsonValue(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): SerializedLogValue {
  if (Schema.is(Schema.String)(value)) return value
  if (value instanceof Error) return serializeError(value, depth)
  if (value instanceof Date) return value.toISOString()
  if (Predicate.isBigInt(value)) return value.toString()
  if (Predicate.isFunction(value) || Schema.is(Schema.Symbol)(value)) {
    return String(value)
  }
  if (Schema.is(Schema.Number)(value) || Schema.is(Schema.Boolean)(value))
    return value
  if (!Predicate.isObjectKeyword(value))
    return value === undefined ? undefined : null
  if (seen.has(value)) return "[Circular]"
  if (depth >= 20) return "[MaxDepth]"

  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((entry) => serializeJsonValue(entry, depth + 1, seen))
  }

  const serialized: Record<string, SerializedLogValue> = {}
  for (const [key, entry] of Object.entries(value)) {
    serialized[key] = serializeJsonValue(entry, depth + 1, seen)
  }
  return serialized
}

function cleanFields(fields: LogFields): LogFields {
  return Object.fromEntries(
    Object.entries(fields).filter(
      (entry) => entry[1] !== undefined && entry[1] !== null,
    ),
  )
}

function formatTextLogLine(input: LogLineInput): string {
  const prefix = Object.entries(cleanFields(input.fields))
    .map(([key, value]) => `${key}=${formatValue(value)}`)
    .join(" ")
  const body = [
    input.timestamp.toISOString().slice(0, -1),
    `+${input.elapsedMs}ms`,
    prefix,
    input.message,
  ]
    .filter(Boolean)
    .join(" ")
  return `${input.level.padEnd(5)} ${body}`
}

function formatJsonLogLine(input: LogLineInput): string {
  const fields = Object.fromEntries(
    Object.entries(cleanFields(input.fields)).map(([key, value]) => [
      key,
      serializeJsonValue(value),
    ]),
  )
  const message =
    input.message === undefined ? "" : serializeJsonValue(input.message)
  return JSON.stringify({
    ...fields,
    ts: input.timestamp.toISOString(),
    level: input.level,
    msg: message,
  })
}

function formatLogLine(input: LogLineInput): string {
  return input.format === "json"
    ? formatJsonLogLine(input)
    : formatTextLogLine(input)
}

let last = Date.now()

export function create(tags?: LogFields): Logger {
  const normalizedTags: LogFields = {}
  for (const [key, value] of Object.entries(
    Schema.decodeUnknownSync(LogFieldsSchema)(tags ?? {}),
  )) {
    normalizedTags[key] = value
  }

  const service = normalizedTags.service
  if (Schema.is(Schema.String)(service)) {
    const cached = loggers.get(service)
    if (cached) return cached
  }

  function emit(level: Level, message: string | undefined, extra?: LogFields) {
    const next = new Date()
    const diff = next.getTime() - last
    last = next.getTime()
    write(
      `${formatLogLine({
        format,
        level,
        timestamp: next,
        elapsedMs: diff,
        fields: {
          ...normalizedTags,
          ...extra,
        },
        message,
      })}\n`,
    )
  }

  const result: Logger = {
    debug(message, extra) {
      if (shouldLog("DEBUG")) emit("DEBUG", message, extra)
    },
    info(message, extra) {
      if (shouldLog("INFO")) emit("INFO", message, extra)
    },
    warn(message, extra) {
      if (shouldLog("WARN")) emit("WARN", message, extra)
    },
    error(message, extra) {
      if (shouldLog("ERROR")) emit("ERROR", message, extra)
    },
    tag(key, value) {
      normalizedTags[key] = value
      return result
    },
    clone() {
      return create({ ...normalizedTags })
    },
    time(message, extra) {
      const startedAt = Date.now()
      result.info(message, { status: "started", ...extra })
      function stop() {
        result.info(message, {
          status: "completed",
          duration: Date.now() - startedAt,
          ...extra,
        })
      }
      return {
        stop,
        [Symbol.dispose]() {
          stop()
        },
      }
    },
  }

  if (Schema.is(Schema.String)(service)) {
    loggers.set(service, result)
  }

  return result
}
