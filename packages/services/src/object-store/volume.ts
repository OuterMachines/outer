import { statfs } from "node:fs/promises"
import { Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"

export class VolumeSpaceError extends Schema.TaggedError<VolumeSpaceError>()(
  "VolumeSpaceError",
  {
    code: Schema.Literals(["storage_insufficient", "volume_unavailable"]),
    message: Schema.String,
    path: Schema.String,
    requiredBytes: Schema.optional(Schema.Number),
    availableBytes: Schema.optional(Schema.Number),
  },
) {}

const volumeUnavailable = (path: string) =>
  new VolumeSpaceError({
    code: "volume_unavailable",
    message: `The volume holding ${path} could not be inspected.`,
    path,
  })

function platformVolumeFreeBytes(existingPath: string) {
  return Effect.tryPromise({
    try: () => statfs(existingPath),
    catch: () => volumeUnavailable(existingPath),
  }).pipe(Effect.map((volume) => volume.bavail * volume.bsize))
}

export function availableVolumeBytes(path: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const paths = yield* Path
    let candidate = paths.resolve(path)
    while (
      !(yield* fileSystem
        .exists(candidate)
        .pipe(Effect.mapError(() => volumeUnavailable(path)))) &&
      paths.dirname(candidate) !== candidate
    )
      candidate = paths.dirname(candidate)
    return yield* platformVolumeFreeBytes(candidate)
  })
}

export function requireVolumeSpace(input: {
  readonly path: string
  readonly bytes: number
  readonly purpose: string
}) {
  return availableVolumeBytes(input.path).pipe(
    Effect.flatMap((available) =>
      available >= input.bytes
        ? Effect.void
        : Effect.fail(
            new VolumeSpaceError({
              code: "storage_insufficient",
              message: `${input.purpose} needs ${input.bytes} free bytes, and the volume holding ${input.path} has ${available}.`,
              path: input.path,
              requiredBytes: input.bytes,
              availableBytes: available,
            }),
          ),
    ),
  )
}

const isNoSpaceCause = Schema.is(
  Schema.Struct({ code: Schema.Literal("ENOSPC") }),
)

export function isNoSpacePlatformError(error: PlatformError): boolean {
  return (
    error.reason._tag !== "BadArgument" && isNoSpaceCause(error.reason.cause)
  )
}
