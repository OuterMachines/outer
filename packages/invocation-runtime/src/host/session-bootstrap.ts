import { OUTER_MCP_GENERATED_CALL_PREFIX } from "@outer/processor/executor"
import {
  commandSandboxWritableRoots,
  harnessApprovalOf,
  harnessFolderViews,
  programFolderViews,
  taskTemporaryEnvironment,
} from "@outer/invocation-runtime/host/native-harness-runtime"
import { ProgramForeground } from "#runner-host/program-foreground"
import { executionTaskFolderOf } from "@outer/gate/contracts/space-folders"
import { attemptApiEnvironmentOf } from "@outer/invocation-runtime/host/harness-runtime-packs"
import {
  makeProgramPlaceHost,
  type ProgramShells,
  programShellEnvironment,
} from "@outer/invocation-runtime/host/program-place"
import { executionSurfaceToolDispatchCallId } from "@outer/invocation-runtime/host/tool-dispatch-call-id"
/* oxlint-disable typescript-eslint/no-unsafe-type-assertion, outer-anti-slop/require-safety-comment-for-type-assertion -- SAFETY: this host-owned bootstrap is the decoding and composition boundary between prepared plugin modules, runner protocol values, and their concrete injected service contracts. */
import { makeExecutionSurfaceHostControl } from "@outer/invocation-runtime/host/execution-surface-host-control"
import {
  type HostServedLocalEndpoints,
  makeModelTransportEndpointScope,
  relayedHostEndpoint,
} from "@outer/invocation-runtime/host/model-transport-endpoint"
import {
  type AttemptLlmHost,
  createAttemptLlmHost,
  type LlmHarness,
  llmHostUnavailable,
} from "@outer/invocation-runtime/host/llm-host"
import { loadExecutor } from "#runner-host/executor-resolution"
import { type RunnerModel } from "@outer/invocation-runtime-protocol"
import {
  OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION,
  type ProcessorToolInvocationContext,
  type RuntimeToolBridge,
  type RuntimeToolContext,
} from "@outer/processor"
import {
  ATTEMPT_RUNTIME_LEASE_EPOCH,
  type ToolProgramRuntimeLease,
} from "@outer/services/execution-surface"
import {
  buildToolExecutionCatalog,
  type ExecutionSurfaceBootstrapInput,
  type LlmHost,
  type ProgramPlaceHost,
  type ToolDispatchInvocation,
  type ToolDispatchSource,
} from "@outer/services/execution-surface/runtime"
import {
  RunnerHostCallableInvokePayloadSchema,
  type RunnerPermissionAuthorizePayload,
  RunnerPermissionAuthorizePayloadSchema,
  RunnerServiceOperationPayloadSchema,
} from "@outer/services/sandbox/runner"
import {
  commandEnvironmentExports,
  execServerCommandLauncherOf,
} from "@outer/services/sandbox"
import { BunPath } from "@effect/platform-bun"
import {
  Effect,
  Context as EffectContext,
  FileSystem,
  Layer,
  Schema,
} from "effect"
import { type Path as EffectPath, Path } from "effect/Path"
import {
  bootstrapExecutionSurface,
  rosterToolExposures,
  loadExecutionSurfaceDefinitionFromEntryPath,
  normalizeExecutionSurfaceToolInventory,
} from "../execution-surfaces/runtime.js"
import {
  type RunnerChannelApi,
  RunnerChannelService,
} from "../runner-channel.js"
import {
  createServiceRuntime,
  RunnerProviderRuntimeService,
} from "../services/runtime.js"
import type { ServiceDirectories } from "../services/types/index.js"
import {
  type RunnerHostBridgeApi,
  RunnerHostBridgeService,
} from "../tools/host-bridge.js"
import {
  type RunnerMcpProxyApi,
  RunnerMcpProxyService,
} from "../tools/mcp-proxy.js"
import {
  RunnerPermissionService,
  wrapToolWithPermissions,
} from "../tools/permission.js"
import { createHostServiceToolPackageTools } from "../tools/service-tools.js"
import type { SandboxRunInput, SandboxStreamEvent } from "../types/index.js"
import { accountCall, ProgramAccountDenied } from "#runner-host/program-account"
import { createToolDispatchHost } from "./execution-surface-tool-dispatch-host.js"
import { turnResourceController } from "./invocation-resource-controller.js"
import {
  createAttemptModelRegistry,
  type AttemptModelRegistry,
  type AttemptModelTransportHost,
} from "./invocation-session.js"
import { createRunnerDirectories } from "./runner-directories.js"
import {
  makeToolFileStore,
  type ToolFileStore,
} from "@outer/invocation-runtime/host/tool-files"
import {
  adaptEnabledToolsForSession,
  applyToolConfiguration,
  buildBoundedHostToolInventory,
  normalizeToolInventoryForModel,
} from "./tool-runtime.js"
import {
  applyModelProviderMetadata,
  normalizeThreadPromptContext,
  resolveThreadPromptModel,
} from "./thread-prompt.js"
import { createToolCallStream } from "./tool-call-stream.js"
import { makeLlmHarnesses } from "@outer/invocation-runtime/host/llm-harnesses"
import type { HostSessionState } from "./types.js"
import * as BunServices from "@outer/utils/bun-services"

interface HostSessionBootstrapDependencies {
  createServiceRuntime: typeof createServiceRuntime
  wrapToolWithPermissions: typeof wrapToolWithPermissions
  createMcpProxyTools: RunnerMcpProxyApi["createTools"]
  learnUnknownMcpTools: RunnerMcpProxyApi["learnUnknownTools"]
  modelTransport: AttemptModelTransportHost
  hostServedLocalEndpoints: HostServedLocalEndpoints
  hostBridge: RunnerHostBridgeApi
  cancellationSignal: () => AbortSignal
  cancellationReason: () => string | undefined
  observeToolProgramLifecycle?: RunnerChannelApi["emitToolProgramLifecycle"]
  lookupToolProgramLifecycle?: (
    request: Parameters<
      NonNullable<
        ExecutionSurfaceBootstrapInput["toolProgramLifecycleLookupHost"]
      >["lookup"]
    >[0],
  ) => ReturnType<
    NonNullable<
      ExecutionSurfaceBootstrapInput["toolProgramLifecycleLookupHost"]
    >["lookup"]
  >
}

function processorToolMountedPaths(
  input: Pick<
    SandboxRunInput,
    "externalMounts" | "mountedPaths" | "temporaryAdditionalMounts"
  >,
): NonNullable<RuntimeToolContext["mountedPaths"]> {
  const mountedPaths = new Map<
    string,
    NonNullable<RuntimeToolContext["mountedPaths"]>[number]
  >()
  const add = (
    mount: NonNullable<RuntimeToolContext["mountedPaths"]>[number],
  ) => {
    const key = `${mount.hostPath}\0${mount.targetPath}`
    const existing = mountedPaths.get(key)
    mountedPaths.set(key, {
      ...(existing ?? mount),
      readonly: (existing?.readonly ?? mount.readonly) || mount.readonly,
    })
  }
  for (const mount of input.mountedPaths ?? []) add(mount)
  for (const mount of input.externalMounts ?? [])
    add({ ...mount, source: mount.source ?? "external_mount" })
  for (const mount of input.temporaryAdditionalMounts ?? [])
    add({
      hostPath: mount.hostPath,
      targetPath: mount.targetPath ?? mount.hostPath,
      readonly: mount.readonly ?? false,
      source: mount.source ?? "temporary_mount",
    })
  return [...mountedPaths.values()]
}

export interface RunnerHostSessionBootstrapApi {
  readonly bootstrap: (input: {
    workspaceTools?: HostSessionState["rawToolInventory"]
    sandboxInput: SandboxRunInput
    sessionId: string
    modelRequired: boolean
    emitStreamEvent: (event: SandboxStreamEvent) => void
    log: (message: string) => void
  }) => Effect.Effect<HostSessionState>
  readonly turnLlmHost: (
    state: HostSessionState,
    attempt: () => LlmHarness | undefined,
  ) => AttemptLlmHost
  readonly hostBridge: RunnerHostBridgeApi
  readonly modelTransport: AttemptModelTransportHost
}

export class RunnerHostSessionBootstrapService extends EffectContext.Service<
  RunnerHostSessionBootstrapService,
  RunnerHostSessionBootstrapApi
>()("@outer/invocation-runtime/RunnerHostSessionBootstrapService") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const providerRuntime = yield* RunnerProviderRuntimeService
      const permission = yield* RunnerPermissionService
      const mcpProxy = yield* RunnerMcpProxyService
      const runnerChannel = yield* RunnerChannelService
      const hostBridge = yield* RunnerHostBridgeService
      const modelTransport: AttemptModelTransportHost = {
        open: (transportInput, onEvent, options) =>
          runnerChannel.callHost(
            "host.model_transport.open",
            transportInput,
            options?.signal
              ? { onStreamEvent: onEvent, signal: options.signal }
              : { onStreamEvent: onEvent },
          ),
        send: (transportInput) =>
          runnerChannel.callHost("host.model_transport.send", {
            protocolVersion: OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION,
            ...transportInput,
          }),
        halfClose: (streamId) =>
          runnerChannel.callHost("host.model_transport.half_close", {
            protocolVersion: OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION,
            streamId,
          }),
        close: (transportInput) =>
          runnerChannel.callHost("host.model_transport.close", {
            protocolVersion: OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION,
            ...transportInput,
          }),
      }
      const deps: HostSessionBootstrapDependencies = {
        createServiceRuntime: (input) =>
          Effect.runPromise(providerRuntime.create(input)),
        wrapToolWithPermissions: permission.wrapTool,
        createMcpProxyTools: mcpProxy.createTools,
        learnUnknownMcpTools: mcpProxy.learnUnknownTools,
        modelTransport,
        hostServedLocalEndpoints: (handle) =>
          relayedHostEndpoint({
            handle,
            serve: () => runnerChannel.callHost("host.hook_endpoint.serve", {}),
            take: (endpointId, signal) =>
              runnerChannel.callHost(
                "host.hook_endpoint.take",
                { endpointId },
                { signal },
              ),
            readBody: (piece) =>
              runnerChannel.callHost("host.hook_endpoint.read_body", piece),
            answer: (answer) =>
              runnerChannel.callHost("host.hook_endpoint.answer", answer),
            answerBody: (piece) =>
              runnerChannel.callHost("host.hook_endpoint.answer_body", piece),
            close: (endpointId) =>
              runnerChannel.callHost("host.hook_endpoint.close", {
                endpointId,
              }),
          }),
        hostBridge,
        cancellationSignal: runnerChannel.cancellationSignal,
        cancellationReason: runnerChannel.cancellationReason,
        observeToolProgramLifecycle: runnerChannel.emitToolProgramLifecycle,
        lookupToolProgramLifecycle: (request) =>
          runnerChannel.callHost("host.tool_program.lifecycle.lookup", request),
      }

      return RunnerHostSessionBootstrapService.of({
        bootstrap: (input) =>
          Effect.promise(() => bootstrapExecutorSession(deps, input)),
        turnLlmHost: (state, attempt) => turnLlmHost(deps, state, attempt),
        hostBridge,
        modelTransport,
      })
    }),
  )
}

const RuntimeToolPayloadSchema = Schema.Record(Schema.String, Schema.Unknown)

type RuntimeToolPayload = Parameters<
  NonNullable<RuntimeToolBridge["sendServiceOperationAndWait"]>
>[0]
const isString = Schema.is(Schema.String)
const isNumber = Schema.is(Schema.Number)
const isStringArray = Schema.is(Schema.Array(Schema.String))
const isRuntimeToolPayload = Schema.is(RuntimeToolPayloadSchema)

function runBootstrapPath<A>(body: (path: EffectPath) => A): A {
  return Effect.runSync(
    Effect.gen(function* () {
      const path = yield* Path
      return body(path)
    }).pipe(Effect.provide(BunPath.layer)),
  )
}

function canonicalToolDispatchSource(input: {
  execution: SandboxRunInput["executionSurfaceExecution"] | undefined
  invocation: ToolDispatchInvocation
}): ToolDispatchSource | undefined {
  if (!input.execution) return undefined
  const untrustedSource = input.invocation.source
  let source: ToolDispatchSource = {
    kind: untrustedSource?.kind || "tool_program",
    surfaceId: input.execution.surfaceId,
  }
  if (input.invocation.parentToolCallId)
    source = {
      ...source,
      controllerToolCallId: input.invocation.parentToolCallId,
    }
  if (untrustedSource?.programExecutionId)
    source = {
      ...source,
      programExecutionId: untrustedSource.programExecutionId,
    }
  if (untrustedSource?.runtimeDispatchId)
    source = { ...source, runtimeDispatchId: untrustedSource.runtimeDispatchId }
  if (untrustedSource?.metadata)
    source = { ...source, metadata: untrustedSource.metadata }
  return source
}

function chooseModel(
  modelRegistry: AttemptModelRegistry,
  sandboxInput: SandboxRunInput,
  required: boolean,
): RunnerModel | undefined {
  const fromPrompt = resolveThreadPromptModel({
    modelRegistry,
    threadPrompt: normalizeThreadPromptContext(sandboxInput.threadPrompt),
  })
  if (fromPrompt) return fromPrompt
  const available = modelRegistry.getAvailable()
  const last = available[available.length - 1]
  if (last === undefined && required)
    throw new Error(
      "No invocation model was found. The runner input must include threadPrompt.model or modelProviderMetadata.",
    )
  return last
}

function dispatchHostFor(input: {
  readonly placeHost: ProgramPlaceHost
  readonly inventory: HostSessionState["rawToolInventory"]
  readonly adapt: Parameters<typeof adaptEnabledToolsForSession>[1]
  readonly execution: SandboxRunInput["executionSurfaceExecution"]
  readonly getStream?: Parameters<typeof createToolDispatchHost>[0]["getStream"]
  readonly toolFiles: ToolFileStore
}) {
  return createToolDispatchHost({
    toolFiles: input.toolFiles,
    catalog: buildToolExecutionCatalog(
      normalizeExecutionSurfaceToolInventory(input.inventory),
    ).map((entry) => {
      const adapt = (toolCallHook: typeof input.adapt.toolCallHook) =>
        adaptEnabledToolsForSession(
          [
            {
              tool: entry.tool,
              descriptor: entry.descriptor,
              policyEnabled: true,
            },
          ],
          { ...input.adapt, toolCallHook },
        )[0]
      const ordinary = adapt(input.adapt.toolCallHook)
      return {
        path: entry.path,
        descriptor: entry.descriptor,
        workspaceRead:
          entry.program?.workspace === true && entry.program.method === "read",
        invoke: async ({ args, toolCallId, signal, source }) => {
          if (entry.program?.workspace) {
            if (
              source?.kind !== "tool_program" ||
              source.metadata?.accountAlias !== undefined ||
              !source.controllerToolCallId ||
              !signal
            )
              throw new Error("Workspace tools require an active program.")
            return entry.tool.execute(args, {
              toolCallId,
              parentToolCallId: source.controllerToolCallId,
              abort: signal,
            })
          }
          const selection =
            source?.metadata?.accountAlias !== undefined
              ? accountCall({
                  entry,
                  args,
                  callId: toolCallId,
                  source,
                  placeHost: input.placeHost,
                  signal,
                  hook: input.adapt.toolCallHook,
                })
              : undefined
          const adapted = selection ? adapt(selection.hook) : ordinary
          if (!adapted?.execute)
            throw new Error(`Tool ${entry.path} is not executable.`)
          const answer = await adapted.execute(
            toolCallId,
            args,
            signal,
            undefined,
            undefined as never,
          )
          if (selection && !selection.confirmed())
            throw new ProgramAccountDenied()
          return answer
        },
      }
    }),
    createToolCallId: ({ invocation, childIndex }) =>
      executionSurfaceToolDispatchCallId({
        source: canonicalToolDispatchSource({
          execution: input.execution,
          invocation,
        }),
        childIndex,
      }),
    createSource: ({ invocation }) =>
      canonicalToolDispatchSource({ execution: input.execution, invocation }),
    ...(input.getStream ? { getStream: input.getStream } : {}),
  })
}

const TURN_RUNTIME_LEASE_MS = 30 * 60 * 1000

function turnRuntimeLease(
  current: () => SandboxRunInput,
  taskId: string,
): ToolProgramRuntimeLease {
  const acquiredAt = new Date().toISOString()
  return {
    get leaseId() {
      return `runner-turn:${current().attemptId}`
    },
    epoch: ATTEMPT_RUNTIME_LEASE_EPOCH,
    get ownerAddress() {
      return `runner:${taskId}:${current().attemptId}`
    },
    acquiredAt,
    get renewedAt() {
      return new Date().toISOString()
    },
    get expiresAt() {
      return new Date(Date.now() + TURN_RUNTIME_LEASE_MS).toISOString()
    },
  }
}

function toolProgramLifecycle(
  deps: HostSessionBootstrapDependencies,
  current: () => SandboxRunInput,
) {
  const observer = deps.observeToolProgramLifecycle
  const taskId = current().taskId
  return {
    toolProgramLifecycleLookupHost: deps.lookupToolProgramLifecycle
      ? { lookup: deps.lookupToolProgramLifecycle }
      : undefined,
    toolProgramLifecycleObserver: observer
      ? {
          observe: (
            event: Parameters<RunnerChannelApi["emitToolProgramLifecycle"]>[0],
          ) =>
            Effect.tryPromise({
              try: () => observer(event),
              catch: () => ({
                kind: "internal_error" as const,
                code: "TOOL_PROGRAM_LIFECYCLE_FRAME_FAILED",
                message:
                  "Tool Program lifecycle could not be delivered to the host.",
                retryable: false,
              }),
            }),
        }
      : undefined,
    toolProgramRuntimeLease:
      observer && taskId !== undefined
        ? turnRuntimeLease(current, taskId)
        : undefined,
  }
}

function writeCommandEnvironment(
  sandboxInput: SandboxRunInput,
  processorDirectory: string,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path
    const environment = {
      ...attemptApiEnvironmentOf(sandboxInput),
      ...sandboxInput.sessionEnvironment,
    }
    const client = environment.OUTER_API_CLIENT
    const exports = commandEnvironmentExports({
      environment,
      pathPrefix: client === undefined ? undefined : path.dirname(client),
      inherited: process.env,
    })
    if (exports === null) return undefined
    const file = path.join(processorDirectory, "command-environment")
    yield* fileSystem.makeDirectory(processorDirectory, {
      recursive: true,
      mode: 0o700,
    })
    yield* fileSystem.writeFileString(file, exports, { mode: 0o600 })
    return file
  }).pipe(Effect.provide(BunServices.layer))
}

function programShellsOf(
  sandboxInput: SandboxRunInput,
  directories: ServiceDirectories,
  folderViews: Awaited<ReturnType<typeof programFolderViews>>,
): ProgramShells {
  const approval = harnessApprovalOf(sandboxInput)
  return programShellEnvironment({
    programShell: sandboxInput.programShell,
    workspaceDirectory: directories.workspacePrimaryDir,
    folderViews,
    attemptApiEnvironment: {
      ...attemptApiEnvironmentOf(sandboxInput),
      ...sandboxInput.sessionEnvironment,
      ...taskTemporaryEnvironment(sandboxInput),
    },
    commandSandbox:
      approval.sandbox === "workspace_write"
        ? {
            platform: process.platform,
            writableRoots: commandSandboxWritableRoots(
              directories,
              sandboxInput,
            ),
            launcher: execServerCommandLauncherOf(process.env),
            network: approval.commandNetwork,
          }
        : undefined,
  })
}

function programPlaceHost(
  deps: HostSessionBootstrapDependencies,
  sandboxInput: SandboxRunInput,
  workspaceDirectory: string,
  shells: ProgramShells,
  defaultPlace: () => string | undefined,
  foreground: ProgramForeground | undefined,
  toolFiles: ToolFileStore,
) {
  return makeProgramPlaceHost({
    foreground,
    operations: sandboxInput.programOperations ?? [],
    workspaceDirectory,
    openShell: shells.open,
    confines: shells.confines,
    toolBoundary: sandboxInput.processorToolBoundary,
    sourceSpace: sandboxInput.spaceId,
    authorizePermission: deps.hostBridge.authorizePermission,
    recordToolIntent: deps.hostBridge.recordToolIntent,
    toolCallHook: deps.hostBridge.toolCallHook,
    callPlace: deps.hostBridge.callPlace,
    listPlaces: deps.hostBridge.listPlaces,
    withdrawnTools: deps.hostBridge.withdrawnTools,
    waitForChild: deps.hostBridge.waitForChild,
    job: deps.hostBridge.job,
    command: deps.hostBridge.command,
    defaultPlace,
    folders: harnessFolderViews(sandboxInput),
    toolFiles,
  })
}

function llmHarnessesFor(
  deps: HostSessionBootstrapDependencies,
  input: {
    readonly sandboxInput: () => SandboxRunInput
    readonly directories: ServiceDirectories
    readonly commandEnvironmentFile: string | undefined
    readonly resourceController: () => HostSessionState["resourceController"]
    readonly modelTransportEndpoints: HostSessionState["modelTransportEndpoints"]
    readonly attempt?: () => LlmHarness | undefined
    readonly log: (message: string) => void
  },
) {
  return makeLlmHarnesses({
    ...(input.attempt ? { attempt: input.attempt } : {}),
    input: input.sandboxInput,
    hostBridge: deps.hostBridge,
    modelTransport: deps.modelTransport,
    modelTransportEndpoints: input.modelTransportEndpoints,
    resourceController: input.resourceController,
    workspace: {
      primaryDir: input.directories.workspacePrimaryDir,
      processorDir: (sessionIndex) =>
        runBootstrapPath((path) =>
          path.join(
            input.directories.workspaceProcessorDir,
            "llm",
            String(sessionIndex),
          ),
        ),
    },
    commandEnvironmentFile: input.commandEnvironmentFile,
    loadExecutor: (execution) => Effect.runPromise(loadExecutor(execution)),
    log: input.log,
  })
}

function attemptLlmHost(
  deps: HostSessionBootstrapDependencies,
  input: Parameters<typeof llmHarnessesFor>[1],
): AttemptLlmHost {
  if (
    input.attempt === undefined &&
    (input.sandboxInput().llmHarnesses ?? []).length === 0
  )
    return llmHostUnavailable
  return createAttemptLlmHost({
    admit: (request, context) => deps.hostBridge.admitLlm(request, context),
    harness: llmHarnessesFor(deps, input),
    attemptSignal: deps.cancellationSignal(),
    toolCallHook: deps.hostBridge.toolCallHook,
  })
}

function turnLlmHost(
  deps: HostSessionBootstrapDependencies,
  state: HostSessionState,
  attempt: () => LlmHarness | undefined,
): AttemptLlmHost {
  return attemptLlmHost(deps, {
    sandboxInput: () => state.input,
    directories: state.directories,
    commandEnvironmentFile: state.commandEnvironmentFile,
    resourceController: () => state.resourceController,
    modelTransportEndpoints: state.modelTransportEndpoints,
    attempt,
    log: () => undefined,
  })
}

function createHostPermissionContext(
  deps: Pick<HostSessionBootstrapDependencies, "hostBridge">,
  current: () => SandboxRunInput,
  directories: ServiceDirectories,
  providerRuntime: HostSessionState["providerRuntime"],
) {
  const exchangeDir = directories.exchangeDir || directories.ipcDir
  const permissionContext: RuntimeToolContext & {
    hookRunner: typeof providerRuntime
  } = {
    get chatJid() {
      return current().chatJid
    },
    get spaceSlug() {
      return current().spaceSlug
    },
    get runId() {
      return current().runId
    },
    get threadId() {
      return current().threadId
    },
    get processorSessionId() {
      return current().processorSessionId
    },
    get mountedPaths() {
      return processorToolMountedPaths(current())
    },
    get hostHomeDirectory() {
      return current().hostHomeDirectory
    },
    get sandboxHomeDirectory() {
      return current().sandboxHomeDirectory
    },
    get externalMounts() {
      return current().externalMounts
    },
    workspacePrimaryDir: directories.workspacePrimaryDir,
    workspaceExtraDir: directories.workspaceExtraDir,
    workspaceProcessorDir: directories.workspaceProcessorDir,
    ipcDir: exchangeDir,
    exchangeDir,
    hookRunner: providerRuntime,
    hostBridge: {
      sendServiceOperationAndWait: async (payload: RuntimeToolPayload) =>
        await deps.hostBridge.invokeServiceOperation(
          Schema.decodeUnknownSync(RunnerServiceOperationPayloadSchema)({
            ...payload,
            sourceSpace: current().spaceId,
            operationId: isString(payload.operationId)
              ? payload.operationId
              : isString(payload.type)
                ? payload.type
                : "operation",
          }),
        ),
      invokeCallableAndWait: async (payload: RuntimeToolPayload) =>
        await deps.hostBridge.invokeCallable(
          Schema.decodeUnknownSync(RunnerHostCallableInvokePayloadSchema)(
            payload,
          ),
        ),
      recordToolIntent: (payload) => deps.hostBridge.recordToolIntent(payload),
      authorizePermission: async (payload: RuntimeToolPayload) =>
        await deps.hostBridge.authorizePermission(
          Schema.decodeUnknownSync(RunnerPermissionAuthorizePayloadSchema)({
            sourceSpace: current().spaceId,
            toolName: isString(payload.toolName) ? payload.toolName : "",
            permission: isString(payload.permission) ? payload.permission : "",
            patterns: isStringArray(payload.patterns) ? payload.patterns : [],
            scope: isString(payload.scope) ? payload.scope : undefined,
            timeoutMs: isNumber(payload.timeoutMs)
              ? payload.timeoutMs
              : undefined,
            metadata: isRuntimeToolPayload(payload.metadata)
              ? payload.metadata
              : undefined,
          } satisfies RunnerPermissionAuthorizePayload),
        ),
    },
  }
  if (directories.workspaceLocalDir)
    permissionContext.workspaceLocalDir = directories.workspaceLocalDir
  return permissionContext
}

async function bootstrapExecutorSession(
  deps: HostSessionBootstrapDependencies,
  input: {
    workspaceTools?: HostSessionState["rawToolInventory"]
    sandboxInput: SandboxRunInput
    sessionId: string
    modelRequired: boolean
    emitStreamEvent: (event: SandboxStreamEvent) => void
    log: (message: string) => void
  },
): Promise<HostSessionState> {
  const opening = input.sandboxInput
  let state: HostSessionState | undefined
  const current = () => state?.input ?? opening
  const directories = await createRunnerDirectories(opening.runnerDirectories)
  const commandEnvironmentFile = await Effect.runPromise(
    writeCommandEnvironment(opening, directories.workspaceProcessorDir),
  )
  const toolCallStream = createToolCallStream({
    emitStreamEvent: input.emitStreamEvent,
    runId: () => current().runId,
  })
  const executionSurfaceExecution = opening.executionSurfaceExecution
  const executionSurfaceDefinitionPromise = executionSurfaceExecution
    ? loadExecutionSurfaceDefinitionFromEntryPath(
        executionSurfaceExecution.entryPath,
        executionSurfaceExecution.surfaceId,
      )
    : undefined
  void executionSurfaceDefinitionPromise?.catch(() => undefined)
  const providerRuntime = await deps.createServiceRuntime({
    sandboxInput: opening,
    directories,
    log: input.log,
  })
  const permissionContext = createHostPermissionContext(
    deps,
    current,
    directories,
    providerRuntime,
  )
  const toolPackageTools = createHostServiceToolPackageTools({
    sandboxInput: opening,
    hostBridge: deps.hostBridge,
  }).map((entry) => ({
    ...entry,
    tool: deps.wrapToolWithPermissions(entry.tool, permissionContext),
  }))
  const mcpToolsLearning = await deps.learnUnknownMcpTools({
    sandboxInput: opening,
    hostBridge: deps.hostBridge,
  })
  for (const unlisted of mcpToolsLearning.unlisted)
    input.log(
      `${unlisted.serverName} did not list its tools here: ${unlisted.reason}`,
    )
  const runnerFolder = executionTaskFolderOf(opening.folderExecutionDirectory)
  const toolFiles = makeToolFileStore({
    processorDirectory: directories.workspaceProcessorDir,
    taskFolder: runnerFolder?.taskFolder,
    ownFiles: runnerFolder?.ownFiles,
  })
  const defaultPlace = () => current().programPlace
  const mcpProxyTools = deps
    .createMcpProxyTools({
      sandboxInput: opening,
      hostBridge: deps.hostBridge,
      files: toolFiles,
      placeInUse: defaultPlace,
    })
    .map((entry) => ({
      ...entry,
      tool: deps.wrapToolWithPermissions(entry.tool, permissionContext),
    }))
  input.log(
    `Active services: ${providerRuntime.activeServiceIds.join(", ") || "none"}`,
  )
  const normalizedThreadPrompt = normalizeThreadPromptContext(
    opening.threadPrompt,
  )
  const modelRegistry = createAttemptModelRegistry(opening)
  applyModelProviderMetadata({
    modelRegistry,
    modelProviderMetadata: opening.modelProviderMetadata,
  })
  const model = chooseModel(modelRegistry, opening, input.modelRequired)
  const callableRoster =
    normalizedThreadPrompt?.processorExecutionCommit?.callableRoster
  let rawToolInventory = buildBoundedHostToolInventory({
    boundary: opening.processorToolBoundary,
    callableRoster,
    allowedToolIds:
      callableRoster === undefined ? opening.allowedToolIds : undefined,
    publishedCallables: opening.publishedCallables,
    toolTools: toolPackageTools,
    mcpTools: mcpProxyTools,
    mcpToolDefinitions: opening.mcpToolDefinitions,
  })
  if (executionSurfaceExecution?.capabilities?.toolDispatch)
    rawToolInventory.push(...(input.workspaceTools ?? []))
  if (normalizedThreadPrompt?.tools)
    rawToolInventory = applyToolConfiguration(rawToolInventory, {
      tools: normalizedThreadPrompt.tools,
    })
  if (opening.activeProcessorToolConfiguration)
    rawToolInventory = applyToolConfiguration(
      rawToolInventory,
      opening.activeProcessorToolConfiguration,
    )
  const createAttemptContext = ({
    toolCallId,
    signal,
  }: {
    toolCallId: string
    signal?: AbortSignal
  }): ProcessorToolInvocationContext => ({
    ...permissionContext,
    abort: signal || deps.cancellationSignal(),
    toolCallId,
    runId: current().runId,
    taskId: current().taskId,
    attemptId: current().attemptId,
    threadId: current().threadId,
    processorSessionId: state?.currentProcessorSessionId,
    spaceSlug: current().spaceSlug,
    chatJid: current().chatJid,
    withToolCallId: (nextToolCallId) =>
      createAttemptContext({ toolCallId: nextToolCallId, signal }),
  })
  const toolAdaptation = {
    toolCallHook: deps.hostBridge.toolCallHook,
    createAttemptContext,
  }
  const programShells = programShellsOf(
    opening,
    directories,
    await programFolderViews(
      opening,
      opening.runnerDirectories?.workspaceSkillsDir ??
        `${directories.workspaceProcessorDir}/skills`,
    ),
  )
  const foreground = input.modelRequired ? new ProgramForeground() : undefined
  const placeHost = programPlaceHost(
    deps,
    opening,
    directories.workspacePrimaryDir,
    programShells,
    defaultPlace,
    foreground,
    toolFiles,
  )
  const toolDispatchHost = dispatchHostFor({
    placeHost,
    inventory: rawToolInventory,
    adapt: toolAdaptation,
    execution: executionSurfaceExecution,
    toolFiles,
    getStream: current().threadId
      ? ({ parentToolCallId }) => {
          const parentTarget = parentToolCallId
            ? toolCallStream.getToolCallTarget(parentToolCallId)
            : undefined
          if (
            parentToolCallId &&
            !parentTarget &&
            !parentToolCallId.startsWith(OUTER_MCP_GENERATED_CALL_PREFIX)
          )
            return undefined
          return {
            turnID: String(parentTarget?.turnID ?? current().runId),
            target: parentTarget
              ? {
                  itemID: String(parentTarget.itemID),
                  parentItemID: parentTarget.parentItemID,
                  createdAt: parentTarget.createdAt,
                  itemIndex: parentTarget.itemIndex,
                  nextPartOrder: (parentTarget.partOrder ?? 0) + 1,
                  nextContentIndex: (parentTarget.contentIndex ?? 0) + 1,
                }
              : undefined,
            existingMessages: [],
            toolDescriptors: buildToolExecutionCatalog(
              normalizeExecutionSurfaceToolInventory(rawToolInventory),
            ).map((entry) => ({
              ...entry.descriptor,
              name: entry.descriptor.toolName?.trim() || entry.descriptor.name,
            })),
            emitStreamEvent: (event) =>
              toolCallStream.emitStreamEvent(event as SandboxStreamEvent),
            flushStreamEvents: () => toolCallStream.drainStreamEvents(),
          }
        }
      : undefined,
  })
  const liveLlmHost: LlmHost = {
    invoke: (request, context) =>
      (state?.llmHost ?? llmHostUnavailable).invoke(request, context),
  }
  const surface = await bootstrapExecutionSurface({
    sandboxInput: {
      ...opening,
      get attemptId() {
        return current().attemptId
      },
      get programInput() {
        return current().programInput
      },
    },
    rawToolInventory,
    toolExposures: rosterToolExposures(normalizedThreadPrompt),
    llmHost: liveLlmHost,
    taskValuesHost: {
      invoke: (request) => deps.hostBridge.invokeTaskValue(request),
    },
    programReplayHost: {
      invoke: (request) => deps.hostBridge.invokeProgramReplay(request),
    },
    placeHost,
    ...toolProgramLifecycle(deps, current),
    definitionPromise: executionSurfaceDefinitionPromise,
    toolDispatchHost:
      executionSurfaceExecution?.capabilities?.toolDispatch === true
        ? toolDispatchHost
        : undefined,
  })
  const toolInventory = normalizeToolInventoryForModel(
    surface.publicToolInventory,
  )
  const created: HostSessionState = {
    input: opening,
    directories,
    commandEnvironmentFile,
    providerRuntime,
    hostBridge: deps.hostBridge,
    rawToolInventory,
    mcpToolsLearning:
      mcpToolsLearning.learnedAfterAdmission ||
      mcpToolsLearning.listed.length > 0
        ? mcpToolsLearning
        : undefined,
    unlistedMcpServers: mcpToolsLearning.unlisted,
    toolInventory,
    toolAdaptation,
    toolDispatchHost,
    toolFiles,
    executionSurfaceRuntimeState: surface.runtimeState || null,
    executionSurfaceRuntimeDispose: surface.dispose,
    programShellsDispose: programShells.dispose,
    programReadOnlyCommand: placeHost.readOnlyCommand,
    steerForeground: () => foreground?.steer(),
    programPlaceHost: placeHost,
    executionSurfaceHostControl: makeExecutionSurfaceHostControl(
      surface.runtimeState,
    ),
    normalizedThreadPrompt,
    model,
    toolCallStream,
    resourceController: turnResourceController({
      attemptId: opening.attemptId ?? input.sessionId,
      cancellationSignal: deps.cancellationSignal(),
      cancellationReason: deps.cancellationReason,
    }),
    currentProcessorSessionId: input.sessionId,
    modelTransportEndpoints: makeModelTransportEndpointScope(
      opening.modelEndpointPort === undefined
        ? undefined
        : deps.hostServedLocalEndpoints,
      opening.localHttpPorts,
      opening.hostLocalHttpPorts?.[0],
    ),
    llmHost: llmHostUnavailable,
  }
  state = created
  return created
}
