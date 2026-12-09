import { Effect, FileSystem, Path } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  makeHostProcessEnvironment,
  projectHostProcessEnvironment,
} from "@outer/process-environment/host"
import {
  createPluginPreparationReceiptContext,
  readPluginPreparationReceipt,
  refreshPluginPreparationReceipt,
  pluginPreparationReceiptStaleReason,
} from "#outer-authoring-scripts/preparation-receipt"
import { pluginPreparationArtifactRoot } from "#outer-authoring-scripts/plugin-preparation-output"
import { preparedArtifactIntegrityReason } from "#outer-authoring-scripts/prepared-integrity-check"
import { findWorkspaceRoot } from "#outer-authoring-scripts/prepare-local-dependencies"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export function watchDevelopmentPlugin(
  packageRoot: string,
  watchParentPid = process.ppid,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const workspaceRoot = yield* findWorkspaceRoot(packageRoot)
    const crypto = yield* Crypto.Crypto
    const id = Hex.encode(
      yield* crypto.digest("SHA-256", new TextEncoder().encode(packageRoot)),
    )
    const watchFile = path.join(
      workspaceRoot,
      ".cache/outer/development-plugin-watches",
      String(watchParentPid),
      `${id}.json`,
    )
    yield* fs.makeDirectory(path.dirname(watchFile), { recursive: true })
    const temporary = `${watchFile}.${yield* crypto.randomUUIDv4}.tmp`
    yield* fs.writeFileString(temporary, JSON.stringify(packageRoot))
    yield* fs.rename(temporary, watchFile)
  }).pipe(Effect.mapError((cause) => new Error(String(cause), { cause })))
}

export function locateDevelopmentPlugin(packageRoot: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const workspaceRoot = yield* findWorkspaceRoot(packageRoot)
    const receipt = yield* readPluginPreparationReceipt({
      packageRoot,
      context: { workspaceRoot },
    })
    if (!receipt) return undefined
    const artifactRoot = yield* pluginPreparationArtifactRoot({
      packageRoot,
      workspaceRoot,
      receipt,
    })
    return (yield* fs.exists(path.join(artifactRoot, "integrity.json")))
      ? artifactRoot
      : undefined
  }).pipe(Effect.mapError((cause) => new Error(String(cause), { cause })))
}

export function prepareDevelopmentPlugin(
  packageRoot: string,
  watchParentPid = process.ppid,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const context = yield* createPluginPreparationReceiptContext(packageRoot)
    yield* watchDevelopmentPlugin(packageRoot, watchParentPid)
    const previous = yield* readPluginPreparationReceipt({
      packageRoot,
      context,
    })
    if (previous) {
      const current = yield* refreshPluginPreparationReceipt({
        packageRoot,
        receipt: previous,
        context,
      })
      const artifactRoot = yield* pluginPreparationArtifactRoot({
        packageRoot,
        workspaceRoot: context.workspaceRoot,
        receipt: previous,
      })
      if (
        !pluginPreparationReceiptStaleReason({ current, previous }) &&
        (yield* fs.exists(path.join(artifactRoot, "integrity.json"))) &&
        !(yield* preparedArtifactIntegrityReason({ artifactRoot }))
      )
        return artifactRoot
    }
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const script = yield* path.fromFileUrl(
      new URL("prepare-plugin.ts", import.meta.url),
    )
    const env = yield* makeHostProcessEnvironment({
      purpose: "artifact_builder",
      managedPlatform: process.env,
    }).pipe(Effect.flatMap(projectHostProcessEnvironment))
    const output = yield* spawner.string(
      ChildProcess.make(
        "bun",
        ["--conditions=development", script, packageRoot],
        {
          cwd: context.workspaceRoot,
          env,
          extendEnv: false,
          stdin: "ignore",
          stderr: "inherit",
        },
      ),
    )
    const artifactRoot = output.trim().split("\n").at(-1)?.trim()
    if (!artifactRoot || !path.isAbsolute(artifactRoot))
      return yield* Effect.fail(
        new Error(`Plugin compiler returned no artifact for ${packageRoot}.`),
      )
    return artifactRoot
  }).pipe(
    Effect.mapError(
      (cause) =>
        new Error(`Development plugin preparation failed: ${String(cause)}`, {
          cause,
        }),
    ),
  )
}
