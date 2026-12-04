import { BunRuntime } from "@effect/platform-bun"
import { Data, Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import * as BunServices from "@outer/utils/bun-services"

const SOURCE_ROOTS = ["packages", "capabilities/plugins", "products"]
const OUTSIDE_THE_GATEWAY = new Map([
  ["products/desktop/", "the desktop app's Electron main process"],
  ["products/tui/", "the terminal app's own process"],
  ["products/mobile/", "the phone app"],
])
const SPAWNER = "packages/process-environment/src/"
const SKIPPED_FOLDERS = new Set([
  "node_modules",
  "dist",
  ".cache",
  "scripts",
  "scenarios",
  "acceptance",
])
const DIRECT_SPAWN = [
  /^import(?!\s+type\b)(?!\s*\{(?:\s*type\s+\w+\s*,?)+\})[^"]*from\s+"(?:node:)?child_process"/u,
  /\bBun\.spawn(?:Sync)?\(/u,
  /\bChildProcess\.make\(/u,
]

class DirectSpawn extends Data.TaggedError("DirectSpawn")<{
  readonly findings: ReadonlyArray<string>
}> {}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem
  const path = yield* Path
  const repository = path.resolve(import.meta.dirname, "../../..")
  const findings: Array<string> = []
  const visit = (folder: string): Effect.Effect<void, PlatformError> =>
    Effect.gen(function* () {
      for (const entry of yield* fs.readDirectory(
        path.join(repository, folder),
      )) {
        const relative = path.join(folder, entry)
        const info = yield* fs.stat(path.join(repository, relative))
        if (info.type === "Directory") {
          if (!SKIPPED_FOLDERS.has(entry)) yield* visit(relative)
          continue
        }
        if (
          !/\.tsx?$/u.test(entry) ||
          entry.endsWith(".test.ts") ||
          relative.startsWith(SPAWNER) ||
          [...OUTSIDE_THE_GATEWAY.keys()].some((prefix) =>
            relative.startsWith(prefix),
          )
        )
          continue
        const lines = (yield* fs.readFileString(
          path.join(repository, relative),
        )).split("\n")
        lines.forEach((line, index) => {
          if (DIRECT_SPAWN.some((pattern) => pattern.test(line.trim())))
            findings.push(`${relative}:${index + 1}: ${line.trim()}`)
        })
      }
    })
  for (const root of SOURCE_ROOTS) yield* visit(root)
  if (findings.length > 0) return yield* new DirectSpawn({ findings })
  return yield* Effect.log(
    `Every child of the Gateway and its plugins starts through ${SPAWNER}; ${OUTSIDE_THE_GATEWAY.size} apps outside the Gateway keep their own.`,
  )
})

BunRuntime.runMain(
  program.pipe(
    Effect.provide(BunServices.layer),
    Effect.catchTag("DirectSpawn", (spawned) =>
      Effect.sync(() => {
        process.stderr.write(
          `A child process starts through @outer/process-environment, which owns its environment, process group, stdio, exit and samples. These lines start one directly:\n${spawned.findings
            .map((finding) => `- ${finding}`)
            .join("\n")}\n`,
        )
        process.exitCode = 1
      }),
    ),
  ),
)
