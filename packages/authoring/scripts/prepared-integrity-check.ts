import { Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PreparationFileDigestCache } from "#outer-authoring-scripts/preparation-receipt"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const PreparedIntegritySchema = Schema.Struct({
  files: Schema.Record(
    Schema.String,
    Schema.Struct({
      bytes: Schema.Number,
      sha256: Schema.String,
    }),
  ),
})
export function preparedArtifactIntegrityReason(input: {
  readonly artifactRoot: string
  readonly fileDigests?: PreparationFileDigestCache
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const integrity = yield* fileSystem
      .readFileString(path.join(input.artifactRoot, "integrity.json"))
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown)),
        ),
      )
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(PreparedIntegritySchema, {
            onExcessProperty: "ignore",
          }),
        ),
        Effect.option,
      )
    if (Option.isNone(integrity)) return "invalid integrity.json"

    for (const [relativePath, expected] of Object.entries(
      integrity.value.files,
    )) {
      const absolutePath = path.resolve(input.artifactRoot, relativePath)
      const canonicalRelativePath = path
        .relative(input.artifactRoot, absolutePath)
        .split(path.sep)
        .join("/")
      if (
        !canonicalRelativePath ||
        canonicalRelativePath.startsWith("../") ||
        canonicalRelativePath !== relativePath
      ) {
        return `invalid integrity path ${relativePath}`
      }

      const stat = yield* fileSystem.stat(absolutePath).pipe(Effect.option)
      if (Option.isNone(stat) || stat.value.type !== "File") {
        return `missing integrity file ${relativePath}`
      }
      if (Number(stat.value.size) !== expected.bytes) {
        return `prepared artifact size mismatch for ${relativePath}`
      }

      const actualSha256 = input.fileDigests
        ? yield* input.fileDigests.digest(absolutePath)
        : yield* fileSystem.readFile(absolutePath).pipe(
            Effect.flatMap((bytes) =>
              Effect.gen(function* () {
                const crypto = yield* Crypto.Crypto
                return Hex.encode(yield* crypto.digest("SHA-256", bytes))
              }),
            ),
          )
      if (actualSha256 !== expected.sha256) {
        return `prepared artifact hash mismatch for ${relativePath}`
      }
    }
    return undefined
  })
}
