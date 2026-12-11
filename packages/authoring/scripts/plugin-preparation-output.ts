import { prunePreparedPluginVersions } from "#outer-authoring-scripts/build-cache-pruning"
import { preparedArtifactIntegrityReason } from "#outer-authoring-scripts/prepared-integrity-check"
import { preparedSourceMapsRoot } from "#outer-authoring-scripts/prepared-source-map"
import { Clock, Effect, FileSystem, Option, Path, Schema } from "effect"
import { SAVED_PROGRAMS_DIRECTORY } from "@outer/gate/contracts/task-execution"
import type { PlatformError } from "effect/PlatformError"
import {
  type PluginPreparationReceipt,
  type PluginPreparationReceiptContext,
  writePluginPreparationReceipt,
  pluginArtifactPackageManifest,
  fingerprintPreparationSourceRoot,
  refreshPluginPreparationReceipt,
} from "#outer-authoring-scripts/preparation-receipt"

function pluginPreparationOutputDirectory(input: {
  readonly packageRoot: string
  readonly workspaceRoot: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const relative = path.relative(input.workspaceRoot, input.packageRoot)
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      return yield* Effect.fail(
        new Error("Plugin source must be inside its workspace."),
      )
    }
    return path.join(
      input.workspaceRoot,
      ".cache",
      "outer",
      "prepared-plugins",
      relative,
    )
  })
}

export function pluginSourceMapsDirectory(workspaceRoot: string) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    return path.join(workspaceRoot, ".cache", "outer", "plugin-source-maps")
  })
}

export function pluginPreparationArtifactRoot(input: {
  readonly packageRoot: string
  readonly workspaceRoot: string
  readonly receipt: PluginPreparationReceipt
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const directory = yield* pluginPreparationOutputDirectory(input)
    return path.join(directory, input.receipt.fingerprint)
  })
}

function copyPluginSourceAssets(input: {
  readonly packageRoot: string
  readonly artifactRoot: string
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const sourceRoot = yield* fs.realPath(input.packageRoot)
    const copy = (
      relative: string,
    ): Effect.Effect<void, PlatformError | Error> =>
      Effect.gen(function* () {
        if (
          relative === "assets/tool-ui" ||
          relative === "assets/presentation-cells"
        )
          return yield* Effect.void
        const source = path.join(input.packageRoot, relative)
        if (!(yield* fs.exists(source))) return yield* Effect.void
        if ((yield* fs.realPath(source)) !== path.join(sourceRoot, relative)) {
          return yield* Effect.fail(
            new Error(
              `Plugin source asset ${relative} must not traverse a symbolic link.`,
            ),
          )
        }
        const stat = yield* fs.stat(source)
        const target = path.join(input.artifactRoot, relative)
        if (stat.type === "Directory") {
          yield* fs.makeDirectory(target, { recursive: true })
          for (const child of yield* fs.readDirectory(source)) {
            yield* copy(path.join(relative, child))
          }
        } else if (stat.type === "File") {
          yield* fs.makeDirectory(path.dirname(target), { recursive: true })
          yield* fs.copyFile(source, target)
        } else {
          return yield* Effect.fail(
            new Error(
              `Plugin source asset ${relative} must be an ordinary file or directory.`,
            ),
          )
        }
        return yield* Effect.void
      })
    for (const relative of [
      "package.json",
      "assets",
      "skills",
      "rules",
      SAVED_PROGRAMS_DIRECTORY,
    ])
      yield* copy(relative)
    const outputManifest = path.join(input.artifactRoot, "package.json")
    if (yield* fs.exists(outputManifest)) {
      const manifest = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
      )(yield* fs.readFileString(outputManifest))
      yield* fs.writeFileString(
        outputManifest,
        `${JSON.stringify(pluginArtifactPackageManifest(manifest), null, 2)}\n`,
      )
    }
    if (yield* fs.exists(path.join(input.packageRoot, "SKILL.md"))) {
      yield* copy("SKILL.md")
      yield* copy("plugin.json")
      yield* copy("references")
      yield* copy("scripts")
    }
  })
}

const OutputIntegritySchema = Schema.Struct({
  artifactFingerprint: Schema.String,
})

export function preparePluginOutput<E, R>(input: {
  readonly packageRoot: string
  readonly context: PluginPreparationReceiptContext
  readonly build: (
    artifactRoot: string,
  ) => Effect.Effect<PluginPreparationReceipt, E, R>
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* pluginPreparationOutputDirectory({
        packageRoot: input.packageRoot,
        workspaceRoot: input.context.workspaceRoot,
      })
      yield* fs.makeDirectory(directory, { recursive: true })
      const stagingRoot = yield* Effect.acquireRelease(
        fs.makeTempDirectory({ directory, prefix: ".staging-" }),
        (root) =>
          fs.remove(root, { recursive: true, force: true }).pipe(Effect.orDie),
      )
      const stagedSourceMaps = preparedSourceMapsRoot(stagingRoot)
      yield* Effect.addFinalizer(() =>
        fs
          .remove(stagedSourceMaps, { recursive: true, force: true })
          .pipe(Effect.orDie),
      )
      const startedAt = yield* Clock.currentTimeMillis
      const sourceFingerprint = yield* fingerprintPreparationSourceRoot({
        packageRoot: input.packageRoot,
      })
      yield* copyPluginSourceAssets({
        packageRoot: input.packageRoot,
        artifactRoot: stagingRoot,
      })
      const receipt = yield* input.build(stagingRoot)
      const current = yield* refreshPluginPreparationReceipt({
        packageRoot: input.packageRoot,
        receipt,
        context: { ...input.context, fileDigests: undefined },
      })
      if (
        sourceFingerprint !== current.pluginSourceFingerprint ||
        receipt.fingerprint !== current.fingerprint
      ) {
        return yield* Effect.fail(
          new Error(
            `Plugin inputs changed during preparation: ${input.packageRoot}. Save again or rerun preparation.`,
          ),
        )
      }
      for (const [packageName, descriptor] of Object.entries(
        receipt.workspaceInputs,
      )) {
        const workspacePackage =
          input.context.workspacePackages.get(packageName)
        if (!workspacePackage) continue
        for (const relative of [
          "package.json",
          ...Object.keys(descriptor.inputFiles),
        ]) {
          const stat = yield* fs.stat(
            path.join(workspacePackage.packageRootPath, relative),
          )
          if (
            Option.isSome(stat.mtime) &&
            stat.mtime.value.getTime() > startedAt
          ) {
            return yield* Effect.fail(
              new Error(
                `Workspace input changed during preparation: ${packageName}/${relative}. Save again or rerun preparation.`,
              ),
            )
          }
        }
      }
      const artifactRoot = yield* pluginPreparationArtifactRoot({
        packageRoot: input.packageRoot,
        workspaceRoot: input.context.workspaceRoot,
        receipt,
      })
      const integritySource = yield* fs.readFileString(
        path.join(stagingRoot, "integrity.json"),
      )
      const integrity = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(OutputIntegritySchema),
      )(integritySource)
      const verifyExisting = () =>
        Effect.gen(function* () {
          const integrityReason = yield* preparedArtifactIntegrityReason({
            artifactRoot,
          })
          if (integrityReason)
            return yield* Effect.fail(
              new Error(
                `Cached plugin output is corrupt: ${artifactRoot}: ${integrityReason}`,
              ),
            )
          const existing = yield* fs.readFileString(
            path.join(artifactRoot, "integrity.json"),
          )
          if (existing !== integritySource) {
            const schema = Schema.fromJsonString(
              Schema.Struct({
                files: Schema.Record(
                  Schema.String,
                  Schema.Union([
                    Schema.String,
                    Schema.Struct({ sha256: Schema.String }),
                  ]),
                ),
              }),
            )
            const fileDigest = (
              entry: string | { readonly sha256: string } | undefined,
            ) => (typeof entry === "string" ? entry : entry?.sha256)
            const oldFiles = (yield* Schema.decodeUnknownEffect(schema)(
              existing,
            )).files
            const newFiles = (yield* Schema.decodeUnknownEffect(schema)(
              integritySource,
            )).files
            const changed = [
              ...new Set([...Object.keys(oldFiles), ...Object.keys(newFiles)]),
            ]
              .filter(
                (file) =>
                  fileDigest(oldFiles[file]) !== fileDigest(newFiles[file]),
              )
              .sort()
            const rejectedRoot = `${artifactRoot}.rejected-${path.basename(stagingRoot)}`
            yield* fs.rename(stagingRoot, rejectedRoot)
            return yield* Effect.fail(
              new Error(
                `Plugin preparation produced different artifacts for identical inputs: ${input.packageRoot}: ${changed.join(", ")}. Inspect ${rejectedRoot}.`,
              ),
            )
          }
          return yield* Effect.void
        })
      if (yield* fs.exists(artifactRoot)) {
        yield* verifyExisting()
      } else {
        yield* fs.rename(stagingRoot, artifactRoot).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              if (!(yield* fs.exists(artifactRoot)))
                return yield* Effect.fail(error)
              return yield* verifyExisting()
            }),
          ),
        )
      }
      const preparedAt = new Date(yield* Clock.currentTimeMillis)
      yield* fs.utimes(artifactRoot, preparedAt, preparedAt)
      const sourceMaps = path.join(
        yield* pluginSourceMapsDirectory(input.context.workspaceRoot),
        integrity.artifactFingerprint,
      )
      if (yield* fs.exists(stagedSourceMaps)) {
        yield* fs.makeDirectory(path.dirname(sourceMaps), { recursive: true })
        yield* fs.remove(sourceMaps, { recursive: true, force: true })
        yield* fs
          .rename(stagedSourceMaps, sourceMaps)
          .pipe(Effect.catch(() => Effect.void))
      }
      yield* writePluginPreparationReceipt({
        packageRoot: input.packageRoot,
        receipt,
        context: input.context,
      })
      yield* prunePreparedPluginVersions({
        workspaceRoot: input.context.workspaceRoot,
        outputDirectory: directory,
        sourceMapsDirectory: yield* pluginSourceMapsDirectory(
          input.context.workspaceRoot,
        ),
        current: path.basename(artifactRoot),
      })
      return {
        artifactRoot,
        artifactFingerprint: integrity.artifactFingerprint,
        receipt,
      }
    }),
  )
}
