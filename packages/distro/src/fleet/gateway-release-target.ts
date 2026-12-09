import { Schema } from "effect"
import {
  type GatewayExecutableReleaseCatalog,
  type GatewayExecutableReleaseManifest,
  type GatewayExecutableTarget,
  gatewayExecutableTargetConfiguration,
} from "#outer/runtime-executable/release"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const Sha256ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)

const FleetGatewayHostKindSchema = Schema.Literals([
  "container",
  "fleet-private",
  "fleet-hosted",
  "fleet-local-process",
])
type FleetGatewayHostKind = Schema.Schema.Type<
  typeof FleetGatewayHostKindSchema
>

const FLEET_GATEWAY_RELEASE_TARGET_SCHEMA_VERSION =
  "outer.fleet-gateway-release-target.v3" as const

export const FleetGatewayReleaseTargetSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_GATEWAY_RELEASE_TARGET_SCHEMA_VERSION),
  hostKind: FleetGatewayHostKindSchema,
  target: NonEmptyStringSchema,
  platform: Schema.Literals(["darwin", "linux"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  compatibilityTier: Schema.Literals(["native", "baseline"]),
  releaseVersion: NonEmptyStringSchema,
  sourceRevision: NonEmptyStringSchema,
  gatewayContractVersion: NonEmptyStringSchema,
  executableSha256: Sha256ContentAddressSchema,
  releaseManifestSha256: Sha256ContentAddressSchema,
  builtInBundleCatalogSha256: Sha256ContentAddressSchema,
  marketplaceCatalogSha256: Schema.NullOr(Sha256ContentAddressSchema),
  marketplaceRosterSha256: Schema.NullOr(Sha256ContentAddressSchema),
  requiredExternalResourceRoots: Schema.Array(NonEmptyStringSchema),
  runtimeRoot: NonEmptyStringSchema,
  imageRef: Schema.NullOr(NonEmptyStringSchema),
  imageDigest: Schema.NullOr(Sha256ContentAddressSchema),
}).check(
  Schema.makeFilter((target) =>
    (target.marketplaceCatalogSha256 === null) !==
    (target.marketplaceRosterSha256 === null)
      ? "Fleet marketplace identities must be all-null or all-present."
      : undefined,
  ),
)
export type FleetGatewayReleaseTarget = Schema.Schema.Type<
  typeof FleetGatewayReleaseTargetSchema
>

type FleetGatewayReleaseEnvironment = {
  readonly OUTER_GATEWAY_EXECUTABLE_TARGET: string
  readonly OUTER_GATEWAY_EXECUTABLE_SHA256: string
  readonly OUTER_GATEWAY_RELEASE_MANIFEST_SHA256: string
  readonly OUTER_GATEWAY_BUILTIN_BUNDLE_CATALOG_SHA256: string
  OUTER_GATEWAY_MARKETPLACE_CATALOG_SHA256?: string
  OUTER_GATEWAY_MARKETPLACE_ROSTER_SHA256?: string
  OUTER_GATEWAY_IMAGE?: string
}

const decodeFleetGatewayReleaseTarget = Schema.decodeUnknownSync(
  FleetGatewayReleaseTargetSchema,
  { onExcessProperty: "error" },
)

function isFleetLinuxHost(kind: FleetGatewayHostKind) {
  return kind !== "fleet-local-process"
}

export function selectFleetGatewayReleaseTarget(input: {
  readonly hostKind: FleetGatewayHostKind
  readonly target: GatewayExecutableTarget
  readonly catalog: GatewayExecutableReleaseCatalog
  readonly manifest: GatewayExecutableReleaseManifest
  readonly releaseManifestSha256: `sha256:${string}`
  readonly runtimeRoot: string
  readonly image?: {
    readonly ref: string
    readonly digest: `sha256:${string}`
  }
}): FleetGatewayReleaseTarget {
  const configuration = gatewayExecutableTargetConfiguration(input.target)
  if (isFleetLinuxHost(input.hostKind) && configuration.platform !== "linux") {
    throw new Error(
      `Fleet Gateway host ${input.hostKind} refuses non-Linux target ${input.target}.`,
    )
  }
  if (isFleetLinuxHost(input.hostKind) && !input.image) {
    throw new Error(
      `Fleet Gateway host ${input.hostKind} requires an immutable container image digest.`,
    )
  }
  if (!input.runtimeRoot.startsWith("/")) {
    throw new Error(
      "Fleet Gateway runtime roots must be absolute and isolated.",
    )
  }
  const matches = input.catalog.targets.filter(
    (candidate) => candidate.target === input.target,
  )
  if (matches.length !== 1) {
    throw new Error(
      `Fleet Gateway release catalog must contain exactly one ${input.target}.`,
    )
  }
  const catalogTarget = matches[0]!
  const identity = input.manifest.releaseIdentity
  if (
    identity.target !== input.target ||
    identity.platform !== configuration.platform ||
    identity.architecture !== configuration.architecture ||
    identity.compatibilityTier !== configuration.compatibilityTier ||
    identity.releaseVersion !== input.catalog.releaseVersion ||
    identity.sourceRevision !== input.catalog.sourceRevision ||
    identity.sha256 !== catalogTarget.executableSha256 ||
    (input.manifest.signedSha256 ?? input.manifest.unsignedSha256) !==
      catalogTarget.executableSha256 ||
    input.releaseManifestSha256 !== catalogTarget.manifestSha256
  ) {
    throw new Error(
      "Fleet Gateway target, catalog, executable, and release-manifest identities disagree.",
    )
  }
  return decodeFleetGatewayReleaseTarget({
    schemaVersion: FLEET_GATEWAY_RELEASE_TARGET_SCHEMA_VERSION,
    hostKind: input.hostKind,
    target: input.target,
    platform: configuration.platform,
    architecture: configuration.architecture,
    compatibilityTier: configuration.compatibilityTier,
    releaseVersion: identity.releaseVersion,
    sourceRevision: identity.sourceRevision,
    gatewayContractVersion: identity.gatewayContractVersion,
    executableSha256: catalogTarget.executableSha256,
    releaseManifestSha256: input.releaseManifestSha256,
    builtInBundleCatalogSha256: input.manifest.builtInBundleCatalogSha256,
    marketplaceCatalogSha256: identity.marketplaceCatalogSha256,
    marketplaceRosterSha256: identity.marketplaceRosterSha256,
    requiredExternalResourceRoots: input.manifest.requiredExternalResourceRoots,
    runtimeRoot: input.runtimeRoot,
    imageRef: input.image?.ref ?? null,
    imageDigest: input.image?.digest ?? null,
  })
}

export function fleetGatewayReleaseEnvironment(
  target: FleetGatewayReleaseTarget,
): FleetGatewayReleaseEnvironment {
  const environment: FleetGatewayReleaseEnvironment = {
    OUTER_GATEWAY_EXECUTABLE_TARGET: target.target,
    OUTER_GATEWAY_EXECUTABLE_SHA256: target.executableSha256,
    OUTER_GATEWAY_RELEASE_MANIFEST_SHA256: target.releaseManifestSha256,
    OUTER_GATEWAY_BUILTIN_BUNDLE_CATALOG_SHA256:
      target.builtInBundleCatalogSha256,
  }
  if (target.marketplaceCatalogSha256 && target.marketplaceRosterSha256) {
    environment.OUTER_GATEWAY_MARKETPLACE_CATALOG_SHA256 =
      target.marketplaceCatalogSha256
    environment.OUTER_GATEWAY_MARKETPLACE_ROSTER_SHA256 =
      target.marketplaceRosterSha256
  }
  if (target.imageRef && target.imageDigest) {
    environment.OUTER_GATEWAY_IMAGE = `${target.imageRef}@${target.imageDigest}`
  }
  return environment
}
