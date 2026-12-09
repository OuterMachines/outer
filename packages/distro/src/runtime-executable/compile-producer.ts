import {
  TUI_COMPATIBILITY_POLICY_VERSION,
  TUI_CREDENTIAL_SCHEMA_VERSION,
  TUI_CURRENT_LOCAL_SCHEMA_VERSION,
  TUI_GATEWAY_SUPERVISOR_CONTRACT_VERSION,
} from "@outer/gate/contracts/terminal-companion-release"
import {
  signDarwinNativeHelperResources,
  stageNativeHelperResources,
  verifyNativeHelperRoster,
  verifyReleasedNativeHelper,
} from "#outer/runtime-executable/native-helper-resources"
import {
  resolveRuntimeTargetResource,
  namePlaceRuntimes,
  stageRuntimeTargetResources,
} from "#outer/runtime-executable/runtime-target-resources"
import { isLinuxMuslExecutable } from "@outer/services/runtime-executable"
import { PLUGIN_API_VERSION } from "@outer/gate/contracts/plugin-runtime-services"
import { CONTRACT_REVISION } from "@outer/gate/contracts/contract-revision"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { builtinModules } from "node:module"
import {
  canonicalRendererPublicConfigText,
  decodeRendererPublicConfigDocument,
} from "@outer/services/renderer-public-config"
import { CryptoHasher } from "bun"
import {
  Data,
  Effect,
  Exit,
  Fiber,
  Layer,
  Schema,
  Semaphore,
  Stream,
  type Types,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import type { PlatformError } from "effect/PlatformError"
import { verifyPortableArtifactFile } from "#outer/runtime-executable/portable-artifact-inventory"
import {
  type EmbeddedProductDistribution,
  loadProductDistributionFile,
  type ProductDistribution,
  resolvePluginHostDeclarations,
  validateRequiredSchedulerProvider,
} from "#outer/distribution/product-distribution"
import { marketplaceAddressIssue } from "#outer/distribution/hosted-marketplace"
import {
  bundledClientVersion,
  releaseCarriesBundledClient,
} from "#outer/runtime-packs/provision-sources"
import {
  type HostedUpdateSettings,
  HostedUpdateSettingsSchema,
} from "#outer/fleet/hosted-release-note"
import { createPublicKey } from "node:crypto"
import {
  canonicalReleaseJson,
  canonicalReleaseJsonText,
} from "#outer/evidence/release-canonical-json"
import type { CanonicalJsonInput } from "@outer/utils/canonical-json"
import { compileDistroCurrentSchema } from "#outer/database/current-schema/roster"
import {
  type PluginIntegrity,
  PluginIntegritySchema,
} from "#outer/plugins/artifact-schemas"
import {
  type BuiltInBundleFingerprint,
  type DistroCurrentSchemaBaseline,
  DistroCurrentSchemaBaselineSchema,
  decodeEmbeddedWebShellManifest,
  decodeGatewayExecutableReleaseCatalog,
  decodeGatewayExecutableReleaseManifest,
  decodeGatewayExecutableTarget,
  type EmbeddedWebAsset,
  type EmbeddedWebShellManifest,
  GATEWAY_EXECUTABLE_COMPILE_CONFIGURATION_VERSION,
  GATEWAY_EXECUTABLE_RELEASE_CATALOG_SCHEMA_VERSION,
  GATEWAY_EXECUTABLE_RELEASE_MANIFEST_SCHEMA_VERSION,
  type GatewayExecutableBuildGraphSchema,
  type GatewayExecutableCompileConfiguration,
  type GatewayExecutableReleaseCatalog,
  type GatewayExecutableReleaseManifest,
  type GatewayExecutableRuntimeIdentityInput,
  type GatewayExecutableTarget,
  gatewayExecutableTargetConfiguration,
  SUPPORTED_GATEWAY_EXECUTABLE_TARGETS,
  type TerminalCompanionReleaseAsset,
  type TerminalCompanionReleaseManifest,
  TerminalCompanionReleaseManifestSchema,
  RELEASED_EXEC_SERVER_RELATIVE_PATH,
  type ReleasedExecServer,
  type ReleasedNativeHelper,
  DISTRO_CURRENT_SCHEMA_BASELINE_SCHEMA_VERSION,
  EMBEDDED_WEB_SHELL_SCHEMA_VERSION,
  TERMINAL_COMPANION_RELEASE_SCHEMA_VERSION,
} from "#outer/runtime-executable/release"
import * as BunServices from "@outer/utils/bun-services"

const RELEASE_ENTRYPOINT =
  "packages/distro/src/runtime-executable/entrypoint.ts" as const
const EMBEDDED_WEB_ENTRY_DOCUMENT = "/index.html" as const
const COMPILED_SHELL_PARSER_FILES = [
  "web-tree-sitter.wasm",
  "tree-sitter-bash.wasm",
] as const
const GATEWAY_EXECUTABLE_COMPILE_ENTRYPOINT =
  "outer:runtime-executable-entrypoint"
const GATEWAY_EXECUTABLE_ENTRYPOINT_MODULE_SPECIFIERS = {
  trustedBoundary: "outer:runtime-executable-module:trusted-boundary" as const,
  embeddedWebAssets:
    "outer:runtime-executable-module:embedded-web-assets" as const,
  productDistribution:
    "outer:runtime-executable-module:product-distribution" as const,
  runtimeEntrypoint: "outer:runtime-executable-module:entrypoint" as const,
  runtimePlatform: "outer:runtime-executable-module:platform" as const,
}
const OPENTUI_NATIVE_PACKAGE_SPECIFIER_PATTERN =
  /^@opentui\/core-(?:darwin|linux|win32)-(?:arm64|x64)(?:-musl)?$/

const RUN_INLINE_WORKER_SOURCE_MODULE =
  /[\\/]node_modules[\\/]run[\\/]dist[\\/]runtime[\\/]worker-source\.js$/u
const RUN_INLINE_WORKER_SOURCE_FILE =
  "outer:runtime-executable-run-worker-source" as const
const RUN_INLINE_WORKER_SOURCE_SUFFIX = ".source.txt"
const HELD_EGRESS_FORWARDER_BUNDLE_MODULE =
  /[\\/]held-egress-forwarder-bundle\.ts$/u
const HELD_EGRESS_FORWARDER_ENTRYPOINT =
  "packages/distro/src/egress/held-egress-forwarder.ts" as const
const HELD_EGRESS_FORWARDER_BUNDLE_FILE =
  "outer:runtime-executable-held-egress-forwarder" as const
const HISTORY_RUNNER_BUNDLE_MODULE = /[\\/]history-runner-bundle\.ts$/u
const HISTORY_RUNNER_ENTRYPOINT =
  "packages/distro/src/history/history-runner.ts" as const
const HISTORY_RUNNER_BUNDLE_FILE =
  "outer:runtime-executable-history-runner" as const
const EMBEDDED_PRODUCT_DISTRIBUTION_COMPILE_SPECIFIER =
  "outer:runtime-executable-embedded-product-distribution" as const

function embeddedWebAssetCompileSpecifier(index: number) {
  return `outer:runtime-executable-embedded-web-asset:${String(index).padStart(4, "0")}`
}

type GatewayExecutableBuildGraph = Schema.Schema.Type<
  typeof GatewayExecutableBuildGraphSchema
>

type BuiltInBundleInput = {
  readonly identity: BuiltInBundleFingerprint
  readonly sourceRoot: string
  readonly integrity: PluginIntegrity
}

type DistroCurrentSchemaBaselineInput = {
  readonly document: DistroCurrentSchemaBaseline
  readonly bytes: Uint8Array
  readonly manifest: GatewayExecutableReleaseManifest["databaseBaseline"]
}

type TerminalCompanionReleaseAssetInput = {
  readonly asset: TerminalCompanionReleaseAsset
  readonly sourcePath: string
}

type TerminalCompanionReleaseInput = {
  readonly manifest: TerminalCompanionReleaseManifest
  readonly assets: ReadonlyArray<TerminalCompanionReleaseAssetInput>
}

const GATEWAY_EXECUTABLE_NATIVE_ARTIFACTS: ReadonlyArray<string> = []

function gatewayExecutableNativeArtifactFindings(input: {
  readonly declared: ReadonlyArray<string>
  readonly graphPaths: ReadonlyArray<string>
}) {
  const nativeGraphPaths = new Set(
    input.graphPaths.filter((graphPath) => graphPath.endsWith(".node")),
  )
  const declared = new Set(input.declared)
  return {
    omitted: [...declared].filter(
      (artifact) => !nativeGraphPaths.has(artifact),
    ),
    undeclared: [...nativeGraphPaths].filter(
      (graphPath) => !declared.has(graphPath),
    ),
  }
}

type DarwinCodeSigningOptions = {
  readonly identity: string
  readonly timestamp: boolean
}

type GatewayExecutableCompileOptions = {
  readonly bundleOptionalPlugins?: boolean
  readonly runtimePacksOnly?: boolean
  readonly hostedMarketplace?: boolean
  readonly marketplaceCatalogUrl?: string
  readonly hostedUpdates?: HostedUpdateSettings | undefined
  readonly releaseAssetsUrl?: string | undefined
  readonly placeSigningKeySha256?: string | undefined
  readonly runtimeTargets?: ReadonlyArray<GatewayExecutableTarget>
  readonly trustedBoundaryModule?: string | undefined
  readonly hostedReleaseRoots?: ReadonlyArray<string>
  readonly darwinSigning?: DarwinCodeSigningOptions | undefined
  readonly repositoryRoot: string
  readonly distributionFile: string
  readonly distributionRoot: string
  readonly preparationReportPath: string
  readonly preparationAuthorityRoot: string
  readonly outputRoot: string
  readonly releaseVersion: string
  readonly sourceRevision: string
  readonly targets: ReadonlyArray<GatewayExecutableTarget>
  readonly buildWeb: boolean
  readonly singleCompile?: boolean
  readonly targetConcurrency?: number | undefined
}

const PreparedProductPluginArtifactAuthoritySchema = Schema.Struct({
  relativePath: Schema.String,
  authorityRelativeRoot: Schema.String,
  roles: Schema.Array(Schema.Literals(["built-in", "marketplace"])),
  artifactKind: Schema.Literals(["plugin", "declarative"]),
  integritySchemaVersion: Schema.Literals([1, 2]),
  artifactFingerprint: Schema.String,
  integritySha256: Schema.String,
  integrityMode: Schema.Literal("0644"),
  contributionsSha256: Schema.NullOr(Schema.String),
  fileCount: Schema.Number,
  directoryCount: Schema.Number,
  logicalBytes: Schema.Number,
  fileRosterSha256: Schema.String,
  directoryRosterSha256: Schema.String,
})

const PreparedProductPluginAuthoritySchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.prepared-product-plugin-authority.v1"),
  productId: Schema.String,
  distributionRelativePath: Schema.String,
  distributionCount: Schema.Number,
  marketplaceCount: Schema.Number,
  overlapCount: Schema.Number,
  artifactCount: Schema.Number,
  builtInArtifactCount: Schema.Number,
  authorityFileCount: Schema.Number,
  authorityDirectoryCount: Schema.Number,
  authorityLogicalBytes: Schema.Number,
  authorityTreeSha256: Schema.String,
  artifactAuthoritySha256: Schema.String,
  builtInArtifactAuthoritySha256: Schema.String,
  artifacts: Schema.Array(PreparedProductPluginArtifactAuthoritySchema),
})

export class GatewayExecutableCompileError extends Data.TaggedError(
  "GatewayExecutableCompileError",
)<{
  readonly code:
    | "compile_input_invalid"
    | "compile_target_invalid"
    | "compile_command_failed"
    | "compile_web_shell_invalid"
    | "compile_bundle_catalog_invalid"
    | "compile_bun_failed"
    | "compile_output_invalid"
    | "compile_nondeterministic"
  readonly message: string
  readonly details?: unknown
}> {}

function sha256(input: Uint8Array | string): `sha256:${string}` {
  return `sha256:${new CryptoHasher("sha256").update(input).digest("hex")}`
}

function canonicalJsonFileBytes(value: CanonicalJsonInput): Uint8Array {
  return new TextEncoder().encode(`${canonicalReleaseJsonText(value)}\n`)
}

function inventoryDistroCurrentSchemaBaseline() {
  return Effect.gen(function* () {
    const bundle = yield* compileDistroCurrentSchema()
    const document = yield* Schema.decodeUnknownEffect(
      DistroCurrentSchemaBaselineSchema,
      { onExcessProperty: "error" },
    )({
      schemaVersion: DISTRO_CURRENT_SCHEMA_BASELINE_SCHEMA_VERSION,
      schemaId: bundle.schemaId,
      generation: bundle.generation,
      catalogFingerprint: bundle.catalogFingerprint,
      catalog: bundle.catalog,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_input_invalid",
            message: "The Distro current-schema baseline is invalid.",
            details: cause,
          }),
      ),
    )
    const bytes = canonicalJsonFileBytes(document)
    return {
      document,
      bytes,
      manifest: {
        relativePath: "resources/database/current-schema.json",
        schemaId: document.schemaId,
        generation: document.generation,
        objectCount: document.catalog.length,
        byteCount: bytes.byteLength,
        sha256: sha256(bytes),
        catalogFingerprint: document.catalogFingerprint,
      },
    } satisfies DistroCurrentSchemaBaselineInput
  })
}

function stageDistroCurrentSchemaBaseline(input: {
  readonly targetRoot: string
  readonly baseline: DistroCurrentSchemaBaselineInput
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const targetPath = path.join(
      input.targetRoot,
      input.baseline.manifest.relativePath,
    )
    yield* fileSystem.makeDirectory(path.dirname(targetPath), {
      recursive: true,
    })
    yield* fileSystem.writeFile(targetPath, input.baseline.bytes)
  })
}

function codesignDarwinBinary(input: {
  readonly repositoryRoot: string
  readonly filePath: string
  readonly identity: string
  readonly timestamp: boolean
  readonly hardenedRuntime: boolean
  readonly identifier?: string
  readonly entitlementsPath?: string
}) {
  return runCommand({
    argv: [
      "/usr/bin/codesign",
      "--force",
      "--sign",
      input.identity,
      ...(input.hardenedRuntime ? ["--options", "runtime"] : []),
      ...(input.identifier === undefined
        ? []
        : ["--identifier", input.identifier]),
      ...(input.entitlementsPath === undefined
        ? []
        : ["--entitlements", input.entitlementsPath]),
      input.timestamp ? "--timestamp" : "--timestamp=none",
      input.filePath,
    ],
    cwd: input.repositoryRoot,
  }).pipe(
    Effect.andThen(
      runCommand({
        argv: ["/usr/bin/codesign", "--verify", "--strict", input.filePath],
        cwd: input.repositoryRoot,
      }),
    ),
    Effect.asVoid,
  )
}

function signDarwinGatewayTarget(input: {
  readonly repositoryRoot: string
  readonly targetRoot: string
  readonly executablePath: string
  readonly execServer: ReleasedExecServer
  readonly terminalCompanion: TerminalCompanionReleaseInput
  readonly nativeHelpers: ReadonlyArray<ReleasedNativeHelper>
  readonly signing: DarwinCodeSigningOptions
  readonly withCodesignLock: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    if (process.platform !== "darwin") {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: "Darwin Gateway code signing requires macOS.",
        }),
      )
    }
    const entitlementsPath = path.join(
      input.repositoryRoot,
      "scripts",
      "lib",
      "bun-binary-entitlements.plist",
    )
    if (!(yield* fileSystem.exists(entitlementsPath))) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: `Bun binary entitlements file is missing at ${entitlementsPath}.`,
        }),
      )
    }
    yield* input.withCodesignLock(
      codesignDarwinBinary({
        repositoryRoot: input.repositoryRoot,
        filePath: input.executablePath,
        identity: input.signing.identity,
        timestamp: input.signing.timestamp,
        hardenedRuntime: true,
        identifier: "outer.gateway",
        entitlementsPath,
      }),
    )
    const execServerPath = path.join(
      input.targetRoot,
      input.execServer.relativePath,
    )
    yield* input.withCodesignLock(
      codesignDarwinBinary({
        repositoryRoot: input.repositoryRoot,
        filePath: execServerPath,
        identity: input.signing.identity,
        timestamp: input.signing.timestamp,
        hardenedRuntime: true,
      }),
    )
    const signedTerminalAssets: Array<TerminalCompanionReleaseAsset> = []
    const signedTerminalPaths: Array<string> = []
    for (const asset of input.terminalCompanion.manifest.assets) {
      if (asset.kind !== "native-library") {
        signedTerminalAssets.push(asset)
        continue
      }
      const relativePath = `${input.terminalCompanion.manifest.releaseRelativeRoot}/${asset.relativePath}`
      const assetPath = path.join(input.targetRoot, relativePath)
      yield* input.withCodesignLock(
        codesignDarwinBinary({
          repositoryRoot: input.repositoryRoot,
          filePath: assetPath,
          identity: input.signing.identity,
          timestamp: input.signing.timestamp,
          hardenedRuntime: false,
        }),
      )
      yield* fileSystem.chmod(assetPath, 0o644)
      const bytes = yield* fileSystem.readFile(assetPath)
      signedTerminalAssets.push({
        ...asset,
        byteCount: bytes.byteLength,
        sha256: sha256(bytes),
      })
      signedTerminalPaths.push(relativePath)
    }
    const terminalCompanionManifest = yield* Schema.decodeUnknownEffect(
      TerminalCompanionReleaseManifestSchema,
      { onExcessProperty: "error" },
    )({
      ...input.terminalCompanion.manifest,
      assets: signedTerminalAssets,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message:
              "Signed terminal companion release manifest failed validation.",
            details: cause,
          }),
      ),
    )
    const signedHelpers = yield* signDarwinNativeHelperResources({
      targetRoot: input.targetRoot,
      resources: input.nativeHelpers,
      signExecutable: (filePath) =>
        input.withCodesignLock(
          codesignDarwinBinary({
            repositoryRoot: input.repositoryRoot,
            filePath,
            identity: input.signing.identity,
            timestamp: input.signing.timestamp,
            hardenedRuntime: true,
          }),
        ),
    })
    const signedExecutableBytes = yield* fileSystem.readFile(
      input.executablePath,
    )
    const signedExecServerBytes = yield* fileSystem.readFile(execServerPath)
    const signingEnvelopeInventory = [
      ...new Set([
        "bin/outer",
        input.execServer.relativePath,
        ...signedTerminalPaths,
        ...signedHelpers.signedRelativePaths,
      ]),
    ].sort((left, right) => left.localeCompare(right))
    return {
      executableByteCount: signedExecutableBytes.byteLength,
      signedSha256: sha256(signedExecutableBytes),
      execServer: {
        relativePath: input.execServer.relativePath,
        byteCount: signedExecServerBytes.byteLength,
        sha256: sha256(signedExecServerBytes),
      } satisfies ReleasedExecServer,
      terminalCompanionManifest,
      nativeHelpers: signedHelpers.resources,
      signingEnvelopeInventory,
    }
  })
}

function stageExecServerResource(input: {
  readonly repositoryRoot: string
  readonly targetRoot: string
  readonly platform: "darwin" | "linux"
  readonly architecture: "arm64" | "x64"
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const outputPath = path.join(
      input.targetRoot,
      RELEASED_EXEC_SERVER_RELATIVE_PATH,
    )
    yield* fileSystem.makeDirectory(path.dirname(outputPath), {
      recursive: true,
    })
    yield* runCommand({
      argv: [
        "/usr/bin/env",
        `GOOS=${input.platform}`,
        `GOARCH=${input.architecture === "x64" ? "amd64" : "arm64"}`,
        "CGO_ENABLED=0",
        "GOENV=off",
        "GOTOOLCHAIN=go1.27.5",
        "go",
        "build",
        "-trimpath",
        "-buildvcs=false",
        "-o",
        outputPath,
        ".",
      ],
      cwd: path.join(input.repositoryRoot, "packages/exec-server/native"),
    })
    const bytes = yield* fileSystem.readFile(outputPath)
    return {
      relativePath: RELEASED_EXEC_SERVER_RELATIVE_PATH,
      byteCount: bytes.byteLength,
      sha256: sha256(bytes),
    } satisfies ReleasedExecServer
  })
}

function normalizedRelativePath(path: Path, root: string, file: string) {
  return path.relative(root, file).split(path.sep).join("/")
}

function parseJson(input: {
  readonly source: string
  readonly logicalPath: string
}) {
  return Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
    input.source,
  ).pipe(
    Effect.mapError(
      (cause) =>
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: `${input.logicalPath} is not valid JSON.`,
          details: cause,
        }),
    ),
  )
}

const PackageIdentitySchema = Schema.Struct({
  name: Schema.Trim.check(Schema.isMinLength(1)),
  version: Schema.Trim.check(Schema.isMinLength(1)),
})

const TERMINAL_COMPANION_TARGET_CONFIGURATIONS = {
  "bun-darwin-arm64": {
    packageName: "@opentui/core-darwin-arm64",
    fileName: "libopentui.dylib",
    credentialBackend: "macos_keychain",
  },
  "bun-darwin-x64": {
    packageName: "@opentui/core-darwin-x64",
    fileName: "libopentui.dylib",
    credentialBackend: "macos_keychain",
  },
  "bun-darwin-x64-baseline": {
    packageName: "@opentui/core-darwin-x64",
    fileName: "libopentui.dylib",
    credentialBackend: "macos_keychain",
  },
  "bun-linux-arm64": {
    packageName: "@opentui/core-linux-arm64",
    fileName: "libopentui.so",
    credentialBackend: "linux_secret_service",
  },
  "bun-linux-arm64-musl": {
    packageName: "@opentui/core-linux-arm64-musl",
    fileName: "libopentui.so",
    credentialBackend: "linux_secret_service",
  },
  "bun-linux-x64": {
    packageName: "@opentui/core-linux-x64",
    fileName: "libopentui.so",
    credentialBackend: "linux_secret_service",
  },
  "bun-linux-x64-musl": {
    packageName: "@opentui/core-linux-x64-musl",
    fileName: "libopentui.so",
    credentialBackend: "linux_secret_service",
  },
  "bun-linux-x64-baseline": {
    packageName: "@opentui/core-linux-x64",
    fileName: "libopentui.so",
    credentialBackend: "linux_secret_service",
  },
} satisfies Readonly<
  Record<
    GatewayExecutableTarget,
    {
      readonly packageName: string
      readonly fileName: "libopentui.dylib" | "libopentui.so"
      readonly credentialBackend: "linux_secret_service" | "macos_keychain"
    }
  >
>

function terminalCompanionTargetConfiguration(target: GatewayExecutableTarget) {
  return TERMINAL_COMPANION_TARGET_CONFIGURATIONS[target]
}

function readPackageIdentity(packageJsonPath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const source = yield* fileSystem.readFileString(packageJsonPath)
    const value = yield* parseJson({
      source,
      logicalPath: packageJsonPath,
    })
    return yield* Schema.decodeUnknownEffect(PackageIdentitySchema, {
      onExcessProperty: "preserve",
    })(value).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_input_invalid",
            message: `Package identity ${packageJsonPath} is invalid.`,
            details: cause,
          }),
      ),
    )
  })
}

function resolvePackageEntry(input: {
  readonly packageName: string
  readonly resolveFrom: string
  readonly target: GatewayExecutableTarget
}) {
  return Effect.try({
    try: () => Bun.resolveSync(input.packageName, input.resolveFrom),
    catch: (cause) =>
      new GatewayExecutableCompileError({
        code: "compile_target_invalid",
        message: `Terminal companion target ${input.target} requires ${input.packageName}.`,
        details: cause,
      }),
  })
}

/**
 * The terminal companion installs its local store from one compiled current
 * schema; this names that schema (id and generation) instead of a shipped
 * migration folder.
 */

export function inventoryTerminalCompanionRelease(input: {
  readonly repositoryRoot: string
  readonly productId: string
  readonly target: GatewayExecutableTarget
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const tuiRoot = path.join(input.repositoryRoot, "products", "tui")
    const native = terminalCompanionTargetConfiguration(input.target)
    const tuiPackage = yield* readPackageIdentity(
      path.join(tuiRoot, "package.json"),
    )
    const sdkPackage = yield* readPackageIdentity(
      path.join(input.repositoryRoot, "packages", "sdk", "package.json"),
    )
    const opentuiEntry = yield* resolvePackageEntry({
      packageName: "@opentui/core",
      resolveFrom: tuiRoot,
      target: input.target,
    })
    const opentuiPackage = yield* readPackageIdentity(
      path.join(path.dirname(opentuiEntry), "package.json"),
    )
    const parserWorkerPath = yield* resolvePackageEntry({
      packageName: "@opentui/core/parser.worker",
      resolveFrom: tuiRoot,
      target: input.target,
    })
    const bunStoreRoot = path.join(input.repositoryRoot, "node_modules", ".bun")
    const nativeStorePrefix = `${native.packageName.replace("/", "+")}@${opentuiPackage.version}`
    const nativeStoreEntries = (yield* fileSystem.readDirectory(bunStoreRoot))
      .filter(
        (entry) =>
          entry === nativeStorePrefix ||
          entry.startsWith(`${nativeStorePrefix}+`),
      )
      .sort((left, right) => left.localeCompare(right))
    if (nativeStoreEntries.length !== 1) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_target_invalid",
          message: `Terminal companion target ${input.target} requires one exact ${native.packageName}@${opentuiPackage.version} package.`,
        }),
      )
    }
    const nativeRoot = path.join(
      bunStoreRoot,
      nativeStoreEntries[0]!,
      "node_modules",
      native.packageName,
    )
    const nativePackage = yield* readPackageIdentity(
      path.join(nativeRoot, "package.json"),
    )
    const nativeLibraryPath = path.join(nativeRoot, native.fileName)
    if (!(yield* fileSystem.exists(nativeLibraryPath))) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_target_invalid",
          message: `Terminal companion target ${input.target} is missing ${native.packageName}/${native.fileName}.`,
        }),
      )
    }
    const parserWorkerBytes = yield* fileSystem.readFile(parserWorkerPath)
    const nativeLibraryBytes = yield* fileSystem.readFile(nativeLibraryPath)
    const assets: TerminalCompanionReleaseAssetInput[] = [
      {
        sourcePath: nativeLibraryPath,
        asset: {
          kind: "native-library" as const,
          relativePath: `native/${native.fileName}`,
          byteCount: nativeLibraryBytes.byteLength,
          sha256: sha256(nativeLibraryBytes),
          mode: "0644" as const,
        },
      },
      {
        sourcePath: parserWorkerPath,
        asset: {
          kind: "parser-worker" as const,
          relativePath: "parser/parser.worker.js",
          byteCount: parserWorkerBytes.byteLength,
          sha256: sha256(parserWorkerBytes),
          mode: "0644" as const,
        },
      },
    ].sort((left, right) =>
      left.asset.relativePath.localeCompare(right.asset.relativePath),
    )
    const manifest = yield* Schema.decodeUnknownEffect(
      TerminalCompanionReleaseManifestSchema,
      { onExcessProperty: "error" },
    )({
      schemaVersion: TERMINAL_COMPANION_RELEASE_SCHEMA_VERSION,
      releaseRelativeRoot: "resources/tui",
      productId: input.productId,
      tuiVersion: tuiPackage.version,
      sdkVersion: sdkPackage.version,
      gatewayContractVersion: String(CONTRACT_REVISION),
      compatibilityPolicyVersion: TUI_COMPATIBILITY_POLICY_VERSION,
      supervisorContractVersion: TUI_GATEWAY_SUPERVISOR_CONTRACT_VERSION,
      opentuiPackage: opentuiPackage.name,
      opentuiVersion: opentuiPackage.version,
      nativePackage: nativePackage.name,
      nativePackageVersion: nativePackage.version,
      credentialBackend: native.credentialBackend,
      credentialSchemaVersion: TUI_CREDENTIAL_SCHEMA_VERSION,
      localSchemaVersion: TUI_CURRENT_LOCAL_SCHEMA_VERSION,
      buildVariant: "production",
      target: input.target,
      assets: assets.map(({ asset }) => asset),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_input_invalid",
            message: `Terminal companion release metadata for ${input.target} is invalid.`,
            details: cause,
          }),
      ),
    )
    return { manifest, assets } satisfies TerminalCompanionReleaseInput
  })
}

function runCommand(input: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const [command, ...args] = input.argv
      if (!command) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_command_failed",
            message: "The compile producer received an empty command.",
          }),
        )
      }
      const process = yield* spawnProjectedCommand(
        makeProjectedCommand(command, args, {
          cwd: input.cwd,
          stdin: "ignore",
          environmentProjection: Effect.runSync(
            makeHostProcessEnvironment({
              purpose: "artifact_builder",
              launchDeclaration: compileProducerEnvironment(),
            }),
          ),
        }),
      )
      const stdoutFiber = yield* Stream.mkString(
        Stream.decodeText(process.stdout),
      ).pipe(Effect.forkScoped)
      const stderrFiber = yield* Stream.mkString(
        Stream.decodeText(process.stderr),
      ).pipe(Effect.forkScoped)
      const exitCode = Number(yield* process.exitCode)
      const stdout = yield* Fiber.join(stdoutFiber)
      const stderr = yield* Fiber.join(stderrFiber)
      if (exitCode !== 0) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_command_failed",
            message: `${input.argv.join(" ")} exited ${exitCode}: ${stderr.trim().slice(-8_000)}`,
            details: { stdout, stderr },
          }),
        )
      }
      return { stdout, stderr }
    }),
  )
}

type CompileProducerEnvironment = {
  PATH: string
  HOME?: string
  TMPDIR?: string
  XDG_CACHE_HOME?: string
  NPM_CONFIG_CACHE?: string
  CI?: string
  FORCE_COLOR?: string
  NO_COLOR?: string
}

function compileProducerEnvironment(): CompileProducerEnvironment {
  const environment: CompileProducerEnvironment = {
    PATH:
      process.env.PATH ??
      "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  }
  for (const key of [
    "HOME",
    "TMPDIR",
    "XDG_CACHE_HOME",
    "NPM_CONFIG_CACHE",
    "CI",
    "FORCE_COLOR",
    "NO_COLOR",
  ] as const) {
    const value = process.env[key]
    if (value !== undefined) environment[key] = value
  }
  return environment
}

function prepareProductPluginAuthority(input: {
  readonly repositoryRoot: string
  readonly distributionFile: string
  readonly distributionRoot: string
  readonly preparationReportPath: string
  readonly preparationAuthorityRoot: string
  readonly outputRoot: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const reportPath = path.resolve(input.preparationReportPath)
    const authorityRoot = path.resolve(input.preparationAuthorityRoot)
    const relativeToOutput = path.relative(
      path.resolve(input.outputRoot),
      reportPath,
    )
    if (
      !relativeToOutput ||
      (!relativeToOutput.startsWith("..") && !path.isAbsolute(relativeToOutput))
    ) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message:
            "The prepared-product authority report must remain outside the compiled release root.",
        }),
      )
    }
    if (yield* fileSystem.exists(reportPath)) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: `The prepared-product authority report already exists: ${reportPath}`,
        }),
      )
    }
    const authorityRelativeToOutput = path.relative(
      path.resolve(input.outputRoot),
      authorityRoot,
    )
    if (
      !authorityRelativeToOutput ||
      (!authorityRelativeToOutput.startsWith("..") &&
        !path.isAbsolute(authorityRelativeToOutput))
    ) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message:
            "The prepared-product authority root must remain outside the compiled release root.",
        }),
      )
    }
    if (yield* fileSystem.exists(authorityRoot)) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: `The prepared-product authority root already exists: ${authorityRoot}`,
        }),
      )
    }
    yield* runCommand({
      argv: [
        "bun",
        path.join(
          input.repositoryRoot,
          "scripts/prepare-product-plugin-artifacts.mjs",
        ),
        input.distributionFile,
        input.distributionRoot,
        "--output-report",
        reportPath,
        "--authority-root",
        authorityRoot,
      ],
      cwd: input.repositoryRoot,
    })
    const source = yield* fileSystem.readFileString(reportPath).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_bundle_catalog_invalid",
            message: "The canonical product preparation report is unreadable.",
            details: cause,
          }),
      ),
    )
    const value = yield* parseJson({
      source,
      logicalPath: reportPath,
    })
    const report = yield* Schema.decodeUnknownEffect(
      PreparedProductPluginAuthoritySchema,
    )(value, { onExcessProperty: "error" }).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_bundle_catalog_invalid",
            message: "The canonical product preparation report is malformed.",
            details: cause,
          }),
      ),
    )
    return report
  })
}

function preparedProductPluginAuthorityAggregateHashes(
  artifacts: ReadonlyArray<
    Schema.Schema.Type<typeof PreparedProductPluginArtifactAuthoritySchema>
  >,
) {
  const builtInArtifacts = artifacts.filter((artifact) =>
    artifact.roles.includes("built-in"),
  )
  return {
    artifactAuthoritySha256: sha256(canonicalReleaseJson(artifacts)).slice(
      "sha256:".length,
    ),
    builtInArtifactAuthoritySha256: sha256(
      canonicalReleaseJson(builtInArtifacts),
    ).slice("sha256:".length),
  }
}

function verifyPreparedProductPluginAuthority(input: {
  readonly authority: Schema.Schema.Type<
    typeof PreparedProductPluginAuthoritySchema
  >
  readonly distribution: ProductDistribution
  readonly distributionFile: string
  readonly distributionRoot: string
  readonly builtInBundleInputs: ReadonlyArray<BuiltInBundleInput>
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const expectedDistributionRelativePath = normalizedRelativePath(
      path,
      path.resolve(input.distributionRoot),
      path.resolve(input.distributionFile),
    )
    const artifacts = [...input.authority.artifacts]
    const relativePaths = artifacts.map((artifact) => artifact.relativePath)
    const builtInArtifacts = artifacts.filter((artifact) =>
      artifact.roles.includes("built-in"),
    )
    const marketplaceArtifacts = artifacts.filter((artifact) =>
      artifact.roles.includes("marketplace"),
    )
    const overlapArtifacts = artifacts.filter(
      (artifact) =>
        artifact.roles.includes("built-in") &&
        artifact.roles.includes("marketplace"),
    )
    const rolesAreCanonical = artifacts.every((artifact) => {
      const roles = JSON.stringify(artifact.roles)
      return (
        roles === JSON.stringify(["built-in"]) ||
        roles === JSON.stringify(["marketplace"]) ||
        roles === JSON.stringify(["built-in", "marketplace"])
      )
    })
    const artifactIdentitiesAreCanonical = artifacts.every(
      (artifact) =>
        /^[a-f0-9]{64}$/.test(artifact.artifactFingerprint) &&
        /^[a-f0-9]{64}$/.test(artifact.integritySha256) &&
        ((artifact.artifactKind === "plugin" &&
          artifact.integritySchemaVersion === 2 &&
          typeof artifact.contributionsSha256 === "string" &&
          /^[a-f0-9]{64}$/.test(artifact.contributionsSha256)) ||
          (artifact.artifactKind === "declarative" &&
            artifact.integritySchemaVersion === 1 &&
            artifact.contributionsSha256 === null)),
    )
    const { artifactAuthoritySha256, builtInArtifactAuthoritySha256 } =
      preparedProductPluginAuthorityAggregateHashes(artifacts)
    const authorityIsCoherent =
      input.authority.productId === input.distribution.identity.id &&
      input.authority.distributionRelativePath ===
        expectedDistributionRelativePath &&
      input.authority.distributionCount === input.distribution.plugins.length &&
      input.authority.distributionCount === builtInArtifacts.length &&
      input.authority.marketplaceCount === marketplaceArtifacts.length &&
      input.authority.overlapCount === overlapArtifacts.length &&
      input.authority.artifactCount === artifacts.length &&
      input.authority.builtInArtifactCount === builtInArtifacts.length &&
      builtInArtifacts.length === input.builtInBundleInputs.length &&
      new Set(relativePaths).size === relativePaths.length &&
      new Set(artifacts.map((artifact) => artifact.authorityRelativeRoot))
        .size === artifacts.length &&
      artifacts.every(
        (artifact) =>
          artifact.authorityRelativeRoot ===
          `bundles/${artifact.artifactFingerprint}`,
      ) &&
      rolesAreCanonical &&
      artifactIdentitiesAreCanonical &&
      relativePaths.join("\n") ===
        [...relativePaths]
          .sort((left, right) => left.localeCompare(right))
          .join("\n") &&
      input.authority.artifactAuthoritySha256 === artifactAuthoritySha256 &&
      input.authority.builtInArtifactAuthoritySha256 ===
        builtInArtifactAuthoritySha256 &&
      Number.isSafeInteger(input.authority.authorityFileCount) &&
      (artifacts.length === 0
        ? input.authority.authorityFileCount === 0
        : input.authority.authorityFileCount > 0) &&
      Number.isSafeInteger(input.authority.authorityDirectoryCount) &&
      input.authority.authorityDirectoryCount > 0 &&
      Number.isSafeInteger(input.authority.authorityLogicalBytes) &&
      (artifacts.length === 0
        ? input.authority.authorityLogicalBytes === 0
        : input.authority.authorityLogicalBytes > 0) &&
      /^[a-f0-9]{64}$/.test(input.authority.authorityTreeSha256)
    if (!authorityIsCoherent) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_bundle_catalog_invalid",
          message:
            "The canonical product preparation authority does not match the declared distribution.",
        }),
      )
    }
    const authorityByRoot = new Map(
      builtInArtifacts.map((artifact) => [artifact.relativePath, artifact]),
    )
    for (const bundle of input.builtInBundleInputs) {
      const relativeRoot = normalizedRelativePath(
        path,
        path.resolve(input.distributionRoot),
        path.resolve(bundle.sourceRoot),
      )
      const authority = authorityByRoot.get(relativeRoot)
      if (
        !authority ||
        authority.artifactFingerprint !==
          bundle.identity.artifactFingerprint.slice("sha256:".length) ||
        authority.integritySha256 !==
          bundle.identity.integritySha256.slice("sha256:".length) ||
        authority.integrityMode !== "0644" ||
        authority.artifactKind !== "plugin" ||
        authority.integritySchemaVersion !== 2 ||
        typeof authority.contributionsSha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(authority.contributionsSha256) ||
        !/^[a-f0-9]{64}$/.test(authority.fileRosterSha256) ||
        !Number.isSafeInteger(authority.fileCount) ||
        authority.fileCount <= 0 ||
        !Number.isSafeInteger(authority.directoryCount) ||
        authority.directoryCount < 0 ||
        !Number.isSafeInteger(authority.logicalBytes) ||
        authority.logicalBytes <= 0 ||
        !/^[a-f0-9]{64}$/.test(authority.directoryRosterSha256)
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_bundle_catalog_invalid",
            message: `Prepared product plugin ${bundle.identity.pluginId} does not match the canonical preparation authority.`,
          }),
        )
      }
    }
    return yield* Effect.void
  })
}

function listRegularFiles(input: {
  readonly root: string
  readonly invalidCode: "compile_web_shell_invalid" | "compile_output_invalid"
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    if (!(yield* fileSystem.exists(input.root))) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: input.invalidCode,
          message: `Required release root ${input.root} does not exist.`,
        }),
      )
    }
    const files: string[] = []
    const visit = (
      current: string,
    ): Effect.Effect<void, GatewayExecutableCompileError | PlatformError> =>
      Effect.gen(function* () {
        const info = yield* fileSystem.stat(current)
        if (info.type === "File") {
          files.push(current)
          return yield* Effect.void
        }
        if (info.type !== "Directory") {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: input.invalidCode,
              message: `Release input ${current} is not a regular file or directory.`,
            }),
          )
        }
        for (const entry of (yield* fileSystem.readDirectory(current)).sort(
          (left, right) => left.localeCompare(right),
        )) {
          yield* visit(path.join(current, entry))
        }
        return yield* Effect.void
      })
    yield* visit(input.root)
    return files.sort((left, right) => left.localeCompare(right))
  })
}

function inventoryEmbeddedWebShell(webRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root = path.resolve(webRoot)
    const files = yield* listRegularFiles({
      root,
      invalidCode: "compile_web_shell_invalid",
    })
    const assets: EmbeddedWebAsset[] = []
    let rendererPublicConfigSha256: `sha256:${string}` | null = null
    for (const file of files) {
      const sourceRelativePath = normalizedRelativePath(path, root, file)
      const routePath = `/${sourceRelativePath}`
      if (
        routePath.startsWith("/assets/") &&
        !/-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/.test(routePath)
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_web_shell_invalid",
            message: `Browser-shell asset ${routePath} is not content-hashed.`,
          }),
        )
      }
      const bytes = yield* fileSystem.readFile(file)
      if (bytes.byteLength === 0) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_web_shell_invalid",
            message: `Browser-shell asset ${routePath} is empty.`,
          }),
        )
      }
      if (sourceRelativePath === "renderer-public-config.json") {
        const decoded = yield* Effect.try({
          try: () => {
            const source = new TextDecoder("utf-8", { fatal: true }).decode(
              bytes,
            )
            return {
              source,
              document: decodeRendererPublicConfigDocument(JSON.parse(source)),
            }
          },
          catch: (cause) =>
            new GatewayExecutableCompileError({
              code: "compile_web_shell_invalid",
              message:
                "The embedded renderer public configuration is malformed.",
              details: cause,
            }),
        })
        if (
          canonicalRendererPublicConfigText(decoded.document) !== decoded.source
        ) {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_web_shell_invalid",
              message:
                "The embedded renderer public configuration is not canonical.",
            }),
          )
        }
        rendererPublicConfigSha256 = sha256(bytes)
      }
      assets.push({
        routePath,
        sourceRelativePath,
        byteCount: bytes.byteLength,
        sha256: sha256(bytes),
      })
    }
    if (
      !assets.some((asset) => asset.routePath === EMBEDDED_WEB_ENTRY_DOCUMENT)
    ) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_web_shell_invalid",
          message: "The browser-shell build does not contain /index.html.",
        }),
      )
    }
    if (!rendererPublicConfigSha256) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_web_shell_invalid",
          message:
            "The browser-shell build does not contain renderer-public-config.json.",
        }),
      )
    }
    const totalBytes = assets.reduce((sum, asset) => sum + asset.byteCount, 0)
    return yield* decodeEmbeddedWebShellManifest({
      schemaVersion: EMBEDDED_WEB_SHELL_SCHEMA_VERSION,
      sha256: sha256(canonicalReleaseJsonText(assets)),
      assetCount: assets.length,
      totalBytes,
      entryDocumentRoute: EMBEDDED_WEB_ENTRY_DOCUMENT,
      assets,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_web_shell_invalid",
            message: "The browser-shell inventory does not satisfy its schema.",
            details: cause,
          }),
      ),
    )
  })
}

function inventoryBuiltInBundleInputs(distribution: ProductDistribution) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const inputs: BuiltInBundleInput[] = []
    for (const plugin of distribution.plugins) {
      const integrityBytes = yield* fileSystem.readFile(
        `${plugin.sourceRoot}/integrity.json`,
      )
      const artifactFingerprint = plugin.integrity.artifactFingerprint
      const pluginProtocolVersion = plugin.pluginJson.protocol.version
      const declaredBytes = Object.values(plugin.integrity.files).reduce(
        (total, file) => total + file.bytes,
        0,
      )
      if (
        !/^[a-f0-9]{64}$/.test(artifactFingerprint) ||
        !pluginProtocolVersion.trim() ||
        declaredBytes !== plugin.integrity.totalBytes ||
        Object.values(plugin.integrity.files).some(
          (file) => !/^[a-f0-9]{64}$/.test(file.sha256),
        )
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_bundle_catalog_invalid",
            message: `Product plugin ${plugin.packageName} has inconsistent prepared identity.`,
          }),
        )
      }
      inputs.push({
        identity: {
          packageName: plugin.packageName,
          pluginId: plugin.pluginJson.id,
          pluginRuntimeProtocolVersion: pluginProtocolVersion,
          artifactFingerprint: `sha256:${artifactFingerprint}`,
          integritySha256: sha256(integrityBytes),
        },
        sourceRoot: plugin.sourceRoot,
        integrity: plugin.integrity,
      })
    }
    return inputs
  })
}

function containedArtifactPath(input: {
  readonly path: Path
  readonly root: string
  readonly relativePath: string
}) {
  const normalized = input.relativePath.replace(/\\/g, "/")
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.split("/").some((segment) => segment === "..")
  ) {
    throw new GatewayExecutableCompileError({
      code: "compile_bundle_catalog_invalid",
      message: `Prepared artifact path ${input.relativePath} is not a contained relative path.`,
    })
  }
  const root = input.path.resolve(input.root)
  const resolved = input.path.resolve(root, normalized)
  if (resolved !== root && !resolved.startsWith(`${root}${input.path.sep}`)) {
    throw new GatewayExecutableCompileError({
      code: "compile_bundle_catalog_invalid",
      message: `Prepared artifact path ${input.relativePath} escapes its root.`,
    })
  }
  return resolved
}

function expectedBundleFiles(input: BuiltInBundleInput) {
  return [...Object.keys(input.integrity.files), "integrity.json"].sort(
    (left, right) => left.localeCompare(right),
  )
}

function stageBuiltInBundleResources(input: {
  readonly targetRoot: string
  readonly bundles: ReadonlyArray<BuiltInBundleInput>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    for (const bundle of input.bundles) {
      const expectedModes = new Map<string, number>()
      const fingerprint = bundle.identity.artifactFingerprint.slice(
        "sha256:".length,
      )
      const resourceRoot = path.join(
        input.targetRoot,
        "resources",
        "bundles",
        fingerprint,
      )
      for (const relativePath of expectedBundleFiles(bundle)) {
        const sourcePath = containedArtifactPath({
          path,
          root: bundle.sourceRoot,
          relativePath,
        })
        const targetPath = containedArtifactPath({
          path,
          root: resourceRoot,
          relativePath,
        })
        const isSymbolicLink = yield* Effect.match(
          fileSystem.readLink(sourcePath),
          { onFailure: () => false, onSuccess: () => true },
        )
        if (isSymbolicLink) {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_bundle_catalog_invalid",
              message: `Prepared artifact ${bundle.identity.packageName} contains symbolic link ${relativePath}.`,
            }),
          )
        }
        const bytes = yield* fileSystem.readFile(sourcePath)
        const sourceStat = yield* fileSystem.stat(sourcePath)
        if (sourceStat.type !== "File") {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_bundle_catalog_invalid",
              message: `Prepared artifact ${bundle.identity.packageName} contains non-file ${relativePath}.`,
            }),
          )
        }
        const canonicalMode = (sourceStat.mode & 0o111) === 0 ? 0o644 : 0o755
        expectedModes.set(relativePath, canonicalMode)
        const expected =
          relativePath === "integrity.json"
            ? {
                bytes: bytes.byteLength,
                sha256: bundle.identity.integritySha256,
              }
            : {
                bytes: bundle.integrity.files[relativePath]!.bytes,
                sha256:
                  `sha256:${bundle.integrity.files[relativePath]!.sha256}` as const,
              }
        if (
          bytes.byteLength !== expected.bytes ||
          sha256(bytes) !== expected.sha256
        ) {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_bundle_catalog_invalid",
              message: `Prepared artifact ${bundle.identity.packageName} changed at ${relativePath}.`,
            }),
          )
        }
        const targetDirectory = path.dirname(targetPath)
        yield* fileSystem.makeDirectory(targetDirectory, {
          recursive: true,
        })
        let canonicalDirectory = targetDirectory
        while (canonicalDirectory.startsWith(resourceRoot)) {
          yield* fileSystem.chmod(canonicalDirectory, 0o755)
          if (canonicalDirectory === resourceRoot) break
          canonicalDirectory = path.dirname(canonicalDirectory)
        }
        yield* fileSystem.copyFile(sourcePath, targetPath)
        yield* fileSystem.chmod(targetPath, canonicalMode)
        const copied = yield* fileSystem.readFile(targetPath)
        if (
          copied.byteLength !== bytes.byteLength ||
          sha256(copied) !== sha256(bytes)
        ) {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_output_invalid",
              message: `Release bootstrap resource ${relativePath} changed while copying ${bundle.identity.packageName}.`,
            }),
          )
        }
      }
      const actualFiles = (yield* listRegularFiles({
        root: resourceRoot,
        invalidCode: "compile_output_invalid",
      })).map((file) => normalizedRelativePath(path, resourceRoot, file))
      if (
        canonicalReleaseJsonText(actualFiles) !==
        canonicalReleaseJsonText(expectedBundleFiles(bundle))
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release bundle ${bundle.identity.packageName} has an unexpected copied file roster.`,
          }),
        )
      }
      const expectedDirectories = new Set<string>([resourceRoot])
      for (const relativePath of expectedBundleFiles(bundle)) {
        const targetPath = containedArtifactPath({
          path,
          root: resourceRoot,
          relativePath,
        })
        const targetStat = yield* fileSystem.stat(targetPath)
        if (
          targetStat.type !== "File" ||
          (targetStat.mode & 0o777) !== expectedModes.get(relativePath)
        ) {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_output_invalid",
              message: `Release bundle ${bundle.identity.packageName} has a non-canonical copied mode at ${relativePath}.`,
            }),
          )
        }
        let directory = path.dirname(targetPath)
        while (directory.startsWith(resourceRoot)) {
          expectedDirectories.add(directory)
          if (directory === resourceRoot) break
          directory = path.dirname(directory)
        }
      }
      for (const directory of expectedDirectories) {
        const directoryStat = yield* fileSystem.stat(directory)
        if (
          directoryStat.type !== "Directory" ||
          (directoryStat.mode & 0o777) !== 0o755
        ) {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_output_invalid",
              message: `Release bundle ${bundle.identity.packageName} has a non-canonical copied directory mode.`,
            }),
          )
        }
      }
    }
    return yield* Effect.void
  })
}

export function stageTerminalCompanionRelease(input: {
  readonly targetRoot: string
  readonly release: TerminalCompanionReleaseInput
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const resourceRoot = path.join(
      input.targetRoot,
      input.release.manifest.releaseRelativeRoot,
    )
    for (const { asset, sourcePath } of input.release.assets) {
      const targetPath = containedArtifactPath({
        path,
        root: resourceRoot,
        relativePath: asset.relativePath,
      })
      const bytes = yield* fileSystem.readFile(sourcePath)
      const stat = yield* fileSystem.stat(sourcePath)
      if (
        stat.type !== "File" ||
        bytes.byteLength !== asset.byteCount ||
        sha256(bytes) !== asset.sha256
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_input_invalid",
            message: `Terminal companion source asset ${asset.relativePath} changed before staging.`,
          }),
        )
      }
      yield* fileSystem.makeDirectory(path.dirname(targetPath), {
        recursive: true,
      })
      yield* fileSystem.copyFile(sourcePath, targetPath)
      yield* fileSystem.chmod(targetPath, 0o644)
      const copied = yield* fileSystem.readFile(targetPath)
      const copiedStat = yield* fileSystem.stat(targetPath)
      if (
        copiedStat.type !== "File" ||
        (copiedStat.mode & 0o777) !== 0o644 ||
        copied.byteLength !== asset.byteCount ||
        sha256(copied) !== asset.sha256
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Terminal companion release asset ${asset.relativePath} changed while staging.`,
          }),
        )
      }
    }
    const actualFiles = (yield* listRegularFiles({
      root: resourceRoot,
      invalidCode: "compile_output_invalid",
    })).map((file) => normalizedRelativePath(path, resourceRoot, file))
    const expectedFiles = input.release.manifest.assets.map(
      (asset) => asset.relativePath,
    )
    if (
      canonicalReleaseJsonText(actualFiles) !==
      canonicalReleaseJsonText(expectedFiles)
    ) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_output_invalid",
          message:
            "Terminal companion release contains an undeclared or missing asset.",
        }),
      )
    }
    return yield* Effect.void
  })
}

function gatewayExecutableCompileConfiguration(
  target: GatewayExecutableTarget,
): GatewayExecutableCompileConfiguration {
  return {
    schemaVersion: GATEWAY_EXECUTABLE_COMPILE_CONFIGURATION_VERSION,
    target,
    entrypoint: RELEASE_ENTRYPOINT,
    conditions: ["development"],
    minify: {
      whitespace: true,
      syntax: true,
      identifiers: false,
    },
    bytecode: true,
    sourcemap: "none",
    autoloadDotenv: false,
    autoloadBunfig: false,
    autoloadTsconfig: false,
    autoloadPackageJson: false,
  }
}

function gatewayExecutableEntrypointModules(input: {
  readonly path: Path
  readonly repositoryRoot: string
  readonly trustedBoundaryModule?: string
}): ReadonlyArray<readonly [string, string]> {
  const { path, repositoryRoot, trustedBoundaryModule } = input
  const runtimeModules: ReadonlyArray<readonly [string, string]> = [
    [
      GATEWAY_EXECUTABLE_ENTRYPOINT_MODULE_SPECIFIERS.embeddedWebAssets,
      path.join(
        repositoryRoot,
        "packages/distro/src/runtime-executable/embedded-web-assets.ts",
      ),
    ],
    [
      GATEWAY_EXECUTABLE_ENTRYPOINT_MODULE_SPECIFIERS.productDistribution,
      path.join(
        repositoryRoot,
        "packages/distro/src/distribution/product-distribution.ts",
      ),
    ],
    [
      GATEWAY_EXECUTABLE_ENTRYPOINT_MODULE_SPECIFIERS.runtimeEntrypoint,
      path.join(
        repositoryRoot,
        "packages/distro/src/runtime-executable/entrypoint.ts",
      ),
    ],
    [
      GATEWAY_EXECUTABLE_ENTRYPOINT_MODULE_SPECIFIERS.runtimePlatform,
      path.join(
        repositoryRoot,
        "packages/distro/src/runtime-executable/platform.ts",
      ),
    ],
  ]
  return trustedBoundaryModule
    ? [
        [
          GATEWAY_EXECUTABLE_ENTRYPOINT_MODULE_SPECIFIERS.trustedBoundary,
          trustedBoundaryModule,
        ],
        ...runtimeModules,
      ]
    : runtimeModules
}

const ed25519PublicKey = (key: string) =>
  Effect.runSync(
    Effect.try(
      () =>
        createPublicKey({
          key: Buffer.from(key, "base64"),
          format: "der",
          type: "spki",
        }).asymmetricKeyType === "ed25519",
    ).pipe(Effect.orElseSucceed(() => false)),
  )

function hostedUpdateSettingsIssue(settings: HostedUpdateSettings) {
  const { channel } = settings
  if (!Schema.is(HostedUpdateSettingsSchema)(settings))
    return `${channel} is not a release channel name; use lowercase letters, digits and dashes.`
  const unreadable = settings.signingKeys.find((key) => !ed25519PublicKey(key))
  if (unreadable !== undefined)
    return `--hosted-update-key ${unreadable} is not a base64 SPKI DER Ed25519 public key.`
  if (settings.releaseServer === null) return undefined
  if (!URL.canParse(settings.releaseServer))
    return `--hosted-update-server ${settings.releaseServer} is not a URL.`
  const server = new URL(settings.releaseServer)
  if (server.search || server.hash || !server.pathname.endsWith("/"))
    return `--hosted-update-server ${settings.releaseServer} must name a folder ending in /, with no query.`
  return marketplaceAddressIssue(server)
}

function embeddedProductDistributionText(input: {
  readonly bundleOptionalPlugins?: boolean
  readonly hostedMarketplace?: boolean
  readonly marketplaceCatalogUrl?: string
  readonly hostedUpdates?: HostedUpdateSettings
  readonly releaseAssetsUrl?: string | undefined
  readonly placeSigningKeySha256?: string | undefined
  readonly distribution: ProductDistribution
}) {
  const embedded: Types.Mutable<EmbeddedProductDistribution> = {
    schemaVersion: input.distribution.schemaVersion,
    identity: input.distribution.identity,
    marketplaceCatalog: null,
    executionHostPolicy: input.distribution.executionHostPolicy,
    credentialOperationAdapters: input.distribution.credentialOperationAdapters,
    credentialHttpAdapters: input.distribution.credentialHttpAdapters,
    runtimePackRequirements: input.distribution.runtimePackRequirements,
    runtimePackSupply: input.distribution.runtimePackSupply,
    retiredRuntimePackProviderIds:
      input.distribution.retiredRuntimePackProviderIds ?? [],
    plugins: input.distribution.plugins.map(
      ({
        sourceRoot: _sourceRoot,
        developmentSourceRoot: _developmentSourceRoot,
        ...plugin
      }) => ({
        ...plugin,
        location:
          input.bundleOptionalPlugins || plugin.isDefault
            ? `resources/bundles/${plugin.integrity.artifactFingerprint}`
            : `marketplace/${plugin.integrity.artifactFingerprint}`,
      }),
    ),
  }
  if (input.releaseAssetsUrl !== undefined)
    embedded.releaseAssetsUrl = input.releaseAssetsUrl
  if (input.placeSigningKeySha256 !== undefined)
    embedded.placeSigningKeySha256 = input.placeSigningKeySha256
  if (input.hostedMarketplace)
    embedded.marketplaceCatalogUrl = input.marketplaceCatalogUrl ?? null
  if (input.hostedMarketplace && input.hostedUpdates !== undefined)
    embedded.hostedUpdates = input.hostedUpdates
  return canonicalReleaseJsonText(embedded)
}

function generatedCompileEntrypoint(input: {
  readonly trustedBoundaryModule?: string
  readonly manifest: EmbeddedWebShellManifest
}) {
  const path = (value: string) => JSON.stringify(value)
  const imports = input.manifest.assets.map(
    (_asset, index) =>
      `import asset${index} from ${path(embeddedWebAssetCompileSpecifier(index))} with { type: "file" }`,
  )
  const embeddedPaths = input.manifest.assets
    .map((asset, index) => `${path(asset.routePath)}: asset${index}`)
    .join(",\n  ")
  return `${imports.join("\n")}
import productDistribution from ${path(EMBEDDED_PRODUCT_DISTRIBUTION_COMPILE_SPECIFIER)} with { type: "file" }
import * as Effect from "effect/Effect"
import { runRuntimeExecutableMain, runtimeExecutableLoadsProduct } from ${path(GATEWAY_EXECUTABLE_ENTRYPOINT_MODULE_SPECIFIERS.runtimeEntrypoint)}
${input.trustedBoundaryModule ? `const executionHostBoundaries = process.argv[2] === "internal" ? {} : await Effect.runPromise(Effect.promise(() => import(${path(GATEWAY_EXECUTABLE_ENTRYPOINT_MODULE_SPECIFIERS.trustedBoundary)})).pipe(Effect.map((module) => module.executionHostBoundaries)))` : "const executionHostBoundaries = {}"}

if (runtimeExecutableLoadsProduct()) {
const [{ registerEmbeddedWebShell }, { registerCompiledProductDistribution }] = await Effect.runPromise(Effect.promise(() => Promise.all([import(${path(GATEWAY_EXECUTABLE_ENTRYPOINT_MODULE_SPECIFIERS.embeddedWebAssets)}), import(${path(GATEWAY_EXECUTABLE_ENTRYPOINT_MODULE_SPECIFIERS.productDistribution)})])))
registerEmbeddedWebShell({
  manifest: ${canonicalReleaseJsonText(input.manifest)},
  embeddedPaths: {
  ${embeddedPaths}
  },
})
registerCompiledProductDistribution(JSON.parse(await Effect.runPromise(Effect.promise(() => Bun.file(productDistribution).text()))))
}
runRuntimeExecutableMain(process.argv.slice(2), executionHostBoundaries)
`
}

function logicalBuildInputPath(repositoryRoot: string, inputPath: string) {
  const normalized = inputPath.replace(/\\/g, "/")
  const root = repositoryRoot.replace(/\\/g, "/").replace(/\/$/, "")
  if (normalized === root) return "."
  if (normalized.startsWith(`${root}/`))
    return normalized.slice(root.length + 1)
  return normalized
}

function normalizeRelativeBuildInputPath(inputPath: string) {
  const segments: string[] = []
  for (const segment of inputPath.split("/")) {
    if (!segment || segment === ".") continue
    if (segment === "..") {
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.join("/")
}

function logicalBuildInputFilePath(repositoryRoot: string, inputPath: string) {
  const logicalPath = logicalBuildInputPath(repositoryRoot, inputPath)
  if (
    logicalPath.startsWith("/") ||
    /^[A-Za-z]:\//.test(logicalPath) ||
    /^(?:capabilities|node_modules|packages|products)\//.test(logicalPath)
  ) {
    return logicalPath
  }
  return normalizeRelativeBuildInputPath(`packages/distro/${logicalPath}`)
}

function canonicalBuildDependencyPath(input: {
  readonly repositoryRoot: string
  readonly dependency: Bun.BuildMetafile["inputs"][string]["imports"][number]
}) {
  return logicalBuildInputPath(
    input.repositoryRoot,
    input.dependency.original?.length
      ? input.dependency.original
      : input.dependency.path,
  )
}

function compilerResolvedBuildInput(input: {
  readonly repositoryRoot: string
  readonly ownerLogicalPath: string
  readonly dependency: Bun.BuildMetafile["inputs"][string]["imports"][number]
  readonly logicalInputPaths: ReadonlySet<string>
}) {
  const candidates = new Set([
    logicalBuildInputFilePath(input.repositoryRoot, input.dependency.path),
  ])
  for (const dependencyPath of [
    input.dependency.original,
    input.dependency.path,
  ]) {
    if (!dependencyPath || !/^\.\.?\//.test(dependencyPath)) continue
    const separator = input.ownerLogicalPath.lastIndexOf("/")
    const ownerDirectory =
      separator === -1 ? "." : input.ownerLogicalPath.slice(0, separator)
    candidates.add(
      normalizeRelativeBuildInputPath(`${ownerDirectory}/${dependencyPath}`),
    )
  }
  return [...candidates].some((candidate) =>
    input.logicalInputPaths.has(candidate),
  )
}

function buildGraphFromMetafile(input: {
  readonly repositoryRoot: string
  readonly metafile: Bun.BuildMetafile
}): GatewayExecutableBuildGraph {
  const externalImports = new Set<string>()
  const externalImportOwners = new Map<string, Set<string>>()
  const runtimeModules = new Set([
    "bun",
    ...builtinModules,
    ...builtinModules.map((module) => `node:${module.replace(/^node:/, "")}`),
  ])
  const logicalInputPaths = new Set(
    Object.keys(input.metafile.inputs).map((inputPath) =>
      logicalBuildInputFilePath(input.repositoryRoot, inputPath),
    ),
  )
  for (const required of COMPILED_SHELL_PARSER_FILES)
    if (![...logicalInputPaths].some((path) => path.endsWith(`/${required}`)))
      throw new GatewayExecutableCompileError({
        code: "compile_output_invalid",
        message: `Production executable graph is missing ${required}, without which command permissions cannot read a command.`,
      })
  const retainedOutputImports = new Set(
    Object.values(input.metafile.outputs).flatMap((metadata) =>
      metadata.imports.map((dependency) =>
        canonicalBuildDependencyPath({
          repositoryRoot: input.repositoryRoot,
          dependency,
        }),
      ),
    ),
  )
  const graphInputs = Object.entries(input.metafile.inputs)
    .map(([inputPath, metadata]) => {
      const logicalPath = logicalBuildInputFilePath(
        input.repositoryRoot,
        inputPath,
      )
      if (
        logicalPath === "packages/distro/dist" ||
        logicalPath.startsWith("packages/distro/dist/")
      ) {
        throw new GatewayExecutableCompileError({
          code: "compile_output_invalid",
          message: `Production executable graph includes retired Distro emit ${logicalPath}.`,
        })
      }
      if (/(^|\/)(?:[^/]+\.)?(?:test|spec)\.[cm]?[jt]sx?$/.test(logicalPath)) {
        throw new GatewayExecutableCompileError({
          code: "compile_output_invalid",
          message: `Production executable graph includes test source ${logicalPath}.`,
        })
      }
      if (logicalPath.endsWith(".d.ts")) {
        throw new GatewayExecutableCompileError({
          code: "compile_output_invalid",
          message: `Production executable graph includes declaration source ${logicalPath}.`,
        })
      }
      const imports = metadata.imports
        .map((dependency) => {
          const dependencyPath = canonicalBuildDependencyPath({
            repositoryRoot: input.repositoryRoot,
            dependency,
          })
          const external =
            dependency.external === true &&
            !compilerResolvedBuildInput({
              repositoryRoot: input.repositoryRoot,
              ownerLogicalPath: logicalPath,
              dependency,
              logicalInputPaths,
            }) &&
            (runtimeModules.has(dependencyPath) ||
              retainedOutputImports.has(dependencyPath))
          if (external) {
            externalImports.add(dependencyPath)
            const owners = externalImportOwners.get(dependencyPath) ?? new Set()
            owners.add(`${logicalPath} (${dependency.kind})`)
            externalImportOwners.set(dependencyPath, owners)
          }
          return {
            path: dependencyPath,
            kind: dependency.kind,
            external,
          }
        })
        .sort(
          (left, right) =>
            left.path.localeCompare(right.path) ||
            left.kind.localeCompare(right.kind) ||
            Number(left.external) - Number(right.external),
        )
      return {
        logicalPath,
        bytes: metadata.bytes,
        imports,
      }
    })
    .sort((left, right) => left.logicalPath.localeCompare(right.logicalPath))
  const nativeArtifacts = gatewayExecutableNativeArtifactFindings({
    declared: GATEWAY_EXECUTABLE_NATIVE_ARTIFACTS,
    graphPaths: graphInputs.flatMap((entry) => [
      entry.logicalPath,
      ...entry.imports.map((dependency) => dependency.path),
    ]),
  })
  if (
    nativeArtifacts.omitted.length > 0 ||
    nativeArtifacts.undeclared.length > 0
  ) {
    throw new GatewayExecutableCompileError({
      code: "compile_output_invalid",
      message: `Compiled Gateway native artifacts disagree with their declarations: omitted ${nativeArtifacts.omitted.join(", ") || "none"}; undeclared ${nativeArtifacts.undeclared.join(", ") || "none"}.`,
    })
  }
  const compilerResolvedPhantoms = new Map([
    [
      "./core.js",
      new Set(["packages/authoring/src/types/registrar.ts (import-statement)"]),
    ],
    [
      "effect/FileSystem",
      new Set([
        "packages/distro/src/task/invocation/runtime/execution-surface-runtime.ts (import-statement)",
      ]),
    ],
  ])
  const forbiddenExternal = [...externalImports].filter((dependency) => {
    if (runtimeModules.has(dependency)) return false
    const expectedOwners = compilerResolvedPhantoms.get(dependency)
    const actualOwners = externalImportOwners.get(dependency)
    return (
      !expectedOwners ||
      !actualOwners ||
      expectedOwners.size !== actualOwners.size ||
      [...expectedOwners].some((owner) => !actualOwners.has(owner))
    )
  })
  if (forbiddenExternal.length > 0) {
    throw new GatewayExecutableCompileError({
      code: "compile_output_invalid",
      message: `Production executable graph retains external imports: ${forbiddenExternal
        .map(
          (dependency) =>
            `${dependency} from ${[...(externalImportOwners.get(dependency) ?? [])].join(", ")}`,
        )
        .join("; ")}.`,
    })
  }
  return {
    inputCount: graphInputs.length,
    inputSha256: sha256(
      canonicalReleaseJsonText({
        inputs: graphInputs,
      }),
    ),
    externalImports: [...externalImports].sort((left, right) =>
      left.localeCompare(right),
    ),
  }
}

function verifyTargetExecutableMagic(input: {
  readonly target: GatewayExecutableTarget
  readonly bytes: Uint8Array
}) {
  const expected = input.target.startsWith("bun-darwin-")
    ? [0xcf, 0xfa, 0xed, 0xfe]
    : [0x7f, 0x45, 0x4c, 0x46]
  if (expected.some((byte, index) => input.bytes[index] !== byte)) {
    throw new GatewayExecutableCompileError({
      code: "compile_output_invalid",
      message: `Bun produced bytes that do not match declared target ${input.target}.`,
    })
  }
  if (
    (input.target === "bun-linux-arm64-musl" ||
      input.target === "bun-linux-x64-musl") &&
    !isLinuxMuslExecutable(
      input.bytes,
      gatewayExecutableTargetConfiguration(input.target).architecture,
    )
  ) {
    throw new GatewayExecutableCompileError({
      code: "compile_output_invalid",
      message: "The Linux musl target has no matching ELF interpreter.",
    })
  }
}

const developerCheckoutTextDelimiterBytes = new Set([
  0x00, 0x09, 0x0a, 0x0d, 0x20, 0x22, 0x27, 0x28, 0x29, 0x2c, 0x3a, 0x3b, 0x5b,
  0x5d, 0x7b, 0x7d,
])

function byteSequenceImmediatelyPrecedes(input: {
  readonly bytes: Uint8Array
  readonly offset: number
  readonly sequence: Uint8Array
}): boolean {
  const start = input.offset - input.sequence.byteLength
  if (start < 0) return false
  for (let index = 0; index < input.sequence.byteLength; index += 1) {
    if (input.bytes[start + index] !== input.sequence[index]) return false
  }
  return true
}

function containsDeveloperCheckoutPath(
  bytes: Uint8Array,
  repositoryRoot: string,
): boolean {
  const normalizedRoot = repositoryRoot.replace(/\\/g, "/").replace(/\/+$/, "")
  const rootBytes = new TextEncoder().encode(normalizedRoot)
  const fileUriPrefixBytes = new TextEncoder().encode(
    normalizedRoot.startsWith("/") ? "file://" : "file:///",
  )
  if (rootBytes.byteLength === 0 || rootBytes.byteLength > bytes.byteLength) {
    return false
  }
  outer: for (
    let offset = 0;
    offset <= bytes.byteLength - rootBytes.byteLength;
    offset += 1
  ) {
    for (let index = 0; index < rootBytes.byteLength; index += 1) {
      if (bytes[offset + index] !== rootBytes[index]) continue outer
    }
    const preceding = bytes[offset - 1]
    const hasRootStartBoundary =
      preceding === undefined ||
      developerCheckoutTextDelimiterBytes.has(preceding) ||
      byteSequenceImmediatelyPrecedes({
        bytes,
        offset,
        sequence: fileUriPrefixBytes,
      })
    if (!hasRootStartBoundary) continue
    const following = bytes[offset + rootBytes.byteLength]
    if (
      following === undefined ||
      following === 0x2f ||
      following === 0x5c ||
      developerCheckoutTextDelimiterBytes.has(following)
    ) {
      return true
    }
  }
  return false
}

const CompiledUndiciPackageSchema = Schema.Struct({
  name: Schema.Literal("undici"),
  version: Schema.Literal("8.14.1"),
})
const COMPILED_UNDICI_ENTRYPOINT_SHA256 =
  "sha256:93fc85c00a59b58f410c901e5477d56770de3816bfbe183e751624aeb4a5e6a5"
const UNDICI_FETCH_FILENAME_CAPTURE =
  "const currentFilename = typeof __filename !== 'undefined' ? __filename : undefined"

function adaptUndiciCompiledEntrypoint(input: {
  readonly packageDocument: unknown
  readonly source: string
}) {
  return Effect.gen(function* () {
    yield* Schema.decodeUnknownEffect(CompiledUndiciPackageSchema)(
      input.packageDocument,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_input_invalid",
            message: "The compiled Undici adapter requires undici 8.14.1.",
            details: cause,
          }),
      ),
    )
    if (
      sha256(input.source) !== COMPILED_UNDICI_ENTRYPOINT_SHA256 ||
      !input.source.includes(UNDICI_FETCH_FILENAME_CAPTURE)
    ) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message:
            "The compiled Undici entrypoint changed and requires adapter review.",
        }),
      )
    }
    return input.source.replace(
      UNDICI_FETCH_FILENAME_CAPTURE,
      "const currentFilename = 'undici/index.js'",
    )
  })
}

function gatewayExecutableCompilePlugins(input?: {
  readonly heldEgressForwarder?: string
  readonly historyRunner?: string
  readonly entrypointSource?: string
  readonly entrypointModules?: Readonly<Record<string, string>>
  readonly entrypointFiles?: Readonly<Record<string, Uint8Array>>
  readonly repositoryRoot: string
  readonly terminalNativeLibraryRelativePath?: string
}): Bun.BunPlugin[] {
  const virtualEntrypoint =
    input?.entrypointSource !== undefined
      ? {
          source: input.entrypointSource,
          modules: input.entrypointModules ?? {},
          files: input.entrypointFiles ?? {},
          repositoryRoot: input.repositoryRoot,
        }
      : undefined
  const syntheticModuleResolveDir = input
    ? `${input.repositoryRoot}/packages/distro`
    : process.cwd()
  const syntheticModuleRoot = `${syntheticModuleResolveDir}/.outer-runtime-executable-compile`
  const syntheticModulePaths = {
    effectPlatformBun: `${syntheticModuleRoot}/effect-platform-bun.js`,
    effectPlatformNode: `${syntheticModuleRoot}/effect-platform-node.js`,
    nodeHttpClient: `${syntheticModuleRoot}/node-http-client.js`,
    opentuiNativePackage: `${syntheticModuleRoot}/opentui-native-package.js`,
    openapiGeneratorUnavailable: `${syntheticModuleRoot}/openapi-generator-unavailable.js`,
  } as const
  return [
    ...(virtualEntrypoint !== undefined
      ? [
          {
            name: "outer-runtime-executable-virtual-entrypoint",
            setup(build) {
              build.onResolve(
                {
                  filter: /^outer:runtime-executable-entrypoint$/,
                },
                () => ({
                  path: GATEWAY_EXECUTABLE_COMPILE_ENTRYPOINT,
                  namespace: "outer-runtime-executable-entrypoint",
                }),
              )
              build.onLoad(
                {
                  filter: /^outer:runtime-executable-entrypoint$/,
                  namespace: "outer-runtime-executable-entrypoint",
                },
                () => ({
                  contents: virtualEntrypoint.source,
                  loader: "ts",
                  resolveDir: virtualEntrypoint.repositoryRoot,
                }),
              )
              build.onResolve(
                {
                  filter: /^outer:runtime-executable-embedded-web-asset:/,
                },
                (args) => {
                  const resolved = virtualEntrypoint.modules[args.path]
                  if (!resolved) {
                    throw new Error(
                      `Runtime executable entrypoint asset ${args.path} is not declared.`,
                    )
                  }
                  return {
                    path: args.path,
                    namespace: "outer-runtime-executable-embedded-web-asset",
                  }
                },
              )
              build.onLoad(
                {
                  filter: /.*/,
                  namespace: "outer-runtime-executable-embedded-web-asset",
                },
                async (args) => {
                  const resolved = virtualEntrypoint.modules[args.path]
                  if (!resolved) {
                    throw new Error(
                      `Runtime executable entrypoint asset ${args.path} is not declared.`,
                    )
                  }
                  return {
                    contents: new Uint8Array(
                      await Bun.file(resolved).arrayBuffer(),
                    ),
                    loader: "file",
                  }
                },
              )
              build.onResolve(
                {
                  filter:
                    /^outer:runtime-executable-embedded-product-distribution$/,
                },
                (args) => {
                  if (!virtualEntrypoint.files[args.path]) {
                    throw new Error(
                      `Runtime executable entrypoint file ${args.path} is not declared.`,
                    )
                  }
                  return {
                    path: args.path,
                    namespace: "outer-runtime-executable-embedded-file",
                  }
                },
              )
              build.onLoad(
                {
                  filter: /.*/,
                  namespace: "outer-runtime-executable-embedded-file",
                },
                (args) => {
                  const contents = virtualEntrypoint.files[args.path]
                  if (!contents) {
                    throw new Error(
                      `Runtime executable entrypoint file ${args.path} is not declared.`,
                    )
                  }
                  return { contents, loader: "file" }
                },
              )
              build.onResolve(
                { filter: /^outer:runtime-executable-module:/ },
                (args) => {
                  const resolved = virtualEntrypoint.modules[args.path]
                  if (!resolved) {
                    throw new Error(
                      `Runtime executable entrypoint module ${args.path} is not declared.`,
                    )
                  }
                  return { path: resolved }
                },
              )
            },
          } satisfies Bun.BunPlugin,
        ]
      : []),
    {
      name: "outer-runtime-executable-closed-build-surface",
      setup(build) {
        build.onLoad(
          { filter: /[\\/]node_modules[\\/]undici[\\/]index\.js$/ },
          (args) =>
            Effect.gen(function* () {
              const fileSystem = yield* FileSystem
              const path = yield* Path
              const resolveDir = path.dirname(args.path)
              const source = yield* fileSystem.readFileString(args.path)
              const packageDocument = yield* fileSystem
                .readFileString(path.join(resolveDir, "package.json"))
                .pipe(
                  Effect.flatMap(
                    Schema.decodeUnknownEffect(
                      Schema.fromJsonString(Schema.Unknown),
                    ),
                  ),
                )
              const contents = yield* adaptUndiciCompiledEntrypoint({
                packageDocument,
                source,
              })
              return { contents, loader: "js" as const, resolveDir }
            }).pipe(Effect.provide(BunServices.layer), Effect.runPromise),
        )
        build.onLoad({ filter: RUN_INLINE_WORKER_SOURCE_MODULE }, (args) => ({
          loader: "js",
          resolveDir: args.path.replace(/[\\/][^\\/]+$/u, ""),
          contents: `
import { readFileSync } from "node:fs"
import source from ${JSON.stringify(RUN_INLINE_WORKER_SOURCE_FILE)} with { type: "file" }
export const INLINE_RUN_WORKER_SOURCE = readFileSync(source, "utf8")
`,
        }))
        build.onResolve(
          { filter: /^outer:runtime-executable-run-worker-source$/u },
          (args) => ({
            path: `${args.importer}${RUN_INLINE_WORKER_SOURCE_SUFFIX}`,
            namespace: "outer-runtime-executable-run-worker-source",
          }),
        )
        build.onLoad(
          {
            filter: /.*/u,
            namespace: "outer-runtime-executable-run-worker-source",
          },
          (args) =>
            Effect.promise(
              () =>
                import(
                  args.path.slice(0, -RUN_INLINE_WORKER_SOURCE_SUFFIX.length)
                ),
            ).pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(
                  Schema.Struct({ INLINE_RUN_WORKER_SOURCE: Schema.String }),
                ),
              ),
              Effect.map((module) => ({
                contents: module.INLINE_RUN_WORKER_SOURCE,
                loader: "file" as const,
              })),
              Effect.runPromise,
            ),
        )
        const heldEgressForwarder = input?.heldEgressForwarder
        if (heldEgressForwarder !== undefined) {
          build.onLoad(
            { filter: HELD_EGRESS_FORWARDER_BUNDLE_MODULE },
            (args) => ({
              loader: "js",
              resolveDir: args.path.replace(/[\\/][^\\/]+$/u, ""),
              contents: `
import bundle from ${JSON.stringify(HELD_EGRESS_FORWARDER_BUNDLE_FILE)} with { type: "file" }
export const HELD_EGRESS_FORWARDER_BUNDLE = bundle
`,
            }),
          )
          build.onResolve(
            { filter: /^outer:runtime-executable-held-egress-forwarder$/u },
            (args) => ({
              path: `${args.importer}.forwarder.mjs`,
              namespace: "outer-runtime-executable-held-egress-forwarder",
            }),
          )
          build.onLoad(
            {
              filter: /.*/u,
              namespace: "outer-runtime-executable-held-egress-forwarder",
            },
            () => ({ contents: heldEgressForwarder, loader: "file" }),
          )
        }
        const historyRunner = input?.historyRunner
        if (historyRunner !== undefined) {
          build.onLoad({ filter: HISTORY_RUNNER_BUNDLE_MODULE }, (args) => ({
            loader: "js",
            resolveDir: args.path.replace(/[\\/][^\\/]+$/u, ""),
            contents: `
import bundle from ${JSON.stringify(HISTORY_RUNNER_BUNDLE_FILE)} with { type: "file" }
export const HISTORY_RUNNER_BUNDLE = bundle
`,
          }))
          build.onResolve(
            { filter: /^outer:runtime-executable-history-runner$/u },
            (args) => ({
              path: `${args.importer}.history-runner.mjs`,
              namespace: "outer-runtime-executable-history-runner",
            }),
          )
          build.onLoad(
            {
              filter: /.*/u,
              namespace: "outer-runtime-executable-history-runner",
            },
            () => ({ contents: historyRunner, loader: "file" }),
          )
        }
        build.onLoad(
          {
            filter:
              /[\\/]packages[\\/]tools[\\/]src[\\/]bash[\\/]parser-wasm\.ts$/u,
          },
          (args) => ({
            loader: "js",
            resolveDir: args.path.replace(/[\\/][^\\/]+$/u, ""),
            contents: `
import parser from "web-tree-sitter/web-tree-sitter.wasm" with { type: "file" }
import language from "tree-sitter-bash/tree-sitter-bash.wasm" with { type: "file" }
export function bashParserWasmFiles() {
  return { parser, language }
}
`,
          }),
        )
        if (input) {
          build.onResolve({ filter: /^@outer\/gate\/host$/ }, () => ({
            path: `${input.repositoryRoot}/packages/gate/src/host.ts`,
          }))
          build.onResolve(
            { filter: /^@outer\/gate-adapters\/sqlite$/ },
            () => ({
              path: `${input.repositoryRoot}/packages/gate-adapters/src/sqlite.ts`,
            }),
          )
        }
        if (input?.terminalNativeLibraryRelativePath) {
          build.onResolve(
            { filter: OPENTUI_NATIVE_PACKAGE_SPECIFIER_PATTERN },
            () => ({ path: syntheticModulePaths.opentuiNativePackage }),
          )
          build.onLoad(
            {
              filter:
                /[\\/]\.outer-runtime-executable-compile[\\/]opentui-native-package\.js$/,
            },
            () => ({
              loader: "js",
              contents: `
import { dirname, resolve } from "node:path"
import { currentRuntimeExecutablePath } from ${JSON.stringify(GATEWAY_EXECUTABLE_ENTRYPOINT_MODULE_SPECIFIERS.runtimePlatform)}
export default resolve(dirname(currentRuntimeExecutablePath()), "..", "resources/tui", ${JSON.stringify(input.terminalNativeLibraryRelativePath)})
`,
            }),
          )
        }
        build.onResolve({ filter: /^msgpackr-extract$/u }, () => ({
          path: "optional-native-acceleration",
          namespace: "outer-msgpackr-javascript",
        }))
        build.onLoad(
          { filter: /.*/u, namespace: "outer-msgpackr-javascript" },
          () => ({
            loader: "js",
            contents:
              'throw new Error("Compiled Gateway uses the portable MessagePack implementation.");',
          }),
        )
        build.onResolve({ filter: /^@mongodb-js\/zstd$/u }, () => ({
          path: "optional-native-compression",
          namespace: "outer-zstd-unavailable",
        }))
        build.onLoad(
          { filter: /.*/u, namespace: "outer-zstd-unavailable" },
          () => ({
            loader: "js",
            contents:
              'throw new Error("Compiled Gateway carries no zstd native module.");',
          }),
        )
        build.onResolve({ filter: /^sql\.js$/u }, () => ({
          path: "checkout-located-wasm",
          namespace: "outer-sql-js-unavailable",
        }))
        build.onLoad(
          { filter: /.*/u, namespace: "outer-sql-js-unavailable" },
          () => ({
            loader: "js",
            contents:
              'export default function initSqlJs() { return Promise.reject(new Error("Compiled Gateway carries no sql.js WebAssembly module.")) }',
          }),
        )
        build.onResolve({ filter: /^@effect\/platform-bun$/ }, () => ({
          path: syntheticModulePaths.effectPlatformBun,
        }))
        build.onLoad(
          {
            filter:
              /[\\/]\.outer-runtime-executable-compile[\\/]effect-platform-bun\.js$/,
          },
          () => ({
            loader: "js",
            resolveDir: syntheticModuleResolveDir,
            contents: `
export * as BunChildProcessSpawner from "@effect/platform-bun/BunChildProcessSpawner"
export * as BunClusterHttp from "@effect/platform-bun/BunClusterHttp"
export * as BunClusterSocket from "@effect/platform-bun/BunClusterSocket"
export * as BunCrypto from "@effect/platform-bun/BunCrypto"
export * as BunFileSystem from "@effect/platform-bun/BunFileSystem"
export * as BunHttpClient from "@effect/platform-bun/BunHttpClient"
export * as BunHttpPlatform from "@effect/platform-bun/BunHttpPlatform"
export * as BunHttpServer from "@effect/platform-bun/BunHttpServer"
export * as BunHttpServerRequest from "@effect/platform-bun/BunHttpServerRequest"
export * as BunMultipart from "@effect/platform-bun/BunMultipart"
export * as BunPath from "@effect/platform-bun/BunPath"
export * as BunRuntime from "@effect/platform-bun/BunRuntime"
export * as BunServices from "@effect/platform-bun/BunServices"
export * as BunSink from "@effect/platform-bun/BunSink"
export * as BunSocket from "@effect/platform-bun/BunSocket"
export * as BunSocketServer from "@effect/platform-bun/BunSocketServer"
export * as BunStdio from "@effect/platform-bun/BunStdio"
export * as BunStream from "@effect/platform-bun/BunStream"
export * as BunTerminal from "@effect/platform-bun/BunTerminal"
export * as BunWorker from "@effect/platform-bun/BunWorker"
export * as BunWorkerRunner from "@effect/platform-bun/BunWorkerRunner"
`,
          }),
        )
        build.onResolve({ filter: /^@effect\/platform-node$/ }, () => ({
          path: syntheticModulePaths.effectPlatformNode,
        }))
        build.onLoad(
          {
            filter:
              /[\\/]\.outer-runtime-executable-compile[\\/]effect-platform-node\.js$/,
          },
          () => ({
            loader: "js",
            resolveDir: syntheticModuleResolveDir,
            contents: `
export * as NodeFileSystem from "@effect/platform-bun/BunFileSystem"
export * as NodeHttpClient from "@outer/compile/node-http-client"
export * as NodePath from "@effect/platform-bun/BunPath"
`,
          }),
        )
        build.onResolve(
          { filter: /^@outer\/compile\/node-http-client$/ },
          () => ({
            path: syntheticModulePaths.nodeHttpClient,
          }),
        )
        build.onLoad(
          {
            filter:
              /[\\/]\.outer-runtime-executable-compile[\\/]node-http-client\.js$/,
          },
          () => ({
            loader: "js",
            resolveDir: syntheticModuleResolveDir,
            contents: `
export { layer as layerUndici } from "effect/http/FetchHttpClient"
`,
          }),
        )
        build.onResolve({ filter: /^@hey-api\/openapi-ts$/ }, () => ({
          path: syntheticModulePaths.openapiGeneratorUnavailable,
        }))
        build.onLoad(
          {
            filter:
              /[\\/]\.outer-runtime-executable-compile[\\/]openapi-generator-unavailable\.js$/,
          },
          () => ({
            loader: "js",
            contents: `
export function createClient() {
  throw new Error("OpenAPI SDK generation is a build-time operation and is unavailable in the Outer gateway executable.")
}
`,
          }),
        )
      },
    },
  ]
}

const BuildFailureDetailsSchema = Schema.Struct({
  errors: Schema.optional(Schema.Array(Schema.Unknown)),
  logs: Schema.optional(Schema.Array(Schema.Unknown)),
})
const BuildFailureMessageSchema = Schema.Struct({
  message: Schema.Unknown,
  position: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        file: Schema.String,
        line: Schema.Number,
        column: Schema.Number,
      }),
    ),
  ),
})

function buildFailureMessage(cause: unknown): string {
  const decoded = Schema.decodeUnknownExit(BuildFailureDetailsSchema)(cause)
  const messages = [cause instanceof Error ? cause.message : String(cause)]
  if (Exit.isSuccess(decoded)) {
    for (const value of [
      ...(decoded.value.errors ?? []),
      ...(decoded.value.logs ?? []),
    ]) {
      const detail = Schema.decodeUnknownExit(BuildFailureMessageSchema)(value)
      const message = Exit.isSuccess(detail)
        ? `${detail.value.position ? `${detail.value.position.file}:${detail.value.position.line}:${detail.value.position.column}: ` : ""}${String(detail.value.message)}`
        : String(value)
      if (message && !messages.includes(message)) messages.push(message)
    }
  }
  return messages.join("; ")
}

function bundleHelperProgram(input: {
  readonly repositoryRoot: string
  readonly conditions: ReadonlyArray<string>
  readonly entrypoint: string
  readonly name: string
}) {
  const { repositoryRoot, conditions } = input
  return Effect.tryPromise({
    try: () =>
      Bun.build({
        entrypoints: [`${repositoryRoot}/${input.entrypoint}`],
        target: "bun",
        format: "esm",
        conditions: [...conditions],
        minify: true,
      }),
    catch: (cause) =>
      new GatewayExecutableCompileError({
        code: "compile_bun_failed",
        message: `Bun failed to bundle ${input.name}: ${buildFailureMessage(cause)}`,
        details: cause,
      }),
  }).pipe(
    Effect.flatMap((built) => {
      const [output] = built.outputs
      return built.success && output !== undefined
        ? Effect.promise(() => output.text())
        : Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_bun_failed",
              message: `Bun did not produce ${input.name}'s bundle.`,
              details: built.logs,
            }),
          )
    }),
  )
}

function compileGatewayExecutableTarget(input: {
  readonly repositoryRoot: string
  readonly entrypointSource: string
  readonly entrypointModules: Readonly<Record<string, string>>
  readonly entrypointFiles: Readonly<Record<string, Uint8Array>>
  readonly outfile: string
  readonly target: GatewayExecutableTarget
  readonly identity: GatewayExecutableRuntimeIdentityInput
  readonly terminalNativeLibraryRelativePath: string
}) {
  const configuration = gatewayExecutableCompileConfiguration(input.target)
  return Effect.gen(function* () {
    const heldEgressForwarder = yield* bundleHelperProgram({
      repositoryRoot: input.repositoryRoot,
      conditions: configuration.conditions,
      entrypoint: HELD_EGRESS_FORWARDER_ENTRYPOINT,
      name: "the held egress forwarder",
    })
    const historyRunner = yield* bundleHelperProgram({
      repositoryRoot: input.repositoryRoot,
      conditions: configuration.conditions,
      entrypoint: HISTORY_RUNNER_ENTRYPOINT,
      name: "the history query runner",
    })
    return yield* Effect.tryPromise({
      try: () =>
        Bun.build({
          entrypoints: [GATEWAY_EXECUTABLE_COMPILE_ENTRYPOINT],
          compile: {
            target: input.target,
            outfile: input.outfile,
            autoloadDotenv: configuration.autoloadDotenv,
            autoloadBunfig: configuration.autoloadBunfig,
            autoloadTsconfig: configuration.autoloadTsconfig,
            autoloadPackageJson: configuration.autoloadPackageJson,
          },
          conditions: [...configuration.conditions],
          minify: configuration.minify,
          bytecode: configuration.bytecode,
          format: "esm",
          sourcemap: configuration.sourcemap,
          metafile: true,
          root: input.repositoryRoot,
          plugins: gatewayExecutableCompilePlugins({
            heldEgressForwarder,
            historyRunner,
            entrypointSource: input.entrypointSource,
            entrypointModules: input.entrypointModules,
            entrypointFiles: input.entrypointFiles,
            repositoryRoot: input.repositoryRoot,
            terminalNativeLibraryRelativePath:
              input.terminalNativeLibraryRelativePath,
          }),
          define: gatewayExecutableCompileDefines(input.identity),
        }),
      catch: (cause) =>
        new GatewayExecutableCompileError({
          code: "compile_bun_failed",
          message: `Bun failed to compile declared target ${input.target}: ${buildFailureMessage(cause)}`,
          details: cause,
        }),
    }).pipe(
      Effect.flatMap((result) => {
        if (!result.success || !result.metafile) {
          return Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_bun_failed",
              message: `Bun did not produce a complete build result for ${input.target}.`,
              details: result.logs,
            }),
          )
        }
        return Effect.succeed({
          buildGraph: buildGraphFromMetafile({
            repositoryRoot: input.repositoryRoot,
            metafile: result.metafile,
          }),
          outputPaths: result.outputs.map((output) => output.path),
        })
      }),
      Effect.tap(() =>
        process.platform === "darwin" && input.target.startsWith("bun-darwin-")
          ? runCommand({
              argv: [
                "/usr/bin/codesign",
                "--force",
                "--sign",
                "-",
                "--identifier",
                "outer.gateway",
                "--timestamp=none",
                input.outfile,
              ],
              cwd: input.repositoryRoot,
            }).pipe(
              Effect.andThen(
                runCommand({
                  argv: [
                    "/usr/bin/codesign",
                    "--verify",
                    "--strict",
                    input.outfile,
                  ],
                  cwd: input.repositoryRoot,
                }),
              ),
            )
          : Effect.void,
      ),
    )
  })
}

function gatewayExecutableCompileDefines(
  identity: GatewayExecutableRuntimeIdentityInput,
) {
  return {
    __OUTER_GATEWAY_EXECUTABLE_IDENTITY__: JSON.stringify(
      canonicalReleaseJsonText(identity),
    ),
  } as const
}

function writeCanonicalJson(filePath: string, value: CanonicalJsonInput) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    yield* fileSystem.writeFile(filePath, canonicalJsonFileBytes(value))
  })
}

function containedReleasePath(input: {
  readonly path: Path
  readonly outputRoot: string
  readonly relativePath: string
}) {
  const normalized = input.relativePath.replace(/\\/g, "/")
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.split("/").some((segment) => segment === "..")
  ) {
    throw new GatewayExecutableCompileError({
      code: "compile_output_invalid",
      message: `Release manifest path ${input.relativePath} is not a contained relative path.`,
    })
  }
  const root = input.path.resolve(input.outputRoot)
  const resolved = input.path.resolve(root, normalized)
  if (resolved !== root && !resolved.startsWith(`${root}${input.path.sep}`)) {
    throw new GatewayExecutableCompileError({
      code: "compile_output_invalid",
      message: `Release manifest path ${input.relativePath} escapes its root.`,
    })
  }
  return resolved
}

function verifyTerminalCompanionRelease(input: {
  readonly outputRoot: string
  readonly target: GatewayExecutableTarget
  readonly manifest: GatewayExecutableReleaseManifest
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const terminal = input.manifest.terminalCompanion
    if (
      terminal.target !== input.target ||
      terminal.gatewayContractVersion !==
        input.manifest.releaseIdentity.gatewayContractVersion
    ) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_output_invalid",
          message: `Release target ${input.target} has inconsistent terminal companion identity.`,
        }),
      )
    }
    const targetRoot = path.join(input.outputRoot, "targets", input.target)
    const resourceRoot = containedReleasePath({
      path,
      outputRoot: targetRoot,
      relativePath: terminal.releaseRelativeRoot,
    })
    const releaseFiles: string[] = []
    for (const asset of terminal.assets) {
      const assetPath = containedReleasePath({
        path,
        outputRoot: resourceRoot,
        relativePath: asset.relativePath,
      })
      if (!(yield* fileSystem.exists(assetPath))) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${input.target} is missing terminal companion asset ${asset.relativePath}.`,
          }),
        )
      }
      const bytes = yield* fileSystem.readFile(assetPath)
      const stat = yield* fileSystem.stat(assetPath)
      if (
        stat.type !== "File" ||
        (stat.mode & 0o777) !== 0o644 ||
        bytes.byteLength !== asset.byteCount ||
        sha256(bytes) !== asset.sha256
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${input.target} has a mutated terminal companion asset ${asset.relativePath}.`,
          }),
        )
      }
      releaseFiles.push(
        `targets/${input.target}/${terminal.releaseRelativeRoot}/${asset.relativePath}`,
      )
    }
    return releaseFiles
  })
}

function verifyBuiltInBundleResources(input: {
  readonly outputRoot: string
  readonly target: GatewayExecutableTarget
  readonly manifest: GatewayExecutableReleaseManifest
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const targetRoot = path.join(input.outputRoot, "targets", input.target)
    const expectedResourceRoots = input.manifest.builtInBundles.map(
      (bundle) =>
        `resources/bundles/${bundle.artifactFingerprint.slice("sha256:".length)}`,
    )
    if (new Set(expectedResourceRoots).size !== expectedResourceRoots.length) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_output_invalid",
          message: `Release target ${input.target} repeats a built-in bootstrap resource root.`,
        }),
      )
    }

    const releaseFiles: string[] = []
    for (const [index, bundle] of input.manifest.builtInBundles.entries()) {
      const resourceRelativeRoot = expectedResourceRoots[index]!
      const resourceRoot = containedReleasePath({
        path,
        outputRoot: targetRoot,
        relativePath: resourceRelativeRoot,
      })
      const integrityPath = path.join(resourceRoot, "integrity.json")
      if (!(yield* fileSystem.exists(integrityPath))) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${input.target} is missing ${resourceRelativeRoot}/integrity.json.`,
          }),
        )
      }
      const integrityBytes = yield* fileSystem.readFile(integrityPath)
      if (sha256(integrityBytes) !== bundle.integritySha256) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${input.target} has a foreign integrity manifest for ${bundle.packageName}.`,
          }),
        )
      }
      const integrity = yield* Schema.decodeUnknownEffect(
        PluginIntegritySchema,
        { onExcessProperty: "error" },
      )(
        yield* parseJson({
          source: new TextDecoder().decode(integrityBytes),
          logicalPath: `${resourceRelativeRoot}/integrity.json`,
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new GatewayExecutableCompileError({
              code: "compile_output_invalid",
              message: `Release target ${input.target} has invalid integrity metadata for ${bundle.packageName}.`,
              details: cause,
            }),
        ),
      )
      if (
        `sha256:${integrity.artifactFingerprint}` !== bundle.artifactFingerprint
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${input.target} binds the wrong artifact fingerprint for ${bundle.packageName}.`,
          }),
        )
      }
      const expectedFiles = [
        ...Object.keys(integrity.files),
        "integrity.json",
      ].sort((left, right) => left.localeCompare(right))
      const actualFiles = (yield* listRegularFiles({
        root: resourceRoot,
        invalidCode: "compile_output_invalid",
      })).map((file) => normalizedRelativePath(path, resourceRoot, file))
      if (
        canonicalReleaseJsonText(actualFiles) !==
        canonicalReleaseJsonText(expectedFiles)
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${input.target} has a bootstrap resource roster mismatch for ${bundle.packageName}.`,
          }),
        )
      }
      for (const relativePath of expectedFiles) {
        const filePath = containedArtifactPath({
          path,
          root: resourceRoot,
          relativePath,
        })
        const bytes = yield* fileSystem.readFile(filePath)
        yield* verifyPortableArtifactFile({
          relativePath: `${bundle.packageName}/${relativePath}`,
          bytes,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new GatewayExecutableCompileError({
                code: "compile_output_invalid",
                message: cause.message,
              }),
          ),
        )
        const expected =
          relativePath === "integrity.json"
            ? {
                bytes: integrityBytes.byteLength,
                sha256: bundle.integritySha256,
              }
            : {
                bytes: integrity.files[relativePath]!.bytes,
                sha256:
                  `sha256:${integrity.files[relativePath]!.sha256}` as const,
              }
        if (
          bytes.byteLength !== expected.bytes ||
          sha256(bytes) !== expected.sha256
        ) {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_output_invalid",
              message: `Release target ${input.target} has mutated bootstrap bytes for ${bundle.packageName}/${relativePath}.`,
            }),
          )
        }
        releaseFiles.push(
          `targets/${input.target}/${resourceRelativeRoot}/${relativePath}`,
        )
      }
    }
    return releaseFiles
  })
}

export function verifyGatewayExecutableReleaseRoot(outputRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root = path.resolve(outputRoot)
    const catalogPath = path.join(root, "manifest", "release-catalog.json")
    if (!(yield* fileSystem.exists(catalogPath))) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_output_invalid",
          message: "The gateway executable release catalog is missing.",
        }),
      )
    }
    const catalog = yield* decodeGatewayExecutableReleaseCatalog(
      yield* parseJson({
        source: yield* fileSystem.readFileString(catalogPath),
        logicalPath: "manifest/release-catalog.json",
      }),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: "The gateway executable release catalog is invalid.",
            details: cause,
          }),
      ),
    )
    const targets = catalog.targets.map((target) => target.target)
    if (new Set(targets).size !== targets.length) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_output_invalid",
          message: "The gateway executable release catalog repeats a target.",
        }),
      )
    }
    const manifests: GatewayExecutableReleaseManifest[] = []
    const resourceRelativePaths: string[] = []
    const expectedDatabaseBaseline =
      yield* inventoryDistroCurrentSchemaBaseline()
    for (const target of catalog.targets) {
      const executablePath = containedReleasePath({
        path,
        outputRoot: root,
        relativePath: target.executableRelativePath,
      })
      const manifestPath = containedReleasePath({
        path,
        outputRoot: root,
        relativePath: target.manifestRelativePath,
      })
      const expectedExecutableRelativePath =
        `targets/${target.target}/bin/outer` as const
      const expectedManifestRelativePath =
        `targets/${target.target}/manifest/release.json` as const
      if (
        target.executableRelativePath !== expectedExecutableRelativePath ||
        target.manifestRelativePath !== expectedManifestRelativePath ||
        !(yield* fileSystem.exists(executablePath)) ||
        !(yield* fileSystem.exists(manifestPath))
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${target.target} does not bind its canonical paths.`,
          }),
        )
      }
      const executableBytes = yield* fileSystem.readFile(executablePath)
      const manifestBytes = yield* fileSystem.readFile(manifestPath)
      if (
        sha256(executableBytes) !== target.executableSha256 ||
        sha256(manifestBytes) !== target.manifestSha256
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${target.target} bytes do not match the catalog.`,
          }),
        )
      }
      const manifest = yield* decodeGatewayExecutableReleaseManifest(
        yield* parseJson({
          source: new TextDecoder().decode(manifestBytes),
          logicalPath: target.manifestRelativePath,
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new GatewayExecutableCompileError({
              code: "compile_output_invalid",
              message: `Release manifest for ${target.target} is invalid.`,
              details: cause,
            }),
        ),
      )
      const configurationSha256 = sha256(
        canonicalReleaseJsonText(manifest.compileConfiguration),
      )
      const bundleCatalogSha256 = sha256(
        canonicalReleaseJsonText(manifest.builtInBundles),
      )
      const expectedExecutableSha256 =
        manifest.signedSha256 ?? manifest.unsignedSha256
      const signed = manifest.signedSha256 !== null
      if (
        manifest.releaseIdentity.target !== target.target ||
        manifest.releaseIdentity.releaseVersion !== catalog.releaseVersion ||
        manifest.releaseIdentity.sourceRevision !== catalog.sourceRevision ||
        manifest.releaseIdentity.bunVersion !== catalog.bunVersion ||
        manifest.releaseIdentity.sha256 !== target.executableSha256 ||
        expectedExecutableSha256 !== target.executableSha256 ||
        (signed
          ? manifest.releaseIdentity.platform !== "darwin" ||
            manifest.signingEnvelopeInventory.length === 0 ||
            !manifest.signingEnvelopeInventory.includes("bin/outer")
          : manifest.signingEnvelopeInventory.length !== 0) ||
        manifest.executableRelativePath !== "bin/outer" ||
        manifest.executableByteCount !== executableBytes.byteLength ||
        manifest.releaseIdentity.webShellSha256 !==
          manifest.embeddedWebShell.sha256 ||
        manifest.compileConfiguration.target !== target.target ||
        manifest.compileConfigurationSha256 !== configurationSha256 ||
        manifest.builtInBundleCatalogSha256 !== bundleCatalogSha256
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release manifest for ${target.target} has inconsistent identity bindings.`,
          }),
        )
      }
      for (const signedRelativePath of manifest.signingEnvelopeInventory) {
        const signedFilePath = containedReleasePath({
          path,
          outputRoot: path.join(root, "targets", target.target),
          relativePath: signedRelativePath,
        })
        if (
          !(yield* fileSystem.exists(signedFilePath)) ||
          (yield* fileSystem.stat(signedFilePath)).type !== "File"
        ) {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_output_invalid",
              message: `Release target ${target.target} signing envelope entry ${signedRelativePath} is missing.`,
            }),
          )
        }
      }
      verifyTargetExecutableMagic({
        target: target.target,
        bytes: executableBytes,
      })
      const builtInResourcePaths = yield* verifyBuiltInBundleResources({
        outputRoot: root,
        target: target.target,
        manifest,
      })
      const terminalCompanionResourcePaths =
        yield* verifyTerminalCompanionRelease({
          outputRoot: root,
          target: target.target,
          manifest,
        })
      const databaseBaselinePath = path.join(
        root,
        "targets",
        target.target,
        manifest.databaseBaseline.relativePath,
      )
      if (!(yield* fileSystem.exists(databaseBaselinePath))) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${target.target} omits its Distro current-schema baseline.`,
          }),
        )
      }
      const databaseBaselineBytes =
        yield* fileSystem.readFile(databaseBaselinePath)
      const databaseBaseline = yield* Schema.decodeUnknownEffect(
        DistroCurrentSchemaBaselineSchema,
        { onExcessProperty: "error" },
      )(
        yield* parseJson({
          source: new TextDecoder().decode(databaseBaselineBytes),
          logicalPath: manifest.databaseBaseline.relativePath,
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new GatewayExecutableCompileError({
              code: "compile_output_invalid",
              message: `Release target ${target.target} has an invalid Distro current-schema baseline.`,
              details: cause,
            }),
        ),
      )
      if (
        canonicalReleaseJsonText(databaseBaseline) !==
          canonicalReleaseJsonText(expectedDatabaseBaseline.document) ||
        databaseBaselineBytes.byteLength !==
          manifest.databaseBaseline.byteCount ||
        sha256(databaseBaselineBytes) !== manifest.databaseBaseline.sha256 ||
        manifest.databaseBaseline.schemaId !== databaseBaseline.schemaId ||
        manifest.databaseBaseline.generation !== databaseBaseline.generation ||
        manifest.databaseBaseline.objectCount !==
          databaseBaseline.catalog.length ||
        manifest.databaseBaseline.catalogFingerprint !==
          databaseBaseline.catalogFingerprint
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${target.target} Distro current-schema baseline disagrees with the source catalog.`,
          }),
        )
      }
      const execServerPath = path.join(
        root,
        "targets",
        target.target,
        manifest.execServer.relativePath,
      )
      const execServerBytes = yield* fileSystem.readFile(execServerPath)
      if (
        execServerBytes.byteLength !== manifest.execServer.byteCount ||
        sha256(execServerBytes) !== manifest.execServer.sha256
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${target.target} exec server bytes do not match its manifest.`,
          }),
        )
      }
      const expectedResourceRoots = [
        ...new Set([
          ...manifest.builtInBundles.map(
            (bundle) =>
              `resources/bundles/${bundle.artifactFingerprint.slice("sha256:".length)}`,
          ),
          manifest.terminalCompanion.releaseRelativeRoot,
          "resources/database",
          "resources/exec-server",
        ]),
        ...new Set(
          (manifest.nativeHelpers ?? []).map(
            (resource) => resource.rootRelativePath,
          ),
        ),
        ...(manifest.runtimeTargets ?? []).map(
          (resource) => resource.rootRelativePath,
        ),
      ]
      yield* verifyNativeHelperRoster({
        pluginRoots: manifest.builtInBundles.map((bundle) =>
          path.join(
            root,
            "targets",
            target.target,
            "resources/bundles",
            bundle.artifactFingerprint.slice("sha256:".length),
          ),
        ),
        resources: manifest.nativeHelpers ?? [],
        platform: manifest.releaseIdentity.platform,
        architecture: manifest.releaseIdentity.architecture,
      })
      for (const resource of manifest.nativeHelpers ?? []) {
        yield* verifyReleasedNativeHelper({
          releaseRoot: path.join(root, "targets", target.target),
          resource,
          platform: manifest.releaseIdentity.platform,
          architecture: manifest.releaseIdentity.architecture,
          signed,
        })
        const nativeFiles = yield* listRegularFiles({
          root: path.join(
            root,
            "targets",
            target.target,
            resource.rootRelativePath,
          ),
          invalidCode: "compile_output_invalid",
        })
        resourceRelativePaths.push(
          ...nativeFiles.map((file) =>
            normalizedRelativePath(path, root, file),
          ),
        )
      }
      for (const resource of manifest.runtimeTargets ?? []) {
        yield* resolveRuntimeTargetResource({
          hostReleaseRoot: path.join(root, "targets", target.target),
          target: resource.artifact.identity,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new GatewayExecutableCompileError({
                code: "compile_output_invalid",
                message: "Bundled runtime target failed its release binding.",
                details: cause,
              }),
          ),
        )
        const runtimeExecServerBytes = yield* fileSystem.readFile(
          path.join(
            root,
            "targets",
            target.target,
            resource.rootRelativePath,
            resource.execServer.relativePath,
          ),
        )
        if (
          runtimeExecServerBytes.byteLength !== resource.execServer.byteCount ||
          sha256(runtimeExecServerBytes) !== resource.execServer.sha256
        )
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_output_invalid",
              message: `Release target ${target.target} runtime target ${resource.rootRelativePath} exec server bytes do not match its manifest.`,
            }),
          )
        resourceRelativePaths.push(
          `targets/${target.target}/${resource.rootRelativePath}/artifact.json`,
          `targets/${target.target}/${resource.rootRelativePath}/bin/outer`,
          `targets/${target.target}/${resource.rootRelativePath}/${resource.execServer.relativePath}`,
        )
      }
      if (
        canonicalReleaseJsonText(manifest.requiredExternalResourceRoots) !==
        canonicalReleaseJsonText(expectedResourceRoots)
      ) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release target ${target.target} does not bind its exact product resource roots.`,
          }),
        )
      }
      resourceRelativePaths.push(
        ...builtInResourcePaths,
        ...terminalCompanionResourcePaths,
        `targets/${target.target}/${manifest.databaseBaseline.relativePath}`,
        `targets/${target.target}/${manifest.execServer.relativePath}`,
      )
      manifests.push(manifest)
    }
    const violations = yield* releaseOutputViolations({
      outputRoot: root,
      targets,
      resourceRelativePaths: [...new Set(resourceRelativePaths)],
    })
    if (violations.length > 0) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_output_invalid",
          message: violations.join("; "),
        }),
      )
    }
    return { catalog, manifests }
  })
}

function verifyFreshOutputRoot(outputRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    if (yield* fileSystem.exists(outputRoot)) {
      const info = yield* fileSystem.stat(outputRoot)
      if (info.type !== "Directory") {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release output ${outputRoot} is not a directory.`,
          }),
        )
      }
      const entries = yield* fileSystem.readDirectory(outputRoot)
      if (entries.length > 0) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release output ${outputRoot} must be empty.`,
          }),
        )
      }
    } else {
      yield* fileSystem.makeDirectory(outputRoot, { recursive: true })
    }
    return yield* fileSystem.realPath(path.resolve(outputRoot)).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: `Release output ${outputRoot} could not be canonicalized.`,
            details: cause,
          }),
      ),
    )
  })
}

function releaseOutputViolations(input: {
  readonly outputRoot: string
  readonly targets: ReadonlyArray<GatewayExecutableTarget>
  readonly resourceRelativePaths?: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const files = yield* listRegularFiles({
      root: input.outputRoot,
      invalidCode: "compile_output_invalid",
    })
    const allowed = new Set([
      "manifest/release-catalog.json",
      ...input.targets.flatMap((target) => [
        `targets/${target}/bin/outer`,
        `targets/${target}/manifest/release.json`,
      ]),
      ...(input.resourceRelativePaths ?? []),
    ])
    return files
      .map((file) => normalizedRelativePath(path, input.outputRoot, file))
      .filter((file) => !allowed.has(file))
      .map((file) => `undeclared release output ${file}`)
  })
}

function hostedReleaseTarget(input: {
  readonly root: string
  readonly releaseVersion: string
  readonly sourceRevision: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const { catalog } = yield* verifyGatewayExecutableReleaseRoot(input.root)
    const [hosted] = catalog.targets
    if (
      hosted === undefined ||
      catalog.targets.length !== 1 ||
      catalog.releaseVersion !== input.releaseVersion ||
      catalog.sourceRevision !== input.sourceRevision ||
      catalog.bunVersion !== Bun.version
    )
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: `The hosted Gateway release at ${input.root} is not one target of release ${input.releaseVersion} built from ${input.sourceRevision} with Bun ${Bun.version}.`,
        }),
      )
    return {
      target: hosted.target,
      executableSha256: hosted.executableSha256,
      manifestSha256: hosted.manifestSha256,
      releaseCatalogSha256: sha256(
        yield* fileSystem.readFile(
          path.join(input.root, "manifest", "release-catalog.json"),
        ),
      ),
    }
  })
}

function releaseBootsAsBuilt(input: {
  readonly distribution: ProductDistribution
  readonly runtimePacksOnly: boolean
  readonly releaseVersion: string
}) {
  return Effect.gen(function* () {
    if (input.runtimePacksOnly && input.distribution.plugins.length > 0)
      yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: `A release of runtime packs only carries no plugins, and this distribution lists ${input.distribution.plugins.length}.`,
        }),
      )
    if (!input.runtimePacksOnly)
      yield* validateRequiredSchedulerProvider(input.distribution).pipe(
        Effect.mapError(
          (cause) =>
            new GatewayExecutableCompileError({
              code: "compile_input_invalid",
              message: `This distribution's Gateway would refuse to start: ${cause.message}`,
              details: cause,
            }),
        ),
      )
    if (
      input.distribution.runtimePackSupply.runtimeExecutablePacks.length > 0 &&
      !releaseCarriesBundledClient(input.releaseVersion)
    )
      yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: `Release ${input.releaseVersion} would carry the outer client ${bundledClientVersion}, and its Gateway would refuse its runtime packs and run no Task, since the two must share x.y.z. Leave out --release-version, or give ${bundledClientVersion} or a pre-release of it, such as ${bundledClientVersion}-beta.1.`,
        }),
      )
  })
}

export function buildGatewayExecutableRelease(
  options: GatewayExecutableCompileOptions,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const repositoryRoot = path.resolve(options.repositoryRoot)
    const trustedBoundaryModule = options.trustedBoundaryModule
      ? yield* fileSystem.realPath(
          path.resolve(repositoryRoot, options.trustedBoundaryModule),
        )
      : undefined
    if (trustedBoundaryModule) {
      const relative = path.relative(repositoryRoot, trustedBoundaryModule)
      if (
        relative.startsWith("..") ||
        path.isAbsolute(relative) ||
        !/\.(?:ts|mjs|js)$/u.test(relative)
      )
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_input_invalid",
            message:
              "Trusted host boundary module must be a source module within the product repository.",
          }),
        )
    }
    const outputRoot = yield* verifyFreshOutputRoot(options.outputRoot)
    const preparationAuthority = yield* prepareProductPluginAuthority({
      repositoryRoot,
      distributionFile: path.resolve(options.distributionFile),
      distributionRoot: path.resolve(options.distributionRoot),
      preparationReportPath: path.resolve(options.preparationReportPath),
      preparationAuthorityRoot: path.resolve(options.preparationAuthorityRoot),
      outputRoot,
    })
    const preparedDistributionFile = path.resolve(
      options.distributionRoot,
      preparationAuthority.distributionRelativePath,
    )
    const sourceDistribution = yield* loadProductDistributionFile({
      filePath: preparedDistributionFile,
      productRoot: path.resolve(options.distributionRoot),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_bundle_catalog_invalid",
            message: "The product distribution document is invalid.",
            details: cause,
          }),
      ),
    )
    if (!options.releaseVersion.trim() || !options.sourceRevision.trim()) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: "Release version and source revision must be non-empty.",
        }),
      )
    }
    yield* releaseBootsAsBuilt({
      distribution: sourceDistribution,
      runtimePacksOnly: options.runtimePacksOnly === true,
      releaseVersion: options.releaseVersion.trim(),
    })
    if (options.targets.length === 0) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_target_invalid",
          message: "At least one explicit compile target is required.",
        }),
      )
    }
    const hostedTargets = yield* Effect.forEach(
      options.hostedReleaseRoots ?? [],
      (root) =>
        hostedReleaseTarget({
          root,
          releaseVersion: options.releaseVersion.trim(),
          sourceRevision: options.sourceRevision.trim(),
        }),
    )
    if (
      new Set(hostedTargets.map((hosted) => hosted.target)).size !==
      hostedTargets.length
    ) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: "Two hosted Gateway releases name the same target.",
        }),
      )
    }
    const targets: GatewayExecutableTarget[] = []
    for (const target of [
      ...options.targets,
      ...(options.runtimeTargets ?? []).filter(
        (target) => !options.targets.includes(target),
      ),
    ]) {
      const decoded = yield* decodeGatewayExecutableTarget(target).pipe(
        Effect.mapError(
          (cause) =>
            new GatewayExecutableCompileError({
              code: "compile_target_invalid",
              message: `Unknown gateway executable target ${target}.`,
              details: cause,
            }),
        ),
      )
      if (targets.includes(decoded)) {
        return yield* Effect.fail(
          new GatewayExecutableCompileError({
            code: "compile_target_invalid",
            message: `Duplicate gateway executable target ${decoded}.`,
          }),
        )
      }
      targets.push(decoded)
    }

    if (options.buildWeb) {
      yield* runCommand({
        argv: ["bun", "run", "--cwd", "products/web", "build"],
        cwd: repositoryRoot,
      })
    }
    const webRoot = path.join(repositoryRoot, "products/web/dist")
    const webShell = yield* inventoryEmbeddedWebShell(webRoot)
    const sourceBuiltInBundleInputs =
      yield* inventoryBuiltInBundleInputs(sourceDistribution)
    yield* verifyPreparedProductPluginAuthority({
      authority: preparationAuthority,
      distribution: sourceDistribution,
      distributionFile: preparedDistributionFile,
      distributionRoot: path.resolve(options.distributionRoot),
      builtInBundleInputs: sourceBuiltInBundleInputs,
    })
    const canonicalPreparationAuthorityRoot = yield* fileSystem.realPath(
      path.resolve(options.preparationAuthorityRoot),
    )
    const preparedArtifactRootByRelativePath = new Map(
      preparationAuthority.artifacts.map((artifact) => [
        artifact.relativePath,
        path.join(
          canonicalPreparationAuthorityRoot,
          artifact.authorityRelativeRoot,
        ),
      ]),
    )
    const distribution: ProductDistribution = {
      ...sourceDistribution,
      plugins: sourceDistribution.plugins.map((plugin) => {
        const relativeRoot = normalizedRelativePath(
          path,
          path.resolve(options.distributionRoot),
          plugin.sourceRoot,
        )
        const sourceRoot = preparedArtifactRootByRelativePath.get(relativeRoot)
        if (!sourceRoot) {
          throw new GatewayExecutableCompileError({
            code: "compile_bundle_catalog_invalid",
            message: `Prepared product plugin authority omits ${relativeRoot}.`,
          })
        }
        return { ...plugin, sourceRoot }
      }),
    }
    if (options.bundleOptionalPlugins && options.hostedMarketplace)
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message:
            "Choose one of --bundle-optional-plugins and --hosted-marketplace.",
        }),
      )
    if (options.releaseAssetsUrl !== undefined && !options.hostedMarketplace)
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message:
            "--release-assets-url names the release files of a --hosted-marketplace build.",
        }),
      )
    if (
      options.releaseAssetsUrl !== undefined &&
      !/^https:\/\/[^\s/?#]+\/[^\s?#]+\/$/u.test(options.releaseAssetsUrl)
    )
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: `--release-assets-url ${options.releaseAssetsUrl} must be an https:// folder ending in /.`,
        }),
      )
    if (
      options.placeSigningKeySha256 !== undefined &&
      !/^[0-9a-f]{64}$/u.test(options.placeSigningKeySha256)
    )
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: `--place-signing-key-sha256 ${options.placeSigningKeySha256} must be the 64 lowercase hexadecimal digits of the SHA-256 of the DER public key that signs this release's place packages.`,
        }),
      )
    if (
      options.marketplaceCatalogUrl !== undefined &&
      !options.hostedMarketplace
    )
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message:
            "--marketplace-catalog-url names the catalog of a --hosted-marketplace build.",
        }),
      )
    const catalogAddressIssue =
      options.marketplaceCatalogUrl === undefined
        ? undefined
        : URL.canParse(options.marketplaceCatalogUrl)
          ? marketplaceAddressIssue(new URL(options.marketplaceCatalogUrl))
          : `${options.marketplaceCatalogUrl} is not a URL.`
    if (catalogAddressIssue !== undefined)
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: catalogAddressIssue,
        }),
      )
    const updateSettingsIssue =
      options.hostedUpdates === undefined
        ? undefined
        : options.hostedMarketplace
          ? hostedUpdateSettingsIssue(options.hostedUpdates)
          : "--hosted-update-channel names the release channel of a --hosted-marketplace build."
    if (updateSettingsIssue !== undefined)
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message: updateSettingsIssue,
        }),
      )
    if (
      !options.bundleOptionalPlugins &&
      !options.hostedMarketplace &&
      distribution.plugins.some((plugin) => !plugin.isDefault)
    )
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_input_invalid",
          message:
            "A release with optional plugins needs --bundle-optional-plugins or --hosted-marketplace.",
        }),
      )
    const embeddedPlugins = distribution.plugins.filter(
      (plugin) => !options.hostedMarketplace || plugin.isDefault,
    )
    const embeddedDistribution: ProductDistribution = options.hostedMarketplace
      ? {
          ...distribution,
          ...(yield* resolvePluginHostDeclarations(embeddedPlugins)),
          plugins: embeddedPlugins,
        }
      : distribution
    const builtInBundleInputs = yield* inventoryBuiltInBundleInputs({
      ...distribution,
      plugins: distribution.plugins.filter(
        (plugin) => options.bundleOptionalPlugins || plugin.isDefault,
      ),
    })
    const builtInBundles = builtInBundleInputs.map((input) => input.identity)
    const builtInBundleCatalogSha256 = sha256(
      canonicalReleaseJsonText(builtInBundles),
    )
    const databaseBaseline = yield* inventoryDistroCurrentSchemaBaseline()
    const determinismRoot = path.join(outputRoot, ".determinism")
    const entrypointModules = Object.fromEntries([
      ...gatewayExecutableEntrypointModules({
        path,
        repositoryRoot,
        trustedBoundaryModule,
      }),
      ...webShell.assets.map((asset, index) => [
        embeddedWebAssetCompileSpecifier(index),
        path.join(webRoot, asset.sourceRelativePath),
      ]),
    ])

    const pluginRuntimeProtocolVersions = [
      ...new Set(
        builtInBundles.map((bundle) => bundle.pluginRuntimeProtocolVersion),
      ),
    ]
    if (pluginRuntimeProtocolVersions.length > 1) {
      return yield* Effect.fail(
        new GatewayExecutableCompileError({
          code: "compile_bundle_catalog_invalid",
          message: `Built-in bundles disagree on plugin runtime protocol: ${pluginRuntimeProtocolVersions.join(", ")}.`,
        }),
      )
    }
    const pluginRuntimeProtocolVersion =
      pluginRuntimeProtocolVersions[0] ?? PLUGIN_API_VERSION
    const codesignSemaphore = yield* Semaphore.make(1)
    const buildTarget = (target: GatewayExecutableTarget) =>
      Effect.gen(function* () {
        const configuration = gatewayExecutableTargetConfiguration(target)
        const compileConfig = gatewayExecutableCompileConfiguration(target)
        const terminalCompanion = yield* inventoryTerminalCompanionRelease({
          repositoryRoot,
          productId: distribution.identity.id,
          target,
        })
        const terminalNativeLibrary = terminalCompanion.manifest.assets.find(
          (asset) => asset.kind === "native-library",
        )
        if (!terminalNativeLibrary) {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_input_invalid",
              message: `Terminal companion target ${target} has no native library.`,
            }),
          )
        }
        const entrypointSource = generatedCompileEntrypoint({
          trustedBoundaryModule,
          manifest: webShell,
        })
        const entrypointFiles = {
          [EMBEDDED_PRODUCT_DISTRIBUTION_COMPILE_SPECIFIER]:
            new TextEncoder().encode(
              embeddedProductDistributionText({
                bundleOptionalPlugins: options.bundleOptionalPlugins,
                hostedMarketplace: options.hostedMarketplace,
                marketplaceCatalogUrl: options.marketplaceCatalogUrl,
                hostedUpdates: options.hostedUpdates,
                releaseAssetsUrl: options.releaseAssetsUrl,
                placeSigningKeySha256: options.placeSigningKeySha256,
                distribution: embeddedDistribution,
              }),
            ),
        }
        const identityInput: GatewayExecutableRuntimeIdentityInput = {
          releaseVersion: options.releaseVersion.trim(),
          sourceRevision: options.sourceRevision.trim(),
          target,
          platform: configuration.platform,
          architecture: configuration.architecture,
          compatibilityTier: configuration.compatibilityTier,
          bunVersion: Bun.version,
          gatewayContractVersion: String(CONTRACT_REVISION),
          pluginRuntimeProtocolVersion,
          webShellSha256: webShell.sha256,
          marketplaceCatalogSha256: null,
          marketplaceRosterSha256: null,
        }
        const targetRoot = path.join(outputRoot, "targets", target)
        const executablePath = path.join(targetRoot, "bin", "outer")
        const repeatedPath = path.join(determinismRoot, target, "bin", "outer")
        yield* fileSystem.makeDirectory(path.dirname(executablePath), {
          recursive: true,
        })
        const firstBuild = yield* compileGatewayExecutableTarget({
          repositoryRoot,
          entrypointSource,
          entrypointModules,
          entrypointFiles,
          outfile: executablePath,
          target,
          identity: identityInput,
          terminalNativeLibraryRelativePath: terminalNativeLibrary.relativePath,
        })
        yield* fileSystem.chmod(executablePath, 0o755)
        const executableBytes = yield* fileSystem.readFile(executablePath)
        if (options.singleCompile !== true) {
          yield* fileSystem.makeDirectory(path.dirname(repeatedPath), {
            recursive: true,
          })
          yield* compileGatewayExecutableTarget({
            repositoryRoot,
            entrypointSource,
            entrypointModules,
            entrypointFiles,
            outfile: repeatedPath,
            target,
            identity: identityInput,
            terminalNativeLibraryRelativePath:
              terminalNativeLibrary.relativePath,
          })
          const repeatedBytes = yield* fileSystem.readFile(repeatedPath)
          if (
            executableBytes.byteLength !== repeatedBytes.byteLength ||
            sha256(executableBytes) !== sha256(repeatedBytes)
          ) {
            return yield* Effect.fail(
              new GatewayExecutableCompileError({
                code: "compile_nondeterministic",
                message: `Repeated unsigned build for ${target} is not byte-identical.`,
              }),
            )
          }
        }
        verifyTargetExecutableMagic({ target, bytes: executableBytes })
        if (containsDeveloperCheckoutPath(executableBytes, repositoryRoot)) {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_output_invalid",
              message: `Compiled target ${target} retains the developer checkout path ${repositoryRoot}.`,
            }),
          )
        }
        const nativeHelpers = yield* stageNativeHelperResources({
          targetRoot,
          authorityRoot: canonicalPreparationAuthorityRoot,
          pluginRoots: builtInBundleInputs.map((bundle) => bundle.sourceRoot),
          platform: configuration.platform,
          architecture: configuration.architecture,
        })
        yield* stageBuiltInBundleResources({
          targetRoot,
          bundles: builtInBundleInputs,
        })
        yield* stageTerminalCompanionRelease({
          targetRoot,
          release: terminalCompanion,
        })
        yield* stageDistroCurrentSchemaBaseline({
          targetRoot,
          baseline: databaseBaseline,
        })
        const execServer = yield* stageExecServerResource({
          repositoryRoot,
          targetRoot,
          platform: configuration.platform,
          architecture: configuration.architecture,
        })
        const unexpectedBuildOutputs = firstBuild.outputPaths.filter(
          (outputPath) =>
            path.resolve(outputPath) !== path.resolve(executablePath),
        )
        if (unexpectedBuildOutputs.length > 0) {
          return yield* Effect.fail(
            new GatewayExecutableCompileError({
              code: "compile_output_invalid",
              message: `Bun emitted undeclared files for ${target}: ${unexpectedBuildOutputs.join(", ")}.`,
            }),
          )
        }
        const unsignedSha256 = sha256(executableBytes)
        const signedDarwin =
          options.darwinSigning !== undefined &&
          configuration.platform === "darwin"
            ? yield* signDarwinGatewayTarget({
                repositoryRoot,
                targetRoot,
                executablePath,
                execServer,
                terminalCompanion,
                nativeHelpers,
                signing: options.darwinSigning,
                withCodesignLock: codesignSemaphore.withPermits(1),
              })
            : null
        const executableSha256 = signedDarwin?.signedSha256 ?? unsignedSha256
        const executableByteCount =
          signedDarwin?.executableByteCount ?? executableBytes.byteLength
        const finalExecServer = signedDarwin?.execServer ?? execServer
        const finalTerminalCompanion =
          signedDarwin?.terminalCompanionManifest ?? terminalCompanion.manifest
        const finalNativeHelpers = signedDarwin?.nativeHelpers ?? nativeHelpers
        const releaseIdentity = {
          releaseVersion: identityInput.releaseVersion,
          sourceRevision: identityInput.sourceRevision,
          target: identityInput.target,
          platform: identityInput.platform,
          architecture: identityInput.architecture,
          compatibilityTier: identityInput.compatibilityTier,
          bunVersion: identityInput.bunVersion,
          gatewayContractVersion: identityInput.gatewayContractVersion,
          pluginRuntimeProtocolVersion:
            identityInput.pluginRuntimeProtocolVersion,
          webShellSha256: identityInput.webShellSha256,
          marketplaceCatalogSha256: identityInput.marketplaceCatalogSha256,
          marketplaceRosterSha256: identityInput.marketplaceRosterSha256,
          sha256: executableSha256,
        }
        const manifest = yield* decodeGatewayExecutableReleaseManifest({
          schemaVersion: GATEWAY_EXECUTABLE_RELEASE_MANIFEST_SCHEMA_VERSION,
          releaseIdentity,
          executableRelativePath: "bin/outer",
          executableByteCount,
          unsignedSha256,
          signedSha256: signedDarwin?.signedSha256 ?? null,
          compileConfiguration: compileConfig,
          compileConfigurationSha256: sha256(
            canonicalReleaseJsonText(compileConfig),
          ),
          embeddedWebShell: webShell,
          builtInBundles,
          builtInBundleCatalogSha256,
          terminalCompanion: finalTerminalCompanion,
          databaseBaseline: databaseBaseline.manifest,
          execServer: finalExecServer,
          nativeHelpers: finalNativeHelpers,
          buildGraph: firstBuild.buildGraph,
          requiredExternalResourceRoots: [
            ...new Set([
              ...builtInBundles.map(
                (bundle) =>
                  `resources/bundles/${bundle.artifactFingerprint.slice("sha256:".length)}`,
              ),
              finalTerminalCompanion.releaseRelativeRoot,
              "resources/database",
              "resources/exec-server",
            ]),
            ...new Set(
              finalNativeHelpers.map((resource) => resource.rootRelativePath),
            ),
          ],
          signingEnvelopeInventory:
            signedDarwin?.signingEnvelopeInventory ?? [],
        }).pipe(
          Effect.mapError(
            (cause) =>
              new GatewayExecutableCompileError({
                code: "compile_output_invalid",
                message: `Release manifest for ${target} failed schema validation.`,
                details: cause,
              }),
          ),
        )
        const manifestPath = path.join(targetRoot, "manifest", "release.json")
        yield* fileSystem.makeDirectory(path.dirname(manifestPath), {
          recursive: true,
        })
        yield* writeCanonicalJson(manifestPath, manifest)
        const manifestBytes = yield* fileSystem.readFile(manifestPath)
        return {
          target,
          executableRelativePath: `targets/${target}/bin/outer`,
          executableSha256,
          manifestRelativePath: `targets/${target}/manifest/release.json`,
          manifestSha256: sha256(manifestBytes),
        } satisfies GatewayExecutableReleaseCatalog["targets"][number]
      })
    const catalogTargets = yield* Effect.forEach(targets, buildTarget, {
      concurrency: options.targetConcurrency ?? 1,
    })

    yield* fileSystem.remove(determinismRoot, { recursive: true, force: true })
    const finalCatalogTargets = options.runtimeTargets?.length
      ? yield* stageRuntimeTargetResources({
          outputRoot,
          targets: catalogTargets,
          runtimeTargets: options.runtimeTargets,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new GatewayExecutableCompileError({
                code: "compile_output_invalid",
                message: "Bundled runtime target staging failed.",
                details: cause,
              }),
          ),
        )
      : catalogTargets
    const namedCatalogTargets = yield* namePlaceRuntimes({
      outputRoot,
      targets: finalCatalogTargets,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: "Naming this release's place runtimes failed.",
            details: cause,
          }),
      ),
    )
    const catalog = yield* decodeGatewayExecutableReleaseCatalog({
      schemaVersion: GATEWAY_EXECUTABLE_RELEASE_CATALOG_SCHEMA_VERSION,
      releaseVersion: options.releaseVersion.trim(),
      sourceRevision: options.sourceRevision.trim(),
      bunVersion: Bun.version,
      targets: namedCatalogTargets,
      ...(hostedTargets.length === 0 ? {} : { hostedTargets }),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new GatewayExecutableCompileError({
            code: "compile_output_invalid",
            message: "The gateway executable release catalog is invalid.",
            details: cause,
          }),
      ),
    )
    const catalogPath = path.join(
      outputRoot,
      "manifest",
      "release-catalog.json",
    )
    yield* fileSystem.makeDirectory(path.dirname(catalogPath), {
      recursive: true,
    })
    yield* writeCanonicalJson(catalogPath, catalog)
    yield* verifyGatewayExecutableReleaseRoot(outputRoot)
    return { catalog, catalogPath, outputRoot, webShell, builtInBundles }
  }).pipe(Effect.provide(Layer.mergeAll(BunServices.layer)))
}

export const allSupportedGatewayExecutableTargets =
  SUPPORTED_GATEWAY_EXECUTABLE_TARGETS.map(
    (configuration) => configuration.target,
  )
