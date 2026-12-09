import * as Schema from "effect/Schema"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const Sha256ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)

export const GatewayExecutableTargetSchema = Schema.Literals([
  "bun-darwin-arm64",
  "bun-darwin-x64",
  "bun-darwin-x64-baseline",
  "bun-linux-arm64",
  "bun-linux-arm64-musl",
  "bun-linux-x64",
  "bun-linux-x64-musl",
  "bun-linux-x64-baseline",
])
export type GatewayExecutableTarget = Schema.Schema.Type<
  typeof GatewayExecutableTargetSchema
>

const GatewayExecutableTargetConfigurationSchema = Schema.Struct({
  target: GatewayExecutableTargetSchema,
  platform: Schema.Literals(["darwin", "linux"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  compatibilityTier: Schema.Literals(["native", "baseline", "musl"]),
  executableName: Schema.Literal("outer"),
})
type GatewayExecutableTargetConfiguration = Schema.Schema.Type<
  typeof GatewayExecutableTargetConfigurationSchema
>

export const SUPPORTED_GATEWAY_EXECUTABLE_TARGETS = [
  {
    target: "bun-darwin-arm64",
    platform: "darwin",
    architecture: "arm64",
    compatibilityTier: "native",
    executableName: "outer",
  },
  {
    target: "bun-darwin-x64",
    platform: "darwin",
    architecture: "x64",
    compatibilityTier: "native",
    executableName: "outer",
  },
  {
    target: "bun-darwin-x64-baseline",
    platform: "darwin",
    architecture: "x64",
    compatibilityTier: "baseline",
    executableName: "outer",
  },
  {
    target: "bun-linux-arm64",
    platform: "linux",
    architecture: "arm64",
    compatibilityTier: "native",
    executableName: "outer",
  },
  {
    target: "bun-linux-arm64-musl",
    platform: "linux",
    architecture: "arm64",
    compatibilityTier: "musl",
    executableName: "outer",
  },
  {
    target: "bun-linux-x64",
    platform: "linux",
    architecture: "x64",
    compatibilityTier: "native",
    executableName: "outer",
  },
  {
    target: "bun-linux-x64-musl",
    platform: "linux",
    architecture: "x64",
    compatibilityTier: "musl",
    executableName: "outer",
  },
  {
    target: "bun-linux-x64-baseline",
    platform: "linux",
    architecture: "x64",
    compatibilityTier: "baseline",
    executableName: "outer",
  },
] as const satisfies ReadonlyArray<GatewayExecutableTargetConfiguration>

export const GatewayExecutableRuntimeIdentityInputSchema = Schema.Struct({
  releaseVersion: NonEmptyStringSchema,
  sourceRevision: NonEmptyStringSchema,
  target: GatewayExecutableTargetSchema,
  platform: Schema.Literals(["darwin", "linux"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  compatibilityTier: Schema.Literals(["native", "baseline", "musl"]),
  bunVersion: NonEmptyStringSchema,
  gatewayContractVersion: NonEmptyStringSchema,
  pluginRuntimeProtocolVersion: NonEmptyStringSchema,
  webShellSha256: Sha256ContentAddressSchema,
  marketplaceCatalogSha256: Schema.NullOr(Sha256ContentAddressSchema),
  marketplaceRosterSha256: Schema.NullOr(Sha256ContentAddressSchema),
}).check(
  Schema.makeFilter((identity) =>
    (identity.marketplaceCatalogSha256 === null) !==
    (identity.marketplaceRosterSha256 === null)
      ? "Compiled marketplace identity hashes must be all-null or all-present."
      : undefined,
  ),
)
export type GatewayExecutableRuntimeIdentityInput = Schema.Schema.Type<
  typeof GatewayExecutableRuntimeIdentityInputSchema
>

export const decodeGatewayExecutableRuntimeIdentityInput =
  Schema.decodeUnknownSync(GatewayExecutableRuntimeIdentityInputSchema, {
    onExcessProperty: "error",
  })

export function gatewayExecutableTargetConfiguration(
  target: GatewayExecutableTarget,
): GatewayExecutableTargetConfiguration {
  const configuration = SUPPORTED_GATEWAY_EXECUTABLE_TARGETS.find(
    (candidate) => candidate.target === target,
  )
  if (!configuration) {
    throw new Error(`Unsupported Outer gateway executable target ${target}.`)
  }
  return configuration
}
