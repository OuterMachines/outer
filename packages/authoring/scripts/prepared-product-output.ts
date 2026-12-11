import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, FileSystem, Path, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const IntegritySchema = Schema.Struct({ artifactFingerprint: Schema.String })
const MarketplaceSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  displayName: Schema.String,
  bundles: Schema.Array(Schema.Struct({ path: Schema.String })),
})

function preparedProductDocumentPath(
  sourcePath: string,
  workspaceRoot: string,
) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const relative = path.relative(workspaceRoot, path.resolve(sourcePath))
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      return yield* Effect.fail(
        new Error("Product source must be inside its workspace."),
      )
    }
    return path.join(
      workspaceRoot,
      ".cache",
      "outer",
      "prepared-products",
      relative,
    )
  })
}

export function publishPreparedProductDocument<E, R>(input: {
  readonly sourcePath: string
  readonly workspaceRoot: string
  readonly document: Readonly<Record<string, Schema.Json>>
  readonly excludedArtifactRoots?: ReadonlySet<string>
  readonly resolveArtifactRoot: (
    sourceRoot: string,
  ) => Effect.Effect<string, E, R>
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const crypto = yield* Crypto.Crypto
    const outputPath = yield* preparedProductDocumentPath(
      input.sourcePath,
      input.workspaceRoot,
    )
    const relative = (absolute: string) =>
      path.relative(input.workspaceRoot, absolute).replaceAll("\\", "/")
    let marketplaceCatalog = input.document.marketplaceCatalog
    if (typeof marketplaceCatalog === "string") {
      const catalog = yield* fs
        .readFileString(path.resolve(input.workspaceRoot, marketplaceCatalog))
        .pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(
              Schema.fromJsonString(MarketplaceSchema),
            ),
          ),
        )
      const bundles = yield* Effect.forEach(
        catalog.bundles.filter(
          (entry) => !input.excludedArtifactRoots?.has(entry.path),
        ),
        (entry) =>
          Effect.gen(function* () {
            const root = yield* input.resolveArtifactRoot(entry.path)
            const integrity = yield* fs
              .readFileString(path.join(root, "integrity.json"))
              .pipe(
                Effect.flatMap(
                  Schema.decodeUnknownEffect(
                    Schema.fromJsonString(IntegritySchema),
                  ),
                ),
              )
            return {
              path: relative(root),
              checksum: integrity.artifactFingerprint.startsWith("sha256:")
                ? integrity.artifactFingerprint
                : `sha256:${integrity.artifactFingerprint}`,
            }
          }),
      )
      const source = canonicalJson({ ...catalog, bundles })
      const digest = Hex.encode(
        yield* crypto.digest("SHA-256", new TextEncoder().encode(source)),
      )
      const catalogPath = path.join(
        path.dirname(outputPath),
        digest,
        "marketplace.json",
      )
      yield* fs.makeDirectory(path.dirname(catalogPath), { recursive: true })
      if (!(yield* fs.exists(catalogPath))) {
        const pendingCatalog = `${catalogPath}.${yield* crypto.randomUUIDv4}.tmp`
        yield* fs.writeFileString(pendingCatalog, source)
        yield* fs.rename(pendingCatalog, catalogPath)
      }
      marketplaceCatalog = relative(catalogPath)
    }
    const source = canonicalJson({
      ...input.document,
      marketplaceCatalog,
    })
    if (
      (yield* fs.exists(outputPath)) &&
      (yield* fs.readFileString(outputPath)) === source
    )
      return outputPath
    yield* fs.makeDirectory(path.dirname(outputPath), { recursive: true })
    const stagingPath = `${outputPath}.${yield* crypto.randomUUIDv4}.tmp`
    yield* fs.writeFileString(stagingPath, source)
    yield* fs.rename(stagingPath, outputPath)
    return outputPath
  })
}
