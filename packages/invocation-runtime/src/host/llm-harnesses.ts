import {
  decodeProcessorModelTransportUsage,
  type ProcessorModelTransportRuntime,
} from "@outer/processor"
import type {
  ExecutorConfiguration,
  ExecutorDefinition,
  ExecutorPorts,
} from "@outer/processor/executor"
import type { ProcessorHarnessModelTransportRuntime } from "@outer/processor/harness-runtime"
import {
  execServerCommandLauncherOf,
  type SandboxRunInput,
} from "@outer/services/sandbox"
import {
  type LlmAdmission,
  type LlmEgress,
  llmRefusalMessage,
} from "@outer/services/model"
import {
  harnessModelAccess,
  nativeHarnessIdentity,
  nativeHarnessSettings,
  harnessApprovalOf,
  harnessFolderViews,
  nativeToolAuthority,
} from "@outer/invocation-runtime/host/native-harness-runtime"
import {
  attemptApiEnvironmentOf,
  makeHarnessRuntimePacks,
} from "@outer/invocation-runtime/host/harness-runtime-packs"
import {
  LLM_SYSTEM_PROMPT,
  type LlmHarness,
} from "@outer/invocation-runtime/host/llm-host"
import type { InvocationRuntimeResourceController } from "@outer/invocation-runtime/host/invocation-resource-controller"
import type { AttemptModelTransportHost } from "@outer/invocation-runtime/host/invocation-session"
import type { ModelTransportEndpointScope } from "@outer/invocation-runtime/host/model-transport-endpoint"
import { makeOuterMcp } from "#runner-host/outer-mcp"
import {
  noImagesShown,
  shownToolResult,
} from "@outer/invocation-runtime/host/tool-files"
import type { RunnerHostBridgeApi } from "@outer/invocation-runtime/tools/host-bridge"

type SandboxProcessorExecution = NonNullable<
  SandboxRunInput["processorExecution"]
>

export interface LlmHarnessHost {
  readonly input: () => Pick<
    SandboxRunInput,
    | "processorExecution"
    | "llmHarnesses"
    | "runtimePackBinding"
    | "spaceId"
    | "processorToolBoundary"
    | "harnessApproval"
    | "folderExecutionDirectory"
    | "temporaryAdditionalMounts"
    | "attemptApiClient"
    | "sessionEnvironment"
  >
  readonly hostBridge: Pick<
    RunnerHostBridgeApi,
    | "callRuntimePack"
    | "authorizePermission"
    | "recordToolIntent"
    | "toolCallHook"
    | "readHarnessCredential"
    | "requestNativeInput"
  >
  readonly modelTransport: AttemptModelTransportHost
  readonly modelTransportEndpoints: Pick<
    ModelTransportEndpointScope,
    "serveHttp" | "serveLocal" | "claimLocalHttpPort"
  >
  readonly resourceController: () => Pick<
    InvocationRuntimeResourceController,
    "beginModelTurn" | "recordModelUsage"
  >
  readonly workspace: {
    readonly primaryDir: string
    readonly processorDir: (sessionIndex: number) => string
  }
  readonly commandEnvironmentFile: string | undefined
  readonly loadExecutor: (
    execution: SandboxProcessorExecution,
  ) => Promise<ExecutorDefinition>
  readonly attempt?: () => LlmHarness | undefined
  readonly log: (message: string) => void
}

function unreachable(message: string) {
  return new Error(llmRefusalMessage("llm_executor_unreachable", message))
}

function harnessExecution(
  host: LlmHarnessHost,
  harness: string,
): SandboxProcessorExecution | undefined {
  const input = host.input()
  const own = input.processorExecution
  if (own?.processorId === harness) return own
  return input.llmHarnesses?.find(
    (execution) => execution.processorId === harness,
  )
}

function egressExecution(
  execution: SandboxProcessorExecution,
  egress: LlmEgress | null,
): SandboxProcessorExecution {
  const {
    harnessEgressRoute: _route,
    modelGraphEgress: _graph,
    ...base
  } = execution
  if (egress === null) return base
  return egress.kind === "harness_route"
    ? { ...base, harnessEgressRoute: egress.route }
    : { ...base, modelGraphEgress: true }
}

function llmTransport(
  host: LlmHarnessHost,
  admission: LlmAdmission,
  egress: LlmEgress,
  execution: SandboxProcessorExecution,
  executor: ExecutorDefinition,
): ProcessorHarnessModelTransportRuntime {
  const tag = { harness: admission.harness, model: admission.model }
  const transport: ProcessorModelTransportRuntime = {
    route: egress.route,
    open: (payload, onEvent, options) =>
      host.modelTransport.open({ ...payload, llm: tag }, onEvent, options),
    send: host.modelTransport.send,
    halfClose: host.modelTransport.halfClose,
    close: host.modelTransport.close,
    beginModelTurn: () => host.resourceController().beginModelTurn(),
    recordModelUsage: (usage) =>
      host
        .resourceController()
        .recordModelUsage(decodeProcessorModelTransportUsage(usage)),
  }
  return {
    ...transport,
    serveHttp: (input) =>
      host.modelTransportEndpoints.serveHttp(
        transport,
        input,
        executor.modelEndpointAdapters ?? [],
        execution.modelEndpointAdapters ?? [],
      ),
  }
}

function llmPorts(
  host: LlmHarnessHost,
  admission: LlmAdmission,
  execution: SandboxProcessorExecution,
  executor: ExecutorDefinition,
): ExecutorPorts {
  const identity = nativeHarnessIdentity(execution)
  if (identity === undefined)
    throw unreachable(`${admission.harness} is not a native harness.`)
  const input = host.input()
  const access = harnessModelAccess(execution, identity.executorClass)
  const egress = admission.egress
  const imagesShown = noImagesShown()
  const ports: ExecutorPorts = {
    log: host.log,
    runtimePacks: makeHarnessRuntimePacks({
      callRuntimePack: host.hostBridge.callRuntimePack,
      binding: input.runtimePackBinding,
      attemptApiEnvironment: attemptApiEnvironmentOf(input),
    }),
    serveLocalHttp: host.modelTransportEndpoints.serveLocal,
    claimLocalHttpPort:
      execution.localHttpServer === true
        ? host.modelTransportEndpoints.claimLocalHttpPort
        : undefined,
    outerMcp: makeOuterMcp({
      tools: [],
      callTool: () =>
        Promise.reject(unreachable("An llm() session has no Outer tools.")),
      serveLocal: host.modelTransportEndpoints.serveLocal,
    }),
    callTool: () =>
      Promise.reject(unreachable("An llm() session has no Outer tools.")),
    shownToolResult: (result) =>
      shownToolResult(result, undefined, imagesShown),
    ...nativeToolAuthority({
      harnessId: identity.harnessId,
      authority: execution.harnessToolAuthority,
      authorizePermission: host.hostBridge.authorizePermission,
      recordToolIntent: host.hostBridge.recordToolIntent,
      toolCallHook: host.hostBridge.toolCallHook,
      folders: harnessFolderViews(input),
      sourceSpace: input.spaceId,
      workspaceDirectory: host.workspace.primaryDir,
      approval: harnessApprovalOf(input),
      commandSandbox: {
        platform: process.platform,
        writableRoots: [host.workspace.primaryDir, "/tmp"],
        launcher: execServerCommandLauncherOf(process.env),
        network: harnessApprovalOf(input).commandNetwork,
        environmentFile: host.commandEnvironmentFile,
      },
    }),
    requestInput: host.hostBridge.requestNativeInput,
  }
  if (access.model && egress === null)
    throw unreachable(`${admission.harness} has no model egress here.`)
  const withModel =
    access.model && egress !== null
      ? {
          ...ports,
          model: llmTransport(host, admission, egress, execution, executor),
        }
      : ports
  return access.heldCredential
    ? {
        ...withModel,
        readHeldCredential: () =>
          host.hostBridge
            .readHarnessCredential()
            .then((read) => read.credential),
      }
    : withModel
}

function llmConfiguration(input: {
  readonly host: LlmHarnessHost
  readonly executor: ExecutorDefinition
  readonly execution: SandboxProcessorExecution
  readonly admission: LlmAdmission
  readonly ports: ExecutorPorts
  readonly sessionIndex: number
}): ExecutorConfiguration {
  const { admission } = input
  const processorDir = input.host.workspace.processorDir(input.sessionIndex)
  return {
    executorId: input.executor.id,
    executorClass:
      nativeHarnessIdentity(input.execution)?.executorClass ?? "witnessed",
    sessionId: `${input.executor.id}:llm:${input.sessionIndex}`,
    workspace: {
      primaryDir: input.host.workspace.primaryDir,
      processorDir,
      extraDir: processorDir,
    },
    systemPrompt: LLM_SYSTEM_PROMPT,
    model: {
      provider:
        admission.egress?.route.accessProviderId ?? input.execution.processorId,
      id: admission.model,
      reasoning: admission.thinking !== null,
      contextWindow: 128_000,
      maxTokens: admission.maxTokens,
    },
    reasoning:
      admission.thinking === null
        ? { kind: "omit" }
        : { kind: "set", value: admission.thinking },
    speed:
      admission.speed === null
        ? { kind: "standard" }
        : { kind: "service_tier", serviceTierId: admission.speed },
    route: input.ports.model?.route,
    tools: [],
    nativeTools: [],
    settings: nativeHarnessSettings(input.execution),
    approval: harnessApprovalOf(input.host.input()),
  }
}

function harnessFor(
  host: LlmHarnessHost,
  admission: LlmAdmission,
): LlmHarness | undefined {
  const execution = harnessExecution(host, admission.harness)
  if (execution === undefined) return undefined
  const routed = egressExecution(execution, admission.egress)
  return {
    harness: admission.harness,
    open: async ({ executor, sessionIndex }) => {
      const loaded = await host.loadExecutor(routed)
      if (!loaded.llm)
        throw unreachable(`${admission.harness} has no one-turn llm() mode.`)
      const ports = llmPorts(host, admission, routed, loaded)
      return loaded.llm({
        configuration: llmConfiguration({
          host,
          executor: loaded,
          execution: routed,
          admission: executor,
          ports,
          sessionIndex,
        }),
        ports,
        workspace: {
          primaryDir: host.workspace.primaryDir,
          processorDir: host.workspace.processorDir(sessionIndex),
        },
        system: LLM_SYSTEM_PROMPT,
        model: executor.model,
        thinking: executor.thinking,
        speed: executor.speed,
        maxTokens: executor.maxTokens,
        log: host.log,
      })
    },
  }
}

export function makeLlmHarnesses(
  host: LlmHarnessHost,
): (admission: LlmAdmission) => LlmHarness | undefined {
  const opened = new Map<string, LlmHarness | undefined>()
  return (admission) => {
    if (admission.via === "attempt") return host.attempt?.()
    const key = JSON.stringify([
      admission.harness,
      admission.model,
      admission.egress,
    ])
    if (!opened.has(key)) opened.set(key, harnessFor(host, admission))
    return opened.get(key)
  }
}
