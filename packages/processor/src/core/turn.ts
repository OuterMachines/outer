import { makeAttachmentID, type PartRole } from "@outer/transcript"
import {
  toolChromeMetadataSchema,
  toolUiDescriptorMetadataSchema,
  toolUiPartMetadataSchema,
} from "@outer/utils"
import { Effect, Option, Predicate, Schema } from "effect"
import {
  mergeAssistantTextProviderMetadata as mergeProviderMetadata,
  decodeAssistantTextProviderMetadata as normalizeProviderMetadata,
  resolveAssistantTextRole,
} from "./assistant-text-metadata.js"
import {
  decodeProcessorModelContentOption,
  type ProcessorModelContent,
} from "./model-content.js"
import {
  makeProcessorTranscriptComposer,
  type TranscriptComposerImageAttachment,
} from "./transcript-composer.js"
import { ProcessorUnknownRecordSchema } from "./types.js"
import type {
  ProcessorPlainValue,
  ProcessorActiveAssistantItem,
  ProcessorStreamAssistantMessage,
  ProcessorStreamEvent,
  ProcessorStreamReasoningPart,
  ProcessorStreamSessionPart,
  ProcessorStreamTextPart,
  ProcessorStreamToolPart,
  ProcessorStreamUserItem,
  ProcessorThreadPrompt,
  ProcessorToolDescriptor,
  ProcessorToolPartMetadata,
  ProcessorTurnStreamState,
  ProcessorUserMessagePart,
  ProcessorUnknownRecord,
} from "./types.js"

export const OUTER_MCP_SERVER_NAME = "outer"
export const OUTER_MCP_TOOL_PREFIX = `mcp__${OUTER_MCP_SERVER_NAME}__`
export const OUTER_MCP_GENERATED_CALL_PREFIX = `${OUTER_MCP_SERVER_NAME}-mcp:`
export const OUTER_DEFERRED_MCP_SERVER_NAME = "outer_deferred"
export const OUTER_DEFERRED_MCP_TOOL_PREFIX = `mcp__${OUTER_DEFERRED_MCP_SERVER_NAME}__`

function transcriptToolName(name: string) {
  return name.startsWith(OUTER_MCP_TOOL_PREFIX) &&
    name.length > OUTER_MCP_TOOL_PREFIX.length
    ? name.slice(OUTER_MCP_TOOL_PREFIX.length)
    : name
}

const UNKNOWN_MODEL_ID = "unknown"
const UNKNOWN_PROVIDER_ID = "unknown"

const CONTEXT_COMPACTION_TOOL_NAME = "context_compaction"
const CONTEXT_COMPACTION_TOOL_CALL_ID = "outer_context_compaction"
const ToolResultContentEnvelopeSchema = Schema.Union([
  Schema.Struct({
    content: Schema.Array(Schema.Unknown),
  }),
  Schema.Struct({
    ok: Schema.Literal(true),
    data: Schema.Struct({
      content: Schema.Array(Schema.Unknown),
    }),
  }),
])
const decodeToolResultContentEnvelopeOption = Schema.decodeUnknownOption(
  ToolResultContentEnvelopeSchema,
)
const PiToolResultContentSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("image"),
    data: Schema.NonEmptyString,
    mimeType: Schema.NonEmptyString,
  }),
])
const decodePiToolResultContentOption = Schema.decodeUnknownOption(
  PiToolResultContentSchema,
)

type BufferedAssistantTextDisposition = "pending" | "stream"

const decodeProcessorRecordOption = Schema.decodeUnknownOption(
  ProcessorUnknownRecordSchema,
)

interface ProcessorSessionEventProcessor {
  handleEvent(event: ProcessorPlainValue): void
  getAssistantText(): string
  getAssistantError(): string | undefined
}

interface ProcessorProgrammaticTurnEmitter {
  beginReasoningPart(input: {
    contentIndex: number
    timestamp?: number
    metadata?: ProcessorUnknownRecord
  }): void
  appendReasoningDelta(input: {
    delta: string
    contentIndex: number
    timestamp?: number
    metadata?: ProcessorUnknownRecord
  }): void
  completeReasoningPart(input: {
    content?: string
    contentIndex: number
    timestamp?: number
    metadata?: ProcessorUnknownRecord
  }): void
  beginTextPart(input: {
    contentIndex: number
    timestamp?: number
    metadata?: ProcessorUnknownRecord
  }): void
  appendTextDelta(input: {
    delta: string
    contentIndex: number
    timestamp?: number
    metadata?: ProcessorUnknownRecord
  }): void
  completeTextPart(input: {
    content?: string
    contentIndex: number
    timestamp?: number
    metadata?: ProcessorUnknownRecord
  }): void
  beginToolCall(input: {
    toolCallID: string
    toolName: string
    args: ProcessorUnknownRecord
    contentIndex: number
    title?: string
    timestamp?: number
  }): void
  completeToolCall(input: {
    toolCallID: string
    toolName: string
    args?: ProcessorUnknownRecord
    result: ProcessorPlainValue
    contentIndex: number
    isError?: boolean
    title?: string
    timestamp?: number
  }): void
  completeAssistantMessage(input?: { timestamp?: number }): void
}

function asObject(
  value: ProcessorPlainValue,
): ProcessorUnknownRecord | undefined {
  const decoded = decodeProcessorRecordOption(value)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function asArray(value: ProcessorPlainValue): ProcessorPlainValue[] {
  return Array.isArray(value) ? value : []
}

function toString(value: ProcessorPlainValue): string | undefined {
  if (Predicate.isString(value)) return value
  return undefined
}

function toNumber(value: ProcessorPlainValue): number | undefined {
  if (Predicate.isNumber(value) && Number.isFinite(value)) {
    return value
  }
  if (Predicate.isString(value)) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function normalizeTimestamp(
  value: ProcessorPlainValue,
  fallback = Date.now(),
): number {
  const parsed = toNumber(value)
  if (parsed === undefined) return fallback

  const normalized = Math.max(0, Math.trunc(parsed))

  if (normalized >= 1_000_000_000_000_000_000) {
    return Math.trunc(normalized / 1_000_000)
  }

  if (normalized >= 1_000_000_000_000_000) {
    return Math.trunc(normalized / 1_000)
  }

  if (normalized < 100_000_000_000) {
    return normalized * 1_000
  }

  return normalized
}

function normalizeTurnPromptParts(input: {
  prompt?: string | undefined
  promptParts?: readonly ProcessorUserMessagePart[] | undefined
}): readonly ProcessorUserMessagePart[] | undefined {
  if (input.promptParts && input.promptParts.length > 0) {
    const parts = input.promptParts
      .map((part): ProcessorUserMessagePart | undefined => {
        if (part.type === "text") {
          return part.text.length > 0
            ? { type: "text", text: part.text }
            : undefined
        }
        if (part.type === "input_text") {
          return part.text.length > 0
            ? { type: "input_text", text: part.text }
            : undefined
        }
        if (part.type === "processor") {
          return part.name.length > 0
            ? {
                type: "processor",
                name: part.name,
                ...(part.path ? { path: part.path } : undefined),
                ...(part.resolverId
                  ? { resolverId: part.resolverId }
                  : undefined),
                ...(part.source ? { source: part.source } : undefined),
              }
            : undefined
        }
        if (part.type === "mention") {
          return part.name.length > 0 && part.path.length > 0
            ? {
                type: "mention",
                name: part.name,
                path: part.path,
                ...(part.resolverId
                  ? { resolverId: part.resolverId }
                  : undefined),
                ...(part.source ? { source: part.source } : undefined),
              }
            : undefined
        }
        if (part.type === "input_image") {
          return part.imageUrl.length > 0 && part.mime.length > 0
            ? {
                type: "input_image",
                imageUrl: part.imageUrl,
                mime: part.mime,
                ...(part.detail ? { detail: part.detail } : undefined),
              }
            : undefined
        }
        if (part.type === "attachment") {
          return part.attachmentId.length > 0
            ? {
                type: "attachment",
                attachmentId: part.attachmentId,
                kind: part.kind,
                mime: part.mime,
                ...(part.filename ? { filename: part.filename } : undefined),
                ...(part.url ? { url: part.url } : undefined),
                ...(part.source !== undefined
                  ? { source: part.source }
                  : undefined),
              }
            : undefined
        }
        if (!part.mime || !part.url) return undefined
        return {
          type: "file",
          mime: part.mime,
          url: part.url,
          ...(part.hostUrl ? { hostUrl: part.hostUrl } : undefined),
          ...(part.filename ? { filename: part.filename } : undefined),
        }
      })
      .filter((part): part is ProcessorUserMessagePart => part !== undefined)
    if (parts.length > 0) return parts
  }

  if (input.prompt && input.prompt.length > 0) {
    return [{ type: "text", text: input.prompt }]
  }

  return undefined
}

function buildToolPartMetadataByToolName(
  toolDescriptors?: readonly ProcessorToolDescriptor[],
): Map<string, ProcessorToolPartMetadata> {
  const metadataByToolName = new Map<string, ProcessorToolPartMetadata>()

  for (const descriptor of toolDescriptors ?? []) {
    const descriptorToolUiResult = Schema.decodeUnknownOption(
      toolUiDescriptorMetadataSchema,
    )(descriptor.toolUi)
    const descriptorToolUi = Option.isSome(descriptorToolUiResult)
      ? descriptorToolUiResult.value
      : undefined
    const pluginId = descriptor.pluginId?.trim()
    const serviceId = descriptor.serviceId?.trim()
    const descriptorChromeResult = Schema.decodeUnknownOption(
      toolChromeMetadataSchema,
    )(descriptor.chrome)
    const descriptorChrome = Option.isSome(descriptorChromeResult)
      ? descriptorChromeResult.value
      : undefined
    const displayName =
      descriptor.displayName?.trim() || descriptorChrome?.title?.trim()
    const displaySubtitle = descriptorChrome?.subtitle?.trim()
    const displayIcon = descriptorChrome?.icon?.trim()
    const toolUiCandidate = descriptorToolUi
      ? {
          ...descriptorToolUi,
          ...(pluginId ? { pluginId } : undefined),
          ...(serviceId ? { serviceId } : undefined),
        }
      : undefined
    const toolUiResult = Schema.decodeUnknownOption(toolUiPartMetadataSchema)(
      toolUiCandidate,
    )
    const toolUi =
      Option.isSome(toolUiResult) && Object.keys(toolUiResult.value).length > 0
        ? toolUiResult.value
        : undefined

    if (
      !toolUi &&
      !displayName &&
      !displaySubtitle &&
      !displayIcon &&
      !descriptorChrome
    ) {
      continue
    }

    metadataByToolName.set(descriptor.name, {
      ...(displayName ? { title: displayName } : undefined),
      ...(displaySubtitle ? { subtitle: displaySubtitle } : undefined),
      ...(displayIcon ? { icon: displayIcon } : undefined),
      ...(descriptorChrome ? { chrome: descriptorChrome } : undefined),
      ...(toolUi ? { toolUi } : undefined),
    })
  }

  return metadataByToolName
}

function applyToolPartMetadata(input: {
  state: ProcessorTurnStreamState
  part: ProcessorStreamToolPart
  toolName: string
}): void {
  const metadata = input.state.toolPartMetadataByToolName.get(input.toolName)
  const existingMetadata = asObject(input.part.metadata)
  const preservedMetadata = existingMetadata
    ? Object.fromEntries(
        Object.entries(existingMetadata).filter(([key]) => key !== "toolUi"),
      )
    : {}

  if (!metadata) {
    input.part.metadata =
      Object.keys(preservedMetadata).length > 0 ? preservedMetadata : undefined
    return
  }

  input.part.metadata = {
    ...preservedMetadata,
    ...metadata,
  }
}

function classifyBufferedAssistantText(
  value: string,
): BufferedAssistantTextDisposition {
  const trimmed = value.trimStart()
  if (!trimmed) return "pending"
  return "stream"
}

function normalizeToolInput(
  value: ProcessorPlainValue,
): ProcessorUnknownRecord {
  const record = asObject(value)
  return record || {}
}

function normalizeToolMetadata(
  value: ProcessorPlainValue,
): ProcessorUnknownRecord {
  const record = asObject(value)
  return record || {}
}

function readToolMetadataTitle(value: ProcessorPlainValue): string | undefined {
  const record = asObject(value)
  const title = toString(record?.title)?.trim()
  return title || undefined
}

function readToolPartMetadataTitle(
  value: ProcessorStreamToolPart["metadata"],
): string | undefined {
  return readToolMetadataTitle(value)
}

function resolveToolStateTitle(input: {
  explicitTitle?: ProcessorPlainValue
  result?: ProcessorPlainValue
  existingPart?: ProcessorStreamToolPart
}): string | undefined {
  const explicitTitle = toString(input.explicitTitle)?.trim()
  if (explicitTitle) {
    return explicitTitle
  }

  const resultRecord = asObject(input.result)
  const resultTitle = toString(resultRecord?.title)?.trim()
  if (resultTitle) {
    return resultTitle
  }

  const resultDetailsTitle = readToolMetadataTitle(resultRecord?.details)
  if (resultDetailsTitle) {
    return resultDetailsTitle
  }

  const existingPart = input.existingPart
  if (existingPart) {
    const existingStateTitle =
      existingPart.state.status === "pending" ||
      existingPart.state.status === "completed" ||
      existingPart.state.status === "error"
        ? toString(existingPart.state.title)?.trim()
        : undefined
    if (existingStateTitle) {
      return existingStateTitle
    }

    const metadataTitle = readToolPartMetadataTitle(existingPart.metadata)
    if (metadataTitle) {
      return metadataTitle
    }
  }

  return undefined
}

function toRawToolInput(value: ProcessorPlainValue): string {
  try {
    return JSON.stringify(value)
  } catch {
    return "{}"
  }
}

function mapStopReasonToFinish(
  stopReason: ProcessorPlainValue,
): string | undefined {
  const value = toString(stopReason)
  if (!value) return undefined
  if (value === "toolUse") return "tool-calls"
  if (value === "aborted") return "unknown"
  return value
}

function resolveAssistantErrorMessage(
  value: ProcessorPlainValue,
  depth = 0,
): string | undefined {
  if (depth > 4) return undefined

  if (typeof value === "string") {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : undefined
  }

  const record = asObject(value)
  if (!record) return undefined

  const directErrorMessage = toString(record.errorMessage)?.trim()
  if (directErrorMessage) return directErrorMessage

  for (const key of ["error", "data"] as const) {
    const nested = record[key]
    if (typeof nested === "string") {
      const trimmed = nested.trim()
      if (trimmed) return trimmed
      continue
    }

    const nestedMessage = resolveAssistantErrorMessage(nested, depth + 1)
    if (nestedMessage) return nestedMessage
  }

  const messageValue = record.message
  const shouldTrustMessageString =
    depth > 0 ||
    toString(record.stopReason) === "error" ||
    Boolean(record.error) ||
    Boolean(record.data) ||
    Boolean(toString(record.type)?.includes("error")) ||
    Boolean(toString(record.code)?.includes("error"))
  if (typeof messageValue === "string") {
    const trimmed = messageValue.trim()
    if (trimmed && shouldTrustMessageString) return trimmed
  } else {
    const nestedMessage = resolveAssistantErrorMessage(messageValue, depth + 1)
    if (nestedMessage) return nestedMessage
  }

  if (toString(record.stopReason) === "error") {
    return "Assistant turn failed"
  }

  return undefined
}

function nextItemID(state: ProcessorTurnStreamState, prefix: string): string {
  state.messageCount += 1
  return `message_${prefix}_${state.messageCount}`
}

function nextPartID(state: ProcessorTurnStreamState, prefix: string): string {
  state.partCount += 1
  return `part_${prefix}_${state.partCount}`
}

function buildToolResultText(value: ProcessorPlainValue): string {
  if (typeof value === "string") return value

  const record = asObject(value)
  if (!record) {
    if (value === null || value === undefined) return ""
    try {
      return JSON.stringify(value)
    } catch {
      return Predicate.isBigInt(value) ? value.toString() : ""
    }
  }

  const content = toolResultContent(value)
  if (content.length > 0) {
    return content
      .flatMap((item) => {
        switch (item.type) {
          case "input_text":
            return [item.text]
          case "input_image":
            return [`[image:${item.mime || "image"}]`]
        }
        return item satisfies never
      })
      .join("\n")
  }

  if (typeof record.output === "string") {
    return record.output
  }

  try {
    return JSON.stringify(record)
  } catch {
    return ""
  }
}

function toolResultContent(
  value: ProcessorPlainValue,
): readonly ProcessorModelContent[] {
  const decoded = decodeToolResultContentEnvelopeOption(value)
  if (Option.isNone(decoded)) return []
  const envelope = decoded.value
  const content =
    "content" in envelope ? envelope.content : envelope.data.content
  return content.flatMap(toolResultContentItem)
}

function toolResultContentItem(
  item: ProcessorPlainValue,
): readonly ProcessorModelContent[] {
  const decodedContent = decodeProcessorModelContentOption(item)
  if (Option.isSome(decodedContent)) return [decodedContent.value]
  const piContent = decodePiToolResultContentOption(item)
  if (Option.isNone(piContent)) return []
  const content = piContent.value
  return content.type === "text"
    ? [{ type: "input_text", text: content.text }]
    : [
        {
          type: "input_image",
          imageUrl: `data:${content.mimeType};base64,${content.data}`,
          mime: content.mimeType,
        },
      ]
}

function toolResultImages(
  value: ProcessorPlainValue,
): Array<{ mime: string; url: string }> {
  const seen = new Set<string>()
  const result: Array<{ mime: string; url: string }> = []

  for (const item of toolResultContent(value)) {
    if (item.type !== "input_image") continue

    const mime = item.mime || "image/png"
    const url = item.imageUrl

    if (!url) continue
    const key = `${mime}:${url}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ mime, url })
  }

  return result
}

function seedStreamStateFromMessages(
  state: ProcessorTurnStreamState,
  messages: readonly ProcessorPlainValue[],
): void {
  const pendingToolCalls = new Set<string>()

  for (const message of messages) {
    const entry = asObject(message)
    if (!entry) continue

    const role = toString(entry.role)
    if (!role) continue

    if (role === "user") {
      const itemID = nextItemID(state, "user")
      state.lastItemID = itemID
      state.lastUserItemID = itemID

      const content = entry.content
      if (typeof content === "string") {
        nextPartID(state, "text")
      } else {
        for (const item of asArray(content)) {
          const contentItem = asObject(item)
          const contentType = toString(contentItem?.type)
          if (contentType === "text" || contentType === "input_text") {
            nextPartID(state, "text")
            continue
          }
          if (contentType === "file" || contentType === "input_image") {
            nextPartID(state, "file")
          }
        }
      }
      continue
    }

    if (role === "assistant") {
      const itemID = nextItemID(state, "assistant")
      state.lastItemID = itemID

      for (const item of asArray(entry.content)) {
        const contentItem = asObject(item)
        const contentType = toString(contentItem?.type)
        if (contentType === "text") {
          nextPartID(state, "text")
          continue
        }
        if (contentType === "thinking") {
          nextPartID(state, "reasoning")
          continue
        }
        if (contentType === "toolCall") {
          nextPartID(state, "tool")
          const callID = toString(contentItem?.id)
          if (callID) {
            pendingToolCalls.add(callID)
          }
        }
      }
      continue
    }

    if (role === "toolCall") {
      const itemID = nextItemID(state, "assistant")
      state.lastItemID = itemID
      nextPartID(state, "tool")
      continue
    }

    if (role === "toolResult") {
      const toolCallID = toString(entry.toolCallId)
      const images = asArray(entry.content).filter((item) => {
        const contentItem = asObject(item)
        const contentType = toString(contentItem?.type)
        return contentType === "input_image"
      })
      if (toolCallID && pendingToolCalls.has(toolCallID)) {
        pendingToolCalls.delete(toolCallID)
        for (const _ of images) {
          nextPartID(state, "file")
        }
        continue
      }

      const itemID = nextItemID(state, "assistant")
      state.lastItemID = itemID
      nextPartID(state, "tool")
      for (const _ of images) {
        nextPartID(state, "file")
      }
    }
  }
}

function createAssistantInfo(input: {
  state: ProcessorTurnStreamState
  assistant: ProcessorActiveAssistantItem
  message?: ProcessorPlainValue
  completed?: boolean
  completedTimestamp?: ProcessorPlainValue
}): ProcessorStreamAssistantMessage {
  const message = asObject(input.message)
  const usage = asObject(message?.usage)
  const usageCost = asObject(usage?.cost)

  const inputTokens = toNumber(usage?.input) ?? 0
  const outputTokens = toNumber(usage?.output) ?? 0
  const cacheRead = toNumber(usage?.cacheRead) ?? 0
  const cacheWrite = toNumber(usage?.cacheWrite) ?? 0
  const totalTokens =
    toNumber(usage?.totalTokens) ??
    inputTokens + outputTokens + cacheRead + cacheWrite
  const createdAt = normalizeTimestamp(input.assistant.createdAt)
  const completedAt = input.completed
    ? Math.max(
        normalizeTimestamp(
          input.completedTimestamp ?? message?.timestamp,
          Date.now(),
        ),
        createdAt,
      )
    : undefined
  const errorMessage = toString(message?.errorMessage)

  return {
    id: input.assistant.itemID,
    kind: "model_response",
    role: "assistant",
    time: {
      created: createdAt,
      ...(typeof completedAt === "number"
        ? { completed: completedAt }
        : undefined),
    },
    parentID: input.assistant.parentID,
    modelID: toString(message?.model) || UNKNOWN_MODEL_ID,
    providerID: toString(message?.provider) || UNKNOWN_PROVIDER_ID,
    path: {
      cwd: "",
      root: "",
    },
    cost: toNumber(usageCost?.total) ?? 0,
    tokens: {
      total: totalTokens,
      input: inputTokens,
      output: outputTokens,
      reasoning: 0,
      cache: {
        read: cacheRead,
        write: cacheWrite,
      },
    },
    ...(mapStopReasonToFinish(message?.stopReason)
      ? {
          finish: mapStopReasonToFinish(message?.stopReason),
        }
      : undefined),
    ...(errorMessage
      ? {
          error: {
            name: "UnknownError",
            data: {
              message: errorMessage,
            },
          },
        }
      : undefined),
  }
}

function createUserInfo(input: {
  state: ProcessorTurnStreamState
  itemID: string
  createdAt: number
  threadPrompt?: ProcessorThreadPrompt | undefined
}): ProcessorStreamUserItem {
  const threadPrompt = input.threadPrompt
  const promptCreatedAt =
    typeof threadPrompt?.createdAt === "number" &&
    Number.isFinite(threadPrompt.createdAt)
      ? threadPrompt.createdAt
      : input.createdAt
  return {
    id: input.itemID,
    role: "user",
    time: {
      created: promptCreatedAt,
    },
    model: threadPrompt?.model
      ? {
          providerID: threadPrompt.model.providerId,
          modelID: threadPrompt.model.modelId,
        }
      : {
          providerID: UNKNOWN_PROVIDER_ID,
          modelID: UNKNOWN_MODEL_ID,
        },
    ...(threadPrompt?.variant
      ? {
          variant: threadPrompt.variant,
        }
      : undefined),
    ...(typeof threadPrompt?.crawl === "boolean"
      ? {
          crawl: threadPrompt.crawl,
        }
      : undefined),
  }
}

function nextTranscriptContentIndex(assistant: ProcessorActiveAssistantItem) {
  let maxIndex = -1
  for (const index of assistant.partsByIndex.keys()) {
    maxIndex = Math.max(maxIndex, index)
  }
  return maxIndex + 1
}

function nextTranscriptContentIndexAfter(
  assistant: ProcessorActiveAssistantItem,
  contentIndex: number,
) {
  let nextIndex = Math.max(
    contentIndex + 1,
    nextTranscriptContentIndex(assistant),
  )
  while (assistant.partsByIndex.has(nextIndex)) {
    nextIndex += 1
  }
  return nextIndex
}

export function createTurnStreamState(input: {
  turnID: string
  existingMessages: readonly ProcessorPlainValue[]
  prompt?: string
  promptParts?: readonly ProcessorUserMessagePart[]
  transcriptPromptParts?: readonly ProcessorUserMessagePart[]
  threadPrompt?: ProcessorThreadPrompt
  toolDescriptors?: readonly ProcessorToolDescriptor[]
}): ProcessorTurnStreamState {
  const turnID = input.turnID.trim()
  const promptParts = normalizeTurnPromptParts({
    prompt: input.prompt,
    promptParts: input.transcriptPromptParts ?? input.promptParts,
  })
  const state: ProcessorTurnStreamState = {
    turnID: turnID.startsWith("turn:") ? turnID : `turn:${turnID}`,
    messageCount: 0,
    partCount: 0,
    transcriptTurnStarted: false,
    transcriptTurnCompleted: false,
    transcriptNextItemIndex: 0,
    transcriptItemsByItemID: new Map(),
    transcriptPartsByPartID: new Map(),
    ...(input.threadPrompt
      ? {
          currentTurnThreadPrompt: input.threadPrompt,
          pendingThreadPrompt: input.threadPrompt,
        }
      : undefined),
    ...(promptParts
      ? {
          currentTurnPromptParts: promptParts,
          pendingPromptParts: promptParts,
        }
      : undefined),
    pendingToolParts: new Map(),
    toolPartMetadataByToolName: buildToolPartMetadataByToolName(
      input.toolDescriptors,
    ),
  }

  seedStreamStateFromMessages(state, input.existingMessages)
  if (input.threadPrompt?.itemId) {
    state.lastUserItemID = input.threadPrompt.itemId
  }
  return state
}

export function createSessionEventProcessor(input: {
  state: ProcessorTurnStreamState
  emitStreamEvent?: (event: ProcessorStreamEvent) => void
}): ProcessorSessionEventProcessor {
  let assistantText = ""
  let assistantError: string | undefined
  let compactionAssistantItemID: string | undefined

  const mergeAssistantMessagePayload = (
    previous: ProcessorUnknownRecord | undefined,
    nextValue: ProcessorPlainValue,
  ): ProcessorUnknownRecord | undefined => {
    const next = asObject(nextValue)
    if (!next) return previous
    if (!previous) return { ...next }

    const previousUsage = asObject(previous.usage)
    const nextUsage = asObject(next.usage)
    const previousUsageCost = asObject(previousUsage?.cost)
    const nextUsageCost = asObject(nextUsage?.cost)

    return {
      ...previous,
      ...next,
      ...(previousUsage || nextUsage
        ? {
            usage: {
              ...previousUsage,
              ...nextUsage,
              ...(previousUsageCost || nextUsageCost
                ? {
                    cost: {
                      ...previousUsageCost,
                      ...nextUsageCost,
                    },
                  }
                : undefined),
            },
          }
        : undefined),
    }
  }

  const rememberAssistantMessagePayload = (
    assistant: ProcessorActiveAssistantItem,
    message?: ProcessorPlainValue,
  ): void => {
    assistant.latestMessagePayload = mergeAssistantMessagePayload(
      assistant.latestMessagePayload,
      message,
    )

    const errorMessage = resolveAssistantErrorMessage(message)
    if (errorMessage) {
      assistantError = errorMessage
    }
  }

  const transcriptComposer = Effect.runSync(
    makeProcessorTranscriptComposer({
      state: input.state,
      emit: (event) => input.emitStreamEvent?.(event),
      nextPartID: (prefix) => nextPartID(input.state, prefix),
      createAssistantInfo: (payload) =>
        createAssistantInfo({
          state: input.state,
          ...payload,
        }),
    }),
  )
  const ensureTranscriptItem = transcriptComposer.ensureItem
  const emitTranscriptItemCompleted = transcriptComposer.completeItem
  const emitTranscriptItemMetadataUpdated =
    transcriptComposer.updateItemMetadata
  const ensureTranscriptPart = transcriptComposer.ensurePart
  const emitTranscriptText = transcriptComposer.appendText
  const emitTranscriptPartSnapshot = transcriptComposer.snapshotPart

  const emitTranscriptPartCompleted = transcriptComposer.completePart
  const emitUserPromptTranscriptParts = transcriptComposer.emitUserPromptParts
  const emitTranscriptTurnCompleted = transcriptComposer.completeTurn

  const assistantHasVisibleTranscriptPart = (
    assistant: ProcessorActiveAssistantItem,
  ): boolean => {
    for (const part of assistant.partsByIndex.values()) {
      if (transcriptComposer.isVisiblePart(part)) return true
    }
    return false
  }

  const isAwaitingToolResultPart = (
    part: ProcessorStreamSessionPart,
  ): boolean => {
    if (part.type === "tool") {
      return (
        part.state.status === "pending" &&
        input.state.pendingToolParts.has(part.callID)
      )
    }
    return false
  }

  const assistantHasPendingToolResultParts = (
    assistant: ProcessorActiveAssistantItem,
  ): boolean => {
    for (const pending of input.state.pendingToolParts.values()) {
      if (pending.part.itemID === assistant.itemID) return true
    }
    return false
  }

  const clearFinalizedAssistantWhenSettled = (
    assistant: ProcessorActiveAssistantItem,
  ): void => {
    if (input.state.currentAssistant !== assistant) return
    if (!assistant.finalInfoEmitted) return
    if (assistantHasPendingToolResultParts(assistant)) return
    input.state.currentAssistant = undefined
  }

  const completeOpenAssistantTranscriptParts = (
    assistant: ProcessorActiveAssistantItem,
  ): void => {
    for (const part of assistant.partsByIndex.values()) {
      const state = input.state.transcriptPartsByPartID.get(part.id)
      if (state?.completed) continue
      if (isAwaitingToolResultPart(part)) continue
      emitTranscriptPartCompleted(assistant, part)
    }
  }

  const finalizeAssistantInfo = (payload: {
    assistant: ProcessorActiveAssistantItem
    message?: ProcessorPlainValue
    completedTimestamp?: ProcessorPlainValue
  }): void => {
    rememberAssistantMessagePayload(payload.assistant, payload.message)

    if (payload.assistant.finalInfoEmitted) {
      return
    }

    completeOpenAssistantTranscriptParts(payload.assistant)
    payload.assistant.finalInfoEmitted = true
    const finalInfo = createAssistantInfo({
      state: input.state,
      assistant: payload.assistant,
      message: payload.assistant.latestMessagePayload,
      completed: true,
      completedTimestamp: payload.completedTimestamp,
    })
    emitTranscriptItemMetadataUpdated(finalInfo)
    emitTranscriptItemCompleted(
      finalInfo.id,
      finalInfo.time.completed ?? Date.now(),
    )
    input.emitStreamEvent?.({
      type: "processor_response.finished",
      completedAt: finalInfo.time.completed ?? Date.now(),
    })
    if (
      !assistantHasPendingToolResultParts(payload.assistant) &&
      (assistantError || assistantHasVisibleTranscriptPart(payload.assistant))
    ) {
      emitTranscriptTurnCompleted(
        assistantError ? "failed" : "completed",
        finalInfo.time.completed ?? Date.now(),
      )
    }
  }

  const ensureCurrentAssistant = (
    message?: ProcessorPlainValue,
  ): ProcessorActiveAssistantItem => {
    if (input.state.currentAssistant) return input.state.currentAssistant

    const parentID =
      input.state.lastUserItemID || input.state.lastItemID || "root"
    const itemID = nextItemID(input.state, "assistant")
    const createdAt = normalizeTimestamp(asObject(message)?.timestamp)

    const current: ProcessorActiveAssistantItem = {
      itemID,
      parentID,
      createdAt,
      partsByIndex: new Map(),
      contentIndexAliases: new Map(),
      pendingBufferedAssistantText: new Map(),
      latestMessagePayload: mergeAssistantMessagePayload(undefined, message),
      finalInfoEmitted: false,
    }
    input.state.currentAssistant = current
    input.state.lastItemID = itemID

    const assistantInfo = createAssistantInfo({
      state: input.state,
      assistant: current,
      message,
      completed: false,
    })
    ensureTranscriptItem(assistantInfo)

    return current
  }

  const emitBufferedAssistantTextPart = (payload: {
    assistant: ProcessorActiveAssistantItem
    contentIndex: number
    text: string
    emitDelta?: boolean | undefined
    role?: Extract<PartRole, "answer" | "step">
    metadata?: ProcessorUnknownRecord | undefined
  }): void => {
    if (!payload.text) return
    const role = payload.role ?? resolveAssistantTextRole(payload.metadata)

    const part: ProcessorStreamTextPart = {
      id: nextPartID(input.state, "text"),
      itemID: payload.assistant.itemID,
      type: "text",
      contentIndex: payload.contentIndex,
      text: payload.text,
      ...(role ? { role } : undefined),
      ...(payload.metadata ? { metadata: payload.metadata } : undefined),
    }
    if (part.role !== "step") {
      assistantText += payload.text
    }
    payload.assistant.partsByIndex.set(payload.contentIndex, part)

    if (!payload.emitDelta) {
      emitTranscriptPartSnapshot(payload.assistant, part)
      return
    }

    emitTranscriptText({
      assistant: payload.assistant,
      part,
      text: payload.text,
    })
  }

  const flushBufferedAssistantText = (payload: {
    assistant: ProcessorActiveAssistantItem
    contentIndex: number
    rawText: string
    emitDelta?: boolean | undefined
    role?: Extract<PartRole, "answer" | "step">
    metadata?: ProcessorUnknownRecord | undefined
  }): void => {
    const resolvedText = payload.rawText.trimEnd()
    if (!resolvedText) return

    emitBufferedAssistantTextPart({
      assistant: payload.assistant,
      contentIndex: payload.contentIndex,
      text: resolvedText,
      emitDelta: payload.emitDelta,
      role: payload.role,
      metadata: payload.metadata,
    })
  }

  const flushPendingBufferedAssistantTextParts = (
    assistant: ProcessorActiveAssistantItem,
  ): void => {
    const pendingEntries = Array.from(
      assistant.pendingBufferedAssistantText.entries(),
    ).sort((left, right) => left[0] - right[0])

    for (const [contentIndex, pendingBufferedText] of pendingEntries) {
      assistant.pendingBufferedAssistantText.delete(contentIndex)
      flushBufferedAssistantText({
        assistant,
        contentIndex,
        rawText: pendingBufferedText.text.trimEnd(),
        role: pendingBufferedText.role,
        metadata: pendingBufferedText.metadata,
      })
    }
  }

  const rebuildAssistantTextFromParts = (
    assistant: ProcessorActiveAssistantItem,
  ): void => {
    assistantText = Array.from(assistant.partsByIndex.entries())
      .sort((left, right) => left[0] - right[0])
      .map(([, part]) =>
        part.type === "text" && part.role !== "step" ? part.text : "",
      )
      .join("")
  }

  const contentIndexAliasKey = (contentIndex: number, scope: string): string =>
    `${scope}:${contentIndex}`

  const resolveAssistantPartContentIndex = (payload: {
    assistant: ProcessorActiveAssistantItem
    contentIndex: number
    partType: ProcessorStreamSessionPart["type"]
  }): number => {
    const aliasKey = contentIndexAliasKey(
      payload.contentIndex,
      payload.partType,
    )
    const aliasedContentIndex =
      payload.assistant.contentIndexAliases.get(aliasKey)
    if (aliasedContentIndex !== undefined) {
      const aliasedPart =
        payload.assistant.partsByIndex.get(aliasedContentIndex)
      if (!aliasedPart || aliasedPart.type === payload.partType) {
        return aliasedContentIndex
      }
    }

    const existingPart = payload.assistant.partsByIndex.get(
      payload.contentIndex,
    )
    if (!existingPart || existingPart.type === payload.partType) {
      return payload.contentIndex
    }

    const nextContentIndex = nextTranscriptContentIndexAfter(
      payload.assistant,
      payload.contentIndex,
    )
    payload.assistant.contentIndexAliases.set(aliasKey, nextContentIndex)
    return nextContentIndex
  }

  const directToolContentIndex = (
    event: ProcessorUnknownRecord,
  ): number | undefined => {
    const directContentIndex =
      toNumber(event.contentIndex) ?? toNumber(event.index)
    if (directContentIndex !== undefined) return directContentIndex

    const toolCall = asObject(event.toolCall)
    return toNumber(toolCall?.contentIndex) ?? toNumber(toolCall?.index)
  }

  const findToolContentIndex = (payload: {
    assistant: ProcessorActiveAssistantItem
    toolCallID: string
  }): number | undefined => {
    for (const [contentIndex, part] of payload.assistant.partsByIndex) {
      if (part.type === "tool" && part.callID === payload.toolCallID) {
        return contentIndex
      }
    }
    return undefined
  }

  const resolveToolContentIndex = (payload: {
    assistant: ProcessorActiveAssistantItem
    event: ProcessorUnknownRecord
    toolCallID: string
  }): number | undefined => {
    const pendingContentIndex = input.state.pendingToolParts.get(
      payload.toolCallID,
    )?.part.contentIndex
    if (pendingContentIndex !== undefined) return pendingContentIndex

    const existingContentIndex = findToolContentIndex({
      assistant: payload.assistant,
      toolCallID: payload.toolCallID,
    })
    if (existingContentIndex !== undefined) return existingContentIndex

    const contentIndex = directToolContentIndex(payload.event)
    if (contentIndex === undefined) return undefined

    const aliasKey = contentIndexAliasKey(
      contentIndex,
      `tool:${payload.toolCallID}`,
    )
    const aliasedContentIndex =
      payload.assistant.contentIndexAliases.get(aliasKey)
    if (aliasedContentIndex !== undefined) {
      const aliasedPart =
        payload.assistant.partsByIndex.get(aliasedContentIndex)
      if (
        !aliasedPart ||
        (aliasedPart.type === "tool" &&
          aliasedPart.callID === payload.toolCallID)
      ) {
        return aliasedContentIndex
      }
    }

    const existingPart = payload.assistant.partsByIndex.get(contentIndex)
    if (
      !existingPart ||
      (existingPart.type === "tool" &&
        existingPart.callID === payload.toolCallID)
    ) {
      return contentIndex
    }

    const nextContentIndex = nextTranscriptContentIndexAfter(
      payload.assistant,
      contentIndex,
    )
    payload.assistant.contentIndexAliases.set(aliasKey, nextContentIndex)
    return nextContentIndex
  }

  return {
    handleEvent(event: ProcessorPlainValue): void {
      const rootEvent = asObject(event)
      const eventType = toString(rootEvent?.type)
      if (!rootEvent || !eventType) return

      if (eventType === "compaction_start") {
        const hadAssistant = !!input.state.currentAssistant
        const assistant = ensureCurrentAssistant(rootEvent)
        if (!hadAssistant) {
          compactionAssistantItemID = assistant.itemID
        }

        const reason = toString(rootEvent.reason) || "threshold"
        const now = normalizeTimestamp(rootEvent.timestamp)
        const existing = input.state.pendingToolParts.get(
          CONTEXT_COMPACTION_TOOL_CALL_ID,
        )
        const contentIndex =
          existing?.part.contentIndex ?? nextTranscriptContentIndex(assistant)
        const part: ProcessorStreamToolPart = existing?.part || {
          id: nextPartID(input.state, "tool"),
          itemID: assistant.itemID,
          type: "tool",
          contentIndex,
          callID: CONTEXT_COMPACTION_TOOL_CALL_ID,
          tool: CONTEXT_COMPACTION_TOOL_NAME,
          state: {
            status: "pending",
            input: { reason },
            raw: JSON.stringify({ reason }),
            title: "Context automatically compacting",
          },
        }
        part.itemID = assistant.itemID
        part.contentIndex = contentIndex
        part.callID = CONTEXT_COMPACTION_TOOL_CALL_ID
        part.tool = CONTEXT_COMPACTION_TOOL_NAME
        part.state = {
          status: "pending",
          input: { reason },
          raw: JSON.stringify({ reason }),
          title: "Context automatically compacting",
        }

        assistant.partsByIndex.set(contentIndex, part)
        input.state.pendingToolParts.set(CONTEXT_COMPACTION_TOOL_CALL_ID, {
          part,
          startedAt: existing?.startedAt || now,
        })
        emitTranscriptPartSnapshot(assistant, part)
        return
      }

      if (eventType === "compaction_end") {
        const existing = input.state.pendingToolParts.get(
          CONTEXT_COMPACTION_TOOL_CALL_ID,
        )
        const hadAssistant = !!input.state.currentAssistant
        const assistant = existing
          ? input.state.currentAssistant
          : ensureCurrentAssistant(rootEvent)
        if (!assistant) return
        if (!existing && !hadAssistant) {
          compactionAssistantItemID = assistant.itemID
        }

        const reason = toString(rootEvent.reason) || "threshold"
        const now = normalizeTimestamp(rootEvent.timestamp)
        const result = asObject(rootEvent.result)
        const aborted = rootEvent.aborted === true
        const errorMessage = toString(rootEvent.errorMessage)
        const isError = !!errorMessage && !aborted
        const willRetry = rootEvent.willRetry === true
        const metadata = {
          reason,
          aborted,
          willRetry,
          ...(typeof result?.tokensBefore === "number"
            ? { tokensBefore: result.tokensBefore }
            : undefined),
          ...(typeof result?.firstKeptEntryId === "string"
            ? { firstKeptEntryId: result.firstKeptEntryId }
            : undefined),
        }
        const contentIndex =
          existing?.part.contentIndex ?? nextTranscriptContentIndex(assistant)
        const part: ProcessorStreamToolPart = existing?.part || {
          id: nextPartID(input.state, "tool"),
          itemID: assistant.itemID,
          type: "tool",
          contentIndex,
          callID: CONTEXT_COMPACTION_TOOL_CALL_ID,
          tool: CONTEXT_COMPACTION_TOOL_NAME,
          state: {
            status: "pending",
            input: { reason },
            raw: JSON.stringify({ reason }),
            title: "Context automatically compacting",
          },
        }
        const startedAt = existing?.startedAt || now
        part.itemID = assistant.itemID
        part.contentIndex = contentIndex
        part.callID = CONTEXT_COMPACTION_TOOL_CALL_ID
        part.tool = CONTEXT_COMPACTION_TOOL_NAME
        part.state = isError
          ? {
              status: "error",
              input: { reason },
              error: errorMessage,
              title: "Context compaction failed",
              metadata,
              time: {
                start: startedAt,
                end: now,
              },
            }
          : {
              status: "completed",
              input: { reason },
              output: typeof result?.summary === "string" ? result.summary : "",
              title: aborted
                ? "Context compaction cancelled"
                : "Context automatically compacted",
              metadata,
              time: {
                start: startedAt,
                end: now,
              },
            }

        assistant.partsByIndex.set(contentIndex, part)
        input.state.pendingToolParts.delete(CONTEXT_COMPACTION_TOOL_CALL_ID)
        emitTranscriptPartCompleted(assistant, part)

        if (!isError && !aborted && willRetry && reason === "overflow") {
          assistantError = undefined
        }

        if (
          compactionAssistantItemID &&
          compactionAssistantItemID === assistant.itemID
        ) {
          finalizeAssistantInfo({
            assistant,
            message: rootEvent,
            completedTimestamp: rootEvent.timestamp,
          })
          input.state.currentAssistant = undefined
          compactionAssistantItemID = undefined
        }
        return
      }

      if (eventType === "message_start") {
        const message = asObject(rootEvent.message)
        const role = toString(message?.role)

        if (role === "user") {
          const pendingThreadPrompt = input.state.pendingThreadPrompt
          const pendingPromptParts = input.state.pendingPromptParts
          const userThreadPrompt = pendingThreadPrompt
          const fallbackItemID = nextItemID(input.state, "user")
          const itemID = userThreadPrompt?.itemId || fallbackItemID
          input.state.pendingThreadPrompt = undefined
          input.state.pendingPromptParts = undefined
          const createdAt = normalizeTimestamp(message?.timestamp)
          input.state.lastItemID = itemID
          input.state.lastUserItemID = itemID

          const userInfo = createUserInfo({
            state: input.state,
            itemID,
            createdAt,
            threadPrompt: userThreadPrompt,
          })
          input.state.currentTurnThreadPrompt = userThreadPrompt
          input.state.currentTurnPromptParts = pendingPromptParts
          const userItem = ensureTranscriptItem(userInfo)
          emitUserPromptTranscriptParts({
            item: userItem,
            user: userInfo,
            promptParts: pendingPromptParts,
          })
          emitTranscriptItemCompleted(userInfo.id, userInfo.time.created)
          return
        }

        if (role === "assistant") {
          const parentID =
            input.state.lastUserItemID || input.state.lastItemID || "root"
          const itemID = nextItemID(input.state, "assistant")
          const createdAt = normalizeTimestamp(message?.timestamp)

          const assistant: ProcessorActiveAssistantItem = {
            itemID,
            parentID,
            createdAt,
            partsByIndex: new Map(),
            contentIndexAliases: new Map(),
            pendingBufferedAssistantText: new Map(),
            latestMessagePayload: mergeAssistantMessagePayload(
              undefined,
              message,
            ),
            finalInfoEmitted: false,
          }

          input.state.currentAssistant = assistant
          input.state.lastItemID = itemID

          const assistantInfo = createAssistantInfo({
            state: input.state,
            assistant,
            message,
            completed: false,
          })
          ensureTranscriptItem(assistantInfo)
        }
        return
      }

      if (eventType === "message_end") {
        const message = asObject(rootEvent.message)
        if (toString(message?.role) === "assistant") {
          if (input.state.currentAssistant) {
            const assistant = input.state.currentAssistant
            flushPendingBufferedAssistantTextParts(assistant)
            finalizeAssistantInfo({
              assistant,
              message,
              completedTimestamp: rootEvent.timestamp,
            })
            clearFinalizedAssistantWhenSettled(assistant)
          }
        }
        return
      }

      if (eventType === "tool_execution_start") {
        const toolCallID = toString(rootEvent.toolCallId)
        if (!toolCallID) return

        const currentAssistant = ensureCurrentAssistant()
        const toolName = transcriptToolName(
          toString(rootEvent.toolName) || "tool",
        )
        const args = rootEvent.args
        const toolInput = normalizeToolInput(args)
        const now = normalizeTimestamp(rootEvent.timestamp)
        const contentIndex = resolveToolContentIndex({
          assistant: currentAssistant,
          event: rootEvent,
          toolCallID,
        })
        if (contentIndex === undefined) {
          throw new Error(
            `Transcript tool event ${toolCallID} is missing contentIndex`,
          )
        }

        const indexedPart = currentAssistant.partsByIndex.get(contentIndex)
        const existing =
          input.state.pendingToolParts.get(toolCallID) ||
          (indexedPart?.type === "tool"
            ? {
                part: indexedPart,
                startedAt: now,
              }
            : undefined)
        const part: ProcessorStreamToolPart = existing?.part || {
          id: nextPartID(input.state, "tool"),
          itemID: currentAssistant.itemID,
          type: "tool",
          contentIndex,
          callID: toolCallID,
          tool: toolName,
          state: {
            status: "pending",
            input: toolInput,
            raw: toRawToolInput(args),
          },
        }

        part.callID = toolCallID
        part.contentIndex = contentIndex
        currentAssistant.partsByIndex.set(contentIndex, part)
        part.tool = toolName
        applyToolPartMetadata({
          state: input.state,
          part,
          toolName,
        })
        const title = resolveToolStateTitle({
          explicitTitle: rootEvent.title,
          existingPart: part,
        })
        part.state = {
          status: "pending",
          input: toolInput,
          raw: toRawToolInput(args),
          ...(title ? { title } : undefined),
        }

        input.state.pendingToolParts.set(toolCallID, {
          part,
          startedAt: now,
        })

        emitTranscriptPartSnapshot(currentAssistant, part)
        return
      }

      if (eventType === "tool_execution_end") {
        const toolCallID = toString(rootEvent.toolCallId)
        if (!toolCallID) return

        const currentAssistant = ensureCurrentAssistant()
        const toolName = transcriptToolName(
          toString(rootEvent.toolName) || "tool",
        )
        const result = rootEvent.result
        const isError = rootEvent.isError === true
        const now = normalizeTimestamp(rootEvent.timestamp)
        const contentIndex = resolveToolContentIndex({
          assistant: currentAssistant,
          event: rootEvent,
          toolCallID,
        })
        if (contentIndex === undefined) {
          throw new Error(
            `Transcript tool event ${toolCallID} is missing contentIndex`,
          )
        }

        const indexedPart = currentAssistant.partsByIndex.get(contentIndex)
        const existing =
          input.state.pendingToolParts.get(toolCallID) ||
          (indexedPart?.type === "tool"
            ? {
                part: indexedPart,
                startedAt: now,
              }
            : undefined)
        const part: ProcessorStreamToolPart = existing?.part || {
          id: nextPartID(input.state, "tool"),
          itemID: currentAssistant.itemID,
          type: "tool",
          contentIndex,
          callID: toolCallID,
          tool: toolName,
          state: {
            status: "pending",
            input: {},
            raw: "{}",
          },
        }

        const start = existing?.startedAt ?? now
        const end = Math.max(start, now)
        const metadata = normalizeToolMetadata(asObject(result)?.details)
        const outputText = buildToolResultText(result)
        const title =
          resolveToolStateTitle({
            explicitTitle: rootEvent.title,
            result,
            existingPart: part,
          }) || toolName

        part.callID = toolCallID
        part.contentIndex = contentIndex
        currentAssistant.partsByIndex.set(contentIndex, part)
        part.tool = toolName
        applyToolPartMetadata({
          state: input.state,
          part,
          toolName,
        })
        const attachments: TranscriptComposerImageAttachment[] =
          toolResultImages(result).map((image) => ({
            attachmentID: makeAttachmentID(
              nextPartID(input.state, "attachment"),
            ),
            mime: image.mime,
            url: image.url,
          }))
        part.state = isError
          ? {
              status: "error",
              input:
                part.state.status === "pending"
                  ? part.state.input
                  : normalizeToolInput(rootEvent.args),
              error: outputText || `${toolName} failed`,
              ...(title ? { title } : undefined),
              metadata,
              time: {
                start,
                end,
              },
            }
          : {
              status: "completed",
              input:
                part.state.status === "pending"
                  ? part.state.input
                  : normalizeToolInput(rootEvent.args),
              output: outputText,
              title,
              metadata,
              time: {
                start,
                end,
              },
            }

        input.state.pendingToolParts.delete(toolCallID)

        transcriptComposer.attachImageAttachmentsToPart({
          assistant: currentAssistant,
          part,
          attachments,
          timestamp: end,
        })
        emitTranscriptPartCompleted(currentAssistant, part)
        clearFinalizedAssistantWhenSettled(currentAssistant)
        return
      }

      if (eventType !== "message_update") return

      const assistantMessageEvent = asObject(rootEvent.assistantMessageEvent)
      if (!assistantMessageEvent) return

      const assistantEventType = toString(assistantMessageEvent.type)
      if (!assistantEventType) return

      const rawContentIndex =
        toNumber(assistantMessageEvent.contentIndex) ??
        toNumber(assistantMessageEvent.index)
      if (
        rawContentIndex === undefined &&
        assistantEventType !== "done" &&
        assistantEventType !== "error"
      ) {
        throw new Error(
          `Transcript assistant event ${assistantEventType} is missing contentIndex`,
        )
      }
      const providerContentIndex = rawContentIndex ?? 0
      const messageSource =
        assistantMessageEvent.partial ||
        assistantMessageEvent.message ||
        assistantMessageEvent.error ||
        rootEvent.message
      const currentAssistant = ensureCurrentAssistant(messageSource)
      rememberAssistantMessagePayload(currentAssistant, messageSource)

      if (assistantEventType === "text_start") {
        const contentIndex = resolveAssistantPartContentIndex({
          assistant: currentAssistant,
          contentIndex: providerContentIndex,
          partType: "text",
        })
        const metadata = normalizeProviderMetadata(
          assistantMessageEvent.providerMetadata,
        )
        const role = resolveAssistantTextRole(metadata)
        currentAssistant.pendingBufferedAssistantText.set(contentIndex, {
          text: "",
          mode: "probing",
          ...(role ? { role } : undefined),
          ...(metadata ? { metadata } : undefined),
        })
        return
      }

      if (assistantEventType === "text_delta") {
        const contentIndex = resolveAssistantPartContentIndex({
          assistant: currentAssistant,
          contentIndex: providerContentIndex,
          partType: "text",
        })
        const delta = toString(assistantMessageEvent.delta) || ""
        if (!delta) return
        const metadata = normalizeProviderMetadata(
          assistantMessageEvent.providerMetadata,
        )

        const pendingBufferedText =
          currentAssistant.pendingBufferedAssistantText.get(contentIndex)
        if (pendingBufferedText !== undefined) {
          const nextPendingBufferedText = pendingBufferedText.text + delta
          const nextMetadata = mergeProviderMetadata(
            pendingBufferedText.metadata,
            metadata,
          )
          const nextRole =
            pendingBufferedText.role ?? resolveAssistantTextRole(nextMetadata)
          const disposition = classifyBufferedAssistantText(
            nextPendingBufferedText,
          )
          if (disposition === "pending") {
            currentAssistant.pendingBufferedAssistantText.set(contentIndex, {
              text: nextPendingBufferedText,
              mode: "probing",
              ...(nextRole ? { role: nextRole } : undefined),
              ...(nextMetadata ? { metadata: nextMetadata } : undefined),
            })
            return
          }

          currentAssistant.pendingBufferedAssistantText.delete(contentIndex)
          emitBufferedAssistantTextPart({
            assistant: currentAssistant,
            contentIndex,
            text: nextPendingBufferedText,
            emitDelta: true,
            role: nextRole,
            metadata: nextMetadata,
          })
          return
        }

        const existingPart = currentAssistant.partsByIndex.get(contentIndex)
        const part: ProcessorStreamTextPart =
          existingPart && existingPart.type === "text"
            ? {
                ...existingPart,
                metadata: mergeProviderMetadata(
                  existingPart.metadata,
                  metadata,
                ),
              }
            : {
                id: nextPartID(input.state, "text"),
                itemID: currentAssistant.itemID,
                type: "text",
                contentIndex,
                text: "",
                ...(metadata ? { metadata } : undefined),
              }
        const role = resolveAssistantTextRole(part.metadata)
        if (role) {
          part.role = role
        }

        if (!existingPart || existingPart.type !== "text") {
          currentAssistant.partsByIndex.set(contentIndex, part)
          ensureTranscriptPart(currentAssistant, part)
        } else if (metadata) {
          currentAssistant.partsByIndex.set(contentIndex, part)
        }

        part.text += delta
        if (part.role !== "step") {
          assistantText += delta
        } else {
          rebuildAssistantTextFromParts(currentAssistant)
        }

        emitTranscriptText({
          assistant: currentAssistant,
          part,
          text: delta,
        })
        return
      }

      if (assistantEventType === "text_end") {
        const contentIndex = resolveAssistantPartContentIndex({
          assistant: currentAssistant,
          contentIndex: providerContentIndex,
          partType: "text",
        })
        const finalText = toString(assistantMessageEvent.content)
        const metadata = normalizeProviderMetadata(
          assistantMessageEvent.providerMetadata,
        )
        const pendingBufferedText =
          currentAssistant.pendingBufferedAssistantText.get(contentIndex)
        if (pendingBufferedText !== undefined) {
          currentAssistant.pendingBufferedAssistantText.delete(contentIndex)
          const nextMetadata = mergeProviderMetadata(
            pendingBufferedText.metadata,
            metadata,
          )

          flushBufferedAssistantText({
            assistant: currentAssistant,
            contentIndex,
            rawText: (finalText ?? pendingBufferedText.text).trimEnd(),
            role: resolveAssistantTextRole(nextMetadata),
            metadata: nextMetadata,
          })
          const part = currentAssistant.partsByIndex.get(contentIndex)
          if (part?.type === "text") {
            emitTranscriptPartCompleted(currentAssistant, part)
          }
          return
        }

        const existingPart = currentAssistant.partsByIndex.get(contentIndex)
        const part: ProcessorStreamTextPart =
          existingPart && existingPart.type === "text"
            ? {
                ...existingPart,
                metadata: mergeProviderMetadata(
                  existingPart.metadata,
                  metadata,
                ),
              }
            : {
                id: nextPartID(input.state, "text"),
                itemID: currentAssistant.itemID,
                type: "text",
                contentIndex,
                text: "",
                ...(metadata ? { metadata } : undefined),
              }
        const role = resolveAssistantTextRole(part.metadata)
        if (role) {
          part.role = role
        }

        part.text = (finalText ?? part.text).trimEnd()
        currentAssistant.partsByIndex.set(contentIndex, part)
        rebuildAssistantTextFromParts(currentAssistant)
        emitTranscriptPartCompleted(currentAssistant, part)
        return
      }

      if (assistantEventType === "thinking_start") {
        const contentIndex = resolveAssistantPartContentIndex({
          assistant: currentAssistant,
          contentIndex: providerContentIndex,
          partType: "reasoning",
        })
        const part: ProcessorStreamReasoningPart = {
          id: nextPartID(input.state, "reasoning"),
          itemID: currentAssistant.itemID,
          type: "reasoning",
          contentIndex,
          text: "",
          time: {
            start: Date.now(),
          },
        }

        const metadata = normalizeToolMetadata(
          assistantMessageEvent.providerMetadata,
        )
        if (Object.keys(metadata).length > 0) {
          part.metadata = metadata
        }

        currentAssistant.partsByIndex.set(contentIndex, part)
        ensureTranscriptPart(currentAssistant, part)
        return
      }

      if (assistantEventType === "thinking_delta") {
        const contentIndex = resolveAssistantPartContentIndex({
          assistant: currentAssistant,
          contentIndex: providerContentIndex,
          partType: "reasoning",
        })
        const delta = toString(assistantMessageEvent.delta) || ""
        if (!delta) return

        const existingPart = currentAssistant.partsByIndex.get(contentIndex)
        const part: ProcessorStreamReasoningPart =
          existingPart && existingPart.type === "reasoning"
            ? existingPart
            : {
                id: nextPartID(input.state, "reasoning"),
                itemID: currentAssistant.itemID,
                type: "reasoning",
                contentIndex,
                text: "",
                time: {
                  start: Date.now(),
                },
              }

        if (!existingPart || existingPart.type !== "reasoning") {
          currentAssistant.partsByIndex.set(contentIndex, part)
          ensureTranscriptPart(currentAssistant, part)
        }

        const metadata = normalizeToolMetadata(
          assistantMessageEvent.providerMetadata,
        )
        if (Object.keys(metadata).length > 0) {
          part.metadata = metadata
        }

        part.text += delta

        emitTranscriptText({
          assistant: currentAssistant,
          part,
          text: delta,
        })
        return
      }

      if (assistantEventType === "thinking_end") {
        const contentIndex = resolveAssistantPartContentIndex({
          assistant: currentAssistant,
          contentIndex: providerContentIndex,
          partType: "reasoning",
        })
        const finalText = toString(assistantMessageEvent.content)
        const existingPart = currentAssistant.partsByIndex.get(contentIndex)
        const part: ProcessorStreamReasoningPart =
          existingPart && existingPart.type === "reasoning"
            ? existingPart
            : {
                id: nextPartID(input.state, "reasoning"),
                itemID: currentAssistant.itemID,
                type: "reasoning",
                contentIndex,
                text: "",
                time: {
                  start: Date.now(),
                },
              }

        const metadata = normalizeToolMetadata(
          assistantMessageEvent.providerMetadata,
        )
        if (Object.keys(metadata).length > 0) {
          part.metadata = metadata
        }

        part.text = (finalText ?? part.text).trimEnd()
        part.time = {
          ...part.time,
          end: Date.now(),
        }

        currentAssistant.partsByIndex.set(contentIndex, part)
        emitTranscriptPartCompleted(currentAssistant, part)
        return
      }

      if (
        assistantEventType === "toolcall_start" ||
        assistantEventType === "toolcall_delta" ||
        assistantEventType === "toolcall_end"
      ) {
        const toolCall =
          asObject(assistantMessageEvent.toolCall) ??
          asObject(
            asArray(asObject(assistantMessageEvent.partial)?.content)[
              providerContentIndex
            ],
          )
        if (!toolCall) return
        if (
          assistantEventType !== "toolcall_end" &&
          (!toString(toolCall.id) || !toString(toolCall.name))
        )
          return

        const callID =
          toString(toolCall.id) ||
          `toolcall_${currentAssistant.itemID}_${Math.max(providerContentIndex, 0)}`
        const named = toString(toolCall.name)
        const tool = named === undefined ? named : transcriptToolName(named)
        const args = toolCall.arguments
        const contentIndex =
          resolveToolContentIndex({
            assistant: currentAssistant,
            event: assistantMessageEvent,
            toolCallID: callID,
          }) ?? providerContentIndex

        const existingPart = currentAssistant.partsByIndex.get(contentIndex)
        const pendingToolPart = input.state.pendingToolParts.get(callID)?.part
        const part: ProcessorStreamToolPart =
          existingPart && existingPart.type === "tool"
            ? existingPart
            : pendingToolPart
              ? pendingToolPart
              : {
                  id: nextPartID(input.state, "tool"),
                  itemID: currentAssistant.itemID,
                  type: "tool",
                  contentIndex,
                  callID,
                  tool: tool ?? "tool",
                  state: {
                    status: "pending",
                    input: normalizeToolInput(args),
                    raw: toRawToolInput(args),
                  },
                }

        if (part.callID !== callID) {
          input.state.pendingToolParts.delete(part.callID)
        }

        part.callID = callID
        part.contentIndex = contentIndex
        if (tool) {
          part.tool = tool
          applyToolPartMetadata({
            state: input.state,
            part,
            toolName: tool,
          })
        }
        const title = resolveToolStateTitle({
          existingPart: part,
        })
        part.state = {
          status: "pending",
          input: normalizeToolInput(args),
          raw: toRawToolInput(args),
          ...(title ? { title } : undefined),
        }

        currentAssistant.partsByIndex.set(contentIndex, part)
        input.state.pendingToolParts.set(callID, {
          part,
          startedAt: Date.now(),
        })

        if (tool) {
          emitTranscriptPartSnapshot(currentAssistant, part)
        }
        return
      }

      if (assistantEventType === "done" || assistantEventType === "error") {
        flushPendingBufferedAssistantTextParts(currentAssistant)
        const finalMessage =
          assistantMessageEvent.message ||
          assistantMessageEvent.error ||
          messageSource
        finalizeAssistantInfo({
          assistant: currentAssistant,
          message: finalMessage,
          completedTimestamp: rootEvent.timestamp,
        })
      }
    },
    getAssistantText(): string {
      return assistantText
    },
    getAssistantError(): string | undefined {
      return assistantError
    },
  }
}

export function createProgrammaticTurnEmitter(input: {
  state: ProcessorTurnStreamState
  emitStreamEvent?: (event: ProcessorStreamEvent) => void
}): ProcessorProgrammaticTurnEmitter {
  const processor = createSessionEventProcessor(input)

  const ensureAssistantMessage = (timestamp: number) => {
    if (input.state.currentAssistant) return
    processor.handleEvent({
      type: "message_start",
      message: {
        role: "assistant",
        timestamp,
      },
    })
  }

  return {
    beginReasoningPart(reasoningInput) {
      const timestamp = reasoningInput.timestamp ?? Date.now()
      ensureAssistantMessage(timestamp)
      processor.handleEvent({
        type: "message_update",
        timestamp,
        assistantMessageEvent: {
          type: "thinking_start",
          contentIndex: reasoningInput.contentIndex,
          ...(reasoningInput.metadata
            ? {
                providerMetadata: reasoningInput.metadata,
              }
            : undefined),
        },
      })
    },
    appendReasoningDelta(reasoningInput) {
      if (!reasoningInput.delta) return
      const timestamp = reasoningInput.timestamp ?? Date.now()
      ensureAssistantMessage(timestamp)
      processor.handleEvent({
        type: "message_update",
        timestamp,
        assistantMessageEvent: {
          type: "thinking_delta",
          contentIndex: reasoningInput.contentIndex,
          delta: reasoningInput.delta,
          ...(reasoningInput.metadata
            ? {
                providerMetadata: reasoningInput.metadata,
              }
            : undefined),
        },
      })
    },
    completeReasoningPart(reasoningInput) {
      const timestamp = reasoningInput.timestamp ?? Date.now()
      ensureAssistantMessage(timestamp)
      processor.handleEvent({
        type: "message_update",
        timestamp,
        assistantMessageEvent: {
          type: "thinking_end",
          contentIndex: reasoningInput.contentIndex,
          ...("content" in reasoningInput
            ? {
                content: reasoningInput.content,
              }
            : undefined),
          ...(reasoningInput.metadata
            ? {
                providerMetadata: reasoningInput.metadata,
              }
            : undefined),
        },
      })
    },
    beginTextPart(textInput) {
      const timestamp = textInput.timestamp ?? Date.now()
      ensureAssistantMessage(timestamp)
      processor.handleEvent({
        type: "message_update",
        timestamp,
        assistantMessageEvent: {
          type: "text_start",
          contentIndex: textInput.contentIndex,
          ...(textInput.metadata
            ? {
                providerMetadata: textInput.metadata,
              }
            : undefined),
        },
      })
    },
    appendTextDelta(textInput) {
      if (!textInput.delta) return
      const timestamp = textInput.timestamp ?? Date.now()
      ensureAssistantMessage(timestamp)
      processor.handleEvent({
        type: "message_update",
        timestamp,
        assistantMessageEvent: {
          type: "text_delta",
          contentIndex: textInput.contentIndex,
          delta: textInput.delta,
          ...(textInput.metadata
            ? {
                providerMetadata: textInput.metadata,
              }
            : undefined),
        },
      })
    },
    completeTextPart(textInput) {
      const timestamp = textInput.timestamp ?? Date.now()
      ensureAssistantMessage(timestamp)
      processor.handleEvent({
        type: "message_update",
        timestamp,
        assistantMessageEvent: {
          type: "text_end",
          contentIndex: textInput.contentIndex,
          ...("content" in textInput
            ? {
                content: textInput.content,
              }
            : undefined),
          ...(textInput.metadata
            ? {
                providerMetadata: textInput.metadata,
              }
            : undefined),
        },
      })
    },
    beginToolCall(toolInput) {
      const timestamp = toolInput.timestamp ?? Date.now()
      ensureAssistantMessage(timestamp)
      processor.handleEvent({
        type: "tool_execution_start",
        contentIndex: toolInput.contentIndex,
        toolCallId: toolInput.toolCallID,
        toolName: toolInput.toolName,
        args: toolInput.args,
        timestamp,
        ...(typeof toolInput.title === "string" && toolInput.title.trim()
          ? { title: toolInput.title.trim() }
          : undefined),
      })
    },
    completeToolCall(toolResult) {
      const timestamp = toolResult.timestamp ?? Date.now()
      ensureAssistantMessage(timestamp)
      processor.handleEvent({
        type: "tool_execution_end",
        contentIndex: toolResult.contentIndex,
        toolCallId: toolResult.toolCallID,
        toolName: toolResult.toolName,
        args: toolResult.args,
        result: toolResult.result,
        isError: toolResult.isError === true,
        timestamp,
        ...(typeof toolResult.title === "string" && toolResult.title.trim()
          ? { title: toolResult.title.trim() }
          : undefined),
      })
    },
    completeAssistantMessage(options) {
      if (!input.state.currentAssistant) return
      const timestamp = options?.timestamp ?? Date.now()
      processor.handleEvent({
        type: "message_update",
        timestamp,
        assistantMessageEvent: {
          type: "done",
          message: {
            model: "manual",
            provider: "manual",
            stopReason: "end_turn",
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
            },
          },
        },
      })
      processor.handleEvent({
        type: "message_end",
        message: {
          role: "assistant",
        },
      })
    },
  }
}
