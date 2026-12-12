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

const format = logFormatFromEnv(process.env.OUTER_LOG_FORMAT)

function configuredLevel(): Level {
  return process.env.LOG_LEVEL?.trim().toLowerCase() === "debug"
    ? "DEBUG"
    : "INFO"
}

function shouldLog(input: Level): boolean {
  return levelPriority[input] >= levelPriority[configuredLevel()]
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

let write = (message: string) => {
  process.stderr.write(message)
  return message.length
}

export function logFormatFromEnv(value: string | undefined): Format {
  return value?.trim().toLowerCase() === "json" ? "json" : "text"
}

function formatError(error: Error, depth = 0): string {
  const result = error.message
  return error.cause instanceof Error && depth < 10
    ? `${result} Caused by: ${formatError(error.cause, depth + 1)}`
    : result
}

function sanitizeTextToken(value: string): string {
  return value.replace(/[\r\n\u0000-\u001f\u007f]/gu, (ch) =>
    ch === "\n"
      ? "\\n"
      : ch === "\r"
        ? "\\r"
        : ch === "\t"
          ? "\\t"
          : `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )
}

function formatValue(value: unknown): string {
  if (Schema.is(Schema.String)(value)) return sanitizeTextToken(value)
  if (value instanceof Error) return sanitizeTextToken(formatError(value))
  if (Predicate.isObjectKeyword(value)) {
    try {
      return sanitizeTextToken(
        JSON.stringify(serializeJsonValue(value)) ?? "[Unserializable]",
      )
    } catch {
      return "[Unserializable]"
    }
  }
  return sanitizeTextToken(String(value))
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
  if (value instanceof Date)
    return Number.isFinite(value.getTime())
      ? value.toISOString()
      : "Invalid Date"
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
  let entries: Array<[string, unknown]>
  try {
    entries = Object.entries(value)
  } catch {
    return "[Unserializable]"
  }
  for (const [key, entry] of entries) {
    try {
      serialized[key] = serializeJsonValue(entry, depth + 1, seen)
    } catch {
      serialized[key] = "[Unserializable]"
    }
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
    .map(([key, value]) => `${sanitizeTextToken(key)}=${formatValue(value)}`)
    .join(" ")
  const body = [
    input.timestamp.toISOString().slice(0, -1),
    `+${input.elapsedMs}ms`,
    prefix,
    input.message === undefined ? undefined : sanitizeTextToken(input.message),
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

export function writeUnfiltered(
  level: Level,
  message: string | undefined,
  fields: LogFields,
): void {
  const next = new Date()
  const diff = next.getTime() - last
  last = next.getTime()
  write(
    `${formatLogLine({
      format,
      level,
      timestamp: next,
      elapsedMs: diff,
      fields,
      message,
    })}\n`,
  )
}

export function create(tags?: LogFields): Logger {
  const normalizedTags: LogFields = {}
  for (const [key, value] of Object.entries(
    Schema.decodeUnknownSync(LogFieldsSchema)(tags ?? {}),
  )) {
    normalizedTags[key] = value
  }

  function emit(level: Level, message: string | undefined, extra?: LogFields) {
    writeUnfiltered(level, message, {
      ...normalizedTags,
      ...extra,
    })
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

  return result
}
