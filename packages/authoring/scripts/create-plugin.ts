#!/usr/bin/env bun
import { pathToFileURL } from "node:url"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  type CreatePluginScaffoldInput,
  type CreatePluginScaffoldResult,
  pluginScaffoldFiles,
} from "#outer-authoring/plugin-template"

export function createPluginScaffold(
  input: CreatePluginScaffoldInput,
): Effect.Effect<CreatePluginScaffoldResult, Error, FileSystem | Path> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const directory = path.resolve(input.directory)
    const files = yield* Effect.try({
      try: () => pluginScaffoldFiles(input),
      catch: (cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
    })
    const exists = yield* fileSystem.exists(directory).pipe(Effect.orDie)
    if (
      exists &&
      !input.force &&
      (yield* fileSystem.readDirectory(directory).pipe(Effect.orDie)).length > 0
    )
      return yield* Effect.fail(
        new Error(
          `Refusing to write a plugin into the non-empty folder ${directory}; pass --force to overwrite its files.`,
        ),
      )
    for (const file of files) {
      const target = path.join(directory, file.path)
      yield* fileSystem
        .makeDirectory(path.dirname(target), { recursive: true })
        .pipe(Effect.orDie)
      yield* fileSystem.writeFileString(target, file.source).pipe(Effect.orDie)
    }
    return { directory, files: files.map((file) => file.path) }
  })
}

function optionValue(args: ReadonlyArray<string>, name: string) {
  const index = args.indexOf(name)
  if (index === -1) return undefined
  const value = args[index + 1]
  if (value === undefined || value.startsWith("--"))
    throw new Error(`Missing value for ${name}.`)
  return value
}

function parseCreatePluginCliInput(args: ReadonlyArray<string>) {
  const target =
    args.find(
      (arg, index) =>
        !arg.startsWith("--") && !args[index - 1]?.startsWith("--"),
    ) ?? "my-plugin"
  return {
    directory: target,
    id:
      optionValue(args, "--id") ??
      target.split(/[\\/]/).filter(Boolean).at(-1) ??
      "my-plugin",
    displayName: optionValue(args, "--display-name"),
    description: optionValue(args, "--description"),
    force: args.includes("--force"),
  }
}

function isCliEntryPoint() {
  const scriptPath = process.argv[1]
  return scriptPath ? pathToFileURL(scriptPath).href === import.meta.url : false
}

if (isCliEntryPoint()) {
  Effect.runPromise(
    Effect.suspend(() =>
      createPluginScaffold(parseCreatePluginCliInput(process.argv.slice(2))),
    ).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.provide(NodePath.layer),
    ),
  )
    .then((result) => {
      console.log(
        `Wrote a plugin to ${result.directory}. Try its tool with: bun run --cwd packages/authoring try:tool ${result.directory} weather '{"city":"London"}'`,
      )
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    })
}
