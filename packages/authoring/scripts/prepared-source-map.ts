import { Effect, FileSystem, Path, Schema } from "effect"

const PreparedSourceMapSchema = Schema.Struct({
  version: Schema.Literal(3),
  file: Schema.optionalKey(Schema.String),
  sourceRoot: Schema.optionalKey(Schema.String),
  sources: Schema.Array(Schema.String),
  names: Schema.Array(Schema.String),
  mappings: Schema.String,
})

export function preparedSourceMapsRoot(artifactRoot: string) {
  return `${artifactRoot}.maps`
}

export function preparedSourceMapPath(input: {
  readonly artifactRoot: string
  readonly outputPath: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    return path.join(
      preparedSourceMapsRoot(input.artifactRoot),
      `${path.relative(input.artifactRoot, input.outputPath)}.map`,
    )
  })
}

export function normalizePreparedSourceMap(input: {
  readonly artifactRoot: string
  readonly outputPath: string
  readonly workspaceRoot: string
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const workspaceManifestPath = path.join(input.workspaceRoot, "package.json")
    const workspaceRoots = [
      input.workspaceRoot,
      yield* fs.realPath(input.workspaceRoot),
      ...((yield* fs.exists(workspaceManifestPath))
        ? [path.dirname(yield* fs.realPath(workspaceManifestPath))]
        : []),
    ]
    const relativeWithin = (roots: ReadonlyArray<string>, absolute: string) => {
      for (const root of roots) {
        const relative = path.relative(root, absolute)
        if (
          relative !== ".." &&
          !relative.startsWith(`..${path.sep}`) &&
          !path.isAbsolute(relative)
        )
          return relative.replaceAll("\\", "/")
      }
      return undefined
    }
    const mapPath = yield* preparedSourceMapPath(input)
    const bundle = yield* fs.readFileString(input.outputPath)
    yield* fs.writeFileString(
      input.outputPath,
      bundle.replace(/^\/\/# debugId=[^\r\n]*(?:\r?\n|$)/gmu, ""),
    )
    const map = yield* fs
      .readFileString(mapPath)
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.fromJsonString(PreparedSourceMapSchema),
          ),
        ),
      )
    const sources = map.sources.map((source) => {
      const absolute = path.resolve(
        path.dirname(input.outputPath),
        map.sourceRoot ?? "",
        source,
      )
      if (path.basename(absolute) === ".index.source.mjs")
        return "outer-generated:///plugin-runtime-entrypoint.mjs"
      const relative =
        relativeWithin(workspaceRoots, absolute) ??
        path.relative(input.workspaceRoot, absolute).replaceAll("\\", "/")
      return `outer-source:///${relative}`
    })
    yield* fs.writeFileString(
      mapPath,
      JSON.stringify({
        version: map.version,
        file: path.basename(input.outputPath),
        sources,
        names: map.names,
        mappings: map.mappings,
      }),
    )
  })
}
