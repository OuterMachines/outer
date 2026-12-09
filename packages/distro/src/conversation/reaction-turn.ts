import type { ConversationReactionTarget } from "@outer/gate/contracts/message-send"
import type { AuthoredSubmission, TaskTurn } from "@outer/gate/contracts/task"

const REACTED_TO_KEY = "reactedTo"
const QUOTE_LIMIT = 280

function quoted(text: string) {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length <= QUOTE_LIMIT
    ? flat
    : `${flat.slice(0, QUOTE_LIMIT - 1).trimEnd()}…`
}

export function reactionTurnSubmission(input: {
  readonly messageId: string
  readonly emoji: string
  readonly text: string | undefined
  readonly target?: ConversationReactionTarget
}): AuthoredSubmission {
  const part =
    input.target === undefined
      ? "your message"
      : input.target.kind === "images"
        ? "the images in your message"
        : "a file in your message"
  const said =
    input.text === undefined || input.text.trim() === ""
      ? `Reacted ${input.emoji} to ${part}.`
      : `Reacted ${input.emoji} to ${part}: "${quoted(input.text)}"`
  return {
    kind: "prompt",
    parts: [{ kind: "text", text: said }],
    metadata: {
      [REACTED_TO_KEY]: { messageId: input.messageId, emoji: input.emoji },
    },
  }
}

export function isReactionTurn(turn: TaskTurn | null) {
  return turn?.submission.metadata?.[REACTED_TO_KEY] !== undefined
}

export function reactedMessageId(turn: TaskTurn | null) {
  const reacted = turn?.submission.metadata?.[REACTED_TO_KEY]
  if (
    typeof reacted !== "object" ||
    reacted === null ||
    Array.isArray(reacted) ||
    !("messageId" in reacted)
  )
    return undefined
  return typeof reacted.messageId === "string" ? reacted.messageId : undefined
}
