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
  ["packages/flauxde/", "flauxde's own command line"],
  ["packages/holo/", "the standalone holo tool"],
  ["packages/terminals/src/spawn.ts", "the standalone terminals tool"],
  [
    "packages/terminals/src/client.ts",
    "the terminals command reaching its host",
  ],
  [
    "packages/terminals/src/launcher.ts",
    "the terminals npm package starting its binary",
  ],
  ["packages/cryo/src/launcher.ts", "the cryo npm package starting its binary"],
  [
    "packages/visor/src/cli/launcher.ts",
    "the visor npm package starting its binary",
  ],
])
const SPAWNER = "packages/process-environment/src/"
const THROUGH_THE_CALLERS_SPAWNER = "packages/visor/src/"
const CALLERS_SPAWNER_SPAWN = /\bChildProcess\.make\(/u
const OWN_SPAWN = new Map([
  [
    "packages/visor/src/firecracker/linux-host-kernel.ts",
    "visor's Linux host kernel starts each Firecracker process inside its cgroup at birth, which only Bun.spawn's cgroup option does",
  ],
])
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
  CALLERS_SPAWNER_SPAWN,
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
          OWN_SPAWN.has(relative) ||
          [...OUTSIDE_THE_GATEWAY.keys()].some((prefix) =>
            relative.startsWith(prefix),
          )
        )
          continue
        const lines = (yield* fs.readFileString(
          path.join(repository, relative),
        )).split("\n")
        const allowed = relative.startsWith(THROUGH_THE_CALLERS_SPAWNER)
          ? [CALLERS_SPAWNER_SPAWN]
          : []
        lines.forEach((line, index) => {
          if (
            DIRECT_SPAWN.some(
              (pattern) =>
                !allowed.includes(pattern) && pattern.test(line.trim()),
            )
          )
            findings.push(`${relative}:${index + 1}: ${line.trim()}`)
        })
      }
    })
  for (const root of SOURCE_ROOTS) yield* visit(root)
  if (findings.length > 0) return yield* new DirectSpawn({ findings })
  return yield* Effect.log(
    `Every child of the Gateway and its plugins starts through ${SPAWNER}, visor's through the ChildProcessSpawner its caller provides; ${OUTSIDE_THE_GATEWAY.size} apps outside the Gateway keep their own, and ${OWN_SPAWN.size} file starts its own: ${[
      ...OWN_SPAWN,
    ]
      .map(([file, reason]) => `${file}, because ${reason}`)
      .join("; ")}.`,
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
