import type { AttemptOutput } from "@outer/gate/contracts/invocation"
import { detachedText } from "#outer/util/detached-text"
import type {
  ModelContentPart,
  ModelResponse,
} from "@outer/gate/contracts/model"
import { Schema } from "effect"

const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

const AttemptOutputResponseSourceSchema = Schema.Literals([
  "provider_final_answer",
  "finalizing_turn_text",
])

const AttemptOutputResponseSelectionSchema = Schema.Struct({
  source: AttemptOutputResponseSourceSchema,
  contentIndexes: Schema.Array(NonNegativeIntegerSchema),
})
type AttemptOutputResponseSelection = Schema.Schema.Type<
  typeof AttemptOutputResponseSelectionSchema
>

function selectModelResponseText(response: ModelResponse):
  | {
      readonly text: string
      readonly source: "provider_final_answer" | "finalizing_turn_text"
      readonly contentIndexes: ReadonlyArray<number>
    }
  | undefined {
  const textParts = response.content.flatMap((part, contentIndex) =>
    part.kind === "text" ? [{ part, contentIndex }] : [],
  )
  const phaseAware = textParts.some(({ part }) => part.phase !== undefined)
  const selected = phaseAware
    ? textParts.filter(({ part }) => part.phase === "final_answer")
    : textParts
  const text = selected.map(({ part }) => part.text).join("")
  if (!text.trim()) return undefined
  return {
    text,
    source: phaseAware ? "provider_final_answer" : "finalizing_turn_text",
    contentIndexes: selected.map(({ contentIndex }) => contentIndex),
  }
}

const OUTPUT_SUMMARY_LIMIT = 280

function summaryOfReply(text: string) {
  const line =
    text
      .split(/\r?\n/u)
      .map((candidate) => candidate.trim())
      .find((candidate) => candidate.length > 0) ?? text.trim()
  return line.length <= OUTPUT_SUMMARY_LIMIT
    ? detachedText(line)
    : `${detachedText(line.slice(0, OUTPUT_SUMMARY_LIMIT - 1).trimEnd())}…`
}

function requestsToolCalls(content: ReadonlyArray<ModelContentPart>) {
  return content.some((part) => part.kind === "tool_call")
}

export function attemptOutputFromFinalMessage(
  response: ModelResponse,
): AttemptOutput | undefined {
  if (response.toolCalls.length > 0 || requestsToolCalls(response.content))
    return undefined
  const selected = selectModelResponseText(response)
  if (selected === undefined) return undefined
  const responseSelection: AttemptOutputResponseSelection = {
    source: selected.source,
    contentIndexes: [...selected.contentIndexes],
  }
  return {
    body: selected.text,
    summary: summaryOfReply(selected.text),
    evidenceRefs: [],
    metadata: { responseSelection },
  }
}
