import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Path,
  Queue,
  Schema,
  Stream,
} from "effect"
import {
  DriverError,
  driverError,
  MAX_FRAME_BYTES,
  MAX_RECORD_BYTES,
  type Observation,
  ObservationSchema,
  ReportSchema,
  INVESTIGATION_REPORT_SCHEMA_VERSION,
} from "#environment-driver/contracts"
import { makeSentCommands } from "#environment-driver/sent-commands"
import * as Crypto from "@outer/utils/crypto"

const INVESTIGATION_RECORDING_SCHEMA_VERSION =
  "outer.investigation-recording.v1" as const

export const observationTime = Clock.currentTimeMillis.pipe(
  Effect.map((at) => new Date(at).toISOString()),
)
const PRIVATE_FIELD =
  /token|api.?key|secret|password|credential|authorization|cookie|privateKey|handle|recordingExclusions/iu

export function redactText(value: string, secrets: ReadonlyArray<string>) {
  let redacted = value
  for (const secret of secrets)
    if (secret.length > 0) redacted = redacted.replaceAll(secret, "[redacted]")
  return redacted
}

export function redactObservedText(
  value: string,
  secrets: ReadonlyArray<string>,
): string {
  const redacted = redactText(value, secrets)
  return redacted.length > 8192
    ? `${redacted.slice(0, 8192)}[truncated]`
    : redacted
}

export const OBSERVED_ITEMS = 100
const RECORDING_QUEUE_CAPACITY = 1024

export function redactObservation(
  value: Schema.Json,
  secrets: ReadonlyArray<string>,
  items = OBSERVED_ITEMS,
  depth = 0,
): Schema.Json {
  if (depth > 12) return "[depth limit]"
  if (typeof value === "string") return redactObservedText(value, secrets)
  if (Array.isArray(value))
    return value
      .slice(0, items)
      .map((entry) => redactObservation(entry, secrets, items, depth + 1))
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, OBSERVED_ITEMS)
        .map(([key, entry]) => [
          key,
          PRIVATE_FIELD.test(key) &&
          (typeof entry === "string" ||
            (typeof entry === "object" && entry !== null))
            ? "[redacted]"
            : redactObservation(entry, secrets, items, depth + 1),
        ]),
    )
  return value
}

export function outputFile(destination: string, runtimeRoot: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const absolute = path.resolve(destination)
    const parent = yield* fs
      .realPath(path.dirname(absolute))
      .pipe(
        Effect.catchReason("PlatformError", "NotFound", () =>
          Effect.fail(
            driverError(
              "invalid_input",
              `Observation output ${absolute} cannot be written: its folder does not exist.`,
            ),
          ),
        ),
      )
    const target = path.join(parent, path.basename(absolute))
    const root = yield* fs.realPath(runtimeRoot)
    if (target === root || target.startsWith(`${root}${path.sep}`))
      return yield* driverError(
        "invalid_input",
        "Observation output must be outside runtime storage.",
      )
    return yield* fs.open(target, { flag: "wx", mode: 0o600 })
  })
}

export function makeObservations(input: {
  readonly environmentId: string
  readonly runtimeRoot: string
  readonly secrets: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope
    const startedAt = yield* observationTime
    let endedAt: string | null = null
    const retained: Array<{
      readonly event: Observation
      readonly bytes: number
    }> = []
    let retainedBytes = 0
    let ordinal = 0
    let dropped = 0
    let recordingDropped = 0
    const commands = makeSentCommands()
    let state: typeof ReportSchema.Type.coverage.recording = "off"
    let recorder:
      | {
          readonly queue: Queue.Queue<Observation, Cause.Done>
          readonly done: Effect.Effect<void>
        }
      | undefined

    const append = (kind: string, value: Schema.Json) =>
      Effect.gen(function* () {
        let safe = redactObservation(value, input.secrets)
        if (new TextEncoder().encode(JSON.stringify(safe)).byteLength > 131_072)
          safe = { unavailable: "observation_size_limit" }
        const event = {
          ordinal: ++ordinal,
          at: yield* observationTime,
          kind,
          value: safe,
        }
        commands.note(event, value)
        const bytes = new TextEncoder().encode(JSON.stringify(event)).byteLength
        retained.push({ event, bytes })
        retainedBytes += bytes
        while (retainedBytes > 524_288 || retained.length > 128) {
          const removed = retained.shift()
          if (removed !== undefined) retainedBytes -= removed.bytes
          dropped++
        }
        if (
          recorder !== undefined &&
          !(yield* Queue.offer(recorder.queue, event))
        ) {
          dropped++
          recordingDropped++
        }
        return event
      })
    const report = Effect.sync((): typeof ReportSchema.Type => ({
      schemaVersion: INVESTIGATION_REPORT_SCHEMA_VERSION,
      environmentId: input.environmentId,
      startedAt,
      endedAt,
      coverage: {
        complete: false,
        scope: "selected_interface_observations",
        dropped,
        recording: state,
      },
      observations: retained.map(({ event }) => event),
    }))
    const stopRecording = Effect.suspend(() => {
      const current = recorder
      recorder = undefined
      return current === undefined
        ? Effect.void
        : Queue.end(current.queue).pipe(Effect.andThen(current.done))
    })
    const startRecording = (destination: string, maxBytes = MAX_RECORD_BYTES) =>
      Effect.gen(function* () {
        yield* stopRecording
        recordingDropped = 0
        const queue = yield* Queue.bounded<Observation, Cause.Done>(
          RECORDING_QUEUE_CAPACITY,
        )
        const ready = yield* Deferred.make<void, DriverError>()
        const worker = yield* Effect.scoped(
          Effect.gen(function* () {
            const file = yield* outputFile(destination, input.runtimeRoot)
            let bytes = 0
            const write = (entries: ReadonlyArray<Schema.Json>) =>
              Effect.gen(function* () {
                if (entries.length === 0) return
                const encoded = new TextEncoder().encode(
                  entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
                )
                yield* file.writeAll(encoded)
                bytes += encoded.byteLength
              })
            yield* write([
              {
                kind: "header",
                schemaVersion: INVESTIGATION_RECORDING_SCHEMA_VERSION,
                environmentId: input.environmentId,
                startedAt: yield* observationTime,
              },
            ])
            state = "active"
            yield* Deferred.succeed(ready, undefined)
            yield* Stream.fromQueue(queue).pipe(
              Stream.runForEachArray((events) =>
                Effect.gen(function* () {
                  if (state !== "active") return
                  const kept: Array<Schema.Json> = []
                  let pending = bytes
                  let full = false
                  for (const event of events) {
                    const entry = { kind: "observation", event }
                    const size =
                      new TextEncoder().encode(JSON.stringify(entry))
                        .byteLength + 1
                    if (pending + size + 512 > maxBytes) {
                      full = true
                      break
                    }
                    kept.push(entry)
                    pending += size
                  }
                  yield* write(kept)
                  if (!full) return
                  state = "size_limit"
                  yield* write([
                    {
                      kind: "footer",
                      endedAt: yield* observationTime,
                      reason: state,
                      dropped: recordingDropped,
                    },
                  ])
                }),
              ),
            )
            if (state === "active") {
              state = "closed"
              yield* write([
                {
                  kind: "footer",
                  endedAt: yield* observationTime,
                  reason: state,
                  dropped: recordingDropped,
                },
              ])
            }
          }),
        ).pipe(
          Effect.catch((failure) =>
            Effect.gen(function* () {
              state = "failed"
              yield* Deferred.fail(
                ready,
                failure instanceof DriverError
                  ? failure
                  : driverError(
                      "output_failed",
                      `Recording could not open or write its destination ${destination}: ${failure.message}`,
                    ),
              )
            }),
          ),
          Effect.ensuring(Queue.shutdown(queue)),
          Effect.forkIn(scope),
        )
        recorder = { queue, done: Fiber.join(worker) }
        yield* Deferred.await(ready)
      })
    yield* Effect.addFinalizer(() => stopRecording)
    return {
      append,
      commands,
      report,
      stopRecording,
      startRecording,
      close: Effect.gen(function* () {
        endedAt = yield* observationTime
        yield* stopRecording
      }),
      export: (destination: string) =>
        Effect.scoped(
          Effect.gen(function* () {
            const file = yield* outputFile(destination, input.runtimeRoot)
            const value = yield* report
            const bytes = new TextEncoder().encode(`${JSON.stringify(value)}\n`)
            if (bytes.byteLength > MAX_FRAME_BYTES)
              return yield* driverError(
                "limit_exceeded",
                "The report exceeds one MiB.",
              )
            yield* file.writeAll(bytes)
            return value
          }),
        ),
      events: (after: number) =>
        report.pipe(
          Effect.map((current) => ({
            coverage: current.coverage,
            observations: current.observations.filter(
              (event) => event.ordinal > after,
            ),
          })),
        ),
    }
  })
}

const RecordingHeaderSchema = Schema.Struct({
  kind: Schema.Literal("header"),
  schemaVersion: Schema.Literal(INVESTIGATION_RECORDING_SCHEMA_VERSION),
  environmentId: Schema.String,
  startedAt: Schema.String,
})
const RecordingFooterSchema = Schema.Struct({
  kind: Schema.Literal("footer"),
  endedAt: Schema.String,
  reason: Schema.Literals(["closed", "size_limit"]),
  dropped: Schema.Int,
})
const RecordingEventSchema = Schema.Struct({
  kind: Schema.Literal("observation"),
  event: ObservationSchema,
})

export function readInvestigationReport(file: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const info = yield* fs.stat(file)
    if (info.type !== "File" || info.size > BigInt(MAX_RECORD_BYTES))
      return yield* driverError(
        "limit_exceeded",
        "The recording is not a file within the 256 MiB read limit.",
      )
    let header: typeof RecordingHeaderSchema.Type | undefined
    let footer: typeof RecordingFooterSchema.Type | undefined
    let report: typeof ReportSchema.Type | undefined
    const retained: Observation[] = []
    let retainedBytes = 0
    let dropped = 0
    let pending = ""
    const decoder = new TextDecoder()
    const line = (text: string) =>
      Effect.gen(function* () {
        if (!text.trim()) return yield* Effect.void
        if (new TextEncoder().encode(text).byteLength > MAX_FRAME_BYTES)
          return yield* driverError(
            "limit_exceeded",
            "A recording frame exceeds one MiB.",
          )
        const value = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Json),
        )(text)
        if (header === undefined && report === undefined) {
          if (Schema.is(ReportSchema)(value)) {
            report = value
            return yield* Effect.void
          }
          header = yield* Schema.decodeUnknownEffect(RecordingHeaderSchema)(
            value,
          )
          return yield* Effect.void
        }
        if (report !== undefined || footer !== undefined)
          return yield* driverError(
            "invalid_input",
            "The report has data after its final record.",
          )
        if (Schema.is(RecordingFooterSchema)(value)) {
          footer = value
          return yield* Effect.void
        }
        const event = (yield* Schema.decodeUnknownEffect(RecordingEventSchema)(
          value,
        )).event
        const previous = retained.at(-1)
        if (previous !== undefined && event.ordinal <= previous.ordinal)
          return yield* driverError(
            "invalid_input",
            "Recording ordinals are not increasing.",
          )
        retained.push(event)
        retainedBytes += new TextEncoder().encode(
          JSON.stringify(event),
        ).byteLength
        while (retained.length > 128 || retainedBytes > 524_288) {
          const first = retained.shift()
          if (first !== undefined)
            retainedBytes -= new TextEncoder().encode(
              JSON.stringify(first),
            ).byteLength
          dropped++
        }
        return yield* Effect.void
      })
    yield* fs.stream(file).pipe(
      Stream.runForEach((chunk) =>
        Effect.gen(function* () {
          pending += decoder.decode(chunk, { stream: true })
          let end = pending.indexOf("\n")
          while (end !== -1) {
            yield* line(pending.slice(0, end))
            pending = pending.slice(end + 1)
            end = pending.indexOf("\n")
          }
          if (new TextEncoder().encode(pending).byteLength > MAX_FRAME_BYTES)
            yield* driverError(
              "limit_exceeded",
              "An incomplete recording frame exceeds one MiB.",
            )
        }),
      ),
    )
    pending += decoder.decode()
    if (pending.trim())
      yield* line(pending).pipe(
        Effect.catch((error) => {
          if (header === undefined) return Effect.fail(error)
          dropped++
          footer = undefined
          return Effect.void
        }),
      )
    if (report !== undefined) return report
    if (header === undefined)
      return yield* driverError("invalid_input", "The recording has no header.")
    return Schema.decodeUnknownSync(ReportSchema)({
      schemaVersion: INVESTIGATION_REPORT_SCHEMA_VERSION,
      environmentId: header.environmentId,
      startedAt: header.startedAt,
      endedAt: footer?.endedAt ?? null,
      coverage: {
        complete: false,
        scope: "selected_interface_observations",
        dropped: dropped + (footer?.dropped ?? 0),
        recording: footer?.reason ?? "failed",
      },
      observations: retained,
    })
  })
}

export function verifyFile(input: {
  readonly root: string
  readonly environmentRoot: string
  readonly path: string
  readonly exists?: boolean
  readonly equals?: string
  readonly sha256?: string
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.realPath(input.root)
    const environment = yield* fs.realPath(input.environmentRoot)
    const selected = path.resolve(root, input.path)
    if (!selected.startsWith(`${environment}${path.sep}`))
      return yield* driverError(
        "unauthorized",
        "Effect checks must remain inside the isolated environment.",
      )
    const inEnvironment = (resolved: string) =>
      resolved.startsWith(`${environment}${path.sep}`)
    let ancestor = path.dirname(selected)
    while (!(yield* fs.exists(ancestor)) && ancestor !== root)
      ancestor = path.dirname(ancestor)
    if (!inEnvironment(yield* fs.realPath(ancestor)))
      return yield* driverError(
        "unauthorized",
        "Effect checks refuse links outside the isolated environment.",
      )
    const assertion = {
      path: input.path,
      exists: input.exists ?? true,
      equals: input.equals ?? null,
      sha256: input.sha256 ?? null,
    }
    const exists = yield* fs.exists(selected)
    if (!exists)
      return {
        kind: "file",
        path: input.path,
        assertion,
        scope: "isolated_workspace_file",
        status:
          input.exists === false &&
          input.equals === undefined &&
          input.sha256 === undefined
            ? "passed"
            : "failed",
        observedAt: yield* observationTime,
        exists,
      }
    const target = yield* fs.realPath(selected)
    if (!inEnvironment(target))
      return yield* driverError(
        "unauthorized",
        "Effect checks refuse links outside the isolated environment.",
      )
    const info = yield* fs.stat(target)
    if (info.type !== "File" || info.size > BigInt(MAX_FRAME_BYTES))
      return {
        kind: "file",
        path: input.path,
        assertion,
        scope: "isolated_workspace_file",
        status: "unavailable",
        reason: "not_a_bounded_file",
        observedAt: yield* observationTime,
      }
    const bytes = yield* Effect.gen(function* () {
      const chunks: Array<Uint8Array> = []
      let total = 0
      yield* fs.stream(target, { chunkSize: 65_536 }).pipe(
        Stream.runForEach((chunk) =>
          Effect.gen(function* () {
            total += chunk.byteLength
            if (total > MAX_FRAME_BYTES)
              return yield* driverError(
                "limit_exceeded",
                "The selected file exceeds one MiB.",
              )
            chunks.push(chunk)
            return yield* Effect.void
          }),
        ),
      )
      const result = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        result.set(chunk, offset)
        offset += chunk.byteLength
      }
      return result
    }).pipe(Effect.catch(() => Effect.succeed(null)))
    if (bytes === null)
      return {
        kind: "file",
        path: input.path,
        assertion,
        scope: "isolated_workspace_file",
        status: "unavailable",
        reason: "bounded_read_failed",
        observedAt: yield* observationTime,
      }
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest("SHA-256", bytes)
    const sha256 = [...digest]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("")
    const passed =
      input.exists !== false &&
      (input.sha256 === undefined || input.sha256 === sha256) &&
      (input.equals === undefined ||
        new TextDecoder().decode(bytes) === input.equals)
    return {
      kind: "file",
      path: input.path,
      assertion,
      scope: "isolated_workspace_file",
      status: passed ? "passed" : "failed",
      sha256,
      bytes: bytes.byteLength,
      resolvedPath: target,
      observedAt: yield* observationTime,
    }
  })
}
