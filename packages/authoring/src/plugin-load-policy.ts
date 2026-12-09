import { Context, Data, Duration, Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

export const PluginLoadDeadline = Context.Reference<Duration.Duration>(
  "@outer/authoring/PluginLoadDeadline",
  { defaultValue: () => Duration.seconds(60) },
)

export function pluginLoadDeadlineText(deadline: Duration.Duration) {
  const seconds = Duration.toSeconds(deadline)
  return `${seconds} ${seconds === 1 ? "second" : "seconds"}`
}

export function underPluginLoadDeadline<A, E, R, E2, R2>(
  load: Effect.Effect<A, E, R>,
  expired: (deadline: Duration.Duration) => Effect.Effect<A, E2, R2>,
) {
  return Effect.flatMap(PluginLoadDeadline, (deadline) =>
    load.pipe(
      Effect.timeoutOrElse({
        duration: deadline,
        orElse: () => expired(deadline),
      }),
    ),
  )
}

export const decodePluginLoadFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      pluginId: Schema.String,
      failures: Schema.Number,
      reason: Schema.String,
    }),
  ),
)

export type PluginLoadMarker = {
  readonly path: string
  readonly failures: number
}

export class PluginLoadSkipped extends Data.TaggedError("PluginLoadSkipped")<{
  readonly pluginId: string
  readonly failures: number
  readonly message: string
}> {}

const FAILED_LOADS_BEFORE_SKIP = 2

export function writePluginLoadFailure(input: {
  readonly markerPath: string
  readonly pluginId: string
  readonly failures: number
  readonly reason: string
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    yield* fs.makeDirectory(path.dirname(input.markerPath), { recursive: true })
    yield* fs.writeFileString(
      input.markerPath,
      JSON.stringify({
        pluginId: input.pluginId,
        failures: input.failures,
        reason: input.reason,
      }),
    )
  }).pipe(Effect.ignore)
}

export const clearPluginLoadFailure = (marker: PluginLoadMarker) =>
  FileSystem.use((fs) =>
    fs.remove(marker.path, { force: true }).pipe(Effect.ignore),
  )

export function withPluginLoadPolicy<A, E, R>(input: {
  readonly markerPath: string
  readonly pluginId: string
  readonly load: Effect.Effect<A, E, R>
  readonly deferSuccess?: boolean
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const previous = yield* fs.readFileString(input.markerPath).pipe(
      Effect.map(decodePluginLoadFailure),
      Effect.orElseSucceed(() => Option.none()),
    )
    const failures = Option.match(previous, {
      onNone: () => 0,
      onSome: (held) => held.failures,
    })
    if (failures >= FAILED_LOADS_BEFORE_SKIP)
      return yield* Effect.fail(
        new PluginLoadSkipped({
          pluginId: input.pluginId,
          failures,
          message: `Outer skipped ${input.pluginId} because it failed to load ${failures} times in a row. The last time: ${Option.match(previous, { onNone: () => "Outer stopped while loading it.", onSome: (held) => held.reason })}`,
        }),
      )
    const marker = { path: input.markerPath, failures }
    const write = (reason: string) =>
      writePluginLoadFailure({
        markerPath: marker.path,
        pluginId: input.pluginId,
        failures: failures + 1,
        reason,
      })
    yield* write("Outer stopped while loading it.")
    const value = yield* input.load.pipe(
      Effect.tapError((cause) =>
        write(cause instanceof Error ? cause.message : String(cause)),
      ),
    )
    if (!input.deferSuccess) yield* clearPluginLoadFailure(marker)
    return { value, marker }
  })
}
