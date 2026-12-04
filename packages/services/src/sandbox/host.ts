import * as EffectContext from "effect/Context"
import type * as Crypto from "@outer/utils/crypto"
import type * as Effect from "effect/Effect"
import type * as PlatformError from "effect/PlatformError"
import type { ObjectStoreError } from "#services/object-store/types"
import type { RuntimeExecutableInternalLaunchPlan } from "../runtime-executable/types.js"
import type {
  SandboxAdditionalMount,
  SandboxModelDescriptor,
  SandboxPreparedWorkspaceIsolation,
  SandboxRunInput,
  SandboxRunnerDirectories,
  SandboxSpaceTarget,
} from "./protocol.js"

export type SandboxHostSpaceConfig = {
  timeout?: number
  model?: string | SandboxModelDescriptor
  additionalMounts?: ReadonlyArray<SandboxAdditionalMount>
}

export type SandboxHostWorkspaceLayout = {
  workspaceMode: "shared" | "isolated" | "hybrid"
  primaryWorkspaceRoot?: string
  localWorkspaceRoot?: string
}

export type SandboxHostSpaceRuntimeHandle = {
  dispose(): void
  resolveEffectiveSpaceConfig(input: {
    spaceId: string
  }): SandboxHostSpaceConfig
  resolveWorkspaceLayout(input: { spaceId: string }): SandboxHostWorkspaceLayout
}

export type SandboxHostThreadUploadStorage = {
  hostDir: string
  canonicalDir: string
}

export type SandboxHostInvocationRuntimeSpawnSpec =
  RuntimeExecutableInternalLaunchPlan

export type SandboxHostPreparedSkillPackage = {
  skillId: string
  preparedIdentity: string
  packageFingerprint: string
  members: ReadonlyArray<{
    path: string
    contentAddress: string
    bytes: Uint8Array
    executable?: true
  }>
}

export type SandboxHostPreparedSkillPackageFailure =
  | Error
  | ObjectStoreError
  | PlatformError.PlatformError

export type SandboxHostValidatedAdditionalMount = {
  hostPath: string
  targetPath: string
  readonly: boolean
  source?: SandboxAdditionalMount["source"]
}

export type SandboxHostRuntimeSettings = {
  defaultTimeoutMs: number
  idleTimeoutMs: number
  maxOutputBytes: number
  timezone: string
}

export interface SandboxHostSpaceRuntimeServiceApi {
  readonly createRuntime: (input: {
    personId: string
  }) => SandboxHostSpaceRuntimeHandle
}

export interface SandboxHostPathsServiceApi {
  readonly resolveThreadUploadStorage: (input: {
    personId: string
    spaceId: string
    threadId: string
  }) => Effect.Effect<
    SandboxHostThreadUploadStorage,
    PlatformError.PlatformError,
    Crypto.Crypto
  >
  readonly resolveSandboxLogsDir: (
    space: SandboxSpaceTarget,
  ) => Effect.Effect<string, PlatformError.PlatformError, Crypto.Crypto>
  readonly resolveSharedDataUserDir: (
    personId: string,
  ) => Effect.Effect<string, PlatformError.PlatformError, Crypto.Crypto>
  readonly listSharedSpaceThreadDirs: () => string[]
  readonly resolveSharedSpaceThreadDir: (input: {
    personId: string
    spaceId: string
  }) => Effect.Effect<string, PlatformError.PlatformError, Crypto.Crypto>
  readonly resolveSpaceExchangePath: (input: {
    personId: string
    spaceId: string
    runId?: string
  }) => Effect.Effect<string, PlatformError.PlatformError, Crypto.Crypto>
  readonly resolveSpaceIpcPath: (input: {
    personId: string
    spaceId: string
  }) => Effect.Effect<string, PlatformError.PlatformError, Crypto.Crypto>
  readonly resolveSpaceIpcInputPath: (input: {
    personId: string
    spaceId: string
    runId?: string
  }) => Effect.Effect<string, PlatformError.PlatformError, Crypto.Crypto>
  readonly resolveInvocationRuntimeSpawnSpec: () => SandboxHostInvocationRuntimeSpawnSpec
  readonly resolvePreparedSkillPackagesForAttempt: (input: {
    manifest: SandboxRunInput["effectiveSkillManifest"]
  }) => Effect.Effect<
    ReadonlyArray<SandboxHostPreparedSkillPackage>,
    SandboxHostPreparedSkillPackageFailure
  >
  readonly validateAdditionalMounts: (
    mounts: SandboxAdditionalMount[],
    groupName: string,
    options?: {
      effectivePathMode?: "mounted" | "host"
    },
  ) => SandboxHostValidatedAdditionalMount[]
  readonly resolveRuntimeSettings: () => SandboxHostRuntimeSettings
}

export interface SandboxHostAuthServiceApi {
  readonly resolveRuntimeSandboxAuthPath: (
    personId: string,
  ) => Effect.Effect<string, PlatformError.PlatformError, Crypto.Crypto>
  readonly syncPrimaryAuthToSandboxAuth: (
    personId: string,
    runtimeAuthPath: string,
  ) => Effect.Effect<void, SandboxHostAuthSyncError>
  readonly syncSandboxAuthToPrimary: (
    personId: string,
    runtimeAuthPath: string,
  ) => Effect.Effect<void, SandboxHostAuthSyncError>
}

export type SandboxHostAuthSyncError = PlatformError.PlatformError | Error

export class SandboxHostSpaceRuntimeService extends EffectContext.Service<
  SandboxHostSpaceRuntimeService,
  SandboxHostSpaceRuntimeServiceApi
>()("@outer/SandboxHostSpaceRuntimeService") {}

export class SandboxHostPathsService extends EffectContext.Service<
  SandboxHostPathsService,
  SandboxHostPathsServiceApi
>()("@outer/SandboxHostPathsService") {}

export class SandboxHostAuthService extends EffectContext.Service<
  SandboxHostAuthService,
  SandboxHostAuthServiceApi
>()("@outer/SandboxHostAuthService") {}

export type SandboxHostRuntimeDirectoryContext = {
  workingDirectory: string
  runId?: string
  preparedWorkspace: SandboxPreparedWorkspaceIsolation
  sharedThreadDir: string
  sharedDataUserDir: string
  exchangeDir: string
  ipcDir: string
  ipcInputRootDir: string
  runScopedIpcInputDir: string
  preparedSkillPackages: ReadonlyArray<SandboxHostPreparedSkillPackage>
  skillManifestDigest: string
}

export type SandboxHostRuntimeDirectoryResult = SandboxRunnerDirectories
