import {
  SidecarNativeHelperSchema,
  SidecarPayloadHashSchema,
  SidecarPayloadRefSchema,
} from "@outer/authoring/sidecar-payload"
import { RuntimeExecutableTargetArtifactSchema } from "@outer/services/runtime-executable/runtime-target"
import {
  TUI_COMPATIBILITY_POLICY_VERSION,
  TUI_CREDENTIAL_SCHEMA_VERSION,
  TUI_GATEWAY_SUPERVISOR_CONTRACT_VERSION,
} from "@outer/gate/contracts/terminal-companion-release"
import { Schema } from "effect"

import {
  GatewayExecutableRuntimeIdentityInputSchema,
  GatewayExecutableTargetSchema,
  Sha256ContentAddressSchema,
  gatewayExecutableTargetConfiguration,
} from "#outer/runtime-executable/runtime-identity-input"

export const DISTRO_CURRENT_SCHEMA_BASELINE_SCHEMA_VERSION =
  "outer.distro-current-schema-baseline.v1" as const
export const EMBEDDED_WEB_SHELL_SCHEMA_VERSION =
  "outer.embedded-web-shell.v1" as const
export const TERMINAL_COMPANION_RELEASE_SCHEMA_VERSION =
  "outer.terminal-companion-release.v1" as const

export {
  SUPPORTED_GATEWAY_EXECUTABLE_TARGETS,
  gatewayExecutableTargetConfiguration,
  type GatewayExecutableRuntimeIdentityInput,
  type GatewayExecutableTarget,
} from "#outer/runtime-executable/runtime-identity-input"

export const GATEWAY_EXECUTABLE_RELEASE_MANIFEST_SCHEMA_VERSION =
  "outer.gateway-executable-release.v6" as const
export const GATEWAY_EXECUTABLE_RELEASE_CATALOG_SCHEMA_VERSION =
  "outer.gateway-executable-catalog.v1" as const
export const GATEWAY_EXECUTABLE_COMPILE_CONFIGURATION_VERSION =
  "outer.gateway-executable-compile.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveIntegerSchema = NonNegativeIntegerSchema.check(
  Schema.isGreaterThanOrEqualTo(1),
)

/**
 * Windows is deliberately absent until a Windows product/release matrix exists.
 * Producers decode only the supported list and never replace an unknown target
 * with the current build host.
 */

export const EmbeddedWebAssetSchema = Schema.Struct({
  routePath: NonEmptyStringSchema,
  sourceRelativePath: NonEmptyStringSchema,
  byteCount: PositiveIntegerSchema,
  sha256: Sha256ContentAddressSchema,
})
export type EmbeddedWebAsset = Schema.Schema.Type<typeof EmbeddedWebAssetSchema>

export const EmbeddedWebShellManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EMBEDDED_WEB_SHELL_SCHEMA_VERSION),
  sha256: Sha256ContentAddressSchema,
  assetCount: PositiveIntegerSchema,
  totalBytes: PositiveIntegerSchema,
  entryDocumentRoute: Schema.Literal("/index.html"),
  assets: Schema.Array(EmbeddedWebAssetSchema).check(Schema.isMinLength(1)),
})
export type EmbeddedWebShellManifest = Schema.Schema.Type<
  typeof EmbeddedWebShellManifestSchema
>

export const BuiltInBundleFingerprintSchema = Schema.Struct({
  packageName: NonEmptyStringSchema,
  pluginId: NonEmptyStringSchema,
  pluginRuntimeProtocolVersion: NonEmptyStringSchema,
  artifactFingerprint: Sha256ContentAddressSchema,
  integritySha256: Sha256ContentAddressSchema,
})
export type BuiltInBundleFingerprint = Schema.Schema.Type<
  typeof BuiltInBundleFingerprintSchema
>

export const GatewayExecutableCompileConfigurationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    GATEWAY_EXECUTABLE_COMPILE_CONFIGURATION_VERSION,
  ),
  target: GatewayExecutableTargetSchema,
  entrypoint: Schema.Literal(
    "packages/distro/src/runtime-executable/entrypoint.ts",
  ),
  conditions: Schema.Tuple([Schema.Literal("development")]),
  minify: Schema.Struct({
    whitespace: Schema.Boolean,
    syntax: Schema.Boolean,
    identifiers: Schema.Literal(false),
  }),
  bytecode: Schema.Boolean,
  sourcemap: Schema.Literal("none"),
  autoloadDotenv: Schema.Literal(false),
  autoloadBunfig: Schema.Literal(false),
  autoloadTsconfig: Schema.Literal(false),
  autoloadPackageJson: Schema.Literal(false),
})
export type GatewayExecutableCompileConfiguration = Schema.Schema.Type<
  typeof GatewayExecutableCompileConfigurationSchema
>

const GatewayExecutableReleaseIdentitySchema = Schema.Struct({
  ...GatewayExecutableRuntimeIdentityInputSchema.fields,
  sha256: Sha256ContentAddressSchema,
})

export const GatewayExecutableBuildGraphSchema = Schema.Struct({
  inputCount: PositiveIntegerSchema,
  inputSha256: Sha256ContentAddressSchema,
  externalImports: Schema.Array(Schema.String),
})

export const DistroCurrentSchemaBaselineSchema = Schema.Struct({
  schemaVersion: Schema.Literal(DISTRO_CURRENT_SCHEMA_BASELINE_SCHEMA_VERSION),
  schemaId: NonEmptyStringSchema,
  generation: PositiveIntegerSchema,
  catalogFingerprint: Sha256ContentAddressSchema,
  catalog: Schema.Array(
    Schema.Struct({
      type: Schema.Literals(["table", "index", "trigger", "view"]),
      name: NonEmptyStringSchema,
      tableName: NonEmptyStringSchema,
      sql: NonEmptyStringSchema,
    }),
  ).check(Schema.isMinLength(1)),
})
export type DistroCurrentSchemaBaseline = Schema.Schema.Type<
  typeof DistroCurrentSchemaBaselineSchema
>

const EmbeddedDistroCurrentSchemaBaselineSchema = Schema.Struct({
  relativePath: Schema.Literal("resources/database/current-schema.json"),
  schemaId: NonEmptyStringSchema,
  generation: PositiveIntegerSchema,
  objectCount: PositiveIntegerSchema,
  byteCount: PositiveIntegerSchema,
  sha256: Sha256ContentAddressSchema,
  catalogFingerprint: Sha256ContentAddressSchema,
})

export const TerminalCompanionReleaseAssetSchema = Schema.Struct({
  kind: Schema.Literals(["native-library", "parser-worker"]),
  relativePath: NonEmptyStringSchema,
  byteCount: PositiveIntegerSchema,
  sha256: Sha256ContentAddressSchema,
  mode: Schema.Literal("0644"),
})
export type TerminalCompanionReleaseAsset = Schema.Schema.Type<
  typeof TerminalCompanionReleaseAssetSchema
>

export const TerminalCompanionReleaseManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TERMINAL_COMPANION_RELEASE_SCHEMA_VERSION),
  releaseRelativeRoot: Schema.Literal("resources/tui"),
  productId: NonEmptyStringSchema,
  tuiVersion: NonEmptyStringSchema,
  sdkVersion: NonEmptyStringSchema,
  gatewayContractVersion: NonEmptyStringSchema,
  compatibilityPolicyVersion: Schema.Literal(TUI_COMPATIBILITY_POLICY_VERSION),
  supervisorContractVersion: Schema.Literal(
    TUI_GATEWAY_SUPERVISOR_CONTRACT_VERSION,
  ),
  opentuiPackage: NonEmptyStringSchema,
  opentuiVersion: NonEmptyStringSchema,
  nativePackage: NonEmptyStringSchema,
  nativePackageVersion: NonEmptyStringSchema,
  credentialBackend: Schema.Literals([
    "linux_secret_service",
    "macos_keychain",
  ]),
  credentialSchemaVersion: Schema.Literal(TUI_CREDENTIAL_SCHEMA_VERSION),
  localSchemaVersion: NonEmptyStringSchema,
  buildVariant: Schema.Literal("production"),
  target: GatewayExecutableTargetSchema,
  assets: Schema.Array(TerminalCompanionReleaseAssetSchema).check(
    Schema.isMinLength(2),
  ),
}).check(
  Schema.makeFilter((manifest) => {
    const paths = new Set<string>()
    let previousPath = ""
    let parserWorkers = 0
    let nativeLibraries = 0
    for (const asset of manifest.assets) {
      const normalized = asset.relativePath.replace(/\\/gu, "/")
      const segments = normalized.split("/")
      if (
        normalized !== asset.relativePath ||
        normalized.startsWith("/") ||
        segments.some(
          (segment) => !segment || segment === "." || segment === "..",
        )
      ) {
        return "Terminal companion assets must stay inside their release root."
      }
      if (
        paths.has(normalized) ||
        (previousPath && previousPath.localeCompare(normalized) >= 0)
      ) {
        return "Terminal companion assets must be unique and canonically ordered."
      }
      if (asset.kind === "parser-worker") parserWorkers += 1
      if (asset.kind === "native-library") nativeLibraries += 1
      paths.add(normalized)
      previousPath = normalized
    }
    if (parserWorkers !== 1 || nativeLibraries !== 1) {
      return "Terminal companion releases require exactly one parser worker and native library."
    }
    return undefined
  }),
)
export type TerminalCompanionReleaseManifest = Schema.Schema.Type<
  typeof TerminalCompanionReleaseManifestSchema
>

export const ReleasedNativeHelperSchema = Schema.Struct({
  pluginId: NonEmptyStringSchema,
  sidecarId: NonEmptyStringSchema,
  ref: SidecarPayloadRefSchema,
  expectedHash: SidecarPayloadHashSchema,
  nativeHelper: SidecarNativeHelperSchema,
  rootRelativePath: SidecarPayloadRefSchema,
  inventory: Schema.Array(
    Schema.Struct({
      relativePath: Schema.String,
      kind: Schema.Literals(["file", "directory", "symlink"]),
      mode: NonNegativeIntegerSchema,
      sha256: Schema.NullOr(Sha256ContentAddressSchema),
      linkTarget: Schema.NullOr(Schema.String),
    }),
  ),
})
export type ReleasedNativeHelper = Schema.Schema.Type<
  typeof ReleasedNativeHelperSchema
>

export const RELEASED_EXEC_SERVER_RELATIVE_PATH =
  "resources/exec-server/outer-exec-server" as const

export const ReleasedExecServerSchema = Schema.Struct({
  relativePath: Schema.Literal(RELEASED_EXEC_SERVER_RELATIVE_PATH),
  byteCount: PositiveIntegerSchema,
  sha256: Sha256ContentAddressSchema,
})
export type ReleasedExecServer = Schema.Schema.Type<
  typeof ReleasedExecServerSchema
>

export const RUNTIME_TARGET_EXEC_SERVER_RELATIVE_PATH =
  "exec-server/outer-exec-server" as const

const RuntimeTargetExecServerSchema = Schema.Struct({
  relativePath: Schema.Literal(RUNTIME_TARGET_EXEC_SERVER_RELATIVE_PATH),
  byteCount: PositiveIntegerSchema,
  sha256: Sha256ContentAddressSchema,
})

export const GatewayExecutableReleaseManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    GATEWAY_EXECUTABLE_RELEASE_MANIFEST_SCHEMA_VERSION,
  ),
  releaseIdentity: GatewayExecutableReleaseIdentitySchema,
  executableRelativePath: Schema.Literal("bin/outer"),
  executableByteCount: PositiveIntegerSchema,
  unsignedSha256: Sha256ContentAddressSchema,
  signedSha256: Schema.NullOr(Sha256ContentAddressSchema),
  compileConfiguration: GatewayExecutableCompileConfigurationSchema,
  compileConfigurationSha256: Sha256ContentAddressSchema,
  embeddedWebShell: EmbeddedWebShellManifestSchema,
  builtInBundles: Schema.Array(BuiltInBundleFingerprintSchema),
  builtInBundleCatalogSha256: Sha256ContentAddressSchema,
  terminalCompanion: TerminalCompanionReleaseManifestSchema,
  databaseBaseline: EmbeddedDistroCurrentSchemaBaselineSchema,
  execServer: ReleasedExecServerSchema,
  runtimeTargets: Schema.optional(
    Schema.Array(
      Schema.Struct({
        rootRelativePath: Schema.String.check(
          Schema.isPattern(/^resources\/runtime-targets\/[a-z0-9-]+$/u),
        ),
        manifestSha256: Sha256ContentAddressSchema,
        artifact: RuntimeExecutableTargetArtifactSchema,
        execServer: RuntimeTargetExecServerSchema,
      }),
    ),
  ),
  placeRuntimes: Schema.optional(
    Schema.Array(RuntimeExecutableTargetArtifactSchema),
  ),
  nativeHelpers: Schema.optional(Schema.Array(ReleasedNativeHelperSchema)),
  buildGraph: GatewayExecutableBuildGraphSchema,
  requiredExternalResourceRoots: Schema.Array(NonEmptyStringSchema),
  signingEnvelopeInventory: Schema.Array(Schema.String),
}).check(
  Schema.makeFilter((manifest) => {
    const selectedTarget = gatewayExecutableTargetConfiguration(
      manifest.releaseIdentity.target,
    )
    if (
      manifest.releaseIdentity.platform !== selectedTarget.platform ||
      manifest.releaseIdentity.architecture !== selectedTarget.architecture
    ) {
      return "Gateway release identity platform and architecture must match its target."
    }
    if (
      (manifest.releaseIdentity.marketplaceCatalogSha256 === null) !==
      (manifest.releaseIdentity.marketplaceRosterSha256 === null)
    ) {
      return "Compiled marketplace release identity must be all-null or all-present."
    }
    return undefined
  }),
)
export type GatewayExecutableReleaseManifest = Schema.Schema.Type<
  typeof GatewayExecutableReleaseManifestSchema
>

const GatewayExecutableReleaseCatalogTargetSchema = Schema.Struct({
  target: GatewayExecutableTargetSchema,
  executableRelativePath: NonEmptyStringSchema,
  executableSha256: Sha256ContentAddressSchema,
  manifestRelativePath: NonEmptyStringSchema,
  manifestSha256: Sha256ContentAddressSchema,
})

const GatewayExecutableHostedTargetSchema = Schema.Struct({
  target: GatewayExecutableTargetSchema,
  executableSha256: Sha256ContentAddressSchema,
  manifestSha256: Sha256ContentAddressSchema,
  releaseCatalogSha256: Sha256ContentAddressSchema,
})

export const GatewayExecutableReleaseCatalogSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    GATEWAY_EXECUTABLE_RELEASE_CATALOG_SCHEMA_VERSION,
  ),
  releaseVersion: NonEmptyStringSchema,
  sourceRevision: NonEmptyStringSchema,
  bunVersion: NonEmptyStringSchema,
  targets: Schema.Array(GatewayExecutableReleaseCatalogTargetSchema).check(
    Schema.isMinLength(1),
  ),
  hostedTargets: Schema.optional(
    Schema.Array(GatewayExecutableHostedTargetSchema),
  ),
})
export type GatewayExecutableReleaseCatalog = Schema.Schema.Type<
  typeof GatewayExecutableReleaseCatalogSchema
>

export const decodeGatewayExecutableTarget = Schema.decodeUnknownEffect(
  GatewayExecutableTargetSchema,
  { onExcessProperty: "error" },
)
export const decodeEmbeddedWebShellManifest = Schema.decodeUnknownEffect(
  EmbeddedWebShellManifestSchema,
  { onExcessProperty: "error" },
)
export const decodeGatewayExecutableReleaseManifest =
  Schema.decodeUnknownEffect(GatewayExecutableReleaseManifestSchema, {
    onExcessProperty: "error",
  })
export const decodeGatewayExecutableReleaseCatalog = Schema.decodeUnknownEffect(
  GatewayExecutableReleaseCatalogSchema,
  {
    onExcessProperty: "error",
  },
)
