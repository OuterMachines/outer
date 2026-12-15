import type { PluginRequirements } from "@outer/gate/contracts/plugin-dependencies"
import type { PluginHostDeclarations } from "@outer/gate/contracts/plugin-host-declarations"
import type { TriggerSurfaceContribution } from "@outer/services/trigger"
import type {
  HostPlacesDeclaration,
  PlaceDriverDeclaration,
} from "@outer/services/place"
import type { PluginPromptSections } from "#outer-authoring/plugin-data"
import type {
  PlaceScopedPromptContribution,
  PromptContribution,
} from "@outer/gate/contracts"
import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import type { RequestReviewer } from "@outer/gate/contracts/task-external"
import type {
  PluginDeclareContext,
  SpaceDeclaration,
} from "@outer/gate/contracts/space-declaration"
import type { RuntimePackProvision } from "@outer/services/runtime-executable"
import type { PluginVmSetupManifest } from "@outer/gate/contracts/vm-setup"
import type { PluginPrivateNetwork } from "@outer/gate/contracts/private-network"
import type { PluginNetworkOption } from "@outer/gate/contracts/network-option"
import type {
  SpaceDocumentsContribution,
  SpaceViewContribution,
} from "@outer/gate/contracts/space-rules"
import type {
  PluginAccountsDeclarationInput,
  PluginRemoteMcpServer,
} from "@outer/gate/contracts/account-settings"
import type {
  HookedToolCall,
  HookedToolResult,
  ToolCallAfterAnswer,
  ToolCallBeforeAnswer,
} from "@outer/gate/contracts/tool-call-hooks"
import type { PresentationContributionDefinition } from "../presentation-contribution.js"
import type {
  AuthoringValue,
  PluginComputerSetupDefinition,
  PluginSettingsDefinition,
  PluginSetupDefinition,
} from "./core.js"
import { OUTER_PLUGIN_DEFINITION_MARKER } from "./core.js"
import type {
  PluginMountRequest,
  PluginMountResolutionContext,
} from "./runtime-surfaces.js"
import type { PluginProviderDefinition } from "./services.js"

export type PluginRuntimePackChildEnvironment = {
  readonly harness?: true
  readonly credentialPlaceholders?: ReadonlyArray<string>
  readonly homeIsolation?: {
    readonly names: ReadonlyArray<string>
    readonly privateDirectories: ReadonlyArray<string>
  }
  readonly names?: ReadonlyArray<string>
  readonly fixed?: Readonly<Record<string, string>>
}

export type PluginRuntimePackRequirement = {
  readonly usage?: "attempt-api-client"
  readonly packId: string
  readonly versionRange: string
  readonly entrypoint: string
  readonly environment?: PluginRuntimePackChildEnvironment
  readonly inPlaces?: true
}

export type PluginRuntimePackPackageVersionLock = {
  readonly packId: string
  readonly packageName: string
}

export type PluginDeclareHook = (
  space: PluginDeclareContext,
) => ReadonlyArray<SpaceDeclaration> | Promise<ReadonlyArray<SpaceDeclaration>>

export type PluginToolCallHookOptions = Readonly<Record<string, AuthoringValue>>

export type PluginToolCallHooks = {
  readonly before?: (
    call: HookedToolCall,
    options: PluginToolCallHookOptions,
  ) =>
    | ToolCallBeforeAnswer
    | undefined
    | Promise<ToolCallBeforeAnswer | undefined>
  readonly after?: (
    call: HookedToolResult,
    options: PluginToolCallHookOptions,
  ) =>
    | ToolCallAfterAnswer
    | undefined
    | Promise<ToolCallAfterAnswer | undefined>
}

export type PluginToolEntry = {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, AuthoringValue>>
  readonly annotations: {
    readonly readOnlyHint: boolean
    readonly destructiveHint: boolean
    readonly idempotentHint: boolean
    readonly openWorldHint: boolean
  }
  readonly execute: (
    input: AuthoringValue,
    context: { readonly options?: PluginToolCallHookOptions },
  ) => Promise<GatewayJsonValue>
}

type PluginScriptedModelAdapter = {
  readonly id: string
  readonly module: string
  readonly exportName: string
}

export type OuterPluginEntryDefinition = PluginHostDeclarations &
  PluginRequirements & {
    id: string
    name: string
    displayName?: string
    description?: string
    version?: string
    tags?: string[]
    image?: string | null
    icon?: string | null
    sidecars?: AuthoringValue[]
    runtimePacks?: PluginRuntimePackRequirement[]
    runtimePackProvisions?: RuntimePackProvision[]
    runtimePackPackageVersionLocks?: PluginRuntimePackPackageVersionLock[]
    vmSetup?: PluginVmSetupManifest
    computerSetup?: PluginComputerSetupDefinition
    privateNetwork?: PluginPrivateNetwork
    networkOption?: PluginNetworkOption
    enabledByDefault?: boolean
    prepare?: PluginPrepareDefinition
    settings?: PluginSettingsDefinition
    setup?: PluginSetupDefinition
    resolveMounts?: (
      context: PluginMountResolutionContext,
    ) => PluginMountRequest[] | Promise<PluginMountRequest[]>
    providers?: PluginProviderDefinition[]
    infrastructureHostProviders?: ReadonlyArray<Record<string, AuthoringValue>>
    placeDrivers?: ReadonlyArray<PlaceDriverDeclaration>
    hostPlaces?: HostPlacesDeclaration
    scriptedModelAdapters?: ReadonlyArray<PluginScriptedModelAdapter>
    triggerSurface?: TriggerSurfaceContribution
    declare?: PluginDeclareHook
    promptSections?: PluginPromptSections
    toolCallHooks?: PluginToolCallHooks
    requestReviewers?: ReadonlyArray<RequestReviewer>
    presentations?: ReadonlyArray<PresentationContributionDefinition>
    spaceDocuments?: SpaceDocumentsContribution
    spaceView?: SpaceViewContribution
    remoteMcpServers?: ReadonlyArray<PluginRemoteMcpServer>
    accounts?: PluginAccountsDeclarationInput
  }

export type OuterPluginDefinition = PluginHostDeclarations &
  PluginRequirements & {
    id: string
    displayName: string
    description: string
    version?: string
    tags?: string[]
    image?: string | null
    icon?: string | null
    sidecars?: AuthoringValue[]
    runtimePacks?: PluginRuntimePackRequirement[]
    runtimePackProvisions?: RuntimePackProvision[]
    runtimePackPackageVersionLocks?: PluginRuntimePackPackageVersionLock[]
    vmSetup?: PluginVmSetupManifest
    computerSetup?: PluginComputerSetupDefinition
    privateNetwork?: PluginPrivateNetwork
    networkOption?: PluginNetworkOption
    enabledByDefault: boolean
    prepare?: PluginPrepareDefinition
    settings?: PluginSettingsDefinition
    setup?: PluginSetupDefinition
    resolveMounts?: (
      context: PluginMountResolutionContext,
    ) => PluginMountRequest[] | Promise<PluginMountRequest[]>
    providers: PluginProviderDefinition[]
    infrastructureHostProviders?: ReadonlyArray<Record<string, AuthoringValue>>
    placeDrivers?: ReadonlyArray<PlaceDriverDeclaration>
    hostPlaces?: HostPlacesDeclaration
    scriptedModelAdapters?: ReadonlyArray<PluginScriptedModelAdapter>
    triggerSurface?: TriggerSurfaceContribution
    declare?: PluginDeclareHook
    promptSections?: PluginPromptSections
    staticPromptSections?: ReadonlyArray<PromptContribution>
    placePromptSections?: ReadonlyArray<PlaceScopedPromptContribution>
    toolCallHooks?: PluginToolCallHooks
    requestReviewers?: ReadonlyArray<RequestReviewer>
    presentations?: ReadonlyArray<PresentationContributionDefinition>
    spaceDocuments?: SpaceDocumentsContribution
    spaceView?: SpaceViewContribution
    remoteMcpServers?: ReadonlyArray<PluginRemoteMcpServer>
    accounts?: PluginAccountsDeclarationInput
    tools?: ReadonlyArray<PluginToolEntry>
    name?: string
    [OUTER_PLUGIN_DEFINITION_MARKER]: number
  }

export type PluginPrepareDefinition = {
  readonly assets?: ReadonlyArray<
    import("#outer-authoring/prepare-assets").PluginBuildAsset
  >
}
