import { BunRuntime } from "@effect/platform-bun"
import { Effect, FileSystem, Path } from "effect"
import { parseArgs } from "node:util"
import { CRYO_PACKAGING } from "#outer-standalone-tools"
import {
  compileTool,
  isToolTarget,
  packTool,
  TOOL_TARGETS,
} from "#outer-tool-packages"
import * as BunServices from "@outer/utils/bun-services"

const USAGE =
  "Usage: bun run release:cryo -- --to <empty folder> [--targets darwin-arm64,linux-x64]"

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
  const named = parsed.values.targets?.split(",") ?? Object.keys(TOOL_TARGETS)
  const targets = named.filter(isToolTarget)
  if (targets.length !== named.length || targets.length === 0)
    return yield* Effect.fail(
      new Error(
        `--targets takes ${Object.keys(TOOL_TARGETS).join(", ")}; it was given ${named.join(", ")}`,
      ),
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
    prefix: "cryo-release-",
  })
  const binaries = yield* compileTool(
    CRYO_PACKAGING,
    targets,
    path.join(to, "bin"),
  )
  const packed = yield* packTool(
    CRYO_PACKAGING,
    binaries,
    stage,
    path.join(to, "npm"),
  )
  yield* fs.writeFileString(
    path.join(to, `cryo-${packed.version}.json`),
    `${JSON.stringify(packed, null, 2)}\n`,
  )
  for (const entry of packed.tarballs)
    yield* Effect.log(
      `${entry.file}: ${(entry.bytes / 1_048_576).toFixed(1)} MiB, sha256 ${entry.sha256}`,
    )
  yield* Effect.log(
    `cryo ${packed.version} is packed in ${path.join(to, "npm")}; nothing was published.`,
  )
})

BunRuntime.runMain(
  Effect.scoped(program).pipe(Effect.provide(BunServices.layer)),
)
