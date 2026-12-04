import { BunRuntime } from "@effect/platform-bun"
import { Effect, FileSystem, Option, Path, Schema } from "effect"
import { SourceMap } from "node:module"
import { text } from "node:stream/consumers"
import { pluginSourceMapsDirectory } from "#outer-authoring-scripts/plugin-preparation-output"
import { findWorkspaceRoot } from "#outer-authoring-scripts/prepare-local-dependencies"
import * as BunServices from "@outer/utils/bun-services"

const FRAME =
  /[^\s()]*?([a-f0-9]{64})\/((?:[^\s():/]+\/)*[^\s():/]+\.mjs):(\d+):(\d+)/gu
const SOURCE_SCHEME = /^outer-[a-z-]+:\/\/\//u

const PreparedSourceMap = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(3),
    sources: Schema.Array(Schema.String),
    names: Schema.Array(Schema.String),
    mappings: Schema.String,
  }),
)

function readSourceMap(file: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(file))) return Option.none<SourceMap>()
    const map = yield* Schema.decodeUnknownEffect(PreparedSourceMap)(
      yield* fs.readFileString(file),
    )
    return Option.some(
      new SourceMap({
        file,
        version: map.version,
        sources: [...map.sources],
        sourcesContent: [],
        names: [...map.names],
        mappings: map.mappings,
        sourceRoot: "",
      }),
    )
  })
}

function mapPluginTrace(input: {
  readonly trace: string
  readonly mapsRoot: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const maps = new Map<string, Option.Option<SourceMap>>()
    for (const frame of input.trace.matchAll(FRAME)) {
      const file = path.join(input.mapsRoot, frame[1] ?? "", `${frame[2]}.map`)
      if (!maps.has(file)) maps.set(file, yield* readSourceMap(file))
    }
    return input.trace.replaceAll(
      FRAME,
      (frame, fingerprint: string, bundle: string, line, column) => {
        const map = maps.get(
          path.join(input.mapsRoot, fingerprint, `${bundle}.map`),
        )
        if (map === undefined || Option.isNone(map)) return frame
        const entry = map.value.findEntry(Number(line) - 1, Number(column) - 1)
        return "originalSource" in entry
          ? `${entry.originalSource.replace(SOURCE_SCHEME, "")}:${entry.originalLine + 1}:${entry.originalColumn + 1}`
          : frame
      },
    )
  })
}

BunRuntime.runMain(
  Effect.gen(function* () {
    const [flag, directory, ...rest] = process.argv.slice(2)
    const chosen = flag === "--maps" ? directory : undefined
    if (rest.length > 0 || (flag !== undefined && !chosen))
      return yield* Effect.fail(
        new Error(
          "Usage: map-plugin-trace.ts [--maps <directory>] < trace. Reads a stack trace and prints it with each prepared plugin frame replaced by its source position.",
        ),
      )
    const mapsRoot =
      chosen ??
      (yield* pluginSourceMapsDirectory(
        yield* findWorkspaceRoot(process.cwd()),
      ))
    const trace = yield* Effect.promise(() => text(process.stdin))
    const mapped = yield* mapPluginTrace({ trace, mapsRoot })
    return yield* Effect.sync(() => process.stdout.write(mapped))
  }).pipe(Effect.provide(BunServices.layer)),
)
