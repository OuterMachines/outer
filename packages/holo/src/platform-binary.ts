import manifest from "#holo-manifest" with { type: "json" }
import { COMMAND } from "#holo/name"
import { Data, Effect, Path } from "effect"

const PLATFORM_PACKAGE = `${manifest.name}-${process.platform}-${process.arch}`

class HoloBinaryMissing extends Data.TaggedError("HoloBinaryMissing")<{
  readonly message: string
}> {}

const missing = () =>
  new HoloBinaryMissing({
    message: `${COMMAND} has no binary for ${process.platform}-${process.arch}: install ${PLATFORM_PACKAGE}, or name one in HOLO_BINARY`,
  })

export const platformBinary = Effect.gen(function* () {
  const named = process.env["HOLO_BINARY"]
  if (named !== undefined && named !== "") return named
  const path = yield* Path.Path
  const found = yield* Effect.try({
    try: () => import.meta.resolve(`${PLATFORM_PACKAGE}/package.json`),
    catch: missing,
  })
  const file = yield* path
    .fromFileUrl(new URL(found))
    .pipe(Effect.mapError(missing))
  return path.join(path.dirname(file), "bin", COMMAND)
}).pipe(Effect.provide(Path.layer))
