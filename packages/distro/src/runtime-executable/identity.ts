import type { RuntimeExecutableIdentity } from "@outer/services/runtime-executable"
import { PLUGIN_API_VERSION } from "@outer/gate/contracts/plugin-api-version"
import { CONTRACT_REVISION } from "@outer/gate/contracts/contract-revision"
import {
  decodeGatewayExecutableRuntimeIdentityInput,
  type GatewayExecutableRuntimeIdentityInput,
  gatewayExecutableTargetConfiguration,
} from "#outer/runtime-executable/runtime-identity-input"

declare const __OUTER_GATEWAY_EXECUTABLE_IDENTITY__: string | undefined

const SOURCE_EXECUTABLE_ADDRESS = `sha256:${"0".repeat(64)}` as const
const SOURCE_WEB_SHELL_ADDRESS = `sha256:${"0".repeat(64)}` as const

function runtimePlatform(): RuntimeExecutableIdentity["platform"] {
  switch (process.platform) {
    case "darwin":
      return "darwin"
    case "linux":
      return "linux"
    case "win32":
      return "windows"
    default:
      throw new Error(`Unsupported Outer runtime platform ${process.platform}.`)
  }
}

function runtimeArchitecture(): RuntimeExecutableIdentity["architecture"] {
  switch (process.arch) {
    case "arm64":
      return "arm64"
    case "x64":
      return "x64"
    default:
      throw new Error(`Unsupported Outer runtime architecture ${process.arch}.`)
  }
}

function compiledRuntimeIdentityInput(): GatewayExecutableRuntimeIdentityInput | null {
  if (
    typeof __OUTER_GATEWAY_EXECUTABLE_IDENTITY__ !== "string" ||
    !__OUTER_GATEWAY_EXECUTABLE_IDENTITY__.trim()
  ) {
    return null
  }
  return decodeGatewayExecutableRuntimeIdentityInput(
    JSON.parse(__OUTER_GATEWAY_EXECUTABLE_IDENTITY__),
  )
}

const compiledIdentityInput = compiledRuntimeIdentityInput()
let initializedCompiledIdentity: RuntimeExecutableIdentity | null = null

export function isCompiledRuntimeExecutable(): boolean {
  return compiledIdentityInput !== null
}

export function compiledReleaseBundlesItsPlugins(): boolean {
  return (
    compiledIdentityInput !== null &&
    compiledIdentityInput.marketplaceCatalogSha256 === null
  )
}

export async function initializeRuntimeExecutableIdentity(
  readExecutableSha256: () => Promise<`sha256:${string}`>,
): Promise<RuntimeExecutableIdentity> {
  if (!compiledIdentityInput) return currentRuntimeExecutableIdentity()
  if (initializedCompiledIdentity) return initializedCompiledIdentity

  const target = gatewayExecutableTargetConfiguration(
    compiledIdentityInput.target,
  )
  const platform = runtimePlatform()
  const architecture = runtimeArchitecture()
  if (
    target.platform !== platform ||
    target.architecture !== architecture ||
    compiledIdentityInput.platform !== platform ||
    compiledIdentityInput.architecture !== architecture ||
    target.compatibilityTier !== compiledIdentityInput.compatibilityTier
  ) {
    throw new Error(
      `The compiled Outer target ${compiledIdentityInput.target} does not match runtime ${platform}-${architecture}.`,
    )
  }
  if (compiledIdentityInput.bunVersion !== process.versions.bun) {
    throw new Error(
      `The compiled Outer Bun identity ${compiledIdentityInput.bunVersion} does not match runtime ${process.versions.bun ?? "unknown"}.`,
    )
  }
  initializedCompiledIdentity = {
    releaseVersion: compiledIdentityInput.releaseVersion,
    sourceRevision: compiledIdentityInput.sourceRevision,
    platform,
    architecture,
    compatibilityTier: compiledIdentityInput.compatibilityTier,
    bunVersion: compiledIdentityInput.bunVersion,
    gatewayContractVersion: compiledIdentityInput.gatewayContractVersion,
    pluginRuntimeProtocolVersion:
      compiledIdentityInput.pluginRuntimeProtocolVersion,
    webShellSha256: compiledIdentityInput.webShellSha256,
    sha256: await readExecutableSha256(),
  }
  return initializedCompiledIdentity
}

export function currentRuntimeExecutableIdentity(): RuntimeExecutableIdentity {
  if (compiledIdentityInput) {
    if (!initializedCompiledIdentity) {
      throw new Error(
        "The compiled Outer executable identity was read before byte verification.",
      )
    }
    return initializedCompiledIdentity
  }
  return {
    releaseVersion: "0.10.0-source",
    sourceRevision: "development",
    platform: runtimePlatform(),
    architecture: runtimeArchitecture(),
    compatibilityTier: "source-adapter",
    bunVersion: process.versions.bun ?? "source-adapter",
    gatewayContractVersion: String(CONTRACT_REVISION),
    pluginRuntimeProtocolVersion: PLUGIN_API_VERSION,
    webShellSha256: SOURCE_WEB_SHELL_ADDRESS,
    sha256: SOURCE_EXECUTABLE_ADDRESS,
  }
}
