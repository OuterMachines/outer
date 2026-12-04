#!/usr/bin/env bun
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, Layer, Schema } from "effect"
import { Path } from "effect/Path"
import { tryPluginTool } from "#outer-authoring/source-plugin"

const JsonObject = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Json),
)

const usage =
  "Usage: try:tool <plugin folder> <tool name> [input JSON] [--options <JSON>]"

const program = Effect.gen(function* () {
  const path = yield* Path
  const args = process.argv.slice(2)
  const optionsAt = args.indexOf("--options")
  const options =
    optionsAt === -1
      ? {}
      : yield* Schema.decodeUnknownEffect(JsonObject)(args[optionsAt + 1] ?? "")
  const positional = optionsAt === -1 ? args : args.slice(0, optionsAt)
  const [folder, tool, input] = positional
  if (folder === undefined || tool === undefined)
    return yield* Effect.fail(new Error(usage))
  const result = yield* tryPluginTool({
    root: path.resolve(process.env.INIT_CWD ?? process.cwd(), folder),
    tool,
    input: yield* Schema.decodeUnknownEffect(JsonObject)(input ?? "{}").pipe(
      Effect.mapError(
        () =>
          new Error(
            `The input ${input} is not a JSON object; pass the tool's input as JSON, such as '{"name":"Ann"}'.`,
          ),
      ),
    ),
    options,
  })
  console.log(JSON.stringify(result, null, 2))
  return yield* Effect.void
})

Effect.runPromise(
  program.pipe(
    Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
  ),
).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
