import { ProgramActivitySchema } from "@outer/gate/contracts/program-activity"
import { SpaceThreadRowSchema } from "@outer/gate/contracts/space-thread"
import {
  ConversationReactionTargetSchema,
  MessageDestinationSchema,
  MessageReactedSchema,
  MessageSentFileSchema,
  MessageSentLinkSchema,
} from "@outer/gate/contracts/message-send"
import {
  ToolCallDispositionSchema,
  ToolCallTerminalStatusSchema,
} from "@outer/gate/contracts/evidence"
import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import {
  ModelContentPartSchema,
  ModelJsonObjectSchema,
  ModelStopReasonSchema,
  ModelToolCallSchema,
  ModelUsageSchema,
} from "@outer/gate/contracts/model"
import { TaskTurnSchema } from "@outer/gate/contracts/task"
import { StoredMessageFileSchema } from "@outer/gate/contracts/task-files"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task-refs"
import { Schema } from "effect"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"

export const TASK_TRANSCRIPT_SCHEMA_VERSION = "task-transcript.v2" as const
export const TASK_TRANSCRIPT_PAGE = 100
export const TASK_TRANSCRIPT_PAGE_MOST = 500

const Text = Schema.String.check(Schema.isMinLength(1))
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const entryFields = {
  entryRef: TaskEvidenceRefSchema,
  taskId: Text,
  authoredAt: Text,
  summary: Schema.String,
} as const

export const TaskTranscriptTurnSchema = Schema.Struct({
  kind: Schema.Literal("turn"),
  ...entryFields,
  turnId: Text,
  turn: Schema.NullOr(TaskTurnSchema),
  person: Schema.optional(ContextIdentityRefSchema),
  seen: Schema.Boolean,
  seenAt: Schema.optional(Text),
  delivery: Schema.optional(
    Schema.Union([
      Schema.Struct({ state: Schema.Literal("sending") }),
      Schema.Struct({ state: Schema.Literal("not_sent"), reason: Text }),
    ]),
  ),
}).annotate({
  description:
    "A turn on a Task of the tree. person is set only when a person wrote it; a turn without it was sent by the runtime, such as an agent's message to a Task it started. seen says an Attempt of its Task has taken the turn: false while it waits for the Task to start on it. seenAt is when an Attempt took it, absent while it waits and for a turn taken before Outer kept that time. delivery is set only on a person's own turn that has not reached its Task: sending while, on a computer that follows another computer's lead, the turn's record has not yet reached that lead, or not_sent with the reason once it was refused for good; such a turn is not yet one of the Task's turns.",
})

export const TaskTranscriptMessageSchema = Schema.Struct({
  kind: Schema.Literal("message"),
  ...entryFields,
  attemptId: Text,
  toolCallId: Text,
  destination: MessageDestinationSchema,
  replyTo: Schema.NullOr(Text),
  answersTurnId: Schema.NullOr(Text),
  request: Schema.NullOr(Text),
  files: Schema.Array(MessageSentFileSchema),
  attached: Schema.Array(StoredMessageFileSchema).annotate({
    description:
      "The files whose bytes were stored with the message, by name, media type, size and digest; a file's bytes are read from the Task of its destination by its digest.",
  }),
  text: Schema.NullOr(Text),
  links: Schema.optional(Schema.Array(MessageSentLinkSchema)).annotate({
    description:
      "The links the message carries, each shown as a card. A web page's preview image is read like a file the message carries, by its digest.",
  }),
  platformMessageId: Schema.NullOr(Text),
}).annotate({
  description:
    "A message a Task sent with send_message. A thread's view is the person's turns to its Task plus the messages sent into it.",
})

export const TaskTranscriptModelCallSchema = Schema.Struct({
  kind: Schema.Literal("model_call"),
  ...entryFields,
  attemptId: Text,
  turnIndex: Count,
  usage: ModelUsageSchema,
  response: Schema.NullOr(
    Schema.Struct({
      content: Schema.Array(ModelContentPartSchema),
      toolCalls: Schema.Array(ModelToolCallSchema),
      stopReason: ModelStopReasonSchema,
    }),
  ),
})

export const TaskJobSchema = Schema.Struct({
  programExecutionId: Schema.optionalKey(Schema.NonEmptyString),
  receiptId: Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u)),
  revision: Count,
  state: Schema.Literals([
    "starting",
    "admitted",
    "running",
    "cancel_pending",
    "completed",
    "failed",
    "canceled",
    "needs_review",
    "unconfirmed",
  ]),
  computerId: Text,
  computerName: Schema.optionalKey(Text),
  placeId: Text,
  gpu: Schema.optionalKey(Text),
  command: Text,
  startedAt: Text,
  endedAt: Schema.optionalKey(Text),
  stdout: Schema.optionalKey(Schema.String),
  stderr: Schema.optionalKey(Schema.String),
  stdoutTruncated: Schema.optionalKey(Schema.Boolean),
  stderrTruncated: Schema.optionalKey(Schema.Boolean),
  exitCode: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  error: Schema.optionalKey(Text),
  canCancel: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "TaskJob" })
export type TaskJob = typeof TaskJobSchema.Type

export const TaskTranscriptToolCallSchema = Schema.Struct({
  kind: Schema.Literal("tool_call"),
  ...entryFields,
  attemptId: Text,
  toolCallId: Text,
  name: Text,
  status: ToolCallTerminalStatusSchema,
  disposition: ToolCallDispositionSchema,
  durationMs: Count,
  inputs: Schema.NullOr(ModelJsonObjectSchema),
  outputs: Schema.NullOr(
    Schema.Struct({
      program: Schema.optionalKey(ProgramActivitySchema),
      job: Schema.optionalKey(TaskJobSchema),
      summary: Schema.String,
      result: Schema.NullOr(FleetFactJsonValueSchema),
      body: Schema.optional(Schema.String),
    }),
  ),
})

export const TaskTranscriptRewoundSchema = Schema.Struct({
  kind: Schema.Literal("rewound"),
  ...entryFields,
  parentTaskId: Text,
})

export const TaskTranscriptReactionSchema = Schema.Struct({
  ...MessageReactedSchema.fields,
  attemptId: Schema.optional(Text),
  toolCallId: Schema.optional(Text),
  requestId: Schema.optional(Text),
  target: Schema.optional(ConversationReactionTargetSchema),
  person: Schema.optional(ContextIdentityRefSchema),
  ...entryFields,
  kind: Schema.Literal("reaction"),
})

export const TaskTranscriptItemSchema = Schema.Union([
  TaskTranscriptReactionSchema,
  TaskTranscriptTurnSchema,
  TaskTranscriptMessageSchema,
  TaskTranscriptModelCallSchema,
  TaskTranscriptToolCallSchema,
  TaskTranscriptRewoundSchema,
])
export type TaskTranscriptItem = Schema.Schema.Type<
  typeof TaskTranscriptItemSchema
>

export const TASK_THREAD_ANCHOR_KEY = "threadAnchor" as const

export const TASK_CALL_KEY = "call" as const

export const TaskThreadAnchorSchema = Schema.Struct({
  taskId: Text,
  turnId: Text,
}).annotate({
  identifier: "TaskThreadAnchor",
  description:
    "The turn in its parent's thread that a Task's thread hangs off: the turn the parent's Attempt was handling when it created the Task. It matches the turnId of a turn item in the parent's thread.",
})
export type TaskThreadAnchor = Schema.Schema.Type<typeof TaskThreadAnchorSchema>

export const TaskThreadForwardedTurnSchema = Schema.Struct({
  taskId: Text,
  turnId: Text,
}).annotate({
  identifier: "TaskThreadForwardedTurn",
  description:
    "A person's turn in another thread that was forwarded to this one, by the Task and turn it was first sent as.",
})
export type TaskThreadForwardedTurn = Schema.Schema.Type<
  typeof TaskThreadForwardedTurnSchema
>

export const TaskThreadSchema = Schema.Struct({
  taskId: Text,
  anchor: Schema.NullOr(TaskThreadAnchorSchema),
  createdAt: Text,
  tasks: Schema.Array(Text),
  replies: Count,
  forwarded: Schema.Array(TaskThreadForwardedTurnSchema),
  resolved: Schema.Boolean,
}).annotate({
  identifier: "TaskThread",
  description:
    "A thread hanging off this one: a child Task's thread, by that Task's id, with the turn it hangs off (null when no turn of this thread started it, so it stands on its own at createdAt), the Tasks it holds (its Task, then each Task that continues it), how many turns and messages it holds, the person's turns in other threads that were forwarded to it, recorded as soon as each one reaches it, and whether it is resolved.",
})
export type TaskThread = Schema.Schema.Type<typeof TaskThreadSchema>

export const TaskTranscriptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_TRANSCRIPT_SCHEMA_VERSION),
  rootId: Text,
  taskId: Text,
  anchor: Schema.NullOr(TaskThreadAnchorSchema),
  tasks: Schema.Array(Text),
  resolved: Schema.Boolean,
  items: Schema.Array(TaskTranscriptItemSchema),
  threads: Schema.Array(TaskThreadSchema),
  cursor: Text,
  earlier: Schema.optional(
    Text.annotate({
      description:
        "Present when items starts after the thread's first item: pass it back as before to read the items just before them.",
    }),
  ),
}).annotate({
  identifier: "TaskTranscript",
  description: `A Task's thread: the person's turns to it and the messages sent into it, in order, with its Task's own model and tool calls. A root Task's thread is its conversation. Read without after, it holds the thread's newest ${TASK_TRANSCRIPT_PAGE} items, or limit items, and earlier reads the ones before them, page by page. tasks is the Task, then each Task that continues it after a reopen; resolved says its newest Task is closed, so a reply is refused until it is reopened. threads are the child threads hanging off it, each with its reply count. Pass cursor back as after to read what came since, with each earlier item whose view changed since, such as a turn an Attempt has since taken or a message since delivered to its channel; threads are always whole.`,
})
export type TaskTranscript = Schema.Schema.Type<typeof TaskTranscriptSchema>

export const SpaceConversationSchema = Schema.Struct({
  questions: Schema.optional(Schema.Array(SpaceThreadRowSchema)),
  viewer: ContextIdentityRefSchema,
  transcript: Schema.NullOr(TaskTranscriptSchema),
})
