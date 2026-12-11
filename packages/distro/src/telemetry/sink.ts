import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import {
  RuntimeTelemetrySinkService,
  type RuntimeTelemetrySinkServiceApi,
  type TelemetrySinkRecordInput,
  TelemetrySinkRecordInputSchema,
} from "@outer/services/telemetry-sink"
import { hasSecretShapedText } from "@outer/utils"
import { redactCredentialText } from "#outer/redaction/shared"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import {
  Array as EffectArray,
  Config,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  type Scope,
  Semaphore,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"

const DEFAULT_RING_SIZE = 512
const DEFAULT_FILE_MAX_BYTES = 1024 * 1024
const DEFAULT_TOTAL_MAX_BYTES = 10 * 1024 * 1024
const FLUSH_DELAY = "5 seconds"
const TELEMETRY_FILE_PREFIX = "telemetry"
const TELEMETRY_FILE_NAME = /^telemetry-(\d+)\.jsonl$/u
const REDACTED_TELEMETRY_VALUE = "[redacted]"

type TelemetryFile = { readonly index: number; bytes: number }

type OuterTelemetrySinkRecord = Omit<TelemetrySinkRecordInput, "occurredAt"> & {
  readonly occurredAt: string
}

type OuterTelemetrySinkState = {
  readonly snapshot: () => ReadonlyArray<OuterTelemetrySinkRecord>
  readonly directory: string
}

function toTelemetrySinkError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause))
}

function positiveIntegerFromConfiguration(
  value: string | undefined,
  fallback: number,
): number {
  const parsed = Number.parseInt(value?.trim() ?? "", 10)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function telemetrySinkDirectory(input: {
  readonly path: EffectPath
  readonly directory?: string
}) {
  return Effect.gen(function* () {
    if (input.directory?.trim()) return input.path.resolve(input.directory)
    return input.path.join(
      (yield* resolveOuterRuntimeRoots).dataRoot,
      "telemetry",
    )
  })
}

function telemetryFilePath(input: {
  readonly path: EffectPath
  readonly directory: string
  readonly fileIndex: number
}) {
  return input.path.join(
    input.directory,
    `${TELEMETRY_FILE_PREFIX}-${String(input.fileIndex).padStart(4, "0")}.jsonl`,
  )
}

function jsonLineByteLength(line: string): number {
  return new TextEncoder().encode(line).byteLength
}

function isRestrictedTelemetryContentKey(key: string): boolean {
  const normalized = key.trim().toLowerCase()
  return (
    normalized.includes("authorization") ||
    normalized.includes("cookie") ||
    normalized.includes("credential") ||
    normalized.includes("apikey") ||
    normalized.includes("api_key") ||
    normalized.includes("api-key") ||
    normalized.includes("secret") ||
    normalized.includes("token") ||
    normalized.includes("password") ||
    normalized.includes("prompt") ||
    normalized.includes("message") ||
    normalized.includes("content") ||
    normalized.includes("transcript") ||
    normalized.includes("payload") ||
    normalized.includes("input") ||
    normalized.includes("output") ||
    normalized.includes("text") ||
    normalized.includes("delta") ||
    normalized.includes("argument") ||
    normalized === "args" ||
    normalized.endsWith("args") ||
    normalized.includes("path") ||
    normalized.includes("file") ||
    normalized.includes("directory") ||
    normalized === "cwd"
  )
}

function looksLikeFilesystemPath(value: string): boolean {
  const trimmed = value.trim()
  return (
    trimmed.startsWith("/") ||
    trimmed.startsWith("~/") ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  )
}

function redactTelemetrySinkValue(
  value: unknown,
  key?: string,
): GatewayJsonValue {
  if (Predicate.isString(value)) {
    if (
      (key && isRestrictedTelemetryContentKey(key)) ||
      (key !== "routeGroup" && looksLikeFilesystemPath(value)) ||
      hasSecretShapedText(value) ||
      redactCredentialText(value) !== value
    )
      return REDACTED_TELEMETRY_VALUE
    return value
  }
  if (key && isRestrictedTelemetryContentKey(key))
    return REDACTED_TELEMETRY_VALUE
  if (value === null || Predicate.isNumber(value) || Predicate.isBoolean(value))
    return value
  if (EffectArray.isArray(value)) {
    return value.map((entry) => redactTelemetrySinkValue(entry))
  }
  if (Predicate.isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entry]) => [
        entryKey,
        redactTelemetrySinkValue(entry, entryKey),
      ]),
    )
  }
  return REDACTED_TELEMETRY_VALUE
}

function redactTelemetrySinkFields(
  fields: TelemetrySinkRecordInput["fields"],
): Record<string, GatewayJsonValue> | undefined {
  if (!fields) return undefined
  const redacted = Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      redactTelemetrySinkValue(value, key),
    ]),
  )
  return Object.keys(redacted).length > 0 ? redacted : undefined
}

function telemetrySinkRecordFromInput(
  input: TelemetrySinkRecordInput,
): OuterTelemetrySinkRecord {
  const fields = redactTelemetrySinkFields(input.fields)
  let record: OuterTelemetrySinkRecord = {
    schemaVersion: input.schemaVersion,
    event: input.event,
    level: input.level,
    occurredAt: input.occurredAt ?? new Date().toISOString(),
  }
  if (input.runId) record = { ...record, runId: input.runId }
  if (input.threadId) record = { ...record, threadId: input.threadId }
  if (input.spaceId) record = { ...record, spaceId: input.spaceId }
  if (input.evidenceRefs) {
    const redactedRefs = input.evidenceRefs.map((ref) =>
      hasSecretShapedText(ref) || redactCredentialText(ref) !== ref
        ? REDACTED_TELEMETRY_VALUE
        : ref,
    )
    record = { ...record, evidenceRefs: redactedRefs }
  }
  if (fields) record = { ...record, fields }
  return record
}

function makeOuterTelemetrySinkService(input?: {
  readonly directory?: string
  readonly ringSize?: number
  readonly fileMaxBytes?: number
}): Effect.Effect<
  {
    readonly service: RuntimeTelemetrySinkServiceApi
    readonly state: OuterTelemetrySinkState
  },
  Config.ConfigError,
  FileSystem | Path | Scope.Scope
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const directory = yield* telemetrySinkDirectory({
      path,
      directory: input?.directory,
    })
    const ringSize =
      input?.ringSize ??
      positiveIntegerFromConfiguration(
        yield* Config.String("OUTER_TELEMETRY_RING_SIZE").pipe(
          Config.withDefault(""),
        ),
        DEFAULT_RING_SIZE,
      )
    const fileMaxBytes =
      input?.fileMaxBytes ??
      positiveIntegerFromConfiguration(
        yield* Config.String("OUTER_TELEMETRY_FILE_MAX_BYTES").pipe(
          Config.withDefault(""),
        ),
        DEFAULT_FILE_MAX_BYTES,
      )
    const totalMaxBytes = positiveIntegerFromConfiguration(
      yield* Config.String("OUTER_TELEMETRY_TOTAL_MAX_BYTES").pipe(
        Config.withDefault(""),
      ),
      DEFAULT_TOTAL_MAX_BYTES,
    )
    yield* fileSystem
      .makeDirectory(directory, { recursive: true })
      .pipe(Effect.orDie)
    const ring: OuterTelemetrySinkRecord[] = []
    const scope = yield* Effect.scope
    const writing = yield* Semaphore.make(1)
    const MAX_PENDING_LINES = 10_000
    const MAX_PENDING_BYTES = 16 * 1024 * 1024
    let pending: string[] = []
    let pendingBytes = 0
    let flushScheduled = false
    let held: TelemetryFile[] | undefined
    let fileIndex = 0
    let currentBytes = 0

    const heldFiles = Effect.gen(function* () {
      if (held !== undefined) return held
      const found: Array<TelemetryFile & { readonly modifiedAt: number }> = []
      for (const name of yield* fileSystem.readDirectory(directory)) {
        const index = TELEMETRY_FILE_NAME.exec(name)?.[1]
        if (index === undefined) continue
        const info = yield* fileSystem.stat(path.join(directory, name))
        found.push({
          index: Number(index),
          bytes: Number(info.size),
          modifiedAt: Option.getOrElse(info.mtime, () => new Date(0)).getTime(),
        })
      }
      const newest = found.reduce<TelemetryFile | undefined>(
        (latest, file) =>
          latest === undefined || file.index > latest.index ? file : latest,
        undefined,
      )
      fileIndex = newest?.index ?? 0
      currentBytes = newest?.bytes ?? 0
      held = found
        .toSorted((a, b) => a.modifiedAt - b.modifiedAt)
        .map(({ index, bytes }) => ({ index, bytes }))
      return held
    })

    const appendToCurrent = (text: string, bytes: number) =>
      Effect.gen(function* () {
        if (bytes === 0) return
        yield* fileSystem.writeFileString(
          telemetryFilePath({ path, directory, fileIndex }),
          text,
          { flag: "a" },
        )
        currentBytes += bytes
        const files = yield* heldFiles
        const current = files.find((file) => file.index === fileIndex)
        if (current === undefined)
          files.push({ index: fileIndex, bytes: currentBytes })
        else current.bytes = currentBytes
      })

    const trimToTotal = Effect.gen(function* () {
      const files = yield* heldFiles
      let total = files.reduce((sum, file) => sum + file.bytes, 0)
      while (total > totalMaxBytes) {
        const oldest = files.find((file) => file.index !== fileIndex)
        if (oldest === undefined) return
        yield* fileSystem.remove(
          telemetryFilePath({ path, directory, fileIndex: oldest.index }),
          { force: true },
        )
        const idx = files.indexOf(oldest)
        if (idx !== -1) files.splice(idx, 1)
        total -= oldest.bytes
      }
    })

    const enqueuePendingLine = (line: string) => {
      const bytes = jsonLineByteLength(line)
      pending.push(line)
      pendingBytes += bytes
      while (
        pending.length > 1 &&
        (pending.length > MAX_PENDING_LINES || pendingBytes > MAX_PENDING_BYTES)
      ) {
        const dropped = pending.shift()
        if (dropped !== undefined) pendingBytes -= jsonLineByteLength(dropped)
      }
    }

    const flushPending = writing.withPermits(1)(
      Effect.gen(function* () {
        const lines = pending
        pending = []
        pendingBytes = 0
        if (lines.length === 0) return
        let writtenCount = 0
        yield* Effect.gen(function* () {
          yield* heldFiles
          let batch = ""
          let batchBytes = 0
          let batchCount = 0
          for (const line of lines) {
            const lineBytes = jsonLineByteLength(line)
            if (
              currentBytes + batchBytes > 0 &&
              currentBytes + batchBytes + lineBytes > fileMaxBytes
            ) {
              yield* appendToCurrent(batch, batchBytes)
              writtenCount += batchCount
              batch = ""
              batchBytes = 0
              batchCount = 0
              fileIndex += 1
              currentBytes = 0
            }
            batch += line
            batchBytes += lineBytes
            batchCount += 1
          }
          yield* appendToCurrent(batch, batchBytes)
          writtenCount += batchCount
          yield* trimToTotal
        }).pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              const unwritten = lines.slice(writtenCount)
              if (unwritten.length === 0) return
              const existing = pending
              pending = []
              pendingBytes = 0
              for (const line of unwritten) enqueuePendingLine(line)
              for (const line of existing) enqueuePendingLine(line)
            }),
          ),
        )
      }),
    )

    const flushLater = Effect.suspend(() => {
      if (flushScheduled) return Effect.void
      flushScheduled = true
      return Effect.sleep(FLUSH_DELAY).pipe(
        Effect.andThen(
          Effect.sync(() => {
            flushScheduled = false
          }),
        ),
        Effect.andThen(flushPending),
        Effect.catch((cause) =>
          Effect.logWarning("Telemetry records could not be written.", {
            cause: String(cause),
          }),
        ),
        Effect.forkIn(scope),
        Effect.asVoid,
      )
    })

    yield* Effect.addFinalizer(() => flushPending.pipe(Effect.ignore))

    const service: RuntimeTelemetrySinkServiceApi = {
      record: (input) =>
        Effect.gen(function* () {
          const parsed = yield* Schema.decodeUnknownEffect(
            TelemetrySinkRecordInputSchema,
          )(input)
          const record = telemetrySinkRecordFromInput(parsed)
          ring.push(record)
          while (ring.length > ringSize) {
            ring.shift()
          }
          enqueuePendingLine(`${JSON.stringify(record)}\n`)
          yield* flushLater
        }).pipe(Effect.mapError(toTelemetrySinkError)),
      flush: () => flushPending.pipe(Effect.mapError(toTelemetrySinkError)),
    }

    return {
      service,
      state: {
        directory,
        snapshot: () => [...ring],
      },
    }
  })
}

export const outerTelemetrySinkServiceLayer = Layer.effect(
  RuntimeTelemetrySinkService,
  makeOuterTelemetrySinkService().pipe(
    Effect.map(({ service }) => RuntimeTelemetrySinkService.of(service)),
  ),
).pipe(
  Layer.provideMerge(BunFileSystem.layer),
  Layer.provideMerge(BunPath.layer),
)
