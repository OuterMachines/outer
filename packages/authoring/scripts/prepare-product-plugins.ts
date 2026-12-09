#!/usr/bin/env bun
import { preparedArtifactIntegrityReason } from "#outer-authoring-scripts/prepared-integrity-check"
export { preparedArtifactIntegrityReason } from "#outer-authoring-scripts/prepared-integrity-check"
import { pluginPreparationArtifactRoot } from "#outer-authoring-scripts/plugin-preparation-output"
import { publishPreparedProductDocument } from "#outer-authoring-scripts/prepared-product-output"
import {
  makeStartupProgressReporter,
  type ProductPluginPreparationProgressReporter,
} from "#outer-authoring-scripts/startup-progress-reporter"
export {
  makeStartupProgressReporter,
  type ProductPluginPreparationProgress,
  type ProductPluginPreparationProgressReporter,
} from "#outer-authoring-scripts/startup-progress-reporter"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  createPluginPreparationReceiptContext,
  readPluginPreparationReceipt,
  refreshPluginPreparationReceipt,
  pluginPreparationReceiptStaleReason,
} from "#outer-authoring-scripts/preparation-receipt"
import {
  createPluginPreparationBuildContext,
  preparePluginPackage,
} from "#outer-authoring-scripts/prepare-plugin"
import * as NodeCrypto from "@outer/utils/node-crypto"
import * as NodeServices from "@outer/utils/node-services"

type ProductPlugin = {
  readonly packageName: string
  readonly artifactRoot: string
}

const ProductPreparationBoundaryValueSchema = Schema.Unknown
const ProductPreparationBoundaryRecordSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
const decodeProductPreparationBoundaryRecord = Schema.decodeUnknownOption(
  ProductPreparationBoundaryRecordSchema,
)

type StaleProductPlugin = {
  readonly plugin: ProductPlugin
  readonly artifactRoot: string
  readonly reason: string
}

const REQUIRED_PREPARED_OUTPUTS = [
  "bundle.json",
  "contributions.json",
  "integrity.json",
  "plugin.json",
  "dist/index.mjs",
] as const

function readJson(filePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const source = yield* fileSystem.readFileString(filePath)
    return yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(ProductPreparationBoundaryValueSchema),
    )(source)
  })
}

function staleReason(input: {
  readonly plugin: ProductPlugin
  readonly artifactRoot: string
  readonly context: Effect.Success<
    ReturnType<typeof createPluginPreparationReceiptContext>
  >
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const receipt = yield* readPluginPreparationReceipt({
      packageRoot: input.artifactRoot,
      context: input.context,
    })
    if (!receipt) return "missing local preparation receipt"
    const artifactRoot = yield* pluginPreparationArtifactRoot({
      packageRoot: input.artifactRoot,
      workspaceRoot: input.context.workspaceRoot,
      receipt,
    })
    const requiredOutputs = (yield* fileSystem.exists(
      path.join(input.artifactRoot, "SKILL.md"),
    ))
      ? ["bundle.json", "plugin.json", "integrity.json"]
      : REQUIRED_PREPARED_OUTPUTS
    for (const relativePath of requiredOutputs) {
      if (!(yield* fileSystem.exists(path.join(artifactRoot, relativePath)))) {
        return `missing ${relativePath}`
      }
    }
    const integrity = yield* readJson(path.join(artifactRoot, "integrity.json"))
    const decodedIntegrity = decodeProductPreparationBoundaryRecord(integrity)
    const integrityRecord = Option.isSome(decodedIntegrity)
      ? decodedIntegrity.value
      : {}
    const decodedFiles = decodeProductPreparationBoundaryRecord(
      integrityRecord.files,
    )
    const files = Option.isSome(decodedFiles) ? decodedFiles.value : {}
    for (const relativePath of Object.keys(files)) {
      if (!(yield* fileSystem.exists(path.join(artifactRoot, relativePath)))) {
        return `missing integrity file ${relativePath}`
      }
    }
    const integrityReason = yield* preparedArtifactIntegrityReason({
      artifactRoot,
      fileDigests: input.context.fileDigests,
    })
    if (integrityReason) return integrityReason
    const current = yield* refreshPluginPreparationReceipt({
      packageRoot: input.artifactRoot,
      receipt,
      context: input.context,
    })
    return pluginPreparationReceiptStaleReason({ current, previous: receipt })
  })
}

function preparationWaves(input: {
  readonly stalePlugins: ReadonlyArray<StaleProductPlugin>
  readonly context: Effect.Success<
    ReturnType<typeof createPluginPreparationReceiptContext>
  >
}) {
  const stalePackageNames = new Set(
    input.stalePlugins.map(({ plugin }) => plugin.packageName),
  )
  const dependencies = new Map<string, ReadonlySet<string>>(
    input.stalePlugins.map(({ plugin }) => {
      const packageJson =
        input.context.workspacePackages.get(plugin.packageName)?.packageJson ??
        {}
      const names = new Set<string>()
      for (const section of [
        "dependencies",
        "optionalDependencies",
        "peerDependencies",
      ]) {
        const entries = packageJson[section]
        if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
          continue
        }
        for (const packageName of Object.keys(entries)) {
          if (stalePackageNames.has(packageName)) names.add(packageName)
        }
      }
      return [plugin.packageName, names] as const
    }),
  )
  const remaining = new Map(
    input.stalePlugins.map((entry) => [entry.plugin.packageName, entry]),
  )
  const completed = new Set<string>()
  const waves: StaleProductPlugin[][] = []
  while (remaining.size > 0) {
    const wave = [...remaining.values()].filter(({ plugin }) =>
      [...(dependencies.get(plugin.packageName) ?? [])].every((dependency) =>
        completed.has(dependency),
      ),
    )
    if (wave.length === 0) {
      throw new Error(
        `Product plugin preparation dependencies contain a cycle: ${[...remaining.keys()].sort().join(", ")}`,
      )
    }
    waves.push(wave)
    for (const entry of wave) {
      remaining.delete(entry.plugin.packageName)
      completed.add(entry.plugin.packageName)
    }
  }
  return waves
}

export function prepareProductPlugins(input: {
  readonly distributionPath: string
  readonly checkOnly?: boolean
  readonly includeAllWorkspacePlugins?: boolean
  readonly force?: boolean
  readonly onProgress?: ProductPluginPreparationProgressReporter
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const fs = yield* FileSystem
    const document = yield* Schema.decodeUnknownEffect(
      Schema.Record(Schema.String, Schema.Json),
    )(yield* readJson(input.distributionPath))
    const report = input.onProgress ?? (() => Effect.void)
    const context = yield* createPluginPreparationReceiptContext(
      path.dirname(input.distributionPath),
    )
    const sources: Array<ProductPlugin> = []
    if (typeof document.marketplaceCatalog === "string") {
      const catalog = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          bundles: Schema.Array(Schema.Struct({ path: Schema.String })),
        }),
      )(
        yield* readJson(
          path.resolve(context.workspaceRoot, document.marketplaceCatalog),
        ),
      )
      for (const entry of catalog.bundles) {
        if (sources.some((source) => source.artifactRoot === entry.path))
          continue
        const packagePath = path.resolve(
          context.workspaceRoot,
          entry.path,
          "package.json",
        )
        const identity = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            name: Schema.optional(Schema.String),
            id: Schema.optional(Schema.String),
          }),
        )(
          yield* readJson(
            (yield* fs.exists(packagePath))
              ? packagePath
              : path.resolve(context.workspaceRoot, entry.path, "plugin.json"),
          ),
        )
        const packageName = identity.name ?? identity.id
        if (!packageName)
          return yield* Effect.fail(
            new Error(`Bundle ${entry.path} has no package identity.`),
          )
        sources.push({ packageName, artifactRoot: entry.path })
      }
    }
    yield* report({
      phase: "checking_plugins",
      total: sources.length,
    })
    if (input.includeAllWorkspacePlugins) {
      for (const entry of context.workspacePackages.values()) {
        if (
          entry.packageJson.outerPlugin !== true ||
          sources.some((source) => source.packageName === entry.packageName)
        )
          continue
        sources.push({
          packageName: entry.packageName,
          artifactRoot: path.relative(
            context.workspaceRoot,
            entry.packageRootPath,
          ),
        })
      }
    }
    const publish = () =>
      publishPreparedProductDocument({
        sourcePath: input.distributionPath,
        document,
        excludedArtifactRoots,
        workspaceRoot: context.workspaceRoot,
        resolveArtifactRoot: (sourceRoot) =>
          Effect.gen(function* () {
            const packageRoot = path.resolve(context.workspaceRoot, sourceRoot)
            const receipt = yield* readPluginPreparationReceipt({
              packageRoot,
              context,
            })
            if (!receipt)
              return yield* Effect.fail(
                new Error(`Missing preparation receipt for ${sourceRoot}.`),
              )
            const artifactRoot = yield* pluginPreparationArtifactRoot({
              packageRoot,
              workspaceRoot: context.workspaceRoot,
              receipt,
            })
            return artifactRoot
          }),
      })
    const checkStartedAt = Date.now()
    const excludedArtifactRoots = new Set<string>()
    const eligibleSources = yield* Effect.filter(sources, (plugin) =>
      Effect.gen(function* () {
        const packagePath = path.resolve(
          context.workspaceRoot,
          plugin.artifactRoot,
          "package.json",
        )
        if (!(yield* fs.exists(packagePath))) return true
        const manifest = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            outerPreparationPlatforms: Schema.optional(
              Schema.Array(Schema.Literals(["darwin", "linux", "win32"])),
            ),
          }),
        )(yield* readJson(packagePath))
        if (
          !manifest.outerPreparationPlatforms ||
          manifest.outerPreparationPlatforms.some(
            (platform) => platform === process.platform,
          )
        )
          return true
        excludedArtifactRoots.add(plugin.artifactRoot)
        yield* Effect.logInfo(
          `Skipping ${plugin.packageName}: preparation is unavailable on ${process.platform}.`,
        )
        return false
      }),
    )
    const plugins = yield* Effect.forEach(
      eligibleSources,
      (plugin) => {
        const artifactRoot = path.resolve(
          context.workspaceRoot,
          plugin.artifactRoot,
        )
        return staleReason({ plugin, artifactRoot, context }).pipe(
          Effect.map((reason) => ({
            plugin,
            artifactRoot,
            reason: input.force ? "forced preparation" : reason,
          })),
        )
      },
      { concurrency: 8 },
    )
    const checkDurationMs = Date.now() - checkStartedAt
    yield* Effect.sync(() =>
      console.log(
        `[gateway:dev] Product plugin freshness checked in ${checkDurationMs}ms (${context.metrics?.fileDigestReads ?? 0} unique file digests, ${(context.metrics?.fileDigestRequests ?? 0) - (context.metrics?.fileDigestReads ?? 0)} digest cache hits, ${context.metrics?.lockClosureCalculations ?? 0} lock closures).`,
      ),
    )
    const stalePlugins: StaleProductPlugin[] = plugins.flatMap((plugin) =>
      plugin.reason === undefined ? [] : [{ ...plugin, reason: plugin.reason }],
    )
    if (stalePlugins.length === 0) {
      yield* report({
        phase: "plugins_current",
        total: plugins.length,
      })
      yield* Effect.sync(() =>
        console.log(
          `[gateway:dev] Product plugin artifacts current (${plugins.length})`,
        ),
      )
      return {
        distributionPath: input.checkOnly ? undefined : yield* publish(),
        prepared: 0,
      }
    }
    if (input.checkOnly) {
      yield* Effect.fail(
        new Error(
          stalePlugins
            .map(
              ({ plugin, reason }) =>
                `${plugin.packageName}: ${reason ?? "stale"}`,
            )
            .join("\n"),
        ),
      )
    }
    yield* report({
      phase: "preparing_plugins",
      current: 0,
      total: stalePlugins.length,
    })
    yield* Effect.sync(() =>
      console.log(
        `[gateway:dev] Preparing ${stalePlugins.length} stale product plugin artifact${stalePlugins.length === 1 ? "" : "s"}`,
      ),
    )
    context.fileDigests?.clear()
    context.dependencyLockFingerprintCache?.clear()
    const buildContext = createPluginPreparationBuildContext()
    const waves = yield* Effect.try({
      try: () =>
        preparationWaves({
          stalePlugins,
          context,
        }),
      catch: (cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
    })
    let completed = 0
    const prepareOne = (stale: StaleProductPlugin) =>
      Effect.gen(function* () {
        yield* report({
          phase: "preparing_plugin",
          current: completed,
          total: stalePlugins.length,
          pluginPackageName: stale.plugin.packageName,
          detail: stale.reason,
        })
        yield* Effect.sync(() =>
          console.log(
            `[gateway:dev] Preparing ${stale.plugin.packageName} (${stale.reason})`,
          ),
        )
        yield* preparePluginPackage(stale.artifactRoot, {
          preparationBuildContext: buildContext,
          preparationReceiptContext: context,
        })
        completed += 1
        yield* report({
          phase: "preparing_plugin",
          current: completed,
          total: stalePlugins.length,
          pluginPackageName: stale.plugin.packageName,
        })
      })
    const [firstWave, ...remainingWaves] = waves
    const [protocolSeed, ...firstWaveRemainder] = firstWave ?? []
    if (protocolSeed) {
      yield* prepareOne(protocolSeed)
    }
    if (firstWaveRemainder.length > 0) {
      yield* Effect.forEach(firstWaveRemainder, prepareOne, {
        concurrency: 4,
        discard: true,
      })
    }
    for (const wave of remainingWaves) {
      yield* Effect.forEach(wave, prepareOne, {
        concurrency: 4,
        discard: true,
      })
    }
    yield* report({
      phase: "plugins_current",
      total: plugins.length,
    })
    return { distributionPath: yield* publish(), prepared: stalePlugins.length }
  })
}

function startupProgressReporterFromEnvironment(): ProductPluginPreparationProgressReporter {
  return makeStartupProgressReporter({
    socketPath: process.env.OUTER_DESKTOP_STARTUP_PROGRESS_SOCKET,
    runId: process.env.OUTER_DESKTOP_STARTUP_RUN_ID,
  })
}

// SAFETY: Bun exposes `import.meta.main` at this executable entry boundary;
// the assertion adds only that host-specific optional field.
if ((import.meta as ImportMeta & { readonly main?: boolean }).main) {
  const distributionPath = process.argv[2]
  if (!distributionPath) {
    console.error(
      "Usage: prepare-product-plugins.ts <distribution.json> [--check]",
    )
    process.exitCode = 1
  } else {
    Effect.runPromise(
      prepareProductPlugins({
        distributionPath,
        checkOnly: process.argv.includes("--check"),
        force: process.argv.includes("--force"),
        includeAllWorkspacePlugins: process.argv.includes("--all"),
        onProgress: startupProgressReporterFromEnvironment(),
      }).pipe(
        Effect.provide(NodeServices.layer),
        Effect.provide(NodeFileSystem.layer),
        Effect.provide(NodePath.layer),
        Effect.provide(NodeCrypto.layer),
      ),
    )
      .then((result) => {
        if (result.distributionPath)
          console.log(
            `[gateway:dev] Prepared distribution: ${result.distributionPath}`,
          )
      })
      .catch((error) => {
        console.error(error instanceof Error ? error.message : String(error))
        process.exitCode = 1
      })
  }
}
