import type { AuthoredSubmission, TaskTurn } from "@outer/gate/contracts/task"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task"
import {
  attachedFileLines,
  type TurnAttachedFile,
  uploadOfPart,
} from "#outer/conversation/turn-attachments"
import { turnMessageIdLines, turnText } from "#outer/conversation/turn-text"
import { Data, Effect, Option, Schema, type Types } from "effect"
import {
  type ConversationReaderApi,
  journalEntryIdOf,
} from "#outer/conversation/conversation-reader"
import {
  type ReferencedTaskInstructionPart,
  TaskReferenceResolverService,
} from "#outer/task/composition/reference-resolution"

const REFERENCED_CONTEXT_BUDGET_CHARS = 8_000

const TurnContextSchema = Schema.Struct({
  turnRef: TaskEvidenceRefSchema,
  citedEvidenceRefs: Schema.Array(TaskEvidenceRefSchema),
})
type TurnContext = Schema.Schema.Type<typeof TurnContextSchema>

export class TurnPromptError extends Data.TaggedError("TurnPromptError")<{
  readonly taskId: string
  readonly message: string
  readonly cause?: unknown
}> {}

type SubmissionPart = AuthoredSubmission["parts"][number]

function nonTextPart(part: SubmissionPart) {
  const kept: Types.Mutable<SubmissionPart> = { kind: part.kind }
  if (part.text) kept.text = part.text
  if (part.mediaType) kept.mediaType = part.mediaType
  if (part.ref) kept.ref = part.ref
  if (part.metadata) kept.metadata = part.metadata
  return kept
}

function attachedFiles(input: {
  readonly submission: AuthoredSubmission
  readonly attached: ReadonlyArray<TurnAttachedFile>
}) {
  const recorded = new Set(
    input.attached.flatMap((file) =>
      file.reference === undefined ? [] : [file.reference],
    ),
  )
  const inFolder = (part: SubmissionPart) =>
    Option.exists(uploadOfPart(part), (upload) =>
      recorded.has(upload.reference),
    )
  return {
    files: attachedFileLines(input.attached),
    others: input.submission.parts.flatMap((part) =>
      !inFolder(part) && (part.ref || part.mediaType || part.kind !== "text")
        ? [nonTextPart(part)]
        : [],
    ),
  }
}

function turnPromptText(input: {
  readonly submission: AuthoredSubmission
  readonly turn?: Pick<TaskTurn, "turnId" | "origin">
  readonly attached: ReadonlyArray<TurnAttachedFile>
  readonly referencedContext: ReadonlyArray<ReferencedTaskInstructionPart>
  readonly citedEvidenceRefs: TurnContext["citedEvidenceRefs"]
}) {
  const references = input.referencedContext.map((part, index) =>
    [
      `Reference ${index + 1}: ${part.title}`,
      `Source: ${part.source}`,
      part.content,
    ].join("\n"),
  )
  const { files, others: attachments } = attachedFiles(input)
  return [
    "User prompt:",
    turnText(input.submission),
    ...files,
    ...(input.turn === undefined ? [] : turnMessageIdLines(input.turn)),
    references.length > 0
      ? `Referenced Task context:\n${references.join("\n\n")}`
      : "",
    attachments.length > 0
      ? `Intent parts and attachments:\n${JSON.stringify(attachments, null, 2)}`
      : "",
    input.citedEvidenceRefs.length > 0
      ? `Cited source evidence refs:\n${input.citedEvidenceRefs
          .map((ref) => `- ${ref.kind}:${ref.taskId}:${ref.evidenceId}`)
          .join("\n")}`
      : "",
  ]
    .filter((section) => section.trim().length > 0)
    .join("\n\n")
}

const decodeTurnContext = Schema.decodeUnknownOption(
  Schema.Struct({
    payload: Schema.Struct({ turnContext: TurnContextSchema }),
  }),
)

export function turnPromptOf(input: {
  readonly taskId: string
  readonly attemptInput: unknown
  readonly conversation: Pick<ConversationReaderApi, "entry">
}) {
  return Effect.gen(function* () {
    const decoded = decodeTurnContext(input.attemptInput)
    if (Option.isNone(decoded)) return undefined
    const context = decoded.value.payload.turnContext
    const failed = (message: string) => (cause: unknown) =>
      new TurnPromptError({ taskId: input.taskId, message, cause })
    const entryId = journalEntryIdOf(context.turnRef.evidenceId)
    if (entryId === null)
      return yield* new TurnPromptError({
        taskId: input.taskId,
        message: "The turn context names no turn entry.",
      })
    const item = yield* input.conversation
      .entry({ reader: { kind: "task", taskId: input.taskId }, entryId })
      .pipe(Effect.mapError(failed("The turn could not be read.")))
    if (item?.kind !== "turn" || item.turn === null)
      return yield* new TurnPromptError({
        taskId: input.taskId,
        message:
          "The turn is not readable on this computer or its content was purged.",
      })
    const referenced = yield* (yield* TaskReferenceResolverService)
      .resolveInstructionParts({
        taskId: input.taskId,
        budgetChars: REFERENCED_CONTEXT_BUDGET_CHARS,
      })
      .pipe(
        Effect.mapError(
          failed("The referenced Task context could not be read."),
        ),
      )
    const cited = new Map(
      [
        ...context.citedEvidenceRefs,
        ...referenced.flatMap((part) => part.evidenceRefs),
      ].map((ref) => [`${ref.kind}:${ref.taskId}:${ref.evidenceId}`, ref]),
    )
    return turnPromptText({
      submission: item.turn.submission,
      turn: item.turn,
      attached: item.attached,
      referencedContext: referenced,
      citedEvidenceRefs: [...cited.values()],
    })
  })
}
