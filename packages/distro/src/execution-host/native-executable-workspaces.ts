import type { FolderLogicalMaterialization } from "@outer/gate/contracts/space-folders"
import type { FolderContentStore } from "@outer/services/folder-content"
import {
  folderLogicalWorkspaceFromEntries,
  type SandboxRunInput,
} from "@outer/services/sandbox"
import { Effect, Option, Schema } from "effect"
import { stat } from "node:fs/promises"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { loadedPluginCopies } from "#outer/plugins/loaded-plugins-service"
import { RuntimeAssetManifestSchema } from "@outer/services/runtime-executable"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const ModuleDependenciesSchema = Schema.Struct({
  siblingSpecifiers: Schema.Array(
    Schema.String.check(Schema.isMaxLength(4_096)),
  ).check(Schema.isMaxLength(4_096)),
})

type ImportedExecutableFile = {
  readonly stamp: string
  readonly contentDigest: string
  readonly byteLength: number
}

const IMPORTED_EXECUTABLE_FILES_KEPT = 4_096

const importedExecutableFiles = new Map<string, ImportedExecutableFile>()

const executableFileStamp = (file: string) =>
  Effect.tryPromise(() => stat(file, { bigint: true })).pipe(
    Effect.map((info) =>
      [
        info.dev,
        info.ino,
        info.mode,
        info.size,
        info.mtimeNs,
        info.ctimeNs,
        info.birthtimeNs,
      ].join(":"),
    ),
    Effect.option,
  )

const rememberImportedExecutableFile = (
  file: string,
  imported: ImportedExecutableFile,
) =>
  Effect.sync(() => {
    importedExecutableFiles.delete(file)
    importedExecutableFiles.set(file, imported)
    for (const oldest of importedExecutableFiles.keys()) {
      if (importedExecutableFiles.size <= IMPORTED_EXECUTABLE_FILES_KEPT) break
      importedExecutableFiles.delete(oldest)
    }
  })

const importExecutableFile = (
  content: Pick<FolderContentStore, "importFile" | "hold">,
  file: string,
) =>
  Effect.gen(function* () {
    const stamp = yield* executableFileStamp(file)
    const known = importedExecutableFiles.get(file)
    if (
      Option.isSome(stamp) &&
      known?.stamp === stamp.value &&
      (yield* content.hold(known.contentDigest))
    )
      return {
        contentDigest: known.contentDigest,
        byteLength: known.byteLength,
      }
    const stored = yield* content.importFile(file)
    if (Option.isSome(stamp))
      yield* rememberImportedExecutableFile(file, {
        stamp: stamp.value,
        contentDigest: stored.contentDigest,
        byteLength: stored.byteLength,
      })
    return stored
  })

export function captureNativeExecutableWorkspaces(
  input: Pick<
    SandboxRunInput,
    | "processorExecution"
    | "llmHarnesses"
    | "executionSurfaceExecution"
    | "providerExecutions"
    | "mcpServerExecutions"
  > & {
    readonly allowedReadPaths: ReadonlyArray<string>
    readonly content: Pick<FolderContentStore, "importFile" | "hold">
  },
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const crypto = yield* Crypto.Crypto
    const artifacts = new Map(
      (yield* loadedPluginCopies).map((plugin) => [
        plugin.artifact.rootPath,
        plugin.artifact,
      ]),
    )
    const roots = new Map<string, Set<string>>()
    for (const execution of [
      input.processorExecution,
      ...(input.llmHarnesses ?? []),
      input.executionSurfaceExecution,
      ...(input.providerExecutions ?? []).filter(
        (execution) =>
          execution.runnerProviderRuntime !== false &&
          (execution.runnerProviderRuntime === undefined ||
            execution.runnerProviderRuntime.hooks),
      ),
      ...(input.mcpServerExecutions ?? []),
    ]) {
      if (!execution || !("entryPath" in execution)) continue
      const entry =
        "hostEntryPath" in execution
          ? (execution.hostEntryPath ?? execution.entryPath)
          : execution.entryPath
      const root = execution.packageRootHostPath ?? path.dirname(entry)
      const relative = path.relative(root, entry)
      if (
        !input.allowedReadPaths.some(
          (allowed) =>
            root === allowed || root.startsWith(`${allowed}${path.sep}`),
        ) ||
        !path.isAbsolute(root) ||
        !path.isAbsolute(entry) ||
        !relative ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      )
        return yield* Effect.fail(
          new Error(
            "Native executable input escaped its admitted package root.",
          ),
        )
      const entries = roots.get(root) ?? new Set<string>()
      entries.add(entry)
      roots.set(root, entries)
    }
    return yield* Effect.forEach(
      [...roots.entries()].sort(([left], [right]) => left.localeCompare(right)),
      ([hostPath, files]) =>
        Effect.gen(function* () {
          const entries: FolderLogicalMaterialization["entries"][number][] = []
          const canonicalRoot = yield* fs.realPath(hostPath)
          const artifact = artifacts.get(hostPath)
          if (
            !artifact &&
            (yield* fs.exists(path.join(hostPath, "integrity.json")))
          )
            return yield* Effect.fail(
              new Error(
                "Native executable input has no prepared artifact receipt.",
              ),
            )
          if (artifact) {
            const dependencies = yield* Schema.decodeUnknownEffect(
              ModuleDependenciesSchema,
            )(artifact.integrity.build)
            const pending = [...files]
            for (const file of pending) {
              const relative = path
                .relative(hostPath, file)
                .split(path.sep)
                .join("/")
              if (!artifact.integrity.files[relative])
                return yield* Effect.fail(
                  new Error(
                    "Native executable input is absent from its prepared artifact.",
                  ),
                )
              const runtimeAssetsPath = `${relative}.assets.json`
              const runtimeAssetsReceipt =
                artifact.integrity.files[runtimeAssetsPath]
              if (runtimeAssetsReceipt) {
                const manifestPath = path.join(hostPath, runtimeAssetsPath)
                if (
                  runtimeAssetsReceipt.bytes > 262_144 ||
                  (yield* fs.stat(manifestPath)).size > 262_144 ||
                  (yield* fs.realPath(manifestPath)) !==
                    path.join(canonicalRoot, runtimeAssetsPath)
                )
                  return yield* Effect.fail(
                    new Error(
                      "Native runtime asset declaration exceeds its bounded artifact authority.",
                    ),
                  )
                const manifestBytes = yield* fs.readFile(manifestPath)
                if (
                  manifestBytes.byteLength !== runtimeAssetsReceipt.bytes ||
                  Hex.encode(yield* crypto.digest("SHA-256", manifestBytes)) !==
                    runtimeAssetsReceipt.sha256
                )
                  return yield* Effect.fail(
                    new Error(
                      "Native runtime asset declaration differs from its prepared artifact.",
                    ),
                  )
                const manifest = yield* Schema.decodeUnknownEffect(
                  Schema.fromJsonString(RuntimeAssetManifestSchema),
                  { onExcessProperty: "error" },
                )(new TextDecoder().decode(manifestBytes))
                if (manifest.entryPath !== relative)
                  return yield* Effect.fail(
                    new Error(
                      "Native runtime asset declaration changed its executable identity.",
                    ),
                  )
                for (const asset of [runtimeAssetsPath, ...manifest.assets]) {
                  if (!artifact.integrity.files[asset])
                    return yield* Effect.fail(
                      new Error(
                        "Native runtime asset is absent from its prepared artifact.",
                      ),
                    )
                  const assetPath = path.join(hostPath, asset)
                  if (!files.has(assetPath)) {
                    if (pending.length >= 4_096)
                      return yield* Effect.fail(
                        new Error(
                          "Native runtime assets exceed the bounded dependency count.",
                        ),
                      )
                    files.add(assetPath)
                    pending.push(assetPath)
                  }
                }
              }
              for (const declaration of dependencies.siblingSpecifiers) {
                if (!declaration.startsWith(`${relative}:`)) continue
                const specifier = declaration.slice(relative.length + 1)
                const dependency = path.resolve(path.dirname(file), specifier)
                const dependencyRelative = path.relative(hostPath, dependency)
                if (
                  (!specifier.startsWith("./") &&
                    !specifier.startsWith("../")) ||
                  !dependencyRelative ||
                  dependencyRelative === ".." ||
                  dependencyRelative.startsWith(`..${path.sep}`) ||
                  path.isAbsolute(dependencyRelative) ||
                  !artifact.integrity.files[
                    dependencyRelative.split(path.sep).join("/")
                  ]
                )
                  return yield* Effect.fail(
                    new Error(
                      "Native executable dependency escaped its prepared artifact.",
                    ),
                  )
                if (!files.has(dependency)) {
                  if (pending.length >= 4_096)
                    return yield* Effect.fail(
                      new Error(
                        "Native executable dependency count exceeds its bounded file limits.",
                      ),
                    )
                  files.add(dependency)
                  pending.push(dependency)
                }
              }
            }
          }
          for (const file of [...files].sort()) {
            const relative = path.relative(hostPath, file)
            if (
              (yield* fs.realPath(file)) !== path.join(canonicalRoot, relative)
            )
              return yield* Effect.fail(
                new Error(
                  "Native executable input refuses linked artifact files.",
                ),
              )
            const info = yield* fs.stat(file)
            if (info.type !== "File")
              return yield* Effect.fail(
                new Error(
                  `Native executable input ${relative} is not a regular file: kind=${info.type}.`,
                ),
              )
            const stored = yield* importExecutableFile(input.content, file)
            const declared =
              artifact?.integrity.files[relative.split(path.sep).join("/")]
            if (
              declared &&
              (`sha256:${declared.sha256}` !== stored.contentDigest ||
                declared.bytes !== stored.byteLength)
            )
              return yield* Effect.fail(
                new Error(
                  "Native executable bytes differ from their prepared artifact.",
                ),
              )
            entries.push({
              kind: "file",
              path: relative.split(path.sep).join("/"),
              mode: 0o400,
              contentDigest: stored.contentDigest,
              byteLength: stored.byteLength,
            })
          }
          const targetPath = `/workspace/executables/${Hex.encode(
            yield* crypto.digest("SHA-256", new TextEncoder().encode(hostPath)),
          )}`
          return {
            mount: { hostPath, targetPath, access: "read_only" as const },
            materializations: yield* folderLogicalWorkspaceFromEntries({
              logicalTarget: targetPath,
              entries,
            }),
          }
        }),
      { concurrency: 1 },
    )
  })
}
