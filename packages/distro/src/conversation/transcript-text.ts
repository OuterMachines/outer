import type { TaskTranscriptItem } from "@outer/gate/contracts/task-transcript"
import { Option, Schema } from "effect"
import {
  type HarnessEchoes,
  harnessEchoesAfter,
  NO_HARNESS_ECHOES,
} from "#outer/conversation/harness-echoes"
import {
  type ConversationItem,
  conversationItemTaskId,
  shownConversationItem,
} from "#outer/conversation/conversation-reader"
import { transcriptItemOf } from "#outer/conversation/task-transcript"
import { turnDisplayText } from "#outer/conversation/turn-text"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { toolResultText as calledToolResultText } from "@outer/utils/tool-result-text"

export const TRANSCRIPT_PAGE_LENGTH = 16_384

const SECTION_GAP = "\n\n"

export type TranscriptSectionKind = "turn" | "message" | "reply" | "tool"

export type TranscriptSection = {
  readonly start: number
  readonly text: string
  readonly taskId: string
  readonly entryId: string
  readonly at: string
  readonly kind: TranscriptSectionKind
  readonly author: string
  readonly tool: string | null
  readonly heldOn: string | null
}

type TranscriptText = {
  readonly sections: ReadonlyArray<TranscriptSection>
  readonly length: number
  readonly toolCallIds: ReadonlySet<string>
}

export type TranscriptReply = {
  readonly taskId: string
  readonly entryId: string
  readonly at: string
  readonly text: string
}

export type TranscriptSource = {
  readonly items: ReadonlyArray<ConversationItem>
  readonly replies: ReadonlyArray<TranscriptReply>
}

export type HeldElsewhere = ReadonlyMap<
  string,
  { readonly computerId: string; readonly name: string }
>

export const NOTHING_HELD_ELSEWHERE: HeldElsewhere = new Map()

const decodeToolResultContent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      content: Schema.Array(
        Schema.Struct({ text: Schema.optional(Schema.String) }),
      ),
    }),
  ),
)

function toolResultText(result: string) {
  return Option.match(decodeToolResultContent(result), {
    onNone: () => result,
    onSome: ({ content }) =>
      content.flatMap((part) => part.text ?? []).join("\n"),
  })
}

function toolCallOutput(
  outputs: Extract<TaskTranscriptItem, { kind: "tool_call" }>["outputs"],
  heldOn: string | undefined,
) {
  if (outputs === null)
    return heldOn === undefined
      ? "(its output is not on this computer)"
      : `(its output is on ${heldOn}, not on this computer)`
  if (outputs.body !== undefined) return outputs.body
  if (typeof outputs.result === "string") return toolResultText(outputs.result)
  return outputs.result === null
    ? outputs.summary
    : calledToolResultText(outputs.result)
}

function sectionLines(
  item: TaskTranscriptItem,
  heldOn: string | undefined,
): ReadonlyArray<string> {
  switch (item.kind) {
    case "turn":
      return [
        `[${item.authoredAt}] turn`,
        item.turn === null ? item.summary : turnDisplayText(item.turn),
      ]
    case "message":
      return [
        `[${item.authoredAt}] message from ${item.taskId}`,
        item.text ?? item.summary,
      ]
    case "reaction": {
      const verb = item.action === "add" ? "reacted" : "removed reaction"
      const actor =
        item.person === undefined ? item.taskId : item.person.contextIdentityId
      return [
        `[${item.authoredAt}] reaction from ${actor}`,
        `${verb} ${item.emoji} on ${item.messageId}`,
      ]
    }
    case "model_call":
      return [
        `[${item.authoredAt}] model`,
        ...(item.response?.content ?? []).flatMap((part) =>
          part.kind === "text" ? [part.text] : [],
        ),
        ...(item.response?.toolCalls ?? []).map(
          (call) => `called ${call.name}`,
        ),
      ]
    case "tool_call":
      return [
        `[${item.authoredAt}] tool ${item.name}: ${item.status} in ${item.durationMs} ms`,
        `input: ${item.inputs === null ? "(not on this computer)" : canonicalJson(item.inputs)}`,
        "output:",
        toolCallOutput(item.outputs, heldOn),
      ]
    default:
      return []
  }
}

function sectionKind(
  item: TaskTranscriptItem,
): TranscriptSectionKind | undefined {
  switch (item.kind) {
    case "turn":
      return "turn"
    case "message":
    case "reaction":
      return "message"
    case "model_call":
      return "reply"
    case "tool_call":
      return "tool"
    default:
      return undefined
  }
}

export function toolCallsWithoutOutput(items: ReadonlyArray<ConversationItem>) {
  return items.flatMap((item) =>
    item.kind === "tool_call" && item.outputs === null
      ? [item.entry.entryId]
      : [],
  )
}

type Rendered = Omit<TranscriptSection, "start">

function itemSections(
  items: ReadonlyArray<ConversationItem>,
  heldElsewhere: HeldElsewhere,
  toolCallIds: Set<string>,
  echoes: HarnessEchoes,
) {
  const sections: Array<Rendered> = []
  const shown = harnessEchoesAfter(items, echoes)
  for (const item of shown.kept) {
    if (item.kind === "delivered" || !shownConversationItem(item)) continue
    const view = transcriptItemOf(item)
    if (view.kind === "tool_call") toolCallIds.add(view.toolCallId)
    const kind = sectionKind(view)
    const held = heldElsewhere.get(item.entry.entryId)
    const lines = sectionLines(view, held?.name)
    if (kind === undefined || lines.length === 0) continue
    sections.push({
      text: lines.join("\n"),
      taskId: conversationItemTaskId(item),
      entryId: item.entry.entryId,
      at: item.entry.authoredAt,
      kind,
      author:
        item.entry.author.kind === "person"
          ? item.entry.author.person.contextIdentityId
          : "agent",
      tool: view.kind === "tool_call" ? view.name : null,
      heldOn: held?.computerId ?? null,
    })
  }
  return { sections, echoes: shown.echoes }
}

function replySection(reply: TranscriptReply): Rendered {
  return {
    text: `[${reply.at}] reply\n${reply.text}`,
    taskId: reply.taskId,
    entryId: reply.entryId,
    at: reply.at,
    kind: "reply",
    author: "agent",
    tool: null,
    heldOn: null,
  }
}

export type TranscriptTail = {
  readonly length: number
  readonly count: number
  readonly itemAt: string | undefined
  readonly replyAt: string | undefined
  readonly trailingAt: string | undefined
  readonly echoes: HarnessEchoes
}

const TRANSCRIPT_START: TranscriptTail = {
  length: 0,
  count: 0,
  itemAt: undefined,
  replyAt: undefined,
  trailingAt: undefined,
  echoes: NO_HARNESS_ECHOES,
}

function latest(left: string | undefined, right: string | undefined) {
  if (left === undefined) return right
  if (right === undefined) return left
  return right > left ? right : left
}

function renderedOf(
  tail: TranscriptTail,
  source: TranscriptSource,
  heldElsewhere: HeldElsewhere,
) {
  const toolCallIds = new Set<string>()
  const rendered = itemSections(
    source.items,
    heldElsewhere,
    toolCallIds,
    tail.echoes,
  )
  const replies = source.replies
    .toSorted((left, right) => left.at.localeCompare(right.at))
    .map(replySection)
  return {
    items: rendered.sections,
    echoes: rendered.echoes,
    replies,
    toolCallIds,
  }
}

type RenderedSource = ReturnType<typeof renderedOf>

function appendable(tail: TranscriptTail, rendered: RenderedSource) {
  const firstItem = rendered.items[0]
  const firstReply = rendered.replies[0]
  return !(
    (firstItem !== undefined &&
      tail.trailingAt !== undefined &&
      tail.trailingAt > firstItem.at) ||
    (firstReply !== undefined &&
      ((tail.itemAt !== undefined && firstReply.at <= tail.itemAt) ||
        (tail.replyAt !== undefined && firstReply.at <= tail.replyAt)))
  )
}

function drawnAfter(tail: TranscriptTail, rendered: RenderedSource) {
  const { items, replies } = rendered
  const merged: Array<Rendered> = []
  let next = 0
  let itemAt = tail.itemAt
  for (const section of items) {
    while (next < replies.length && replies[next]!.at <= section.at)
      merged.push(replies[next++]!)
    merged.push(section)
    itemAt = latest(itemAt, section.at)
  }
  const trailing = replies.slice(next)
  merged.push(...trailing)
  const sections: Array<TranscriptSection> = []
  let length = tail.length
  let count = tail.count
  for (const section of merged) {
    if (count > 0) length += SECTION_GAP.length
    sections.push({ ...section, start: length })
    length += section.text.length
    count += 1
  }
  const trailingAt = trailing.at(-1)?.at
  const after: TranscriptTail = {
    length,
    count,
    itemAt,
    replyAt: latest(tail.replyAt, replies.at(-1)?.at),
    trailingAt:
      items.length === 0 ? latest(tail.trailingAt, trailingAt) : trailingAt,
    echoes: rendered.echoes,
  }
  return { sections, tail: after }
}

export function transcriptAfter(
  tail: TranscriptTail,
  source: TranscriptSource,
  heldElsewhere: HeldElsewhere = NOTHING_HELD_ELSEWHERE,
) {
  const rendered = renderedOf(tail, source, heldElsewhere)
  return appendable(tail, rendered) ? drawnAfter(tail, rendered) : undefined
}

export function transcriptDrawn(
  source: TranscriptSource,
  heldElsewhere: HeldElsewhere = NOTHING_HELD_ELSEWHERE,
) {
  const rendered = renderedOf(TRANSCRIPT_START, source, heldElsewhere)
  return {
    ...drawnAfter(TRANSCRIPT_START, rendered),
    toolCallIds: rendered.toolCallIds,
  }
}

export function transcriptTextOf(
  source: TranscriptSource,
  heldElsewhere: HeldElsewhere = NOTHING_HELD_ELSEWHERE,
): TranscriptText {
  const drawn = transcriptDrawn(source, heldElsewhere)
  return {
    sections: drawn.sections,
    length: drawn.tail.length,
    toolCallIds: drawn.toolCallIds,
  }
}

function sectionAt(text: TranscriptText, position: number) {
  let low = 0
  let high = text.sections.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((text.sections[middle]?.start ?? 0) <= position) low = middle
    else high = middle - 1
  }
  return low
}

function textBetween(text: TranscriptText, from: number, to: number) {
  const start = Math.max(0, Math.min(from, text.length))
  const end = Math.max(start, Math.min(to, text.length))
  if (start === end) return ""
  const first = sectionAt(text, start)
  const last = sectionAt(text, end - 1)
  const joined = text.sections
    .slice(first, last + 1)
    .map((section) => section.text)
    .join(SECTION_GAP)
  const offset = text.sections[first]?.start ?? 0
  return joined.slice(start - offset, end - offset)
}

export function transcriptWindowStart(text: TranscriptText, wanted: number) {
  const start = Math.max(0, wanted)
  return /[\uDC00-\uDFFF]/.test(textBetween(text, start, start + 1))
    ? start + 1
    : start
}

export function transcriptPage(text: TranscriptText, offset: number) {
  const start = Math.min(offset, text.length)
  const limit = Math.min(text.length, start + TRANSCRIPT_PAGE_LENGTH)
  const end =
    limit < text.length &&
    /[\uD800-\uDBFF]/.test(textBetween(text, limit - 1, limit))
      ? limit - 1
      : limit
  return {
    text: textBetween(text, start, end),
    offset: start,
    nextOffset: end < text.length ? end : null,
  }
}
