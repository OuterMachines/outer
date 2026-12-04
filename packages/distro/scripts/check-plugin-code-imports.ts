import { BunRuntime } from "@effect/platform-bun"
import { Data, Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import * as BunServices from "@outer/utils/bun-services"

const CHILD_PROCESS_MODULES = new Map([
  [
    "src/runtime/services/plugin-runtime/plugin-host-process.ts",
    "the plugin host process loads plugin code",
  ],
  [
    "src/runtime/services/plugin-runtime/plugin-host-adapters.ts",
    "the plugin host process loads plugin adapters",
  ],
  [
    "src/runtime/services/plugin-runtime/place-driver-adapter.ts",
    "the plugin host process loads a plugin's place driver",
  ],
  [
    "src/runtime-executable/plugin-administrator.ts",
    "outer provision runs a plugin's declared setup command in its own one-shot root process",
  ],
  [
    "src/runtime-executable/internal-mode.ts",
    "a managed app's internal mode runs its module in its own process",
  ],
  [
    "src/runtime-executable/compile-producer.ts",
    "it writes the compiled entry's source text",
  ],
])
const COMPUTED_IMPORT = /\bimport\(\s*(?!["'][^"'`$]*["']\s*\))/u
const SOURCE_PLUGIN_LOAD = /\bloadSourcePlugin(?:Folder)?\(/u

class PluginCodeImported extends Data.TaggedError("PluginCodeImported")<{
  readonly findings: ReadonlyArray<string>
}> {}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem
  const path = yield* Path
  const packageRoot = path.resolve(import.meta.dirname, "..")
  const files = (yield* fs.readDirectory(path.join(packageRoot, "src"), {
    recursive: true,
  }))
    .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
    .map((file) => path.join("src", file))
  const findings: Array<string> = []
  for (const file of files) {
    if (CHILD_PROCESS_MODULES.has(file)) continue
    const lines = (yield* fs.readFileString(
      path.join(packageRoot, file),
    )).split("\n")
    lines.forEach((line, index) => {
      if (COMPUTED_IMPORT.test(line) || SOURCE_PLUGIN_LOAD.test(line))
        findings.push(`${file}:${index + 1}: ${line.trim()}`)
    })
  }
  if (findings.length > 0) return yield* new PluginCodeImported({ findings })
  return yield* Effect.log(
    `No Gateway module imports code by a computed specifier; ${CHILD_PROCESS_MODULES.size} child-process modules may.`,
  )
})

BunRuntime.runMain(
  program.pipe(
    Effect.provide(BunServices.layer),
    Effect.catchTag("PluginCodeImported", (imported) =>
      Effect.sync(() => {
        process.stderr.write(
          `Plugin code must run in a plugin host process, not the Gateway. These lines import a computed module or load a source plugin in the Gateway:\n${imported.findings
            .map((finding) => `- ${finding}`)
            .join("\n")}\n`,
        )
        process.exitCode = 1
      }),
    ),
  ),
)
