import type { ProgramToolContract } from "@outer/services/execution-surface/runtime"
/* oxlint-disable typescript-eslint/no-unsafe-type-assertion, outer-anti-slop/require-safety-comment-for-type-assertion -- SAFETY: this host-owned registry is the admission and adaptation boundary for decoded tool inventories, Processor declarations, and execution-surface callables. */
import type {
  ProcessorHarnessToolDefinition,
  ProcessorToolConfiguration,
  ProcessorToolDefinition,
  ProcessorToolDescriptor,
  ProcessorToolInvocationContext,
  RuntimeToolBridge,
} from "@outer/processor"
import {
  outerTaskToolAddress,
  OuterTaskToolNames,
} from "@outer/gate/contracts/task-tools"
import { runToolCallOnce } from "@outer/invocation-runtime/host/tool-run-once"
import { toolResultText } from "@outer/utils/tool-result-text"
import { stableToolNameHash } from "@outer/tools/mcp-proxy"
import type { PublishedCallable } from "@outer/services/tool"
import {
  StoredToolFileSchema,
  TASK_FILE_IMAGE_PART,
} from "@outer/gate/contracts/task-files"
import { Option, Predicate, Schema } from "effect"
import type { SandboxRunInput } from "../types/index.js"
import type { AttemptToolDefinition } from "./invocation-session.js"
import {
  adaptProcessorToolToPiTool,
  isProcessorToolDefinition,
  type ProcessorToolInvocationContextFactory,
} from "./processor-contract.js"
import {
  hookedToolExecute,
  type ToolCallHook,
} from "@outer/invocation-runtime/host/tool-call-hooks"

type HostRegisteredToolDefinition =
  | ProcessorToolDefinition
  | AttemptToolDefinition

const HostRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const decodeHostRecordOption = Schema.decodeUnknownOption(HostRecordSchema)
const decodeJsonPayload = Schema.decodeUnknownOption(Schema.Json)
type HostRecord = Schema.Schema.Type<typeof HostRecordSchema>
type Mutable<Value> = {
  -readonly [Key in keyof Value]: Value[Key]
}
type MutableProcessorToolDescriptor = Mutable<ProcessorToolDescriptor>
type MutableProcessorToolDefinition = Mutable<ProcessorToolDefinition>
type MutableCallableInvocationRequest = Mutable<
  Parameters<NonNullable<RuntimeToolBridge["invokeCallableAndWait"]>>[0]
>
type SpaceIntentToolResult = {
  content: Array<
    | { type: "input_text"; text: string }
    | { type: "input_image"; imageUrl: string; mime: string }
  >
  details: HostRecord
  isError?: boolean
}

const CallableImagesSchema = Schema.Struct({
  output: Schema.Struct({
    result: Schema.Struct({
      content: Schema.Array(
        Schema.Union([
          Schema.Struct({
            type: Schema.Literal("image"),
            data: Schema.String,
            mimeType: Schema.String,
          }),
          Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
        ]),
      ),
    }),
  }),
})
const decodeCallableImages = Schema.decodeUnknownOption(CallableImagesSchema)

const MODEL_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/
const MODEL_TOOL_NAME_MAX_LENGTH = 64

export interface HostToolInventoryEntry {
  readonly program?: ProgramToolContract
  tool: HostRegisteredToolDefinition
  descriptor: ProcessorToolDescriptor
  policyEnabled: boolean
}

function cloneDescriptor(
  descriptor: ProcessorToolDescriptor,
): ProcessorToolDescriptor {
  return {
    ...descriptor,
  }
}

function createToolDescriptor(input: {
  tool: HostRegisteredToolDefinition
  source: ProcessorToolDescriptor["source"]
  enabled: boolean
  publishedCallable?: PublishedCallable
  callableAddress?: string
  serviceId?: string
  toolPackageId?: string
  toolPackageDisplayName?: string
  toolName?: string
}): ProcessorToolDescriptor {
  const callableChrome = input.publishedCallable?.chrome
  const displayName =
    callableChrome?.title?.trim() ||
    input.publishedCallable?.displayName?.trim() ||
    ("displayName" in input.tool && typeof input.tool.displayName === "string"
      ? input.tool.displayName.trim()
      : "")
  const processorTool = isProcessorToolDefinition(input.tool)
    ? input.tool
    : undefined
  let chrome:
    | Mutable<NonNullable<ProcessorToolDescriptor["chrome"]>>
    | undefined
  if (
    callableChrome?.icon ||
    callableChrome?.title ||
    callableChrome?.subtitle
  ) {
    chrome = {}
    if (callableChrome.icon) chrome.icon = callableChrome.icon
    if (callableChrome.title) chrome.title = callableChrome.title
    if (callableChrome.subtitle) chrome.subtitle = callableChrome.subtitle
  }
  const toolUi = callableChrome?.toolUi ?? processorTool?.toolUi

  const descriptor: MutableProcessorToolDescriptor = {
    name: input.tool.name,
    description: input.tool.description || "",
    source: input.source,
    enabled: input.enabled,
  }
  if (displayName) descriptor.displayName = displayName
  if (chrome) descriptor.chrome = chrome
  if (toolUi) descriptor.toolUi = toolUi
  if (input.serviceId) descriptor.serviceId = input.serviceId
  if (input.toolPackageId) descriptor.toolPackageId = input.toolPackageId
  if (input.toolPackageDisplayName) {
    descriptor.toolPackageDisplayName = input.toolPackageDisplayName
  }
  if (input.toolName) descriptor.toolName = input.toolName
  if (input.publishedCallable) {
    descriptor.callableAddress = input.publishedCallable.address
  } else if (input.callableAddress) {
    descriptor.callableAddress = input.callableAddress
  }
  return descriptor
}

const storedFilePart = Schema.toJsonSchemaDocument(StoredToolFileSchema).schema
const isDefinitionMap = Schema.is(HostRecordSchema)

function programOutputSchema(callable: PublishedCallable) {
  const output = callable.outputSchema
  if (
    callable.address !== outerTaskToolAddress(OuterTaskToolNames.taskFiles) ||
    output === undefined ||
    !isDefinitionMap(output.$defs) ||
    !Object.hasOwn(output.$defs, TASK_FILE_IMAGE_PART)
  )
    return output
  return {
    ...output,
    $defs: { ...output.$defs, [TASK_FILE_IMAGE_PART]: storedFilePart },
  }
}

function callableBundleId(callable: PublishedCallable): string | undefined {
  const publisher = callable.provenance.publisher
  return publisher.kind === "bundle" ? publisher.bundleId : undefined
}

function usesHostCallableBridge(callable: PublishedCallable): boolean {
  const publisher = callable.provenance.publisher
  return (
    publisher.kind === "space" ||
    (publisher.kind === "dynamic_source" &&
      publisher.sourceKind === "runtime_provider")
  )
}

function callableDynamicSourceId(
  callable: PublishedCallable,
): string | undefined {
  const publisher = callable.provenance.publisher
  return publisher.kind === "dynamic_source" ? publisher.sourceId : undefined
}

const structuredResult = Schema.decodeUnknownOption(
  Schema.Struct({
    anyOf: Schema.NonEmptyArray(Schema.Unknown),
  }),
)
const successfulResponse = Schema.decodeUnknownOption(
  Schema.Struct({
    properties: Schema.Struct({
      details: Schema.Struct({
        properties: Schema.Struct({ structuredContent: HostRecordSchema }),
      }),
    }),
  }),
)
function mcpProgram(
  method: string,
  callable?: PublishedCallable,
): ProgramToolContract {
  const schema = structuredResult(callable?.outputSchema)
  const success = Option.flatMap(schema, ({ anyOf }) =>
    successfulResponse(anyOf[0]),
  )
  if (Option.isNone(success)) return { method }
  return {
    method,
    result: {
      field: "structuredContent",
      schema: success.value.properties.details.properties.structuredContent,
    },
  }
}

function publishedCallableForTool(input: {
  publishedCallables?: readonly PublishedCallable[]
  toolPackageId?: string
  dynamicSourceId?: string
  toolName?: string
  tool: HostRegisteredToolDefinition
}): PublishedCallable | undefined {
  const publishedCallables = input.publishedCallables ?? []
  if (publishedCallables.length === 0) return undefined

  const candidateNames = new Set(
    [input.toolName, input.tool.name]
      .map((value) => value?.trim())
      .filter((value): value is string => Boolean(value)),
  )
  const candidates = publishedCallables.filter((callable) =>
    candidateNames.has(callable.name),
  )
  if (candidates.length === 0) return undefined

  const toolPackageId = input.toolPackageId?.trim()
  if (toolPackageId) {
    const packageMatch = candidates.find(
      (callable) => callableBundleId(callable) === toolPackageId,
    )
    if (packageMatch) return packageMatch
  }

  const dynamicSourceId = input.dynamicSourceId?.trim()
  if (dynamicSourceId) {
    const dynamicMatch = candidates.find(
      (callable) => callableDynamicSourceId(callable) === dynamicSourceId,
    )
    if (dynamicMatch) return dynamicMatch
  }

  return candidates[0]
}

function runtimeBridgeFromAttemptContext(
  context: ProcessorToolInvocationContext,
): RuntimeToolBridge | undefined {
  return (
    context as ProcessorToolInvocationContext & {
      readonly hostBridge?: RuntimeToolBridge
    }
  ).hostBridge
}

function spaceIntentToolResult(input: {
  readonly payload: unknown
  readonly isError?: boolean
}): SpaceIntentToolResult {
  const decoded = decodeHostRecordOption(input.payload)
  const details: HostRecord = Option.isSome(decoded)
    ? decoded.value
    : { value: input.payload }
  const parts = Option.match(decodeCallableImages(input.payload), {
    onNone: () => [],
    onSome: (decoded) =>
      decoded.output.result.content.some((part) => part.type === "image")
        ? decoded.output.result.content.map((part) =>
            part.type === "image"
              ? {
                  type: "input_image" as const,
                  imageUrl: `data:${part.mimeType};base64,${part.data}`,
                  mime: part.mimeType,
                }
              : { type: "input_text" as const, text: part.text },
          )
        : [],
  })
  const result: SpaceIntentToolResult = {
    content: [
      {
        type: "input_text" as const,
        text: Predicate.isString(details.text)
          ? details.text
          : parts.length === 0
            ? Option.match(decodeJsonPayload(input.payload), {
                onNone: () => JSON.stringify(input.payload) ?? "",
                onSome: toolResultText,
              })
            : Predicate.isString(details.summary)
              ? details.summary
              : (JSON.stringify({ summary: details.summary }) ?? ""),
      },
      ...parts,
    ],
    details,
  }
  if (input.isError) result.isError = true
  return result
}

function createHostCallableTool(
  callable: PublishedCallable,
): ProcessorToolDefinition | undefined {
  if (!usesHostCallableBridge(callable)) return undefined

  const tool: MutableProcessorToolDefinition = {
    kind: "outer_processor_tool",
    name: callable.name,
    description: callable.description,
    inputSchema: {
      jsonSchema: callable.inputSchema,
      parse(input: unknown) {
        const decoded = Schema.decodeUnknownOption(HostRecordSchema)(input)
        if (Option.isNone(decoded)) {
          return {
            success: false,
            issues: ["Space intent input must be an object."],
          }
        }
        return {
          success: true,
          data: decoded.value,
        }
      },
    },
    async execute(args, context) {
      const hostBridge = runtimeBridgeFromAttemptContext(context)
      if (!hostBridge?.invokeCallableAndWait) {
        return spaceIntentToolResult({
          payload: {
            error: {
              message:
                "Published callable invocation requires the host callable bridge.",
            },
          },
          isError: true,
        })
      }
      const invokeCallableAndWait = hostBridge.invokeCallableAndWait
      const request: MutableCallableInvocationRequest = {
        callable,
        arguments: args,
        sourceSpace: context.spaceSlug,
        toolCallId: context.toolCallId,
      }
      if (context.runId) request.runId = context.runId
      if (context.taskId) request.taskId = context.taskId
      if (context.attemptId) request.attemptId = context.attemptId
      if (context.threadId) request.threadId = context.threadId
      if (context.chatJid) request.chatJid = context.chatJid
      const toolCallId = context.toolCallId
      const invoke = (): Promise<
        | Awaited<ReturnType<typeof invokeCallableAndWait>>
        | { readonly refused: string }
      > => invokeCallableAndWait(request)
      const reply =
        toolCallId !== undefined
          ? await runToolCallOnce({
              record: hostBridge.recordToolIntent,
              toolCallId,
              toolName: callable.name,
              input: args,
              refused: (message) => ({ refused: message }),
              run: invoke,
            })
          : await invoke()
      if ("refused" in reply)
        return spaceIntentToolResult({
          payload: { error: { message: reply.refused, refused: true } },
          isError: true,
        })
      if (!reply.result.ok) {
        return spaceIntentToolResult({
          payload: {
            error: {
              message:
                reply.result.error?.message ??
                "Published callable invocation failed.",
              ...(reply.result.error?.details === undefined
                ? {}
                : { details: reply.result.error.details }),
            },
          },
          isError: true,
        })
      }
      const payload = reply.result.data ?? { status: "success" }
      if (reply.isError)
        return spaceIntentToolResult({
          payload:
            typeof payload === "object" &&
            payload !== null &&
            !Array.isArray(payload)
              ? { ...payload, refused: true }
              : {
                  error: {
                    message:
                      typeof payload === "string"
                        ? payload
                        : JSON.stringify(payload),
                    refused: true,
                  },
                },
          isError: true,
        })
      return spaceIntentToolResult({ payload })
    },
  }
  if (callable.displayName) tool.displayName = callable.displayName
  if (callable.effects) tool.effects = callable.effects
  return tool
}

function toAllowedNameSet(tools: Array<{ name: string }>): Set<string> {
  return new Set(tools.map((tool) => tool.name))
}

function baseModelToolName(name: string): string {
  const normalized = name
    .trim()
    .replaceAll(/[^a-zA-Z0-9_-]+/g, "_")
    .replaceAll(/_+/g, "_")
    .replaceAll(/^_+|_+$/g, "")

  return normalized || "tool"
}

function uniqueModelToolName(input: {
  name: string
  usedNames: Set<string>
}): string {
  const base = baseModelToolName(input.name)
  const needsHash =
    base !== input.name ||
    base.length > MODEL_TOOL_NAME_MAX_LENGTH ||
    input.usedNames.has(base)
  const hash = stableToolNameHash(input.name)
  const candidate = needsHash
    ? `${base.slice(0, MODEL_TOOL_NAME_MAX_LENGTH - hash.length - 1)}_${hash}`
    : base

  let unique = candidate
  let suffix = 2
  while (input.usedNames.has(unique)) {
    const nextSuffix = `_${suffix}`
    unique = `${candidate.slice(
      0,
      MODEL_TOOL_NAME_MAX_LENGTH - nextSuffix.length,
    )}${nextSuffix}`
    suffix += 1
  }

  input.usedNames.add(unique)
  return unique
}

function isModelSafeToolName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= MODEL_TOOL_NAME_MAX_LENGTH &&
    MODEL_TOOL_NAME_PATTERN.test(name)
  )
}

export function buildHostToolInventory(input: {
  callableRoster?: NonNullable<
    NonNullable<SandboxRunInput["threadPrompt"]>["processorExecutionCommit"]
  >["callableRoster"]
  allowedToolIds?: string[]
  publishedCallables?: readonly PublishedCallable[]
  mcpToolDefinitions?: SandboxRunInput["mcpToolDefinitions"]
  toolTools?: Array<{
    toolPackageId: string
    toolPackageDisplayName: string
    toolName: string
    tool: HostRegisteredToolDefinition
  }>
  mcpTools?: Array<{
    serverId: string
    tool: HostRegisteredToolDefinition
    mcpToolName?: string
    method?: string
  }>
}): HostToolInventoryEntry[] {
  const allowedToolIds = Array.isArray(input.allowedToolIds)
    ? new Set(
        input.allowedToolIds.map((toolId) => toolId.trim()).filter(Boolean),
      )
    : undefined
  const toolTools = input.toolTools ?? []
  const mcpTools = input.mcpTools ?? []
  const jobTools = new Set(
    input.mcpToolDefinitions?.flatMap((tool) =>
      tool.returnsJob ? [`${tool.serverId}\0${tool.name}`] : [],
    ),
  )
  const published = new Map<string, Map<string, PublishedCallable>>()
  for (const callable of input.publishedCallables ?? []) {
    const source = callableDynamicSourceId(callable)
    if (!source) continue
    const methods =
      published.get(source) ?? new Map<string, PublishedCallable>()
    methods.set(callable.name, callable)
    published.set(source, methods)
  }
  const allowedToolPackageTools = allowedToolIds
    ? toolTools.filter((entry) =>
        allowedToolIds.has(`${entry.toolPackageId}.${entry.toolName}`),
      )
    : toolTools
  const hostCallableToolEntries = (input.publishedCallables ?? []).flatMap(
    (callable) => {
      const tool = createHostCallableTool(callable)
      return tool ? [{ callable, tool }] : []
    },
  )
  const rawRegisteredNonMcpCustomTools = [
    ...allowedToolPackageTools.map((entry) => entry.tool),
    ...hostCallableToolEntries.map((entry) => entry.tool),
  ]
  const isAllowedToolPackageTool = (candidate: {
    toolPackageId: string
    toolName: string
  }) =>
    allowedToolPackageTools.some(
      (entry) =>
        entry.toolPackageId === candidate.toolPackageId &&
        entry.toolName === candidate.toolName,
    )
  const policyEnabledNonProcessorCustomNames = toAllowedNameSet(
    rawRegisteredNonMcpCustomTools,
  )
  const policyEnabledMcpNames = toAllowedNameSet(
    mcpTools.map((entry) => entry.tool),
  )

  return [
    ...toolTools.map(
      ({ toolPackageId, toolPackageDisplayName, toolName, tool }) => ({
        tool,
        descriptor: createToolDescriptor({
          tool,
          source: "tool",
          enabled:
            isAllowedToolPackageTool({ toolPackageId, toolName }) &&
            policyEnabledNonProcessorCustomNames.has(tool.name),
          publishedCallable: publishedCallableForTool({
            publishedCallables: input.publishedCallables,
            toolPackageId,
            toolName,
            tool,
          }),
          toolPackageId,
          toolPackageDisplayName,
          toolName,
        }),
        policyEnabled:
          isAllowedToolPackageTool({ toolPackageId, toolName }) &&
          policyEnabledNonProcessorCustomNames.has(tool.name),
      }),
    ),
    ...hostCallableToolEntries.map(({ callable, tool }) => ({
      program: {
        method: callable.name,
        result: {
          field:
            callable.provenance.publisher.kind === "dynamic_source"
              ? ("callable" as const)
              : ("details" as const),
          schema: programOutputSchema(callable),
        },
      },
      tool,
      descriptor: createToolDescriptor({
        tool,
        source: "tool",
        enabled: policyEnabledNonProcessorCustomNames.has(tool.name),
        publishedCallable: callable,
      }),
      policyEnabled: policyEnabledNonProcessorCustomNames.has(tool.name),
    })),
    ...mcpTools.map(({ serverId, tool, method }) => {
      const callable = method ? published.get(serverId)?.get(method) : undefined
      const program = mcpProgram(method ?? tool.name, callable)
      return {
        tool,
        program:
          method && jobTools.has(`${serverId}\0${method}`)
            ? { ...program, returnsJob: true as const }
            : program,
        descriptor: createToolDescriptor({
          tool,
          source: "mcp" as const,
          enabled: policyEnabledMcpNames.has(tool.name),
          ...(callable && { callableAddress: callable.address }),
          serviceId: serverId,
        }),
        policyEnabled: policyEnabledMcpNames.has(tool.name),
      }
    }),
  ]
}

export function buildBoundedHostToolInventory(
  input: Parameters<typeof buildHostToolInventory>[0] & {
    readonly boundary: SandboxRunInput["processorToolBoundary"]
  },
): HostToolInventoryEntry[] {
  const { boundary, ...inventory } = input
  if (boundary !== "callables_only") return buildHostToolInventory(inventory)
  return buildHostToolInventory({ ...inventory, toolTools: [] })
}

export function applyToolConfiguration(
  entries: HostToolInventoryEntry[],
  configuration: ProcessorToolConfiguration | undefined,
): HostToolInventoryEntry[] {
  const toggles = configuration?.tools
  if (!toggles || Object.keys(toggles).length === 0) {
    return entries.map((entry) => ({
      ...entry,
      descriptor: cloneDescriptor(entry.descriptor),
    }))
  }

  return entries.map((entry) => {
    const requested = toggles[entry.descriptor.name]
    const nextEnabled =
      typeof requested === "boolean"
        ? requested
          ? entry.policyEnabled
          : false
        : entry.descriptor.enabled

    return {
      ...entry,
      descriptor: {
        ...entry.descriptor,
        enabled: nextEnabled,
      },
    }
  })
}

export function normalizeToolInventoryForModel(
  entries: HostToolInventoryEntry[],
): HostToolInventoryEntry[] {
  const usedNames = new Set<string>()

  return entries.map((entry) => {
    const originalName = entry.tool.name
    const modelName =
      isModelSafeToolName(originalName) && !usedNames.has(originalName)
        ? originalName
        : uniqueModelToolName({ name: originalName, usedNames })

    if (modelName === originalName) {
      usedNames.add(modelName)
      return entry
    }

    return {
      ...entry,
      tool: {
        ...entry.tool,
        name: modelName,
      } as HostRegisteredToolDefinition,
      descriptor: {
        ...entry.descriptor,
        name: modelName,
        toolName: entry.descriptor.toolName || originalName,
      },
    }
  })
}

export function adaptEnabledToolsForSession(
  entries: HostToolInventoryEntry[],
  input: {
    toolCallHook: ToolCallHook
    createAttemptContext?: ProcessorToolInvocationContextFactory
  },
): AttemptToolDefinition[] {
  return entries
    .filter((entry) => entry.descriptor.enabled)
    .map((entry) => {
      const adapted = isProcessorToolDefinition(entry.tool)
        ? adaptProcessorToolToPiTool(entry.tool, {
            createAttemptContext: input.createAttemptContext,
          })
        : entry.tool
      const execute = adapted.execute
      return execute === undefined
        ? adapted
        : {
            ...adapted,
            execute: hookedToolExecute({
              hook: input.toolCallHook,
              toolName: adapted.name,
              execute,
            }),
          }
    })
}

export function harnessToolPort(input: {
  readonly toolInventory: ReadonlyArray<HostToolInventoryEntry>
  readonly tools: ReadonlyArray<AttemptToolDefinition>
}) {
  const exposures = new Map(
    input.toolInventory.flatMap((entry) =>
      entry.descriptor.exposure === undefined
        ? []
        : [[entry.descriptor.name, entry.descriptor.exposure] as const],
    ),
  )
  return input.tools.map((tool): ProcessorHarnessToolDefinition => {
    const exposure = exposures.get(tool.name)
    return exposure === undefined ? tool : { ...tool, exposure }
  })
}
