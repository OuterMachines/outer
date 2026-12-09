import { Data, Effect, Path } from "effect"

const PLATFORM_PACKAGE = `@outermachines/flauxde-${process.platform}-${process.arch}`

class FlauxdeBinaryMissing extends Data.TaggedError("FlauxdeBinaryMissing")<{
  readonly message: string
}> {}

const missing = () =>
  new FlauxdeBinaryMissing({
    message: `flauxde has no binary for ${process.platform}-${process.arch}: install ${PLATFORM_PACKAGE}, or name one in FLAUXDE_BINARY`,
  })

export const platformBinary = Effect.gen(function* () {
  const named = process.env["FLAUXDE_BINARY"]
  if (named !== undefined && named !== "") return named
  const path = yield* Path.Path
  const manifest = yield* Effect.try({
    try: () => import.meta.resolve(`${PLATFORM_PACKAGE}/package.json`),
    catch: missing,
  })
  const file = yield* path
    .fromFileUrl(new URL(manifest))
    .pipe(Effect.mapError(missing))
  return path.join(path.dirname(file), "bin", "flauxde")
}).pipe(Effect.provide(Path.layer))
