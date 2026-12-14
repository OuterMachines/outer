import type {
  ConversationItem,
  ToolCallOutputs,
} from "#outer/conversation/conversation-reader"
import { personWroteEntry } from "#outer/journal/person-author"
import type { FleetFactJsonValue } from "@outer/gate/contracts/fleet-fact"
import { TOOL_DISPATCH_PREFIX, toolCallIdSegment } from "@outer/services/tool"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"
import { Predicate } from "effect"

const BYTES_PER_TOKEN = 4
const MESSAGE_TOKENS = 5_000
const TOOL_TOKENS = 1_000
const MESSAGE_TRANSCRIPT_TOKENS = 20_000
const TOOL_TRANSCRIPT_TOKENS = 10_000
const RECENT_ENTRIES = 40
const PROGRAM_SUMMARY_OPERATIONS_LIMIT = 32
const BINARY_SAMPLE_CHARS = 4_096
const BINARY_OMISSION_PLACEHOLDER = "<binary omitted>"
const OMISSION_NOTICE = "Some conversation entries were omitted."

type ReviewEntryRole = "author" | "agent" | "tool"

type ReviewEntry = {
  readonly role: ReviewEntryRole
  readonly text: string
  readonly tokens: number
}

type ToolCallItem = Extract<ConversationItem, { readonly kind: "tool_call" }>

export function approximateTokens(text: string) {
  return Math.ceil(text.length / BYTES_PER_TOKEN)
}

export function truncateForReview(text: string, maxTokens: number) {
  const maxLength = maxTokens * BYTES_PER_TOKEN
  if (text.length <= maxLength) return text
  const marker = `<truncated omitted_approx_tokens="${approximateTokens(text.slice(maxLength))}" />`
  if (maxLength <= marker.length) return marker
  const available = maxLength - marker.length
  const prefix = Math.floor(available / 2)
  return `${text.slice(0, prefix)}${marker}${text.slice(text.length - (available - prefix))}`
}

function isControlCharCode(code: number) {
  return (
    (code < 0x20 &&
      code !== 0x09 &&
      code !== 0x0a &&
      code !== 0x0d &&
      code !== 0x1b) ||
    code === 0x7f ||
    (code >= 0x80 && code <= 0x9f)
  )
}

function looksBinaryText(text: string): boolean {
  const sampleLength = Math.min(text.length, BINARY_SAMPLE_CHARS)
  if (sampleLength < 16) return false
  let nulCount = 0
  let suspiciousCount = 0
  for (let index = 0; index < sampleLength; index += 1) {
    const code = text.charCodeAt(index)
    if (code === 0) nulCount += 1
    if (code === 0xfffd || isControlCharCode(code)) suspiciousCount += 1
  }
  if (nulCount >= 2) return true
  return suspiciousCount >= 8 && suspiciousCount / sampleLength >= 0.08
}

function sanitizeBinaryText(text: string): string {
  return looksBinaryText(text) ? BINARY_OMISSION_PLACEHOLDER : text
}

function sanitizeBinaryFactValue(
  value: FleetFactJsonValue,
): FleetFactJsonValue {
  if (Predicate.isString(value)) return sanitizeBinaryText(value)
  if (
    value === null ||
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value)
  ) {
    return value
  }
  if (Array.isArray(value)) return value.map(sanitizeBinaryFactValue)
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      sanitizeBinaryFactValue(nested),
    ]),
  )
}

function sanitizedToolCallOutputs(outputs: ToolCallOutputs): ToolCallOutputs {
  return {
    ...outputs,
    summary: sanitizeBinaryText(outputs.summary),
    result:
      outputs.result === null ? null : sanitizeBinaryFactValue(outputs.result),
    ...(outputs.body === undefined
      ? {}
      : { body: sanitizeBinaryText(outputs.body) }),
  }
}

function isProgramToolName(name: string) {
  return name === "program_run" || name === "program_resume"
}

function programExecutionIdOf(item: ToolCallItem): string | undefined {
  if (item.outputs?.program !== undefined) {
    return item.outputs.program.executionId
  }
  const executionId = item.inputs?.execution_id
  return Predicate.isString(executionId) && executionId.length > 0
    ? executionId
    : undefined
}

function hasFailedProgramState(item: ToolCallItem): boolean {
  if (item.value.status === "error" || item.value.disposition === "failed") {
    return true
  }
  const program = item.outputs?.program
  if (program === undefined) return false
  if (
    program.status === "failed" ||
    program.status === "terminated" ||
    program.status === "expired" ||
    program.status === "lost"
  ) {
    return true
  }
  return program.operations.some((operation) => operation.status === "failed")
}

function isInnerToolCallOf(input: {
  readonly inner: ToolCallItem
  readonly innerIndex: number
  readonly outer: ToolCallItem
  readonly outerIndex: number
  readonly outerControllerSeg: string
  readonly outerExecutionSeg: string | undefined
}): boolean {
  const { inner, outer } = input
  if (inner.value.toolCallId === outer.value.toolCallId) return false
  if (inner.value.attemptId !== outer.value.attemptId) return false
  if (inner.value.toolCallId.startsWith(`${outer.value.toolCallId}:`)) {
    return true
  }
  if (!inner.value.toolCallId.startsWith(`${TOOL_DISPATCH_PREFIX}:`)) {
    return false
  }
  const segments = inner.value.toolCallId.split(":")
  if (segments.length < 4) return false
  return (
    segments[2] === input.outerControllerSeg ||
    (input.outerExecutionSeg !== undefined &&
      segments[3] === input.outerExecutionSeg &&
      input.innerIndex < input.outerIndex)
  )
}

function buildInnerIndicesByOuter(
  eligible: ReadonlyArray<ConversationItem>,
): ReadonlyMap<number, ReadonlyArray<number>> {
  const result = new Map<number, ReadonlyArray<number>>()
  for (let outerIndex = 0; outerIndex < eligible.length; outerIndex += 1) {
    const outer = eligible[outerIndex]
    if (
      outer === undefined ||
      outer.kind !== "tool_call" ||
      !isProgramToolName(outer.value.name) ||
      outer.outputs === null ||
      hasFailedProgramState(outer)
    ) {
      continue
    }
    const outerControllerSeg = toolCallIdSegment(outer.value.toolCallId)
    const executionId = programExecutionIdOf(outer)
    const outerExecutionSeg =
      executionId === undefined ? undefined : toolCallIdSegment(executionId)
    const matches: Array<number> = []
    for (let innerIndex = 0; innerIndex < eligible.length; innerIndex += 1) {
      const inner = eligible[innerIndex]
      if (inner === undefined || inner.kind !== "tool_call") continue
      if (
        isInnerToolCallOf({
          inner,
          innerIndex,
          outer,
          outerIndex,
          outerControllerSeg,
          outerExecutionSeg,
        })
      ) {
        matches.push(innerIndex)
      }
    }
    if (matches.length > 0) result.set(outerIndex, matches)
  }
  return result
}

function summarizedProgramOutput(item: ToolCallItem, innerCallCount: number) {
  const outputs = item.outputs
  if (outputs === null) return null
  const program = outputs.program
  if (program === undefined) {
    return {
      innerCallsInTranscript: innerCallCount,
      omitted:
        "Duplicated program wrapper output omitted; see inner tool calls in transcript.",
    }
  }
  const omittedOperations =
    program.omitted +
    Math.max(0, program.operations.length - PROGRAM_SUMMARY_OPERATIONS_LIMIT)
  const recentOperations = program.operations
    .slice(-PROGRAM_SUMMARY_OPERATIONS_LIMIT)
    .map((operation) => `${operation.name}:${operation.status}`)
  return {
    executionId: program.executionId,
    status: program.status,
    operations: recentOperations,
    ...(omittedOperations > 0 ? { omittedOperations } : {}),
    innerCallsInTranscript: innerCallCount,
    omitted:
      "Duplicated program wrapper output omitted; see inner tool calls in transcript.",
  }
}

function toolCallOutputForReview(
  item: ToolCallItem,
  summarizedInnerCount: number | undefined,
) {
  if (summarizedInnerCount !== undefined && item.outputs !== null) {
    return summarizedProgramOutput(item, summarizedInnerCount)
  }
  if (
    item.outputs === null ||
    item.value.status === "error" ||
    item.value.disposition === "failed"
  ) {
    return item.outputs
  }
  return sanitizedToolCallOutputs(item.outputs)
}

function entryOf(
  item: ConversationItem,
  authorId: string,
  summarizedInnerCount?: number,
): ReviewEntry | undefined {
  const entry = (role: ReviewEntryRole, text: string, limit?: number) => {
    const shown = redactCredentialTextForModel(text)
    const bounded =
      limit === undefined ? shown : truncateForReview(shown, limit)
    return { role, text: bounded, tokens: approximateTokens(bounded) }
  }
  if (item.kind === "reaction" || item.kind === "delivered") return undefined
  if (item.kind === "turn")
    return personWroteEntry(item.entry, authorId) && item.turn !== null
      ? entry("author", JSON.stringify(item.turn.submission))
      : entry("agent", sanitizeBinaryText(item.summary), MESSAGE_TOKENS)
  if (item.kind === "tool_call")
    return entry(
      "tool",
      JSON.stringify({
        tool: item.value.name,
        input: item.inputs,
        output: toolCallOutputForReview(item, summarizedInnerCount),
      }),
      TOOL_TOKENS,
    )
  return entry(
    "agent",
    sanitizeBinaryText(
      item.kind === "message"
        ? (item.content?.text ?? item.summary)
        : item.summary,
    ),
    MESSAGE_TOKENS,
  )
}

function isAuthorTurn(item: ConversationItem, authorId: string): boolean {
  return (
    item.kind === "turn" &&
    personWroteEntry(item.entry, authorId) &&
    item.turn !== null
  )
}

function selectIncludedEntries(input: {
  readonly eligible: ReadonlyArray<ConversationItem>
  readonly authorId: string
  readonly innerIndicesByOuter: ReadonlyMap<number, ReadonlyArray<number>>
  readonly keepFullOuter: ReadonlySet<number>
}) {
  const materialized: Array<ReviewEntry | undefined> = Array.from({
    length: input.eligible.length,
  })
  const included: Array<boolean> = Array.from(
    { length: input.eligible.length },
    () => false,
  )
  let messageTokens = 0
  for (let index = 0; index < input.eligible.length; index += 1) {
    const item = input.eligible[index]
    if (item === undefined || !isAuthorTurn(item, input.authorId)) continue
    const entry = entryOf(item, input.authorId)
    if (entry === undefined) continue
    materialized[index] = entry
    included[index] = true
    messageTokens += entry.tokens
  }
  let toolTokens = 0
  let kept = 0
  for (let index = input.eligible.length - 1; index >= 0; index -= 1) {
    if (included[index]) continue
    if (kept >= RECENT_ENTRIES) break
    const item = input.eligible[index]
    if (item === undefined) continue
    const innerIndices = input.innerIndicesByOuter.get(index)
    const summarizedInnerCount =
      innerIndices !== undefined && !input.keepFullOuter.has(index)
        ? innerIndices.length
        : undefined
    const entry = entryOf(item, input.authorId, summarizedInnerCount)
    if (entry === undefined) continue
    if (entry.role === "tool") {
      if (toolTokens + entry.tokens > TOOL_TRANSCRIPT_TOKENS) continue
      toolTokens += entry.tokens
    } else {
      if (messageTokens + entry.tokens > MESSAGE_TRANSCRIPT_TOKENS) continue
      messageTokens += entry.tokens
    }
    materialized[index] = entry
    included[index] = true
    kept += 1
  }
  return { materialized, included }
}

export function reviewTranscript(input: {
  readonly items: ReadonlyArray<ConversationItem>
  readonly authorId: string
}) {
  const eligible = input.items.filter(
    (item) => item.kind !== "reaction" && item.kind !== "delivered",
  )
  const innerIndicesByOuter = buildInnerIndicesByOuter(eligible)
  const keepFullOuter = new Set<number>()
  let selected = selectIncludedEntries({
    eligible,
    authorId: input.authorId,
    innerIndicesByOuter,
    keepFullOuter,
  })
  while (true) {
    let added = false
    for (const [outerIndex, innerIndices] of innerIndicesByOuter.entries()) {
      if (!selected.included[outerIndex] || keepFullOuter.has(outerIndex)) {
        continue
      }
      if (!innerIndices.every((innerIndex) => selected.included[innerIndex])) {
        keepFullOuter.add(outerIndex)
        added = true
      }
    }
    if (!added) break
    selected = selectIncludedEntries({
      eligible,
      authorId: input.authorId,
      innerIndicesByOuter,
      keepFullOuter,
    })
  }
  const transcript: Array<{
    readonly entry: number
    readonly role: ReviewEntryRole
    readonly text: string
  }> = []
  let omittedAny = false
  for (let index = 0; index < eligible.length; index += 1) {
    const entry = selected.materialized[index]
    if (selected.included[index] && entry !== undefined) {
      transcript.push({ entry: index + 1, role: entry.role, text: entry.text })
    } else {
      omittedAny = true
    }
  }
  return {
    transcript,
    ...(omittedAny ? { omitted: OMISSION_NOTICE } : {}),
  }
}
