import fs from "node:fs"
import path from "node:path"
import { Writable } from "node:stream"
import { Schema } from "effect"
import { app } from "electron"

const Level = Schema.Literals(["DEBUG", "INFO", "WARN", "ERROR"])
type Level = Schema.Schema.Type<typeof Level>

const levelPriority = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
} satisfies Record<Level, number>

export type LogMetadataValue = Schema.Json | Error | undefined
export type LogMetadata = Readonly<Record<string, LogMetadataValue>>
interface MutableLogMetadata {
  [key: string]: LogMetadataValue
}

const MAX_LOG_FILE_BYTES = 10 * 1024 * 1024

let minLevel: Level = "INFO"
let stream: NodeJS.WritableStream = process.stderr
let activeLogDir: string | null = null
let activeFileStream: fs.WriteStream | null = null
let activeFileBytes = 0
let rotationCounter = 0
const closedOutput = new Writable({
  write: (_chunk, _encoding, done) => done(),
})

export namespace Log {
  export const LogLevel = Level
  export type LogLevel = Level

  export type Logger = {
    debug(message: string, extra?: LogMetadata): void
    info(message: string, extra?: LogMetadata): void
    warn(message: string, extra?: LogMetadata): void
    error(message: string, extra?: LogMetadata): void
    tag(key: string, value: string): Logger
    time(message: string, extra?: LogMetadata): Disposable & { stop(): void }
  }

  export function init(options?: { level?: LogLevel; print?: boolean }) {
    if (options?.level) minLevel = options.level
    if (options?.print) {
      process.stderr.on("error", () => {
        stream = closedOutput
      })
      return
    }

    const logDir = path.join(app.getPath("userData"), "logs")
    fs.mkdirSync(logDir, { recursive: true })
    activeLogDir = logDir
    openNextLogFile(logDir)
  }

  function openNextLogFile(logDir: string) {
    if (activeFileStream !== null) {
      activeFileStream.end()
      activeFileStream = null
    }
    const stamp = new Date().toISOString().split(".")[0].replace(/:/g, "")
    let logFile = path.join(logDir, `${stamp}.log`)
    while (fs.existsSync(logFile)) {
      rotationCounter += 1
      logFile = path.join(logDir, `${stamp}-${rotationCounter}.log`)
    }
    activeFileStream = fs.createWriteStream(logFile, { flags: "a" })
    stream = activeFileStream
    activeFileBytes = 0
    cleanup(logDir)
  }

  function writeLine(line: string) {
    if (activeLogDir !== null) {
      const bytes = Buffer.byteLength(line)
      if (activeFileBytes > 0 && activeFileBytes + bytes > MAX_LOG_FILE_BYTES) {
        openNextLogFile(activeLogDir)
      }
      activeFileBytes += bytes
    }
    stream.write(line)
  }

  function cleanup(dir: string) {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".log"))
      .sort()
    if (files.length <= 10) return
    for (const file of files.slice(0, -10)) {
      fs.unlinkSync(path.join(dir, file))
    }
  }

  let last = Date.now()

  function format(
    level: Level,
    tags: LogMetadata,
    message: string,
    extra?: LogMetadata,
  ) {
    const now = new Date()
    const diff = now.getTime() - last
    last = now.getTime()

    const pairs = { ...tags, ...extra }
    const prefix = Object.entries(pairs)
      .filter(([, v]) => v != null)
      .map(([k, v]) => {
        if (v instanceof Error) return `${k}=${v.message}`
        if (typeof v === "object") return `${k}=${JSON.stringify(v)}`
        return `${k}=${v}`
      })
      .join(" ")

    const pad = level === "INFO" || level === "WARN" ? level + " " : level
    return `${pad} ${now.toISOString().split(".")[0]} +${diff}ms ${prefix} ${message}\n`
  }

  const loggers = new Map<string, Logger>()

  export function create(tags?: LogMetadata): Logger {
    const loggerTags: MutableLogMetadata = { ...tags }
    const service = loggerTags.service
    if (Schema.is(Schema.String)(service)) {
      const cached = loggers.get(service)
      if (cached) return cached
    }

    function log(level: Level, message: string, extra?: LogMetadata) {
      if (levelPriority[level] >= levelPriority[minLevel]) {
        writeLine(format(level, loggerTags, message, extra))
      }
    }

    const logger: Logger = {
      debug: (msg, extra) => log("DEBUG", msg, extra),
      info: (msg, extra) => log("INFO", msg, extra),
      warn: (msg, extra) => log("WARN", msg, extra),
      error: (msg, extra) => log("ERROR", msg, extra),
      tag(key, value) {
        loggerTags[key] = value
        return logger
      },
      time(message, extra) {
        const start = Date.now()
        logger.info(message, { status: "started", ...extra })
        function stop() {
          logger.info(message, {
            status: "completed",
            duration: Date.now() - start,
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
      loggers.set(service, logger)
    }

    return logger
  }
}
