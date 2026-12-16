import { SpaceFolderPrewarmPlaceSchema } from "@outer/gate/contracts/space-folders"
import { SpaceStartupStatusSchema } from "@outer/gate/contracts/runtime-rpc"
import {
  DeferredTaskSummarySchema,
  TaskAttemptWaitingSchema,
} from "@outer/gate/contracts/task"
import { ComputerReadinessStateSchema } from "@outer/gate/contracts/computer-pairing"
import {
  ConfigDraftGroupSchema,
  ConfigDraftImagesSchema,
  ConfigDraftOutcomeSchema,
  ConfigDraftPersonSubmissionFields,
  ConfigDraftSchema,
} from "@outer/gate/contracts/config-draft"
import { CurrentLocationSchema } from "@outer/gate/contracts/current-location"
import {
  parseMessageEmbeds,
  resolveMessageEmbedFile,
  resolveMessageEmbedLink,
} from "@outer/gate/contracts/message-embeds"
import {
  SpaceThreadAskFieldSchema,
  SpaceThreadAskRequestSchema,
} from "@outer/gate/contracts/space-thread"
import { DocumentSourceSchema } from "#internal/document-preview"
import { SpaceSpeakerIdentitySchema } from "@outer/gate/contracts/spaces"
import { OuterNameSchema } from "@outer/gate/contracts/addresses"
import { SpaceSharedRoomSummarySchema } from "@outer/gate/contracts/shared-spaces"
import { ServedPortRefSchema } from "@outer/gate/contracts/served-port"
import { SpaceViewIconSchema } from "@outer/gate/contracts/space-rules"
import { Schema, type Types } from "effect"
import { SpaceSubtreeCommandKindSchema } from "@outer/gate/contracts/space-subtree-command"
import {
  OUTER_DEFAULT_IDENTITY_COLOR_ID,
  OuterIdentityColorIdSchema,
  type OuterIdentityColorId,
} from "#internal/identity-palette"

/**
 * Provisional client-side transcript contract for the Space Thread Surface.
 *
 * The ratified Gate contract for Space Thread is the space-thread fold,
 * whose rows carry Task, child task, and Evidence references rather than message
 * bodies. This presentation schema is the shape the Surface renders today
 * from fixtures; when the thread fold lands, the transcript is projected from
 * thread rows plus Evidence into this shape, and the Surface does not change.
 */

export const OuterSpaceThreadSurfaceId = "outer.space-thread" as const

export const OuterSpaceThreadSurfaceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  space: OuterNameSchema,
  task: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
})
export type OuterSpaceThreadSurfaceInput =
  typeof OuterSpaceThreadSurfaceInputSchema.Type

const NonEmptyString = Schema.String.check(Schema.isMinLength(1))

const IsoTimestampSchema = Schema.String.check(
  Schema.makeFilter((value) =>
    Number.isNaN(Date.parse(value))
      ? "Expected an ISO-8601 timestamp"
      : undefined,
  ),
)

export const SpaceThreadParticipantSchema = Schema.Struct({
  id: NonEmptyString,
  name: NonEmptyString,
  isSelf: Schema.optional(Schema.Boolean),
  avatar: Schema.optional(Schema.String),
  color: Schema.optional(OuterIdentityColorIdSchema),
})
export type SpaceThreadParticipant = typeof SpaceThreadParticipantSchema.Type

export const SpaceThreadReactionSchema = Schema.Struct({
  emoji: NonEmptyString,
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  self: Schema.Boolean,
})

export const SpaceThreadAttachmentSchema = Schema.Struct({
  id: NonEmptyString,
  name: NonEmptyString,
  description: Schema.String,
  location: Schema.optional(CurrentLocationSchema),
  document: Schema.optional(DocumentSourceSchema),
  stored: Schema.optional(
    Schema.Struct({
      taskId: NonEmptyString,
      sha256: NonEmptyString,
      entryId: Schema.optional(NonEmptyString),
    }),
  ),
  sourceTaskId: Schema.optional(NonEmptyString),
  fileKind: Schema.optional(Schema.Literals(["diff", "artifact"])),
  reactions: Schema.optional(Schema.Array(SpaceThreadReactionSchema)),
  audio: Schema.optional(
    Schema.Struct({
      src: NonEmptyString,
      durationSeconds: Schema.optional(
        Schema.Number.check(
          Schema.isFinite(),
          Schema.isGreaterThanOrEqualTo(0),
        ),
      ),
      waveform: Schema.optional(
        Schema.Array(
          Schema.Number.check(
            Schema.isFinite(),
            Schema.isBetween({ minimum: 0, maximum: 1 }),
          ),
        ).check(Schema.isMinLength(1), Schema.isMaxLength(128)),
      ),
    }),
  ),
  video: Schema.optional(
    Schema.Struct({
      src: NonEmptyString,
      poster: Schema.optional(NonEmptyString),
      durationSeconds: Schema.optional(
        Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
      ),
      width: Schema.optional(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      ),
      height: Schema.optional(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      ),
    }),
  ),
  preview: Schema.optional(
    Schema.Struct({
      src: NonEmptyString,
      alt: Schema.String,
      width: Schema.optional(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      ),
      height: Schema.optional(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      ),
    }),
  ),
  diffSummary: Schema.optional(
    Schema.Struct({
      additions: Schema.optional(Schema.Number),
      deletions: Schema.optional(Schema.Number),
      preview: Schema.optional(
        Schema.Struct({
          filePath: Schema.optional(Schema.String),
          hunkHeader: Schema.optional(Schema.String),
          lines: Schema.Array(
            Schema.Struct({
              kind: Schema.Literals(["context", "add", "del"]),
              text: Schema.String,
            }),
          ),
        }),
      ),
    }),
  ),
})
export type SpaceThreadAttachment = typeof SpaceThreadAttachmentSchema.Type

export const SpaceThreadMessageTargetSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("text") }),
  Schema.Struct({ kind: Schema.Literal("images") }),
  Schema.Struct({
    kind: Schema.Literal("attachment"),
    attachmentId: NonEmptyString,
  }),
])
export type SpaceThreadMessageTarget =
  typeof SpaceThreadMessageTargetSchema.Type

export const SpaceThreadReplySchema = Schema.Struct({
  messageId: NonEmptyString,
  target: Schema.optional(SpaceThreadMessageTargetSchema),
  senderName: NonEmptyString,
  sentAt: IsoTimestampSchema,
  excerpt: Schema.String,
})
export type SpaceThreadReply = typeof SpaceThreadReplySchema.Type

export const SpaceThreadTaskStatusSchema = Schema.Literals([
  "running",
  "finished",
  "waiting",
  "up_to_date",
  "stopped",
  "finishing",
  "done",
  "watching",
  "failed",
  "canceled",
  "expired",
])
export type SpaceThreadTaskStatus = typeof SpaceThreadTaskStatusSchema.Type

const SpaceThreadTaskLinkSchema = Schema.Struct({
  taskId: NonEmptyString,
  space: NonEmptyString,
  rootId: NonEmptyString,
  shortId: NonEmptyString,
  title: Schema.optional(NonEmptyString),
})
export type SpaceThreadTaskLink = typeof SpaceThreadTaskLinkSchema.Type

const SpaceThreadTaskBudgetSchema = Schema.Struct({
  meter: Schema.Literals(["tokens", "turns", "time", "usd"]),
  period: Schema.Literals(["total", "month"]),
  limit: Schema.Number,
  spent: Schema.Number,
  left: Schema.Number,
})
export type SpaceThreadTaskBudget = typeof SpaceThreadTaskBudgetSchema.Type
export const SpaceThreadCitationSchema = Schema.Struct({
  ...SpaceThreadTaskLinkSchema.fields,
  status: Schema.optional(SpaceThreadTaskStatusSchema),
  attemptIds: Schema.optional(Schema.Array(NonEmptyString)),
  budget: Schema.optional(Schema.Array(SpaceThreadTaskBudgetSchema)),
  budgetPaused: Schema.optional(Schema.Literal(true)),
})
export type SpaceThreadCitation = typeof SpaceThreadCitationSchema.Type

const SpaceThreadSpaceLinkSchema = Schema.Struct({
  spaceId: NonEmptyString,
  space: Schema.optional(NonEmptyString),
  name: Schema.optional(NonEmptyString),
  avatar: Schema.optional(Schema.String),
  color: Schema.optional(OuterIdentityColorIdSchema),
})
export type SpaceThreadSpaceLink = typeof SpaceThreadSpaceLinkSchema.Type

const SpaceThreadLinkSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("web"),
    id: NonEmptyString,
    url: NonEmptyString,
    title: NonEmptyString,
    image: Schema.optional(NonEmptyString),
    icon: Schema.optional(NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("port"),
    id: NonEmptyString,
    title: NonEmptyString,
    port: ServedPortRefSchema,
  }),
])
export type SpaceThreadLink = typeof SpaceThreadLinkSchema.Type

const SpaceThreadDocumentSchema = Schema.Struct({
  path: NonEmptyString,
  content: Schema.String,
  updatedAt: IsoTimestampSchema,
  updatedBy: Schema.optional(SpaceThreadCitationSchema),
  citations: Schema.Array(SpaceThreadCitationSchema),
  spaceLinks: Schema.optional(Schema.Array(SpaceThreadSpaceLinkSchema)),
})
export type SpaceThreadDocument = typeof SpaceThreadDocumentSchema.Type

const SpaceThreadDocumentPersonSchema = Schema.Struct({
  id: NonEmptyString,
  name: Schema.NullOr(NonEmptyString),
  isViewer: Schema.Boolean,
})
export type SpaceThreadDocumentPerson =
  typeof SpaceThreadDocumentPersonSchema.Type

export const SpaceThreadDocumentsSchema = Schema.Struct({
  space: NonEmptyString,
  enabled: Schema.Boolean,
  directory: Schema.NullOr(NonEmptyString),
  versionId: Schema.NullOr(NonEmptyString),
  taskId: Schema.optional(Schema.NullOr(NonEmptyString)),
  documents: Schema.Array(SpaceThreadDocumentSchema),
  images: Schema.Record(Schema.String, Schema.String),
  people: Schema.Array(SpaceThreadDocumentPersonSchema),
})
export type SpaceThreadDocuments = typeof SpaceThreadDocumentsSchema.Type

const SpaceThreadPluginViewSchema = Schema.Struct({
  pluginId: NonEmptyString,
  label: NonEmptyString,
  icon: SpaceViewIconSchema,
  description: Schema.optional(NonEmptyString),
  digest: NonEmptyString,
  document: Schema.Json,
  tasks: Schema.Array(SpaceThreadCitationSchema),
})
export type SpaceThreadPluginView = typeof SpaceThreadPluginViewSchema.Type

export const SpaceThreadPluginViewsSchema = Schema.Struct({
  space: NonEmptyString,
  views: Schema.Array(SpaceThreadPluginViewSchema),
})
export type SpaceThreadPluginViews = typeof SpaceThreadPluginViewsSchema.Type

export const SpaceThreadPluginViewPageSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("shown"),
    space: NonEmptyString,
    pluginId: NonEmptyString,
    pageId: NonEmptyString,
    label: NonEmptyString,
    digest: NonEmptyString,
    document: Schema.Json,
    tasks: Schema.Array(SpaceThreadCitationSchema),
    talkTo: Schema.optional(NonEmptyString),
  }),
  Schema.Struct({
    state: Schema.Literals(["page_missing", "view_missing"]),
    space: NonEmptyString,
    pluginId: NonEmptyString,
    pageId: NonEmptyString,
  }),
])
export type SpaceThreadPluginViewPage =
  typeof SpaceThreadPluginViewPageSchema.Type

const SpaceThreadDelegationCommandSchema = SpaceSubtreeCommandKindSchema

const SpaceThreadDelegationSchema = Schema.Struct({
  id: NonEmptyString,
  command: SpaceThreadDelegationCommandSchema,
  spaceName: NonEmptyString,
  target: SpaceThreadTaskLinkSchema,
  status: Schema.optional(SpaceThreadTaskStatusSchema),
  call: Schema.optional(Schema.Literal(true)),
  commandState: Schema.optional(NonEmptyString).annotate({
    description:
      "For a command child, its state as its row shows it, such as running 1m 12s, exit 0, exit 1 or stopped.",
  }),
})
export type SpaceThreadDelegation = typeof SpaceThreadDelegationSchema.Type

const SpaceThreadLocationAnswerSchema = Schema.Struct({
  fieldId: Schema.NonEmptyString,
  value: Schema.NullOr(CurrentLocationSchema),
})
type SpaceThreadLocationAnswer = typeof SpaceThreadLocationAnswerSchema.Type

const SpaceThreadConfigAnswerSchema = Schema.Struct({
  fieldId: Schema.NonEmptyString,
  value: ConfigDraftOutcomeSchema,
})
type SpaceThreadConfigAnswer = typeof SpaceThreadConfigAnswerSchema.Type

const SpaceThreadFormAnswerSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("values"),
    values: Schema.Record(
      Schema.String,
      Schema.Union([Schema.String, Schema.Array(Schema.String)]),
    ),
    secrets: Schema.Array(
      Schema.Struct({
        fieldId: NonEmptyString,
        name: NonEmptyString,
        site: NonEmptyString,
        password: NonEmptyString,
      }),
    ),
    files: Schema.Array(
      Schema.Struct({
        fieldId: NonEmptyString,
        spaceId: NonEmptyString,
        fileName: NonEmptyString,
        mediaType: NonEmptyString,
        blob: Schema.instanceOf(Blob),
      }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("skipped") }),
])
export type SpaceThreadFormAnswer = typeof SpaceThreadFormAnswerSchema.Type

export const SpaceThreadConfigDraftSubmitFields = {
  space: OuterNameSchema,
  ...ConfigDraftPersonSubmissionFields,
}
const SpaceThreadConfigDraftSubmitInputSchema = Schema.Struct(
  SpaceThreadConfigDraftSubmitFields,
)
export type SpaceThreadConfigDraftSubmitInput =
  typeof SpaceThreadConfigDraftSubmitInputSchema.Type

export const SpaceThreadAskAnswerFields = {
  space: OuterNameSchema,
  interactionRequestId: Schema.NonEmptyString,
  optionId: Schema.optional(Schema.NonEmptyString),
  ownAnswer: Schema.optional(Schema.Trim.check(Schema.isMinLength(1))),
  locationAnswer: Schema.optional(SpaceThreadLocationAnswerSchema),
  configAnswer: Schema.optional(SpaceThreadConfigAnswerSchema),
  formAnswer: Schema.optional(SpaceThreadFormAnswerSchema),
}

export function spaceThreadAskAnswerIssue(input: {
  readonly optionId?: string
  readonly ownAnswer?: string
  readonly locationAnswer?: SpaceThreadLocationAnswer
  readonly configAnswer?: SpaceThreadConfigAnswer
  readonly formAnswer?: SpaceThreadFormAnswer
}) {
  const answers = [
    input.optionId,
    input.ownAnswer,
    input.locationAnswer,
    input.configAnswer,
    input.formAnswer,
  ]
  if (answers.filter((answer) => answer !== undefined).length !== 1)
    return "Answer with one choice, your own words, one location response, one drafted change or one form."
  return undefined
}

export const SpaceThreadAskAnswerInputSchema = Schema.Struct(
  SpaceThreadAskAnswerFields,
).check(Schema.makeFilter(spaceThreadAskAnswerIssue))
export type SpaceThreadAskAnswerInput =
  typeof SpaceThreadAskAnswerInputSchema.Type

const SpaceThreadAskAnswerSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("choice"), optionId: NonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("own_words"), text: NonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("other") }),
])
export type SpaceThreadAskAnswer = typeof SpaceThreadAskAnswerSchema.Type

const SpaceThreadAskConfigSchema = Schema.Struct({
  fieldId: NonEmptyString,
  draft: ConfigDraftSchema,
  outcome: Schema.optional(ConfigDraftOutcomeSchema),
  images: Schema.optional(ConfigDraftImagesSchema),
  group: Schema.optional(ConfigDraftGroupSchema),
  imageSources: Schema.optional(Schema.Record(Schema.String, NonEmptyString)),
})
export type SpaceThreadAskConfig = typeof SpaceThreadAskConfigSchema.Type

const SpaceThreadAskSchema = Schema.Struct({
  interactionRequestId: NonEmptyString,
  /** Optional question copy when the message body carries a full Unified Card narrative. */
  prompt: Schema.optional(NonEmptyString),
  /** True when this ask was docked into the footer of its carrier message card. */
  docked: Schema.optional(Schema.Literal(true)),
  locationFieldId: Schema.optional(NonEmptyString),
  config: Schema.optional(SpaceThreadAskConfigSchema),
  ownAnswer: Schema.optional(Schema.Boolean),
  fields: Schema.optional(Schema.Array(SpaceThreadAskFieldSchema)),
  skipped: Schema.optional(Schema.Literal(true)),
  place: Schema.optional(
    Schema.Struct({
      placeId: NonEmptyString,
      computerId: NonEmptyString,
      question: NonEmptyString,
    }),
  ),
  request: Schema.optional(SpaceThreadAskRequestSchema),
  choices: Schema.Array(
    Schema.Struct({
      id: NonEmptyString,
      label: NonEmptyString,
      description: Schema.optional(NonEmptyString),
      recommended: Schema.optional(Schema.Literal(true)),
    }),
  ).check(Schema.isMaxLength(8)),
  answer: Schema.optional(SpaceThreadAskAnswerSchema),
  answered: Schema.optional(Schema.Literal(true)),
  answerRefused: Schema.optional(NonEmptyString),
  answerWaits: Schema.optional(NonEmptyString),
  computerReadiness: Schema.optional(ComputerReadinessStateSchema),
  expired: Schema.optional(NonEmptyString),
}).check(
  Schema.makeFilter((ask) =>
    ask.config !== undefined
      ? ask.choices.length === 0 && ask.locationFieldId === undefined
        ? undefined
        : "A drafted change has no choices."
      : ask.locationFieldId === undefined
        ? ask.choices.length > 0 ||
          ask.ownAnswer === true ||
          ask.fields !== undefined
          ? undefined
          : "An ask needs answer controls."
        : ask.choices.length === 0
          ? undefined
          : "A location ask has no choices.",
  ),
)
export type SpaceThreadAsk = typeof SpaceThreadAskSchema.Type

const StartedCountSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const SpaceThreadStartedMoreSchema = Schema.Struct({
  count: StartedCountSchema,
  statuses: Schema.Array(
    Schema.Struct({
      status: SpaceThreadTaskStatusSchema,
      count: StartedCountSchema,
    }),
  ),
})
type SpaceThreadStartedMore = typeof SpaceThreadStartedMoreSchema.Type

const SpaceThreadUsageLimitSchema = Schema.Struct({
  state: Schema.Literals(["waiting", "reset"]),
  provider: NonEmptyString,
  processorId: NonEmptyString,
  resetsAt: IsoTimestampSchema,
})
export type SpaceThreadUsageLimit = typeof SpaceThreadUsageLimitSchema.Type

const SpaceThreadForwardedNoteSchema = Schema.Struct({
  text: NonEmptyString,
  author: Schema.optional(NonEmptyString),
})

export const SpaceThreadMessageSchema = Schema.Struct({
  id: NonEmptyString,
  taskId: Schema.optional(NonEmptyString),
  clientMessageId: Schema.optional(NonEmptyString),
  sending: Schema.optional(
    Schema.Struct({
      fileName: NonEmptyString,
      sentBytes: Schema.Number,
      sizeBytes: Schema.Number,
    }),
  ),
  sendStopped: Schema.optional(Schema.Literal(true)),
  sender: SpaceThreadParticipantSchema,
  sentAt: IsoTimestampSchema,
  /** GitHub-flavored markdown, rendered by the client. */
  body: Schema.String,
  callSummary: Schema.optional(
    Schema.Struct({
      durationSeconds: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  ),
  tone: Schema.optional(Schema.Literals(["neutral", "error"])),
  usageLimit: Schema.optional(SpaceThreadUsageLimitSchema),
  reply: Schema.optional(SpaceThreadReplySchema),
  replyCount: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
  taskThreads: Schema.optional(
    Schema.Array(
      Schema.Struct({
        taskId: NonEmptyString,
        replies: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        link: Schema.optional(SpaceThreadTaskLinkSchema),
      }),
    ),
  ),
  forwardedTo: Schema.optional(Schema.Array(SpaceThreadTaskLinkSchema)),
  forwardedNote: Schema.optional(SpaceThreadForwardedNoteSchema),
  reactions: Schema.optional(Schema.Array(SpaceThreadReactionSchema)),
  imageReactions: Schema.optional(Schema.Array(SpaceThreadReactionSchema)),
  attachments: Schema.Array(SpaceThreadAttachmentSchema),
  links: Schema.optional(Schema.Array(SpaceThreadLinkSchema)),
  citations: Schema.optional(Schema.Array(SpaceThreadCitationSchema)),
  spaceLinks: Schema.optional(Schema.Array(SpaceThreadSpaceLinkSchema)),
  delegations: Schema.optional(Schema.Array(SpaceThreadDelegationSchema)),
  startedMore: Schema.optional(SpaceThreadStartedMoreSchema),
  ask: Schema.optional(SpaceThreadAskSchema),
  /** Whether the transcript message carried a question/card request. */
  carriesRequest: Schema.optional(Schema.Boolean),
  /** Exact request Task id when this message carried a `send_message` question. */
  requestTaskId: Schema.optional(NonEmptyString),
  filesAfterQuestion: Schema.optional(Schema.Literal(true)),
  pending: Schema.optional(Schema.Boolean),
  seen: Schema.optional(Schema.Boolean),
  seenAt: Schema.optional(Schema.String),
  replyFailure: Schema.optional(Schema.Struct({ summary: Schema.String })),
  notSent: Schema.optional(Schema.Struct({ reason: Schema.String })),
})
export type SpaceThreadMessage = typeof SpaceThreadMessageSchema.Type

const LOCAL_SEND_ID_PATTERN =
  /^local-send:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z:-?\d+:-?\d+$/

const messageOrderTime = (message: SpaceThreadMessage): string => {
  const id = message.clientMessageId
  return id !== undefined && LOCAL_SEND_ID_PATTERN.test(id)
    ? id.slice("local-send:".length, "local-send:".length + 24)
    : message.sentAt
}

export const spaceThreadMessageOrder = (message: SpaceThreadMessage) => ({
  sentAt: messageOrderTime(message),
  id: message.clientMessageId ?? message.id,
})

export const compareSpaceThreadMessages = (
  left: SpaceThreadMessage,
  right: SpaceThreadMessage,
): number =>
  messageOrderTime(left).localeCompare(messageOrderTime(right)) ||
  (left.clientMessageId ?? left.id).localeCompare(
    right.clientMessageId ?? right.id,
  )

export const spaceThreadMessageKey = (message: SpaceThreadMessage): string =>
  message.filesAfterQuestion === true
    ? `${message.clientMessageId ?? message.id}:files`
    : (message.clientMessageId ?? message.id)

const QUESTION_SENT_WITHIN_MS = 10_000

const canDockAskOnCarrier = (
  ask: NonNullable<SpaceThreadMessage["ask"]>,
): boolean => ask.config?.group === undefined

const mergeUniqueBy = <T>(
  left: ReadonlyArray<T> | undefined,
  right: ReadonlyArray<T> | undefined,
  keyOf: (item: T) => string,
): ReadonlyArray<T> | undefined => {
  if (right === undefined || right.length === 0) return left
  if (left === undefined || left.length === 0) return right
  const seen = new Set(left.map(keyOf))
  const extra = right.filter((item) => !seen.has(keyOf(item)))
  return extra.length === 0 ? left : [...left, ...extra]
}

export const spaceThreadQuestionsAfterTheirMessages = <
  Row extends { readonly message: SpaceThreadMessage },
>(
  rows: ReadonlyArray<Row>,
): ReadonlyArray<Row> => {
  let hasAsk = false
  for (const row of rows) {
    if (row.message.ask !== undefined) {
      hasAsk = true
      break
    }
  }
  if (!hasAsk) return rows
  const questionOf = new Map<string, Row>()
  const placed = new Set<Row>()
  const personTurnPrefix = new Int32Array(rows.length + 1)
  const sentAtMs = new Float64Array(rows.length)
  const exactCarriers = new Map<string, Array<Row>>()
  const candidatesBySender = new Map<string, Array<number>>()
  const exactAskRequestIds = new Set<string>()
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row === undefined) continue
    personTurnPrefix[i + 1] =
      (personTurnPrefix[i] ?? 0) + (row.message.sender.isSelf === true ? 1 : 0)
    sentAtMs[i] = Date.parse(row.message.sentAt)
    const msg = row.message
    if (msg.ask !== undefined) {
      if (msg.requestTaskId !== undefined)
        exactAskRequestIds.add(msg.requestTaskId)
      continue
    }
    if (msg.pending !== true) {
      if (msg.requestTaskId !== undefined && msg.body.trim().length > 0) {
        const list = exactCarriers.get(msg.requestTaskId)
        if (list === undefined) exactCarriers.set(msg.requestTaskId, [row])
        else list.push(row)
      }
      if (msg.body !== "" && msg.carriesRequest !== false) {
        const list = candidatesBySender.get(msg.sender.id)
        if (list === undefined) candidatesBySender.set(msg.sender.id, [i])
        else list.push(i)
      }
    }
  }
  const hasInterveningPersonTurn = (fromIndex: number, toIndex: number) => {
    const start = Math.min(fromIndex, toIndex) + 1
    const end = Math.max(fromIndex, toIndex)
    return (
      start < end &&
      (personTurnPrefix[end] ?? 0) > (personTurnPrefix[start] ?? 0)
    )
  }
  const unmatchedQuestions: Array<number> = []
  for (let questionIndex = 0; questionIndex < rows.length; questionIndex += 1) {
    const question = rows[questionIndex]
    if (question === undefined || question.message.ask === undefined) continue
    const qRequestTaskId = question.message.requestTaskId
    const qTaskId = question.message.taskId
    const exactList =
      (qRequestTaskId === undefined
        ? undefined
        : exactCarriers.get(qRequestTaskId)) ??
      (qTaskId === undefined ? undefined : exactCarriers.get(qTaskId))
    const exactCarrier = exactList?.find(
      (row) => !questionOf.has(row.message.id),
    )
    if (exactCarrier !== undefined) {
      questionOf.set(exactCarrier.message.id, question)
      placed.add(question)
    } else {
      unmatchedQuestions.push(questionIndex)
    }
  }
  for (const questionIndex of unmatchedQuestions) {
    const question = rows[questionIndex]
    if (question === undefined || question.message.ask === undefined) continue
    if (question.message.ask.request !== undefined) continue
    const qRequestTaskId = question.message.requestTaskId
    const qTaskId = question.message.taskId
    const qTime = sentAtMs[questionIndex] ?? Number.NaN
    const indices = candidatesBySender.get(question.message.sender.id)
    if (indices === undefined) continue
    let bestRow: Row | undefined
    for (const rowIndex of indices) {
      const row = rows[rowIndex]
      if (row === undefined || questionOf.has(row.message.id)) continue
      const msg = row.message
      if (
        msg.requestTaskId !== undefined &&
        ((qRequestTaskId !== undefined &&
          msg.requestTaskId !== qRequestTaskId) ||
          exactAskRequestIds.has(msg.requestTaskId))
      )
        continue
      if (
        msg.taskId !== undefined &&
        qTaskId !== undefined &&
        msg.taskId !== qTaskId
      )
        continue
      const mTime = sentAtMs[rowIndex] ?? Number.NaN
      if (!(mTime >= qTime && mTime - qTime <= QUESTION_SENT_WITHIN_MS))
        continue
      if (hasInterveningPersonTurn(questionIndex, rowIndex)) continue
      if (
        bestRow === undefined ||
        row.message.sentAt.localeCompare(bestRow.message.sentAt) < 0
      ) {
        bestRow = row
      }
    }
    if (bestRow === undefined) continue
    questionOf.set(bestRow.message.id, question)
    placed.add(question)
  }
  if (placed.size === 0) return rows
  return rows.flatMap((row) => {
    if (placed.has(row)) return []
    const question = questionOf.get(row.message.id)
    if (question === undefined) return [row]
    const questionAsk = question.message.ask
    if (
      questionAsk !== undefined &&
      canDockAskOnCarrier(questionAsk) &&
      row.message.body.trim().length > 0
    ) {
      const prompt =
        questionAsk.prompt ?? (question.message.body.trim() || undefined)
      const citations = mergeUniqueBy(
        row.message.citations,
        question.message.citations,
        (citation) => citation.taskId,
      )
      const spaceLinks = mergeUniqueBy(
        row.message.spaceLinks,
        question.message.spaceLinks,
        (link) => link.spaceId,
      )
      const dockedAsk: Types.Mutable<SpaceThreadAsk> = {
        ...questionAsk,
        docked: true,
      }
      if (prompt !== undefined) dockedAsk.prompt = prompt
      const dockedMessage: Types.Mutable<SpaceThreadMessage> = {
        ...row.message,
        ask: dockedAsk,
      }
      if (citations !== undefined) dockedMessage.citations = citations
      if (spaceLinks !== undefined) dockedMessage.spaceLinks = spaceLinks
      return [{ ...row, message: dockedMessage }]
    }
    if (row.message.attachments.length === 0) return [row, question]
    const embeddedIds = spaceThreadEmbeddedAttachmentIds(row.message)
    const embeddedAttachments = row.message.attachments.filter((attachment) =>
      embeddedIds.has(attachment.id),
    )
    const trailingAttachments = row.message.attachments.filter(
      (attachment) => !embeddedIds.has(attachment.id),
    )
    if (trailingAttachments.length === 0) return [row, question]
    const files: Row = {
      ...row,
      message: {
        id: row.message.id,
        taskId: row.message.taskId,
        sender: row.message.sender,
        sentAt: row.message.sentAt,
        body: "",
        attachments: trailingAttachments,
        filesAfterQuestion: true,
      },
    }
    return [
      { ...row, message: { ...row.message, attachments: embeddedAttachments } },
      question,
      files,
    ]
  })
}

export const spaceThreadTargetKey = (
  messageId: string,
  target?: SpaceThreadMessageTarget,
): string =>
  JSON.stringify([
    messageId,
    target?.kind ?? "text",
    target?.kind === "attachment" ? target.attachmentId : null,
  ])

const attachmentEmbedMeta = (attachment: SpaceThreadAttachment) => ({
  id: attachment.id,
  name: attachment.name,
  sha256: attachment.stored?.sha256,
  mediaType: attachment.document?.mediaType,
  attachment,
})

export const resolveSpaceThreadEmbeddedAttachment = (
  attachments: ReadonlyArray<SpaceThreadAttachment>,
  href: string,
): SpaceThreadAttachment | undefined =>
  resolveMessageEmbedFile(attachments.map(attachmentEmbedMeta), href)?.file
    .attachment

const linkEmbedMeta = (link: SpaceThreadLink) => ({
  id: link.id,
  kind: link.kind,
  url: link.kind === "web" ? link.url : undefined,
  port: link.kind === "port" ? link.port : undefined,
  title: link.title,
  link,
})

export const resolveSpaceThreadEmbeddedLink = (
  links: ReadonlyArray<SpaceThreadLink>,
  href: string,
): SpaceThreadLink | undefined =>
  resolveMessageEmbedLink(links.map(linkEmbedMeta), href)?.link

export const spaceThreadEmbeddedLinkIds = (
  message: Pick<SpaceThreadMessage, "body" | "links">,
): ReadonlySet<string> => {
  const links = message.links ?? []
  if (links.length === 0 || message.body.trim().length === 0) return new Set()
  const parsed = parseMessageEmbeds(message.body, [], links.map(linkEmbedMeta))
  return new Set(parsed.matchedLinks.map((entry) => entry.link.id))
}

export const spaceThreadEmbeddedAttachmentIds = (
  message: Pick<SpaceThreadMessage, "body" | "attachments">,
): ReadonlySet<string> => {
  if (message.attachments.length === 0 || message.body.trim().length === 0)
    return new Set()
  const parsed = parseMessageEmbeds(
    message.body,
    message.attachments.map(attachmentEmbedMeta),
  )
  return new Set(parsed.matchedFiles.map((entry) => entry.attachment.id))
}

export const spaceThreadTargetExists = (
  message: SpaceThreadMessage,
  target?: SpaceThreadMessageTarget,
): boolean => {
  const embedded = spaceThreadEmbeddedAttachmentIds(message)
  return target?.kind === "attachment"
    ? message.attachments.some(
        (attachment) =>
          !embedded.has(attachment.id) &&
          attachment.id === target.attachmentId &&
          (!attachment.preview ||
            attachment.video !== undefined ||
            attachment.audio !== undefined),
      )
    : target?.kind === "images"
      ? message.attachments.some(
          (attachment) =>
            !embedded.has(attachment.id) &&
            attachment.preview !== undefined &&
            attachment.video === undefined &&
            attachment.audio === undefined,
        )
      : true
}

export const spaceThreadMessageSpacing = (
  message: SpaceThreadMessage,
  previous?: SpaceThreadMessage,
  group = false,
): number =>
  previous === undefined
    ? 0
    : previous.sender.id === message.sender.id ||
        (previous.sender.isSelf === true && message.sender.isSelf === true)
      ? group && message.sender.isSelf !== true
        ? 14
        : 6
      : 20

export const spaceThreadStartedTasks = (
  message: SpaceThreadMessage,
): ReadonlyArray<SpaceThreadDelegation> =>
  message.delegations?.filter(
    (delegation) => delegation.command === "create_task",
  ) ?? []

const autoApproveTaskTitle = /^Auto Approve #\d+$/u

export const spaceThreadAutoApproveTask = (
  delegation: SpaceThreadDelegation,
): boolean =>
  delegation.command === "create_task" &&
  autoApproveTaskTitle.test(delegation.target.title ?? "")

export const spaceThreadReportedDelegations = (
  message: SpaceThreadMessage,
): ReadonlyArray<SpaceThreadDelegation> =>
  message.delegations?.filter(
    (delegation) => delegation.command !== "create_task",
  ) ?? []

const spaceThreadMessageStartsCall = (message: SpaceThreadMessage): boolean =>
  spaceThreadStartedTasks(message).some(
    (delegation) => delegation.call === true,
  )

export const spaceThreadMessageOnlyStartsTasks = (
  message: SpaceThreadMessage,
): boolean =>
  spaceThreadStartedTasks(message).length > 0 &&
  !message.body &&
  !message.callSummary &&
  !message.ask &&
  message.attachments.length === 0 &&
  spaceThreadReportedDelegations(message).length === 0

const spaceThreadStartedMoreOf = (
  summaries: ReadonlyArray<SpaceThreadStartedMore | undefined>,
): SpaceThreadStartedMore | undefined => {
  const counts = new Map<SpaceThreadTaskStatus, number>()
  let count = 0
  for (const summary of summaries) {
    if (summary === undefined) continue
    count += summary.count
    for (const entry of summary.statuses)
      counts.set(entry.status, (counts.get(entry.status) ?? 0) + entry.count)
  }
  return count === 0
    ? undefined
    : {
        count,
        statuses: [...counts].map(([status, total]) => ({
          status,
          count: total,
        })),
      }
}

const withStartedTasks = (
  message: SpaceThreadMessage,
  carried: ReadonlyArray<SpaceThreadMessage>,
): SpaceThreadMessage => {
  const startedMore = spaceThreadStartedMoreOf([
    message.startedMore,
    ...carried.map((started) => started.startedMore),
  ])
  return {
    ...message,
    delegations: [
      ...(message.delegations ?? []),
      ...carried.flatMap(spaceThreadStartedTasks),
    ],
    ...(startedMore === undefined ? {} : { startedMore }),
  }
}

const sameSpaceThreadRun = (
  previous: SpaceThreadMessage,
  message: SpaceThreadMessage,
): boolean => spaceThreadMessageSpacing(message, previous) === 6

const startedTasksWindowMs = 60_000

const startedWithinWindow = (
  anchor: string | undefined,
  message: SpaceThreadMessage,
): boolean =>
  anchor === undefined ||
  Math.abs(Date.parse(message.sentAt) - Date.parse(anchor)) <=
    startedTasksWindowMs

const ownStartedAnchor = (message: SpaceThreadMessage): string | undefined =>
  spaceThreadStartedTasks(message).length > 0 ? message.sentAt : undefined

export const foldSpaceThreadStartedTasks = (
  messages: ReadonlyArray<SpaceThreadMessage>,
  options?: { readonly awaitingMessage?: boolean },
): ReadonlyArray<SpaceThreadMessage> => {
  const folded: Array<SpaceThreadMessage> = []
  let hostAnchor: string | undefined
  let waiting: Array<SpaceThreadMessage> = []
  const flushWaiting = () => {
    const [first, ...rest] = waiting
    if (first !== undefined) {
      folded.push(withStartedTasks(first, rest))
      hostAnchor = first.sentAt
    }
    waiting = []
  }
  for (const message of messages) {
    if (spaceThreadMessageStartsCall(message)) {
      flushWaiting()
      folded.push(message)
      hostAnchor = undefined
      continue
    }
    const previous = waiting.at(-1) ?? folded.at(-1)
    const continuesRun =
      previous !== undefined && sameSpaceThreadRun(previous, message)
    if (!spaceThreadMessageOnlyStartsTasks(message)) {
      const [firstWaiting] = waiting
      const ownAnchor = ownStartedAnchor(message)
      if (
        continuesRun &&
        firstWaiting !== undefined &&
        startedWithinWindow(ownAnchor, firstWaiting)
      ) {
        folded.push(withStartedTasks(message, waiting))
        hostAnchor = firstWaiting.sentAt
        waiting = []
        continue
      }
      flushWaiting()
      folded.push(message)
      hostAnchor = ownAnchor
      continue
    }
    const host = folded.at(-1)
    if (
      waiting.length === 0 &&
      continuesRun &&
      host !== undefined &&
      !spaceThreadMessageStartsCall(host) &&
      startedWithinWindow(hostAnchor, message)
    ) {
      folded[folded.length - 1] = withStartedTasks(host, [message])
      hostAnchor = hostAnchor ?? message.sentAt
      continue
    }
    if (!continuesRun || !startedWithinWindow(waiting[0]?.sentAt, message))
      flushWaiting()
    waiting.push(message)
  }
  if (options?.awaitingMessage !== true) flushWaiting()
  return folded
}

export const spaceThreadLastSpokenMessage = (
  messages: ReadonlyArray<SpaceThreadMessage>,
): SpaceThreadMessage | undefined =>
  messages.findLast((message) => !spaceThreadMessageOnlyStartsTasks(message))

export const spaceThreadMessageEndsRun = (
  message: SpaceThreadMessage,
  next?: SpaceThreadMessage,
): boolean =>
  next === undefined || spaceThreadMessageSpacing(next, message) !== 6

export type SpaceThreadAskRun = {
  readonly start: number
  readonly end: number
}

export const spaceThreadAskOpen = (message: SpaceThreadMessage) =>
  message.ask !== undefined &&
  message.ask.answered !== true &&
  message.ask.config?.outcome === undefined &&
  message.ask.answer === undefined

export const spaceThreadAsksHeldBy =
  (taskIds: ReadonlyArray<string>, requestId: string | undefined) =>
  (message: SpaceThreadMessage) =>
    message.ask !== undefined &&
    ((message.taskId !== undefined && taskIds.includes(message.taskId)) ||
      (requestId !== undefined &&
        message.ask.interactionRequestId === requestId))

const askGroupOf = (message: SpaceThreadMessage | undefined) =>
  message?.ask?.config?.group?.id

export const spaceThreadAskRuns = (
  messages: ReadonlyArray<SpaceThreadMessage>,
): ReadonlyArray<SpaceThreadAskRun> => {
  const runs: Array<SpaceThreadAskRun> = []
  messages.forEach((message, index) => {
    const group = askGroupOf(message)
    if (group === undefined) return
    const last = runs.at(-1)
    if (
      last !== undefined &&
      last.end === index - 1 &&
      askGroupOf(messages[last.start]) === group
    )
      runs[runs.length - 1] = { start: last.start, end: index }
    else runs.push({ start: index, end: index })
  })
  return runs.filter((run) => run.end > run.start)
}

const forwardTaskIds = (message: SpaceThreadMessage): string =>
  (message.forwardedTo ?? [])
    .map((link) => link.taskId)
    .sort()
    .join(" ")

export const spaceThreadForwardContinues = (
  message: SpaceThreadMessage,
  next?: SpaceThreadMessage,
): boolean =>
  next !== undefined &&
  !spaceThreadMessageEndsRun(message, next) &&
  (message.forwardedTo?.length ?? 0) > 0 &&
  forwardTaskIds(message) === forwardTaskIds(next)

export type SpaceThreadMessageReceipt =
  | "Sent"
  | "Delivered"
  | "Queued"
  | `Read${string}`

const readTimeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
})
const readDateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
})
const readYearDateFormat = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
})

const readReceipt = (
  seenAt: string | undefined,
  now: number,
): SpaceThreadMessageReceipt => {
  const read = seenAt === undefined ? Number.NaN : Date.parse(seenAt)
  if (Number.isNaN(read)) return "Read"
  const today = new Date(now)
  const yesterday = new Date(now)
  yesterday.setDate(today.getDate() - 1)
  const readDay = new Date(read).toDateString()
  if (readDay === today.toDateString())
    return `Read ${readTimeFormat.format(read)}`
  if (readDay === yesterday.toDateString()) return "Read Yesterday"
  return new Date(read).getFullYear() === today.getFullYear()
    ? `Read ${readDateFormat.format(read)}`
    : `Read ${readYearDateFormat.format(read)}`
}

const answeredAfterRead = (
  message: SpaceThreadMessage,
  answeredAt: string | undefined,
): boolean =>
  answeredAt !== undefined &&
  (message.seenAt === undefined ||
    Date.parse(answeredAt) >= Date.parse(message.seenAt))

export const spaceThreadMessageReceipt = (input: {
  readonly message: SpaceThreadMessage
  readonly answeredAt: string | undefined
  readonly responding: boolean
  readonly now: number
}): SpaceThreadMessageReceipt | undefined =>
  input.message.sender.isSelf !== true
    ? undefined
    : input.message.pending === true
      ? "Sent"
      : input.message.seen !== true
        ? "Delivered"
        : input.responding &&
            !answeredAfterRead(input.message, input.answeredAt)
          ? readReceipt(input.message.seenAt, input.now)
          : undefined

export const spaceThreadLatestReceipt = (input: {
  readonly rows: ReadonlyArray<{ readonly message: SpaceThreadMessage }>
  readonly notAnswers?: ReadonlySet<string>
  readonly responding: boolean
  readonly now: number
}):
  | { readonly index: number; readonly receipt: SpaceThreadMessageReceipt }
  | undefined => {
  const index = input.rows.findLastIndex(
    ({ message }) => message.sender.isSelf === true,
  )
  const latest = input.rows[index]?.message
  if (latest === undefined) return undefined
  if (
    latest.pending !== true &&
    input.rows
      .slice(0, index)
      .some(({ message }) => message.usageLimit?.state === "waiting")
  )
    return { index, receipt: "Queued" }
  const receipt = spaceThreadMessageReceipt({
    message: latest,
    answeredAt: input.rows
      .slice(index + 1)
      .findLast(({ message }) => input.notAnswers?.has(message.id) !== true)
      ?.message.sentAt,
    responding: input.responding,
    now: input.now,
  })
  return receipt === undefined ? undefined : { index, receipt }
}

export const spaceThreadMessageTargets = (
  message: SpaceThreadMessage,
): ReadonlyArray<SpaceThreadMessageTarget> => {
  const embedded = spaceThreadEmbeddedAttachmentIds(message)
  const targets: Array<SpaceThreadMessageTarget> = []
  if (spaceThreadTargetExists(message, { kind: "images" }))
    targets.push({ kind: "images" })
  for (const attachment of message.attachments) {
    if (embedded.has(attachment.id)) continue
    if (
      attachment.fileKind !== "artifact" &&
      (attachment.video || attachment.audio || !attachment.preview)
    )
      targets.push({ kind: "attachment", attachmentId: attachment.id })
  }
  if (
    message.body ||
    message.callSummary ||
    message.ask ||
    message.delegations?.length ||
    message.attachments.length === 0
  )
    targets.push({ kind: "text" })
  for (const attachment of message.attachments)
    if (!embedded.has(attachment.id) && attachment.fileKind === "artifact")
      targets.push({ kind: "attachment", attachmentId: attachment.id })
  return targets
}

export const projectSpaceThreadTarget = (
  message: SpaceThreadMessage,
  target?: SpaceThreadMessageTarget,
): SpaceThreadMessage => {
  if (!target || target.kind === "text") return { ...message, attachments: [] }
  const embedded = spaceThreadEmbeddedAttachmentIds(message)
  const attachments = message.attachments.filter((attachment) =>
    embedded.has(attachment.id)
      ? false
      : target.kind === "images"
        ? attachment.preview !== undefined &&
          attachment.video === undefined &&
          attachment.audio === undefined
        : attachment.id === target.attachmentId,
  )
  return {
    ...message,
    body: "",
    callSummary: undefined,
    ask: undefined,
    delegations: undefined,
    citations: undefined,
    spaceLinks: undefined,
    links: undefined,
    attachments,
    reactions:
      target.kind === "images"
        ? message.imageReactions
        : attachments[0]?.reactions,
  }
}

export const spaceThreadMessageExcerpt = (
  message: SpaceThreadMessage,
  target?: SpaceThreadMessageTarget,
): string =>
  target?.kind === "attachment"
    ? (message.attachments.find(
        (attachment) => attachment.id === target.attachmentId,
      )?.name ?? "")
    : target?.kind === "images"
      ? message.attachments
          .filter(
            (attachment) =>
              attachment.preview && !attachment.video && !attachment.audio,
          )
          .map((attachment) => attachment.name)
          .join(", ")
      : message.body

export const updateSpaceThreadReaction = (
  message: SpaceThreadMessage,
  update: {
    readonly messageId: string
    readonly target?: SpaceThreadMessageTarget
    readonly reactions: ReadonlyArray<typeof SpaceThreadReactionSchema.Type>
  },
): SpaceThreadMessage => {
  if (message.id !== update.messageId) return message
  const target = update.target
  if (target?.kind === "images")
    return { ...message, imageReactions: update.reactions }
  if (target?.kind === "attachment")
    return {
      ...message,
      attachments: message.attachments.map((attachment) =>
        attachment.id === target.attachmentId
          ? { ...attachment, reactions: update.reactions }
          : attachment,
      ),
    }
  return { ...message, reactions: update.reactions }
}

const CountSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const SpaceThreadSettingsSchema = Schema.Struct({
  speakerIdentity: Schema.optional(SpaceSpeakerIdentitySchema),
  description: Schema.String,
  members: Schema.optional(CountSchema),
  instructions: Schema.optional(Schema.String),
  voice: Schema.optional(NonEmptyString),
  responseStyle: Schema.optional(NonEmptyString),
  speakReplies: Schema.optional(Schema.Boolean),
  plugins: Schema.optional(CountSchema),
  triggers: Schema.optional(CountSchema),
  workflows: Schema.optional(CountSchema),
})
export type SpaceThreadSettings = typeof SpaceThreadSettingsSchema.Type

/** A running task shown in the Space's side panel. Presentation-only for now. */
const SpaceThreadTaskEffortSchema = Schema.Literals([
  "low",
  "medium",
  "high",
  "max",
])

const SpaceThreadTaskActivitySchema = Schema.Struct({
  id: NonEmptyString,
  title: NonEmptyString,
  detail: Schema.optional(Schema.String),
  recordedAt: IsoTimestampSchema,
  status: Schema.optional(Schema.Literals(["finished", "failed"])),
})

const SpaceThreadTaskTurnSchema = Schema.Struct({
  id: NonEmptyString,
  body: Schema.String,
  sentAt: IsoTimestampSchema,
  fromPerson: Schema.Boolean,
  writer: Schema.optional(NonEmptyString),
  forwardedNote: Schema.optional(SpaceThreadForwardedNoteSchema),
  attachments: Schema.optional(Schema.Array(SpaceThreadAttachmentSchema)),
  clientMessageId: Schema.optional(NonEmptyString),
  seen: Schema.optional(Schema.Boolean),
  seenAt: Schema.optional(Schema.String),
  pending: Schema.optional(Schema.Literal(true)),
  notSent: Schema.optional(Schema.Struct({ reason: Schema.String })),
  reply: Schema.optional(SpaceThreadReplySchema),
  reactions: Schema.optional(Schema.Array(SpaceThreadReactionSchema)),
  imageReactions: Schema.optional(Schema.Array(SpaceThreadReactionSchema)),
})

const SpaceThreadTaskMessageSchema = Schema.Struct({
  id: NonEmptyString,
  body: Schema.String,
  sentAt: IsoTimestampSchema,
  carriesRequest: Schema.optional(Schema.Boolean),
  requestTaskId: Schema.optional(NonEmptyString),
  attachments: Schema.optional(Schema.Array(SpaceThreadAttachmentSchema)),
  links: Schema.optional(Schema.Array(SpaceThreadLinkSchema)),
  spaceLinks: Schema.optional(Schema.Array(SpaceThreadSpaceLinkSchema)),
  reactions: Schema.optional(Schema.Array(SpaceThreadReactionSchema)),
  imageReactions: Schema.optional(Schema.Array(SpaceThreadReactionSchema)),
})

const SpaceThreadWaitSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("task"),
    taskId: NonEmptyString,
    title: NonEmptyString,
    status: SpaceThreadTaskStatusSchema,
    state: Schema.optional(NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("person"),
    taskId: NonEmptyString,
    title: NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("computer"),
    name: NonEmptyString,
    readiness: Schema.optional(ComputerReadinessStateSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("placement"),
    reason: TaskAttemptWaitingSchema.fields.reason,
    statement: Schema.optional(NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("time"),
    at: IsoTimestampSchema,
    triggerKey: Schema.optional(NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("event"),
    label: NonEmptyString,
    triggerKey: NonEmptyString,
    expiresAt: Schema.optional(IsoTimestampSchema),
  }),
])
export type SpaceThreadWait = typeof SpaceThreadWaitSchema.Type

const runningRecordFields = {
  id: NonEmptyString,
  shortId: NonEmptyString,
  title: Schema.optional(NonEmptyString),
  statusLine: Schema.optional(NonEmptyString),
  attemptWaiting: Schema.optional(TaskAttemptWaitingSchema.fields.reason),
  usageLimits: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: NonEmptyString,
        sentAt: IsoTimestampSchema,
        body: Schema.String,
        usageLimit: SpaceThreadUsageLimitSchema,
      }),
    ),
  ),
  away: Schema.optional(NonEmptyString),
  awayHeadline: Schema.optional(NonEmptyString),
  awayReadiness: Schema.optional(ComputerReadinessStateSchema),
  watching: Schema.optional(NonEmptyString),
  waits: Schema.optional(Schema.Array(SpaceThreadWaitSchema)),
  requestId: Schema.optional(NonEmptyString),
  detail: Schema.String,
  summary: Schema.optional(Schema.String),
  activity: Schema.optional(Schema.Array(SpaceThreadTaskActivitySchema)),
  turns: Schema.optional(Schema.Array(SpaceThreadTaskTurnSchema)),
  elapsed: NonEmptyString,
  startedAt: Schema.optional(IsoTimestampSchema),
  updatedAt: Schema.optional(IsoTimestampSchema),
  processor: Schema.optional(NonEmptyString),
  model: Schema.optional(NonEmptyString),
  effort: Schema.optional(SpaceThreadTaskEffortSchema),
  placeId: Schema.optional(NonEmptyString),
  placeComputerId: Schema.optional(NonEmptyString),
  command: Schema.optional(NonEmptyString).annotate({
    description:
      "Set for a program Task: its state as a row shows it, such as running 1m 12s, exit 0, exit 1, done or stopped.",
  }),
  tokens: Schema.optional(
    Schema.Struct({ input: CountSchema, output: CountSchema }),
  ),
  /** Already formatted for display, such as "$1.84". */
  cost: Schema.optional(NonEmptyString),
} as const

const SpaceThreadTaskRecordSchema = Schema.Struct({
  ...runningRecordFields,
  messages: Schema.optional(Schema.Array(SpaceThreadTaskMessageSchema)),
  /** Running unless the record says otherwise. */
  status: Schema.optional(SpaceThreadTaskStatusSchema),
})
export type SpaceThreadTask = typeof SpaceThreadTaskRecordSchema.Type & {
  readonly tasks?: ReadonlyArray<SpaceThreadTask>
}

const SpaceThreadTaskSchema = Schema.Struct({
  ...SpaceThreadTaskRecordSchema.fields,
  tasks: Schema.optional(
    Schema.Array(
      Schema.suspend(
        (): Schema.Codec<SpaceThreadTask> => SpaceThreadTaskSchema,
      ),
    ),
  ),
})

export const SpaceThreadFolderSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  handle: Schema.NonEmptyString,
  kind: Schema.NonEmptyString,
  family: Schema.Literal("materializable_file_tree"),
  mode: Schema.optional(Schema.Literal("volume")),
  sharedFrom: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
  ownFolder: Schema.optional(Schema.Literal(true)),
  prewarm: Schema.optional(Schema.Boolean),
  prewarmPlaces: Schema.optional(Schema.Array(SpaceFolderPrewarmPlaceSchema)),
})
export type SpaceThreadFolder = typeof SpaceThreadFolderSchema.Type

const SpaceThreadRoutineTriggerSchema = Schema.Struct({
  key: NonEmptyString,
  label: NonEmptyString,
  nextAt: Schema.optional(IsoTimestampSchema),
})
export const SpaceThreadRoutineSchema = Schema.Struct({
  id: NonEmptyString,
  shortId: NonEmptyString,
  title: Schema.optional(NonEmptyString),
  detail: Schema.String,
  status: Schema.optional(SpaceThreadTaskStatusSchema),
  updatedAt: Schema.optional(IsoTimestampSchema),
  ran: Schema.Boolean,
  attempted: Schema.optional(Schema.Boolean),
  triggers: Schema.optional(Schema.Array(SpaceThreadRoutineTriggerSchema)),
  runner: Schema.optional(Schema.Literals(["agent", "program", "person"])),
  app: Schema.optional(NonEmptyString),
})
export type SpaceThreadRoutine = typeof SpaceThreadRoutineSchema.Type

export const SpaceThreadAppSchema = Schema.Struct({
  id: NonEmptyString,
  name: NonEmptyString,
  description: Schema.String,
  image: Schema.optional(NonEmptyString),
  default: Schema.Boolean,
  enabled: Schema.Boolean,
  usesAccounts: Schema.optional(
    Schema.Array(
      Schema.Struct({ family: NonEmptyString, name: NonEmptyString }),
    ),
  ),
  grantedAccounts: Schema.optional(Schema.Array(NonEmptyString)),
})
export type SpaceThreadApp = typeof SpaceThreadAppSchema.Type

export const SpaceThreadTaskGroupKeySchema = Schema.Literals([
  "waiting-on-you",
  "working",
  "scheduled",
  "idle",
  "completed",
])
export type SpaceThreadTaskGroupKey = typeof SpaceThreadTaskGroupKeySchema.Type

const SpaceThreadTaskGroupSchema = Schema.Struct({
  key: SpaceThreadTaskGroupKeySchema,
  count: CountSchema,
  taskIds: Schema.Array(NonEmptyString),
})

export const SpaceThreadRootSchema = Schema.Struct({
  ...runningRecordFields,
  status: Schema.optional(SpaceThreadTaskStatusSchema),
  waitingOnYou: Schema.optional(Schema.Literal(true)),
  chatThread: Schema.optional(Schema.Literal(true)),
  schedule: Schema.optional(
    Schema.Struct({
      label: NonEmptyString,
      nextAt: Schema.optional(IsoTimestampSchema),
      lastRunFailed: Schema.optional(Schema.Literal(true)),
    }),
  ),
  /** The child tasks the task has run, running and finished alike. */
  tasks: Schema.optional(Schema.Array(SpaceThreadTaskSchema)),
  messages: Schema.optional(Schema.Array(SpaceThreadTaskMessageSchema)),
  thread: Schema.optional(
    Schema.Struct({
      resolved: Schema.Boolean,
      tasks: Schema.Array(NonEmptyString),
      status: Schema.optional(SpaceThreadTaskStatusSchema),
      statusLine: Schema.optional(NonEmptyString),
      awayHeadline: Schema.optional(NonEmptyString),
      awayReadiness: Schema.optional(ComputerReadinessStateSchema),
    }),
  ),
})
export type SpaceThreadRoot = typeof SpaceThreadRootSchema.Type

/**
 * Names the oldest message its holder has; history is what came before it.
 * A transcript carries one when older messages exist, and each history page
 * carries the next until the record is exhausted.
 */
export const SpaceThreadCursorSchema = NonEmptyString
export type SpaceThreadCursor = typeof SpaceThreadCursorSchema.Type

export const SpaceThreadCallSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("calling"),
    muted: Schema.Boolean,
    speaker: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    status: Schema.Literal("connected"),
    muted: Schema.Boolean,
    speaker: Schema.optional(Schema.Boolean),
    connectedAt: Schema.Number,
  }),
])

export const SpaceThreadTranscriptSchema = Schema.Struct({
  version: Schema.Literal(1),
  viewer: Schema.optional(SpaceThreadParticipantSchema),
  space: Schema.Struct({
    id: Schema.optional(NonEmptyString),
    slug: OuterNameSchema,
    name: NonEmptyString,
    avatar: Schema.optional(Schema.String),
    color: Schema.optional(OuterIdentityColorIdSchema),
    sharedRoom: Schema.optional(SpaceSharedRoomSummarySchema),
  }),
  groupConversation: Schema.optional(Schema.Literal(true)),
  settings: SpaceThreadSettingsSchema,
  attachmentsSupported: Schema.optional(Schema.Boolean),
  threadRepliesSupported: Schema.optional(Schema.Boolean),
  realtimeVoiceEnabled: Schema.optional(Schema.Boolean),
  call: Schema.optional(SpaceThreadCallSchema),
  startup: Schema.optional(SpaceStartupStatusSchema),
  conversationRunning: Schema.optional(Schema.Boolean),
  conversationLaunching: Schema.optional(Schema.Boolean),
  conversationWaiting: Schema.optional(TaskAttemptWaitingSchema.fields.reason),
  conversationAway: Schema.optional(NonEmptyString),
  conversationAwayReadiness: Schema.optional(ComputerReadinessStateSchema),
  typing: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: NonEmptyString,
        participant: SpaceThreadParticipantSchema,
        replyToMessageId: Schema.optional(NonEmptyString),
      }),
    ),
  ),
  reactionsSupported: Schema.optional(Schema.Boolean),
  replyCounts: Schema.optional(Schema.Record(Schema.String, CountSchema)),
  runningRoots: CountSchema,
  runningStatusLines: Schema.optional(Schema.Array(NonEmptyString)),
  tasksOpened: Schema.optional(Schema.Array(NonEmptyString)),
  mentionedTasks: Schema.optional(
    Schema.Struct({
      query: Schema.String,
      duplicates: Schema.Array(NonEmptyString),
    }),
  ),
  deferredTasks: Schema.optional(
    Schema.Struct({
      count: CountSchema,
      tasks: Schema.Array(DeferredTaskSummarySchema),
    }),
  ),
  taskGroups: Schema.optional(Schema.Array(SpaceThreadTaskGroupSchema)),
  taskTrees: Schema.optional(Schema.Array(SpaceThreadRootSchema)),
  taskTreesLoading: Schema.optional(Schema.Boolean),
  runningTasksLoading: Schema.optional(Schema.Boolean),
  /**
   * The newest messages only: a bounded tail when the observation opens,
   * growing with every turn after it. A publication never carries the whole
   * record; older messages are paged through `earlier`.
   */
  messages: Schema.Array(SpaceThreadMessageSchema),
  earlier: Schema.optional(SpaceThreadCursorSchema),
})
export type SpaceThreadTranscript = typeof SpaceThreadTranscriptSchema.Type

export const spaceThreadOutgoingColor = (
  transcript: Pick<SpaceThreadTranscript, "space" | "viewer" | "messages">,
): OuterIdentityColorId =>
  transcript.space.color ??
  transcript.viewer?.color ??
  transcript.messages.findLast((message) => message.sender.isSelf === true)
    ?.sender.color ??
  OUTER_DEFAULT_IDENTITY_COLOR_ID
export type SpaceThreadTranscriptEncoded = Schema.Codec.Encoded<
  typeof SpaceThreadTranscriptSchema
>

/** One page of messages before a cursor, oldest first. */
export const SpaceThreadHistoryPageSchema = Schema.Struct({
  version: Schema.Literal(1),
  space: OuterNameSchema,
  messages: Schema.Array(SpaceThreadMessageSchema),
  earlier: Schema.optional(SpaceThreadCursorSchema),
})
export type SpaceThreadHistoryPage = typeof SpaceThreadHistoryPageSchema.Type
