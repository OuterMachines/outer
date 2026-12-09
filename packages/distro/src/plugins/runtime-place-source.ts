import type {
  ExecutionConfinementClass,
  ExecutionWorkspaceKind,
} from "@outer/gate/contracts/execution-host"
import {
  ExecutionConfinementClassSchema,
  ExecutionWorkspaceKindSchema,
} from "@outer/gate/contracts/execution-host"
import { GatewayRecordSchema, type GatewayRecord } from "@outer/gate"
import {
  type WorkspaceIsolationOwner,
  WorkspaceIsolationOwnerSchema,
} from "@outer/gate/contracts/place"
import { Option, Schema } from "effect"
import {
  type GatewayPluginArtifactRuntimeSource,
  sourceProviderCapabilityDeclarations,
} from "#outer/plugins/runtime-source-schema"

type GatewayWorkspaceProviderRuntimeSourceBase = {
  readonly pluginId: string
  readonly providerId: string
  readonly workspaceIsolationOwner?: WorkspaceIsolationOwner
  readonly workspaceKinds: ReadonlyArray<ExecutionWorkspaceKind>
  readonly compatibleConfinementClasses: ReadonlyArray<ExecutionConfinementClass>
  readonly serviceSettings: GatewayPluginArtifactRuntimeSource["serviceSettings"]
  readonly userSettings: GatewayPluginArtifactRuntimeSource["userSettings"]
  readonly settings: GatewayPluginArtifactRuntimeSource["serviceSettings"]
  readonly placeSemantics?: GatewayRecord | null
}

export type GatewayWorkspaceProviderRuntimeSource =
  GatewayWorkspaceProviderRuntimeSourceBase & GatewayPluginArtifactRuntimeSource

export function workspaceIsolationOwnerFromRuntimeSource(
  source: GatewayWorkspaceProviderRuntimeSource,
): WorkspaceIsolationOwner {
  return Schema.decodeUnknownSync(WorkspaceIsolationOwnerSchema, {
    onExcessProperty: "error",
  })(source.workspaceIsolationOwner)
}

export function gatewayWorkspaceProvidersFromRuntimeSources(input: {
  readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
}): ReadonlyArray<GatewayWorkspaceProviderRuntimeSource> {
  const results: GatewayWorkspaceProviderRuntimeSource[] = []
  for (const source of input.sources) {
    const providers = sourceProviderCapabilityDeclarations(
      source,
      "workspace_provider",
    )
    for (const provider of providers) {
      const providerId =
        typeof provider.providerId === "string" && provider.providerId.trim()
          ? provider.providerId.trim()
          : null
      if (!providerId) continue
      const workspaceIsolationOwner = Schema.decodeUnknownOption(
        WorkspaceIsolationOwnerSchema,
      )(provider.workspaceIsolationOwner)
      if (Option.isNone(workspaceIsolationOwner)) continue
      const placeSemantics = Option.getOrNull(
        Schema.decodeUnknownOption(GatewayRecordSchema)(
          provider.placeSemantics,
        ),
      )
      const workspaceKinds = Option.getOrElse(
        Schema.decodeUnknownOption(Schema.Array(ExecutionWorkspaceKindSchema))(
          provider.workspaceKinds,
        ),
        () => [],
      )
      const compatibleConfinementClasses = Option.getOrElse(
        Schema.decodeUnknownOption(
          Schema.Array(ExecutionConfinementClassSchema),
        )(provider.compatibleConfinementClasses),
        () => [],
      )
      const base = {
        pluginId: source.pluginId,
        providerId,
        workspaceIsolationOwner: workspaceIsolationOwner.value,
        workspaceKinds,
        compatibleConfinementClasses,
        serviceSettings: source.serviceSettings,
        userSettings: source.userSettings,
        settings: source.userSettings ?? source.serviceSettings ?? null,
        placeSemantics,
      }
      results.push({
        ...source,
        ...base,
        sourceKind: "artifact",
      } satisfies GatewayWorkspaceProviderRuntimeSource)
    }
  }
  return results
}
