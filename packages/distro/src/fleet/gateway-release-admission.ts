import type { RuntimeExecutableIdentity } from "@outer/services/runtime-executable"
import { Data, Effect } from "effect"
import { Path } from "effect/Path"
import {
  type FleetGatewayReleaseTarget,
  fleetGatewayReleaseEnvironment,
  selectFleetGatewayReleaseTarget,
} from "#outer/fleet/gateway-release-target"
import { verifyGatewayExecutableReleaseRoot } from "#outer/runtime-executable/compile-producer"
import type {
  GatewayExecutableReleaseCatalog,
  GatewayExecutableReleaseManifest,
} from "#outer/runtime-executable/release"

const deploymentEnvironmentKeys = [
  "OUTER_GATEWAY_RELEASE_ROOT",
  "OUTER_GATEWAY_IMAGE",
  "OUTER_GATEWAY_EXECUTABLE_TARGET",
  "OUTER_GATEWAY_EXECUTABLE_SHA256",
  "OUTER_GATEWAY_RELEASE_MANIFEST_SHA256",
  "OUTER_GATEWAY_BUILTIN_BUNDLE_CATALOG_SHA256",
  "OUTER_GATEWAY_MARKETPLACE_CATALOG_SHA256",
  "OUTER_GATEWAY_MARKETPLACE_ROSTER_SHA256",
  "OUTER_RUNTIME_ROOT",
] as const
const marketplaceDeploymentEnvironmentKeys = [
  "OUTER_GATEWAY_MARKETPLACE_CATALOG_SHA256",
  "OUTER_GATEWAY_MARKETPLACE_ROSTER_SHA256",
] as const
const requiredDeploymentEnvironmentKeys = [
  "OUTER_GATEWAY_RELEASE_ROOT",
  "OUTER_GATEWAY_IMAGE",
  "OUTER_GATEWAY_EXECUTABLE_TARGET",
  "OUTER_GATEWAY_EXECUTABLE_SHA256",
  "OUTER_GATEWAY_RELEASE_MANIFEST_SHA256",
  "OUTER_GATEWAY_BUILTIN_BUNDLE_CATALOG_SHA256",
  "OUTER_RUNTIME_ROOT",
] as const

type RequiredDeploymentEnvironmentKey =
  (typeof requiredDeploymentEnvironmentKeys)[number]
type MarketplaceDeploymentEnvironmentKey =
  (typeof marketplaceDeploymentEnvironmentKeys)[number]
type OptionalDeploymentEnvironmentKey = MarketplaceDeploymentEnvironmentKey
type DeploymentEnvironment = Readonly<
  Record<RequiredDeploymentEnvironmentKey, string> &
    Partial<Record<OptionalDeploymentEnvironmentKey, string>>
>

export class FleetGatewayReleaseAdmissionError extends Data.TaggedError(
  "FleetGatewayReleaseAdmissionError",
)<{
  readonly code:
    | "deployment_identity_incomplete"
    | "deployment_identity_invalid"
    | "deployment_release_invalid"
    | "runtime_identity_mismatch"
  readonly message: string
  readonly cause?: unknown
}> {}

function admissionError(
  code: FleetGatewayReleaseAdmissionError["code"],
  message: string,
  cause?: unknown,
) {
  return new FleetGatewayReleaseAdmissionError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function deploymentEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Effect.Effect<
  DeploymentEnvironment | null,
  FleetGatewayReleaseAdmissionError
> {
  const supplied = deploymentEnvironmentKeys.filter(
    (key) => key !== "OUTER_RUNTIME_ROOT" && environment[key]?.trim(),
  )
  if (supplied.length === 0) return Effect.succeed(null)
  const marketplaceSupplied = marketplaceDeploymentEnvironmentKeys.filter(
    (key) => environment[key]?.trim(),
  )
  if (
    marketplaceSupplied.length !== 0 &&
    marketplaceSupplied.length !== marketplaceDeploymentEnvironmentKeys.length
  ) {
    return Effect.fail(
      admissionError(
        "deployment_identity_incomplete",
        "Compiled Gateway marketplace identity must supply both catalog and roster hashes.",
      ),
    )
  }
  const missing = requiredDeploymentEnvironmentKeys.filter(
    (key) => !environment[key]?.trim(),
  )
  if (missing.length > 0) {
    return Effect.fail(
      admissionError(
        "deployment_identity_incomplete",
        `Compiled Gateway deployment identity is incomplete: ${missing.join(", ")}.`,
      ),
    )
  }
  const required = (key: RequiredDeploymentEnvironmentKey): string => {
    const value = environment[key]
    if (!value?.trim()) {
      throw admissionError(
        "deployment_identity_incomplete",
        `Compiled Gateway deployment identity is incomplete: ${key}.`,
      )
    }
    return value
  }
  const optional = (key: OptionalDeploymentEnvironmentKey) => {
    const value = environment[key]
    return value?.trim() ? { [key]: value } : {}
  }
  return Effect.try({
    try: () => ({
      OUTER_GATEWAY_RELEASE_ROOT: required("OUTER_GATEWAY_RELEASE_ROOT"),
      OUTER_GATEWAY_IMAGE: required("OUTER_GATEWAY_IMAGE"),
      OUTER_GATEWAY_EXECUTABLE_TARGET: required(
        "OUTER_GATEWAY_EXECUTABLE_TARGET",
      ),
      OUTER_GATEWAY_EXECUTABLE_SHA256: required(
        "OUTER_GATEWAY_EXECUTABLE_SHA256",
      ),
      OUTER_GATEWAY_RELEASE_MANIFEST_SHA256: required(
        "OUTER_GATEWAY_RELEASE_MANIFEST_SHA256",
      ),
      OUTER_GATEWAY_BUILTIN_BUNDLE_CATALOG_SHA256: required(
        "OUTER_GATEWAY_BUILTIN_BUNDLE_CATALOG_SHA256",
      ),
      OUTER_RUNTIME_ROOT: required("OUTER_RUNTIME_ROOT"),
      ...optional("OUTER_GATEWAY_MARKETPLACE_CATALOG_SHA256"),
      ...optional("OUTER_GATEWAY_MARKETPLACE_ROSTER_SHA256"),
    }),
    catch: (cause) =>
      cause instanceof FleetGatewayReleaseAdmissionError
        ? cause
        : admissionError(
            "deployment_identity_invalid",
            "Compiled Gateway deployment identity is invalid.",
            cause,
          ),
  })
}

function imageIdentity(value: string) {
  const match = /^([^@\s]+)@sha256:([a-f0-9]{64})$/.exec(value)
  if (!match) {
    throw admissionError(
      "deployment_identity_invalid",
      "Compiled Gateway image identity must be one exact ref@sha256 digest.",
    )
  }
  return {
    ref: match[1]!,
    digest: `sha256:${match[2]}` as const,
  }
}

function releaseManifestDigest(value: string): `sha256:${string}` {
  const match = /^sha256:([a-f0-9]{64})$/.exec(value)
  if (!match) {
    throw admissionError(
      "deployment_identity_invalid",
      "Compiled Gateway release manifest digest is invalid.",
    )
  }
  return `sha256:${match[1]}`
}

function runtimeIdentityMatches(
  runtime: RuntimeExecutableIdentity,
  manifest: GatewayExecutableReleaseManifest,
) {
  const expected = manifest.releaseIdentity
  return (
    runtime.releaseVersion === expected.releaseVersion &&
    runtime.sourceRevision === expected.sourceRevision &&
    runtime.platform === expected.platform &&
    runtime.architecture === expected.architecture &&
    runtime.compatibilityTier === expected.compatibilityTier &&
    runtime.bunVersion === expected.bunVersion &&
    runtime.gatewayContractVersion === expected.gatewayContractVersion &&
    runtime.pluginRuntimeProtocolVersion ===
      expected.pluginRuntimeProtocolVersion &&
    runtime.webShellSha256 === expected.webShellSha256 &&
    runtime.sha256 === expected.sha256
  )
}

export function validateVerifiedFleetGatewayRelease(input: {
  readonly environment: DeploymentEnvironment
  readonly runtimeIdentity: RuntimeExecutableIdentity
  readonly catalog: GatewayExecutableReleaseCatalog
  readonly manifests: ReadonlyArray<GatewayExecutableReleaseManifest>
}): Effect.Effect<
  FleetGatewayReleaseTarget,
  FleetGatewayReleaseAdmissionError
> {
  return Effect.try({
    try: () => {
      if (input.catalog.targets.length !== 1 || input.manifests.length !== 1) {
        throw admissionError(
          "deployment_release_invalid",
          "Container Gateway releases must contain exactly one compiled target.",
        )
      }
      const manifest = input.manifests[0]!
      const targetName = input.environment.OUTER_GATEWAY_EXECUTABLE_TARGET
      if (manifest.releaseIdentity.target !== targetName) {
        throw admissionError(
          "deployment_identity_invalid",
          "Container target does not match its verified release manifest.",
        )
      }
      const target = selectFleetGatewayReleaseTarget({
        hostKind: "container",
        target: manifest.releaseIdentity.target,
        catalog: input.catalog,
        manifest,
        releaseManifestSha256: releaseManifestDigest(
          input.environment.OUTER_GATEWAY_RELEASE_MANIFEST_SHA256,
        ),
        runtimeRoot: input.environment.OUTER_RUNTIME_ROOT,
        image: imageIdentity(input.environment.OUTER_GATEWAY_IMAGE),
      })
      if (!runtimeIdentityMatches(input.runtimeIdentity, manifest)) {
        throw admissionError(
          "runtime_identity_mismatch",
          "Running Gateway bytes do not match the verified container release target.",
        )
      }
      const projected = fleetGatewayReleaseEnvironment(target)
      const suppliedMarketplace = Boolean(
        input.environment.OUTER_GATEWAY_MARKETPLACE_CATALOG_SHA256,
      )
      const projectedMarketplace = Boolean(
        projected.OUTER_GATEWAY_MARKETPLACE_CATALOG_SHA256,
      )
      if (suppliedMarketplace !== projectedMarketplace) {
        throw admissionError(
          "deployment_identity_invalid",
          "Compiled Gateway deployment marketplace capability disagrees with its release target.",
        )
      }
      for (const key of deploymentEnvironmentKeys) {
        if (
          key === "OUTER_GATEWAY_RELEASE_ROOT" ||
          key === "OUTER_RUNTIME_ROOT"
        )
          continue
        const expected = projected[key]
        if (input.environment[key] !== expected) {
          throw admissionError(
            "deployment_identity_invalid",
            `Compiled Gateway deployment identity disagrees at ${key}.`,
          )
        }
      }
      return target
    },
    catch: (cause) =>
      cause instanceof FleetGatewayReleaseAdmissionError
        ? cause
        : admissionError(
            "deployment_identity_invalid",
            "Compiled Gateway deployment identity is invalid.",
            cause,
          ),
  })
}

export function admitFleetGatewayReleaseFromEnvironment(input: {
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly runtimeIdentity: RuntimeExecutableIdentity
}) {
  return Effect.gen(function* () {
    const environment = yield* deploymentEnvironment(input.environment)
    if (!environment) return null
    const path = yield* Path
    if (!path.isAbsolute(environment.OUTER_GATEWAY_RELEASE_ROOT)) {
      return yield* Effect.fail(
        admissionError(
          "deployment_identity_invalid",
          "Compiled Gateway release root must be absolute.",
        ),
      )
    }
    const verified = yield* verifyGatewayExecutableReleaseRoot(
      environment.OUTER_GATEWAY_RELEASE_ROOT,
    ).pipe(
      Effect.mapError((cause) =>
        admissionError(
          "deployment_release_invalid",
          "Compiled Gateway release root failed strict verification.",
          cause,
        ),
      ),
    )
    return yield* validateVerifiedFleetGatewayRelease({
      environment,
      runtimeIdentity: input.runtimeIdentity,
      catalog: verified.catalog,
      manifests: verified.manifests,
    })
  })
}

export function installVerifiedFleetGatewayReleaseTarget(
  target: FleetGatewayReleaseTarget,
  environment: Record<string, string | undefined> = process.env,
): void {
  environment.OUTER_FLEET_GATEWAY_RELEASE_TARGET = JSON.stringify(target)
}
