import { Effect, FileSystem, Path, Schema } from "effect"

const ReceiptPointerSchema = Schema.Struct({
  fingerprint: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
})

export function readPreparedPluginRoot(
  packageRoot: string,
  workspaceRoot: string,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const relative = path.relative(workspaceRoot, packageRoot)
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    )
      return yield* Effect.fail(
        new Error("Plugin source must be inside its workspace."),
      )
    const pointerPath = path.join(
      workspaceRoot,
      ".cache/outer/plugin-preparation-receipts",
      `${relative}.json`,
    )
    const pointer = yield* fs
      .readFileString(pointerPath)
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.fromJsonString(ReceiptPointerSchema),
          ),
        ),
      )
    const artifactRoot = path.join(
      workspaceRoot,
      ".cache/outer/prepared-plugins",
      relative,
      pointer.fingerprint,
    )
    if (!(yield* fs.exists(path.join(artifactRoot, "integrity.json"))))
      return yield* Effect.fail(
        new Error(
          `Plugin output is unavailable. Prepare ${packageRoot} first.`,
        ),
      )
    return artifactRoot
  })
}
