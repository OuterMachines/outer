#!/usr/bin/env bun
import {
  PluginBuildAssets,
  PluginPrepareDefinitionSchema,
} from "@outer/authoring/prepare-assets"
import {
  PluginPrivateNetworkSchema,
  type PluginPrivateNetwork,
} from "@outer/gate/contracts/private-network"
import {
  NetworkOptionIdSchema,
  PluginNetworkOptionSchema,
  type PluginNetworkOption,
} from "@outer/gate/contracts/network-option"
import {
  decodePluginRequirements,
  type PluginRequirements,
} from "@outer/gate/contracts/plugin-dependencies"
import {
  PluginHostDeclarationsSchema,
  type PluginHostDeclarations,
} from "@outer/gate/contracts/plugin-host-declarations"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  makeHostProcessEnvironment,
  projectHostProcessEnvironment,
} from "@outer/process-environment/host"
import { preparePluginOutput } from "#outer-authoring-scripts/plugin-preparation-output"
import {
  normalizePreparedSourceMap,
  preparedSourceMapPath,
} from "#outer-authoring-scripts/prepared-source-map"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { OUTER_PLUGIN_API_VERSION } from "#outer-authoring/plugin-api-version"
import { builtinModules } from "node:module"
import { prepareSidecarPayloads } from "#outer-authoring-scripts/prepare-sidecar-payloads"
import computerPath from "node:path"
import { pathToFileURL } from "node:url"
import {
  PLUGIN_API_NAME,
  PluginProviderCapabilityTypeSchema,
} from "@outer/gate/contracts"
import {
  PluginVmSetupManifestSchema,
  type PluginVmSetupManifest,
} from "@outer/gate/contracts/vm-setup"
import { SAVED_PROGRAMS_DIRECTORY } from "@outer/gate/contracts/task-execution"
import { pluginToolRefusal } from "#outer-authoring/plugin-tool-refusal"
import {
  type PluginComputerSetup,
  PluginComputerSetupSchema,
} from "@outer/gate/contracts/computer-setup"
import { vmSetupManifestArtifactIssue } from "@outer/services/place"
import {
  RuntimeAssetManifestSchema,
  RUNTIME_ASSETS_SCHEMA_VERSION,
} from "@outer/services/runtime-executable"
import {
  ComposerProtocol,
  EvidenceSearchProtocol,
  ExecutionSurfaceProtocol,
  findProtocol,
  ImageProtocol,
  ModelGraphProviderProtocol,
  ProcessorProtocol,
  ProtocolRefSchema,
  protocolVersionRangeFor,
  protocolVersionSatisfiesRange,
  resolveProtocol,
  ToolProtocol,
  ToolUiRendererProtocol,
  TranscriptionProtocol,
  WorkspaceProviderProtocol,
} from "@outer/services/protocols"
import {
  type RuntimePackProvision,
  validateRuntimePackProvisionSet,
} from "@outer/services/runtime-executable"
import {
  type PreparedTriggerSurfaceContribution,
  prepareTriggerSurfaceContribution,
} from "@outer/services/trigger"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, Option, Predicate, Result, Schema } from "effect"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import * as PlatformError from "effect/PlatformError"
import {
  assertBundledArtifactHasNoAbsoluteRoots,
  normalizeBundlerModulePathLiterals,
  normalizeBundlerDynamicModuleLookups,
} from "../src/bundler-path-boundary.js"
import {
  isDeclarativeBundleSource,
  prepareDeclarativeBundle,
} from "../src/declarative-bundle.js"
import { parseDeclarativeSkillFrontmatter } from "../src/declarative-bundle-schema.js"
import { type OuterPluginDefinition, isPluginDefinition } from "../src/index.js"
import {
  PRESENTATION_HOST_BUNDLE_ENTRY,
  PresentationContributionDefinitionSchema,
  preparePresentationContribution,
  presentationCellBundleEntry,
  validatePreparedPresentationContributionSet,
} from "@outer/authoring/presentation-contribution"
import { presentationContentAddress } from "@outer/services/presentation"
import { HarnessToolCapabilityManifestSchema } from "@outer/services/processor"
import { SetupPermissionsDeclarationSchema } from "@outer/gate/contracts/processor-setup"
import { PlaceTargetSchema } from "@outer/gate/contracts/place"
import {
  ManagedMcpToolDescriptorSchema,
  ServiceExecutionPolicySchema,
} from "@outer/gate/contracts/space-resources"
import { pluginRuntimeEntrypointSource } from "../src/plugin-runtime-entrypoint-source.js"
import {
  inventoryPreparedSkillDirectory,
  prepareSkillEntry,
} from "../src/prepared-skill.js"
import {
  createPluginPreparationReceipt,
  pluginArtifactPackageManifest,
  createPluginPreparationReceiptContext,
  type PluginPreparationReceiptContext,
} from "./preparation-receipt.js"
import {
  findWorkspaceRoot,
  type NormalizedDependencyMetadata,
} from "./prepare-local-dependencies.js"
import * as NodeCrypto from "@outer/utils/node-crypto"
import * as NodeServices from "@outer/utils/node-services"

const PackageDependenciesSchema = Schema.optional(
  Schema.Record(Schema.String, Schema.String),
)
const PackageManifestSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  exports: Schema.optional(Schema.Json),
  dependencies: PackageDependenciesSchema,
  devDependencies: PackageDependenciesSchema,
  optionalDependencies: PackageDependenciesSchema,
  peerDependencies: PackageDependenciesSchema,
})
type PackageManifest = typeof PackageManifestSchema.Type
const isPackageManifest = Schema.is(PackageManifestSchema)

type PreparationValue = Schema.Json | symbol | bigint | undefined
type PreparationRecord = Record<string, Schema.Json>
const PreparationInputSchema = Schema.Unknown
type PreparationInput = Schema.Schema.Type<typeof PreparationInputSchema>

function preparationText(value: Schema.Json | undefined): string {
  if (Predicate.isString(value)) return value
  if (
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value) ||
    value === null ||
    value === undefined
  )
    return String(value)
  return JSON.stringify(value)
}

function includeWhen<T extends object>(
  condition: boolean,
  properties: T,
): Partial<T> {
  return condition ? properties : {}
}

const NAMED_PLUGIN_IMAGE = /^[a-z][a-z0-9-]*$/u

function isContainedRelativePath(path: Path, root: string, candidate: string) {
  const relative = path.relative(root, candidate)
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

function resolveContainedPath(input: {
  readonly root: string
  readonly relativePath: string
  readonly label: string
  readonly requireExists?: boolean
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const canonicalRoot = yield* fileSystem.realPath(input.root)
    const candidate = path.resolve(canonicalRoot, input.relativePath)
    if (!isContainedRelativePath(path, canonicalRoot, candidate)) {
      return yield* Effect.fail(
        new Error(
          `${input.label} (${input.relativePath}) escapes its package root.`,
        ),
      )
    }
    if (yield* fileSystem.exists(candidate)) {
      const canonicalCandidate = yield* fileSystem.realPath(candidate)
      if (!isContainedRelativePath(path, canonicalRoot, canonicalCandidate)) {
        return yield* Effect.fail(
          new Error(
            `${input.label} (${input.relativePath}) resolves outside its package root.`,
          ),
        )
      }
      return canonicalCandidate
    }
    if (input.requireExists) {
      return yield* Effect.fail(
        new Error(`${input.label} (${input.relativePath}) does not exist.`),
      )
    }
    return candidate
  })
}

function requireDeclaredImageFile(input: {
  packageRoot: string
  pluginId: string
  image: string | null | undefined
}) {
  return Effect.gen(function* () {
    const { image } = input
    if (
      !Predicate.isString(image) ||
      NAMED_PLUGIN_IMAGE.test(image) ||
      image.startsWith("https://") ||
      image.startsWith("data:")
    )
      return yield* Effect.void
    yield* resolveContainedPath({
      root: input.packageRoot,
      relativePath: image,
      label: `Plugin ${input.pluginId} image`,
      requireExists: true,
    })
    return yield* Effect.void
  })
}

function isPreparationRecord<A>(value: A): value is A & PreparationRecord {
  return Predicate.isObject(value) && !Array.isArray(value)
}

type PreparedRuntimePackPackageVersionLock = {
  readonly packId: string
  readonly packageName: string
  readonly resolvedVersion: string
}

export function preparePluginVmSetup(input: {
  readonly plugin: Pick<OuterPluginDefinition, "id" | "vmSetup">
  readonly provisions: Parameters<
    typeof vmSetupManifestArtifactIssue
  >[0]["provisions"]
}) {
  return Effect.gen(function* () {
    if (input.plugin.vmSetup === undefined) return undefined
    const vmSetup = yield* Schema.decodeUnknownEffect(
      PluginVmSetupManifestSchema,
      { onExcessProperty: "error" },
    )(input.plugin.vmSetup).pipe(
      Effect.mapError(
        (cause) =>
          new Error(
            `Plugin ${input.plugin.id} VM setup sections are invalid.`,
            {
              cause,
            },
          ),
      ),
    )
    const issue = vmSetupManifestArtifactIssue({
      vmSetup,
      provisions: input.provisions,
    })
    if (issue !== undefined)
      return yield* Effect.fail(
        new Error(`Plugin ${input.plugin.id}: ${issue}`),
      )
    const sections = vmSetup.sections ?? []
    const bootSections = vmSetup.bootSections ?? []
    if (sections.length === 0 && bootSections.length === 0) return undefined
    if (bootSections.length === 0)
      return { sections } satisfies PluginVmSetupManifest
    if (sections.length === 0)
      return { bootSections } satisfies PluginVmSetupManifest
    return { sections, bootSections } satisfies PluginVmSetupManifest
  })
}

export function preparePluginComputerSetup(
  plugin: Pick<OuterPluginDefinition, "id" | "computerSetup">,
) {
  if (plugin.computerSetup === undefined) return Effect.succeed(undefined)
  const {
    check: _check,
    run: _run,
    progress: _progress,
    remove: _remove,
    ...declared
  } = plugin.computerSetup
  return Schema.decodeUnknownEffect(PluginComputerSetupSchema, {
    onExcessProperty: "error",
  })(declared).pipe(
    Effect.mapError(
      (cause) =>
        new Error(`Plugin ${plugin.id} computer setup is invalid.`, { cause }),
    ),
  )
}

function prepareRuntimePackPackageVersionLocks(input: {
  readonly plugin: OuterPluginDefinition
  readonly provisions: ReadonlyArray<RuntimePackProvision>
  readonly packageManifest: PackageManifest
  readonly context: PluginPreparationReceiptContext
}) {
  return Effect.gen(function* () {
    const locks = input.plugin.runtimePackPackageVersionLocks ?? []
    const provisions = new Map(
      input.provisions.map((provision) => [provision.packId, provision]),
    )
    const seen = new Set<string>()
    const prepared: PreparedRuntimePackPackageVersionLock[] = []
    for (const lock of locks) {
      const key = `${lock.packId}\0${lock.packageName}`
      if (!lock.packId.trim() || !lock.packageName.trim() || seen.has(key)) {
        return yield* Effect.fail(
          new Error(
            "Plugin runtime-pack package version locks must be unique and non-empty.",
          ),
        )
      }
      seen.add(key)
      const provision = provisions.get(lock.packId)
      if (!provision) {
        return yield* Effect.fail(
          new Error(
            `Plugin runtime-pack package lock ${lock.packId}:${lock.packageName} has no owned provision.`,
          ),
        )
      }
      const declared = [
        input.packageManifest.dependencies,
        input.packageManifest.devDependencies,
        input.packageManifest.optionalDependencies,
        input.packageManifest.peerDependencies,
      ].flatMap((section) => {
        const specifier = section?.[lock.packageName]
        return Predicate.isString(specifier) ? [specifier] : []
      })
      const resolver = input.context.dependencyResolver
      const normalized = declared.map((specifier) =>
        resolver
          ? resolver.resolveCatalogSpecifier(lock.packageName, specifier)
          : specifier,
      )
      if (normalized.length !== 1 || normalized[0] !== provision.version) {
        return yield* Effect.fail(
          new Error(
            `Plugin runtime-pack provision ${lock.packId}@${provision.version} must exactly match declared package ${lock.packageName}.`,
          ),
        )
      }
      const locked =
        input.context.lockPackagesByName?.get(lock.packageName) ?? []
      if (
        !locked.some(
          ([, lockValue]) =>
            Array.isArray(lockValue) &&
            lockValue[0] === `${lock.packageName}@${provision.version}`,
        )
      ) {
        return yield* Effect.fail(
          new Error(
            `Plugin runtime-pack provision ${lock.packId}@${provision.version} is absent from the resolved ${lock.packageName} lock.`,
          ),
        )
      }
      prepared.push({
        packId: lock.packId,
        packageName: lock.packageName,
        resolvedVersion: provision.version,
      })
    }
    return prepared.sort((left, right) =>
      `${left.packId}\0${left.packageName}`.localeCompare(
        `${right.packId}\0${right.packageName}`,
      ),
    )
  })
}

export type PluginPreparationBuildContext = {
  protocolArtifact?: {
    readonly bytes: Uint8Array
    readonly sourceMap: string
    readonly inputPaths: ReadonlyArray<string>
  }
}

export function createPluginPreparationBuildContext(): PluginPreparationBuildContext {
  return {}
}

const TOOL_UI_HOST_EXTERNALS = [
  "react",
  "react/*",
  "@outer/plugin-ui",
  "@outer/plugin-ui/*",
]

const TOOL_UI_FORBIDDEN_BUNDLED_DEPENDENCIES = [
  {
    dependency: "shiki",
    marker: "node_modules/.bun/shiki@",
    replacement: "@outer/plugin-ui/highlight",
  },
  {
    dependency: "@shikijs",
    marker: "node_modules/.bun/@shikijs+",
    replacement: "@outer/plugin-ui/highlight",
  },
  {
    dependency: "react-dom",
    marker: "node_modules/.bun/react-dom@",
    replacement: "host React runtime",
  },
]

const decodeProtocolRef = Schema.decodeUnknownSync(ProtocolRefSchema)

const PROTOCOL_REF_BY_PROVIDE_TYPE = new Map([
  ["processor", ProcessorProtocol.ref],
  ["workspace_provider", WorkspaceProviderProtocol.ref],
  ["execution_surface", ExecutionSurfaceProtocol.ref],
  ["evidence_search_provider", EvidenceSearchProtocol.ref],
  ["model_graph_provider", ModelGraphProviderProtocol.ref],
  ["tool", ToolProtocol.ref],
  ["tool_ui", ToolUiRendererProtocol.ref],
  ["transcription_service", TranscriptionProtocol.ref],
  ["image_service", ImageProtocol.ref],
  ["composer_source", ComposerProtocol.ref],
] as const)

type PluginManifest = PluginHostDeclarations &
  PluginRequirements & {
    schemaVersion: 4
    id: string
    displayName: string
    description: string
    version?: string
    image?: string
    engine: { outer: string }
    protocol: {
      name: typeof PLUGIN_API_NAME
      version: typeof OUTER_PLUGIN_API_VERSION
    }
    entrypoint: string
    permissions: string[]
    assets?: Record<string, string>
    runtimePacks?: Array<{
      packId: string
      versionRange: string
      entrypoint: string
      environment?: {
        names?: ReadonlyArray<string>
        fixed?: Readonly<Record<string, string>>
      }
    }>
    runtimePackProvisions?: ReadonlyArray<RuntimePackProvision>
    runtimePackPackageVersionLocks?: ReadonlyArray<PreparedRuntimePackPackageVersionLock>
    vmSetup?: PluginVmSetupManifest
    computerSetup?: PluginComputerSetup
    privateNetwork?: PluginPrivateNetwork
    networkOption?: PluginNetworkOption
    sidecars?: PreparationValue[]
  }

type PluginContributionsManifest = {
  schemaVersion: 4
  pluginId: string
  activationEvents: string[]
  contributes: PreparationRecord
}

type PluginIntegrityManifest = {
  schemaVersion: 2
  algorithm: "sha256"
  artifactFingerprint: string
  files: Record<string, { sha256: string; bytes: number }>
  totalBytes: number
  manifestHash: string
  contributionsHash: string
  triggerSurface?: PreparedTriggerSurfaceContribution
  signature: null
  publisher: null
  build?: PreparationRecord
}

type DeclarativePluginProviders = PreparationRecord[]

type PreparePluginPlatform = EffectFileSystem | EffectPath

const GENERATED_SERVICE_HELPERS_MODULE = "dist/service-helpers.mjs"
const GENERATED_SERVICE_HELPERS_SOURCE_MODULE = "src/space-services.ts"
const GENERATED_SERVICE_HELPERS_EXPORT = "./space-services"
const GENERATED_SERVICE_HELPERS_HEADER =
  "/* @generated by @outer/authoring prepare-plugin. Do not edit directly. */"
const GENERATED_SERVICE_HELPERS_LINE_WIDTH = 80
const HOST_PLUGIN_MODULE = PRESENTATION_HOST_BUNDLE_ENTRY
const SANDBOX_PLUGIN_MODULE = "dist/plugin.sandbox.mjs"

function packageExportPathTarget(relativePath: string) {
  return relativePath.startsWith("./") ? relativePath : `./${relativePath}`
}

interface BunBuildLog {
  readonly message: string
  toString(): string
}

type BunBuildResult = {
  success: boolean
  logs?: ReadonlyArray<BunBuildLog>
  metafile?: {
    inputs: PreparationRecord
  }
  outputs?: Array<{
    arrayBuffer: () => Promise<ArrayBuffer>
    kind?: string
    path?: string
  }>
}

type BunBuildPluginBuilder = {
  onResolve: (
    options: { filter: RegExp },
    callback: (args: {
      path: string
      importer: string
    }) => undefined | { path: string; external?: true },
  ) => void
  onLoad: (
    options: { filter: RegExp },
    callback: (args: {
      path: string
    }) => undefined | { contents: string; loader: "js" },
  ) => void
}

type BunRuntime = {
  build: (input: {
    entrypoints: string[]
    outdir: string
    naming: { entry: string; asset: string }
    target: "bun" | "browser"
    format: "esm"
    external: string[]
    conditions?: string[]
    define?: Record<string, string>
    plugins?: ReadonlyArray<{
      name: string
      setup: (builder: BunBuildPluginBuilder) => void
    }>
    write?: boolean
    metafile?: boolean
    sourcemap?: "external"
    minify?: { readonly whitespace: boolean }
  }) => Promise<BunBuildResult>
  resolveSync: (specifier: string, from: string) => string
  Transpiler: new (options: { loader: "js" }) => {
    scanImports: (source: string) => ReadonlyArray<{
      kind: string
      path: string
    }>
  }
  spawnSync: (input: {
    cmd: string[]
    cwd: string
    stdout: "pipe"
    stderr: "pipe"
  }) => {
    exitCode: number
    stdout: Uint8Array
    stderr: Uint8Array
  }
}

function isBunRuntime(value: PreparationInput): value is BunRuntime {
  return (
    Predicate.hasProperty(value, "build") &&
    Predicate.isFunction(value.build) &&
    Predicate.hasProperty(value, "resolveSync") &&
    Predicate.isFunction(value.resolveSync) &&
    Predicate.hasProperty(value, "Transpiler") &&
    Predicate.isFunction(value.Transpiler) &&
    Predicate.hasProperty(value, "spawnSync") &&
    Predicate.isFunction(value.spawnSync)
  )
}

const globalBun = Predicate.hasProperty(globalThis, "Bun")
  ? globalThis.Bun
  : undefined
const bunRuntime: BunRuntime | undefined = isBunRuntime(globalBun)
  ? globalBun
  : undefined
const textEncoder = new TextEncoder()

function toError(cause: unknown): Error {
  return Predicate.isError(cause) ? cause : new Error(String(cause))
}

function readJsonFile(filePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const source = yield* fileSystem.readFileString(filePath)
    return yield* Effect.try({
      try: (): PreparationInput => JSON.parse(source),
      catch: toError,
    })
  })
}

function stripRuntimeValues(value: PreparationInput): Schema.Json | undefined {
  if (value === null) return null
  if (Predicate.isString(value) || Predicate.isNumber(value)) return value
  if (Predicate.isBoolean(value)) return value
  if (Array.isArray(value)) {
    return value
      .map((item) => stripRuntimeValues(item))
      .filter((item) => item !== undefined)
  }
  if (!Predicate.isObject(value)) return undefined

  const entries = Object.entries(value).flatMap(([key, item]) => {
    if (Predicate.isFunction(item) || Predicate.isSymbol(item)) return []
    const stripped = stripRuntimeValues(item)
    return stripped === undefined ? [] : [[key, stripped] as const]
  })
  return Object.fromEntries(entries)
}

function record(value: PreparationInput): PreparationRecord {
  const stripped = stripRuntimeValues(value)
  return stripped && Predicate.isObject(stripped) && !Array.isArray(stripped)
    ? stripped
    : {}
}

function configResolvingProviders(definition: unknown): ReadonlySet<string> {
  const providers =
    Predicate.hasProperty(definition, "providers") &&
    Array.isArray(definition.providers)
      ? definition.providers
      : []
  return new Set(
    providers.flatMap((provider: unknown) => {
      if (
        !Predicate.hasProperty(provider, "resolveConfig") ||
        !Predicate.isFunction(provider.resolveConfig)
      )
        return []
      const providerId = Predicate.hasProperty(provider, "providerId")
        ? provider.providerId
        : Predicate.hasProperty(provider, "id")
          ? provider.id
          : undefined
      return Predicate.isString(providerId) ? [providerId] : []
    }),
  )
}

function nonEmptyArray<T>(items: T[]): T[] | undefined {
  return items.length ? items : undefined
}

function artifactOutputRoot(path: EffectPath, packageRoot: string): string {
  return path.join(packageRoot, "dist")
}

function packageRelative(
  path: EffectPath,
  packageRoot: string,
  filePath: string,
): string {
  return path.relative(packageRoot, filePath).replace(/\\/g, "/")
}

function artifactRelativePath(input: {
  path: EffectPath
  descriptorPath: string
  artifactPath: string
  packageRoot: string
}) {
  return packageRelative(input.path, input.packageRoot, input.artifactPath)
}

function fileUrlFromPath(filePath: string): string {
  return pathToFileURL(filePath).href
}

function hexFromBytes(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}

function sha256Hex(parts: ReadonlyArray<string | Uint8Array>) {
  return Effect.promise(async () => {
    const encoded = parts.map((part) =>
      typeof part === "string" ? textEncoder.encode(part) : part,
    )
    const length = encoded.reduce((total, part) => total + part.byteLength, 0)
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const part of encoded) {
      bytes.set(part, offset)
      offset += part.byteLength
    }
    return hexFromBytes(await globalThis.crypto.subtle.digest("SHA-256", bytes))
  })
}

function jsonSource(value: PreparationInput): string {
  return canonicalJson(stripRuntimeValues(value))
}

function writeFileStringAtomically(filePath: string, source: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const stagingPath = `${filePath}.staging-${globalThis.crypto.randomUUID()}`
    yield* fileSystem.writeFileString(stagingPath, source)
    yield* fileSystem.rename(stagingPath, filePath)
  })
}

function formatPreparedManifestSources(packageRoot: string) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const workspaceRoot = yield* findWorkspaceRoot(packageRoot)
      const runtime = bunRuntime
      if (!runtime) {
        return yield* Effect.fail(
          new Error("prepare-plugin must be run with Bun."),
        )
      }
      const candidates = [
        "package.json",
        "plugin.json",
        "contributions.json",
        "bundle.json",
        GENERATED_SERVICE_HELPERS_SOURCE_MODULE,
      ]
      const stagingRoot = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "outer-plugin-format-",
      })
      const files: Array<{
        readonly sourcePath: string
        readonly stagingPath: string
      }> = []
      for (const candidate of candidates) {
        const sourcePath = path.join(packageRoot, candidate)
        if (!(yield* fileSystem.exists(sourcePath))) continue
        if (candidate.endsWith(".json")) {
          const source = yield* fileSystem.readFileString(sourcePath)
          const formatted = yield* Effect.try({
            try: () =>
              candidate === "package.json"
                ? `${JSON.stringify(JSON.parse(source), null, 2)}\n`
                : canonicalJson(JSON.parse(source)),
            catch: (cause) =>
              new Error(
                `Prepared plugin JSON ${candidate} could not be normalized.`,
                { cause },
              ),
          })
          if (formatted !== source) {
            yield* writeFileStringAtomically(sourcePath, formatted)
          }
          continue
        }
        const stagingPath = path.join(stagingRoot, candidate)
        yield* fileSystem.makeDirectory(path.dirname(stagingPath), {
          recursive: true,
        })
        yield* fileSystem.copyFile(sourcePath, stagingPath)
        files.push({ sourcePath, stagingPath })
      }
      if (files.length === 0) return yield* Effect.void
      const oxfmtPath = path.join(workspaceRoot, "node_modules/.bin/oxfmt")
      const result = yield* Effect.sync(() =>
        runtime.spawnSync({
          cmd: [
            "bun",
            oxfmtPath,
            "--config",
            path.join(workspaceRoot, ".oxfmtrc.json"),
            ...files.map((file) => file.stagingPath),
          ],
          cwd: workspaceRoot,
          stdout: "pipe",
          stderr: "pipe",
        }),
      )
      if (result.exitCode !== 0) {
        const diagnostic = new TextDecoder().decode(result.stderr).trim()
        return yield* Effect.fail(
          new Error(
            `Prepared plugin manifest formatting failed for ${packageRoot}: ${diagnostic || `exit ${result.exitCode}`}`,
          ),
        )
      }
      for (const file of files) {
        const formatted = yield* fileSystem.readFileString(file.stagingPath)
        const current = yield* fileSystem.readFileString(file.sourcePath)
        if (formatted !== current) {
          yield* writeFileStringAtomically(file.sourcePath, formatted)
        }
      }
      return yield* Effect.void
    }),
  )
}

function artifactIdSegment(value: string): string {
  return (
    value
      .trim()
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "artifact"
  )
}

function stringField(record: PreparationRecord, key: string) {
  const value = record[key]
  return Predicate.isString(value) && value.trim() ? value.trim() : null
}

function validIdentifier(value: string) {
  return /^[$A-Z_a-z][$\w]*$/.test(value)
}

function helperExportNameFor(value: string) {
  const trimmed = value.trim()
  if (validIdentifier(trimmed)) return trimmed
  const words = value
    .trim()
    .split(/[^A-Za-z0-9]+/g)
    .filter(Boolean)
  const base =
    words.length > 0
      ? words
          .map((word, index) => {
            const lower = word.toLowerCase()
            return index === 0
              ? lower
              : `${lower.slice(0, 1).toUpperCase()}${lower.slice(1)}`
          })
          .join("")
      : "service"
  const identifier = /^[0-9]/.test(base) ? `service${base}` : base
  return validIdentifier(identifier) ? identifier : "service"
}

type SpaceImportHelperBinding = {
  readonly serviceIndex: number
  readonly module: string
  readonly exportName: string
  readonly specifier?: string
  readonly generated: boolean
  readonly topLevel: boolean
  readonly facet: PreparationRecord
}

function providerSpaceImportConfigs(service: PreparationRecord) {
  const value = service.spaceImport
  if (value === false || value === undefined) return []
  if (Array.isArray(value)) {
    return value.flatMap((entry) => (isPreparationRecord(entry) ? [entry] : []))
  }
  return isPreparationRecord(value) ? [value] : [{}]
}

function providerSpaceImportBindings(
  services: DeclarativePluginProviders,
): ReadonlyArray<SpaceImportHelperBinding> {
  const usedNames = new Set<string>()
  return services.flatMap((service, serviceIndex) => {
    const configs = providerSpaceImportConfigs(service)
    if (configs.length === 0) return []
    const providerId =
      stringField(service, "providerId") ||
      stringField(service, "id") ||
      `provider-${serviceIndex + 1}`
    return configs.map((config, configIndex) => {
      const preferredExportName =
        stringField(config, "exportName") ||
        stringField(service, "exportName") ||
        helperExportNameFor(providerId)
      let exportName = preferredExportName
      let suffix = 2
      while (usedNames.has(exportName)) {
        exportName = `${preferredExportName}${suffix}`
        suffix += 1
      }
      usedNames.add(exportName)
      const module =
        stringField(config, "module") ||
        stringField(service, "module") ||
        GENERATED_SERVICE_HELPERS_MODULE
      const specifier =
        stringField(config, "specifier") ||
        stringField(service, "specifier") ||
        undefined
      const facet = { ...config }
      delete facet.generated
      delete facet.specifier
      delete facet.module
      delete facet.exportName
      return {
        serviceIndex,
        module,
        exportName,
        ...includeWhen(Predicate.isString(specifier), { specifier }),
        generated: config.generated !== false,
        topLevel:
          configIndex === 0 &&
          configs.length === 1 &&
          config.sourceOnly !== true,
        facet,
      }
    })
  })
}

function spaceImportBindingsFor(
  bindings: ReadonlyArray<SpaceImportHelperBinding>,
  serviceIndex: number,
) {
  return bindings.filter((binding) => binding.serviceIndex === serviceIndex)
}

function managedAppCompiledEntry(appId: string): string {
  return `dist/apps/${artifactIdSegment(appId)}.mjs`
}

function managedMcpCompiledEntry(serverId: string, entry: string): string {
  return `dist/mcp/${artifactIdSegment(serverId)}/${artifactIdSegment(entry.replace(/\.[^./]+$/u, ""))}.mjs`
}

const ManagedMcpServerAuthoredTargetsSchema = Schema.Record(
  PlaceTargetSchema,
  Schema.optional(Schema.Struct({ entry: Schema.NonEmptyString })),
)

function managedMcpServerTargetEntries(provide: PreparationRecord) {
  if (provide.targets === undefined) return []
  const decoded = Schema.decodeUnknownResult(
    ManagedMcpServerAuthoredTargetsSchema,
    { onExcessProperty: "error" },
  )(provide.targets)
  if (Result.isFailure(decoded))
    throw new Error(
      `MCP server "${preparationText(provide.serverId)}" names a target this Outer does not know, or a target without its entry.`,
      { cause: decoded.failure },
    )
  return Object.entries(decoded.success).flatMap(([target, value]) =>
    value === undefined ? [] : [{ target, entry: value.entry.trim() }],
  )
}

function validateManagedMcpServerTools(provide: PreparationRecord) {
  if (provide.tools === undefined || provide.transport === "in_gateway") return
  const decoded = Schema.decodeUnknownResult(
    Schema.Array(ManagedMcpToolDescriptorSchema),
    { onExcessProperty: "error" },
  )(provide.tools)
  if (Result.isFailure(decoded))
    throw new Error(
      `MCP server "${preparationText(provide.serverId)}" declares tools that are not MCP tool definitions.`,
      { cause: decoded.failure },
    )
  for (const tool of decoded.success) {
    const policy = tool.execution
    if (!policy) continue
    if (
      ((policy.mode === "hosted" || policy.mode === "current") &&
        ((policy.mode === "hosted") !== (provide.runs === "gateway") ||
          provide.transport !== "stdio" ||
          provide.handles ||
          provide.appPlace)) ||
      (policy.mode === "pinned" &&
        ((provide.handles && provide.appPlace) ||
          (!provide.handles &&
            !provide.appPlace &&
            (provide.transport !== "stdio" ||
              !Array.isArray(provide.needs) ||
              provide.needs.length === 0)))) ||
      (policy.mode === "distributed" &&
        (provide.transport !== "stdio" ||
          provide.handles ||
          provide.appPlace ||
          provide.serves ||
          !provide.targets ||
          provide.runsIn ||
          (Array.isArray(provide.needs) && provide.needs.length > 0) ||
          provide.screenLook ||
          provide.passwords ||
          provide.toolsFrom ||
          tool.web))
    )
      throw new Error(
        `MCP tool ${tool.name} cannot use its declared execution mode with this server.`,
      )
  }
}

function managedAppIdFromRecord(record: PreparationRecord): string {
  return preparationText(record.appId ?? record.serverId ?? record.id ?? "")
}

function managedMcpServerIdFromRecord(record: PreparationRecord): string {
  return preparationText(record.serverId ?? record.id ?? "")
}

function providerManagedAppCapabilities(
  providers: ReadonlyArray<PreparationRecord>,
) {
  return providers.flatMap((provider) => {
    const providerId = preparationText(provider.providerId ?? provider.id ?? "")
    return Array.isArray(provider.capabilities)
      ? provider.capabilities.flatMap((provide) => {
          if (
            !provide ||
            !isPreparationRecord(provide) ||
            provide.type !== "managed_app_server"
          ) {
            return []
          }
          const record = provide
          const appId = managedAppIdFromRecord(record)
          return appId
            ? [
                {
                  provider,
                  providerId: providerId || undefined,
                  provide: record,
                  appId,
                },
              ]
            : []
        })
      : []
  })
}

function providerManagedMcpCapabilities(
  providers: ReadonlyArray<PreparationRecord>,
) {
  return providers.flatMap((provider) => {
    const providerId = preparationText(provider.providerId ?? provider.id ?? "")
    return Array.isArray(provider.capabilities)
      ? provider.capabilities.flatMap((provide) => {
          if (
            !provide ||
            !isPreparationRecord(provide) ||
            provide.type !== "managed_mcp_server"
          ) {
            return []
          }
          const record = provide
          const serverId = managedMcpServerIdFromRecord(record)
          return serverId
            ? [
                {
                  provider,
                  providerId: providerId || undefined,
                  provide: record,
                  serverId,
                },
              ]
            : []
        })
      : []
  })
}

function providerCapabilityEntries(
  providers: ReadonlyArray<PreparationRecord>,
  type: string,
) {
  return providers.flatMap((provider) => {
    const providerId = preparationText(provider.providerId ?? provider.id ?? "")
    return Array.isArray(provider.capabilities)
      ? provider.capabilities.flatMap((provide) => {
          if (
            !provide ||
            !isPreparationRecord(provide) ||
            provide.type !== type
          ) {
            return []
          }
          return [
            {
              provider,
              providerId: providerId || undefined,
              provide,
            },
          ]
        })
      : []
  })
}

function buildCompiledPlugin(input: {
  packageRoot: string
  artifactRoot: string
  entryPath: string
  externals: string[]
  preparationInputs: Set<string>
  outputPath?: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    yield* fileSystem.makeDirectory(path.join(input.artifactRoot, "dist"), {
      recursive: true,
    })
    const outputPath =
      input.outputPath ?? path.join(input.artifactRoot, HOST_PLUGIN_MODULE)
    const build = yield* runBunBuild({
      label: "plugin entry",
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      entryPath: input.entryPath,
      outputPath,
      externals: input.externals,
      preparationInputs: input.preparationInputs,
    })
    yield* stripBundlerSourcePathComments(outputPath, input.packageRoot)
    yield* copyCompiledRuntimeAssets(input)
    return { outputPath, ...build }
  })
}

function parcelWatcherPlatformPackage(): string {
  const base = `@parcel/watcher-${process.platform}-${process.arch}`
  if (process.platform !== "linux") return base
  const report = record(process.report?.getReport())
  const header = record(report.header)
  return `${base}-${
    typeof header.glibcVersionRuntime === "string" ? "glibc" : "musl"
  }`
}

function runBunBuild(input: {
  label: string
  packageRoot: string
  artifactRoot: string
  entryPath: string
  outputPath: string
  externals: string[]
  preparationInputs: Set<string>
  target?: "bun" | "browser"
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const output = yield* Effect.tryPromise({
      try: async () => {
        if (!bunRuntime) {
          throw new Error("prepare-plugin must be run with Bun.")
        }
        const entryName = path.basename(input.outputPath)
        const assetRootName = `${entryName.replace(/\.[^.]+$/, "")}.assets`
        let parcelWatcherNativeAsset:
          | { readonly sourcePath: string; readonly targetPath: string }
          | undefined
        const result = await bunRuntime.build({
          entrypoints: [input.entryPath],
          outdir: path.dirname(input.outputPath),
          naming: {
            entry: entryName,
            asset: `${assetRootName}/[name]-[hash].[ext]`,
          },
          target: input.target ?? "bun",
          format: "esm",
          external: input.externals,
          metafile: true,
          sourcemap: "external",
          minify: { whitespace: true },
          define: { "process.env.NODE_ENV": JSON.stringify("production") },
          conditions:
            input.target === "browser"
              ? ["browser", "development"]
              : ["bun", "development"],
          plugins: [
            {
              name: "outer-integrity-sibling-externals",
              setup(builder) {
                builder.onResolve({ filter: /^\.\/plugin[.]mjs$/ }, (args) =>
                  args.path === "./plugin.mjs"
                    ? { path: args.path, external: true }
                    : undefined,
                )
                builder.onResolve(
                  { filter: /[.]assets[\\/]watcher[.]node$/ },
                  (args) =>
                    args.path === `./${assetRootName}/watcher.node`
                      ? { path: args.path, external: true }
                      : undefined,
                )
              },
            },
            ...(input.target === "browser"
              ? []
              : [
                  {
                    name: "outer-static-parcel-watcher",
                    setup(builder: BunBuildPluginBuilder) {
                      builder.onLoad(
                        {
                          filter: /@parcel[\\/]watcher[\\/]index[.]js$/,
                        },
                        (args) => {
                          const nativePackage = parcelWatcherPlatformPackage()
                          parcelWatcherNativeAsset = {
                            sourcePath: bunRuntime.resolveSync(
                              nativePackage,
                              args.path,
                            ),
                            targetPath: path.join(
                              path.dirname(input.outputPath),
                              assetRootName,
                              "watcher.node",
                            ),
                          }
                          return {
                            loader: "js",
                            contents: `const { createWrapper } = require("./wrapper");\nmodule.exports = createWrapper(require(${JSON.stringify(
                              `./${assetRootName}/watcher.node`,
                            )}));\n`,
                          }
                        },
                      )
                    },
                  },
                ]),
          ],
          write: false,
        })
        if (!result.success) {
          throw new Error(
            `Failed to compile ${input.label}: ${result.logs?.join("\n") ?? ""}`,
          )
        }
        const inputPaths = Object.keys(result.metafile?.inputs ?? {}).map(
          (inputPath) =>
            path.isAbsolute(inputPath)
              ? inputPath
              : path.resolve(process.cwd(), inputPath),
        )
        for (const inputPath of inputPaths) {
          input.preparationInputs.add(inputPath)
        }
        const artifacts = result.outputs ?? []
        const entryArtifact = artifacts.find(
          (artifact) => artifact.kind === "entry-point",
        )
        if (!entryArtifact) {
          throw new Error(`Failed to compile ${input.label}: missing output.`)
        }
        return {
          entry: new Uint8Array(await entryArtifact.arrayBuffer()),
          assets: await Promise.all(
            artifacts
              .filter((artifact) => artifact !== entryArtifact)
              .map(async (artifact) => ({
                path: artifact.path,
                kind: artifact.kind,
                bytes: new Uint8Array(await artifact.arrayBuffer()),
              })),
          ),
          parcelWatcherNativeAsset,
          inputPaths,
        }
      },
      catch: toError,
    })
    yield* fileSystem.writeFile(input.outputPath, output.entry)
    const sourceMapPath = yield* preparedSourceMapPath(input)
    for (const asset of output.assets) {
      if (!asset.path) {
        return yield* Effect.fail(
          new Error(`Failed to compile ${input.label}: unnamed asset output.`),
        )
      }
      if (asset.kind === "sourcemap") {
        yield* fileSystem.makeDirectory(path.dirname(sourceMapPath), {
          recursive: true,
        })
        yield* fileSystem.writeFile(sourceMapPath, asset.bytes)
        yield* fileSystem.remove(path.resolve(asset.path), { force: true })
        continue
      }
      const assetPath = path.resolve(asset.path)
      const outputRoot = path.resolve(path.dirname(input.outputPath))
      const relativePath = path.relative(outputRoot, assetPath)
      if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
        return yield* Effect.fail(
          new Error(
            `Failed to compile ${input.label}: asset escaped its output root.`,
          ),
        )
      }
      yield* fileSystem.makeDirectory(path.dirname(assetPath), {
        recursive: true,
      })
      yield* fileSystem.writeFile(assetPath, asset.bytes)
    }
    yield* normalizePreparedSourceMap({
      artifactRoot: input.artifactRoot,
      outputPath: input.outputPath,
      workspaceRoot: yield* findWorkspaceRoot(input.packageRoot),
    })
    if (output.parcelWatcherNativeAsset) {
      yield* fileSystem.makeDirectory(
        path.dirname(output.parcelWatcherNativeAsset.targetPath),
        { recursive: true },
      )
      yield* fileSystem.copyFile(
        output.parcelWatcherNativeAsset.sourcePath,
        output.parcelWatcherNativeAsset.targetPath,
      )
    }
    yield* hardCutDynamicAmbientModuleLookups(input.outputPath)
    yield* hardCutBundlerModulePathLiterals(input.outputPath)
    const sidecarPaths = yield* copyBundledRuntimeSidecarAssets({
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      outputPath: input.outputPath,
      preparationInputs: input.preparationInputs,
    })
    const runtimeAssetPaths = [
      ...output.assets
        .filter((asset) => asset.kind !== "sourcemap")
        .map((asset) => path.resolve(asset.path)),
      ...sidecarPaths,
      ...(output.parcelWatcherNativeAsset
        ? [output.parcelWatcherNativeAsset.targetPath]
        : []),
    ]
    yield* writeRuntimeAssetManifest({
      packageRoot: input.artifactRoot,
      outputPath: input.outputPath,
      assetPaths: runtimeAssetPaths,
    })
    return {
      hasOutputPathDependentAssets: runtimeAssetPaths.length > 0,
      inputPaths: output.inputPaths,
    }
  })
}

function buildCompiledRuntimeEntry(input: {
  packageRoot: string
  artifactRoot: string
  entryPath: string
  outputPath: string
  externals: string[]
  preparationInputs: Set<string>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    yield* fileSystem.makeDirectory(path.dirname(input.outputPath), {
      recursive: true,
    })
    const build = yield* runBunBuild({
      label: "runtime artifact",
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      entryPath: input.entryPath,
      outputPath: input.outputPath,
      externals: input.externals,
      preparationInputs: input.preparationInputs,
    })
    yield* stripBundlerSourcePathComments(input.outputPath, input.packageRoot)
    return build
  })
}

function rewriteBrowserToolUiRuntimeImports(filePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const source = yield* fileSystem.readFileString(filePath)
    const rewritten = source
      .replace(
        /(["'])react\/jsx-dev-runtime\1/g,
        `"/gateway/v1/apps/plugins-runtime/react-jsx-runtime.mjs"`,
      )
      .replace(
        /(["'])react\/jsx-runtime\1/g,
        `"/gateway/v1/apps/plugins-runtime/react-jsx-runtime.mjs"`,
      )
      .replace(/(["'])react\1/g, `"/gateway/v1/apps/plugins-runtime/react.mjs"`)
      .replace(
        /(["'])@outer\/plugin-ui\/highlight\1/g,
        `"/gateway/v1/apps/plugins-runtime/plugin-ui-highlight.mjs"`,
      )
    if (rewritten !== source) {
      yield* fileSystem.writeFileString(filePath, rewritten)
    }
  })
}

function assertBrowserToolUiUsesHostDependencies(filePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const source = yield* fileSystem.readFileString(filePath)
    const bundledDependency = TOOL_UI_FORBIDDEN_BUNDLED_DEPENDENCIES.find(
      (dependency) => source.includes(dependency.marker),
    )
    if (!bundledDependency) return yield* Effect.void

    return yield* Effect.fail(
      new Error(
        `Tool UI bundle includes ${bundledDependency.dependency}. Use ${bundledDependency.replacement} so shared browser dependencies come from the Outer host runtime.`,
      ),
    )
  })
}

function buildCompiledToolUiEntry(input: {
  packageRoot: string
  artifactRoot: string
  entryPath: string
  outputPath: string
  preparationInputs: Set<string>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    yield* fileSystem.makeDirectory(path.dirname(input.outputPath), {
      recursive: true,
    })
    yield* runBunBuild({
      label: "tool ui artifact",
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      entryPath: input.entryPath,
      outputPath: input.outputPath,
      externals: TOOL_UI_HOST_EXTERNALS,
      preparationInputs: input.preparationInputs,
      target: "browser",
    })
    yield* stripBundlerSourcePathComments(input.outputPath, input.packageRoot)
    yield* rewriteBrowserToolUiRuntimeImports(input.outputPath)
    yield* assertBrowserToolUiUsesHostDependencies(input.outputPath)
  })
}

function writeCompiledRuntimeEntries(input: {
  packageRoot: string
  artifactRoot: string
  services: DeclarativePluginProviders
  hostExternals: string[]
  sandboxExternals: string[]
  preparationInputs: Set<string>
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const outputRoot = artifactOutputRoot(path, input.artifactRoot)
    const hostArtifactPaths: string[] = []
    const sandboxArtifactPaths: string[] = []
    for (const service of input.services) {
      const capabilities = Array.isArray(service.capabilities)
        ? service.capabilities
        : []
      for (const provide of capabilities) {
        if (
          !provide ||
          !isPreparationRecord(provide) ||
          provide.type !== "execution_surface"
        ) {
          continue
        }
        const record = provide
        const entry =
          Predicate.isString(service.entry) && service.entry.trim()
            ? service.entry
            : Predicate.isString(record.entry) && record.entry.trim()
              ? record.entry
              : null
        if (!entry) continue
        const rawSurfaceId = String(record.surfaceId ?? service.id).trim()
        if (!rawSurfaceId) continue
        const surfaceId = artifactIdSegment(rawSurfaceId)
        const entryPath = yield* resolveContainedPath({
          root: input.packageRoot,
          relativePath: entry,
          label: `Execution surface ${rawSurfaceId} entry`,
          requireExists: true,
        })
        const hostOutputPath = path.join(
          outputRoot,
          "execution-surfaces",
          `${surfaceId}.mjs`,
        )
        const sandboxOutputPath = path.join(
          outputRoot,
          "execution-surfaces",
          `${surfaceId}.sandbox.mjs`,
        )
        const hostBuild = yield* buildCompiledRuntimeEntry({
          packageRoot: input.packageRoot,
          artifactRoot: input.artifactRoot,
          entryPath,
          outputPath: hostOutputPath,
          externals: input.hostExternals,
          preparationInputs: input.preparationInputs,
        })
        if (
          !hostBuild.hasOutputPathDependentAssets &&
          JSON.stringify(input.hostExternals) ===
            JSON.stringify(input.sandboxExternals)
        ) {
          const fileSystem = yield* FileSystem
          yield* fileSystem.copyFile(hostOutputPath, sandboxOutputPath)
          yield* fileSystem.copyFile(
            yield* preparedSourceMapPath({
              artifactRoot: input.artifactRoot,
              outputPath: hostOutputPath,
            }),
            yield* preparedSourceMapPath({
              artifactRoot: input.artifactRoot,
              outputPath: sandboxOutputPath,
            }),
          )
        } else {
          yield* buildCompiledRuntimeEntry({
            packageRoot: input.packageRoot,
            artifactRoot: input.artifactRoot,
            entryPath,
            outputPath: sandboxOutputPath,
            externals: input.sandboxExternals,
            preparationInputs: input.preparationInputs,
          })
        }
        hostArtifactPaths.push(hostOutputPath)
        sandboxArtifactPaths.push(sandboxOutputPath)
      }
    }
    return { hostArtifactPaths, sandboxArtifactPaths }
  })
}

function writeCompiledToolUiEntries(input: {
  packageRoot: string
  artifactRoot: string
  services: DeclarativePluginProviders
  preparationInputs: Set<string>
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const outputRoot = path.join(input.artifactRoot, "assets")
    for (const { provide: toolUi } of providerCapabilityEntries(
      input.services,
      "tool_ui",
    )) {
      if (
        typeof toolUi.browserEntry !== "string" ||
        !toolUi.browserEntry.trim()
      ) {
        continue
      }
      const entryPath = yield* resolveContainedPath({
        root: input.packageRoot,
        relativePath: toolUi.browserEntry,
        label: "Tool UI browserEntry",
        requireExists: true,
      })
      yield* buildCompiledToolUiEntry({
        packageRoot: input.packageRoot,
        artifactRoot: input.artifactRoot,
        entryPath,
        outputPath: path.join(outputRoot, "tool-ui", "index.mjs"),
        preparationInputs: input.preparationInputs,
      })
    }
  })
}

function presentationContributionDefinitions(plugin: OuterPluginDefinition) {
  return Schema.decodeUnknownEffect(
    Schema.Array(PresentationContributionDefinitionSchema).check(
      Schema.isMaxLength(128),
    ),
    { onExcessProperty: "error", errors: "all" },
  )(plugin.presentations ?? []).pipe(
    Effect.flatMap((definitions) => {
      const ids = definitions.map(({ contributionId }) => contributionId)
      const folded = ids.map((id) => id.toLocaleLowerCase("en-US"))
      if (
        new Set(ids).size !== ids.length ||
        new Set(folded).size !== folded.length
      ) {
        return Effect.fail(
          new Error(
            "Plugin presentation contribution IDs must be unique without case collisions.",
          ),
        )
      }
      return Effect.succeed(
        [...definitions].sort((left, right) =>
          left.contributionId.localeCompare(right.contributionId),
        ),
      )
    }),
    Effect.mapError((cause) =>
      cause instanceof Error
        ? cause
        : new Error("Plugin presentation contributions are invalid.", {
            cause,
          }),
    ),
  )
}

function assertPresentationCellBundleIsSelfContained(filePath: string) {
  return Effect.gen(function* () {
    if (!bunRuntime) {
      return yield* Effect.fail(
        new Error("prepare-plugin must be run with Bun."),
      )
    }
    const fileSystem = yield* FileSystem
    const source = yield* fileSystem.readFileString(filePath)
    const imports = new bunRuntime.Transpiler({ loader: "js" })
      .scanImports(source)
      .map(({ path }) => path)
    const dynamicRequire = source.match(/\b__require\s*\(/u)
    if (imports.length > 0 || dynamicRequire) {
      return yield* Effect.fail(
        new Error(
          `Presentation cell bundle must be one self-contained browser module; retained ${
            imports.length > 0
              ? `imports ${imports.sort().join(", ")}`
              : "a dynamic module lookup"
          }.`,
        ),
      )
    }
    return yield* Effect.void
  })
}

function writeCompiledPresentationEntries(input: {
  packageRoot: string
  artifactRoot: string
  plugin: OuterPluginDefinition
  preparationInputs: Set<string>
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const definitions = yield* presentationContributionDefinitions(input.plugin)
    for (const definition of definitions) {
      if (definition.variant !== "presentation_cell") continue
      const outputPath = path.join(
        input.artifactRoot,
        presentationCellBundleEntry(definition.contributionId),
      )
      const entryPath = yield* resolveContainedPath({
        root: input.packageRoot,
        relativePath: definition.webBundle.sourcePath,
        label: `Presentation cell ${definition.contributionId} sourcePath`,
        requireExists: true,
      })
      const build = yield* runBunBuild({
        label: `presentation cell ${definition.contributionId}`,
        packageRoot: input.packageRoot,
        artifactRoot: input.artifactRoot,
        entryPath,
        outputPath,
        externals: [],
        preparationInputs: input.preparationInputs,
        target: "browser",
      })
      if (build.hasOutputPathDependentAssets) {
        return yield* Effect.fail(
          new Error(
            `Presentation cell ${definition.contributionId} must compile to one exact web bundle without detached assets.`,
          ),
        )
      }
      yield* stripBundlerSourcePathComments(outputPath, input.packageRoot)
      yield* assertPresentationCellBundleIsSelfContained(outputPath)
    }
    return definitions
  })
}

function writeCompiledManagedAppEntries(input: {
  packageRoot: string
  artifactRoot: string
  services: DeclarativePluginProviders
  hostExternals: string[]
  preparationInputs: Set<string>
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const outputRoot = artifactOutputRoot(path, input.artifactRoot)
    const artifactPaths: string[] = []
    for (const { provide, appId } of providerManagedAppCapabilities(
      input.services,
    )) {
      if (typeof provide.entry !== "string" || !provide.entry.trim()) continue
      const outputPath = path.join(
        outputRoot,
        "apps",
        `${artifactIdSegment(appId)}.mjs`,
      )
      const entryPath = yield* resolveContainedPath({
        root: input.packageRoot,
        relativePath: provide.entry,
        label: `Managed app ${appId} entry`,
        requireExists: true,
      })
      yield* buildCompiledRuntimeEntry({
        packageRoot: input.packageRoot,
        artifactRoot: input.artifactRoot,
        entryPath,
        outputPath,
        externals: input.hostExternals,
        preparationInputs: input.preparationInputs,
      })
      artifactPaths.push(outputPath)
    }
    for (const { provide, serverId } of providerManagedMcpCapabilities(
      input.services,
    )) {
      const entries = new Set(
        managedMcpServerTargetEntries(provide).map((target) => target.entry),
      )
      for (const entry of entries) {
        const entryPath = yield* resolveContainedPath({
          root: input.packageRoot,
          relativePath: entry,
          label: `Managed MCP server ${serverId} entry`,
          requireExists: true,
        })
        const outputPath = path.join(
          input.artifactRoot,
          managedMcpCompiledEntry(serverId, entry),
        )
        yield* buildCompiledRuntimeEntry({
          packageRoot: input.packageRoot,
          artifactRoot: input.artifactRoot,
          entryPath,
          outputPath,
          externals: input.hostExternals,
          preparationInputs: input.preparationInputs,
        })
        artifactPaths.push(outputPath)
      }
    }
    return { artifactPaths }
  })
}

function stripBundlerSourcePathComments(filePath: string, packageRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const source = yield* fileSystem.readFileString(filePath)
    const packageRoots = [
      computerPath.resolve(packageRoot),
      computerPath.relative(process.cwd(), packageRoot),
    ].map((root) => root.replaceAll("\\", "/").replace(/\/$/u, ""))
    const stripped = source
      .replace(/^\/\/ \.\.\/.*$/gm, "")
      .replace(/^\/\/ .*[/\\][.]index[.]source[.]mjs$/gm, "")
      .split("\n")
      .map((line) => {
        if (!line.startsWith("// ")) return line
        const sourcePath = line.slice(3).replaceAll("\\", "/")
        const root = packageRoots.find((candidate) =>
          sourcePath.startsWith(`${candidate}/`),
        )
        return root ? `// plugin/${sourcePath.slice(root.length + 1)}` : line
      })
      .join("\n")
    if (stripped !== source) {
      yield* fileSystem.writeFileString(filePath, stripped)
    }
  })
}

export { normalizeBundlerModulePathLiterals }

function hardCutBundlerModulePathLiterals(filePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const source = yield* fileSystem.readFileString(filePath)
    const normalized = normalizeBundlerModulePathLiterals(source)
    if (normalized !== source) {
      yield* fileSystem.writeFileString(filePath, normalized)
    }
  })
}

export function assertPreparedArtifactHasNoWorkspaceRoot(input: {
  relativePath: string
  bytes: Uint8Array
  workspaceRoot: string
}) {
  assertBundledArtifactHasNoAbsoluteRoots(input)
}

function hardCutDynamicAmbientModuleLookups(filePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const source = yield* fileSystem.readFileString(filePath)
    const assets = yield* PluginBuildAssets
    const transformed = normalizeBundlerDynamicModuleLookups(
      source,
      assets.flatMap((asset) =>
        asset.moduleLookup === undefined
          ? []
          : [{ specifier: asset.moduleLookup, target: asset.target }],
      ),
    )
    if (transformed !== source) {
      yield* fileSystem.writeFileString(filePath, transformed)
    }
  })
}

const COMPILED_RUNTIME_ASSET_EXTENSIONS = new Set([".md", ".txt", ".wasm"])

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right))
}

function validatePluginPrepareMetadata(input: {
  plugin: OuterPluginDefinition
}) {
  return Effect.gen(function* () {
    yield* Schema.decodeUnknownEffect(PluginPrepareDefinitionSchema, {
      onExcessProperty: "error",
    })(input.plugin.prepare ?? {})
    const prepare = record(input.plugin.prepare)
    for (const field of ["runtimeExternals", "sharedRuntimePackages"]) {
      if (prepare[field] !== undefined) {
        return yield* Effect.fail(
          new Error(
            `Plugin prepare.${field} is retired. Bun artifacts must be self-contained.`,
          ),
        )
      }
    }
    return yield* Effect.void
  })
}

function copyCompiledRuntimeAssets(input: {
  packageRoot: string
  artifactRoot: string
  entryPath: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const srcRoot = path.dirname(input.entryPath)
    if (!(yield* fileSystem.exists(srcRoot))) return
    const canonicalSrcRoot = yield* fileSystem.realPath(srcRoot)
    const visitedDirectories = new Set<string>([canonicalSrcRoot])

    const visit = (
      directory: string,
    ): Effect.Effect<
      void,
      PlatformError.PlatformError | Error,
      PreparePluginPlatform
    > =>
      Effect.gen(function* () {
        for (const entry of yield* fileSystem.readDirectory(directory)) {
          const sourcePath = path.join(directory, entry)
          const linkTarget = yield* fileSystem
            .readLink(sourcePath)
            .pipe(Effect.option)
          if (Option.isSome(linkTarget)) {
            return yield* Effect.fail(
              new Error(
                `Compiled runtime asset ${sourcePath} must not be a symbolic link.`,
              ),
            )
          }
          const canonicalSourcePath = yield* fileSystem.realPath(sourcePath)
          if (
            !isContainedRelativePath(
              path,
              canonicalSrcRoot,
              canonicalSourcePath,
            )
          ) {
            return yield* Effect.fail(
              new Error(
                `Compiled runtime asset ${sourcePath} escapes its source root.`,
              ),
            )
          }
          const stat = yield* fileSystem.stat(canonicalSourcePath)
          if (stat.type === "Directory") {
            if (visitedDirectories.has(canonicalSourcePath)) {
              return yield* Effect.fail(
                new Error(
                  `Compiled runtime asset directory cycle detected at ${sourcePath}.`,
                ),
              )
            }
            visitedDirectories.add(canonicalSourcePath)
            yield* visit(canonicalSourcePath)
            visitedDirectories.delete(canonicalSourcePath)
            continue
          }
          if (stat.type !== "File") continue
          if (!COMPILED_RUNTIME_ASSET_EXTENSIONS.has(path.extname(entry))) {
            continue
          }

          const relativePath = path.relative(
            canonicalSrcRoot,
            canonicalSourcePath,
          )
          const outputPath = path.join(input.artifactRoot, "dist", relativePath)
          yield* fileSystem.makeDirectory(path.dirname(outputPath), {
            recursive: true,
          })
          yield* fileSystem.copyFile(canonicalSourcePath, outputPath)
        }
        return yield* Effect.void
      })

    yield* visit(canonicalSrcRoot)
  })
}

export function bundledPackageRootFromPreparationInputs(input: {
  preparationInputs: ReadonlySet<string>
  packageName: string
  outputPath: string
}): string {
  const marker = `/node_modules/${input.packageName}/`
  const roots = [
    ...new Set(
      [...input.preparationInputs].flatMap((inputPath) => {
        const normalizedInputPath = inputPath.replaceAll("\\", "/")
        const packageIndex = normalizedInputPath.lastIndexOf(marker)
        if (packageIndex < 0) return []
        return [
          computerPath.normalize(
            normalizedInputPath.slice(0, packageIndex + marker.length - 1),
          ),
        ]
      }),
    ),
  ].sort()

  const [onlyRoot] = roots
  if (roots.length === 1 && onlyRoot !== undefined) return onlyRoot
  if (roots.length === 0) {
    throw new Error(
      `Compiled runtime artifact ${input.outputPath} references ${input.packageName}, but that package is absent from its bundler provenance.`,
    )
  }
  throw new Error(
    `Compiled runtime artifact ${input.outputPath} includes multiple ${input.packageName} package roots: ${roots.join(", ")}.`,
  )
}

function copyBundledRuntimeSidecarAssets(input: {
  packageRoot: string
  artifactRoot: string
  outputPath: string
  preparationInputs: Set<string>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const source = yield* fileSystem.readFileString(input.outputPath)
    const declarations = yield* PluginBuildAssets
    const assetPaths: string[] = []
    for (const asset of declarations) {
      if (!asset.when.every((marker) => source.includes(marker))) continue
      if (
        ![...input.preparationInputs].some((file) =>
          file
            .replaceAll("\\", "/")
            .includes(`/node_modules/${asset.fromPackage}/`),
        )
      )
        continue
      const targetPath = path.join(path.dirname(input.outputPath), asset.target)
      if (path.resolve(targetPath) === path.resolve(input.outputPath)) continue
      const packageRoot = yield* Effect.try({
        try: () =>
          bundledPackageRootFromPreparationInputs({
            preparationInputs: input.preparationInputs,
            packageName: asset.fromPackage,
            outputPath: input.outputPath,
          }),
        catch: toError,
      })
      const sourcePath = yield* Effect.try({
        try: () =>
          asset.resolve
            ? bunRuntime!.resolveSync(
                asset.path,
                path.join(packageRoot, "package.json"),
              )
            : path.join(packageRoot, asset.path),
        catch: toError,
      })
      yield* fileSystem.makeDirectory(path.dirname(targetPath), {
        recursive: true,
      })
      if (asset.kind === "bundle") {
        yield* runBunBuild({
          label: `declared asset ${asset.target}`,
          packageRoot: input.packageRoot,
          artifactRoot: input.artifactRoot,
          entryPath: sourcePath,
          outputPath: targetPath,
          externals: [],
          preparationInputs: input.preparationInputs,
        })
        assetPaths.push(targetPath)
        continue
      }
      const files =
        asset.kind === "directory"
          ? (yield* fileSystem.readDirectory(sourcePath)).filter((name) =>
              (asset.include ?? []).some((pattern) =>
                new RegExp(
                  `^${pattern
                    .split("*")
                    .map((part) => part.replaceAll(".", "\\."))
                    .join(".*")}$`,
                  "u",
                ).test(name),
              ),
            )
          : [""]
      for (const name of files) {
        const from = name ? path.join(sourcePath, name) : sourcePath
        const to = name ? path.join(targetPath, name) : targetPath
        yield* fileSystem.makeDirectory(path.dirname(to), { recursive: true })
        yield* fileSystem.copyFile(from, to)
        yield* fileSystem.chmod(to, 0o644)
        input.preparationInputs.add(from)
        assetPaths.push(to)
      }
    }
    return assetPaths
  })
}

export function writeRuntimeAssetManifest(input: {
  readonly packageRoot: string
  readonly outputPath: string
  readonly assetPaths: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const manifestPath = `${input.outputPath}.assets.json`
    if (input.assetPaths.length === 0)
      return yield* fs.remove(manifestPath, { force: true })
    const relative = (file: string) =>
      path.relative(input.packageRoot, file).split(path.sep).join("/")
    const manifest = yield* Schema.decodeUnknownEffect(
      RuntimeAssetManifestSchema,
    )({
      schemaVersion: RUNTIME_ASSETS_SCHEMA_VERSION,
      entryPath: relative(input.outputPath),
      assets: [...new Set(input.assetPaths.map(relative))].sort(),
    })
    return yield* fs.writeFileString(
      manifestPath,
      `${canonicalJson(manifest)}\n`,
    )
  })
}

function userActionMetadata(value: PreparationInput) {
  const action = record(value)
  const input = record(action.input)
  const inputForm = record(input.form)
  return {
    id: action.id,
    label: action.label,
    ...includeWhen(Predicate.isString(action.description), {
      description: action.description,
    }),
    ...includeWhen(Predicate.isBoolean(action.danger), {
      danger: action.danger,
    }),
    ...includeWhen(Object.keys(inputForm).length > 0, {
      input: { form: inputForm },
    }),
  }
}

function writeSharedPluginProtocolEntry(input: {
  readonly packageRoot: string
  artifactRoot: string
  readonly entrypointPath: string
  readonly preparationInputs: Set<string>
  readonly buildContext: PluginPreparationBuildContext
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const cached = input.buildContext.protocolArtifact
    const sourceMapPath = yield* preparedSourceMapPath({
      artifactRoot: input.artifactRoot,
      outputPath: input.entrypointPath,
    })
    if (cached) {
      yield* fileSystem.writeFile(input.entrypointPath, cached.bytes)
      yield* fileSystem.makeDirectory(path.dirname(sourceMapPath), {
        recursive: true,
      })
      yield* fileSystem.writeFileString(sourceMapPath, cached.sourceMap)
      for (const inputPath of cached.inputPaths) {
        input.preparationInputs.add(inputPath)
      }
      return yield* Effect.void
    }
    if (!bunRuntime)
      return yield* Effect.fail(new Error("Plugin preparation requires Bun."))
    const entrypointSourcePath = path.join(
      path.dirname(input.entrypointPath),
      ".index.source.mjs",
    )
    yield* fileSystem.writeFileString(
      entrypointSourcePath,
      pluginRuntimeEntrypointSource(
        "./plugin.mjs",
        bunRuntime.resolveSync(
          "@outer/authoring/plugin-runtime",
          path.join(input.packageRoot, "package.json"),
        ),
      ),
    )
    const build = yield* runBunBuild({
      label: "plugin protocol entry",
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      entryPath: entrypointSourcePath,
      outputPath: input.entrypointPath,
      externals: ["./plugin.mjs"],
      preparationInputs: input.preparationInputs,
    })
    yield* fileSystem.remove(entrypointSourcePath, { force: true })
    yield* stripBundlerSourcePathComments(
      input.entrypointPath,
      input.packageRoot,
    )
    input.buildContext.protocolArtifact = {
      bytes: yield* fileSystem.readFile(input.entrypointPath),
      sourceMap: yield* fileSystem.readFileString(sourceMapPath),
      inputPaths: build.inputPaths,
    }
    return yield* Effect.void
  })
}

function writePreparedArtifactFiles(input: {
  packageRoot: string
  artifactRoot: string
  plugin: OuterPluginDefinition
  services: DeclarativePluginProviders
  entryPath: string
  packageManifest: PackageManifest
  dependencyMetadata: NormalizedDependencyMetadata
  preparationInputs: Set<string>
  buildContext: PluginPreparationBuildContext
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    yield* validatePluginPrepareMetadata({ plugin: input.plugin })
    const hostExternals: string[] = []
    const sandboxExternals: string[] = []
    const hostPluginArtifactPath = path.join(
      input.artifactRoot,
      HOST_PLUGIN_MODULE,
    )
    const sandboxPluginArtifactPath = path.join(
      input.artifactRoot,
      SANDBOX_PLUGIN_MODULE,
    )
    const serviceHelperBindings = providerSpaceImportBindings(input.services)
    const generatedServiceHelperOutputPaths = new Set(
      serviceHelperBindings.flatMap((binding) =>
        binding.generated ? [binding.module.replace(/\\/gu, "/")] : [],
      ),
    )
    const outputRoot = artifactOutputRoot(path, input.artifactRoot)
    yield* fileSystem
      .remove(outputRoot, { recursive: true, force: true })
      .pipe(Effect.catch(() => Effect.void))
    yield* fileSystem.makeDirectory(outputRoot, { recursive: true })
    const entrypointPath = path.join(outputRoot, "index.mjs")
    const hostPluginBuild = yield* buildCompiledPlugin({
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      entryPath: input.entryPath,
      externals: hostExternals,
      preparationInputs: input.preparationInputs,
      outputPath: hostPluginArtifactPath,
    })
    if (
      !hostPluginBuild.hasOutputPathDependentAssets &&
      JSON.stringify(hostExternals) === JSON.stringify(sandboxExternals)
    ) {
      yield* fileSystem.copyFile(
        hostPluginArtifactPath,
        sandboxPluginArtifactPath,
      )
    } else {
      yield* buildCompiledPlugin({
        packageRoot: input.packageRoot,
        artifactRoot: input.artifactRoot,
        entryPath: input.entryPath,
        externals: sandboxExternals,
        preparationInputs: input.preparationInputs,
        outputPath: sandboxPluginArtifactPath,
      })
    }
    yield* writeCompiledRuntimeEntries({
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      services: input.services,
      hostExternals,
      sandboxExternals,
      preparationInputs: input.preparationInputs,
    })
    yield* writeCompiledManagedAppEntries({
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      services: input.services,
      hostExternals,
      preparationInputs: input.preparationInputs,
    })
    yield* writeCompiledPackageExportEntries({
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      packageManifest: input.packageManifest,
      hostExternals,
      preparationInputs: input.preparationInputs,
      generatedOutputPaths: generatedServiceHelperOutputPaths,
    })
    const serviceHelperArtifacts = yield* writeGeneratedServiceHelperEntries({
      packageRoot: input.artifactRoot,
      generateSourceHelpers:
        !hasUsableGeneratedServiceHelpersExport(
          input.packageManifest.exports,
        ) ||
        hasManagedGeneratedServiceHelpersExport(input.packageManifest.exports),
      pluginId: input.plugin.id,
      services: input.services,
      bindings: serviceHelperBindings,
    })
    yield* writeCompiledToolUiEntries({
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      services: input.services,
      preparationInputs: input.preparationInputs,
    })
    yield* writeCompiledPresentationEntries({
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      plugin: input.plugin,
      preparationInputs: input.preparationInputs,
    })
    yield* writeSharedPluginProtocolEntry({
      packageRoot: input.packageRoot,
      artifactRoot: input.artifactRoot,
      entrypointPath,
      preparationInputs: input.preparationInputs,
      buildContext: input.buildContext,
    })
    return {
      dependencyComposition: {
        schemaVersion: 1,
        target: "bun",
        platform: `${process.platform}-${process.arch}`,
        selfContained: true,
        bundledDependencies: Object.fromEntries(
          Object.entries(input.dependencyMetadata.declaredDependencies).sort(
            ([left], [right]) => left.localeCompare(right),
          ),
        ),
      },
      serviceHelpersExport: serviceHelperArtifacts.defaultModule,
    }
  })
}

function stripAuthoringFields(record: PreparationRecord) {
  const next = { ...record }
  delete next.entry
  delete next.browserEntry
  delete next.spaceImport
  return next
}

function providerRunnerRuntimeMetadata(
  record: PreparationRecord,
): false | Record<string, true> {
  const metadata: Record<string, true> = {}
  if (Predicate.isFunction(record.registerHooks)) {
    metadata.hooks = true
  }
  return Object.keys(metadata).length > 0 ? metadata : false
}

function mergeProviderRuntimeMetadata(input: {
  readonly value: PreparationInput
  readonly runnerProviderRuntime: false | Record<string, true>
}): PreparationRecord {
  const metadata = isPreparationRecord(input.value) ? { ...input.value } : {}
  if (Object.hasOwn(metadata, "runnerProviderRuntime")) {
    return metadata
  }
  metadata.runnerProviderRuntime = input.runnerProviderRuntime
  return metadata
}

function serviceSettingsMetadata(
  value: PreparationInput,
): PreparationRecord | undefined {
  if (!isPreparationRecord(value)) return undefined
  const source = value
  const form = isPreparationRecord(source.form) ? source.form : undefined
  const next = {
    ...includeWhen(Predicate.isString(source.scope) && !!source.scope.trim(), {
      scope: Predicate.isString(source.scope) ? source.scope.trim() : "",
    }),
    ...includeWhen(form !== undefined, { form }),
  }
  return Object.keys(next).length ? next : undefined
}

function settingsFormRecord(value: PreparationInput): PreparationRecord | null {
  return isPreparationRecord(value) ? value : null
}

function settingsFormFields(
  value: PreparationInput,
): ReadonlyArray<PreparationRecord> {
  const form = settingsFormRecord(value)
  return Array.isArray(form?.fields)
    ? form.fields.flatMap((field) => {
        const record = settingsFormRecord(field)
        return record ? [record] : []
      })
    : []
}

function settingsSampleValue(field: PreparationRecord) {
  switch (stringField(field, "type")) {
    case "number":
      return Predicate.isNumber(field.defaultValue)
        ? field.defaultValue
        : Predicate.isNumber(field.min)
          ? field.min
          : 0
    case "switch":
      return Predicate.isBoolean(field.defaultValue)
        ? field.defaultValue
        : false
    case "string_array":
    case "places":
      return Array.isArray(field.defaultValue)
        ? field.defaultValue.filter((item): item is string =>
            Predicate.isString(item),
          )
        : []
    case "select": {
      const options = Array.isArray(field.options) ? field.options : []
      const first = options.find(
        (option) =>
          isPreparationRecord(option) && Predicate.isString(option.value),
      )
      return isPreparationRecord(first) ? first.value : "value"
    }
    case "object":
      return settingsSampleFromFields(settingsFormFields(field))
    case "array": {
      const defaultItem = settingsFormRecord(field.defaultItem)
      if (defaultItem) return [defaultItem]
      const item = settingsFormRecord(field.of)
      return item ? [settingsSampleFromFields(settingsFormFields(item))] : []
    }
    case "datetime_local":
      return "2026-01-01T00:00"
    case "path":
      return "/tmp/outer-settings-sample"
    case "schedule":
      return "daily"
    case "textarea":
    case "text":
      return (
        stringField(field, "defaultValue") ??
        stringField(field, "placeholder") ??
        "value"
      )
    default:
      return null
  }
}

function settingsSampleFromFields(
  fields: ReadonlyArray<PreparationRecord>,
): PreparationRecord {
  return Object.fromEntries(
    fields.flatMap((field) => {
      const key = stringField(field, "key")
      return key ? [[key, settingsSampleValue(field)] as const] : []
    }),
  )
}

function isSettingsSchema(
  value: PreparationInput,
): value is Schema.Decoder<PreparationInput> {
  return Schema.isSchema(value)
}

export function validateProviderSettingsFormSchema(input: {
  readonly providerId: string
  readonly settings: PreparationInput
}) {
  const settings = settingsFormRecord(input.settings)
  const schema = settings?.schema
  const form = settingsFormRecord(settings?.form)
  if (!schema || !form) return
  try {
    const sample = settingsSampleFromFields(settingsFormFields(form))
    const schemaDecoder =
      isPreparationRecord(schema) &&
      Predicate.hasProperty(schema, "decodeUnknownSync")
        ? schema.decodeUnknownSync
        : undefined
    if (Predicate.isFunction(schemaDecoder)) {
      schemaDecoder(sample)
    } else if (isSettingsSchema(schema)) {
      Schema.decodeUnknownSync(schema)(sample)
    } else {
      throw new Error("the settings schema is not a Schema")
    }
  } catch (error) {
    throw new Error(
      `Provider "${input.providerId}" settings form failed to decode against its schema: ${
        Predicate.isError(error) ? error.message : String(error)
      }`,
      { cause: error },
    )
  }
}

function providerCapabilityMetadata(provide: PreparationRecord) {
  if (provide.type === "processor") {
    const { tools: _tools, ...processor } = provide
    return processor
  }
  if (provide.type === "tool")
    throw new Error(
      `Tool "${preparationText(provide.id ?? provide.name ?? "")}" is a plugin tool capability; a plugin's tools are its MCP servers, so declare a managed_mcp_server for it.`,
    )
  if (provide.type === "composer_source") {
    const sourceId = preparationText(provide.sourceId ?? provide.id ?? "")
    const providerId = preparationText(provide.providerId ?? "")
    const next = { ...provide }
    return {
      ...next,
      ...includeWhen(!!sourceId, { id: sourceId, sourceId }),
      ...includeWhen(!!providerId, { providerId }),
    }
  }
  if (provide.type === "managed_mcp_server") {
    const next = { ...provide }
    const serverId = managedMcpServerIdFromRecord(next)
    delete next.targets
    if (!serverId) return next
    const targets = managedMcpServerTargetEntries(provide)
    return {
      ...next,
      serverId,
      name: preparationText(next.name ?? next.displayName ?? serverId),
      ...includeWhen(targets.length > 0, {
        targets: targets.map((target) => ({
          target: target.target,
          compiledEntry: managedMcpCompiledEntry(serverId, target.entry),
        })),
      }),
    }
  }
  if (provide.type === "managed_app_server") {
    const next = { ...provide }
    const appId = managedAppIdFromRecord(next)
    delete next.entry
    if (!appId) return next
    return {
      ...next,
      serverId: preparationText(next.serverId ?? appId),
      appId,
      ...includeWhen(
        Predicate.isString(provide.entry) && !!provide.entry.trim(),
        {
          compiledEntry: managedAppCompiledEntry(appId),
        },
      ),
    }
  }
  if (provide.type === "tool_ui") {
    const next = { ...provide }
    delete next.browserEntry
    return next
  }
  if (provide.type !== "metadata") return provide
  const metadata = isPreparationRecord(provide.metadata)
    ? record(provide.metadata)
    : null
  if (!metadata) return provide
  delete metadata.settings
  return Object.keys(metadata).length ? { ...provide, metadata } : null
}

function validateManagedMcpServerSetup(provide: PreparationRecord) {
  if (provide.setup === undefined) return
  const decoded = Schema.decodeUnknownResult(
    Schema.Struct({ permissions: SetupPermissionsDeclarationSchema }),
    { onExcessProperty: "error" },
  )(provide.setup)
  if (Result.isFailure(decoded))
    throw new Error(
      `MCP server "${preparationText(provide.serverId)}" declares an invalid setup.`,
      { cause: decoded.failure },
    )
}

function validateProcessorHarnessToolManifest(provide: PreparationRecord) {
  if (provide.harnessToolManifest === undefined) return
  const processorId = preparationText(provide.processorId ?? provide.id)
  const decoded = Schema.decodeUnknownResult(
    HarnessToolCapabilityManifestSchema,
    { onExcessProperty: "error" },
  )(provide.harnessToolManifest)
  if (Result.isFailure(decoded))
    throw new Error(
      `Processor "${processorId}" declares an invalid harness tool manifest.`,
      { cause: decoded.failure },
    )
  if (decoded.success.harnessId !== provide.harnessId)
    throw new Error(
      `Processor "${processorId}" declares a harness tool manifest for "${decoded.success.harnessId}" instead of its harness identity.`,
    )
}

export function providerCapabilitiesMetadata(
  value: PreparationInput,
): PreparationRecord[] | undefined {
  if (!Array.isArray(value)) return undefined
  const capabilities = value.flatMap((provide) => {
    if (!isPreparationRecord(provide)) {
      return []
    }
    const next = providerCapabilityMetadata(provide)
    if (
      (provide.type === "image_service" ||
        provide.type === "transcription_service") &&
      provide.execution !== undefined
    )
      Schema.decodeUnknownSync(ServiceExecutionPolicySchema, {
        onExcessProperty: "error",
      })(provide.execution)
    if (provide.type === "managed_mcp_server") {
      validateManagedMcpServerSetup(provide)
      validateManagedMcpServerTools(provide)
    }
    if (provide.type !== "processor") return next ? [next] : []
    validateProcessorHarnessToolManifest(provide)
    const processorId = provide.processorId ?? provide.id
    if (provide.tools === undefined) return next ? [next] : []
    if (typeof processorId !== "string" || processorId.trim() === "") {
      throw new Error(
        "Processor-authored tools require their owning Processor ID.",
      )
    }
    if (!Array.isArray(provide.tools)) {
      throw new Error(`Processor "${processorId}" tools must be an array.`)
    }
    const tools = provide.tools.map((tool) => {
      if (!isPreparationRecord(tool)) {
        throw new Error(
          `Processor "${processorId}" contains an invalid authored tool.`,
        )
      }
      const toolId = tool.id ?? tool.name
      if (typeof toolId !== "string" || toolId.trim() === "") {
        throw new Error(
          `Processor "${processorId}" authored tools require an ID or name.`,
        )
      }
      const capability = providerCapabilityMetadata({
        ...tool,
        type: "tool",
        processorId,
      })
      if (!capability)
        throw new Error(
          `Processor "${processorId}" authored tool metadata is unavailable.`,
        )
      return capability
    })
    return next ? [next, ...tools] : tools
  })
  return capabilities.length
    ? capabilities.map((provide) => providerCapabilityProtocolMetadata(provide))
    : undefined
}

function normalizedProtocolRef(protocol: PreparationInput, context: string) {
  const decoded = decodeProtocolRef(protocol)
  const range = decoded.range ?? protocolVersionRangeFor(decoded.version)
  const latestKnown = findProtocol(decoded.id)
  if (!latestKnown) {
    throw new Error(`${context} references unknown protocol "${decoded.id}".`)
  }
  if (!protocolVersionSatisfiesRange({ version: decoded.version, range })) {
    throw new Error(
      `${context} references protocol "${decoded.id}" version "${decoded.version}" outside its declared compatibility range "${range}".`,
    )
  }
  const registered = resolveProtocol({ id: decoded.id, range })
  if (!registered) {
    throw new Error(
      `${context} references protocol "${decoded.id}" version "${decoded.version}" range "${range}", but the registry exports incompatible version "${latestKnown.version}".`,
    )
  }
  if (!protocolVersionSatisfiesRange({ version: registered.version, range })) {
    throw new Error(
      `${context} references protocol "${decoded.id}" version "${decoded.version}" range "${range}", but the registry exports incompatible version "${registered.version}".`,
    )
  }
  return {
    id: registered.id,
    version: decoded.version,
    range,
  }
}

function providerCapabilityProtocolMetadata(provide: PreparationRecord) {
  if ("contract" in provide) {
    throw new Error(
      `Provider capability "${preparationText(provide.type ?? "unknown")}" still declares retired field "contract"; use a protocol ref instead.`,
    )
  }
  const type = Predicate.isString(provide.type) ? provide.type : ""
  if (!Schema.is(PluginProviderCapabilityTypeSchema)(type)) {
    throw new Error(
      `Provider capability type ${JSON.stringify(type || "unknown")} is not admitted by the current plugin runtime contract.`,
    )
  }
  const inferred = PROTOCOL_REF_BY_PROVIDE_TYPE.get(type)
  const protocol =
    provide.protocol !== undefined
      ? normalizedProtocolRef(
          provide.protocol,
          `Provider capability "${type || "unknown"}"`,
        )
      : inferred
        ? normalizedProtocolRef(
            inferred,
            `Provider capability "${type || "unknown"}"`,
          )
        : undefined
  if (!protocol) return provide
  const capability = {
    ...provide,
    protocol,
  }
  return capability
}

export function providerProtocolMetadata(provider: PreparationRecord) {
  if ("contract" in provider) {
    throw new Error(
      `Provider "${preparationText(provider.providerId ?? provider.id ?? "unknown")}" still declares retired field "contract"; use a protocol ref instead.`,
    )
  }
  if (provider.protocol === undefined) return provider
  return {
    ...provider,
    protocol: normalizedProtocolRef(
      provider.protocol,
      `Provider "${preparationText(provider.providerId ?? provider.id ?? "unknown")}"`,
    ),
  }
}

function providerScopePolicy(scope: PreparationInput) {
  switch (scope) {
    case "gateway":
      return "gateway-scoped"
    case "space":
      return "space-scoped"
    case "run":
      return "run-scoped"
    case "ephemeral":
      return "ephemeral-call"
    default:
      return "user-scoped"
  }
}

function restartPolicy(record: PreparationRecord) {
  return (
    record.restartPolicy ?? {
      kind: "on_failure",
      maxRestarts: 3,
    }
  )
}

function idlePolicy(record: PreparationRecord) {
  return (
    record.idlePolicy ?? {
      kind: "idle_timeout",
      idleTimeoutMs: 300_000,
    }
  )
}

function providerActivationEvents(record: PreparationRecord) {
  const explicitEvents = Array.isArray(record.activationEvents)
    ? record.activationEvents.flatMap((event) =>
        Predicate.isString(event) && event.trim() ? [event.trim()] : [],
      )
    : []
  return uniqueStrings([
    ...explicitEvents,
    ...(record.startOnGatewayStart === true ? ["onGatewayStart"] : []),
  ])
}

function providerPermissions(record: PreparationRecord) {
  return Array.isArray(record.permissions)
    ? uniqueStrings(
        record.permissions.flatMap((permission) =>
          Predicate.isString(permission) && permission.trim()
            ? [permission.trim()]
            : [],
        ),
      )
    : []
}

function artifactProviderRecord(input: {
  readonly record: PreparationRecord
  readonly bindings: ReadonlyArray<SpaceImportHelperBinding>
}) {
  const record = input.record
  const next = providerProtocolMetadata(stripAuthoringFields(record))
  if (Array.isArray(next.provides)) {
    throw new Error(
      `Provider "${String(next.providerId ?? next.id ?? "unknown")}" still declares retired provides facets; use capabilities instead.`,
    )
  }
  const providerId =
    stringField(next, "providerId") || stringField(next, "id") || null
  if (!providerId) {
    throw new Error("Prepared provider declarations must include providerId.")
  }
  next.providerId = providerId
  next.id = next.id ?? providerId
  next.runtimeMetadata = mergeProviderRuntimeMetadata({
    value: next.runtimeMetadata,
    runnerProviderRuntime: providerRunnerRuntimeMetadata(record),
  })
  const settings = serviceSettingsMetadata(next.settings)
  const capabilities = providerCapabilitiesMetadata(next.capabilities) ?? []
  delete next.settings
  delete next.provides
  delete next.capabilities
  const topLevelBinding =
    input.bindings.find((binding) => binding.topLevel) ?? null
  if (topLevelBinding) {
    next.module = topLevelBinding.module
    next.exportName = topLevelBinding.exportName
    if (topLevelBinding.specifier) next.specifier = topLevelBinding.specifier
  }
  const spaceImports = input.bindings.map((binding) =>
    stripRuntimeValues({
      ...binding.facet,
      type: "space_import",
      ...includeWhen(Predicate.isString(binding.specifier), {
        specifier: binding.specifier,
      }),
      module: binding.module,
      exportName: binding.exportName,
    }),
  )
  const providerCapabilities = [...capabilities, ...spaceImports]
  return {
    ...next,
    ...includeWhen(settings !== undefined, { settings }),
    capabilities: providerCapabilities,
    activationEvents: providerActivationEvents(next),
    scope: next.scope ?? "gateway",
    scopePolicy: providerScopePolicy(next.scope ?? "gateway"),
    idlePolicy: idlePolicy(next),
    permissions: providerPermissions(next),
    restartPolicy: restartPolicy(next),
  }
}

function artifactToolUiRecord(input: {
  packageRoot: string
  descriptorPath: string
  toolUi: PreparationRecord
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const compiledEntryPath = "assets/tool-ui/index.mjs"
    const artifactPath = path.join(input.packageRoot, compiledEntryPath)
    if (!(yield* fileSystem.exists(artifactPath))) return undefined
    const source = yield* fileSystem.readFileString(artifactPath)
    return {
      ...input.toolUi,
      schemaVersion: 1,
      protocol: ToolUiRendererProtocol.ref,
      browserEntry: compiledEntryPath,
      compiledEntry: artifactRelativePath({
        path,
        packageRoot: input.packageRoot,
        descriptorPath: input.descriptorPath,
        artifactPath,
      }),
      cacheKey: (yield* sha256Hex([source])).slice(0, 16),
    }
  })
}

function pluginSettingsFields(plugin: {
  settings?: {
    service?: { form?: PreparationRecord }
    user?: {
      form?: PreparationRecord
      settingsTarget?: PreparationRecord
      actions?: PreparationValue[]
    }
  }
}) {
  return {
    ...includeWhen(plugin.settings?.service?.form !== undefined, {
      settingsForm: plugin.settings?.service?.form,
    }),
    ...includeWhen(plugin.settings?.user?.form !== undefined, {
      userSettingsForm: plugin.settings?.user?.form,
    }),
    ...includeWhen(plugin.settings?.user?.settingsTarget !== undefined, {
      userSettingsTarget: plugin.settings?.user?.settingsTarget,
    }),
    ...includeWhen(plugin.settings?.user?.actions !== undefined, {
      userActions: plugin.settings?.user?.actions?.map(userActionMetadata),
    }),
  }
}

function preparedPresentationContributions(input: {
  packageRoot: string
  plugin: OuterPluginDefinition
  dependencyComposition: PreparationRecord
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const definitions = yield* presentationContributionDefinitions(input.plugin)
    if (definitions.length === 0) return []
    const hostBytes = yield* fileSystem.readFile(
      path.join(input.packageRoot, HOST_PLUGIN_MODULE),
    )
    const hostContentFingerprint =
      `sha256:${yield* sha256Hex([hostBytes])}` as const
    const dependencyFingerprint = yield* presentationContentAddress(
      input.dependencyComposition,
    )
    const prepared = []
    for (const definition of definitions) {
      const webBundle =
        definition.variant === "presentation_cell"
          ? yield* Effect.gen(function* () {
              const entry = presentationCellBundleEntry(
                definition.contributionId,
              )
              const bytes = yield* fileSystem.readFile(
                path.join(input.packageRoot, entry),
              )
              return {
                entry,
                contentFingerprint:
                  `sha256:${yield* sha256Hex([bytes])}` as const,
                dependencyFingerprint,
              }
            })
          : undefined
      prepared.push(
        yield* preparePresentationContribution({
          definition,
          host: {
            entry: HOST_PLUGIN_MODULE,
            contentFingerprint: hostContentFingerprint,
            dependencyFingerprint,
          },
          ...includeWhen(webBundle !== undefined, { webBundle }),
        }),
      )
    }
    return yield* validatePreparedPresentationContributionSet(prepared)
  })
}

function activationEvents(): string[] {
  return []
}

function preparedSkillDisplayName(skillId: string): string {
  return skillId
    .split(/[-_.]+/u)
    .filter(Boolean)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ")
}

function preparedContributions(input: {
  packageRoot: string
  plugin: OuterPluginDefinition
  toolCallHooks: ReadonlyArray<"before" | "after">
  promptSections: boolean
  spaceDeclarations: boolean
  services: DeclarativePluginProviders
  packageName?: string
  packageVersion?: string
  dependencyComposition: PreparationRecord
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    for (const service of input.services) {
      const capabilities = Array.isArray(service.capabilities)
        ? service.capabilities
        : []
      for (const capability of capabilities) {
        if (
          !capability ||
          !isPreparationRecord(capability) ||
          capability.type !== "metadata"
        ) {
          continue
        }
        const metadata = record(capability.metadata)
        const skills = Array.isArray(metadata.skills) ? metadata.skills : []
        if (skills.length > 0) {
          return yield* Effect.fail(
            new Error(
              "Inline provider metadata.skills is retired; place immutable skill packages under skills/<skillId>/.",
            ),
          )
        }
      }
    }
    const skillRoot = path.join(input.packageRoot, "skills")
    const preparedSkills = []
    if (yield* fileSystem.exists(skillRoot)) {
      const folded = new Set<string>()
      for (const skillId of (yield* fileSystem.readDirectory(
        skillRoot,
      )).sort()) {
        const foldedId = skillId.normalize("NFC").toLocaleLowerCase("en-US")
        if (folded.has(foldedId)) {
          return yield* Effect.fail(
            new Error(
              "Plugin skill directories contain a case or Unicode collision.",
            ),
          )
        }
        folded.add(foldedId)
        const packageRoot = path.join(skillRoot, skillId)
        const stat = yield* fileSystem.stat(packageRoot)
        if (stat.type !== "Directory") {
          return yield* Effect.fail(
            new Error(
              `Plugin skill member "skills/${skillId}" must be a directory.`,
            ),
          )
        }
        const members = yield* inventoryPreparedSkillDirectory({ packageRoot })
        const document = members.find((member) => member.path === "SKILL.md")
        if (!document) {
          return yield* Effect.fail(
            new Error(`Plugin skill "${skillId}" is missing SKILL.md.`),
          )
        }
        const frontmatter = yield* parseDeclarativeSkillFrontmatter(
          new TextDecoder("utf-8", { fatal: true }).decode(document.bytes),
        )
        preparedSkills.push(
          yield* prepareSkillEntry({
            skillId,
            owner: { kind: "plugin", ownerId: input.plugin.id },
            bundle: {
              bundleId: input.plugin.id,
              version: input.plugin.version ?? input.packageVersion ?? "0.0.0",
            },
            displayName: preparedSkillDisplayName(skillId),
            description: frontmatter.description,
            tags: [],
            members,
          }),
        )
      }
    }
    const servicesWithoutInlineSkillContent = input.services.map((service) => ({
      ...service,
      capabilities: Array.isArray(service.capabilities)
        ? service.capabilities.flatMap((capability) => {
            if (
              !capability ||
              !isPreparationRecord(capability) ||
              capability.type !== "metadata"
            ) {
              return [capability]
            }
            const metadata = {
              ...record(capability.metadata),
            }
            delete metadata.skills
            return Object.keys(metadata).length > 0
              ? [{ ...capability, metadata }]
              : []
          })
        : service.capabilities,
    }))
    const toolUiFacet = providerCapabilityEntries(input.services, "tool_ui")[0]
      ?.provide
    const toolUi = toolUiFacet
      ? yield* artifactToolUiRecord({
          packageRoot: input.packageRoot,
          descriptorPath: path.join(input.packageRoot, "contributions.json"),
          toolUi: toolUiFacet,
        })
      : undefined
    const settingsFields = pluginSettingsFields(input.plugin)
    const triggerSurface = input.plugin.triggerSurface
      ? yield* prepareTriggerSurfaceContribution(input.plugin.triggerSurface)
      : undefined
    const presentations = yield* preparedPresentationContributions({
      packageRoot: input.packageRoot,
      plugin: input.plugin,
      dependencyComposition: input.dependencyComposition,
    })
    const serviceHelperBindings = providerSpaceImportBindings(input.services)
    const services = toolUi
      ? servicesWithoutInlineSkillContent.map((service) => ({
          ...service,
          capabilities: Array.isArray(service.capabilities)
            ? service.capabilities.map((provide) =>
                provide &&
                isPreparationRecord(provide) &&
                provide.type === "tool_ui"
                  ? { ...provide, ...toolUi }
                  : provide,
              )
            : service.capabilities,
        }))
      : servicesWithoutInlineSkillContent
    return {
      settings: Object.keys(settingsFields).length ? settingsFields : undefined,
      infrastructureHostProviders: nonEmptyArray(
        (input.plugin.infrastructureHostProviders ?? []).map(record),
      ),
      placeDrivers: nonEmptyArray(
        (input.plugin.placeDrivers ?? []).map(record),
      ),
      hostPlaces: input.plugin.hostPlaces,
      scriptedModelAdapters: nonEmptyArray(
        (input.plugin.scriptedModelAdapters ?? []).map(record),
      ),
      providers: nonEmptyArray(
        services.map((service, serviceIndex) =>
          artifactProviderRecord({
            record: service,
            bindings: spaceImportBindingsFor(
              serviceHelperBindings,
              serviceIndex,
            ),
          }),
        ),
      ),
      skills: nonEmptyArray(preparedSkills),
      triggerSurface,
      requestReviewers: nonEmptyArray(input.plugin.requestReviewers ?? []),
      toolCallHooks: nonEmptyArray([...input.toolCallHooks]),
      promptSections: input.promptSections || undefined,
      staticPromptSections: input.plugin.staticPromptSections?.map(record),
      placePromptSections: input.plugin.placePromptSections?.map(record),
      spaceDeclarations: input.spaceDeclarations,
      presentations: nonEmptyArray(presentations),
      spaceDocuments: input.plugin.spaceDocuments,
      spaceView: input.plugin.spaceView,
      remoteMcpServers: nonEmptyArray(input.plugin.remoteMcpServers ?? []),
      accounts: input.plugin.accounts,
      setup: input.plugin.setup && {
        label: input.plugin.setup.label,
        ...includeWhen(input.plugin.setup.description !== undefined, {
          description: input.plugin.setup.description,
        }),
        ...includeWhen(input.plugin.setup.spaceFields !== undefined, {
          spaceFields: input.plugin.setup.spaceFields,
        }),
        ...includeWhen(input.plugin.setup.spaceAvatar === true, {
          spaceAvatar: true,
        }),
        ...includeWhen(input.plugin.setup.auto === false, { auto: false }),
        ...includeWhen(input.plugin.setup.account !== undefined, {
          account: input.plugin.setup.account,
        }),
        ...includeWhen(input.plugin.setup.steps !== undefined, {
          steps: input.plugin.setup.steps,
        }),
      },
    }
  })
}

function declaredToolCallHooks(input: {
  readonly pluginId: string
  readonly definition: unknown
}) {
  return Effect.gen(function* () {
    const hooks = Predicate.hasProperty(input.definition, "toolCallHooks")
      ? input.definition.toolCallHooks
      : undefined
    if (hooks === undefined) return []
    const phases: Array<"before" | "after"> = []
    for (const phase of ["before", "after"] as const) {
      const hook = Predicate.hasProperty(hooks, phase)
        ? hooks[phase]
        : undefined
      if (hook === undefined) continue
      if (!Predicate.isFunction(hook))
        return yield* Effect.fail(
          new Error(
            `Plugin ${input.pluginId}: its ${phase} tool-call hook must be a function.`,
          ),
        )
      phases.push(phase)
    }
    return phases
  })
}

function collectArtifactFiles(packageRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const roots = [
      "package.json",
      "bundle.json",
      "plugin.json",
      "contributions.json",
      "dist",
      "assets",
      "skills",
      "rules",
      SAVED_PROGRAMS_DIRECTORY,
    ]
    const files: string[] = []
    const visit = (
      relativePath: string,
    ): Effect.Effect<
      void,
      PlatformError.PlatformError,
      PreparePluginPlatform
    > =>
      Effect.gen(function* () {
        const absolutePath = path.join(packageRoot, relativePath)
        if (!(yield* fileSystem.exists(absolutePath))) return
        const stat = yield* fileSystem.stat(absolutePath)
        if (stat.type === "File") {
          files.push(relativePath.replace(/\\/g, "/"))
          return
        }
        if (stat.type !== "Directory") return
        for (const child of yield* fileSystem.readDirectory(absolutePath)) {
          yield* visit(path.join(relativePath, child).replace(/\\/g, "/"))
        }
      })
    for (const root of roots) {
      yield* visit(root)
    }
    return uniqueStrings(files)
  })
}

const PLATFORM_MODULE_SPECIFIERS = new Set(
  builtinModules.flatMap((specifier) => [
    specifier,
    specifier.startsWith("node:") ? specifier.slice(5) : `node:${specifier}`,
  ]),
)

const BROWSER_HOST_MODULE_SPECIFIERS = new Set([
  "/gateway/v1/apps/plugins-runtime/plugin-ui-highlight.mjs",
  "/gateway/v1/apps/plugins-runtime/react-jsx-runtime.mjs",
  "/gateway/v1/apps/plugins-runtime/react.mjs",
])

function auditPreparedModuleImports(input: {
  packageRoot: string
  artifactFiles: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    if (!bunRuntime) {
      return yield* Effect.fail(
        new Error("prepare-plugin must be run with Bun."),
      )
    }
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const artifactFiles = new Set(input.artifactFiles)
    const transpiler = new bunRuntime.Transpiler({ loader: "js" })
    const platformSpecifiers = new Set<string>()
    const siblingSpecifiers = new Set<string>()
    const browserHostSpecifiers = new Set<string>()
    for (const relativePath of input.artifactFiles) {
      if (!relativePath.endsWith(".mjs")) continue
      const absolutePath = path.join(input.packageRoot, relativePath)
      const source = yield* fileSystem.readFileString(absolutePath)
      const unresolvedDynamicCall = source.match(/\b__require\(\s*[A-Za-z_$]/)
      if (unresolvedDynamicCall) {
        return yield* Effect.fail(
          new Error(
            `Prepared module ${relativePath} retains a dynamic package lookup (${unresolvedDynamicCall[0]}).`,
          ),
        )
      }
      const specifiers = new Set(
        transpiler.scanImports(source).map((entry) => entry.path),
      )
      for (const match of source.matchAll(
        /\b__require\(\s*(["'])([^"']+)\1\s*\)/g,
      )) {
        if (match[2]) specifiers.add(match[2])
      }
      for (const specifier of specifiers) {
        if (
          PLATFORM_MODULE_SPECIFIERS.has(specifier) ||
          specifier.startsWith("bun:")
        ) {
          platformSpecifiers.add(specifier)
          continue
        }
        if (BROWSER_HOST_MODULE_SPECIFIERS.has(specifier)) {
          browserHostSpecifiers.add(specifier)
          continue
        }
        if (specifier.startsWith("./") || specifier.startsWith("../")) {
          const siblingPath = path
            .relative(
              input.packageRoot,
              path.resolve(path.dirname(absolutePath), specifier),
            )
            .replace(/\\/g, "/")
          if (
            siblingPath.startsWith("..") ||
            path.isAbsolute(siblingPath) ||
            !artifactFiles.has(siblingPath)
          ) {
            return yield* Effect.fail(
              new Error(
                `Prepared module ${relativePath} imports sibling ${specifier}, which is outside its integrity file set.`,
              ),
            )
          }
          siblingSpecifiers.add(`${relativePath}:${specifier}`)
          continue
        }
        return yield* Effect.fail(
          new Error(
            `Prepared module ${relativePath} retains forbidden ambient import ${specifier}.`,
          ),
        )
      }
    }
    return {
      platformSpecifiers: [...platformSpecifiers].sort(),
      siblingSpecifiers: [...siblingSpecifiers].sort(),
      browserHostSpecifiers: [...browserHostSpecifiers].sort(),
    }
  })
}

function writePreparedPluginIntegrity(input: {
  packageRoot: string
  manifestSource: string
  contributionsSource: string
  dependencyComposition: PreparationRecord
  triggerSurface?: PreparedTriggerSurfaceContribution
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const artifactFiles = yield* collectArtifactFiles(input.packageRoot)
    const workspaceRoot = yield* findWorkspaceRoot(input.packageRoot)
    const moduleImports = yield* auditPreparedModuleImports({
      packageRoot: input.packageRoot,
      artifactFiles,
    })
    const files: Record<string, { sha256: string; bytes: number }> = {}
    let totalBytes = 0
    for (const relativePath of artifactFiles) {
      const bytes = yield* fileSystem.readFile(
        path.join(input.packageRoot, relativePath),
      )
      yield* Effect.try({
        try: () =>
          assertPreparedArtifactHasNoWorkspaceRoot({
            relativePath,
            bytes,
            workspaceRoot,
          }),
        catch: toError,
      })
      files[relativePath] = {
        sha256: yield* sha256Hex([bytes]),
        bytes: bytes.byteLength,
      }
      totalBytes += bytes.byteLength
    }
    const manifestHash = yield* sha256Hex([input.manifestSource])
    const contributionsHash = yield* sha256Hex([input.contributionsSource])
    const artifactFingerprint = yield* sha256Hex([
      canonicalJson({
        algorithm: "sha256",
        files: Object.fromEntries(
          Object.entries(files).sort(([left], [right]) =>
            compareCanonicalText(left, right),
          ),
        ),
        manifestHash,
        contributionsHash,
        ...includeWhen(input.triggerSurface !== undefined, {
          triggerSurface: input.triggerSurface,
        }),
      }),
    ])
    const integrity: PluginIntegrityManifest = {
      schemaVersion: 2,
      algorithm: "sha256",
      artifactFingerprint,
      files,
      totalBytes,
      manifestHash,
      contributionsHash,
      ...includeWhen(input.triggerSurface !== undefined, {
        triggerSurface: input.triggerSurface,
      }),
      signature: null,
      publisher: null,
      build: {
        preparedBy: "@outer/authoring",
        ...input.dependencyComposition,
        artifactFileCount: artifactFiles.length,
        executableModuleCount: artifactFiles.filter((file) =>
          file.endsWith(".mjs"),
        ).length,
        ...moduleImports,
      },
    }
    const integritySource = jsonSource(integrity)
    yield* Effect.try({
      try: () =>
        assertPreparedArtifactHasNoWorkspaceRoot({
          relativePath: "integrity.json",
          bytes: new TextEncoder().encode(integritySource),
          workspaceRoot,
        }),
      catch: toError,
    })
    yield* fileSystem.writeFileString(
      path.join(input.packageRoot, "integrity.json"),
      integritySource,
    )
  })
}

export function auditPreparedPayloadPaths(packageRootInput: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const packageRoot = path.resolve(packageRootInput)
    const workspaceRoot = yield* findWorkspaceRoot(packageRoot)
    const integrity = record(
      yield* readJsonFile(path.join(packageRoot, "integrity.json")),
    )
    if (!isPreparationRecord(integrity.files)) {
      return yield* Effect.fail(
        new Error(
          `Prepared artifact ${packageRoot} has no integrity file roster.`,
        ),
      )
    }
    for (const relativePath of [
      ...Object.keys(integrity.files),
      "integrity.json",
    ].sort()) {
      const targetPath = yield* resolveContainedPath({
        root: packageRoot,
        relativePath,
        label: `Prepared artifact ${packageRoot} integrity entry`,
        requireExists: true,
      })
      const bytes = yield* fileSystem.readFile(targetPath)
      yield* Effect.try({
        try: () =>
          assertPreparedArtifactHasNoWorkspaceRoot({
            relativePath,
            bytes,
            workspaceRoot,
          }),
        catch: toError,
      })
    }
    return yield* Effect.void
  })
}

function packageExportTarget(
  value: PreparationInput,
  condition: "development" | "default",
) {
  if (!isPreparationRecord(value)) {
    return null
  }
  const target = value[condition]
  return Predicate.isString(target) ? target : null
}

function packageExportEntryName(key: string) {
  return key.startsWith("./") ? key.slice(2) : key
}

function packageExportArtifactEntries(exportsField: PreparationInput) {
  const exportsRecord = isPreparationRecord(exportsField) ? exportsField : {}

  return Object.entries(exportsRecord).flatMap(([key, value]) => {
    if (
      key === "." ||
      key === "./bundle.json" ||
      key === "./plugin.json" ||
      key === "./contributions.json" ||
      key === "./integrity.json" ||
      key === "./dist/*" ||
      key === "./assets/*" ||
      key.startsWith("./compiled/")
    ) {
      return []
    }

    const source = packageExportTarget(value, "development")
    const output = packageExportTarget(value, "default")
    const hasUnsafeSegment = (candidate: string) =>
      candidate
        .replace(/\\/gu, "/")
        .split("/")
        .some((segment) => segment === "..")
    if (
      !source?.startsWith("./src/") ||
      !output?.startsWith("./dist/") ||
      output.includes("*") ||
      source.includes("*") ||
      hasUnsafeSegment(source) ||
      hasUnsafeSegment(output)
    ) {
      return []
    }

    return [
      {
        key,
        label: `package export ${packageExportEntryName(key)}`,
        source,
        output,
      },
    ]
  })
}

function writeCompiledPackageExportEntries(input: {
  packageRoot: string
  artifactRoot: string
  packageManifest: PackageManifest
  hostExternals: string[]
  preparationInputs: Set<string>
  generatedOutputPaths: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const artifactPaths: string[] = []
    for (const entry of packageExportArtifactEntries(
      input.packageManifest.exports,
    )) {
      const normalizedOutput = entry.output
        .replace(/^\.\//u, "")
        .replace(/\\/gu, "/")
      if (input.generatedOutputPaths.has(normalizedOutput)) continue
      const entryPath = yield* resolveContainedPath({
        root: input.packageRoot,
        relativePath: entry.source,
        label: `Package export "${entry.key}" source`,
        requireExists: true,
      })
      const outputPath = yield* resolveContainedPath({
        root: input.artifactRoot,
        relativePath: entry.output,
        label: `Package export "${entry.key}" output`,
      })
      yield* fileSystem.makeDirectory(path.dirname(outputPath), {
        recursive: true,
      })
      yield* runBunBuild({
        label: entry.label,
        packageRoot: input.packageRoot,
        artifactRoot: input.artifactRoot,
        entryPath,
        outputPath,
        externals: input.hostExternals,
        preparationInputs: input.preparationInputs,
      })
      yield* stripBundlerSourcePathComments(outputPath, input.packageRoot)
      artifactPaths.push(outputPath)
    }
    return { artifactPaths }
  })
}

function generatedServiceHelperMetadata(input: {
  readonly pluginId: string
  readonly service: PreparationRecord
  readonly exportName: string
}) {
  const providerId =
    stringField(input.service, "providerId") ||
    stringField(input.service, "id") ||
    input.exportName
  const displayName =
    stringField(input.service, "displayName") ||
    stringField(input.service, "label") ||
    providerId
  const description =
    input.service.description === null
      ? null
      : stringField(input.service, "description") || displayName
  const service = providerProtocolMetadata(input.service)
  const capabilities =
    providerCapabilitiesMetadata(input.service.capabilities) ?? []
  const requires = Array.isArray(input.service.requires)
    ? stripRuntimeValues(input.service.requires)
    : undefined
  const metadata = {
    kind: "provider",
    providerId,
    pluginId: input.pluginId,
    displayName,
    description,
    capabilities,
    ...includeWhen(service.protocol !== undefined, {
      protocol: service.protocol,
    }),
    ...includeWhen(requires !== undefined, { requires }),
  }
  return metadata
}

function generatedServiceHelperJavaScriptSource(input: {
  readonly pluginId: string
  readonly service: PreparationRecord
  readonly exportName: string
}) {
  const metadata = generatedServiceHelperMetadata(input)
  const metadataLines = JSON.stringify(metadata, null, 2)
    .split("\n")
    .slice(1, -1)
  const objectLines = metadataLines.map((line, index) =>
    index === metadataLines.length - 1 ? `${line},` : line,
  )
  return [
    `export function ${input.exportName}(settings) {`,
    "  return {",
    ...objectLines.map((line) => `  ${line}`),
    "    ...(settings !== undefined ? { settings } : {}),",
    "  }",
    "}",
    "",
  ].join("\n")
}

function generatedSettingsTypeName(exportName: string) {
  const words = exportName
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
  const pascal = words
    .map((word) => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`)
    .join("")
  return `${pascal || "Service"}Settings`
}

function serviceSettingsFormFields(
  service: PreparationRecord,
): ReadonlyArray<PreparationRecord> {
  const settings = isPreparationRecord(service.settings)
    ? service.settings
    : null
  const form = isPreparationRecord(settings?.form) ? settings.form : null
  return Array.isArray(form?.fields)
    ? form.fields.flatMap((field) =>
        isPreparationRecord(field) ? [field] : [],
      )
    : []
}

function generatedSettingsTypeKeySource(key: string) {
  return validIdentifier(key) ? key : JSON.stringify(key)
}

function generatedSettingsSelectValueType(field: PreparationRecord) {
  const options = Array.isArray(field.options) ? field.options : []
  const values = options.flatMap((option) =>
    isPreparationRecord(option) && Predicate.isString(option.value)
      ? [JSON.stringify(option.value)]
      : [],
  )
  return values.length ? values.join(" | ") : "string"
}

function generatedSettingsObjectType(
  fields: ReadonlyArray<PreparationRecord>,
  indent: string,
): string {
  if (fields.length === 0) return "Record<string, never>"
  const childIndent = `${indent}  `
  return [
    "{",
    ...fields.flatMap((field) => {
      const key = stringField(field, "key")
      if (!key) return []
      return [
        `${childIndent}readonly ${generatedSettingsTypeKeySource(
          key,
        )}?: ${generatedSettingsFieldType(field, childIndent)}`,
      ]
    }),
    `${indent}}`,
  ].join("\n")
}

function generatedSettingsFieldType(
  field: PreparationRecord,
  indent: string,
): string {
  switch (stringField(field, "type")) {
    case "number":
      return "number"
    case "switch":
      return "boolean"
    case "string_array":
    case "places":
      return "ReadonlyArray<string>"
    case "select":
      return generatedSettingsSelectValueType(field)
    case "object": {
      const fields = Array.isArray(field.fields)
        ? field.fields.flatMap((entry) =>
            isPreparationRecord(entry) ? [entry] : [],
          )
        : []
      return generatedSettingsObjectType(fields, indent)
    }
    case "array": {
      const item = isPreparationRecord(field.of) ? field.of : null
      const fields = Array.isArray(item?.fields)
        ? item.fields.flatMap((entry) =>
            isPreparationRecord(entry) ? [entry] : [],
          )
        : []
      return `ReadonlyArray<${generatedSettingsObjectType(fields, indent)}>`
    }
    case "datetime_local":
    case "path":
    case "schedule":
    case "textarea":
    case "text":
      return "string"
    default:
      return "unknown"
  }
}

function generatedServiceSettingsTypeSource(input: {
  readonly service: PreparationRecord
  readonly exportName: string
}) {
  const typeName = generatedSettingsTypeName(input.exportName)
  const fields = serviceSettingsFormFields(input.service)
  if (fields.length === 0) {
    return `export type ${typeName} = null`
  }
  return `export type ${typeName} = ${generatedSettingsObjectType(
    fields,
    "",
  )} | null`
}

function generatedServiceHelperTypeScriptHelperSource(input: {
  readonly pluginId: string
  readonly service: PreparationRecord
  readonly exportName: string
}) {
  const metadata = generatedServiceHelperMetadata(input)
  const objectLines = generatedObjectPropertyLines(metadata, "    ")
  const settingsTypeName = generatedSettingsTypeName(input.exportName)
  const settingsParameter = `settings?: ${settingsTypeName}`
  const functionSignature = `export function ${input.exportName}(${settingsParameter}) {`
  const functionLines =
    functionSignature.length > GENERATED_SERVICE_HELPERS_LINE_WIDTH
      ? [
          `export function ${input.exportName}(`,
          `  ${settingsParameter},`,
          ") {",
        ]
      : [functionSignature]
  return [
    generatedServiceSettingsTypeSource(input),
    "",
    ...functionLines,
    "  return {",
    ...objectLines,
    "    ...(settings !== undefined ? { settings } : {}),",
    "  } as const",
    "}",
    "",
  ].join("\n")
}

function generatedObjectKeySource(key: string) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key)
}

function generatedPrimitiveLiteralSource(value: PreparationInput) {
  if (value === null) return "null"
  if (Predicate.isString(value)) return JSON.stringify(value)
  if (Predicate.isNumber(value))
    return Number.isFinite(value) ? String(value) : "null"
  if (Predicate.isBoolean(value)) return value ? "true" : "false"
  return undefined
}

function generatedLiteralSource(
  value: PreparationInput,
  indent: string,
): string {
  const primitive = generatedPrimitiveLiteralSource(value)
  if (primitive !== undefined) return primitive

  if (Array.isArray(value)) {
    if (value.length === 0) return "[]"
    const primitiveItems = value.map(generatedPrimitiveLiteralSource)
    if (primitiveItems.every((item) => item !== undefined)) {
      const inline = `[${primitiveItems.join(", ")}]`
      if (
        inline.length <= 40 &&
        indent.length + inline.length <= GENERATED_SERVICE_HELPERS_LINE_WIDTH
      ) {
        return inline
      }
    }
    const nextIndent = `${indent}  `
    return [
      "[",
      ...value.map(
        (item) => `${nextIndent}${generatedLiteralSource(item, nextIndent)},`,
      ),
      `${indent}]`,
    ].join("\n")
  }

  if (isPreparationRecord(value)) {
    const entries = Object.entries(value)
    if (entries.length === 0) return "{}"
    const nextIndent = `${indent}  `
    return [
      "{",
      ...generatedObjectPropertyLines(value, nextIndent),
      `${indent}}`,
    ].join("\n")
  }

  return "null"
}

function generatedObjectPropertyLines(
  value: PreparationRecord,
  indent: string,
) {
  return Object.entries(value).map(([key, item]) => {
    const keySource = generatedObjectKeySource(key)
    const valueSource = generatedLiteralSource(item, indent)
    const inline = `${indent}${keySource}: ${valueSource},`
    if (
      !valueSource.includes("\n") &&
      inline.length > GENERATED_SERVICE_HELPERS_LINE_WIDTH
    ) {
      return `${indent}${keySource}:\n${indent}  ${valueSource},`
    }
    return inline
  })
}

function generatedServiceHelperModuleSource(
  helpers: ReadonlyArray<{
    readonly pluginId: string
    readonly service: PreparationRecord
    readonly exportName: string
  }>,
) {
  return helpers.map(generatedServiceHelperJavaScriptSource).join("\n")
}

export function generatedServiceHelperTypeScriptSource(
  helpers: ReadonlyArray<{
    readonly pluginId: string
    readonly service: PreparationRecord
    readonly exportName: string
  }>,
) {
  return [
    GENERATED_SERVICE_HELPERS_HEADER,
    "",
    ...helpers.map(generatedServiceHelperTypeScriptHelperSource),
  ].join("\n")
}

function hasUsableGeneratedServiceHelpersExport(
  exportsField: PreparationInput,
) {
  const exportsRecord = isPreparationRecord(exportsField) ? exportsField : {}
  const entry = exportsRecord[GENERATED_SERVICE_HELPERS_EXPORT]
  return (
    isPreparationRecord(entry) &&
    Predicate.isString(entry.default) &&
    Predicate.isString(entry.development)
  )
}

function hasManagedGeneratedServiceHelpersExport(
  exportsField: PreparationInput,
) {
  const exportsRecord = isPreparationRecord(exportsField) ? exportsField : {}
  const entry = exportsRecord[GENERATED_SERVICE_HELPERS_EXPORT]
  if (!isPreparationRecord(entry)) {
    return false
  }
  return (
    entry.default ===
      packageExportPathTarget(GENERATED_SERVICE_HELPERS_MODULE) &&
    entry.development ===
      packageExportPathTarget(GENERATED_SERVICE_HELPERS_SOURCE_MODULE)
  )
}

function writeGeneratedServiceHelperEntries(input: {
  readonly packageRoot: string
  readonly generateSourceHelpers: boolean
  readonly pluginId: string
  readonly services: DeclarativePluginProviders
  readonly bindings: ReadonlyArray<SpaceImportHelperBinding>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const groups = new Map<string, SpaceImportHelperBinding[]>()
    for (const binding of input.bindings) {
      if (!binding.generated) continue
      const group = groups.get(binding.module) ?? []
      group.push(binding)
      groups.set(binding.module, group)
    }
    const artifactPaths: string[] = []
    let defaultModule:
      | {
          readonly module: string
          readonly source?: string
        }
      | undefined
    for (const [modulePath, bindings] of groups) {
      if (
        !modulePath.startsWith("dist/") ||
        modulePath.includes("..") ||
        path.isAbsolute(modulePath)
      ) {
        return yield* Effect.fail(
          new Error(
            `Generated service helper module "${modulePath}" must be inside dist/.`,
          ),
        )
      }
      const outputPath = path.join(input.packageRoot, modulePath)
      yield* fileSystem.makeDirectory(path.dirname(outputPath), {
        recursive: true,
      })
      const helpers = bindings.map((binding) => ({
        pluginId: input.pluginId,
        service: input.services[binding.serviceIndex] ?? {},
        exportName: binding.exportName,
      }))
      const source = generatedServiceHelperModuleSource(helpers)
      yield* fileSystem.writeFileString(outputPath, source)
      artifactPaths.push(outputPath)
      const shouldWriteSourceHelpers =
        input.generateSourceHelpers &&
        modulePath === GENERATED_SERVICE_HELPERS_MODULE
      if (shouldWriteSourceHelpers) {
        const sourceOutputPath = path.join(
          input.packageRoot,
          GENERATED_SERVICE_HELPERS_SOURCE_MODULE,
        )
        yield* fileSystem.makeDirectory(path.dirname(sourceOutputPath), {
          recursive: true,
        })
        yield* fileSystem.writeFileString(
          sourceOutputPath,
          generatedServiceHelperTypeScriptSource(helpers),
        )
      }
      if (modulePath === GENERATED_SERVICE_HELPERS_MODULE) {
        defaultModule = {
          module: modulePath,
          ...includeWhen(shouldWriteSourceHelpers, {
            source: GENERATED_SERVICE_HELPERS_SOURCE_MODULE,
          }),
        }
      }
    }
    return { artifactPaths, defaultModule }
  })
}

function artifactPackageExports(
  exportsField: PreparationInput,
  serviceHelpersExport?: { readonly module: string; readonly source?: string },
) {
  const exportsRecord = isPreparationRecord(exportsField) ? exportsField : {}
  const filteredExports = Object.fromEntries(
    Object.entries(exportsRecord)
      .filter(
        ([key]) => key !== "./compiled/*" && !key.startsWith("./compiled/"),
      )
      .map(([key, value]) => [
        key,
        key === "." && isPreparationRecord(value)
          ? Object.fromEntries(
              Object.entries(value).filter(
                ([condition, target]) =>
                  condition !== "default" ||
                  !(
                    Predicate.isString(target) &&
                    target.startsWith("./compiled/")
                  ),
              ),
            )
          : value,
      ]),
  )
  const generatedServiceHelpersExport =
    serviceHelpersExport &&
    !hasUsableGeneratedServiceHelpersExport(filteredExports)
      ? {
          [GENERATED_SERVICE_HELPERS_EXPORT]: {
            ...includeWhen(Predicate.isString(serviceHelpersExport.source), {
              types: packageExportPathTarget(serviceHelpersExport.source ?? ""),
              development: packageExportPathTarget(
                serviceHelpersExport.source ?? "",
              ),
            }),
            default: packageExportPathTarget(serviceHelpersExport.module),
          },
        }
      : {}
  return {
    ...filteredExports,
    ".": {
      ...record(filteredExports["."]),
      default: "./dist/index.mjs",
    },
    ...generatedServiceHelpersExport,
    "./bundle.json": "./bundle.json",
    "./plugin.json": "./plugin.json",
    "./contributions.json": "./contributions.json",
    "./integrity.json": "./integrity.json",
    "./dist/*": "./dist/*",
    "./assets/*": "./assets/*",
  }
}

function writePackageArtifactExports(input: {
  readonly packageJsonPath: string
  readonly packageManifest: PackageManifest
  readonly serviceHelpersExport?: {
    readonly module: string
    readonly source?: string
  }
}) {
  return Effect.gen(function* () {
    yield* writeFileStringAtomically(
      input.packageJsonPath,
      `${JSON.stringify(
        stripRuntimeValues({
          ...pluginArtifactPackageManifest(input.packageManifest),
          exports: artifactPackageExports(
            input.packageManifest.exports,
            input.serviceHelpersExport,
          ),
        }),
        null,
        2,
      )}\n`,
    )
  })
}

function preparePluginArtifact(
  packageRootInput: string,
  options: {
    readonly artifactRoot: string
    readonly preparationReceiptContext?: PluginPreparationReceiptContext
    readonly preparationBuildContext?: PluginPreparationBuildContext
  },
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const packageRoot = path.resolve(packageRootInput ?? process.cwd())
    const artifactRoot = options.artifactRoot
    const preparationBuildContext =
      options?.preparationBuildContext ?? createPluginPreparationBuildContext()
    const preparationReceiptContext =
      options?.preparationReceiptContext ??
      (yield* createPluginPreparationReceiptContext(packageRoot))
    const preparationInputs = new Set<string>()
    const packageJsonPath = path.join(packageRoot, "package.json")
    const packageJson = yield* readJsonFile(packageJsonPath)
    if (!isPackageManifest(packageJson))
      return yield* Effect.fail(
        new Error(`${packageJsonPath} is not a package manifest.`),
      )
    const packageManifest = packageJson
    const entryPath = path.join(packageRoot, "src", "index.ts")
    const module = yield* Effect.promise(
      () => import(`${fileUrlFromPath(entryPath)}?prepare=${Date.now()}`),
    )
    const pluginExport = record(module).default
    if (!isPluginDefinition(pluginExport)) {
      return yield* Effect.fail(
        new Error(
          "Plugin package entry must default export definePlugin(...).",
        ),
      )
    }
    const plugin: OuterPluginDefinition = pluginExport
    yield* requireDeclaredImageFile({
      packageRoot,
      pluginId: plugin.id,
      image: plugin.image,
    })
    const toolCallHooks = yield* declaredToolCallHooks({
      pluginId: plugin.id,
      definition: Predicate.hasProperty(module, "default")
        ? module.default
        : undefined,
    })
    const runtimePackProvisions = yield* validateRuntimePackProvisionSet(
      plugin.runtimePackProvisions ?? [],
    ).pipe(
      Effect.mapError(
        (cause) =>
          new Error("Plugin runtime-pack provisions are invalid.", { cause }),
      ),
    )
    for (const provision of runtimePackProvisions) {
      if (provision.provider.providerId !== plugin.id) {
        return yield* Effect.fail(
          new Error(
            `Plugin ${plugin.id} cannot claim runtime-pack provision ${provision.packId} for provider ${provision.provider.providerId}.`,
          ),
        )
      }
    }
    const vmSetup = yield* preparePluginVmSetup({
      plugin,
      provisions: runtimePackProvisions,
    })
    const computerSetup = yield* preparePluginComputerSetup(plugin)
    const privateNetwork =
      plugin.privateNetwork === undefined
        ? undefined
        : yield* Schema.decodeUnknownEffect(PluginPrivateNetworkSchema, {
            onExcessProperty: "error",
          })(plugin.privateNetwork)
    const networkOption =
      plugin.networkOption === undefined
        ? undefined
        : yield* Schema.decodeUnknownEffect(PluginNetworkOptionSchema, {
            onExcessProperty: "error",
          })(plugin.networkOption)
    if (
      networkOption !== undefined &&
      Result.isFailure(
        Schema.decodeUnknownResult(NetworkOptionIdSchema)(plugin.id),
      )
    )
      return yield* Effect.fail(
        new Error(
          `Plugin ${plugin.id} declares a network option, whose id is the plugin's id, so the id must be lowercase letters, digits and hyphens, at most 48 characters.`,
        ),
      )
    const runtimePackPackageVersionLocks =
      yield* prepareRuntimePackPackageVersionLocks({
        plugin,
        provisions: runtimePackProvisions,
        packageManifest,
        context: preparationReceiptContext,
      })
    for (const service of plugin.providers) {
      validateProviderSettingsFormSchema({
        providerId: service.providerId,
        settings: service.settings,
      })
    }
    const dependencyResolver = preparationReceiptContext.dependencyResolver
    if (!dependencyResolver) {
      return yield* Effect.fail(
        new Error("Plugin preparation dependency resolver is unavailable."),
      )
    }
    const dependencyMetadata = dependencyResolver.normalizeDependencyMetadata(
      record(packageManifest),
    )

    const resolvers = configResolvingProviders(
      Predicate.hasProperty(module, "default") ? module.default : undefined,
    )
    const services = plugin.providers.map((provider) => ({
      ...record(provider),
      ...includeWhen(
        resolvers.has(preparationText(provider.providerId ?? provider.id)),
        { resolvesConfig: true },
      ),
    }))
    for (const service of services) {
      const refusal = pluginToolRefusal({
        pluginId: plugin.id,
        capabilities: service.capabilities,
      })
      if (refusal !== undefined) return yield* Effect.fail(new Error(refusal))
    }
    const preparedArtifacts = yield* writePreparedArtifactFiles({
      packageRoot,
      artifactRoot,
      plugin,
      services,
      entryPath,
      packageManifest,
      dependencyMetadata,
      preparationInputs,
      buildContext: preparationBuildContext,
    }).pipe(
      Effect.provideService(PluginBuildAssets, plugin.prepare?.assets ?? []),
    )
    const sidecars = yield* prepareSidecarPayloads({
      packageRoot,
      artifactRoot,
      sidecars: plugin.sidecars,
    })
    const contributions = yield* preparedContributions({
      packageRoot: artifactRoot,
      plugin,
      toolCallHooks,
      promptSections:
        Predicate.hasProperty(module, "default") &&
        isPluginDefinition(module.default) &&
        typeof module.default.promptSections === "function",
      spaceDeclarations:
        Predicate.hasProperty(module, "default") &&
        isPluginDefinition(module.default) &&
        typeof module.default.declare === "function",
      services,
      packageName: packageManifest.name,
      packageVersion: packageManifest.version,
      dependencyComposition: preparedArtifacts.dependencyComposition,
    })
    const contributionsManifest: PluginContributionsManifest = {
      schemaVersion: 4,
      pluginId: plugin.id,
      activationEvents: activationEvents(),
      contributes: contributions,
    }
    const contributionsSource = jsonSource(contributionsManifest)
    const requirements = yield* decodePluginRequirements(plugin)
    const declaredHost: {
      -readonly [K in keyof PluginHostDeclarations]: PluginHostDeclarations[K]
    } = {}
    if (plugin.credentialOperationAdapters !== undefined)
      declaredHost.credentialOperationAdapters =
        plugin.credentialOperationAdapters
    if (plugin.credentialHttpAdapters !== undefined)
      declaredHost.credentialHttpAdapters = plugin.credentialHttpAdapters
    const hostDeclarations = yield* Schema.decodeUnknownEffect(
      PluginHostDeclarationsSchema,
      { onExcessProperty: "error" },
    )(declaredHost)
    const declaredManifest: PluginManifest = {
      ...hostDeclarations,
      ...requirements,
      schemaVersion: 4,
      id: plugin.id,
      displayName: plugin.displayName,
      description: plugin.description,
      version: plugin.version ?? packageManifest.version,
      engine: { outer: "^1.0.0" },
      protocol: {
        name: PLUGIN_API_NAME,
        version: OUTER_PLUGIN_API_VERSION,
      },
      entrypoint: "dist/index.mjs",
      permissions: [],
      ...includeWhen(privateNetwork !== undefined, { privateNetwork }),
      ...includeWhen(networkOption !== undefined, { networkOption }),
      ...includeWhen(plugin.image !== null, {
        image: plugin.image ?? "outer",
      }),
      ...includeWhen(
        providerCapabilityEntries(services, "tool_ui").length > 0,
        { assets: { toolUi: "assets/tool-ui/index.mjs" } },
      ),
      ...includeWhen(sidecars.length > 0, {
        sidecars,
      }),
      ...includeWhen(!!plugin.runtimePacks && plugin.runtimePacks.length > 0, {
        runtimePacks: plugin.runtimePacks,
      }),
      ...includeWhen(runtimePackProvisions.length > 0, {
        runtimePackProvisions,
      }),
      ...includeWhen(runtimePackPackageVersionLocks.length > 0, {
        runtimePackPackageVersionLocks,
      }),
    }
    const setUpManifest: PluginManifest =
      vmSetup === undefined
        ? declaredManifest
        : { ...declaredManifest, vmSetup }
    const manifest: PluginManifest =
      computerSetup === undefined
        ? setUpManifest
        : { ...setUpManifest, computerSetup }
    const manifestSource = jsonSource(manifest)
    yield* fileSystem.writeFileString(
      path.join(artifactRoot, "plugin.json"),
      manifestSource,
    )
    yield* fileSystem.writeFileString(
      path.join(artifactRoot, "contributions.json"),
      contributionsSource,
    )
    // The marketplace unit of distribution: one bundle wrapping this prepared
    // artifact as a provider_code payload rooted at the package itself.
    yield* fileSystem.writeFileString(
      path.join(artifactRoot, "bundle.json"),
      jsonSource({
        schemaVersion: 1,
        id: plugin.id,
        displayName: plugin.displayName,
        description: plugin.description,
        version: manifest.version,
        engine: manifest.engine,
        payloads: [
          {
            kind: "provider_code",
            id: plugin.id,
            artifact: manifest,
            contributionsPath: "contributions.json",
            integrityPath: "integrity.json",
            metadata: { packagePath: "." },
          },
        ],
        ...includeWhen(Predicate.isString(manifest.image), {
          image: manifest.image,
        }),
      }),
    )
    yield* writePackageArtifactExports({
      packageJsonPath: path.join(artifactRoot, "package.json"),
      packageManifest,
      serviceHelpersExport: preparedArtifacts.serviceHelpersExport,
    })
    yield* formatPreparedManifestSources(artifactRoot)
    const formattedManifestSource = yield* fileSystem.readFileString(
      path.join(artifactRoot, "plugin.json"),
    )
    const formattedContributionsSource = yield* fileSystem.readFileString(
      path.join(artifactRoot, "contributions.json"),
    )
    const preparationReceipt = yield* createPluginPreparationReceipt({
      packageRoot,
      bundlerInputPaths: preparationInputs,
      context: preparationReceiptContext,
    })
    yield* writePreparedPluginIntegrity({
      packageRoot: artifactRoot,
      manifestSource: formattedManifestSource,
      contributionsSource: formattedContributionsSource,
      dependencyComposition: preparedArtifacts.dependencyComposition,
      triggerSurface: contributions.triggerSurface,
    })
    return preparationReceipt
  })
}

export function preparePluginPackage(
  packageRootInput?: string,
  options?: {
    readonly preparationReceiptContext?: PluginPreparationReceiptContext
    readonly preparationBuildContext?: PluginPreparationBuildContext
  },
) {
  return Effect.gen(function* () {
    const path = yield* Path
    const packageRoot = path.resolve(packageRootInput ?? process.cwd())
    const fs = yield* FileSystem
    const manifestPath = path.join(packageRoot, "package.json")
    if (yield* fs.exists(manifestPath)) {
      const manifest = yield* fs.readFileString(manifestPath).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.fromJsonString(
              Schema.Struct({
                scripts: Schema.optional(
                  Schema.Struct({
                    "prepare:sidecar": Schema.optional(Schema.String),
                  }),
                ),
              }),
            ),
          ),
        ),
      )
      if (manifest.scripts?.["prepare:sidecar"]) {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const env = yield* makeHostProcessEnvironment({
          purpose: "artifact_builder",
          managedPlatform: process.env,
        }).pipe(Effect.flatMap(projectHostProcessEnvironment))
        const code = yield* spawner.exitCode(
          ChildProcess.make("bun", ["run", "prepare:sidecar"], {
            cwd: packageRoot,
            env,
            extendEnv: false,
            stdin: "ignore",
            stdout: "ignore",
            stderr: "inherit",
          }),
        )
        if (code !== 0)
          return yield* Effect.fail(
            new Error(
              `Native sidecar preparation failed for ${packageRoot} (${code}).`,
            ),
          )
        options?.preparationReceiptContext?.fileDigests?.clear()
      }
    }
    const context =
      options?.preparationReceiptContext ??
      (yield* createPluginPreparationReceiptContext(packageRoot))
    const prepared = yield* preparePluginOutput({
      packageRoot,
      context,
      build: (artifactRoot) =>
        Effect.gen(function* () {
          if (yield* isDeclarativeBundleSource(packageRoot)) {
            yield* prepareDeclarativeBundle({ packageRoot: artifactRoot })
            yield* auditPreparedPayloadPaths(artifactRoot)
            return yield* createPluginPreparationReceipt({
              packageRoot,
              context,
              bundlerInputPaths: new Set(),
            })
          }
          return yield* preparePluginArtifact(packageRoot, {
            artifactRoot,
            preparationReceiptContext: context,
            preparationBuildContext: options?.preparationBuildContext,
          })
        }),
    })
    return prepared
  })
}

class PluginOutsideWorkspaceError extends Schema.TaggedError<PluginOutsideWorkspaceError>()(
  "PluginOutsideWorkspaceError",
  { message: Schema.String },
) {}

function refuseFolderOutsideWorkspace(packageRootInput: string) {
  return Effect.gen(function* () {
    const path = yield* Path
    const fileSystem = yield* FileSystem
    const workspaceRoot = yield* fileSystem.realPath(
      yield* findWorkspaceRoot(import.meta.dir),
    )
    const packageRoot = path.resolve(packageRootInput)
    const canonicalRoot = yield* fileSystem
      .realPath(packageRoot)
      .pipe(Effect.orElseSucceed(() => packageRoot))
    const relative = path.relative(workspaceRoot, canonicalRoot)
    if (!relative.startsWith("..") && !path.isAbsolute(relative))
      return packageRoot
    return yield* new PluginOutsideWorkspaceError({
      message: `${packageRoot} is outside this Outer checkout (${workspaceRoot}), and prepare-plugin.ts prepares only a plugin inside it, such as capabilities/plugins/<plugin-name>. A plugin in its own folder needs no preparing: add the folder that holds it in Outer's plugin settings with Add local plugin (productPlugins.folders.change), which loads it from source. To prepare it here, move it under capabilities/plugins/.`,
    })
  })
}

const program = refuseFolderOutsideWorkspace(
  process.argv[2] ?? process.cwd(),
).pipe(Effect.flatMap((packageRoot) => preparePluginPackage(packageRoot)))

function isCliEntryPoint() {
  const scriptPath = process.argv[1]
  return scriptPath ? fileUrlFromPath(scriptPath) === import.meta.url : false
}

export function runPreparePluginCli() {
  return Effect.runPromise(
    program.pipe(
      Effect.provide(NodeServices.layer),
      Effect.provide(NodeFileSystem.layer),
      Effect.provide(NodePath.layer),
      Effect.provide(NodeCrypto.layer),
    ),
  )
}

if (isCliEntryPoint()) {
  runPreparePluginCli()
    .then((result) => {
      console.log(result.artifactRoot)
    })
    .catch((error) => {
      console.error(Predicate.isError(error) ? error.message : String(error))
      process.exitCode = 1
    })
}
