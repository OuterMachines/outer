import type { GatewayPlugin, GatewayRecord } from "@outer/gate"
import { inferredPluginActivationEvents } from "#outer/plugins/artifact-activation"
import {
  capabilityRecords,
  decodeRuntimeSource,
  metadataString,
  recordField,
  stringArrayField,
} from "#outer/plugins/runtime-source-schema"

function filePathFromUrl(url: URL) {
  if (url.protocol !== "file:") return null
  const pathname = decodeURIComponent(url.pathname)
  return pathname.startsWith("/") && /^[A-Za-z]:/.test(pathname.slice(1))
    ? pathname.slice(1)
    : pathname
}

function packageRootFromPluginJsonPath(pluginJsonPath: string) {
  const normalized = pluginJsonPath.replace(/\\/g, "/")
  return normalized.endsWith("/plugin.json")
    ? normalized.slice(0, -"/plugin.json".length)
    : null
}

function artifactRootFromPackageSpecifier(packageSpecifier: string | null) {
  if (!packageSpecifier) return null
  try {
    const pluginJsonUrl = new URL(
      import.meta.resolve(`${packageSpecifier}/plugin.json`),
    )
    const pluginJsonPath = filePathFromUrl(pluginJsonUrl)
    return pluginJsonPath ? packageRootFromPluginJsonPath(pluginJsonPath) : null
  } catch {
    return null
  }
}

function includedArtifactRoot(module: GatewayPlugin) {
  return (
    metadataString(module.sourceMetadata?.managedPackageRoot) ??
    metadataString(module.sourceMetadata?.artifactRoot) ??
    artifactRootFromPackageSpecifier(
      metadataString(module.packageSpecifier) ??
        metadataString(module.sourceMetadata?.packageSpecifier),
    )
  )
}

export function sourcesFromGatewayPlugin(
  module: GatewayPlugin,
  options?: {
    readonly artifactContributions?: GatewayRecord | null
    readonly artifactIntegrity?: GatewayRecord | null
  },
) {
  const contributionsManifest =
    recordField(options?.artifactContributions) ??
    recordField(module.sourceMetadata?.contributions)
  const contributes = recordField(contributionsManifest?.contributes)
  const managedPackageRoot = includedArtifactRoot(module)
  const pluginJson = recordField(module.pluginJson) ?? {}
  const integrity =
    options?.artifactIntegrity ?? recordField(module.sourceMetadata?.integrity)
  const entrypoint = metadataString(pluginJson.entrypoint)
  if (
    contributionsManifest?.schemaVersion === 4 &&
    managedPackageRoot &&
    entrypoint
  ) {
    const source: GatewayRecord = {
      sourceKind: "artifact",
      pluginId: module.pluginId,
      pluginKey: module.pluginKey,
      artifactRoot: managedPackageRoot,
      entrypoint,
      artifactFingerprint:
        metadataString(integrity?.artifactFingerprint) ??
        metadataString(module.sourceMetadata?.artifactFingerprint) ??
        undefined,
      activationEvents: inferredPluginActivationEvents({
        activationEvents: stringArrayField(
          contributionsManifest.activationEvents,
        ),
        contributes: contributes ?? {},
      }),
      permissions: Array.isArray(pluginJson.permissions)
        ? pluginJson.permissions.filter(
            (permission): permission is string =>
              typeof permission === "string",
          )
        : [],
      auxiliaryInstallables: capabilityRecords(
        pluginJson.auxiliaryInstallables,
      ),
      runtimePacks: capabilityRecords(pluginJson.runtimePacks),
      runtimePackProvisions: capabilityRecords(
        pluginJson.runtimePackProvisions,
      ),
      requestReviewers: capabilityRecords(contributes?.requestReviewers),
      bundleManifest: recordField(module.sourceMetadata?.bundleManifest),
      trustClass:
        module.sourceId === "product-bundled" ||
        module.sourceMetadata?.trustClass === "product"
          ? "product"
          : "untrusted",
      serviceSettings: module.settings ?? null,
      userSettings: null,
      providers: capabilityRecords(contributes?.providers),
    }
    if (contributes?.triggerSurface)
      source.triggerSurface = contributes.triggerSurface
    if (contributes?.hostPlaces) source.hostPlaces = contributes.hostPlaces
    return [decodeRuntimeSource(source)]
  }
  if (pluginJson.schemaVersion === 2) {
    return []
  }
  return []
}
