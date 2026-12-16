import { ToolProgramBudget } from "@outer/services/execution-surface"
import { managedToolExecution } from "#outer/apps/services/managed-tool-execution"
import { withoutFolders } from "#outer/folders/account-copy-materialization"
import {
  leftOutOf,
  type PlaceHolds,
} from "#outer/folders/copy-on-edit/place-holds"
import { runScopedSkillsOf } from "#outer/task/invocation/runtime/run-scoped-skills"
import { receiverRunLimit } from "#outer/task/core/channel-receiver"
import { prewarmRunLimit } from "#outer/folders/prewarm-tasks"
import {
  compositionWithPinnedProviders,
  compositionWithSelectedExecutionSurfaceBinding,
} from "#outer/task/invocation/runtime/execution-surface-composition"
import { validateCommittedExecutionSurface } from "#outer/task/invocation/runtime/execution-surface-model-tools"
import type { ProcessorExecutionCommit } from "@outer/gate/contracts/execution-selection"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import os from "node:os"
import { type GatewayRuntimePlan, type GatewaySpace } from "@outer/gate"
import type { ExecutionConfinementRequirement } from "@outer/gate/contracts/execution-host"
import {
  type PlaceFolderViews,
  TaskPlaceBindingSchema,
} from "@outer/gate/contracts/place"

import {
  type FolderLogicalMaterializationSet,
  type FolderOnDiskExecutionMountSchema,
  spaceFolderMountTargetPath,
  SpaceFolderIdSchema,
  TASK_FOLDER_TARGET_PATH,
  TaskFolderBindingSchema,
  type WorkspaceTaskFolderBinding,
  ATTEMPT_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION,
} from "@outer/gate/contracts/space-folders"
import type { WorkspaceGrantSourceKind } from "@outer/gate/contracts/workspace"
import type { TaskView } from "@outer/gate/contracts/task"
import {
  UNCONSTRAINED_EXECUTION_REQUIREMENT,
  joinExecutionConfinementRequirements,
} from "@outer/services/execution-host"

import type {
  SandboxAdditionalMount,
  SandboxModelDescriptor,
  SandboxModelProviderMetadata,
  SandboxRunInput,
} from "@outer/services/sandbox"
import {
  SandboxFolderExecutionDirectorySchema,
  TASK_TEMPORARY_TARGET_PATH,
} from "@outer/services/sandbox"
import type { PublishedCallable } from "@outer/services/tool"
import { WorkspaceAuthorityService } from "@outer/services/workspace"
import {
  Config,
  Effect,
  FileSystem,
  Option,
  Predicate,
  Schema,
  type Types,
} from "effect"
import { programLanguageOf } from "@outer/gate/contracts/task-execution"
import { taskRunsIsolatedOnly } from "#outer/execution-host/task-place"
import { durableIdentityPathSegment } from "#outer/crypto/hash"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { requireFolderProvisionRead } from "#outer/folders/provision-read"
import {
  SpaceFolderRuntimeService,
  type SpaceFolderRuntimeServiceApi,
} from "#outer/folders/service"
import {
  placeCopyListing,
  placeCopyWorkspaceId,
  placeViewWorkspaceId,
} from "#outer/folders/copy-on-edit/place-copies"
import type { TaskCopyRescan } from "#outer/folders/copy-on-edit/task-copy-places"
import { copyOnEditFor } from "#outer/task/invocation/runtime/runner-folder-edit"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { TaskFolderLink } from "#outer/folders/copy-on-edit/task-folder"
import { liveCopy } from "#outer/folders/copy-on-edit/copies"
import { type SpaceBindingRecord } from "#outer/spaces/repository"

import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { AttemptProvisionAuthority } from "#outer/task/invocation/attempt-provision-authority"
import { authorizeProvisionUse } from "#outer/task/invocation/provision-use-authorization"
import { resolvedSpaceCompositionFromManifest } from "#outer/spaces/space-composition"
import { TaskQueryService } from "#outer/task/queries/service"
import { decodeAttemptFolderAuthoritySnapshot } from "#outer/task/invocation/folder-authority-snapshot"
import {
  sandboxPromptPartsFromPayload,
  sandboxTranscriptPromptPartsFromPayload,
  threadPromptFromPayload,
} from "#outer/task/invocation/runtime/prompt-payload"
import { validateEffectiveSkillManifest } from "#outer/task/invocation/effective-skill-manifest"
import { prepareOuterExecutionSurface } from "#outer/task/invocation/runtime/execution-surface-runtime"

import type {
  OuterMaterializedSpaceProcessorRunInput,
  OuterSpaceProcessorRunInput,
} from "#outer/task/invocation/runtime/processor-execution-types"
import {
  chatJidFromPayload,
  type SandboxMcpRunFields,
} from "#outer/task/invocation/runtime/sandbox-mcp-run-fields"
import { resolveSpaceProviderExecutions } from "#outer/task/invocation/runtime/service-executions"
import type { SandboxProcessorExecution } from "#outer/task/invocation/runtime/sandbox-processor-execution"

const decodeSandboxFolderExecutionDirectory = Schema.decodeUnknownEffect(
  SandboxFolderExecutionDirectorySchema,
)

function processorSessionStoragePath(input: {
  readonly spaceId: string
  readonly threadId: string
  readonly processorId: string
}) {
  return durableIdentityPathSegment(
    "processor-session",
    "outer.processor-session.storage.v1",
    [input.spaceId, input.threadId, input.processorId],
  ).pipe(
    Effect.map(
      (sessionSegment) =>
        `/workspace/processor/sessions/${sessionSegment}.jsonl`,
    ),
  )
}

function canonicalProcessorSessionIdForRun(input: {
  readonly run: OuterSpaceProcessorRunInput
  readonly processorExecution: SandboxProcessorExecution
}) {
  return processorSessionStoragePath({
    spaceId: input.run.space.space.id,
    threadId: input.run.queued.threadId,
    processorId: input.processorExecution.processorId,
  })
}

function recordFromUnknown(value: unknown): GatewayRecord {
  return Predicate.isObject(value) ? value : {}
}

const HOST_SERVICE_TOOL_PACKAGE_ID = "outer.host.service-tools"

function hostServiceToolNames(manifest: unknown): ReadonlyArray<string> {
  const tools = Predicate.isObject(manifest) ? manifest.tools : undefined
  return Array.isArray(tools)
    ? tools.flatMap((tool) => {
        const name = recordFromUnknown(tool).name
        return Schema.is(Schema.String)(name) && name.trim()
          ? [name.trim()]
          : []
      })
    : []
}

function hostServiceAllowedToolIds(
  threadPrompt: SandboxRunInput["threadPrompt"] | undefined,
): ReadonlyArray<string> {
  const prompt = recordFromUnknown(threadPrompt)
  return [...hostServiceToolNames(prompt.serviceTools)].map(
    (name) => `${HOST_SERVICE_TOOL_PACKAGE_ID}.${name}`,
  )
}

function allowedToolIdsForRun(input: {
  readonly discoveredAllowedToolIds?: ReadonlyArray<string>
  readonly threadPrompt?: SandboxRunInput["threadPrompt"]
}): ReadonlyArray<string> {
  return [
    ...(input.discoveredAllowedToolIds ?? []),
    ...hostServiceAllowedToolIds(input.threadPrompt),
  ].filter((value, index, values) => values.indexOf(value) === index)
}

function prepareSandboxRunInputPhase<A, E, R>(
  phase: string,
  effect: Effect.Effect<A, E, R>,
) {
  return effect.pipe(
    Effect.mapError((cause) => {
      const message = Schema.is(Schema.instanceOf(Error))(cause)
        ? cause.message
        : String(cause)
      return new Error(
        `prepareSandboxRunInput phase "${phase}" failed: ${message}`,
        { cause },
      )
    }),
  )
}

function dynamicCallableKey(callable: PublishedCallable): string | null {
  const publisher = callable.provenance.publisher
  return publisher.kind === "dynamic_source"
    ? `${publisher.sourceId}\0${callable.name}`
    : null
}

function filterMcpRunFieldsForAdmission(input: {
  readonly mcp: SandboxMcpRunFields | undefined
  readonly visibleDynamicCallables: ReadonlyArray<PublishedCallable>
  readonly pluginRuntimeSources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
}): SandboxMcpRunFields | undefined {
  if (!input.mcp) return undefined

  const visibleDynamicKeys = new Set(
    input.visibleDynamicCallables.flatMap((callable) => {
      const key = dynamicCallableKey(callable)
      return key ? [key] : []
    }),
  )
  const mcpToolDefinitions = input.mcp.mcpToolDefinitions?.filter((tool) => {
    const key = `${tool.serverId}\0${tool.name}`
    return !tool.folderBindingRequired && visibleDynamicKeys.has(key)
  })
  const mcpResourceDefinitions = input.mcp.mcpResourceDefinitions?.filter(
    (resource) => !resource.folderBindingRequired,
  )
  const mcpPromptDefinitions = input.mcp.mcpPromptDefinitions?.filter(
    (prompt) => !prompt.folderBindingRequired,
  )
  const {
    publishedCallables: _publishedCallables,
    remoteServers: _remoteServers,
    mcpServerExecutions,
    ...mcp
  } = input.mcp
  const offeredServers = new Set(
    (mcpToolDefinitions ?? []).map((tool) => tool.serverId),
  )
  const executions = (mcpServerExecutions ?? []).filter(
    (execution) =>
      execution.listTools === true ||
      execution.toolsLearnedAfterAdmission === true ||
      offeredServers.has(execution.serverId),
  )
  const admitted: SandboxMcpRunFields = {
    ...mcp,
    mcpToolDefinitions: (mcpToolDefinitions ?? []).map((tool) =>
      managedToolExecution(input.pluginRuntimeSources, tool.serverId, tool.name)
        ?.route === "job"
        ? { ...tool, returnsJob: true }
        : tool,
    ),
    mcpResourceDefinitions: mcpResourceDefinitions ?? [],
    mcpPromptDefinitions: mcpPromptDefinitions ?? [],
  }
  if (executions.length > 0)
    admitted.mcpServerExecutions = executions.map((execution) => {
      if (execution.handles === undefined) return execution
      const { argument, list } = execution.handles
      return {
        ...execution,
        handles: list === undefined ? { argument } : { argument, list },
      }
    })
  if (input.visibleDynamicCallables.length > 0)
    admitted.publishedCallables = [...input.visibleDynamicCallables]
  return admitted
}

type SandboxPromptMount = {
  readonly hostPath: string
  readonly targetPath?: string | null
}

type WorkspaceRunRootGrant = {
  readonly hostPath: string
  readonly targetPath?: string | null
  readonly readonly?: boolean
  readonly rootRole?: "primary" | "additional" | "system"
  readonly sourceKind: WorkspaceGrantSourceKind
  readonly sourceId?: string | null
  readonly metadata?: GatewayRecord
}

function workspacePromptMounts(
  roots: ReadonlyArray<WorkspaceRunRootGrant>,
): ReadonlyArray<SandboxPromptMount> {
  return roots.map((root) => ({
    hostPath: root.hostPath,
    targetPath: root.targetPath ?? root.hostPath,
  }))
}

function dedupeWorkspaceRunRootGrants(
  roots: readonly WorkspaceRunRootGrant[],
): readonly WorkspaceRunRootGrant[] {
  const rootsByKey = new Map<string, WorkspaceRunRootGrant>()
  for (const root of roots) {
    const key = [
      root.rootRole ?? "additional",
      root.sourceKind,
      root.hostPath,
      root.targetPath ?? "",
    ].join("\0")
    const existing = rootsByKey.get(key)
    const readonly =
      (existing?.readonly ?? root.readonly ?? false) || Boolean(root.readonly)
    rootsByKey.set(key, {
      ...(existing ?? root),
      readonly,
      metadata: {
        ...existing?.metadata,
        ...root.metadata,
      },
    })
  }
  return Array.from(rootsByKey.values())
}

function folderWorkspaceRunRootGrants(input: {
  readonly links: ReadonlyArray<TaskFolderLink>
  readonly primaryFolderId: string | null
}): ReadonlyArray<WorkspaceRunRootGrant> {
  return input.links.map((link) => ({
    hostPath: link.link,
    targetPath: spaceFolderMountTargetPath(link.folderId),
    rootRole:
      input.primaryFolderId === link.folderId
        ? ("primary" as const)
        : ("additional" as const),
    sourceKind: "folder_workspace" as const,
    sourceId: link.folderId,
    readonly: link.access === "read_only",
    metadata: {
      folderId: link.folderId,
      bindingId: link.bindingId,
    },
  }))
}

function taskExecutionCwd(root: string, taskCwd: string | undefined) {
  if (taskCwd === undefined) return root
  const segments: Array<string> = []
  for (const segment of taskCwd.split(/[/\\]/u)) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") segments.pop()
    else segments.push(segment)
  }
  return segments.length === 0 ? root : `${root}/${segments.join("/")}`
}

export function folderWorkspaceExecutionDirectory(input: {
  readonly taskId: string
  readonly bindingRevision: number
  readonly primaryFolderId: string | null
  readonly links: ReadonlyArray<TaskFolderLink>
  readonly taskCwd?: string | undefined
}) {
  return Effect.gen(function* () {
    const primary = input.links.find(
      (link) => link.folderId === input.primaryFolderId,
    )
    if (primary === undefined) {
      return yield* Effect.fail(
        new Error(
          `Folder workspace Task ${input.taskId} has no active primary Folder.`,
        ),
      )
    }
    const fileSystem = yield* FileSystem.FileSystem
    const startsInCwd =
      input.taskCwd !== undefined &&
      (primary.editCopy !== null || primary.access === "read_only") &&
      (yield* fileSystem
        .stat(taskExecutionCwd(primary.link, input.taskCwd))
        .pipe(
          Effect.map((info) => info.type === "Directory"),
          Effect.orElseSucceed(() => false),
        ))
    const executionDirectory = yield* decodeSandboxFolderExecutionDirectory({
      kind: "folder_workspace",
      taskRef: { kind: "task", taskId: input.taskId },
      bindingRevision: input.bindingRevision,
      primaryFolderId: primary.folderId,
      cwd: startsInCwd
        ? taskExecutionCwd(
            spaceFolderMountTargetPath(primary.folderId),
            input.taskCwd,
          )
        : TASK_FOLDER_TARGET_PATH,
      mounts: input.links.map(onDiskMountOf),
    })
    return {
      executionDirectory,
      roots: folderWorkspaceRunRootGrants({
        links: input.links,
        primaryFolderId: input.primaryFolderId,
      }),
    }
  })
}

function withTemporaryAdditionalMounts<T extends SandboxRunInput>(
  input: T,
  mounts: NonNullable<SandboxRunInput["temporaryAdditionalMounts"]>,
): T {
  if (mounts.length === 0) return input
  const existing = input.temporaryAdditionalMounts ?? []
  const existingKeys = new Set(
    existing.map((mount) => `${mount.hostPath}\0${mount.targetPath ?? ""}`),
  )
  return {
    ...input,
    temporaryAdditionalMounts: [
      ...existing,
      ...mounts.filter(
        (mount) =>
          !existingKeys.has(`${mount.hostPath}\0${mount.targetPath ?? ""}`),
      ),
    ],
  }
}

function stringFromUnknown(value: unknown): string | null {
  return Schema.is(Schema.String)(value) && value.trim() ? value.trim() : null
}

function taskIdFromRunPayload(payload: unknown): string | null {
  const record = Predicate.isObject(payload) ? payload : {}
  return (
    stringFromUnknown(record.taskId) ??
    stringFromUnknown(recordFromUnknown(record.task).taskId) ??
    stringFromUnknown(recordFromUnknown(record.taskRef).taskId)
  )
}

function validateFrozenProcessorExecution(input: {
  readonly processorExecution: SandboxProcessorExecution
  readonly threadPrompt: SandboxRunInput["threadPrompt"] | undefined
}) {
  return Effect.gen(function* () {
    if (
      input.processorExecution.harnessId === undefined &&
      input.threadPrompt?.processorExecutionCommit === undefined &&
      input.threadPrompt?.model === undefined &&
      input.threadPrompt?.processorId === input.processorExecution.processorId
    )
      return null
    const commit = input.threadPrompt?.processorExecutionCommit
    const selected = commit?.decision.selection
    const execution = selected?.execution
    if (
      commit === undefined ||
      selected === undefined ||
      execution === undefined ||
      input.threadPrompt?.processorId !== execution.processorId ||
      input.processorExecution.processorId !== execution.processorId ||
      input.threadPrompt?.model?.providerID !==
        execution.modelRouteRef.accessProviderId ||
      input.threadPrompt?.model?.modelID !== selected.modelId ||
      canonicalJson(input.threadPrompt?.modelRouteRef) !==
        canonicalJson(execution.modelRouteRef)
    )
      return yield* Effect.fail(
        new Error(
          "Sandbox runtime carrier differs from its immutable Processor execution commitment.",
        ),
      )
    return commit
  })
}

function modelProviderMetadataIncludes(
  metadata: ReadonlyArray<SandboxModelProviderMetadata> | undefined,
  model: SandboxModelDescriptor | undefined,
): boolean {
  if (!model) return false
  if (!metadata?.length) return true
  return metadata.some(
    (entry) =>
      entry.providerID === model.providerID && entry.modelID === model.modelID,
  )
}

function supportedModelDescriptor(input: {
  readonly model: SandboxModelDescriptor | undefined
  readonly modelProviderMetadata?: ReadonlyArray<SandboxModelProviderMetadata>
}): SandboxModelDescriptor | undefined {
  return modelProviderMetadataIncludes(input.modelProviderMetadata, input.model)
    ? input.model
    : undefined
}

function sandboxRunModel(input: {
  readonly composition: ReturnType<typeof resolvedSpaceCompositionFromManifest>
  readonly modelProviderMetadata?: ReadonlyArray<SandboxModelProviderMetadata>
  readonly runThreadPrompt?: SandboxRunInput["threadPrompt"]
  readonly space: GatewaySpace
}): SandboxModelDescriptor | undefined {
  return supportedModelDescriptor({
    model: input.runThreadPrompt?.model,
    modelProviderMetadata: input.modelProviderMetadata,
  })
}

/**
 * Builds the host-side execution input for one run.
 *
 * This materializes the effective space composition into tools, services, MCP,
 * model, prompt, mounts, and Processor execution data. It is not durable namespace
 * truth and it is not the runner wire ABI.
 */
function sandboxRunInput(input: {
  readonly plan: GatewayRuntimePlan
  readonly run: OuterMaterializedSpaceProcessorRunInput
  readonly processorExecution: SandboxProcessorExecution
  readonly committed: ProcessorExecutionCommit | null
  readonly composition?: ReturnType<typeof resolvedSpaceCompositionFromManifest>
  readonly mcp?: SandboxMcpRunFields
  readonly modelProviderMetadata?: ReadonlyArray<SandboxModelProviderMetadata>
  readonly promptMounts?: ReadonlyArray<SandboxPromptMount>
  readonly providerExecutions?: SandboxRunInput["providerExecutions"]
  readonly publishedCallables?: SandboxRunInput["publishedCallables"]
  readonly allowedToolIds?: SandboxRunInput["allowedToolIds"]
  readonly evidenceRefs?: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const runThreadPrompt =
      input.run.threadPrompt ?? threadPromptFromPayload(input.run.payload)
    const committed = input.committed
    const composition =
      input.composition ??
      resolvedSpaceCompositionFromManifest(input.run.space.space.manifest)
    const promptParts = sandboxPromptPartsFromPayload({
      payload: input.run.payload,
      prompt: input.run.prompt,
      mounts: input.promptMounts ?? [],
    })
    const transcriptPromptParts = sandboxTranscriptPromptPartsFromPayload({
      payload: input.run.payload,
      prompt: input.run.prompt,
    })
    const model = sandboxRunModel({
      composition,
      modelProviderMetadata: input.modelProviderMetadata,
      runThreadPrompt,
      space: input.run.space,
    })
    if (!model && committed !== null) {
      return yield* Effect.fail(
        new Error(
          `Processor execution "${input.processorExecution.id}" requires a frozen threadPrompt.model.`,
        ),
      )
    }
    const chatJid =
      chatJidFromPayload(input.run.payload) ?? input.run.queued.threadId
    const queuedMessageCreatedAt = Date.parse(input.run.queued.createdAt)
    const threadPromptFields = runThreadPrompt ?? {}
    let prompt: NonNullable<SandboxRunInput["threadPrompt"]> = {
      itemID: input.run.queued.itemId,
    }
    if (Number.isFinite(queuedMessageCreatedAt)) {
      prompt = { ...prompt, createdAt: queuedMessageCreatedAt }
    }
    prompt = {
      ...prompt,
      processorId: input.processorExecution.processorId,
    }
    if (model) {
      prompt = { ...prompt, model }
    }
    prompt = { ...prompt, ...threadPromptFields }

    if (model) {
      prompt = { ...prompt, model }
    }
    const threadPrompt = prompt
    const allowedToolIds = allowedToolIdsForRun({
      discoveredAllowedToolIds: input.allowedToolIds,
      threadPrompt,
    })
    const processorSessionId = input.run.processorSessionId
      ? input.run.processorSessionId
      : yield* canonicalProcessorSessionIdForRun({
          run: input.run,
          processorExecution: input.processorExecution,
        })
    if (!processorSessionId.startsWith("/")) {
      return yield* Effect.fail(
        new Error(
          `Run ${input.run.queued.runId} has a non-canonical processorSessionId.`,
        ),
      )
    }
    const inheritedRunnerInput = input.run.runnerInput
    const evidenceRefs =
      input.evidenceRefs ?? inheritedRunnerInput?.evidenceRefs
    let prepared: SandboxRunInput = {
      runtimeInventoryRevision: input.run.runtimeInventoryRevision,
      runId: input.run.queued.runId,
      threadId: input.run.queued.threadId,
      processorSessionId,
      prompt: input.run.prompt,
      effectiveSkillManifest: input.run.effectiveSkillManifest,
      spaceId: input.run.space.space.id,
      spaceSlug: input.run.space.space.slug,
      chatJid,
      hostHomeDirectory:
        (yield* Config.String("HOME").pipe(Config.withDefault(""))).trim() ||
        os.homedir(),
      ...(input.run.workspaceIsolation === null
        ? { workspaceIsolation: null }
        : {}),
      processorExecution: input.processorExecution,
      threadPrompt,
      ...input.mcp,
    }
    if (inheritedRunnerInput?.taskId) {
      prepared = { ...prepared, taskId: inheritedRunnerInput.taskId }
    }
    if (inheritedRunnerInput?.attemptId) {
      prepared = {
        ...prepared,
        attemptId: inheritedRunnerInput.attemptId,
      }
    }
    if (inheritedRunnerInput?.attemptId) {
      prepared = {
        ...prepared,
        attemptId: inheritedRunnerInput.attemptId,
      }
    }
    if (inheritedRunnerInput?.attemptCreatedAt) {
      prepared = {
        ...prepared,
        attemptCreatedAt: inheritedRunnerInput.attemptCreatedAt,
      }
    }
    if (inheritedRunnerInput?.authorityRefs?.length) {
      prepared = {
        ...prepared,
        authorityRefs: [...inheritedRunnerInput.authorityRefs],
      }
    }
    if (evidenceRefs?.length) {
      prepared = { ...prepared, evidenceRefs: [...evidenceRefs] }
    }
    if (inheritedRunnerInput?.instructionDeliveryArtifact) {
      prepared = {
        ...prepared,
        instructionDeliveryArtifact:
          inheritedRunnerInput.instructionDeliveryArtifact,
      }
    }
    if (promptParts) {
      prepared = { ...prepared, promptParts }
    }
    if (transcriptPromptParts) {
      prepared = { ...prepared, transcriptPromptParts }
    }
    if (allowedToolIds.length > 0 || committed === null) {
      prepared = { ...prepared, allowedToolIds: [...allowedToolIds] }
    }
    if (input.run.activeProcessorToolConfiguration) {
      prepared = {
        ...prepared,
        activeProcessorToolConfiguration:
          input.run.activeProcessorToolConfiguration,
      }
    }
    if (input.run.toolMode) {
      prepared = {
        ...prepared,
        processorToolBoundary: input.run.toolMode,
      }
    }
    if (input.publishedCallables !== undefined) {
      prepared = {
        ...prepared,
        publishedCallables: [...input.publishedCallables],
      }
    }
    if (input.providerExecutions?.length) {
      prepared = {
        ...prepared,
        activeProviders: input.providerExecutions.map(
          (execution) => execution.providerId,
        ),
        providerExecutions: input.providerExecutions,
      }
    }
    if (input.modelProviderMetadata?.length) {
      prepared = {
        ...prepared,
        modelProviderMetadata: [...input.modelProviderMetadata],
      }
    } else {
      if (model) {
        prepared = { ...prepared, modelProviderMetadata: [model] }
      }
    }
    return prepared
  })
}

/**
 * Resolves the product/runtime pieces that must be frozen before execution.
 *
 * The output is still host-side materialization. The shared sandbox service
 * converts it into RunnerSessionInput before crossing the runner boundary.
 */
function prepareTaskWorkspaceMounts(input: {
  readonly taskId: string | null
  readonly roots: ReadonlyArray<WorkspaceRunRootGrant>
  readonly personId: string
  readonly spaceId: string
  readonly threadId: string
  readonly runId: string
}) {
  return Effect.gen(function* () {
    const workspace = yield* WorkspaceAuthorityService
    const resourceRuntime = yield* Effect.serviceOption(
      SpaceFolderRuntimeService,
    )
    const roots: Array<WorkspaceRunRootGrant> = [...input.roots]
    if (input.taskId !== null && Option.isSome(resourceRuntime))
      roots.push({
        hostPath: yield* resourceRuntime.value.taskTemporaryDirectory(
          input.taskId,
        ),
        targetPath: TASK_TEMPORARY_TARGET_PATH,
        rootRole: "system",
        sourceKind: "system_workspace_extra",
        sourceId: input.taskId,
        readonly: false,
      })
    const granted = dedupeWorkspaceRunRootGrants(roots)
    yield* Effect.forEach(
      granted,
      (root) =>
        workspace.grantAccessRoot({
          personId: input.personId,
          spaceId: input.spaceId,
          threadId: input.threadId,
          runId: input.runId,
          scope: "run",
          rootRole: root.rootRole ?? "additional",
          sourceKind: root.sourceKind,
          sourceId: root.sourceId ?? null,
          producerKind: "core",
          producerId: "sandbox_run_input",
          hostPath: root.hostPath,
          ...(root.targetPath ? { targetPath: root.targetPath } : {}),
          accessMode: root.readonly ? "read" : "readwrite",
          restartRequired: false,
          metadata: root.metadata ?? null,
        }),
      { concurrency: "unbounded", discard: true },
    )
    return granted.map(
      (root): SandboxAdditionalMount => ({
        hostPath: root.hostPath,
        targetPath: root.targetPath ?? root.hostPath,
        readonly: root.readonly ?? false,
        source: "external_directory",
      }),
    )
  })
}

type FolderExecutionDirectory = Effect.Success<
  ReturnType<typeof folderWorkspaceExecutionDirectory>
>["executionDirectory"]

type PreparedTaskFolderContext = {
  readonly roots: ReadonlyArray<WorkspaceRunRootGrant>
  readonly confinement: ExecutionConfinementRequirement | null
  readonly executionDirectory: FolderExecutionDirectory | null
}

function scratchDirectory(input: {
  readonly taskId: string
  readonly bindingRevision: number
  readonly taskCwd: string | undefined
}): PreparedTaskFolderContext {
  return {
    roots: [],
    confinement: null,
    executionDirectory: {
      kind: "ephemeral_scratch" as const,
      taskRef: { kind: "task" as const, taskId: input.taskId },
      bindingRevision: input.bindingRevision,
      cwd: taskExecutionCwd("/workspace/data", input.taskCwd),
      mounts: [],
    },
  }
}

function taskFolderDirectory(input: {
  readonly taskId: string
  readonly bindingRevision: number
}) {
  return Effect.gen(function* () {
    const held = yield* (yield* SpaceFolderRuntimeService).taskRunnerFolder(
      input.taskId,
    )
    const prepared: PreparedTaskFolderContext = {
      roots: [],
      confinement: null,
      executionDirectory: yield* decodeSandboxFolderExecutionDirectory({
        kind: "task_folder",
        taskRef: { kind: "task", taskId: input.taskId },
        bindingRevision: input.bindingRevision,
        cwd: TASK_FOLDER_TARGET_PATH,
        taskFolder: held.taskFolder,
        ownFiles: held.ownFiles,
        mounts: [],
      }),
    }
    return prepared
  })
}

function noFolderContext(input: {
  readonly task: Pick<TaskView, "taskId" | "cwd">
  readonly bindingRevision: number
  readonly onDisk: boolean
}) {
  return input.onDisk
    ? taskFolderDirectory({
        taskId: input.task.taskId,
        bindingRevision: input.bindingRevision,
      })
    : Effect.succeed(
        scratchDirectory({
          taskId: input.task.taskId,
          bindingRevision: input.bindingRevision,
          taskCwd: input.task.cwd,
        }),
      )
}

function joinedBoundaries(
  links: ReadonlyArray<{
    readonly boundaryRequirement: ExecutionConfinementRequirement | null
  }>,
) {
  return Effect.gen(function* () {
    let joined: ExecutionConfinementRequirement | null = null
    for (const link of links) {
      if (link.boundaryRequirement === null) continue
      joined = yield* joinExecutionConfinementRequirements(
        joined ?? UNCONSTRAINED_EXECUTION_REQUIREMENT,
        link.boundaryRequirement,
      )
    }
    return joined
  })
}

function onDiskMountOf(link: TaskFolderLink) {
  const mount: Types.Mutable<typeof FolderOnDiskExecutionMountSchema.Type> = {
    placement: "on_disk",
    folderId: link.folderId,
    bindingId: link.bindingId,
    versionRef: link.versionRef,
    access: link.access,
    folderName: link.folderName,
    targetPath: spaceFolderMountTargetPath(link.folderId),
    readView: link.readView,
    sharedReadPaths: link.sharedReadPaths ?? [],
    sharedWritePaths: link.sharedWritePaths,
    taskFolder: link.taskFolder,
  }
  if (link.ownFiles !== undefined) mount.ownFiles = link.ownFiles
  if (link.accountFiles !== null) mount.accountFiles = link.accountFiles
  return mount
}

function workspaceBindingsOf(
  bindings: ReadonlyArray<unknown>,
): Effect.Effect<ReadonlyArray<WorkspaceTaskFolderBinding>, Error> {
  return Effect.forEach(bindings, (binding) =>
    Schema.decodeUnknownEffect(TaskFolderBindingSchema)(binding).pipe(
      Effect.map((decoded) =>
        decoded.kind === "workspace" && decoded.status === "active"
          ? [decoded]
          : [],
      ),
      Effect.mapError((cause) => new Error(cause.message, { cause })),
    ),
  ).pipe(Effect.map((decoded) => decoded.flat()))
}

function taskFolderContext(input: {
  readonly holderTaskId: string
  readonly taskId: string
  readonly bindingRevision: number
  readonly primaryFolderId: string | null
  readonly bindings: ReadonlyArray<WorkspaceTaskFolderBinding>
  readonly taskCwd: string | undefined
  readonly folderViews: PlaceFolderViews
}) {
  return Effect.gen(function* () {
    const taskQueries = yield* TaskQueryService
    const runtime = yield* SpaceFolderRuntimeService
    const owner = yield* taskQueries.getTaskOwnerBinding(input.holderTaskId)
    if (owner === null)
      return yield* Effect.fail(
        new Error(
          `Folder workspace Task ${input.holderTaskId} has no root Task tenancy owner.`,
        ),
      )
    const links = yield* runtime.taskFolderLinks(owner.ownerPrincipal, {
      taskId: input.holderTaskId,
      primaryFolderId: input.primaryFolderId,
      bindings: input.bindings,
      folderViews: input.folderViews,
    })
    const { roots, executionDirectory } =
      yield* folderWorkspaceExecutionDirectory({
        taskId: input.taskId,
        bindingRevision: input.bindingRevision,
        primaryFolderId: input.primaryFolderId,
        links,
        taskCwd: input.taskCwd,
      })
    const prepared: PreparedTaskFolderContext = {
      roots,
      confinement: yield* joinedBoundaries(links),
      executionDirectory,
    }
    return prepared
  })
}

function prepareTaskFolderContext(input: {
  readonly boundTaskId: string | null
  readonly folderAuthoritySnapshot: Effect.Success<
    ReturnType<typeof decodeAttemptFolderAuthoritySnapshot>
  > | null
  readonly taskPlaceBinding: Schema.Schema.Type<typeof TaskPlaceBindingSchema>
  readonly runnerEvidenceRefs: ReadonlyArray<string>
  readonly taskFolders: boolean
  readonly folderViews: PlaceFolderViews
}) {
  const { boundTaskId, folderAuthoritySnapshot, taskPlaceBinding } = input
  const suppliedContextOnly =
    folderAuthoritySnapshot?.schemaVersion ===
      ATTEMPT_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION &&
    folderAuthoritySnapshot.resourceUsage === "none"
  return Effect.gen(function* () {
    if (!boundTaskId) {
      const empty: PreparedTaskFolderContext = {
        roots: [],
        confinement: null,
        executionDirectory: null,
      }
      return empty
    }
    const taskQueries = yield* Effect.serviceOption(TaskQueryService)
    if (Option.isNone(taskQueries)) {
      return yield* Effect.fail(
        new Error("A Task's Folders require the Task query service."),
      )
    }
    const taskOption = yield* taskQueries.value.getTask(boundTaskId)
    if (Option.isNone(taskOption)) {
      return yield* Effect.fail(
        new Error(`Folder workspace Task ${boundTaskId} was not found.`),
      )
    }
    const task = taskOption.value
    const onDisk = taskPlaceBinding.workspaceIsolationOwner === "folder_owned"
    const authorizeFolderProvisionUse = (purpose: "read" | "lease") =>
      Effect.gen(function* () {
        yield* authorizeProvisionUse({
          provisionAuthority: yield* AttemptProvisionAuthority,
          taskId: boundTaskId,
          purpose,
        })
      })
    const parentTaskId = task.place?.parentWorkspace
    if (parentTaskId !== undefined) {
      if (suppliedContextOnly || !input.taskFolders)
        return scratchDirectory({
          taskId: boundTaskId,
          bindingRevision: task.folderBindings.revision,
          taskCwd: task.cwd,
        })
      const parent = yield* taskQueries.value.getTask(parentTaskId)
      if (
        Option.isNone(parent) ||
        parent.value.identity.spaceId !== task.identity.spaceId ||
        parent.value.settlement?.lifecycle === "terminal" ||
        parent.value.folderBindings.primaryFolderId === null
      )
        return yield* Effect.fail(
          new Error(
            `Task ${boundTaskId} runs in the workspace of Task ${parentTaskId} above it, which holds no folder on this computer now.`,
          ),
        )
      const bindingRevision =
        folderAuthoritySnapshot?.bindingRevision ?? task.folderBindings.revision
      if (taskRunsIsolatedOnly(task))
        return yield* noFolderContext({
          task,
          bindingRevision,
          onDisk,
        })
      const readOnly = task.place?.readOnly === true
      const rawParentBindings = yield* workspaceBindingsOf(
        parent.value.folderBindings.bindings,
      )
      const parentBindings = readOnly
        ? rawParentBindings.map((binding) => ({
            ...binding,
            access: "read_only" as const,
          }))
        : rawParentBindings
      if (parentBindings.length > 0) {
        yield* authorizeFolderProvisionUse("read")
        yield* authorizeFolderProvisionUse("lease")
      }
      return parentBindings.length === 0
        ? yield* noFolderContext({
            task,
            bindingRevision,
            onDisk,
          })
        : onDisk
          ? yield* taskFolderContext({
              holderTaskId: parentTaskId,
              taskId: boundTaskId,
              bindingRevision,
              primaryFolderId: parent.value.folderBindings.primaryFolderId,
              bindings: parentBindings,
              taskCwd: task.cwd,
              folderViews: input.folderViews,
            })
          : yield* copiedInContext({
              holderTaskId: parentTaskId,
              taskId: boundTaskId,
              bindingRevision,
              primaryFolderId: parent.value.folderBindings.primaryFolderId,
              workspaceBindings: parentBindings,
              taskPlaceBinding,
              taskCwd: task.cwd,
              readOnly,
            })
    }
    if (
      folderAuthoritySnapshot === null ||
      suppliedContextOnly ||
      !input.taskFolders
    )
      return scratchDirectory({
        taskId: boundTaskId,
        bindingRevision: task.folderBindings.revision,
        taskCwd: task.cwd,
      })
    const frozenAuthority = folderAuthoritySnapshot
    const activeFolderBindings = frozenAuthority.bindingSet.bindings.filter(
      ({ status }) => status === "active",
    )
    if (activeFolderBindings.length > 0) {
      yield* requireFolderProvisionRead({
        folderAuthority: frozenAuthority,
        taskId: boundTaskId,
        attemptId: frozenAuthority.attemptId,
        folders: activeFolderBindings.map(({ registration }) => ({
          folderId: registration.source.folderId,
          folderGeneration: registration.source.folderGeneration,
          folderVersionId: registration.source.folderVersionId,
        })),
        completeFamily: true,
      })
      yield* authorizeFolderProvisionUse("read")
    }
    const workspaceBindings = taskRunsIsolatedOnly(task)
      ? []
      : yield* workspaceBindingsOf(activeFolderBindings)
    if (workspaceBindings.length > 0)
      yield* authorizeFolderProvisionUse("lease")
    return workspaceBindings.length === 0
      ? yield* noFolderContext({
          task,
          bindingRevision: frozenAuthority.bindingRevision,
          onDisk,
        })
      : onDisk
        ? yield* taskFolderContext({
            holderTaskId: boundTaskId,
            taskId: boundTaskId,
            bindingRevision: frozenAuthority.bindingRevision,
            primaryFolderId: frozenAuthority.bindingSet.primaryFolderId,
            bindings: workspaceBindings,
            taskCwd: task.cwd,
            folderViews: input.folderViews,
          })
        : yield* copiedInContext({
            holderTaskId: boundTaskId,
            taskId: boundTaskId,
            bindingRevision: frozenAuthority.bindingRevision,
            primaryFolderId: frozenAuthority.bindingSet.primaryFolderId,
            workspaceBindings,
            taskPlaceBinding,
            taskCwd: task.cwd,
            readOnly: task.place?.readOnly === true,
          })
  })
}

type PlaceCopy = {
  readonly link: TaskFolderLink
  readonly folder: string | null
  readonly writable: string | null
  readonly access: "read_only" | "read_write"
  readonly workspaceId: string
  readonly versionRef: TaskFolderLink["versionRef"]
}

function checkedOutReadOnly(checkout: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    return yield* fileSystem.readLink(checkout).pipe(
      Effect.as(false),
      Effect.catch(() =>
        fileSystem.stat(checkout).pipe(
          Effect.map((info) => info.type === "Directory"),
          Effect.orElseSucceed(() => false),
        ),
      ),
    )
  })
}

function placeCopiesOf(input: {
  readonly taskId: string
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly links: ReadonlyArray<TaskFolderLink>
  readonly readOnly: boolean
  readonly place: Schema.Schema.Type<typeof TaskPlaceBindingSchema>
  readonly checkedOut: "made" | "when_asked"
  readonly holds: PlaceHolds
}) {
  return Effect.gen(function* () {
    const runtime = yield* SpaceFolderRuntimeService
    const heldOr = (folderId: string) => (held: ReadonlyArray<string> | null) =>
      Effect.succeed(held ?? leftOutOf(input.holds, folderId) ?? [])
    const editable =
      !input.readOnly &&
      input.links.some((link) => link.access === "read_write")
    const taskFolder = (yield* runtime.taskFolder(input.taskId)).folder
    const copyOnEdit =
      editable && input.checkedOut === "made"
        ? yield* copyOnEditFor({
            holderTaskId: input.taskId,
            ownerPrincipal: input.ownerPrincipal,
          })
        : undefined
    return yield* Effect.forEach(
      input.links,
      (link) =>
        Effect.gen(function* () {
          const viewed: PlaceCopy = {
            link,
            folder: link.readView,
            writable: null,
            access: "read_only",
            workspaceId: placeViewWorkspaceId({
              taskId: input.taskId,
              folderId: link.folderId,
              versionId: link.versionRef.versionId,
            }),
            versionRef: link.versionRef,
          }
          const fromOrigin = Effect.gen(function* () {
            const given: PlaceCopy = {
              ...viewed,
              folder: yield* runtime.originFolder(
                yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
                  link.folderId,
                ),
              ),
            }
            return given
          })
          if (link.access !== "read_write") {
            if (input.readOnly) return yield* fromOrigin
            if (yield* checkedOutReadOnly(link.link)) return viewed
            if (input.checkedOut !== "made") {
              const notCheckedOut: PlaceCopy = { ...viewed, folder: null }
              return notCheckedOut
            }
            const made = yield* runtime.taskReadOnlyCheckout(
              input.ownerPrincipal,
              {
                taskId: input.taskId,
                folderId: link.folderId,
                target: link.link,
                leftOut: heldOr(link.folderId),
              },
            )
            return { ...viewed, folder: made.path }
          }
          if (!editable)
            return link.editCopy !== null ? viewed : yield* fromOrigin
          if (copyOnEdit === undefined) {
            const asked: PlaceCopy = {
              ...viewed,
              folder: link.editCopy,
              writable: taskFolder,
              access: "read_write",
            }
            return asked
          }
          const made = yield* copyOnEdit.copyFor({
            taskId: input.taskId,
            folderId: link.folderId,
            target: link.link,
            place: input.place,
            leftOut: heldOr(link.folderId),
          })
          const copy = yield* liveCopy({
            taskId: input.taskId,
            folderId: link.folderId,
            attemptId: null,
          })
          const copied: PlaceCopy = {
            link,
            folder: made.editCopy,
            writable: made.editCopy,
            access: "read_write",
            workspaceId: placeCopyWorkspaceId(made.copyId),
            versionRef: copy?.base.version ?? link.versionRef,
          }
          return copied
        }),
      { concurrency: 4 },
    )
  })
}

export type TaskPlaceCopyInput = {
  readonly holderTaskId: string
  readonly folderId: string
  readonly primary: boolean
  readonly access: "read_only" | "read_write"
  readonly folderName: string
  readonly logicalTarget: string
  readonly given: FolderLogicalMaterializationSet
  readonly whole: FolderLogicalMaterializationSet
  readonly leftOut: ReadonlyArray<string>
}

type TaskPlaceDiskCopy = {
  readonly holderTaskId: string
  readonly folderId: TaskFolderLink["folderId"]
  readonly primary: boolean
  readonly access: "read_only" | "read_write"
  readonly folderName: string
  readonly logicalTarget: string
  readonly folder: string | null
  readonly writable: string | null
}

export function taskPlaceDiskCopies(input: {
  readonly taskId: string
  readonly place: Schema.Schema.Type<typeof TaskPlaceBindingSchema>
  readonly checkedOut: "made" | "when_asked"
  readonly holds?: PlaceHolds
}) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const task = Option.getOrUndefined(yield* queries.getTask(input.taskId))
    if (task === undefined) return []
    const parentWorkspace = task.place?.parentWorkspace
    if (
      input.checkedOut === "when_asked" &&
      parentWorkspace === undefined &&
      task.place?.with !== undefined &&
      programLanguageOf(task.executor) === "code_mode"
    )
      return []
    const holderTaskId = parentWorkspace ?? task.taskId
    const holder =
      holderTaskId === task.taskId
        ? task
        : Option.getOrUndefined(yield* queries.getTask(holderTaskId))
    const primaryFolderId = holder?.folderBindings.primaryFolderId
    if (
      holder === undefined ||
      primaryFolderId === null ||
      primaryFolderId === undefined ||
      holder.settlement?.lifecycle === "terminal"
    )
      return []
    const holds = input.holds ?? "all"
    const bindings = (yield* workspaceBindingsOf(
      holder.folderBindings.bindings,
    )).filter((binding) => leftOutOf(holds, binding.folderId) !== null)
    if (bindings.length === 0) return []
    const owner = yield* queries.getTaskOwnerBinding(holderTaskId)
    if (owner === null) return []
    const runtime = yield* SpaceFolderRuntimeService
    const links = yield* runtime.taskFolderLinks(owner.ownerPrincipal, {
      taskId: holderTaskId,
      primaryFolderId,
      bindings,
      copiedIn: true,
    })
    const copies = yield* placeCopiesOf({
      taskId: holderTaskId,
      ownerPrincipal: owner.ownerPrincipal,
      links,
      readOnly: task.place?.readOnly === true,
      place: { ...input.place, taskId: holderTaskId },
      checkedOut: input.checkedOut,
      holds,
    })
    return copies.map(
      (copy): TaskPlaceDiskCopy => ({
        holderTaskId,
        folderId: copy.link.folderId,
        primary: copy.link.folderId === primaryFolderId,
        access: copy.access,
        folderName: copy.link.folderName,
        logicalTarget: spaceFolderMountTargetPath(copy.link.folderId),
        folder: copy.folder,
        writable: copy.writable,
      }),
    )
  })
}

export function taskPlaceCopyInputs(input: {
  readonly taskId: string
  readonly place: Schema.Schema.Type<typeof TaskPlaceBindingSchema>
  readonly holds: PlaceHolds
}) {
  return Effect.gen(function* () {
    const runtime = yield* SpaceFolderRuntimeService
    const copies = yield* taskPlaceDiskCopies({
      taskId: input.taskId,
      place: input.place,
      checkedOut: "made",
      holds: input.holds,
    })
    return yield* Effect.forEach(
      copies,
      (copy) =>
        Effect.gen(function* () {
          const whole = yield* runtime.copyIntoPlace({
            taskId: copy.holderTaskId,
            folderId: copy.folderId,
            folder: copy.folder,
            logicalTarget: copy.logicalTarget,
            ownCopy: copy.access === "read_write",
          })
          const leftOut = leftOutOf(input.holds, copy.folderId) ?? []
          const placed: TaskPlaceCopyInput = {
            holderTaskId: copy.holderTaskId,
            folderId: copy.folderId,
            primary: copy.primary,
            access: copy.access,
            folderName: copy.folderName,
            logicalTarget: copy.logicalTarget,
            given: yield* withoutFolders(whole, leftOut),
            whole,
            leftOut,
          }
          return placed
        }),
      { concurrency: 4 },
    )
  })
}

export function taskCopyRescan(input: {
  readonly holderTaskId: string
  readonly folders: Pick<SpaceFolderRuntimeServiceApi, "taskCopyListing">
}): TaskCopyRescan {
  return (folderIds) =>
    Effect.forEach(
      folderIds,
      (folderId) =>
        Schema.decodeUnknownEffect(SpaceFolderIdSchema)(folderId).pipe(
          Effect.flatMap((decoded) =>
            input.folders.taskCopyListing({
              taskId: input.holderTaskId,
              folderId: decoded,
              logicalTarget: spaceFolderMountTargetPath(decoded),
            }),
          ),
          Effect.map((pages) =>
            pages === null
              ? []
              : [{ folderId, listing: placeCopyListing(pages) }],
          ),
        ),
      { concurrency: 4 },
    ).pipe(
      Effect.map((found) => found.flat()),
      Effect.mapError((cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
      ),
    )
}

function copiedInContext(input: {
  readonly holderTaskId: string
  readonly taskId: string
  readonly bindingRevision: number
  readonly primaryFolderId: string | null
  readonly workspaceBindings: ReadonlyArray<WorkspaceTaskFolderBinding>
  readonly taskPlaceBinding: Schema.Schema.Type<typeof TaskPlaceBindingSchema>
  readonly taskCwd: string | undefined
  readonly readOnly: boolean
}) {
  return Effect.gen(function* () {
    const runtime = yield* SpaceFolderRuntimeService
    const owner = yield* (yield* TaskQueryService).getTaskOwnerBinding(
      input.holderTaskId,
    )
    if (owner === null)
      return yield* Effect.fail(
        new Error(
          `Folder workspace Task ${input.holderTaskId} has no root Task tenancy owner.`,
        ),
      )
    const links = yield* runtime.taskFolderLinks(owner.ownerPrincipal, {
      taskId: input.holderTaskId,
      primaryFolderId: input.primaryFolderId,
      bindings: input.workspaceBindings,
      copiedIn: true,
    })
    const primary = links.find(
      (link) => link.folderId === input.primaryFolderId,
    )
    if (primary === undefined)
      return yield* Effect.fail(
        new Error(
          `Folder workspace Task ${input.holderTaskId} has no primary Folder copied into its place.`,
        ),
      )
    const copies = yield* placeCopiesOf({
      taskId: input.holderTaskId,
      ownerPrincipal: owner.ownerPrincipal,
      links,
      readOnly: input.readOnly,
      place: input.taskPlaceBinding,
      checkedOut: "when_asked",
      holds: "all",
    })
    const mounts = yield* Effect.forEach(
      copies,
      (copy) =>
        Effect.gen(function* () {
          const targetPath = spaceFolderMountTargetPath(copy.link.folderId)
          const logicalInputs = yield* runtime.copyIntoPlace({
            taskId: input.holderTaskId,
            folderId: copy.link.folderId,
            folder: copy.folder,
            logicalTarget: targetPath,
            ownCopy: copy.access === "read_write",
          })
          return {
            placement: "copied_in" as const,
            folderId: copy.link.folderId,
            bindingId: copy.link.bindingId,
            workspaceId: copy.workspaceId,
            workspaceGeneration: 1,
            versionRef: copy.versionRef,
            materializationReceiptId: `receipt:place-copy:${copy.workspaceId}`,
            custodyId: `custody:${copy.link.folderId}`,
            materializationBaseKey: copy.workspaceId,
            preparedCacheMounts: [],
            taskPlaceBinding: input.taskPlaceBinding,
            isolation: {
              owner: "place_owned" as const,
              logicalInputs,
              preparedCacheInputs: [],
              logicalSettlement: null,
            },
            targetPath,
            access: copy.access,
            folderName: copy.link.folderName,
          }
        }),
      { concurrency: 4 },
    )
    const prepared: PreparedTaskFolderContext = {
      roots: [],
      confinement: yield* joinedBoundaries(links),
      executionDirectory: yield* decodeSandboxFolderExecutionDirectory({
        kind: "folder_workspace",
        taskRef: { kind: "task", taskId: input.taskId },
        bindingRevision: input.bindingRevision,
        primaryFolderId: primary.folderId,
        cwd: taskExecutionCwd(
          spaceFolderMountTargetPath(primary.folderId),
          input.taskCwd,
        ),
        mounts,
      }),
    }
    return prepared
  })
}

export function prepareSandboxRunInput(input: {
  readonly plan: GatewayRuntimePlan
  readonly run: OuterMaterializedSpaceProcessorRunInput
  readonly processorExecution: SandboxProcessorExecution
  readonly mcp?: SandboxMcpRunFields
  readonly modelProviderMetadata?: ReadonlyArray<SandboxModelProviderMetadata>
  readonly pluginRuntimeSources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly providerExecutions?: SandboxRunInput["providerExecutions"]
  readonly spaceBindings?: ReadonlyArray<SpaceBindingRecord>
  readonly taskFolders: boolean
  readonly folderViews: PlaceFolderViews
}) {
  return Effect.gen(function* () {
    const processorExecution = yield* validateFrozenProcessorExecution({
      processorExecution: input.processorExecution,
      threadPrompt:
        input.run.threadPrompt ?? threadPromptFromPayload(input.run.payload),
    })
    if (!input.run.effectiveSkillManifest) {
      return yield* Effect.fail(
        new Error(
          `Processor run ${input.run.queued.runId} has no committed effective skill manifest.`,
        ),
      )
    }
    const effectiveSkillManifest = yield* validateEffectiveSkillManifest(
      input.run.effectiveSkillManifest,
    )
    const manifestComposition = resolvedSpaceCompositionFromManifest(
      input.run.space.space.manifest,
    )
    const pinnedComposition = compositionWithPinnedProviders({
      composition: manifestComposition,
      plan: input.plan,
      pluginIds: input.pluginRuntimeSources.map((source) => source.pluginId),
    })
    const baseComposition = compositionWithSelectedExecutionSurfaceBinding({
      composition: pinnedComposition,
      plan: input.plan,
      ...(input.run.executionSurfaceId
        ? { requestedExecutionSurfaceId: input.run.executionSurfaceId }
        : {}),
      spaceBindings: input.spaceBindings,
      spaceId: input.run.space.space.id,
    })
    const composition = baseComposition
    const dynamicCallables = input.mcp?.publishedCallables ?? []
    const payloadTaskId = taskIdFromRunPayload(input.run.payload)
    const boundTaskId =
      input.run.attemptExecution?.taskRef.taskId ?? payloadTaskId
    const folderAuthoritySnapshot = input.run.attemptExecution
      ? yield* decodeAttemptFolderAuthoritySnapshot(
          recordFromUnknown(input.run.payload).folderAuthoritySnapshot,
        )
      : null
    const taskPlaceBinding = yield* Schema.decodeUnknownEffect(
      TaskPlaceBindingSchema,
      { onExcessProperty: "error" },
    )(recordFromUnknown(input.run.payload).taskPlaceBinding)
    if (
      folderAuthoritySnapshot &&
      (folderAuthoritySnapshot.taskId !== boundTaskId ||
        folderAuthoritySnapshot.attemptId !==
          input.run.attemptExecution?.attemptRef.attemptId ||
        folderAuthoritySnapshot.attemptId !==
          input.run.attemptExecution?.attemptRef.attemptId)
    ) {
      return yield* Effect.fail(
        new Error(
          "The sandbox Folder authority snapshot does not match the immutable Task/Attempt address.",
        ),
      )
    }
    if (
      folderAuthoritySnapshot?.schemaVersion ===
        ATTEMPT_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION &&
      folderAuthoritySnapshot.workspacePlans.length > 0 &&
      canonicalJson(folderAuthoritySnapshot.taskPlaceBinding) !==
        canonicalJson(taskPlaceBinding)
    )
      return yield* Effect.fail(
        new Error(
          "The private Folder workspace plan belongs to another admitted place generation.",
        ),
      )
    const runnerEvidenceRefs =
      input.run.runnerEvidenceRefs ?? input.run.runnerInput?.evidenceRefs ?? []
    if (
      effectiveSkillManifest.entries.length > 0 &&
      input.run.attemptExecution
    ) {
      if (!boundTaskId) {
        return yield* Effect.fail(
          new Error(
            "Prepared Skill projection requires exact runner Task, Invocation, Attempt, and Evidence authority.",
          ),
        )
      }
      yield* authorizeProvisionUse({
        provisionAuthority: yield* AttemptProvisionAuthority,
        taskId: boundTaskId,
        purpose: "read",
      })
    }
    const suppliedContextOnly =
      folderAuthoritySnapshot?.schemaVersion ===
        ATTEMPT_RESOURCE_AUTHORITY_SNAPSHOT_SCHEMA_VERSION &&
      folderAuthoritySnapshot.resourceUsage === "none"
    if (
      suppliedContextOnly &&
      (input.run.workspaceIsolation !== null || input.run.toolMode !== "none")
    )
      return yield* Effect.fail(
        new Error(
          "A no-Folder-use Attempt requires an explicit no-workspace and no-tools request.",
        ),
      )
    const executionSurfaceId =
      processorExecution === null
        ? (input.run.executionSurfaceId ?? null)
        : (processorExecution.modelToolExposure?.surfaceId ?? null)
    const folderWorkspaceContext = yield* prepareTaskFolderContext({
      boundTaskId,
      folderAuthoritySnapshot,
      taskPlaceBinding,
      runnerEvidenceRefs,
      taskFolders: input.taskFolders,
      folderViews: input.folderViews,
    })
    const folderBindingRequiredToolKeys = new Set(
      (input.mcp?.mcpToolDefinitions ?? []).flatMap((tool) =>
        tool.folderBindingRequired ? [`${tool.serverId}\0${tool.name}`] : [],
      ),
    )
    const folderScopedDynamicCallables = dynamicCallables.flatMap(
      (callable) => {
        const publisher = callable.provenance.publisher
        if (publisher.kind !== "dynamic_source") return [callable]
        return folderBindingRequiredToolKeys.has(
          `${publisher.sourceId}\0${callable.name}`,
        )
          ? []
          : [callable]
      },
    )
    const toolsDisabled = input.run.toolMode === "none"
    const committedPublishedCallables = toolsDisabled
      ? []
      : input.run.committedPublishedCallables
    if (committedPublishedCallables === undefined)
      return yield* Effect.fail(
        new Error(
          "Sandbox preparation requires its committed published-callable roster.",
        ),
      )
    const admittedCallableAddresses = new Set(
      committedPublishedCallables.map((callable) => callable.address),
    )
    const visibleDynamicCallables = toolsDisabled
      ? []
      : folderScopedDynamicCallables.filter((callable) =>
          admittedCallableAddresses.has(callable.address),
        )
    const mcp = toolsDisabled
      ? undefined
      : filterMcpRunFieldsForAdmission({
          mcp: input.mcp,
          visibleDynamicCallables,
          pluginRuntimeSources: input.pluginRuntimeSources,
        })
    const pluginRuntimeSources = input.pluginRuntimeSources
    const providerExecutions = input.providerExecutions
      ? input.providerExecutions
      : yield* resolveSpaceProviderExecutions({
          personId: input.run.personId,
          composition,
          ...(input.spaceBindings
            ? { spaceBindings: input.spaceBindings }
            : {}),
          pluginRuntimeSources,
          spaceId: input.run.space.space.id,
        })
    const { mcp: _inputMcp, ...inputWithoutMcp } = input
    const transportedEvidenceRefs = [...new Set(runnerEvidenceRefs)]
    const baseRunInput = yield* sandboxRunInput({
      ...inputWithoutMcp,
      committed: processorExecution,
      run: input.run,
      evidenceRefs: transportedEvidenceRefs,
      ...(mcp ? { mcp } : {}),
      composition,
      promptMounts: workspacePromptMounts(folderWorkspaceContext.roots),
      providerExecutions,
      publishedCallables: [...committedPublishedCallables],
    })
    const runScopedRunInput = {
      ...baseRunInput,
      effectiveSkillManifest,
      runScopedSkills: runScopedSkillsOf(effectiveSkillManifest),
    }
    const runInputWithRunScopedSkills = runScopedRunInput
    const preparedSurface = yield* prepareSandboxRunInputPhase(
      "executionSurface.prepare",
      executionSurfaceId === null
        ? Effect.succeed(undefined)
        : prepareOuterExecutionSurface({
            personId: input.run.personId,
            surfaceId: executionSurfaceId,
            spaceId: input.run.space.space.id,
            spaceSlug: input.run.space.space.slug,
            runId: input.run.queued.runId,
            threadId: input.run.queued.threadId,
            chatJid: runScopedRunInput.chatJid,
            pluginRuntimeSources,
          }),
    )
    const surfaceQueries = yield* Effect.serviceOption(TaskQueryService)
    const surfaceTask =
      preparedSurface === undefined ||
      boundTaskId === null ||
      boundTaskId === undefined ||
      Option.isNone(surfaceQueries)
        ? Option.none()
        : yield* surfaceQueries.value
            .getTask(boundTaskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
    const taskSurface = Option.isSome(surfaceTask)
      ? prewarmRunLimit(
          surfaceTask.value,
          receiverRunLimit(surfaceTask.value, preparedSurface),
        )
      : preparedSurface
    const settings = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ programBudget: Schema.optionalKey(Schema.Unknown) }),
    )(input.run.space.space.manifest.settings ?? {})
    const budget =
      settings.programBudget === undefined
        ? undefined
        : yield* Schema.decodeUnknownEffect(ToolProgramBudget, {
            onExcessProperty: "error",
          })(settings.programBudget).pipe(
            Effect.mapError(
              () =>
                new Error(
                  "Invalid Space settings.programBudget. Set maxToolCalls or timeoutMs.",
                ),
            ),
          )
    const executionSurfaceExecution =
      taskSurface && budget
        ? {
            ...taskSurface,
            runnerConfig: {
              ...taskSurface.runnerConfig,
              programBudget: { ...budget },
            },
          }
        : taskSurface
    yield* validateCommittedExecutionSurface({
      commitment: processorExecution?.modelToolExposure,
      execution: executionSurfaceExecution,
    })
    const runInput = executionSurfaceExecution
      ? { ...runInputWithRunScopedSkills, executionSurfaceExecution }
      : runInputWithRunScopedSkills
    const runInputWithFolderDirectory =
      folderWorkspaceContext.executionDirectory === null
        ? runInput
        : {
            ...runInput,
            folderExecutionDirectory: folderWorkspaceContext.executionDirectory,
          }
    const workspaceRunRoots = dedupeWorkspaceRunRootGrants([
      ...folderWorkspaceContext.roots,
    ])
    const materializedMounts = yield* prepareTaskWorkspaceMounts({
      taskId: boundTaskId ?? null,
      roots: workspaceRunRoots,
      personId: input.run.personId,
      spaceId: input.run.space.space.id,
      threadId: input.run.queued.threadId,
      runId: input.run.queued.runId,
    })
    const prepared = withTemporaryAdditionalMounts(
      runInputWithFolderDirectory,
      materializedMounts,
    )
    return prepared
  })
}
