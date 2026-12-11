import { Effect, Option } from "effect"
import type { FileSystem } from "effect/FileSystem"
import type { Path } from "effect/Path"
import type { PluginArtifact } from "#outer/plugins/artifact-schemas"

export const verifiedCopyStamps = (input: {
  readonly fileSystem: FileSystem
  readonly path: Path
  readonly copiesRoot: string
}) => {
  const { fileSystem, path } = input
  const stampRoot = path.join(
    path.dirname(input.copiesRoot),
    "plugin-copy-verified-stamps",
  )
  const stampFile = (hex: string) => path.join(stampRoot, hex)
  const stampOf = (root: string, artifact: PluginArtifact) =>
    Effect.forEach(
      ["integrity.json", ...Object.keys(artifact.integrity.files)],
      (relativePath) =>
        fileSystem.stat(path.join(root, relativePath)).pipe(
          Effect.map(
            (info) =>
              `${relativePath}:${info.size}:${Option.match(info.mtime, {
                onNone: () => "",
                onSome: (mtime) => mtime.getTime(),
              })}`,
          ),
          Effect.orElseSucceed(() => `${relativePath}:missing`),
        ),
      { concurrency: 16 },
    ).pipe(Effect.map((parts) => parts.join("|")))
  const record = (hex: string, stamp: string) =>
    Effect.gen(function* () {
      yield* fileSystem.makeDirectory(stampRoot, { recursive: true })
      const partial = `${stampFile(hex)}.${process.pid}.${crypto.randomUUID()}`
      yield* fileSystem.writeFileString(partial, stamp)
      yield* fileSystem
        .rename(partial, stampFile(hex))
        .pipe(
          Effect.onError(() =>
            fileSystem.remove(partial, { force: true }).pipe(Effect.ignore),
          ),
        )
    }).pipe(Effect.ignore)
  const recorded = (hex: string) =>
    fileSystem
      .readFileString(stampFile(hex))
      .pipe(Effect.option, Effect.map(Option.getOrUndefined))
  const prune = (retained: ReadonlySet<string>) =>
    Effect.gen(function* () {
      for (const name of yield* fileSystem.readDirectory(stampRoot))
        if (!retained.has(name))
          yield* fileSystem.remove(path.join(stampRoot, name), {
            force: true,
          })
    }).pipe(Effect.ignore)
  return { stampOf, record, recorded, prune }
}
