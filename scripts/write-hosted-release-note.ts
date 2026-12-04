import { BunRuntime } from "@effect/platform-bun"
import { Effect, FileSystem, Path } from "effect"
import { hostedReleaseNoteName } from "#outer-hosted-release-note"
import { hostedReleaseNoteText } from "#outer-hosted-release-feed"
import * as BunServices from "@outer/utils/bun-services"

const USAGE =
  "Usage: write-hosted-release-note.ts --channel <channel> --version <version> --archive-dir <folder>"

const option = (argv: ReadonlyArray<string>, name: string) =>
  Effect.gen(function* () {
    const value = argv[argv.indexOf(name) + 1]?.trim()
    if (!argv.includes(name) || !value || value.startsWith("--"))
      return yield* Effect.fail(new Error(`${name} requires a value. ${USAGE}`))
    return value
  })

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const argv = process.argv.slice(2)
  const channel = yield* option(argv, "--channel")
  const version = yield* option(argv, "--version")
  const archiveDir = path.resolve(yield* option(argv, "--archive-dir"))
  const noteFile = path.join(archiveDir, hostedReleaseNoteName(channel))
  yield* fs.writeFileString(
    noteFile,
    yield* hostedReleaseNoteText({ channel, version, archiveDir }),
    { flag: "wx", mode: 0o644 },
  )
  yield* Effect.log(`Wrote ${noteFile}.`)
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
