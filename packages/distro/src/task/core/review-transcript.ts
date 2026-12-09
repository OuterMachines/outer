import type { ConversationItem } from "#outer/conversation/conversation-reader"
import { personWroteEntry } from "#outer/journal/person-author"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"

const BYTES_PER_TOKEN = 4
const MESSAGE_TOKENS = 5_000
const TOOL_TOKENS = 1_000
const MESSAGE_TRANSCRIPT_TOKENS = 20_000
const TOOL_TRANSCRIPT_TOKENS = 10_000
const RECENT_ENTRIES = 40
const OMISSION_NOTICE = "Some conversation entries were omitted."

type ReviewEntryRole = "author" | "agent" | "tool"

type ReviewEntry = {
  readonly role: ReviewEntryRole
  readonly text: string
  readonly tokens: number
}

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

function entryOf(
  item: ConversationItem,
  authorId: string,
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
      : entry("agent", item.summary, MESSAGE_TOKENS)
  if (item.kind === "tool_call")
    return entry(
      "tool",
      JSON.stringify({
        tool: item.value.name,
        input: item.inputs,
        output: item.outputs,
      }),
      TOOL_TOKENS,
    )
  return entry(
    "agent",
    item.kind === "message"
      ? (item.content?.text ?? item.summary)
      : item.summary,
    MESSAGE_TOKENS,
  )
}

export function reviewTranscript(input: {
  readonly items: ReadonlyArray<ConversationItem>
  readonly authorId: string
}) {
  const entries = input.items.flatMap((item) => {
    const entry = entryOf(item, input.authorId)
    return entry === undefined ? [] : [entry]
  })
  const included = entries.map((entry) => entry.role === "author")
  let messageTokens = entries
    .filter((entry) => entry.role === "author")
    .reduce((total, entry) => total + entry.tokens, 0)
  let toolTokens = 0
  let kept = 0
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry === undefined || entry.role === "author") continue
    if (kept >= RECENT_ENTRIES) break
    if (entry.role === "tool") {
      if (toolTokens + entry.tokens > TOOL_TRANSCRIPT_TOKENS) continue
      toolTokens += entry.tokens
    } else {
      if (messageTokens + entry.tokens > MESSAGE_TRANSCRIPT_TOKENS) continue
      messageTokens += entry.tokens
    }
    included[index] = true
    kept += 1
  }
  return {
    transcript: entries.flatMap((entry, index) =>
      included[index] === true
        ? [{ entry: index + 1, role: entry.role, text: entry.text }]
        : [],
    ),
    ...(included.every((each) => each) ? {} : { omitted: OMISSION_NOTICE }),
  }
}
