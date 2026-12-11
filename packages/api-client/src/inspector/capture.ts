import { Cause, Clock, Effect, FileSystem, Path, Schema } from "effect"
import {
  TASK_INSPECTION_MAX_BYTES,
  TaskInspectionEntrySchema,
  TaskInspectionArtifactSchema,
  TaskInspectionFrameSchema,
  TaskInspectionHistorySchema,
  TaskInspectionSchema,
  type TaskInspection,
} from "@outer/gate/contracts/task-inspection"
import { apiClientError } from "#api-client/errors"

export const INSPECTOR_CAPTURE_SCHEMA_VERSION =
  "outer.inspector-capture.v1" as const
const INSPECTOR_RECORDING_SCHEMA_VERSION =
  "outer.inspector-recording.v1" as const

export const InspectionPayloadSchema = Schema.Union([
  TaskInspectionSchema,
  TaskInspectionHistorySchema,
  TaskInspectionEntrySchema,
  TaskInspectionArtifactSchema,
])
export const InspectionCaptureSchema = Schema.Struct({
  schemaVersion: Schema.Literal(INSPECTOR_CAPTURE_SCHEMA_VERSION),
  kind: Schema.Literal("save"),
  capturedAt: Schema.String,
  snapshot: TaskInspectionSchema,
  selected: InspectionPayloadSchema,
})
export const InspectionRecordingSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("header"),
    schemaVersion: Schema.Literal(INSPECTOR_RECORDING_SCHEMA_VERSION),
    taskId: Schema.String,
    startedAt: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("observation"),
    ordinal: Schema.Int,
    receivedAt: Schema.String,
    frame: TaskInspectionFrameSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("footer"),
    endedAt: Schema.String,
    reason: Schema.Literals(["closed", "size_limit"]),
  }),
])
export const captureTime = Clock.currentTimeMillis.pipe(
  Effect.map((at) => new Date(at).toISOString()),
)

export function portableSnapshot(snapshot: TaskInspection): TaskInspection {
  const { recordingExclusions: _excluded, ...portable } = snapshot
  return portable
}

function canonicalExclusionPath(
  file: string,
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const resolved = yield* fs
      .realPath(file)
      .pipe(Effect.orElseSucceed(() => undefined))
    if (resolved !== undefined) return resolved
    const parent = path.dirname(file)
    if (parent === file) return file
    return path.join(yield* canonicalExclusionPath(parent), path.basename(file))
  })
}

function normalizeForComparison(value: string) {
  return process.platform === "darwin" || process.platform === "win32"
    ? value.toLowerCase()
    : value
}

export function openInspectionOutput(
  destination: string,
  exclusions: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (exclusions.length === 0)
      return yield* apiClientError(
        "invalid_configuration",
        "The Gateway did not supply its runtime storage exclusions.",
      )
    const absolute = path.resolve(destination)
    const parent = yield* fs.realPath(path.dirname(absolute))
    const target = path.join(parent, path.basename(absolute))
    const normalizedTarget = normalizeForComparison(target)
    for (const excluded of exclusions) {
      const lexical = path.resolve(excluded)
      const canonical = yield* canonicalExclusionPath(lexical)
      if (
        [canonical, lexical].some((root) => {
          const normalizedRoot = normalizeForComparison(root)
          return (
            normalizedTarget === normalizedRoot ||
            normalizedTarget.startsWith(`${normalizedRoot}${path.sep}`)
          )
        })
      )
        return yield* apiClientError(
          "invalid_configuration",
          "Inspector output must be outside runtime-managed storage.",
        )
    }
    return yield* fs.open(target, { flag: "wx", mode: 0o600 })
  })
}

export function makeInspectionRecorder(input: {
  readonly destination: string
  readonly exclusions: ReadonlyArray<string>
  readonly taskId: string
  readonly maxBytes: number
}) {
  return Effect.gen(function* () {
    const file = yield* openInspectionOutput(
      input.destination,
      input.exclusions,
    )
    let bytes = 0
    let ordinal = 0
    let stopped = false
    const write = (value: typeof InspectionRecordingSchema.Type) =>
      Effect.gen(function* () {
        const encoded = new TextEncoder().encode(`${JSON.stringify(value)}\n`)
        yield* file.writeAll(encoded)
        bytes += encoded.byteLength
      })
    const footer = (reason: "closed" | "size_limit") =>
      Effect.gen(function* () {
        if (stopped) return
        stopped = true
        yield* write({ kind: "footer", reason, endedAt: yield* captureTime })
      })
    yield* write({
      kind: "header",
      schemaVersion: INSPECTOR_RECORDING_SCHEMA_VERSION,
      taskId: input.taskId,
      startedAt: yield* captureTime,
    })
    yield* Effect.addFinalizer(() =>
      footer("closed").pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "The inspection capture could not write its closing footer.",
                { cause },
              ),
        ),
      ),
    )
    return {
      append: (frame: typeof TaskInspectionFrameSchema.Type) =>
        Effect.gen(function* () {
          if (stopped) return "stopped" as const
          const oversized =
            new TextEncoder().encode(JSON.stringify(frame)).byteLength >
            TASK_INSPECTION_MAX_BYTES - 512
          const value = {
            kind: "observation" as const,
            ordinal: ++ordinal,
            receivedAt: yield* captureTime,
            frame: oversized
              ? {
                  kind: "gap" as const,
                  observedAt: yield* captureTime,
                  reason: "recording_frame_limit",
                }
              : frame,
          }
          if (
            bytes +
              new TextEncoder().encode(JSON.stringify(value)).byteLength +
              512 >
            input.maxBytes
          ) {
            yield* footer("size_limit")
            return "size_limit" as const
          }
          yield* write(value).pipe(
            Effect.tapError(() =>
              Effect.sync(() => {
                stopped = true
              }),
            ),
          )
          return "recorded" as const
        }),
    }
  })
}
