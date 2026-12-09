import type {
  PlaceFolderMode,
  WorkspaceIsolationOwner,
} from "@outer/gate/contracts/place"
import { type GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  type GatewayWorkspaceProviderRuntimeSource,
  gatewayWorkspaceProvidersFromRuntimeSources,
} from "#outer/plugins/runtime-place-source"

type ResolvedWorkspaceProviderBinding =
  | {
      readonly kind: "bound"
      readonly provider: GatewayWorkspaceProviderRuntimeSource
    }
  | { readonly kind: "unavailable" }

export function workspaceOwnerForFolders(
  mode: PlaceFolderMode,
): WorkspaceIsolationOwner {
  return mode === "on_disk" ? "folder_owned" : "place_owned"
}

export function resolveWorkspaceProvider(input: {
  readonly pluginRuntimeSources: ReadonlyArray<GatewayPluginRuntimeSource>
  readonly owner: WorkspaceIsolationOwner
  readonly placeProviderId?: string
}): ResolvedWorkspaceProviderBinding {
  const candidates = gatewayWorkspaceProvidersFromRuntimeSources({
    sources: input.pluginRuntimeSources,
  }).filter((provider) => provider.workspaceIsolationOwner === input.owner)
  const provider =
    candidates.find(
      (candidate) => candidate.providerId === input.placeProviderId,
    ) ?? candidates[0]
  return provider === undefined
    ? { kind: "unavailable" }
    : { kind: "bound", provider }
}
