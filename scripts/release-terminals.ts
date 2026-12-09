import { BunRuntime } from "@effect/platform-bun"
import { Effect, FileSystem, Path } from "effect"
import { parseArgs } from "node:util"
import { TERMINALS_PACKAGING } from "#outer-standalone-tools"
import {
  chooseToolTargets,
  compileTool,
  describeTarball,
  packTool,
} from "#outer-tool-packages"
import * as BunServices from "@outer/utils/bun-services"

const USAGE =
  "Usage: bun run release:terminals -- --to <empty folder> [--targets darwin-arm64,linux-x64]"

const options = Effect.gen(function* () {
  const parsed = yield* Effect.try({
    try: () =>
      parseArgs({
        args: process.argv.slice(2).filter((argument) => argument !== "--"),
        options: {
          to: { type: "string" },
          targets: { type: "string" },
        },
      }),
    catch: (cause) =>
      new Error(
        `${cause instanceof Error ? cause.message : String(cause)}\n${USAGE}`,
      ),
  })
  const to = parsed.values.to
  if (to === undefined) return yield* Effect.fail(new Error(USAGE))
  const targets = yield* chooseToolTargets(
    TERMINALS_PACKAGING.targets,
    parsed.values.targets,
  )
  return { to, targets }
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { to: named, targets } = yield* options
  const to = path.resolve(named)
  if ((yield* fs.exists(to)) && (yield* fs.readDirectory(to)).length > 0)
    yield* Effect.fail(new Error(`${to} is not empty`))
  const stage = yield* fs.makeTempDirectoryScoped({
    prefix: "terminals-release-",
  })
  const binaries = yield* compileTool(
    TERMINALS_PACKAGING,
    targets,
    path.join(stage, "bin"),
  )
  yield* fs.makeDirectory(path.join(to, "bin"), { recursive: true })
  for (const binary of binaries)
    yield* fs.copyFile(
      binary.file,
      path.join(to, "bin", path.basename(binary.file)),
    )
  const packed = yield* packTool(TERMINALS_PACKAGING, {
    binaries,
    stage: path.join(stage, "packages"),
    packed: path.join(to, "npm"),
  })
  yield* fs.writeFileString(
    path.join(to, `terminals-${packed.version}.json`),
    `${JSON.stringify(packed, null, 2)}\n`,
  )
  for (const entry of packed.tarballs) yield* Effect.log(describeTarball(entry))
  yield* Effect.log(
    `terminals ${packed.version} is packed in ${path.join(to, "npm")}; nothing was published.`,
  )
})

BunRuntime.runMain(
  Effect.scoped(program).pipe(Effect.provide(BunServices.layer)),
)
