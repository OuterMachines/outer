import { compareCanonicalText } from "@outer/utils/canonical-json"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { Effect, Option, Predicate, Schema } from "effect"
import { SAVED_PROGRAMS_DIRECTORY } from "@outer/gate/contracts/task-execution"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  createPrepareLocalDependencyResolver,
  findWorkspaceRoot,
  type PrepareLocalDependencyResolver,
  type WorkspacePackageRecord,
} from "#outer-authoring-scripts/prepare-local-dependencies"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const PREPARATION_ABI_VERSION = 1
const PREPARATION_CONDITIONS = ["bun", "development"] as const
const GENERATED_PLUGIN_SOURCE_FILES = new Set(["src/space-services.ts"])
const RUNTIME_DEPENDENCY_SECTIONS = [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
] as const
const textEncoder = new TextEncoder()
const PreparationBoundaryValueSchema = Schema.Unknown
type PreparationBoundaryValue = Schema.Schema.Type<
  typeof PreparationBoundaryValueSchema
>
type PreparationBoundaryError = Schema.Schema.Type<
  typeof PreparationBoundaryValueSchema
>
const PreparationBoundaryRecordSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
type PreparationBoundaryRecord = Schema.Schema.Type<
  typeof PreparationBoundaryRecordSchema
>
const decodePreparationBoundaryRecord = Schema.decodeUnknownOption(
  PreparationBoundaryRecordSchema,
)
const decodePreparationBoundaryRecordJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(PreparationBoundaryRecordSchema),
)

const FingerprintSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/),
)

export const PluginPreparationReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  preparationAbiVersion: Schema.Literal(PREPARATION_ABI_VERSION),
  conditions: Schema.Tuple([
    Schema.Literal("bun"),
    Schema.Literal("development"),
  ]),
  pluginSourceFingerprint: FingerprintSchema,
  authoringCompilerFingerprint: FingerprintSchema,
  workspaceInputs: Schema.Record(
    Schema.String,
    Schema.Struct({
      inputFiles: Schema.Record(Schema.String, FingerprintSchema),
      exportEntries: Schema.Record(Schema.String, FingerprintSchema),
    }),
  ),
  externalDependencies: Schema.Array(Schema.String),
  dependencyLockFingerprint: FingerprintSchema,
  toolchainFingerprint: FingerprintSchema,
  fingerprint: FingerprintSchema,
})

export type PluginPreparationReceipt = Schema.Schema.Type<
  typeof PluginPreparationReceiptSchema
>

export function pluginPreparationReceiptStaleReason(input: {
  readonly current: PluginPreparationReceipt
  readonly previous: PluginPreparationReceipt
}): string | undefined {
  const { current, previous } = input
  if (current.fingerprint === previous.fingerprint) return undefined
  if (current.pluginSourceFingerprint !== previous.pluginSourceFingerprint) {
    return "plugin source fingerprint changed"
  }
  if (
    current.authoringCompilerFingerprint !==
    previous.authoringCompilerFingerprint
  ) {
    return "authoring compiler fingerprint changed"
  }
  if (
    sharedCanonicalJson(current.workspaceInputs) !==
    sharedCanonicalJson(previous.workspaceInputs)
  ) {
    return "workspace input fingerprint changed"
  }
  if (
    current.dependencyLockFingerprint !== previous.dependencyLockFingerprint
  ) {
    return "dependency lock fingerprint changed"
  }
  if (current.toolchainFingerprint !== previous.toolchainFingerprint) {
    return "preparation toolchain fingerprint changed"
  }
  return "preparation fingerprint changed"
}

type BunBuildMetafile = {
  readonly inputs: Readonly<PreparationBoundaryRecord>
}

type BunRuntime = {
  readonly version: string
  readonly JSONC: {
    readonly parse: (source: string) => PreparationBoundaryValue
  }
  readonly build: (input: {
    readonly entrypoints: ReadonlyArray<string>
    readonly outdir: string
    readonly target: "bun"
    readonly format: "esm"
    readonly conditions: ReadonlyArray<string>
    readonly define: Readonly<Record<string, string>>
    readonly write: false
    readonly metafile: true
  }) => Promise<{
    readonly success: boolean
    readonly logs?: ReadonlyArray<PreparationBoundaryValue>
    readonly metafile?: BunBuildMetafile
  }>
}

export type PluginPreparationReceiptContext = {
  readonly dependencyResolver?: PrepareLocalDependencyResolver
  readonly workspaceRoot: string
  readonly workspacePackages: ReadonlyMap<string, WorkspacePackageRecord>
  readonly workspacePackageRoots: ReadonlyArray<WorkspacePackageRecord>
  readonly lockfile: Readonly<PreparationBoundaryRecord>
  readonly lockPackagesByName?: ReadonlyMap<
    string,
    ReadonlyArray<readonly [string, PreparationBoundaryValue]>
  >
  readonly dependencyLockFingerprintCache?: Map<string, string>
  readonly fileDigests?: PreparationFileDigestCache
  readonly metrics?: PluginPreparationReceiptMetrics
  readonly authoringCompilerFingerprint: string
  readonly toolchainFingerprint: string
}

export type PluginPreparationReceiptMetrics = {
  fileDigestRequests: number
  fileDigestReads: number
  lockClosureRequests: number
  lockClosureCalculations: number
}

export type PreparationFileDigestCache = {
  readonly digest: (
    filePath: string,
  ) => Effect.Effect<string, PreparationBoundaryError>
  readonly clear: () => void
}

const BunRuntimeSchema = Schema.Struct({
  version: Schema.String,
  JSONC: Schema.Struct({
    parse: Schema.declare<BunRuntime["JSONC"]["parse"]>(
      (value): value is BunRuntime["JSONC"]["parse"] =>
        Predicate.isFunction(value),
    ),
  }),
  build: Schema.declare<BunRuntime["build"]>(
    (value): value is BunRuntime["build"] => Predicate.isFunction(value),
  ),
})

function bunRuntime(): BunRuntime {
  const runtime: unknown = "Bun" in globalThis ? globalThis.Bun : undefined
  if (!runtime) {
    throw new Error("Plugin preparation receipts require Bun.")
  }
  return Schema.decodeUnknownSync(BunRuntimeSchema)(runtime)
}

function record(value: PreparationBoundaryValue): PreparationBoundaryRecord {
  const decoded = decodePreparationBoundaryRecord(value)
  return Option.isSome(decoded) ? decoded.value : {}
}

function stringRecord(value: PreparationBoundaryValue): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record(value)).flatMap(([key, entry]) =>
      Predicate.isString(entry) ? [[key, entry]] : [],
    ),
  )
}

const stableJson = sharedCanonicalJson

function sha256Hex(input: string | Uint8Array) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const bytes = Predicate.isString(input) ? textEncoder.encode(input) : input
    return Hex.encode(yield* crypto.digest("SHA-256", bytes))
  })
}

function makePreparationFileDigestCache(input: {
  readonly fileSystem: EffectFileSystem
  readonly crypto: Crypto.Crypto
  readonly metrics: PluginPreparationReceiptMetrics
}): PreparationFileDigestCache {
  const cache = new Map<
    string,
    Effect.Effect<string, PreparationBoundaryError>
  >()
  return {
    digest: (filePath) =>
      Effect.gen(function* () {
        input.metrics.fileDigestRequests += 1
        const existing = cache.get(filePath)
        if (existing) return yield* existing
        input.metrics.fileDigestReads += 1
        const pending = yield* Effect.cached(
          input.fileSystem.readFile(filePath).pipe(
            Effect.flatMap((bytes) => sha256Hex(bytes)),
            Effect.provideService(Crypto.Crypto, input.crypto),
          ),
        )
        cache.set(filePath, pending)
        return yield* pending
      }),
    clear: () => cache.clear(),
  }
}

export function pluginArtifactPackageManifest(
  manifest: PreparationBoundaryValue,
) {
  return Object.fromEntries(
    Object.entries(record(manifest)).filter(([key]) => key !== "scripts"),
  )
}

function runtimeManifest(source: string) {
  const manifest = decodePreparationBoundaryRecordJson(source)
  return {
    metadata: pluginArtifactPackageManifest(manifest),
    sidecarCommand: record(manifest.scripts)["prepare:sidecar"] ?? null,
  }
}

function isRuntimeSourceFile(relativePath: string) {
  if (
    relativePath.startsWith("assets/tool-ui/") ||
    relativePath.startsWith("assets/presentation-cells/")
  )
    return false
  if (
    relativePath.startsWith("assets/") ||
    relativePath.startsWith("skills/") ||
    relativePath.startsWith("rules/") ||
    relativePath.startsWith(`${SAVED_PROGRAMS_DIRECTORY}/`)
  )
    return true
  if (relativePath === "SKILL.md" || relativePath === "plugin.json") return true
  if (!relativePath.startsWith("src/")) return false
  if (GENERATED_PLUGIN_SOURCE_FILES.has(relativePath)) return false
  return !/\.test\.[cm]?[tj]sx?$/u.test(relativePath)
}

function sourceFilePaths(input: {
  readonly packageRoot: string
  readonly includeAuthoringCompiler: boolean
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const files: string[] = []
    const visit = (
      relativePath: string,
      extraSource = false,
    ): Effect.Effect<void, PreparationBoundaryError, FileSystem> =>
      Effect.gen(function* () {
        const absolutePath = path.join(input.packageRoot, relativePath)
        if (!(yield* fileSystem.exists(absolutePath))) return
        const stat = yield* fileSystem.stat(absolutePath)
        if (stat.type === "File") {
          const normalized = relativePath.replace(/\\/gu, "/")
          if (extraSource || isRuntimeSourceFile(normalized))
            files.push(normalized)
          return
        }
        if (stat.type !== "Directory") return
        for (const child of yield* fileSystem.readDirectory(absolutePath)) {
          if (
            extraSource &&
            [
              "dist",
              ".build",
              ".swiftpm",
              "DerivedData",
              "xcuserdata",
              "node_modules",
              ".git",
              ".cache",
            ].includes(child)
          )
            continue
          yield* visit(path.join(relativePath, child), extraSource)
        }
      })
    yield* visit("src")
    yield* visit("assets")
    yield* visit("skills")
    yield* visit("rules")
    yield* visit(SAVED_PROGRAMS_DIRECTORY)
    if (yield* fileSystem.exists(path.join(input.packageRoot, "SKILL.md"))) {
      yield* visit("SKILL.md")
      yield* visit("plugin.json")
    }
    const manifestPath = path.join(input.packageRoot, "package.json")
    if (yield* fileSystem.exists(manifestPath)) {
      const metadata = yield* fileSystem.readFileString(manifestPath).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.fromJsonString(
              Schema.Struct({
                outerPreparation: Schema.optional(
                  Schema.Struct({ inputs: Schema.Array(Schema.String) }),
                ),
              }),
            ),
          ),
        ),
      )
      if (metadata.outerPreparation) {
        const workspaceRoot = yield* findWorkspaceRoot(input.packageRoot)
        for (const declared of metadata.outerPreparation.inputs) {
          const absolute = path.resolve(workspaceRoot, declared)
          const relative = path.relative(workspaceRoot, absolute)
          if (
            !relative ||
            relative.startsWith("..") ||
            path.isAbsolute(relative)
          )
            return yield* Effect.fail(
              new Error(`Invalid plugin preparation input ${declared}.`),
            )
          yield* visit(path.relative(input.packageRoot, absolute), true)
        }
      }
    }
    if (input.includeAuthoringCompiler) {
      for (const relativePath of [
        "scripts/prepare-local-dependencies.ts",
        "scripts/prepare-plugin.ts",
        "scripts/prepare-sidecar-payloads.ts",
        "scripts/preparation-receipt.ts",
      ]) {
        if (
          yield* fileSystem.exists(path.join(input.packageRoot, relativePath))
        ) {
          files.push(relativePath)
        }
      }
    }
    return [...new Set(files)].sort((left, right) =>
      compareCanonicalText(left, right),
    )
  })
}

export function fingerprintPreparationSourceRoot(input: {
  readonly packageRoot: string
  readonly includeAuthoringCompiler?: boolean
  readonly fileDigests?: PreparationFileDigestCache
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const manifestPath = path.join(input.packageRoot, "package.json")
    const packageSource = (yield* fileSystem.exists(manifestPath))
      ? yield* fileSystem.readFileString(manifestPath)
      : "{}"
    const files = yield* sourceFilePaths({
      packageRoot: input.packageRoot,
      includeAuthoringCompiler: input.includeAuthoringCompiler === true,
    })
    const entries: Array<readonly [string, string]> = [
      [
        "package.json",
        yield* sha256Hex(stableJson(runtimeManifest(packageSource))),
      ],
    ]
    for (const relativePath of files) {
      const absolutePath = path.join(input.packageRoot, relativePath)
      entries.push([
        relativePath,
        input.fileDigests
          ? yield* input.fileDigests.digest(absolutePath)
          : yield* sha256Hex(yield* fileSystem.readFile(absolutePath)),
      ])
    }
    return yield* sha256Hex(stableJson(entries))
  })
}

function compilerInputFingerprint(input: {
  readonly workspaceRoot: string
  readonly authoringRoot: string
  readonly fileDigests: PreparationFileDigestCache
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const runtime = bunRuntime()
      const probeRoot = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "outer-preparation-receipt-probe-",
      })
      const result = yield* Effect.tryPromise({
        try: () =>
          runtime.build({
            entrypoints: [
              path.join(input.authoringRoot, "scripts/prepare-plugin.ts"),
            ],
            outdir: probeRoot,
            target: "bun",
            format: "esm",
            conditions: [...PREPARATION_CONDITIONS],
            define: { "process.env.NODE_ENV": JSON.stringify("production") },
            write: false,
            metafile: true,
          }),
        catch: (cause) =>
          cause instanceof Error ? cause : new Error(String(cause)),
      })
      if (!result.success || !result.metafile) {
        return yield* Effect.fail(
          new Error(
            `Unable to fingerprint the authoring compiler: ${stableJson(result.logs ?? [])}`,
          ),
        )
      }
      const entries: Array<readonly [string, string]> = []
      for (const inputPath of Object.keys(result.metafile.inputs).sort(
        (left, right) => compareCanonicalText(left, right),
      )) {
        const absolutePath = path.isAbsolute(inputPath)
          ? inputPath
          : path.resolve(process.cwd(), inputPath)
        if (!(yield* fileSystem.exists(absolutePath))) continue
        entries.push([
          path.relative(input.workspaceRoot, absolutePath).replace(/\\/gu, "/"),
          yield* input.fileDigests.digest(absolutePath),
        ])
      }
      return yield* sha256Hex(stableJson(entries))
    }),
  )
}

export function createPluginPreparationReceiptContext(packageRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const resolver = yield* createPrepareLocalDependencyResolver({
      packageRoot,
    })
    const lockfileSource = yield* fileSystem.readFileString(
      path.join(resolver.workspaceRoot, "bun.lock"),
    )
    const lockfile = yield* Effect.try({
      try: () => record(bunRuntime().JSONC.parse(lockfileSource)),
      catch: (cause) =>
        cause instanceof Error
          ? cause
          : new Error("bun.lock is not valid JSONC."),
    })
    const authoring = resolver.workspacePackages.get("@outer/authoring")
    if (!authoring) {
      return yield* Effect.fail(
        new Error("The workspace does not contain @outer/authoring."),
      )
    }
    const metrics: PluginPreparationReceiptMetrics = {
      fileDigestRequests: 0,
      fileDigestReads: 0,
      lockClosureRequests: 0,
      lockClosureCalculations: 0,
    }
    const fileDigests = makePreparationFileDigestCache({
      crypto: yield* Crypto.Crypto,
      fileSystem,
      metrics,
    })
    const lockPackagesByName = new Map<
      string,
      Array<readonly [string, unknown]>
    >()
    for (const [key, value] of Object.entries(record(lockfile.packages))) {
      const packageName = lockPackageName(key)
      const entries = lockPackagesByName.get(packageName) ?? []
      entries.push([key, value])
      lockPackagesByName.set(packageName, entries)
    }
    const authoringCompilerFingerprint = yield* compilerInputFingerprint({
      workspaceRoot: resolver.workspaceRoot,
      authoringRoot: authoring.packageRootPath,
      fileDigests,
    })
    const currentToolchainFingerprint = yield* toolchainFingerprint()
    return {
      dependencyResolver: resolver,
      workspaceRoot: resolver.workspaceRoot,
      workspacePackages: resolver.workspacePackages,
      workspacePackageRoots: [...resolver.workspacePackages.values()].sort(
        (left, right) =>
          right.packageRootPath.length - left.packageRootPath.length,
      ),
      lockfile,
      lockPackagesByName,
      dependencyLockFingerprintCache: new Map(),
      fileDigests,
      metrics,
      authoringCompilerFingerprint,
      toolchainFingerprint: currentToolchainFingerprint,
    } satisfies PluginPreparationReceiptContext
  })
}

function workspacePackageForPath(input: {
  readonly context: PluginPreparationReceiptContext
  readonly absolutePath: string
}) {
  const normalized = `${input.absolutePath.replace(/\\/gu, "/")}/`
  return input.context.workspacePackageRoots.find((candidate) => {
    const root = `${candidate.packageRootPath.replace(/\\/gu, "/")}/`
    return normalized.startsWith(root)
  })
}

function externalPackageName(inputPath: string) {
  const normalized = inputPath.replace(/\\/gu, "/")
  const marker = "/node_modules/"
  const markerIndex = normalized.lastIndexOf(marker)
  if (markerIndex === -1) return undefined
  const parts = normalized.slice(markerIndex + marker.length).split("/")
  const [first, second] = parts
  if (!first || first === ".bun") return undefined
  return first.startsWith("@") && second ? `${first}/${second}` : first
}

function preparationDependenciesFromBundlerInputs(input: {
  readonly packageRoot: string
  readonly bundlerInputPaths: ReadonlySet<string>
  readonly context: PluginPreparationReceiptContext
}) {
  const workspaceInputs = new Map<string, Set<string>>()
  const externalDependencies = new Set<string>()
  for (const absolutePath of input.bundlerInputPaths) {
    const workspacePackage = workspacePackageForPath({
      context: input.context,
      absolutePath,
    })
    if (workspacePackage) {
      if (workspacePackage.packageRootPath !== input.packageRoot) {
        const relativePath = absolutePath
          .slice(workspacePackage.packageRootPath.length)
          .replace(/^[/\\]+/u, "")
          .replace(/\\/gu, "/")
        const packageInputs =
          workspaceInputs.get(workspacePackage.packageName) ?? new Set<string>()
        packageInputs.add(relativePath)
        workspaceInputs.set(workspacePackage.packageName, packageInputs)
      }
      continue
    }
    const external = externalPackageName(absolutePath)
    if (external) externalDependencies.add(external)
  }
  return {
    workspaceInputs: Object.fromEntries(
      [...workspaceInputs.entries()]
        .sort(([left], [right]) => compareCanonicalText(left, right))
        .map(([packageName, paths]) => [
          packageName,
          [...paths].sort((left, right) => compareCanonicalText(left, right)),
        ]),
    ),
    externalDependencies: [...externalDependencies].sort((left, right) =>
      compareCanonicalText(left, right),
    ),
  }
}

function packageExportEntries(source: string): PreparationBoundaryRecord {
  const exportsValue = decodePreparationBoundaryRecordJson(source).exports
  const decodedExports = decodePreparationBoundaryRecord(exportsValue)
  if (Option.isNone(decodedExports)) {
    return Array.isArray(exportsValue) ? { ".": exportsValue } : {}
  }
  const exportsRecord = decodedExports.value
  return Object.keys(exportsRecord).some((key) => key.startsWith("."))
    ? exportsRecord
    : { ".": exportsValue }
}

function exportTargetPaths(
  value: PreparationBoundaryValue,
): ReadonlyArray<string> {
  if (Predicate.isString(value)) {
    return [value.replace(/^\.\//u, "").replace(/\\/gu, "/")]
  }
  if (Array.isArray(value)) return value.flatMap(exportTargetPaths)
  const decoded = decodePreparationBoundaryRecord(value)
  if (Option.isNone(decoded)) return []
  return Object.values(decoded.value).flatMap(exportTargetPaths)
}

function workspaceInputDescriptor(input: {
  readonly context: PluginPreparationReceiptContext
  readonly packageName: string
  readonly inputPaths: ReadonlyArray<string>
  readonly exportKeys?: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const workspacePackage = input.context.workspacePackages.get(
      input.packageName,
    )
    if (!workspacePackage) {
      return yield* Effect.fail(
        new Error(
          `Unknown preparation workspace dependency ${input.packageName}.`,
        ),
      )
    }
    const normalizedInputs = [...new Set(input.inputPaths)].sort(
      (left, right) => compareCanonicalText(left, right),
    )
    const inputFiles: Record<string, string> = {}
    for (const relativePath of normalizedInputs) {
      const absolutePath = path.join(
        workspacePackage.packageRootPath,
        relativePath,
      )
      if (yield* fileSystem.exists(absolutePath)) {
        inputFiles[relativePath] = input.context.fileDigests
          ? yield* input.context.fileDigests.digest(absolutePath)
          : yield* sha256Hex(yield* fileSystem.readFile(absolutePath))
      } else {
        inputFiles[relativePath] = "0".repeat(64)
      }
    }
    const exportEntries = packageExportEntries(
      sharedCanonicalJson(workspacePackage.packageJson),
    )
    const selectedExportKeys = input.exportKeys
      ? [...input.exportKeys]
      : Object.entries(exportEntries).flatMap(([key, value]) =>
          exportTargetPaths(value).some((target) =>
            normalizedInputs.includes(target),
          )
            ? [key]
            : [],
        )
    const selectedExports: Record<string, string> = {}
    for (const key of [...new Set(selectedExportKeys)].sort((left, right) =>
      compareCanonicalText(left, right),
    )) {
      selectedExports[key] = yield* sha256Hex(
        stableJson(exportEntries[key] ?? null),
      )
    }
    return { inputFiles, exportEntries: selectedExports }
  })
}

function createWorkspaceInputDescriptors(input: {
  readonly context: PluginPreparationReceiptContext
  readonly workspaceInputs: Readonly<Record<string, ReadonlyArray<string>>>
}) {
  return Effect.gen(function* () {
    const result: Record<
      string,
      {
        inputFiles: Record<string, string>
        exportEntries: Record<string, string>
      }
    > = {}
    for (const packageName of Object.keys(input.workspaceInputs).sort(
      (left, right) => compareCanonicalText(left, right),
    )) {
      result[packageName] = yield* workspaceInputDescriptor({
        context: input.context,
        packageName,
        inputPaths: input.workspaceInputs[packageName] ?? [],
      })
    }
    return result
  })
}

function refreshWorkspaceInputDescriptors(input: {
  readonly context: PluginPreparationReceiptContext
  readonly workspaceInputs: PluginPreparationReceipt["workspaceInputs"]
}) {
  return Effect.gen(function* () {
    const result: Record<
      string,
      {
        inputFiles: Record<string, string>
        exportEntries: Record<string, string>
      }
    > = {}
    for (const packageName of Object.keys(input.workspaceInputs).sort(
      (left, right) => compareCanonicalText(left, right),
    )) {
      const existing = input.workspaceInputs[packageName]
      if (!existing || !input.context.workspacePackages.has(packageName))
        continue
      result[packageName] = yield* workspaceInputDescriptor({
        context: input.context,
        packageName,
        inputPaths: Object.keys(existing.inputFiles),
        exportKeys: Object.keys(existing.exportEntries),
      })
    }
    return result
  })
}

function lockPackageName(key: string) {
  if (key.startsWith("@")) {
    const slash = key.indexOf("/")
    const version = slash === -1 ? -1 : key.indexOf("@", slash)
    return version === -1 ? key : key.slice(0, version)
  }
  const version = key.indexOf("@")
  return version === -1 ? key : key.slice(0, version)
}

function lockKeyPackageNames(key: string) {
  const segments = key.split("/")
  const names: Array<string> = []
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index] ?? ""
    const scoped = segment.startsWith("@") && index + 1 < segments.length
    names.push(scoped ? `${segment}/${segments[index + 1] ?? ""}` : segment)
    if (scoped) index += 1
  }
  return names
}

function nestedLockKey(input: {
  readonly packages: PreparationBoundaryRecord
  readonly under: ReadonlyArray<string>
  readonly packageName: string
}) {
  for (let depth = input.under.length; depth > 0; depth -= 1) {
    const candidate = [...input.under.slice(0, depth), input.packageName].join(
      "/",
    )
    if (Object.hasOwn(input.packages, candidate)) return candidate
  }
  return undefined
}

function dependencyNames(value: PreparationBoundaryValue) {
  const metadata = record(Array.isArray(value) ? value[2] : undefined)
  return RUNTIME_DEPENDENCY_SECTIONS.flatMap((section) =>
    Object.keys(stringRecord(metadata[section])),
  )
}

function dependencyLockFingerprint(input: {
  readonly context: PluginPreparationReceiptContext
  readonly externalDependencies: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    if (input.context.metrics) {
      input.context.metrics.lockClosureRequests += 1
    }
    const cacheKey = stableJson([...input.externalDependencies].sort())
    const cached = input.context.dependencyLockFingerprintCache?.get(cacheKey)
    if (cached) return cached
    if (input.context.metrics) {
      input.context.metrics.lockClosureCalculations += 1
    }
    const packages = record(input.context.lockfile.packages)
    const pending: Array<{
      readonly packageName: string
      readonly under: ReadonlyArray<string>
    }> = input.externalDependencies.map((packageName) => ({
      packageName,
      under: [],
    }))
    const selected: Record<string, PreparationBoundaryValue> = {}
    while (pending.length > 0) {
      const next = pending.shift()
      if (!next) continue
      const nested = nestedLockKey({ packages, ...next })
      const entries =
        nested === undefined
          ? (input.context.lockPackagesByName?.get(next.packageName) ??
            Object.entries(packages).filter(
              ([key]) => lockPackageName(key) === next.packageName,
            ))
          : [[nested, packages[nested]] as const]
      for (const [key, value] of entries) {
        if (Object.hasOwn(selected, key)) continue
        selected[key] = value
        const under = lockKeyPackageNames(key)
        for (const packageName of dependencyNames(value))
          pending.push({ packageName, under })
      }
    }
    const fingerprint = yield* sha256Hex(
      stableJson({
        lockfileVersion: input.context.lockfile.lockfileVersion ?? null,
        packages: selected,
      }),
    )
    input.context.dependencyLockFingerprintCache?.set(cacheKey, fingerprint)
    return fingerprint
  })
}

function toolchainFingerprint() {
  const runtime = bunRuntime()
  return sha256Hex(
    stableJson({
      bunVersion: runtime.version,
      conditions: PREPARATION_CONDITIONS,
      platform: process.platform,
      architecture: process.arch,
    }),
  )
}

function computeReceipt(input: {
  readonly packageRoot: string
  readonly workspaceInputs: PluginPreparationReceipt["workspaceInputs"]
  readonly externalDependencies: ReadonlyArray<string>
  readonly context: PluginPreparationReceiptContext
}) {
  return Effect.gen(function* () {
    const pluginSourceFingerprint = yield* fingerprintPreparationSourceRoot({
      packageRoot: input.packageRoot,
      fileDigests: input.context.fileDigests,
    })
    const externalDependencies = [...input.externalDependencies].sort(
      (left, right) => compareCanonicalText(left, right),
    )
    const receiptWithoutFingerprint: Omit<
      PluginPreparationReceipt,
      "fingerprint"
    > = {
      schemaVersion: 2 as const,
      preparationAbiVersion: PREPARATION_ABI_VERSION,
      conditions: PREPARATION_CONDITIONS,
      pluginSourceFingerprint,
      authoringCompilerFingerprint: input.context.authoringCompilerFingerprint,
      workspaceInputs: input.workspaceInputs,
      externalDependencies,
      dependencyLockFingerprint: yield* dependencyLockFingerprint({
        context: input.context,
        externalDependencies,
      }),
      toolchainFingerprint: input.context.toolchainFingerprint,
    }
    return {
      ...receiptWithoutFingerprint,
      fingerprint: yield* sha256Hex(stableJson(receiptWithoutFingerprint)),
    } satisfies PluginPreparationReceipt
  })
}

export function createPluginPreparationReceipt(input: {
  readonly packageRoot: string
  readonly bundlerInputPaths: ReadonlySet<string>
  readonly context: PluginPreparationReceiptContext
}) {
  const dependencies = preparationDependenciesFromBundlerInputs(input)
  return Effect.gen(function* () {
    const workspaceInputs = yield* createWorkspaceInputDescriptors({
      context: input.context,
      workspaceInputs: dependencies.workspaceInputs,
    })
    return yield* computeReceipt({
      packageRoot: input.packageRoot,
      context: input.context,
      workspaceInputs,
      externalDependencies: dependencies.externalDependencies,
    })
  })
}

export function refreshPluginPreparationReceipt(input: {
  readonly packageRoot: string
  readonly receipt: PluginPreparationReceipt
  readonly context: PluginPreparationReceiptContext
}) {
  return Effect.gen(function* () {
    const workspaceInputs = yield* refreshWorkspaceInputDescriptors({
      context: input.context,
      workspaceInputs: input.receipt.workspaceInputs,
    })
    return yield* computeReceipt({
      packageRoot: input.packageRoot,
      context: input.context,
      workspaceInputs,
      externalDependencies: input.receipt.externalDependencies,
    })
  })
}

function pluginPreparationReceiptCachePath(input: {
  readonly packageRoot: string
  readonly context: Pick<PluginPreparationReceiptContext, "workspaceRoot">
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const relativePath = path
      .relative(input.context.workspaceRoot, input.packageRoot)
      .replace(/\\/gu, "/")
    if (
      !relativePath ||
      relativePath === "." ||
      relativePath.startsWith("../") ||
      path.isAbsolute(relativePath)
    ) {
      return yield* Effect.fail(
        new Error(
          `Plugin preparation receipt root ${input.packageRoot} is outside the workspace.`,
        ),
      )
    }
    return path.join(
      input.context.workspaceRoot,
      ".cache",
      "outer",
      "plugin-preparation-receipts",
      `${relativePath}.json`,
    )
  })
}

export function readPluginPreparationReceipt(input: {
  readonly packageRoot: string
  readonly context: Pick<PluginPreparationReceiptContext, "workspaceRoot">
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const receiptPath = yield* pluginPreparationReceiptCachePath(input)
    if (!(yield* fileSystem.exists(receiptPath))) return undefined
    const source = yield* fileSystem.readFileString(receiptPath)
    const value = yield* Effect.match(
      Schema.decodeUnknownEffect(
        Schema.fromJsonString(PreparationBoundaryValueSchema),
      )(source),
      { onFailure: () => undefined, onSuccess: (decoded) => decoded },
    )
    return Schema.is(PluginPreparationReceiptSchema)(value) ? value : undefined
  })
}

export function writePluginPreparationReceipt(input: {
  readonly packageRoot: string
  readonly receipt: PluginPreparationReceipt
  readonly context: PluginPreparationReceiptContext
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const receiptPath = yield* pluginPreparationReceiptCachePath(input)
    yield* fileSystem.makeDirectory(path.dirname(receiptPath), {
      recursive: true,
    })
    const stagingPath = `${receiptPath}.staging-${globalThis.crypto.randomUUID()}`
    yield* fileSystem.writeFileString(
      stagingPath,
      sharedCanonicalJson(input.receipt),
    )
    yield* fileSystem.rename(stagingPath, receiptPath)
  })
}
