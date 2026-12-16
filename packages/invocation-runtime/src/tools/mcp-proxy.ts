import type { ProcessorToolDefinition } from "@outer/processor"
import type { ManagedMcpServerTool } from "@outer/gate/contracts/mcp"
import { ProcessorToolInvocationRequestSchema } from "@outer/services/processor"
import { RunnerJobResultSchema } from "@outer/services/sandbox/runner"
import {
  type PublishedCallable,
  publishedCallableAnnotations,
  toolCallRunsOnce,
} from "@outer/services/tool"
import type { ToolResult } from "@outer/tools/shared"
import {
  createMcpProxyTools,
  McpProxyToolCallResultSchema,
  mcpToolCallToolResult,
  type McpProxyPlaceCall,
  type McpProxyToolCall,
} from "@outer/tools/mcp-proxy"
import { remoteMcpServers } from "@outer/invocation-runtime/tools/remote-mcp"
import { runToolCallOnce } from "@outer/invocation-runtime/host/tool-run-once"
import {
  type ToolFileStore,
  withStoredMcpFiles,
} from "@outer/invocation-runtime/host/tool-files"
import {
  listPlaceMcpTools,
  type McpJsonRecord,
  missingMcpProgram,
  requestPlaceMcp,
  withEnvironmentEgress,
} from "#runner-host/place-mcp-servers"
import type { RunnerHostBridgeApi } from "@outer/invocation-runtime/tools/host-bridge"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Schema,
  type Types,
} from "effect"
import type { PlaceCallRequest } from "@outer/services/place"
import type {
  RunnerHostMcpCallPayload,
  RunnerHostMcpCalled,
  RunnerHostMcpPerform,
  SandboxMcpServerExecution,
  SandboxRunInput,
} from "@outer/services/sandbox"

const decodeMcpToolCallResult = Schema.decodeUnknownOption(
  McpProxyToolCallResultSchema,
)
const decodeGatewayToolJob = Schema.decodeUnknownOption(
  Schema.Struct({
    serverId: Schema.NonEmptyString,
    toolName: Schema.NonEmptyString,
    job: RunnerJobResultSchema,
  }),
)
const decodeMcpToolArguments = Schema.decodeUnknownOption(
  ProcessorToolInvocationRequestSchema.fields.arguments,
)
const decodePlaceArguments = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json),
)

function committedMcpCallable(input: {
  readonly publishedCallables: ReadonlyArray<PublishedCallable>
  readonly serverId: string
  readonly toolName: string
}) {
  return input.publishedCallables.find((candidate) => {
    const publisher = candidate.provenance.publisher
    return (
      publisher.kind === "dynamic_source" &&
      (publisher.sourceKind === "mcp_server" ||
        publisher.sourceKind === "app_socket_provider") &&
      publisher.sourceId === input.serverId &&
      candidate.name === input.toolName
    )
  })
}

export function mcpToolRunsOnce(input: {
  readonly publishedCallables: ReadonlyArray<PublishedCallable>
  readonly serverId: string
  readonly toolName: string
}) {
  const callable = committedMcpCallable(input)
  return (
    callable === undefined ||
    toolCallRunsOnce(publishedCallableAnnotations(callable))
  )
}

function failedCall(
  call: McpProxyToolCall,
  message: string,
  refused = false,
): ToolResult {
  return {
    content: [
      { type: "input_text", text: redactCredentialTextForModel(message) },
    ],
    details: {
      serverId: call.serverId,
      toolName: call.toolName,
      ...(refused ? { refused: true } : {}),
    },
    isError: true,
  }
}

function messageOf(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause)
  return message.trim() || "The MCP server did not answer."
}

type McpProxySandboxInput = Pick<
  SandboxRunInput,
  | "publishedCallables"
  | "spaceId"
  | "sessionEnvironment"
  | "runnerEgress"
  | "mcpToolDefinitions"
  | "mcpResourceDefinitions"
  | "mcpPromptDefinitions"
  | "mcpServerExecutions"
>

type McpProxyHostBridge = Pick<
  RunnerHostBridgeApi,
  | "callMcp"
  | "callPlace"
  | "settleMcp"
  | "answerMcpRequest"
  | "reportMcpTools"
  | "recordToolIntent"
>

function sessionEgress(sandboxInput: McpProxySandboxInput) {
  const variable = (name: string) =>
    sandboxInput.sessionEnvironment?.[name] ?? process.env[name]
  const egress = sandboxInput.runnerEgress
  return {
    proxy:
      egress?.proxyUrl ?? variable("HTTPS_PROXY") ?? variable("https_proxy"),
    authorityFile:
      egress?.certificateAuthorityFile ?? variable("NODE_EXTRA_CA_CERTS"),
  }
}

export const MCP_TOOLS_LISTING_DEADLINE_MS = 10_000

export type McpToolsLearning = {
  readonly learnedAfterAdmission: boolean
  readonly listed: Array<{
    readonly serverId: string
    readonly tools: ReadonlyArray<ManagedMcpServerTool>
  }>
  readonly unlisted: ReadonlyArray<{
    readonly serverName: string
    readonly reason: string
  }>
}

function withinListingDeadline<A>(listing: Promise<A>, serverName: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `${serverName} did not list its tools within ${String(MCP_TOOLS_LISTING_DEADLINE_MS / 1_000)} seconds.`,
          ),
        ),
      MCP_TOOLS_LISTING_DEADLINE_MS,
    )
  })
  return Promise.race([listing, deadline]).finally(() => clearTimeout(timer))
}

async function learnUnknownTools(input: {
  readonly sandboxInput: McpProxySandboxInput
  readonly hostBridge: McpProxyHostBridge
}): Promise<McpToolsLearning> {
  const executions = input.sandboxInput.mcpServerExecutions ?? []
  const learnedAfterAdmission = executions.some(
    (execution) => execution.toolsLearnedAfterAdmission === true,
  )
  const egress = sessionEgress(input.sandboxInput)
  const outcomes = await Promise.all(
    executions
      .filter(
        (execution) =>
          execution.toolsUnknown === true &&
          missingMcpProgram(execution) === undefined,
      )
      .map(async (execution) => {
        const listing = listPlaceMcpTools(execution, egress)
        try {
          const tools = await withinListingDeadline(
            listing,
            execution.serverName,
          )
          return { listed: true as const, serverId: execution.serverId, tools }
        } catch (cause) {
          void listing
            .then((tools) =>
              input.hostBridge.reportMcpTools({
                serverId: execution.serverId,
                tools,
              }),
            )
            .catch(() => undefined)
          return {
            listed: false as const,
            serverName: execution.serverName,
            reason: messageOf(cause),
          }
        }
      }),
  )
  return {
    learnedAfterAdmission,
    listed: outcomes.flatMap((outcome) =>
      outcome.listed
        ? [{ serverId: outcome.serverId, tools: outcome.tools }]
        : [],
    ),
    unlisted: outcomes.flatMap((outcome) =>
      outcome.listed
        ? []
        : [{ serverName: outcome.serverName, reason: outcome.reason }],
    ),
  }
}

export async function reportListedMcpTools(input: {
  readonly hostBridge: McpProxyHostBridge
  readonly listed: McpToolsLearning["listed"]
}) {
  const reported = await Promise.all(
    input.listed.map((entry) =>
      input.hostBridge.reportMcpTools(entry).then(
        (result) => result.kept,
        () => false,
      ),
    ),
  )
  return reported.some(Boolean)
}

function learnUnlistedServers(input: {
  readonly sandboxInput: McpProxySandboxInput
  readonly hostBridge: McpProxyHostBridge
}) {
  const egress = sessionEgress(input.sandboxInput)
  for (const execution of input.sandboxInput.mcpServerExecutions ?? []) {
    if (
      execution.listTools !== true ||
      execution.toolsUnknown === true ||
      missingMcpProgram(execution) !== undefined
    )
      continue
    void listPlaceMcpTools(execution, egress)
      .then((listed) =>
        input.hostBridge.reportMcpTools({
          serverId: execution.serverId,
          tools: listed,
        }),
      )
      .catch(() => undefined)
  }
}

function performInThePlace(input: {
  readonly sandboxInput: McpProxySandboxInput
  readonly hostBridge: McpProxyHostBridge
}) {
  const { proxy, authorityFile } = sessionEgress(input.sandboxInput)
  const remote = remoteMcpServers({ proxy, authorityFile })
  const executions = input.sandboxInput.mcpServerExecutions ?? []
  return (
    request: RunnerHostMcpPerform,
    signal: AbortSignal | undefined,
  ): Promise<Schema.Json> => {
    const execution = executions.find(
      (candidate) => candidate.serverId === request.serverId,
    )
    const answer = (method: string, params: McpJsonRecord) =>
      input.hostBridge.answerMcpRequest({
        serverId: request.serverId,
        serverName: execution?.serverName ?? request.serverId,
        callId: request.callId,
        method,
        params,
      })
    const remoteServer = request.remote
    if (remoteServer !== undefined)
      return Effect.runPromise(
        remote.perform({ ...request, remote: remoteServer }, answer, signal),
      )
    if (execution === undefined)
      return Promise.reject(
        new Error(
          `The MCP server ${request.serverId} is not offered to this Task here.`,
        ),
      )
    return requestPlaceMcp({
      execution,
      method: request.method,
      params:
        request.method === "tools/call"
          ? withEnvironmentEgress(request.params, { proxy, authorityFile })
          : request.params,
      signal,
      call: {
        callId: request.callId,
        answer,
      },
    })
  }
}

function mcpThroughHost(input: {
  readonly sandboxInput: McpProxySandboxInput
  readonly hostBridge: McpProxyHostBridge
  readonly files: ToolFileStore | undefined
}) {
  const perform = performInThePlace(input)
  const files = input.files
  return async (
    payload: RunnerHostMcpCallPayload,
    signal: AbortSignal | undefined,
  ): Promise<RunnerHostMcpCalled> => {
    const reply = await input.hostBridge.callMcp(
      payload,
      signal === undefined ? undefined : { signal },
    )
    if (reply.kind !== "perform") return reply
    const method = reply.request.method
    const outcome = await perform(reply.request, signal).then(
      async (result) => ({
        kind: "answered" as const,
        result:
          files !== undefined && method === "tools/call"
            ? await withStoredMcpFiles(result, files)
            : result,
      }),
      (cause: unknown) => ({
        kind: "failed" as const,
        message: messageOf(cause),
      }),
    )
    return input.hostBridge.settleMcp({
      callId: reply.request.callId,
      outcome,
    })
  }
}

function callThroughHost(input: {
  readonly sandboxInput: McpProxySandboxInput
  readonly call: ReturnType<typeof mcpThroughHost>
}) {
  return async (call: McpProxyToolCall): Promise<ToolResult> => {
    const callable = committedMcpCallable({
      publishedCallables: input.sandboxInput.publishedCallables ?? [],
      serverId: call.serverId,
      toolName: call.toolName,
    })
    if (callable === undefined)
      return failedCall(
        call,
        `The MCP tool ${call.serverId}.${call.toolName} is not in this Attempt's tools.`,
        true,
      )
    const args = decodeMcpToolArguments(call.arguments)
    if (Option.isNone(args))
      return failedCall(call, "MCP tool arguments must be a JSON object.", true)
    const reply = await input
      .call(
        {
          kind: "tool",
          invocation: {
            callable,
            arguments: args.value,
            sourceSpace: input.sandboxInput.spaceId,
            toolCallId: call.toolCallId,
            runId: call.runId,
            threadId: call.threadId,
            chatJid: call.chatJid,
          },
        },
        call.signal,
      )
      .catch((cause: unknown) => new Error(messageOf(cause)))
    if (reply instanceof Error)
      return failedCall(
        call,
        `${call.serverId}.${call.toolName} failed: ${reply.message}`,
      )
    if (reply.kind !== "tool")
      return failedCall(call, "The gateway answered an MCP call with a read.")
    const invoked = reply.result.result
    if (!invoked.ok)
      return failedCall(call, invoked.error?.message ?? "MCP tool call failed.")
    const decoded = decodeMcpToolCallResult(invoked.data)
    if (Option.isNone(decoded))
      return failedCall(
        call,
        "The gateway returned an invalid MCP tool result.",
      )
    const output = mcpToolCallToolResult({
      serverId: call.serverId,
      toolName: call.toolName,
      result: decoded.value,
    })
    const publisher = callable.provenance.publisher
    if (
      publisher.kind !== "dynamic_source" ||
      publisher.sourceKind !== "mcp_server" ||
      !Predicate.hasProperty(invoked.data, "job")
    )
      return output
    const receipt = Option.getOrUndefined(decodeGatewayToolJob(invoked.data))
    if (
      receipt?.serverId !== call.serverId ||
      receipt.toolName !== call.toolName ||
      reply.result.path !== callable.address ||
      reply.result.toolCallId !== call.toolCallId ||
      !receipt.job.ok ||
      !("receiptId" in receipt.job) ||
      receipt.job.state !== (output.isError ? "failed" : "completed") ||
      receipt.job.toolResult !== undefined
    )
      return failedCall(
        call,
        "The gateway returned a receipt that does not match this tool call. Check work() before continuing.",
      )
    return { ...output, details: { ...output.details, job: receipt.job } }
  }
}

function addressesHandle(
  execution: SandboxMcpServerExecution,
  call: McpProxyPlaceCall,
) {
  const handles = "handles" in execution ? execution.handles : undefined
  if (handles === undefined) return false
  if (call.toolName === handles.list) return true
  const given = decodePlaceArguments(call.arguments)
  return (
    Option.isSome(given) && typeof given.value[handles.argument] === "string"
  )
}

function callInPlaceThroughHost(input: {
  readonly sandboxInput: McpProxySandboxInput
  readonly hostBridge: McpProxyHostBridge
  readonly files: ToolFileStore | undefined
  readonly placeInUse: () => string | undefined
}) {
  const runsHere = new Map(
    (input.sandboxInput.mcpServerExecutions ?? []).map((execution) => [
      execution.serverId,
      execution,
    ]),
  )
  return async (call: McpProxyPlaceCall): Promise<ToolResult | undefined> => {
    const placeId = call.place ?? input.placeInUse()
    const here = runsHere.get(call.serverId)
    if (
      placeId === undefined &&
      here !== undefined &&
      !addressesHandle(here, call)
    )
      return undefined
    const where = placeId ?? "this Task's place"
    const named = `${call.serverId}.${call.toolName}`
    if (call.toolCallId === undefined)
      return failedCall(
        call,
        `${named} was called without a call id, so it was not sent to ${where}.`,
        true,
      )
    const given = decodePlaceArguments(call.arguments)
    if (Option.isNone(given))
      return failedCall(call, "MCP tool arguments must be a JSON object.", true)
    const request: Types.Mutable<PlaceCallRequest> = {
      toolCallId: call.toolCallId,
      toolName: call.modelToolName,
      operation: {
        kind: "mcp.call",
        server: { serverId: call.serverId },
        name: call.toolName,
        arguments: given.value,
        callId: call.toolCallId,
      },
    }
    if (placeId !== undefined) request.placeId = placeId
    if (call.place === undefined && placeId !== undefined)
      request.placeInUse = true
    const answered = await input.hostBridge
      .callPlace(request, {
        signal: call.signal ?? new AbortController().signal,
      })
      .catch((cause: unknown) => new Error(messageOf(cause)))
    if (answered instanceof Error)
      return failedCall(
        call,
        `interrupted: the call of ${named} in ${where} was cut off before its answer came back, so it may have run there; it is not run again. ${answered.message}`,
      )
    if (!answered.ok)
      return answered.code === "local"
        ? undefined
        : failedCall(call, answered.message)
    if (answered.answer.kind !== "mcp.call")
      return failedCall(
        call,
        `${where} answered ${named} with ${answered.answer.kind}.`,
      )
    const files = input.files
    const result =
      files === undefined
        ? answered.answer.result
        : await withStoredMcpFiles(answered.answer.result, files)
    return Option.match(decodeMcpToolCallResult(result), {
      onNone: () =>
        failedCall(
          call,
          `${where} returned an invalid MCP tool result for ${named}.`,
        ),
      onSome: (decoded) =>
        mcpToolCallToolResult({
          serverId: call.serverId,
          toolName: call.toolName,
          result: decoded,
        }),
    })
  }
}

export interface RunnerMcpProxyApi {
  readonly learnUnknownTools: (input: {
    readonly sandboxInput: McpProxySandboxInput
    readonly hostBridge: McpProxyHostBridge
  }) => Promise<McpToolsLearning>
  readonly createTools: (input: {
    readonly sandboxInput: McpProxySandboxInput
    readonly hostBridge: McpProxyHostBridge
    readonly files?: ToolFileStore
    readonly placeInUse: () => string | undefined
  }) => Array<{
    serverId: string
    tool: ProcessorToolDefinition
    mcpToolName?: string
    method?: string
  }>
}

export class RunnerMcpProxyService extends EffectContext.Service<
  RunnerMcpProxyService,
  RunnerMcpProxyApi
>()("@outer/invocation-runtime/RunnerMcpProxyService") {
  static readonly layer = Layer.effect(
    this,
    Effect.sync(() =>
      RunnerMcpProxyService.of({
        learnUnknownTools,
        createTools: ({ sandboxInput, hostBridge, files, placeInUse }) => {
          learnUnlistedServers({ sandboxInput, hostBridge })
          const publishedCallables = sandboxInput.publishedCallables ?? []
          const call = mcpThroughHost({ sandboxInput, hostBridge, files })
          return createMcpProxyTools({
            readMcp: async (read) => {
              const reply = await call({ kind: "read", read }, undefined)
              if (reply.kind !== "read")
                throw new Error("The gateway answered an MCP read with a call.")
              return reply.result
            },
            toolDefinitions: sandboxInput.mcpToolDefinitions?.map((tool) => ({
              ...tool,
              runsOnce: mcpToolRunsOnce({
                publishedCallables,
                serverId: tool.serverId,
                toolName: tool.name,
              }),
            })),
            resourceDefinitions: sandboxInput.mcpResourceDefinitions,
            promptDefinitions: sandboxInput.mcpPromptDefinitions,
            callTool: callThroughHost({ sandboxInput, call }),
            callInPlace: callInPlaceThroughHost({
              sandboxInput,
              hostBridge,
              files,
              placeInUse,
            }),
            runOnce: (runCall) =>
              runToolCallOnce({
                ...runCall,
                record: hostBridge.recordToolIntent,
              }),
          })
        },
      }),
    ),
  )
}
