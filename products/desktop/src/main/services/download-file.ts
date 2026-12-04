import { Data, Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"

const DesktopDownloadFileInputSchema = Schema.Struct({
  directory: Schema.String.check(Schema.isMinLength(1)),
  filename: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(255),
    Schema.isPattern(/^(?!\.{1,2}$)[^/\\]+$/),
  ),
  data: Schema.instanceOf(ArrayBuffer),
})

class DesktopDownloadNameExhaustedError extends Data.TaggedError(
  "DesktopDownloadNameExhaustedError",
)<{ readonly filename: string }> {}

function isAlreadyExists(error: PlatformError) {
  return error.reason._tag === "AlreadyExists"
}

/**
 * Writes a download without involving Electron's native Save panel. Exclusive
 * creation preserves existing files and makes concurrent downloads choose the
 * next numbered name rather than racing an existence check.
 */
export function writeDesktopDownloadFile(input: unknown) {
  return Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(
      DesktopDownloadFileInputSchema,
    )(input)
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const parsed = path.parse(decoded.filename)

    yield* fileSystem.makeDirectory(decoded.directory, { recursive: true })

    const writeCandidate = (
      collisionIndex: number,
    ): Effect.Effect<
      string,
      PlatformError | DesktopDownloadNameExhaustedError
    > => {
      if (collisionIndex > 9_999) {
        return Effect.fail(
          new DesktopDownloadNameExhaustedError({
            filename: decoded.filename,
          }),
        )
      }
      const candidateName =
        collisionIndex === 0
          ? decoded.filename
          : `${parsed.name} (${collisionIndex})${parsed.ext}`
      const candidate = path.join(decoded.directory, candidateName)
      return fileSystem
        .writeFile(candidate, new Uint8Array(decoded.data), { flag: "wx" })
        .pipe(
          Effect.as(candidate),
          Effect.catchIf(isAlreadyExists, () =>
            writeCandidate(collisionIndex + 1),
          ),
        )
    }

    return yield* writeCandidate(0)
  })
}
