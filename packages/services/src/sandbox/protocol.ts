export { ProcessorExecutionCommitSchema } from "@outer/gate/contracts/execution-selection"
export { processorNativeCallableSourceRevision } from "@outer/gate/contracts/callable-admission"
import type { HarnessApproval } from "@outer/gate/contracts/space-place-permission"
import type { ProcessorExecutionCommit } from "@outer/gate/contracts/execution-selection"
import type { ProcessorAttemptOutput } from "@outer/gate/contracts/invocation"
import type { InstructionDeliveryArtifact } from "@outer/gate/contracts/instruction-artifacts"
import type { AttemptExecutionEnvelope } from "@outer/gate/contracts/invocation-address"
import type { EffectiveSkillManifest } from "@outer/gate/contracts/prepared-skill"
import type { RuntimePackAttemptBinding } from "@outer/gate/contracts/runtime-packs"
import type { WorkspaceClaim } from "@outer/gate/contracts/workspace"
import { TASK_FOLDER_TARGET_PATH } from "@outer/gate/contracts/space-folders"
import type {
  RunnerAttemptApi,
  RunnerAttemptApiClient,
  RunnerEgress,
  RunnerHarnessEgressRoute,
  RunnerHarnessSettings,
  RunnerHarnessToolAuthority,
  RunnerHarnessCheckpoint,
} from "@outer/invocation-runtime-protocol"
import type {
  RunnerCancellationStop,
  RunnerContinuationDirective,
  RunnerEnvelope,
  RunnerError,
  RunnerErrorStopReason,
  RunnerAttemptResourceCounters,
  RunnerFolderExecutionDirectory,
  RunnerFolderExecutionMount,
  RunnerTerminationEvidenceProposal,
} from "@outer/invocation-runtime-protocol"
import {
  RunnerFolderExecutionDirectorySchema,
  RunnerFolderExecutionMountSchema,
} from "@outer/invocation-runtime-protocol"
import type {
  ProcessorMessageFile,
  ProcessorUserMessagePart,
} from "@outer/processor"
import type { ExecutionSurfaceRuntimeCapabilities } from "@outer/services/execution-surface/runtime"
import type { RuntimeInventoryRevision } from "@outer/services/processor"
import type { PublishedCallable } from "@outer/services/tool"
import type { ExecutorClass } from "@outer/settlement"
import type { Schema } from "effect"
import type { TranscriptEventDraft } from "@outer/transcript"
import type * as Effect from "effect/Effect"
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner"
import type { ModelRouteRef } from "../model-graph/types.js"
import type {
  ProviderMountLifecycle,
  ProviderMountSource,
  ResolvedProviderMount,
  ServiceRuntimeIntegrationContext,
} from "./authoring-types.js"

export type {
  ProviderMountLifecycle,
  ProviderMountSource,
  ResolvedProviderMount,
  SandboxRuntimeTarget,
  ServiceRuntimeIntegrationContext,
} from "./authoring-types.js"

export type SandboxBoundaryRecord = NonNullable<RunnerError["details"]>
export type SandboxWorkspaceClaim = WorkspaceClaim

export const SandboxFolderExecutionMountSchema =
  RunnerFolderExecutionMountSchema
export type SandboxFolderExecutionMount = RunnerFolderExecutionMount

export const SandboxFolderExecutionDirectorySchema =
  RunnerFolderExecutionDirectorySchema
export type SandboxFolderExecutionDirectory = RunnerFolderExecutionDirectory

export type SandboxModelDescriptor = {
  providerID: string
  modelID: string
}

export type SandboxModelProviderMetadata = SandboxModelDescriptor & {
  input?: string[]
  speedTiers?: string[]
  speedTierMappings?: Record<string, string>
}

export type SandboxFilePartSourceText = {
  value: string
  start: number
  end: number
}

export type SandboxRange = {
  start: {
    line: number
    character: number
  }
  end: {
    line: number
    character: number
  }
}

export type SandboxFilePartSource =
  | {
      type: "file"
      path: string
      text?: SandboxFilePartSourceText
    }
  | {
      type: "symbol"
      path: string
      name: string
      kind: number
      range: SandboxRange
      text: SandboxFilePartSourceText
    }
  | {
      type: "resource"
      clientName: string
      uri: string
      text: SandboxFilePartSourceText
    }

export type SandboxOutputFormat = {
  type: "text"
}

export interface SandboxThreadPromptProvenance {
  kind: "app_event"
  label?: string
  connectionId?: string
  ingressEventId?: string
  externalEventId?: string
  serviceId?: string
  ruleKey?: string
}

export interface SandboxThreadPromptControl {
  itemID?: string
  createdAt?: number

  processorId?: string | null
  model?: SandboxModelDescriptor
  modelRouteRef?: ModelRouteRef
  noReply?: boolean
  tools?: Record<string, boolean>
  format?: SandboxOutputFormat
  variant?: string
  serviceTier?: string
  crawl?: boolean
  provenance?: SandboxThreadPromptProvenance
  processorExecutionCommit?: ProcessorExecutionCommit
}

export type SandboxRunnerProviderRuntime =
  | false
  | {
      readonly hooks?: true
    }

export interface SandboxProviderExecution {
  source: "installed"
  providerId: string
  displayName: string
  description?: string | null
  entryPath: string
  hostEntryPath?: string
  packageRootHostPath: string
  integration?: ServiceRuntimeIntegrationContext
  runnerProviderRuntime?: SandboxRunnerProviderRuntime
}

export const MCP_SERVER_NETWORK_ENVIRONMENT_NAMES = [
  "https_proxy",
  "HTTPS_PROXY",
  "http_proxy",
  "HTTP_PROXY",
  "no_proxy",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "GIT_SSL_CAINFO",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_ENV_PROXY",
] as const

export type SandboxMcpServerExecution = {
  readonly serverId: string
  readonly serverName: string
  readonly arguments: ReadonlyArray<string>
  readonly environment: Readonly<Record<string, string>>
  readonly listTools?: true
  readonly toolsUnknown?: true
  readonly toolsLearnedAfterAdmission?: true
  readonly runtimePacks?: ReadonlyArray<{
    readonly packId: string
    readonly entrypoint: string
  }>
  readonly serves?: "task"
  readonly describes?: ReadonlyArray<string>
  readonly wake?: string
  readonly handles?: {
    readonly argument: string
    readonly list?: string
  }
} & (
  | {
      readonly entryPath: string
      readonly packageRootHostPath: string
    }
  | {
      readonly command: string
    }
)

export interface SandboxExecutionSurfaceExecution {
  source: "installed"
  surfaceId: string
  displayName: string
  description?: string | null
  entryPath: string
  hostEntryPath?: string
  packageRootHostPath: string
  runtimeManifestFingerprint?: string
  integration?: ServiceRuntimeIntegrationContext
  runnerConfig?: SandboxBoundaryRecord | null
  capabilities?: ExecutionSurfaceRuntimeCapabilities | null
}

interface SandboxProcessorExecutionBase {
  source: "builtin" | "provider"
  id: string
  providerId?: string
  localProcessorId?: string

  slug: string
  displayName: string
  /** Host-materialized execution fact; executable code cannot upgrade it. */
  executorClass?: ExecutorClass
  /** Host-materialized native harness identity for boundary-verified runs. */
  harnessId?: string
  localHttpServer?: true
  modelEndpointAdapters?: ReadonlyArray<{
    readonly id: string
    readonly version: string
  }>
  harnessToolAuthority?: RunnerHarnessToolAuthority
  harnessSettings?: RunnerHarnessSettings
  /** Host-selected frozen harness egress route for this Attempt. */
  harnessEgressRoute?: RunnerHarnessEgressRoute
  modelGraphEgress?: true
  liveCall?: true
}

export interface SandboxNativeProcessorExecution extends SandboxProcessorExecutionBase {
  processorId: string
  entryPath: string
  hostEntryPath?: string
  packageRootHostPath?: string
}

export interface SandboxProviderProcessorExecution extends SandboxProcessorExecutionBase {
  processorId: string
}

export type SandboxProcessorExecution =
  | SandboxNativeProcessorExecution
  | SandboxProviderProcessorExecution

export interface SandboxRunnerDirectories {
  workspacePrimaryDir: string
  workspaceLocalDir?: string
  workspaceExtraDir: string
  workspaceProcessorDir: string
  instanceDir?: string
  workspaceSkillsDir?: string
  sharedAuthDir?: string
  exchangeDir: string
  ipcDir?: string
  ipcInputRootDir?: string
}

export interface SandboxAdditionalMount {
  hostPath: string
  targetPath?: string
  readonly?: boolean
  source?: "user" | "external_directory"
  permissionPattern?: string
}

export interface SandboxExternalMount {
  hostPath: string
  targetPath: string
  readonly: boolean
  source?: "user" | "external_directory"
}

export interface SandboxMountedPath {
  hostPath: string
  targetPath: string
  readonly: boolean
  source: string
}

export interface SandboxProviderMount {
  providerId: string
  key: string
  hostPath: string
  targetPath: string
  readonly: boolean
  create: boolean
  lifecycle: ProviderMountLifecycle
  source: ProviderMountSource
}

export interface SandboxPluginMount {
  pluginId: string
  key: string
  hostPath: string
  targetPath: string
  readonly: boolean
  create: boolean
  lifecycle: ProviderMountLifecycle
  source: ProviderMountSource
}

export interface SandboxRemoteSecretMaterialization {
  mode: "secret-wire"
  siteRef?: {
    computerId: string
  }
}

/**
 * Host-side materialization for one sandbox execution attempt.
 *
 * This carries the effective space/run inputs needed to prepare userland. It is
 * not a plugin registry, durable namespace, permission store, or runner ABI.
 * `buildRunnerSessionInput` lowers this into the schema-backed RunnerSessionInput.
 */
export interface SandboxRunInput {
  runtimeInventoryRevision: RuntimeInventoryRevision
  attemptExecution?: AttemptExecutionEnvelope
  attemptDeadlineAt?: string | null
  /** Exact selected-computer Runtime Pack authority committed before dispatch. */
  runtimePackBinding?: RuntimePackAttemptBinding
  /** Kernel-resolved Folder cwd and mount table for this Task attempt. */
  folderExecutionDirectory?: SandboxFolderExecutionDirectory
  placeFolderExecutionDirectory?: SandboxFolderExecutionDirectory
  folderInstructionsMaxBytes?: number
  runId?: string
  taskId?: string
  attemptId?: string
  attemptCreatedAt?: string
  authorityRefs?: string[]
  evidenceRefs?: string[]
  prompt: string
  promptParts?: ProcessorUserMessagePart[]
  transcriptPromptParts?: ProcessorUserMessagePart[]
  messageFiles?: ProcessorMessageFile[]
  processorSessionId?: string
  threadId?: string
  threadPrompt?: SandboxThreadPromptControl
  instructionDeliveryArtifact?: InstructionDeliveryArtifact
  /** Attempt-committed skill authority; sandbox consumers must not re-resolve current state. */
  effectiveSkillManifest: EffectiveSkillManifest
  spaceId: string
  spaceSlug: string
  chatJid: string
  hostHomeDirectory?: string
  sandboxHomeDirectory?: string
  externalMounts?: SandboxExternalMount[]
  mountedPaths?: SandboxMountedPath[]
  temporaryAdditionalMounts?: SandboxAdditionalMount[]
  providerMounts?: SandboxProviderMount[]
  pluginMounts?: SandboxPluginMount[]
  resolvedProviderMounts?: ResolvedProviderMount[]
  /** Host-attested Processor-tool confinement for canonical execution faces. */
  processorToolBoundary?: "default" | "none" | "callables_only"
  harnessApproval?: HarnessApproval
  harnessEnvironment?: ReadonlyArray<{
    readonly name: string
    readonly value: string
  }>
  allowedToolIds?: string[]
  activeProcessorToolConfiguration?: {
    tools?: Record<string, boolean>
  }
  modelProviderMetadata?: SandboxModelProviderMetadata[]
  runScopedSkills?: Array<{
    skillId: string
    preparedIdentity: string
    description: string
    documentContentAddress: string
    packageFingerprint: string
    disableModelInvocation: boolean
  }>
  executionSurfaceExecution?: SandboxExecutionSurfaceExecution
  programInput?: Schema.Json
  programOperations?: ReadonlyArray<"read" | "run" | "llm">
  programShell?: "virtual"
  programPlace?: string
  modelEndpointPort?: number
  localHttpPorts?: ReadonlyArray<number>
  hostLocalHttpPorts?: ReadonlyArray<number>
  attemptApi?: RunnerAttemptApi
  attemptApiClient?: RunnerAttemptApiClient
  runnerEgress?: RunnerEgress
  sessionEnvironment?: Readonly<Record<string, string>>
  mcpToolDefinitions?: Array<{
    serverId: string
    serverName: string
    name: string
    description: string
    inputSchema: SandboxBoundaryRecord
    folderBindingRequired?: boolean
    runsInPlace?: true
    returnsJob?: true
  }>
  mcpResourceDefinitions?: Array<{
    serverId: string
    serverName: string
    uri: string
    name: string
    description?: string
    mimeType?: string
    folderBindingRequired?: boolean
  }>
  mcpPromptDefinitions?: Array<{
    serverId: string
    serverName: string
    name: string
    description?: string
    arguments?: Array<{
      name: string
      description?: string
      required?: boolean
    }>
    folderBindingRequired?: boolean
  }>
  workspaceIsolation?: SandboxWorkspaceClaim
  activeProviders?: string[]
  providerExecutions?: SandboxProviderExecution[]
  mcpServerExecutions?: SandboxMcpServerExecution[]
  publishedCallables?: PublishedCallable[]
  processorExecution?: SandboxProcessorExecution
  llmHarnesses?: SandboxProcessorExecution[]
  runnerDirectories?: SandboxRunnerDirectories
  remoteSecretMaterialization?: SandboxRemoteSecretMaterialization
}

export function sandboxFolderExecutionHostMounts(
  input: Pick<
    SandboxRunInput,
    "folderExecutionDirectory" | "temporaryAdditionalMounts"
  >,
) {
  const directory = input.folderExecutionDirectory
  if (!directory || directory.kind !== "folder_workspace") return []
  const authorityTargets = new Set(
    directory.mounts.map((mount) => mount.targetPath),
  )
  const unadmittedFolderRoot = input.temporaryAdditionalMounts?.find(
    (candidate) =>
      typeof candidate.targetPath === "string" &&
      /^\/folders\/[^/]+$/u.test(candidate.targetPath) &&
      !authorityTargets.has(candidate.targetPath),
  )
  if (unadmittedFolderRoot) {
    throw new Error(
      `Folder mount ${unadmittedFolderRoot.targetPath} has no immutable execution authority.`,
    )
  }
  return directory.mounts.map((authorityMount) => {
    const hostMounts = input.temporaryAdditionalMounts?.filter(
      (candidate) => candidate.targetPath === authorityMount.targetPath,
    )
    if (hostMounts?.length !== 1) {
      throw new Error(
        `Folder mount ${authorityMount.bindingId} must have exactly one host-private materialization.`,
      )
    }
    const hostMount = hostMounts[0]!
    return {
      folderId: authorityMount.folderId,
      hostPath: hostMount.hostPath,
      targetPath: authorityMount.targetPath,
    }
  })
}

export const TASK_TEMPORARY_TARGET_PATH = "/outer/task-temporary"

export function sandboxTaskTemporaryHostDir(
  input: Pick<SandboxRunInput, "temporaryAdditionalMounts">,
) {
  const mounts =
    input.temporaryAdditionalMounts?.filter(
      (mount) => mount.targetPath === TASK_TEMPORARY_TARGET_PATH,
    ) ?? []
  if (mounts.length > 1)
    throw new Error("A run has exactly one Task temporary directory.")
  return mounts[0]?.hostPath ?? null
}

export function folderHostCwd(input: {
  readonly hostPath: string
  readonly targetPath: string
  readonly cwd: string
}) {
  return input.cwd === input.targetPath ||
    input.cwd.startsWith(`${input.targetPath}/`)
    ? `${input.hostPath}${input.cwd.slice(input.targetPath.length)}`
    : null
}

export function sandboxFolderExecutionHostCwd(
  input: Pick<
    SandboxRunInput,
    "folderExecutionDirectory" | "temporaryAdditionalMounts"
  >,
) {
  const directory = input.folderExecutionDirectory
  if (directory?.kind === "task_folder") return directory.taskFolder
  if (!directory || directory.kind !== "folder_workspace") return null
  const primary = sandboxFolderExecutionHostMounts(input).find(
    (mount) => mount.folderId === directory.primaryFolderId,
  )
  const onDisk = directory.mounts.find(
    (mount) =>
      mount.folderId === directory.primaryFolderId &&
      mount.placement === "on_disk",
  )
  const hostCwd =
    directory.cwd === TASK_FOLDER_TARGET_PATH
      ? onDisk?.placement === "on_disk"
        ? onDisk.taskFolder
        : null
      : primary === undefined
        ? null
        : folderHostCwd({
            hostPath: primary.hostPath,
            targetPath: primary.targetPath,
            cwd: directory.cwd,
          })
  if (hostCwd === null) {
    throw new Error(
      "The primary Folder has no host-private cwd materialization.",
    )
  }
  return hostCwd
}

export interface SandboxRunOutput {
  processorResult?: ProcessorAttemptOutput
  status: "success" | "error" | "retry"
  result: string | null
  metadata?: SandboxBoundaryRecord
  newProcessorSessionId?: string
  generatedTitle?: string
  scratchWorkspaceRoot?: string
  reason?: "external_mount_granted" | "context_length_exceeded"
  error?: string
  resourceUsage?: RunnerAttemptResourceCounters
  evidenceProposals?: ReadonlyArray<RunnerTerminationEvidenceProposal>
  termination?:
    | {
        kind: "continuation"
        continuation: RunnerContinuationDirective
      }
    | {
        kind: "cancelled"
        cancellation: RunnerCancellationStop
      }
    | {
        kind: "error"
        stopReason: RunnerErrorStopReason
      }
}

export interface SandboxUserItemInfo {
  id: string
  role: "user"
  time: {
    created: number
  }
  model: SandboxModelDescriptor

  variant?: string
  serviceTier?: string
  crawl?: boolean
}

export interface SandboxAssistantItemInfo {
  id: string
  role: "assistant"
  time: {
    created: number
    completed?: number
  }
  parentID: string
  modelID: string
  providerID: string

  path: {
    cwd: string
    root: string
  }
  cost: number
  tokens: {
    total?: number
    input: number
    output: number
    reasoning: number
    cache: {
      read: number
      write: number
    }
  }
  finish?: string
  variant?: string
  serviceTier?: string
  error?: {
    name: string
    data: SandboxBoundaryRecord & { readonly message?: string }
  }
}

export type SandboxMessageInfo = SandboxUserItemInfo | SandboxAssistantItemInfo

export interface SandboxTextPart {
  id: string
  itemID: string
  type: "text"
  contentIndex: number
  text: string
  synthetic?: boolean
  role?: "answer" | "step"
  metadata?: SandboxBoundaryRecord
}

export interface SandboxReasoningPart {
  id: string
  itemID: string
  type: "reasoning"
  contentIndex: number
  text: string
  metadata?: SandboxBoundaryRecord
  time: {
    start: number
    end?: number
  }
}

export interface SandboxFilePart {
  id: string
  itemID: string
  type: "file"
  contentIndex: number
  mime: string
  filename?: string
  url: string
  source?: SandboxFilePartSource
}

export type SandboxToolState =
  | {
      status: "pending"
      input: SandboxBoundaryRecord
      raw: string
      title?: string
    }
  | {
      status: "completed"
      input: SandboxBoundaryRecord
      output: string
      title: string
      metadata: SandboxBoundaryRecord
      time: {
        start: number
        end: number
      }
      attachments?: SandboxFilePart[]
    }
  | {
      status: "error"
      input: SandboxBoundaryRecord
      error: string
      title?: string
      metadata?: SandboxBoundaryRecord
      time: {
        start: number
        end: number
      }
    }

export interface SandboxToolPart {
  id: string
  itemID: string
  type: "tool"
  contentIndex: number
  callID: string
  tool: string
  state: SandboxToolState
  metadata?: SandboxBoundaryRecord
}

export type SandboxItemPart =
  | SandboxTextPart
  | SandboxReasoningPart
  | SandboxFilePart
  | SandboxToolPart

export type SandboxStreamEvent =
  | TranscriptEventDraft
  | {
      type: "executor.compacted"
      harness: string
      firstKeptEntryId: string | null
      summary: string
      retainedContext: string
      checkpoint?: RunnerHarnessCheckpoint
      beforeTurn?: true
    }
  | {
      type: "executor.compaction_failed"
      harness: string
      reason: string
      beforeTurn: true
    }
  | {
      type: "runner.state.changed"
      state: "running" | "idle" | "closing"
    }
  | {
      type: "runner.heartbeat"
      runId: string
      heartbeatAt: string
    }
  | {
      type: "processor_session.updated"
      processorSessionID: string
    }
  | {
      type: "processor_response.finished"
      completedAt: number
    }
  | {
      type: "session.updated"
      title: string
    }

export interface SandboxPreparedWorkspaceIsolation {
  workspacePrimaryDir: string
  workspaceLocalDir?: string
  workspaceExtraDir: string
  scratchWorkspaceRoot?: string
}

export interface SandboxSpaceTarget {
  id: string
  personId: string
  slug: string
  displayName: string
  createdAt: string
}

export interface SandboxExecutionHandle {
  providerId: string
  process: ChildProcessHandle
  processName: string
  stopTarget?: string
  sendEnvelope?: (envelope: RunnerEnvelope) => Effect.Effect<void, Error>
  closeInput: () => Effect.Effect<void, Error>
}

export interface AvailableChat {
  jid: string
  name: string
  lastActivity: string
  isRegistered: boolean
}
