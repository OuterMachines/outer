import type {
  ProcessorModelContent,
  ProcessorStreamEvent,
  ProcessorThreadPrompt,
  ProcessorToolDescriptor,
  ProcessorTurnStreamState,
} from "@outer/processor"
import { decodeProcessorModelContentOption } from "@outer/processor"
import { Executor } from "@outer/processor/executor"
import { StoredToolFileSchema } from "@outer/gate/contracts/task-files"
import type {
  ToolDispatchHost,
  ToolDispatchResult,
  ToolDispatchSource,
  ToolExecutionResult,
  ToolExecutionValue,
} from "@outer/services/execution-surface/runtime"
import { copyToolProgramPlainData } from "@outer/services/execution-surface"
import {
  attachToolDispatchPrivateFault,
  ToolDispatchCancellation,
  ToolDispatchCompletion,
  ToolDispatchInvocation,
  type ToolExecutionError,
  ToolProgramPauseRequest,
  ToolProgramPauseState,
} from "@outer/services/execution-surface/runtime"
import { Option, Predicate, Result, Schema } from "effect"
import type { ToolProgramHostResolutionCommand } from "@outer/services/execution-surface"
import { toolFileReferencePath } from "@outer/processor"
import { hostStoppedAnsweringIn } from "#runner-host/host-stopped-answering"
import { ProgramAccountDenied } from "#runner-host/program-account"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"
import { normalizePiExecutionResult } from "./processor-contract.js"
import {
  binaryOfMcpItem,
  decodeMcpBinaryItem,
  McpBinaryItemSchema,
  type ToolFile,
  type ToolFileStore,
} from "@outer/invocation-runtime/host/tool-files"

const ToolDispatchRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type ToolDispatchRecordValue = Schema.Schema.Type<
  typeof ToolDispatchRecordSchema
>
type ToolDispatchRecord = {
  -readonly [Key in keyof ToolDispatchRecordValue]: ToolDispatchRecordValue[Key]
}
type ToolDispatchBoundaryValue = Schema.Schema.Type<typeof Schema.Unknown>

interface RunnerToolDispatchCatalogInvokeInput {
  args: ToolDispatchRecord
  toolCallId: string
  source?: ToolDispatchSource
  signal?: AbortSignal
}

interface RunnerToolDispatchCatalogEntry {
  path: string
  readonly workspaceRead?: boolean
  descriptor: ProcessorToolDescriptor
  invoke(
    input: RunnerToolDispatchCatalogInvokeInput,
  ): Promise<ToolDispatchBoundaryValue>
}

interface RunnerToolDispatchStream {
  turnID: string
  existingMessages?: readonly ToolDispatchBoundaryValue[]
  threadPrompt?: ProcessorThreadPrompt
  toolDescriptors?: readonly ProcessorToolDescriptor[]
  target?: {
    itemID: string
    parentItemID?: string
    createdAt?: number
    itemIndex?: number
    nextPartOrder?: number
    nextContentIndex?: number
  }
  emitStreamEvent(event: ProcessorStreamEvent): void
  flushStreamEvents?: () => Promise<void>
}

interface RunnerToolDispatchHostOptions {
  catalog: readonly RunnerToolDispatchCatalogEntry[]
  createToolCallId?: (input: {
    invocation: ToolDispatchInvocation
    childIndex: number
  }) => string | undefined
  createSource?: (input: {
    invocation: ToolDispatchInvocation
    toolCallId: string
    childIndex: number
  }) => ToolDispatchSource | undefined
  getStream?: (input: {
    parentToolCallId?: string
  }) => RunnerToolDispatchStream | undefined
  toolFiles?: ToolFileStore
}

type ToolDispatchPendingToolCall = {
  toolCallID: string
  toolName: string
  args: ToolDispatchRecord
  contentIndex: number
  started: boolean
  startedAt: number
  title?: string
  source?: ToolDispatchSource
}

class ToolProgramResultBoundaryError extends Error {}

type ToolDispatchTranscript = {
  emitter: ReturnType<typeof Executor.turn.programmaticEmitter.create>
  flushStreamEvents?: () => Promise<void>
  nextContentIndex: number
  completed: boolean
  cancellationMessage?: string
  pendingToolCalls: Map<string, ToolDispatchPendingToolCall>
  pendingAbortControllers: Map<string, AbortController>
  pendingAcknowledgements: Map<string, Promise<void>>
}
type PausedToolDispatch = {
  readonly entry: RunnerToolDispatchCatalogEntry
  readonly args: ToolDispatchRecord
  readonly toolCallId: string
  readonly path: string
  readonly signal: AbortSignal
  readonly source?: ToolDispatchSource
  readonly transcript?: ToolDispatchTranscript
  readonly contentIndex: number
  readonly resolvedToolName: string
  readonly startedAt: number
  readonly title?: string
}
type ToolExecutionErrorValue = Extract<ToolExecutionValue, { ok: false }>
type ToolProgramPauseRequestValue = Schema.Schema.Type<
  typeof ToolProgramPauseRequest
>
type MutableToolExecutionResult = {
  -readonly [Key in keyof ToolExecutionResult]: ToolExecutionResult[Key]
}
type MutableToolExecutionError = {
  -readonly [Key in keyof ToolExecutionErrorValue["error"]]: ToolExecutionErrorValue["error"][Key]
}
interface ToolDispatchRuntimeFields {
  signal?: AbortSignal
  onStarted?: ToolDispatchInvocation["onStarted"]
}

function sourceFields(source: ToolDispatchSource | undefined) {
  if (source === undefined) return {}
  return { source }
}

function titleFields(title: string | undefined) {
  if (title === undefined) return {}
  return { title }
}

function structuredResultFields(
  structuredResult: ToolDispatchRecord | undefined,
) {
  if (structuredResult === undefined) return {}
  return { structuredResult }
}

function decodeToolDispatchInvocation(
  value: ToolDispatchBoundaryValue,
): ToolDispatchInvocation {
  const result = Schema.decodeUnknownResult(ToolDispatchInvocation)(value)
  if (Result.isSuccess(result)) return result.success

  throw new Error(
    `Malformed execution-surface tool dispatch invocation: ${String(result.failure)}`,
  )
}

function decodeToolDispatchCompletion(
  value: ToolDispatchBoundaryValue,
): Schema.Schema.Type<typeof ToolDispatchCompletion> {
  const result = Schema.decodeUnknownResult(ToolDispatchCompletion)(value)
  if (Result.isSuccess(result)) return result.success

  throw new Error(
    `Malformed execution-surface tool dispatch completion: ${String(result.failure)}`,
  )
}

function decodeToolDispatchCancellation(
  value: ToolDispatchBoundaryValue,
): Schema.Schema.Type<typeof ToolDispatchCancellation> {
  const result = Schema.decodeUnknownResult(ToolDispatchCancellation)(value)
  if (Result.isSuccess(result)) return result.success

  throw new Error(
    `Malformed execution-surface tool dispatch cancellation: ${String(result.failure)}`,
  )
}

function asRecord(
  value: ToolDispatchBoundaryValue,
): ToolDispatchRecord | undefined {
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(ToolDispatchRecordSchema)(value),
  )
}

function isAbortSignal(value: ToolDispatchBoundaryValue): value is AbortSignal {
  return (
    Predicate.isObject(value) &&
    Schema.is(Schema.Boolean)(value.aborted) &&
    Predicate.isFunction(value.addEventListener) &&
    Predicate.isFunction(value.removeEventListener)
  )
}

function readInvocationRuntimeFields(
  value: ToolDispatchBoundaryValue,
): ToolDispatchRuntimeFields {
  const record = asRecord(value)
  const signal = isAbortSignal(record?.signal) ? record.signal : undefined
  let onStarted: ToolDispatchRuntimeFields["onStarted"]
  if (Predicate.isFunction(record?.onStarted)) {
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: Predicate.isFunction establishes the decoded extension is callable; ToolDispatchInvocation owns the callback signature used here.
    onStarted = record.onStarted as ToolDispatchInvocation["onStarted"]
  }

  const runtimeFields: ToolDispatchRuntimeFields = {}
  if (signal !== undefined) runtimeFields.signal = signal
  if (onStarted !== undefined) runtimeFields.onStarted = onStarted
  return runtimeFields
}

function formatToolResultJson(value: ToolDispatchBoundaryValue): string {
  if (value === undefined) return ""
  try {
    return JSON.stringify(value, null, 2) ?? "[unsupported tool result]"
  } catch {
    return "[unserializable tool result]"
  }
}

function toErrorMessage(value: ToolDispatchBoundaryValue): string {
  if (value instanceof Error) return value.message
  if (Schema.is(Schema.String)(value)) return value
  return formatToolResultJson(value) || String(value)
}

function toolDispatchCancellationMessage(signal: AbortSignal): string {
  switch (signal.reason) {
    case "terminated":
      return "Code Mode execution terminated."
    case "timeout":
      return "Code Mode execution timed out."
    case "race_lost":
      return "Tool Program race loser was cancelled."
    case "pause_lease_expired":
      return "Tool Program pause lease expired."
    default:
      return "Tool Program child operation was cancelled."
  }
}

function containsEmbeddedDataUrl(value: ToolDispatchBoundaryValue): boolean {
  const pending: ToolDispatchBoundaryValue[] = [value]
  while (pending.length > 0) {
    const current = pending.pop()
    if (Schema.is(Schema.String)(current)) {
      if (/^data:[^;,]+;base64,/i.test(current)) return true
      continue
    }
    if (!Predicate.isObject(current) && !Array.isArray(current)) continue
    if (Array.isArray(current)) {
      pending.push(...current)
      continue
    }
    pending.push(...Object.values(current))
  }
  return false
}

const DATA_URL_PARTS = /^data:([^;,]+);base64,(.*)$/su

const InlineDataUrlImageSchema = Schema.Struct({
  type: Schema.Literal("input_image"),
  imageUrl: Schema.String.check(Schema.isPattern(DATA_URL_PARTS)),
})
const InputTextSchema = Schema.Struct({
  type: Schema.Literals(["input_text", "text"]),
  text: Schema.String,
})
const ImageReferenceSchema = Schema.Struct({
  type: Schema.Literal("input_image"),
  imageUrl: Schema.String,
})
const decodeInlineDataUrlImage = Schema.decodeUnknownOption(
  InlineDataUrlImageSchema,
)
const decodeMcpBinaryItemText = Schema.decodeUnknownOption(
  Schema.fromJsonString(McpBinaryItemSchema),
)
const decodeInputText = Schema.decodeUnknownOption(InputTextSchema)
const decodeImageReference = Schema.decodeUnknownOption(ImageReferenceSchema)
const decodeToolFileText = Schema.decodeUnknownOption(
  Schema.fromJsonString(StoredToolFileSchema),
)

type InlineBinary = { readonly base64: string; readonly mimeType: string }

function inlineBinaryOf(
  value: ToolDispatchBoundaryValue,
): InlineBinary | undefined {
  const image = decodeInlineDataUrlImage(value)
  if (Option.isSome(image)) {
    const parts = DATA_URL_PARTS.exec(image.value.imageUrl)
    return { base64: parts?.[2] ?? "", mimeType: parts?.[1] ?? "" }
  }
  const item = decodeMcpBinaryItem(value)
  if (Option.isSome(item)) return binaryOfMcpItem(item.value)
  const text = decodeInputText(value)
  if (Option.isNone(text)) return undefined
  const carried = decodeMcpBinaryItemText(text.value.text)
  return Option.isSome(carried) ? binaryOfMcpItem(carried.value) : undefined
}

function storedFileOf(
  value: ToolDispatchBoundaryValue,
  store: ToolFileStore,
): Promise<ToolFile | undefined> | undefined {
  const reference = decodeImageReference(value)
  const referenced = Option.isSome(reference)
    ? toolFileReferencePath(reference.value.imageUrl)
    : undefined
  if (referenced !== undefined) return store.describe(referenced)
  const text = decodeInputText(value)
  if (Option.isNone(text)) return undefined
  const file = decodeToolFileText(text.value.text)
  return Option.isSome(file) ? store.describe(file.value.path) : undefined
}

async function withSavedToolFiles(
  value: ToolDispatchBoundaryValue,
  store: ToolFileStore,
): Promise<ToolDispatchBoundaryValue> {
  const binary = inlineBinaryOf(value)
  if (binary !== undefined) return (await store.save(binary)) ?? value
  const stored = storedFileOf(value, store)
  if (stored !== undefined) return (await stored) ?? value
  if (Array.isArray(value))
    return Promise.all(value.map((entry) => withSavedToolFiles(entry, store)))
  if (!Predicate.isObject(value)) return value
  return Object.fromEntries(
    await Promise.all(
      Object.entries(value).map(
        async ([key, entry]) =>
          [key, await withSavedToolFiles(entry, store)] as const,
      ),
    ),
  )
}

function copyToolProgramResultBoundary(value: ToolDispatchBoundaryValue) {
  const copied = copyToolProgramPlainData({
    value,
    mode: "outbound_result",
  })
  if (!copied.ok) {
    throw new ToolProgramResultBoundaryError(
      `Tool dispatch result contains invalid Tool Program data (${copied.failure.code}) at ${copied.failure.path}.`,
    )
  }
  if (containsEmbeddedDataUrl(copied.value)) {
    throw new ToolProgramResultBoundaryError(
      "Tool dispatch result contains embedded base64 media; return a host-owned artifact reference instead.",
    )
  }
  return copied.value
}

async function invokeWithAbort<T>(
  signal: AbortSignal | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  if (!signal) return operation()
  if (signal.aborted) {
    throw new Error(toolDispatchCancellationMessage(signal))
  }

  const value = await operation()
  if (signal.aborted) {
    throw new Error(toolDispatchCancellationMessage(signal))
  }
  return value
}

function safeIdSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_") || "id"
}

const TOOL_DISPATCH_PART_COUNT_BASE = 10_000

function seedTargetAssistantItem(input: {
  state: ProcessorTurnStreamState
  target: NonNullable<RunnerToolDispatchStream["target"]>
}) {
  const itemID = input.target.itemID.trim()
  if (!itemID) return

  const createdAt = input.target.createdAt ?? Date.now()
  input.state.transcriptTurnStarted = true
  input.state.lastItemID = itemID
  input.state.currentAssistant = {
    itemID,
    parentID: input.target.parentItemID || "root",
    createdAt,
    partsByIndex: new Map(),
    contentIndexAliases: new Map(),
    pendingBufferedAssistantText: new Map(),
    finalInfoEmitted: false,
  }
  input.state.transcriptItemsByItemID.set(itemID, {
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: The stream target comes from the processor transcript owner and this adapter preserves its opaque branded identity.
    itemID: itemID as never,
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: This seeded transcript item is specifically the target assistant-message variant.
    itemType: "assistant_message" as never,
    itemIndex: input.target.itemIndex ?? 0,
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: This seeded transcript item is specifically authored by the assistant role.
    role: "assistant" as never,
    nextPartOrder: input.target.nextPartOrder ?? 0,
  })
  input.state.partCount = Math.max(
    input.state.partCount,
    TOOL_DISPATCH_PART_COUNT_BASE,
  )
}

function generatedToolCallId(input: {
  options: RunnerToolDispatchHostOptions
  invocation: ToolDispatchInvocation
  childIndex: number
}): string {
  const configured = input.options
    .createToolCallId?.({
      invocation: input.invocation,
      childIndex: input.childIndex,
    })
    ?.trim()
  return (
    configured ||
    `tool-dispatch:${safeIdSegment(input.invocation.parentToolCallId || "root")}:${input.childIndex}`
  )
}

function generatedSource(input: {
  options: RunnerToolDispatchHostOptions
  invocation: ToolDispatchInvocation
  childIndex: number
  toolCallId: string
}): ToolDispatchSource | undefined {
  const source = input.options.createSource?.({
    invocation: input.invocation,
    childIndex: input.childIndex,
    toolCallId: input.toolCallId,
  })
  return source
}

function toolName(entry: RunnerToolDispatchCatalogEntry): string {
  return entry.descriptor.toolName?.trim() || entry.descriptor.name
}

function toolTitle(entry: RunnerToolDispatchCatalogEntry): string | undefined {
  return entry.descriptor.displayName?.trim() || undefined
}

function attemptError(input: ToolExecutionError) {
  const error: MutableToolExecutionError = {
    code: input.code,
    message: input.message,
    retryable: input.retryable === true,
  }
  if (input.status !== undefined) error.status = input.status
  if (input.details !== undefined) error.details = input.details
  return {
    ok: false,
    error,
  } satisfies ToolExecutionErrorValue
}

function attemptSuccess(data: ToolDispatchBoundaryValue) {
  return {
    ok: true,
    data,
  } satisfies ToolExecutionValue
}

function textContentFromResult(
  result: ToolDispatchBoundaryValue,
): string | undefined {
  const content = asRecord(result)?.content
  if (!Array.isArray(content)) return undefined

  const text = content
    .map((entry) => {
      const record = asRecord(entry)
      return record?.type === "input_text" &&
        Schema.is(Schema.String)(record.text)
        ? record.text.trim()
        : ""
    })
    .filter(Boolean)
    .join("\n")
    .trim()

  return text || undefined
}

function normalizeCanonicalToolResult(
  result: ToolDispatchBoundaryValue,
): ToolDispatchRecord | undefined {
  const record = asRecord(result)
  if (!record || !Array.isArray(record.content)) return undefined

  const content: ProcessorModelContent[] = []
  for (const entry of record.content) {
    const decoded = decodeProcessorModelContentOption(entry)
    if (Option.isNone(decoded)) return undefined
    content.push(decoded.value)
  }

  const normalized: ToolDispatchRecord = {
    ...record,
    content,
    details: asRecord(record.details) || {},
  }
  if (Schema.is(Schema.String)(record.title)) normalized.title = record.title
  if (record.isError === true) normalized.isError = true
  return normalized
}

function normalizeStructuredToolResult(
  result: ToolDispatchBoundaryValue,
): ToolDispatchRecord | undefined {
  const canonical = normalizeCanonicalToolResult(result)
  if (canonical) return canonical

  try {
    return normalizePiExecutionResult(result)
  } catch {
    return undefined
  }
}

function decodeToolProgramPauseRequestOption(
  value: ToolDispatchBoundaryValue,
): ToolProgramPauseRequestValue | undefined {
  const decoded = Schema.decodeUnknownResult(ToolProgramPauseRequest)(value)
  return Result.isSuccess(decoded) ? decoded.success : undefined
}

function pauseRequestFromStructuredResult(input: {
  structuredResult?: ToolDispatchRecord
  toolCallId: string
  path: string
}): ToolProgramPauseRequestValue | undefined {
  const details = asRecord(input.structuredResult?.details)
  const candidate =
    details?.toolProgramPause ??
    details?.pause ??
    input.structuredResult?.toolProgramPause ??
    input.structuredResult?.pause
  const candidateRecord = asRecord(candidate)
  if (!candidateRecord || Schema.is(ToolProgramPauseState)(candidate))
    return undefined

  return decodeToolProgramPauseRequestOption({
    ...candidateRecord,
    toolCallId: Schema.is(Schema.String)(candidateRecord.toolCallId)
      ? candidateRecord.toolCallId
      : input.toolCallId,
    toolPath: Schema.is(Schema.String)(candidateRecord.toolPath)
      ? candidateRecord.toolPath
      : input.path,
  })
}

function normalizeToolFailure(input: {
  result?: ToolDispatchBoundaryValue
  fallbackMessage: string
}): ToolExecutionErrorValue {
  const record = asRecord(input.result)
  const details = asRecord(record?.details)
  const detailsMessage =
    Schema.is(Schema.String)(details?.error) && details.error.trim()
      ? details.error.trim()
      : Schema.is(Schema.String)(details?.message) && details.message.trim()
        ? details.message.trim()
        : undefined
  const message =
    Schema.is(Schema.String)(record?.error) && record.error.trim()
      ? record.error.trim()
      : Schema.is(Schema.String)(record?.message) && record.message.trim()
        ? record.message.trim()
        : (detailsMessage ?? textContentFromResult(input.result)) ||
          input.fallbackMessage

  return attemptError({
    code: "TOOL_ERROR",
    message: redactCredentialTextForModel(message),
    status: "error",
    ...(details ? { details } : {}),
    retryable: false,
  })
}

function normalizeToolException(
  cause: ToolDispatchBoundaryValue,
): ToolExecutionErrorValue {
  return attemptError({
    code: "TOOL_EXCEPTION",
    message: toErrorMessage(cause),
    status: "exception",
    retryable: false,
  })
}

function attachSourceToResult(input: {
  result: ToolDispatchBoundaryValue
  source?: ToolDispatchSource
}): ToolDispatchBoundaryValue {
  const record = asRecord(input.result)
  if (!record || !Array.isArray(record.content) || !input.source) {
    return input.result
  }

  return {
    ...record,
    details: {
      ...asRecord(record.details),
      source: input.source,
    },
  }
}

function normalizeTranscriptResult(input: {
  result: ToolDispatchBoundaryValue
  source?: ToolDispatchSource
  isError?: boolean
}): ToolDispatchRecord {
  const record = asRecord(input.result)
  const structuredResult = normalizeCanonicalToolResult(input.result)
  const details = {
    ...asRecord(record?.details),
    ...(input.source ? { source: input.source } : {}),
  }
  const content = structuredResult?.content || [
    {
      type: "input_text",
      text: formatToolResultJson(input.result),
    },
  ]

  const normalized: ToolDispatchRecord = {
    content,
    details,
  }
  if (Schema.is(Schema.String)(record?.title)) normalized.title = record.title
  if (input.isError || record?.isError === true) normalized.isError = true
  return normalized
}

function workspaceReadLength(result: ToolDispatchRecord | undefined) {
  if (!result || result.isError === true || !Array.isArray(result.content))
    return undefined
  let length = 0
  for (const item of result.content) {
    const part = asRecord(item)
    if (part?.type !== "input_text" || !Schema.is(Schema.String)(part.text))
      return undefined
    length += part.text.length
  }
  return length
}

function normalizeToolCallResultForTranscript(input: {
  entry: RunnerToolDispatchCatalogEntry
  rawResult: ToolDispatchBoundaryValue
  structuredResult?: ToolDispatchRecord
  source?: ToolDispatchSource
}): ToolDispatchRecord {
  if (input.entry.workspaceRead && input.source?.kind === "tool_program") {
    const length = workspaceReadLength(input.structuredResult)
    if (length !== undefined)
      return normalizeTranscriptResult({
        result: canonicalTextResult(`${length} chars`),
        source: input.source,
      })
  }
  const transcriptResult = input.structuredResult
    ? attachSourceToResult({
        result: input.structuredResult,
        ...(input.source ? { source: input.source } : {}),
      })
    : {
        content: [
          {
            type: "input_text",
            text: formatToolResultJson(input.rawResult),
          },
        ],
        details: {},
      }

  return normalizeTranscriptResult({
    result: transcriptResult,
    ...(input.source ? { source: input.source } : {}),
    isError: input.structuredResult?.isError === true,
  })
}

function normalizeRawToolErrorResult(input: {
  rawResult: ToolDispatchBoundaryValue
  structuredResult?: ToolDispatchRecord
}): ToolExecutionErrorValue {
  return normalizeToolFailure({
    result: input.structuredResult || {
      content: [
        {
          type: "input_text",
          text: formatToolResultJson(input.rawResult),
        },
      ],
      details: {},
      isError: true,
    },
    fallbackMessage: "Tool returned an error result.",
  })
}

function canonicalTextResult(text: string) {
  return {
    content: [
      {
        type: "input_text",
        text,
      },
    ],
    details: {},
  }
}

function completePendingToolCallsAsCancelled(input: {
  transcript: ToolDispatchTranscript
  message: string
}) {
  if (input.transcript.completed) return

  const pending = Array.from(input.transcript.pendingToolCalls.values())
  input.transcript.pendingToolCalls.clear()

  for (const toolCall of pending) {
    if (!toolCall.started) {
      input.transcript.emitter.beginToolCall({
        toolCallID: toolCall.toolCallID,
        toolName: toolCall.toolName,
        args: toolCall.args,
        contentIndex: toolCall.contentIndex,
        timestamp: toolCall.startedAt,
        ...(toolCall.title ? { title: toolCall.title } : {}),
      })
    }
    input.transcript.emitter.completeToolCall({
      toolCallID: toolCall.toolCallID,
      toolName: toolCall.toolName,
      args: toolCall.args,
      result: normalizeTranscriptResult({
        result: {
          content: [
            {
              type: "input_text",
              text: input.message,
            },
          ],
          details: {},
          isError: true,
        },
        ...(toolCall.source ? { source: toolCall.source } : {}),
        isError: true,
      }),
      contentIndex: toolCall.contentIndex,
      isError: true,
      ...(toolCall.title ? { title: toolCall.title } : {}),
    })
  }
}

function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9_]+/i)
    .map((token) => token.trim())
    .filter(Boolean)
}

const MAX_TOOL_PATH_DISTANCE_CHARS = 256

function levenshteinDistance(left: string, right: string): number {
  const a =
    left.length > MAX_TOOL_PATH_DISTANCE_CHARS
      ? left.slice(0, MAX_TOOL_PATH_DISTANCE_CHARS)
      : left
  const b =
    right.length > MAX_TOOL_PATH_DISTANCE_CHARS
      ? right.slice(0, MAX_TOOL_PATH_DISTANCE_CHARS)
      : right
  const shorter = a.length <= b.length ? a : b
  const longer = a.length <= b.length ? b : a
  let previous = Array.from({ length: shorter.length + 1 }, (_, i) => i)
  let current = Array.from({ length: shorter.length + 1 }, () => 0)

  for (let row = 1; row <= longer.length; row += 1) {
    current[0] = row
    for (let col = 1; col <= shorter.length; col += 1) {
      const cost = longer[row - 1] === shorter[col - 1] ? 0 : 1
      const deletion = previous[col] ?? 0
      const insertion = current[col - 1] ?? 0
      const substitution = previous[col - 1] ?? 0
      current[col] = Math.min(deletion + 1, insertion + 1, substitution + cost)
    }
    const swapped = previous
    previous = current
    current = swapped
  }

  return previous[shorter.length] ?? 0
}

function nearestToolPaths(
  catalog: readonly RunnerToolDispatchCatalogEntry[],
  path: string,
): string[] {
  const query = path.toLowerCase()
  const queryTokens = tokenizeQuery(path)

  return catalog
    .map((entry) => {
      const candidate = entry.path.toLowerCase()
      const distance = levenshteinDistance(candidate, query)
      const tokenBonus = queryTokens.filter((token) =>
        candidate.includes(token),
      ).length
      return {
        path: entry.path,
        score: distance - tokenBonus * 4,
      }
    })
    .sort((left, right) => left.score - right.score)
    .slice(0, 3)
    .map((entry) => entry.path)
}

export function createToolDispatchHost(
  options: RunnerToolDispatchHostOptions,
): ToolDispatchHost {
  const catalog = [...options.catalog]
  const byPath = new Map(catalog.map((entry) => [entry.path, entry]))
  const transcripts = new Map<string, ToolDispatchTranscript>()
  const pausedDispatches = new Map<string, PausedToolDispatch>()
  let nextChildToolCallIndex = 1

  const ensureTranscript = (
    parentToolCallId: string | undefined,
  ): ToolDispatchTranscript | undefined => {
    const stream = options.getStream?.({ parentToolCallId })
    if (!stream) return undefined

    const transcriptKey = parentToolCallId || "execution-surface"
    const existing = transcripts.get(transcriptKey)
    if (existing && !existing.completed) {
      return existing
    }

    const state = Executor.turn.streamState.create({
      turnID: stream.turnID,
      existingMessages: stream.existingMessages || [],
      ...(stream.threadPrompt ? { threadPrompt: stream.threadPrompt } : {}),
      toolDescriptors:
        stream.toolDescriptors && stream.toolDescriptors.length > 0
          ? stream.toolDescriptors
          : catalog.map((entry) => ({
              ...entry.descriptor,
              name: toolName(entry),
            })),
    })
    if (stream.target) {
      seedTargetAssistantItem({
        state,
        target: stream.target,
      })
    }
    const transcript: ToolDispatchTranscript = {
      emitter: Executor.turn.programmaticEmitter.create({
        state,
        emitStreamEvent: (event) => stream.emitStreamEvent(event),
      }),
      ...(stream.flushStreamEvents
        ? { flushStreamEvents: stream.flushStreamEvents }
        : {}),
      nextContentIndex: stream.target?.nextContentIndex ?? 0,
      completed: false,
      pendingToolCalls: new Map(),
      pendingAbortControllers: new Map(),
      pendingAcknowledgements: new Map(),
    }
    transcripts.set(transcriptKey, transcript)
    return transcript
  }

  const complete = (completionInput: ToolDispatchCompletion) => {
    const completion = decodeToolDispatchCompletion(completionInput)
    const transcriptKey = completion.parentToolCallId || "execution-surface"
    const transcript = transcripts.get(transcriptKey)
    if (!transcript || transcript.completed) return

    transcript.completed = true
    transcripts.delete(transcriptKey)
  }

  const cancel = async (cancelInput: ToolDispatchCancellation) => {
    const cancellation = decodeToolDispatchCancellation(cancelInput)
    const transcriptKey = cancellation.parentToolCallId || "execution-surface"
    const transcript = transcripts.get(transcriptKey)
    if (!transcript || transcript.completed) return

    transcript.cancellationMessage =
      cancellation.message || "Execution-surface tool dispatch was cancelled."
    const pendingAcknowledgements = [
      ...transcript.pendingAcknowledgements.values(),
    ]
    for (const controller of transcript.pendingAbortControllers.values()) {
      controller.abort(transcript.cancellationMessage)
    }
    transcript.pendingAbortControllers.clear()
    await Promise.all(pendingAcknowledgements)
    completePendingToolCallsAsCancelled({
      transcript,
      message: transcript.cancellationMessage,
    })
    for (const [toolCallId, paused] of pausedDispatches) {
      if (paused.transcript === transcript) pausedDispatches.delete(toolCallId)
    }
    transcript.completed = true
    transcripts.delete(transcriptKey)
  }

  const invoke = async (
    rawAttempt: ToolDispatchInvocation,
  ): Promise<ToolDispatchResult> => {
    const invocation = decodeToolDispatchInvocation(rawAttempt)
    const runtimeFields = readInvocationRuntimeFields(rawAttempt)
    const childIndex = nextChildToolCallIndex++
    const toolCallId = generatedToolCallId({
      options,
      invocation,
      childIndex,
    })
    const source = generatedSource({
      options,
      invocation,
      childIndex,
      toolCallId,
    })
    const entry = byPath.get(invocation.path)

    if (!entry) {
      const suggestions = nearestToolPaths(catalog, invocation.path)
      const result = attemptError({
        code: "UNKNOWN_TOOL_PATH",
        message: [
          `Unknown tool path "${invocation.path}".`,
          suggestions.length > 0
            ? `Did you mean ${suggestions.map((value) => `"${value}"`).join(", ")}?`
            : "Use tool discovery to find callable tool paths.",
        ].join(" "),
        status: "not_found",
        details: {
          path: invocation.path,
          suggestions,
        },
        retryable: false,
      })
      return {
        toolCallId,
        path: invocation.path,
        ...(source ? { source } : {}),
        status: "error",
        result,
        error: result.error,
        isError: true,
        toolExecution: {
          toolCallId,
          path: invocation.path,
          status: "error",
          result,
          error: result.error,
          isError: true,
        },
      }
    }

    const resolvedToolName = toolName(entry)
    const title = toolTitle(entry)
    const args = invocation.args || {}
    const transcript = ensureTranscript(invocation.parentToolCallId)
    const hostCancellation = new AbortController()
    const effectiveSignal = runtimeFields.signal
      ? AbortSignal.any([runtimeFields.signal, hostCancellation.signal])
      : hostCancellation.signal
    const contentIndex = transcript?.nextContentIndex ?? 0
    const startedAt = Date.now()
    let transcriptStarted = false
    let acknowledgeHostSettlement: (() => void) | undefined
    const hostSettlement = new Promise<void>((resolve) => {
      acknowledgeHostSettlement = resolve
    })
    const startTranscript = async (invocationStartedAt = startedAt) => {
      if (!transcript || transcript.completed || transcriptStarted) return
      transcriptStarted = true
      transcript.emitter.beginToolCall({
        toolCallID: toolCallId,
        toolName: resolvedToolName,
        args,
        contentIndex,
        timestamp: invocationStartedAt,
        ...(title ? { title } : {}),
      })
      const pending = transcript.pendingToolCalls.get(toolCallId)
      if (pending) pending.started = true
      await transcript.flushStreamEvents?.()
    }
    if (transcript) {
      transcript.nextContentIndex += 1
      transcript.pendingToolCalls.set(toolCallId, {
        toolCallID: toolCallId,
        toolName: resolvedToolName,
        args,
        contentIndex,
        started: false,
        startedAt,
        ...titleFields(title),
        ...sourceFields(source),
      })
      transcript.pendingAbortControllers.set(toolCallId, hostCancellation)
      transcript.pendingAcknowledgements.set(toolCallId, hostSettlement)
    }
    runtimeFields.onStarted?.({
      toolCallId,
      path: invocation.path,
      ...sourceFields(source),
    })
    if (source?.kind !== "tool_program") await startTranscript(startedAt)

    try {
      const rawHostResult = await invokeWithAbort(effectiveSignal, () =>
        entry.invoke({
          args,
          toolCallId,
          ...sourceFields(source),
          signal: effectiveSignal,
        }),
      )
      if (effectiveSignal.aborted) {
        throw new Error(toolDispatchCancellationMessage(effectiveSignal))
      }
      let rawResult = rawHostResult
      if (source?.kind === "tool_program") {
        rawResult = copyToolProgramResultBoundary(
          options.toolFiles === undefined
            ? rawHostResult
            : await withSavedToolFiles(rawHostResult, options.toolFiles),
        )
        await startTranscript(startedAt)
      }
      const structuredResult = normalizeStructuredToolResult(rawResult)
      const pause = pauseRequestFromStructuredResult({
        ...(structuredResult ? { structuredResult } : {}),
        toolCallId,
        path: invocation.path,
      })
      const isError = !pause && structuredResult?.isError === true
      const result = pause
        ? attemptError({
            code: "TOOL_PROGRAM_PAUSED",
            message: pause.message,
            status: "paused",
            details: {
              pause,
            },
            retryable: true,
          })
        : isError
          ? normalizeRawToolErrorResult({
              rawResult,
              ...(structuredResult ? { structuredResult } : {}),
            })
          : attemptSuccess(structuredResult ?? rawResult)

      if (pause) {
        pausedDispatches.set(toolCallId, {
          entry,
          args,
          toolCallId,
          path: invocation.path,
          signal: effectiveSignal,
          ...sourceFields(source),
          ...(transcript === undefined ? {} : { transcript }),
          contentIndex,
          resolvedToolName,
          startedAt,
          ...titleFields(title),
        })
      } else if (transcript && transcriptStarted && !transcript.completed) {
        transcript.pendingToolCalls.delete(toolCallId)
        transcript.emitter.completeToolCall({
          toolCallID: toolCallId,
          toolName: resolvedToolName,
          args,
          result: normalizeToolCallResultForTranscript({
            entry,
            rawResult,
            ...structuredResultFields(structuredResult),
            ...sourceFields(source),
          }),
          contentIndex,
          isError,
          ...titleFields(title),
        })
        await transcript.flushStreamEvents?.()
      }

      const toolExecution: MutableToolExecutionResult = {
        toolCallId,
        path: invocation.path,
        status: pause ? "paused" : result.ok ? "completed" : "error",
        result,
      }
      if (pause !== undefined) toolExecution.pause = pause
      if (!result.ok) {
        toolExecution.error = result.error
        if (pause === undefined) toolExecution.isError = true
      }
      return {
        ...toolExecution,
        ...(source ? { source } : {}),
        toolExecution,
      }
    } catch (cause) {
      if (cause instanceof ToolProgramResultBoundaryError) {
        transcript?.pendingToolCalls.delete(toolCallId)
        throw cause
      }
      const stopped = hostStoppedAnsweringIn(cause)
      const denied = cause instanceof ProgramAccountDenied
      const normalized = denied
        ? attemptError({
            code: "permission_denied",
            message: cause.message,
            retryable: false,
          })
        : normalizeToolException(Option.getOrElse(stopped, () => cause))
      const toolProgramDefect =
        !denied &&
        source?.kind === "tool_program" &&
        !effectiveSignal.aborted &&
        Option.isNone(stopped)
      const publicExceptionMessage = toolProgramDefect
        ? "A tool failed unexpectedly."
        : normalized.error.message
      await startTranscript(startedAt)
      if (
        transcript &&
        transcriptStarted &&
        !transcript.completed &&
        !transcript.cancellationMessage
      ) {
        transcript.pendingToolCalls.delete(toolCallId)
        transcript.emitter.completeToolCall({
          toolCallID: toolCallId,
          toolName: resolvedToolName,
          args,
          result: normalizeTranscriptResult({
            result: {
              ...canonicalTextResult(publicExceptionMessage),
              isError: true,
            },
            ...(source ? { source } : {}),
            isError: true,
          }),
          contentIndex,
          isError: true,
          ...(title ? { title } : {}),
        })
        await transcript.flushStreamEvents?.()
      }
      const failedResult: ToolDispatchResult = {
        toolCallId,
        path: invocation.path,
        ...(source ? { source } : {}),
        status: "error",
        result: normalized,
        error: normalized.error,
        isError: true,
        toolExecution: {
          toolCallId,
          path: invocation.path,
          status: "error",
          result: normalized,
          error: normalized.error,
          isError: true,
        },
      }
      return toolProgramDefect
        ? attachToolDispatchPrivateFault(failedResult, cause)
        : failedResult
    } finally {
      transcript?.pendingAbortControllers.delete(toolCallId)
      transcript?.pendingAcknowledgements.delete(toolCallId)
      acknowledgeHostSettlement?.()
    }
  }

  return {
    invoke,
    resolvePaused: async (command: ToolProgramHostResolutionCommand) => {
      const paused = pausedDispatches.get(command.childToolCallId)
      if (!paused || paused.path !== command.toolPath) {
        const result = attemptError({
          code: "HOST_RESOLUTION_TARGET_MISMATCH",
          message: "The host resolution does not match a paused child tool.",
          status: "error",
          retryable: false,
        })
        return {
          toolCallId: command.childToolCallId,
          path: command.toolPath,
          status: "error",
          result,
          error: result.error,
          isError: true,
          toolExecution: {
            toolCallId: command.childToolCallId,
            path: command.toolPath,
            status: "error",
            result,
            error: result.error,
            isError: true,
          },
        }
      }
      pausedDispatches.delete(command.childToolCallId)

      let rawResult: ToolDispatchBoundaryValue
      let structuredResult: ReturnType<typeof normalizeStructuredToolResult>
      let isError = command.decision !== "allow"
      if (command.decision === "allow") {
        rawResult = await invokeWithAbort(paused.signal, () =>
          paused.entry.invoke({
            args: paused.args,
            toolCallId: paused.toolCallId,
            ...(paused.source ? { source: paused.source } : {}),
            signal: paused.signal,
          }),
        )
        if (paused.source?.kind === "tool_program") {
          rawResult = copyToolProgramResultBoundary(
            options.toolFiles === undefined
              ? rawResult
              : await withSavedToolFiles(rawResult, options.toolFiles),
          )
        }
        structuredResult = normalizeStructuredToolResult(rawResult)
        const repeatedPause = pauseRequestFromStructuredResult({
          ...(structuredResult ? { structuredResult } : {}),
          toolCallId: paused.toolCallId,
          path: paused.path,
        })
        if (repeatedPause) {
          rawResult = {
            content: [
              {
                type: "input_text" as const,
                text: "The approved tool paused again instead of reaching a terminal outcome.",
              },
            ],
            isError: true,
          }
          structuredResult = normalizeStructuredToolResult(rawResult)
          isError = true
        } else {
          isError = structuredResult?.isError === true
        }
      } else {
        rawResult = {
          content: [
            {
              type: "input_text" as const,
              text:
                command.decision === "deny"
                  ? "The host denied the paused tool action."
                  : "The host cancelled the paused tool action.",
            },
          ],
          isError: true,
        }
        structuredResult = normalizeStructuredToolResult(rawResult)
      }

      const result = isError
        ? normalizeRawToolErrorResult({
            rawResult,
            ...(structuredResult ? { structuredResult } : {}),
          })
        : attemptSuccess(structuredResult ?? rawResult)
      const transcript = paused.transcript
      if (transcript && !transcript.completed) {
        const pending = transcript.pendingToolCalls.get(paused.toolCallId)
        if (pending && !pending.started) {
          pending.started = true
          transcript.emitter.beginToolCall({
            toolCallID: paused.toolCallId,
            toolName: paused.resolvedToolName,
            args: paused.args,
            contentIndex: paused.contentIndex,
            timestamp: paused.startedAt,
            ...titleFields(paused.title),
          })
        }
        transcript.pendingToolCalls.delete(paused.toolCallId)
        transcript.emitter.completeToolCall({
          toolCallID: paused.toolCallId,
          toolName: paused.resolvedToolName,
          args: paused.args,
          result: normalizeToolCallResultForTranscript({
            entry: paused.entry,
            rawResult,
            ...structuredResultFields(structuredResult),
            ...sourceFields(paused.source),
          }),
          contentIndex: paused.contentIndex,
          isError,
          ...titleFields(paused.title),
        })
        await transcript.flushStreamEvents?.()
      }
      const toolExecution: ToolExecutionResult = {
        toolCallId: paused.toolCallId,
        path: paused.path,
        status: isError ? "error" : "completed",
        result,
        ...(!result.ok ? { error: result.error, isError: true } : {}),
      }
      return {
        ...toolExecution,
        ...(paused.source ? { source: paused.source } : {}),
        toolExecution,
      }
    },
    complete,
    cancel,
  }
}
