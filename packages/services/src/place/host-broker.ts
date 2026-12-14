import {
  type GatewayJsonValue,
  GatewayContentAddressSchema,
} from "@outer/gate/contracts/common"
import {
  ExecutionHostProviderRefSchema,
  ExecutionValidatorRequirementSchema,
  type ExecutionNetworkPosture,
} from "@outer/gate/contracts/execution-host"
import type { PlaceError } from "#services/place/service"
import {
  type Effect,
  type Option,
  type Redacted,
  Schema,
  type Scope,
  type Stream,
} from "effect"
import type {
  RuntimeExecutableAdmissionEnvelope,
  RuntimeExecutableResolvedTargetArtifact,
  RuntimePackRequirement,
} from "#services/runtime-executable/index"
import {
  WorkspaceHostBindingSchema,
  WorkspaceLogicalFolderStateSchema,
} from "#services/sandbox/workspace-provider"
import {
  FolderLogicalMaterializationSetSchema,
  TaskFolderExecutionDirectorySchema,
} from "@outer/gate/contracts/space-folders"
import type { FolderContentStore } from "#services/folder-content/index"
import type {
  VmSetupEgressReceipt,
  VmSetupOutcome,
  VmSetupPlan,
} from "#services/place/vm-setup"
import type {
  PlaceDeclaration,
  TaskPlaceBinding,
} from "@outer/gate/contracts/place"
import type {
  PlacePreparationInput,
  PlaceResource,
} from "#services/place/service"

export const PlaceAttemptWorkspaceSchema = Schema.Struct({
  hostBinding: WorkspaceHostBindingSchema,
  folderExecutionDirectory: Schema.optional(TaskFolderExecutionDirectorySchema),
  initialWorkspaces: Schema.optional(
    Schema.Array(FolderLogicalMaterializationSetSchema).check(
      Schema.isMaxLength(256),
    ),
  ),
  logicalWorkspaces: Schema.Array(WorkspaceLogicalFolderStateSchema).check(
    Schema.isMaxLength(256),
  ),
}).check(
  Schema.makeFilter((workspace) => {
    const mounts = workspace.hostBinding.mounts
    const logicalTargets = workspace.logicalWorkspaces.map(
      (logical) => logical.materializations[0].logicalTarget,
    )
    const initialTargets = (workspace.initialWorkspaces ?? []).map(
      (pages) => pages[0].logicalTarget,
    )
    const targets = [...logicalTargets, ...initialTargets]
    return new Set(mounts.map((mount) => mount.hostPath)).size ===
      mounts.length &&
      new Set(mounts.map((mount) => mount.targetPath)).size === mounts.length &&
      new Set(workspace.logicalWorkspaces.map((logical) => logical.workspaceId))
        .size === workspace.logicalWorkspaces.length &&
      new Set(targets).size === targets.length &&
      targets.every((target) =>
        mounts.some((mount) => mount.targetPath === target),
      )
      ? undefined
      : "Native workspace delivery requires unique inputs and their exact admitted mount identities."
  }),
)
export type PlaceAttemptWorkspace = Schema.Schema.Type<
  typeof PlaceAttemptWorkspaceSchema
>

export type PlaceExecEgressConnection = {
  readonly write: (bytes: Uint8Array) => Effect.Effect<void>
  readonly readable: Effect.Effect<void>
  readonly take: (maximumBytes: number) => Effect.Effect<{
    readonly data: Uint8Array
    readonly ended: boolean
  }>
  readonly end: Effect.Effect<void>
  readonly close: Effect.Effect<void>
}

export type PlaceExecEgress = {
  readonly packageCache?: boolean
  readonly port: number
  readonly certificateAuthorityPem: string
  readonly environment: ReadonlyArray<{
    readonly name: string
    readonly value: string
  }>
  readonly services?: ReadonlyArray<{
    readonly host: string
    readonly address: string
    readonly port: number
  }>
  readonly connect: Effect.Effect<PlaceExecEgressConnection, PlaceError>
  readonly fault?: (error: PlaceError) => Effect.Effect<void>
}

export type PlaceVmSetup = {
  readonly plan: VmSetupPlan
  readonly ownerPrincipalRef: string
  readonly setupEgress?: PlaceExecEgress
  readonly setupEgressReceipts?: Effect.Effect<
    ReadonlyArray<VmSetupEgressReceipt>
  >
  readonly report: (
    outcome: VmSetupOutcome,
    receipts?: ReadonlyArray<VmSetupEgressReceipt>,
  ) => Effect.Effect<void>
  readonly joinBuild: <A, R>(
    key: string,
    build: Effect.Effect<A, PlaceError, R>,
  ) => Effect.Effect<A, PlaceError, R>
  readonly snapshotMissing?: Effect.Effect<void, PlaceError>
}

export type PlaceVmSetupFit = {
  readonly plan: VmSetupPlan
  readonly ownerPrincipalRef: string
  readonly networkPosture: ExecutionNetworkPosture
}

export type PlaceVmSetupPrebuild = {
  readonly binding: PlaceHostValidatorBinding
  readonly setup: PlaceVmSetup
  readonly networkPosture: ExecutionNetworkPosture
}

export type PlaceVmSetupSnapshot = {
  readonly snapshotRef: string
  readonly createdAtEpochMs: number
  readonly incomplete?: true
}

export const PlaceHostValidatorBindingSchema = Schema.Struct({
  provider: ExecutionHostProviderRefSchema,
  profileId: Schema.NonEmptyString,
  profileFingerprint: GatewayContentAddressSchema,
  validatorFingerprint: GatewayContentAddressSchema,
  requirement: ExecutionValidatorRequirementSchema,
})

export type PlaceHostValidatorBinding = Schema.Schema.Type<
  typeof PlaceHostValidatorBindingSchema
>

export type PlaceHostBrokerCaller = {
  readonly pluginId: string
  readonly pluginKey: string
  readonly artifactFingerprint: string
  readonly artifactRoot: string
  readonly principalFingerprint: string
  readonly computerId: string
  readonly privateStateRoot: string
}

export type PlaceHostRuntimePack = {
  readonly packId: string
  readonly entrypoint: string
  readonly grantRef: string
}

export const PlaceHostRuntimePackResultSchema = Schema.Struct({
  status: Schema.Number,
  timedOut: Schema.Boolean,
  stdoutBase64: Schema.String,
})
export type PlaceHostRuntimePackResult = Schema.Schema.Type<
  typeof PlaceHostRuntimePackResultSchema
>
export type PlaceHostBrokerAdmission = {
  readonly caller: PlaceHostBrokerCaller
  readonly runtimePacks: ReadonlyArray<PlaceHostRuntimePack>
  readonly executeRuntimePack: (input: {
    readonly grantRef: string
    readonly args: ReadonlyArray<string>
    readonly environment: Readonly<Record<string, string>>
    readonly timeoutMs: number
  }) => Effect.Effect<PlaceHostRuntimePackResult, Error>
}

export type PlaceHostBrokerSshClientKey = {
  readonly privateKey: Redacted.Redacted
  readonly publicKey: string
}

export type ExecutionEnvironmentHostBrokerDriverAdmission =
  PlaceHostBrokerAdmission & {
    readonly credential: Effect.Effect<
      Option.Option<Redacted.Redacted>,
      PlaceError
    >
    readonly sshClientKey: Effect.Effect<
      Option.Option<PlaceHostBrokerSshClientKey>,
      PlaceError
    >
  }

export type PlaceGuestPackCopyFile = {
  readonly path: string
  readonly hostPath: string
  readonly sha256: string
  readonly bytes: number
  readonly executable: boolean
}

export type PlaceGuestPackCopy = {
  readonly packId: string
  readonly version: string
  readonly copyDigest: string
  readonly files: ReadonlyArray<PlaceGuestPackCopyFile>
  readonly entrypoints: ReadonlyArray<{
    readonly entrypoint: string
    readonly path: string
    readonly digest: string
  }>
}

export type PlaceGuestPackCopiesWhenNeeded = Effect.Effect<
  ReadonlyArray<PlaceGuestPackCopy>,
  { readonly message: string }
>

export type PlaceHostPreparation = {
  readonly binding: PlaceHostValidatorBinding
  readonly preparation: PlacePreparationInput
  readonly place: TaskPlaceBinding
  readonly artifact: RuntimeExecutableResolvedTargetArtifact
  readonly runtimeAdmission: RuntimeExecutableAdmissionEnvelope
  readonly workspace: PlaceAttemptWorkspace
  readonly instanceFolder: string
  readonly content: FolderContentStore
  readonly preparationEgress?: PlaceExecEgress
  readonly setup?: PlaceVmSetup
  readonly guestPackCopies?: ReadonlyArray<PlaceGuestPackCopy>
  readonly guestPackCopiesWhenNeeded?: PlaceGuestPackCopiesWhenNeeded
  readonly holdsWhileShared?: boolean
}

export type PlaceHostPrepared = {
  readonly retireJob?: Effect.Effect<boolean>
  readonly physical: Omit<PlaceResource, "request">
  readonly share: (input: {
    readonly taskId: string
    readonly workspace: PlaceAttemptWorkspace
    readonly guestPackCopies?: ReadonlyArray<PlaceGuestPackCopy>
  }) => Effect.Effect<Effect.Effect<void>, PlaceError>
  readonly execEgressPorts?: Set<number>
  readonly networkCard?: { readonly egressFile: string }
  readonly leaving?: Effect.Effect<void>
  readonly keptLaunch?: PlaceHostKeptLaunch
}

export type PlaceHostKeptLaunch = {
  readonly keep: (input: {
    readonly launchId: string
    readonly taskId: string
    readonly key: string
    readonly secret: string
    readonly restore: string
  }) => Effect.Effect<void, PlaceError, Scope.Scope>
  readonly take: (input: {
    readonly taskId: string
    readonly key: string
  }) => Effect.Effect<Option.Option<{ readonly secret: string }>>
}

export type PlaceStandingSpace = {
  readonly spaceId: string
  readonly spaceName: string
  readonly count: number
  readonly networkPosture: ExecutionNetworkPosture
}

export type PlaceStandingVm = {
  readonly state: "starting" | "running" | "stopped" | "failed"
  readonly tasks: number
  readonly statement?: string
}

export type PlaceStanding = {
  readonly maximum: number
  readonly keep: (input: {
    readonly binding: PlaceHostValidatorBinding
    readonly spaces: ReadonlyArray<PlaceStandingSpace>
  }) => Effect.Effect<ReadonlyArray<string>, PlaceError>
  readonly reset: (input: {
    readonly binding: PlaceHostValidatorBinding
    readonly space: PlaceStandingSpace
  }) => Effect.Effect<void, PlaceError>
  readonly vms: (input: {
    readonly spaceId: string
  }) => Effect.Effect<ReadonlyArray<PlaceStandingVm>>
  readonly wait: (input: {
    readonly spaceId: string
    readonly taskId?: string | undefined
  }) => Effect.Effect<string | null>
  readonly changes: Stream.Stream<void>
}

export type PlaceSparePrewarmRead = {
  readonly contents: ReadonlyArray<{
    readonly contentDigest: string
    readonly byteLength: number
  }>
  readonly workingBytes: number
}

export type PlaceSparePrewarmFolder = {
  readonly folderId: string
  readonly contents: Effect.Effect<PlaceSparePrewarmRead | null>
}

export type PlaceSparePrewarm = {
  readonly folders: ReadonlyArray<PlaceSparePrewarmFolder>
  readonly content: Pick<FolderContentStore, "readChunk">
}

export type PlaceHostSparePreparation = {
  readonly binding: PlaceHostValidatorBinding
  readonly preparation: Omit<PlacePreparationInput, "taskId" | "identity">
  readonly artifact: RuntimeExecutableResolvedTargetArtifact
  readonly setupPlan?: VmSetupPlan | undefined
  readonly guestPackCopyDigests?: ReadonlyArray<string>
  readonly runtimeAdmission?: RuntimeExecutableAdmissionEnvelope | undefined
}

export type PlaceSparePrewarmed = {
  readonly contents: number
  readonly sent: number
  readonly bytes: number
  readonly roomBytes: number
  readonly skipped: ReadonlyArray<string>
}

export type PlaceHostSpare = {
  readonly claim: (
    input: PlaceHostPreparation,
  ) => Effect.Effect<PlaceHostPrepared | null, PlaceError, Scope.Scope>
  readonly prewarm?: (
    input: PlaceSparePrewarm,
  ) => Effect.Effect<PlaceSparePrewarmed | null, PlaceError>
}

export type ExecutionEnvironmentHostBrokerDriver = {
  readonly place?: {
    readonly capacity: (input: {
      readonly binding: PlaceHostValidatorBinding
      readonly preparation: PlacePreparationInput
    }) => Effect.Effect<
      {
        readonly limit: number
        readonly units: number
        readonly active?: number | undefined
      },
      PlaceError
    >
    readonly prepare: (
      input: PlaceHostPreparation,
    ) => Effect.Effect<PlaceHostPrepared, PlaceError, Scope.Scope>
    readonly release: (input: {
      readonly preparation: PlacePreparationInput
      readonly recoveryHandle: unknown
      readonly returnsToTask?: true
    }) => Effect.Effect<{ readonly kept: true } | null, PlaceError>
    readonly spare?: (
      input: PlaceHostSparePreparation,
    ) => Effect.Effect<PlaceHostSpare | null, PlaceError, Scope.Scope>
    readonly standing?: PlaceStanding
  }
  readonly providerId: string
  readonly validatorFingerprint: string
  readonly inspect?: (
    admission: ExecutionEnvironmentHostBrokerDriverAdmission,
  ) => Effect.Effect<GatewayJsonValue, PlaceError>
  readonly vmSetup?: {
    readonly setupEgress?: "brokered" | "direct"
    readonly prebuild: (
      input: PlaceVmSetupPrebuild,
    ) => Effect.Effect<void, PlaceError, Scope.Scope>
    readonly snapshot: (input: {
      readonly binding: PlaceHostValidatorBinding
      readonly snapshotRef: string
      readonly fit?: PlaceVmSetupFit
    }) => Effect.Effect<PlaceVmSetupSnapshot | null, PlaceError>
    readonly attachedSpaces?: (input: {
      readonly placeId: string
      readonly spaceIds: ReadonlyArray<string>
    }) => Effect.Effect<void, PlaceError>
  }
  readonly attempt?: {
    readonly execEgress?: "brokered"
    readonly artifact: Effect.Effect<
      RuntimeExecutableResolvedTargetArtifact,
      PlaceError
    >
    readonly artifactFor?: (
      binding: PlaceHostValidatorBinding,
    ) => Effect.Effect<RuntimeExecutableResolvedTargetArtifact, PlaceError>
  }
  readonly accepts: (binding: PlaceHostValidatorBinding) => boolean
}

export type PlaceProvisionReadiness =
  | { readonly ready: true; readonly note?: string }
  | {
      readonly ready: false
      readonly reason: string
      readonly underway?: boolean
    }

export type PlaceLocalBuildProgress = {
  readonly message: string
  readonly fraction: number | null
}

export type PlaceLocalBuildOutcome =
  | { readonly kind: "built" }
  | { readonly kind: "needs_setup"; readonly message: string }

export type PlaceLocalBuild = {
  readonly tools: RuntimePackRequirement
  readonly built: Effect.Effect<boolean>
  readonly toolsUnavailable: Effect.Effect<string>
  readonly run: (input: {
    readonly toolPath: string
    readonly progress: (
      progress: PlaceLocalBuildProgress,
    ) => Effect.Effect<void>
  }) => Effect.Effect<PlaceLocalBuildOutcome, Error>
  readonly remove: Effect.Effect<void>
}

export type PlaceInstalledPart =
  | { readonly kind: "unknown" }
  | { readonly kind: "current"; readonly sentence: string }
  | {
      readonly kind: "differs"
      readonly sentence: string
      readonly running: number
    }

export type PlaceAdministratorModule = {
  readonly pluginRoot: string
  readonly path: string
  readonly sha256: string
  readonly exportName: string
}

export type PlaceProvisioner = {
  readonly pluginId: string
  readonly place: PlaceDeclaration
  readonly runtimePacks?: ReadonlyArray<RuntimePackRequirement>
  readonly ready: Effect.Effect<PlaceProvisionReadiness>
  readonly installedPart?: (input: {
    readonly packFeed: string
  }) => Effect.Effect<PlaceInstalledPart>
  readonly readinessChanges?: Stream.Stream<void>
  readonly notSupported?: string
  readonly localBuild?: PlaceLocalBuild
  readonly credential?: {
    readonly providerId: string
    readonly label: string
  }
  readonly administrator?: {
    readonly command: string
    readonly module: PlaceAdministratorModule
    readonly arguments: (input: {
      readonly packFeed: string
      readonly gatewayRoot: string
      readonly whenIdle: boolean
    }) => Effect.Effect<ReadonlyArray<string>, PlaceError>
    readonly busyRefusal?: string
  }
}
