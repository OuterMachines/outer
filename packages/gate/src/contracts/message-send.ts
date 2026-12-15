import { Schema } from "effect"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import { QuestionOrReferenceSchema } from "@outer/gate/contracts/question"
import {
  CONFIG_DRAFT_GROUP_MOST,
  ConfigDraftFields,
  ConfigDraftSchema,
} from "@outer/gate/contracts/config-draft"
import { taskCwdIssue } from "@outer/gate/contracts/task-execution"
import { ServedPortRefSchema } from "@outer/gate/contracts/served-port"
import { StoredMessageFileSchema } from "@outer/gate/contracts/task-files"

const Text = Schema.Trim.check(Schema.isMinLength(1))

export const MESSAGE_FILES_DIRECTORY = ".outer/files" as const
export const SPACE_CONVERSATION_TARGET = "$conversation" as const
export const SEND_MESSAGE_TOOL = "send_message" as const

const TOOL_FILES_DIRECTORY = `${MESSAGE_FILES_DIRECTORY}/tool-files` as const
const TOOL_FILE_NAME = /^[0-9a-f]{64}(?:\.prompt)?\.[a-z0-9]{1,8}$/u

export function toolFilePathInTaskFolder(path: string): string | undefined {
  const marker = `/${TOOL_FILES_DIRECTORY}/`
  const at = path.lastIndexOf(marker)
  if (!path.startsWith("/") || at < 0) return undefined
  const name = path.slice(at + marker.length)
  return TOOL_FILE_NAME.test(name)
    ? `${TOOL_FILES_DIRECTORY}/${name}`
    : undefined
}

export function taskFilePathIssue(path: string): string | undefined {
  if (!path.startsWith("/")) return taskCwdIssue(path)
  return path.includes("\0") || path.split("/").includes("..")
    ? "A file's full path names no .. and no NUL byte."
    : undefined
}

function messageFilePathIssue(path: string): string | undefined {
  return toolFilePathInTaskFolder(path) === undefined
    ? taskFilePathIssue(path)
    : undefined
}

export const StoredFileReferenceSchema = Schema.Struct({
  type: Schema.Literal("file"),
  path: Schema.String,
})

export const MessageDestinationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("conversation"),
    taskId: Text,
  }).annotate({
    description:
      "An in-app thread: the Task, by id, whose thread the message joins. A root Task's thread is its conversation.",
  }),
  Schema.Struct({
    kind: Schema.Literal("channel"),
    channel: Text,
    thread: Text,
  }).annotate({
    description:
      "An outside channel the Space has: the plugin that delivers it and the thread (the chat) inside it.",
  }),
]).annotate({
  identifier: "MessageDestination",
  description:
    "Where a message goes: a Task's thread or an outside channel's thread.",
})
export type MessageDestination = Schema.Schema.Type<
  typeof MessageDestinationSchema
>

export const MessageFileSchema = Schema.Union([
  Schema.Struct({
    path: Text.check(Schema.makeFilter(messageFilePathIssue)),
    type: Schema.optional(Schema.Literal("file")),
    mimeType: Schema.optional(Schema.String),
    bytes: Schema.optional(Schema.Number),
    place: Schema.optional(Text).annotate({
      description:
        "Place name from tools.places.list. Defaults to the Place selected for this Attempt.",
    }),
  }).annotate({
    description:
      'File under .outer/files/, <Folder>/ or temporary/, or an absolute path on the selected or named Place. Tool files can use {type: "file", path, mimeType, bytes} under .outer/files/tool-files/.',
  }),
  Schema.Struct({ value: Text }).annotate({
    description: "Key stored with store(key, value).",
  }),
  Schema.Struct({
    task: Text,
    file: Text,
  }).annotate({
    description:
      "Reuse already-sent file bytes from a Task in this tree without copying (task: sender Task id; file: sha256 or name from tools.tasks.read).",
  }),
]).annotate({ identifier: "MessageFile" })
export type MessageFile = Schema.Schema.Type<typeof MessageFileSchema>

function webAddressIssue(address: string): string | undefined {
  if (!URL.canParse(address))
    return "Expected a web address, such as https://example.com/page."
  const parsed = new URL(address)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    return "Expected an http or https web address."
  return parsed.username === "" && parsed.password === ""
    ? undefined
    : "A web address carries no user name or password."
}

export const MessageLinkSchema = Schema.Union([
  Schema.Struct({
    url: Text.check(Schema.makeFilter(webAddressIssue)),
    title: Schema.optional(Text).annotate({
      description: "Card title (defaults to page title or URL).",
    }),
  }).annotate({
    description:
      "Public http/https web page card with title and preview; opens in Outer's built-in browser pane on Desktop.",
  }),
  Schema.Struct({
    port: ServedPortRefSchema.fields.port.annotate({
      description: "Listening port in place.",
    }),
    title: Text,
    taskId: Schema.optional(Text).annotate({
      description: "Owner Task id (defaults to self).",
    }),
    placeId: Schema.optional(Text).annotate({
      description:
        "Place ID. Defaults to the port's Place or the Place selected for this Attempt.",
    }),
  }).annotate({
    description:
      "Open port card from a Task place (shows closed state when stopped).",
  }),
]).annotate({ identifier: "MessageLink" })
export type MessageLink = Schema.Schema.Type<typeof MessageLinkSchema>

export const MessageSentLinkSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("web"),
    url: Text,
    title: Schema.NullOr(Text),
    image: Schema.NullOr(StoredMessageFileSchema).annotate({
      description:
        "The page's preview image as stored with the message, read like a file the message carries; null when the page has none or it was not fetched.",
    }),
    icon: Schema.optional(StoredMessageFileSchema).annotate({
      description:
        "The site's icon as stored with the message, read like a file the message carries: the page's apple-touch-icon, else its icon, else /favicon.ico. Present only when the page names no preview image and one of them could be read.",
    }),
  }).annotate({
    description: "An ordinary web page a message links to.",
  }),
  Schema.Struct({
    kind: Schema.Literal("port"),
    port: ServedPortRefSchema,
    title: Text,
  }).annotate({
    description:
      "A port a Task opened in one of its places, which the reader resolves when it shows it.",
  }),
]).annotate({ identifier: "MessageSentLink" })
export type MessageSentLink = Schema.Schema.Type<typeof MessageSentLinkSchema>

export const MessageSendInputSchema = Schema.Struct({
  text: Text.annotate({
    description:
      "Message Markdown. Inline embeds in narrative order (blank lines around embeds; spaced names in <...>, e.g. ![Deck](<attachment:Q4 review.pptx>)): ![caption](attachment:<name or sha256>) for media/docs (PDF/Office), ![name](artifact:<name or sha256>) for diffs/artifacts, ![caption](link:<url, title, or port>), and :::compare[Title]\\n![Before — caption](attachment:...)\\n![After — caption](attachment:...)\\n:::. Renders as one Unified Card (unreferenced stay standalone). Do not repeat question/passOn.",
  }),
  to: Schema.optional(MessageDestinationSchema).annotate({
    description:
      'Target thread (defaults to active Task/channel thread; use channel instead for external channel). Child messages to a chat/conversation arrive as a turn for its Task, not directly to the person. taskId "$conversation" targets this person\'s Space conversation. Non-local targets require outward effect permission.',
  }),
  replyTo: Schema.optional(Text).annotate({
    description:
      "Id of sent message, turn, or channel message to quote/reply to.",
  }),
  files: Schema.optional(Schema.Array(MessageFileSchema)).annotate({
    description:
      'Files to attach. Artifacts: create <Folder>/.outer/artifacts/<name>/ (page.tsx default-exporting a @outer/artifact component, artifact.json title, offline data in files; see outer-docs artifacts ref) and attach {"path": "<Folder>/.outer/artifacts/<name>"}.',
  }),
  links: Schema.optional(
    Schema.Array(MessageLinkSchema).check(Schema.isMaxLength(10)),
  ).annotate({
    description:
      "Public URLs or open ports shown as cards that open in Outer's built-in browser pane on Desktop (or the person's browser elsewhere; plain channels inline title + address). Use links (or open_port + links for local servers) instead of tools.browser when asked to open a page or browser pane for the person.",
  }),
  question: Schema.optional(QuestionOrReferenceSchema).annotate({
    description:
      "Question for the person ({prompt, fields}) or {passOn} forwarding a child Task's requestTaskId. Routes via any parent Task; answer/no/skip/expiry returns as a turn. Renders natively in channel threads.",
  }),
  channel: Schema.optional(Schema.Union([Text, GatewayRecordSchema])).annotate({
    description:
      'Channel name (e.g. "linq", "telegram", "discord", "slack", "imessage") to send to the person\'s last-active chat there, or a channel options object; cannot combine with to.',
  }),
  wake: Schema.optional(Schema.Boolean).annotate({
    description:
      "With to naming another Task/conversation, wake that Task as a turn (default false: display only).",
  }),
  forward: Schema.optional(
    Schema.Struct({
      task: Text,
      message: Text,
    }),
  ).annotate({
    description:
      "Forward another Task's message received in a turn with its files (task: sender Task id; message: Message id from that turn).",
  }),
}).annotate({
  identifier: "MessageSendInput",
  description:
    "Send a message to a person. A Task's final text is its result and is never sent by itself: this is how a Task speaks.",
})
export type MessageSendInput = Schema.Schema.Type<typeof MessageSendInputSchema>

export const MessageSentFileSchema = Schema.Union([
  Schema.Struct({
    path: Text,
    ref: Schema.optional(Text),
    bytes: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }).annotate({
    description:
      "A file sent by its path in the Task's folder copy. With ref, the file's bytes were stored with the message: ref names the content object that records its name, media type, size and digest, so the file opens after the Task's copy is gone. Without ref, the copy was held inside the Task's place and only the path was recorded.",
  }),
  Schema.Struct({
    value: Text,
    ref: Text,
    bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    task: Text,
    file: Text,
    ref: Text,
    bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }).annotate({
    description:
      "A file another message of the Task's tree carried, by that Task's id and the file's sha256: ref names the content object that records its name, media type, size and digest.",
  }),
])
export type MessageSentFile = Schema.Schema.Type<typeof MessageSentFileSchema>

export const MessageSentSchema = Schema.Struct({
  taskId: Text,
  attemptId: Text,
  toolCallId: Text,
  destination: MessageDestinationSchema,
  replyTo: Schema.NullOr(Text),
  request: Schema.NullOr(Text),
  files: Schema.Array(MessageSentFileSchema),
}).annotate({
  identifier: "MessageSent",
  description:
    "One message a Task sent: the tool call that sent it, where it went, what it replies to, its files and the request it carries.",
})
export type MessageSent = Schema.Schema.Type<typeof MessageSentSchema>

export const MessageSentContentSchema = Schema.Struct({
  text: Text,
  channel: Schema.optional(GatewayRecordSchema),
  links: Schema.optional(Schema.Array(MessageSentLinkSchema)),
})
export type MessageSentContent = Schema.Schema.Type<
  typeof MessageSentContentSchema
>

export const MessageDeliveredSchema = Schema.Struct({
  taskId: Text,
  toolCallId: Text,
  channel: Text,
  thread: Text,
  platformMessageId: Text,
}).annotate({
  identifier: "MessageDelivered",
  description:
    "The channel's own id for a message a Task sent to it, recorded when the channel says it delivered it.",
})
export type MessageDelivered = Schema.Schema.Type<typeof MessageDeliveredSchema>

export const TASK_DELIVERY_KEY = "delivery" as const

export const TaskDeliverySenderSchema = Schema.Struct({
  id: Text,
  name: Schema.optional(Text),
}).annotate({
  identifier: "TaskDeliverySender",
  description:
    "Who sent the message, as the channel names them: their id there and their name.",
})

export const TaskDeliverySchema = Schema.Struct({
  channel: Text,
  event: Text,
  arrivalId: Text,
  thread: Text,
  sender: Schema.optional(TaskDeliverySenderSchema),
  chat: Schema.optional(Text).annotate({
    description:
      "The kind of chat it arrived in, as the channel names it, such as direct, group or channel.",
  }),
  messageId: Schema.optional(Text).annotate({
    description:
      "The message's own id in the channel, the id a reaction or reply there names.",
  }),
}).annotate({
  identifier: "TaskDelivery",
  description:
    "The delivery a Task came from, recorded in its origin: the plugin that delivered it, its event, the arrival and the thread (the chat) it arrived in, with who sent it, the kind of chat and the message's id in the channel when the channel says. A declared outward effect's $delivery. target names one of these fields.",
})
export type TaskDelivery = Schema.Schema.Type<typeof TaskDeliverySchema>

export const RequestLocationInputSchema = Schema.Struct({
  prompt: Text.annotate({
    description: "Why the person is being asked to share a one-time location.",
  }),
  channel: Schema.optional(MessageDestinationSchema).annotate({
    description: "Where to ask; this Task's own thread when omitted.",
  }),
}).annotate({ identifier: "RequestLocationInput" })

export const DraftConfigInputSchema = Schema.Struct({
  ...ConfigDraftFields,
  more: Schema.optional(
    Schema.Array(ConfigDraftSchema).check(
      Schema.isMaxLength(CONFIG_DRAFT_GROUP_MOST - 1),
    ),
  ).annotate({
    description:
      "Further drafts sent with this one as one card the person pages through, such as each change that sets up a Space.",
  }),
  channel: Schema.optional(MessageDestinationSchema).annotate({
    description: "Where to send the form; this Task's own thread when omitted.",
  }),
}).annotate({ identifier: "DraftConfigInput" })
export type DraftConfigInput = typeof DraftConfigInputSchema.Type

export const MessageReactionActionSchema = Schema.Literals(["add", "remove"])

export const MessageReactInputSchema = Schema.Struct({
  channel: Schema.optional(
    Schema.Union([Text, MessageDestinationSchema]),
  ).annotate({
    description:
      "The thread, such as another Task's thread or the conversation, or external channel thread, or a channel's name, such as \"linq\", for the person's own chat on it. Omit for this Task's own thread; any other place needs it in this Task's outward effects.",
  }),
  messageId: Schema.optional(Text).annotate({
    description:
      "The message: the Message id shown with a person's message (tools.tasks.read lists earlier ones), a sent message's id, or in a channel thread the Channel message id shown with it. Omit in a conversation to react to the person's latest message.",
  }),
  emoji: Text,
  action: MessageReactionActionSchema,
}).annotate({ identifier: "MessageReactInput" })

export const MessageReactedSchema = Schema.Struct({
  taskId: Text,
  attemptId: Text,
  toolCallId: Text,
  destination: MessageDestinationSchema,
  messageId: Text,
  emoji: Text,
  action: MessageReactionActionSchema,
}).annotate({ identifier: "MessageReacted" })
export type MessageReacted = Schema.Schema.Type<typeof MessageReactedSchema>

export const ConversationReactionTargetSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("images") }),
  Schema.Struct({ kind: Schema.Literal("attachment"), attachmentId: Text }),
]).annotate({
  description:
    "The part of a message a reaction is on: its images, or one attached file. Without a target the reaction is on the message's text.",
})
export type ConversationReactionTarget =
  typeof ConversationReactionTargetSchema.Type

const conversationReactionFields = {
  requestId: Text,
  messageId: Text,
  emoji: Text.check(Schema.isMaxLength(32)),
  action: MessageReactionActionSchema,
}

export const ConversationReactionInputSchema = Schema.Struct({
  ...conversationReactionFields,
  target: Schema.optional(ConversationReactionTargetSchema),
}).annotate({ identifier: "ConversationReactionInput" })

const personMessageReactedFields = {
  ...conversationReactionFields,
  taskId: Text,
  destination: Schema.Struct({
    kind: Schema.Literal("conversation"),
    taskId: Text,
  }),
}

export const PersonMessageReactedSchema = Schema.Struct(
  personMessageReactedFields,
)

export const PersonMessagePartReactedSchema = Schema.Struct({
  ...personMessageReactedFields,
  target: ConversationReactionTargetSchema,
})
export type PersonMessagePartReacted =
  typeof PersonMessagePartReactedSchema.Type

export const ConversationMessageReactedSchema = Schema.Union([
  MessageReactedSchema,
  PersonMessageReactedSchema,
])
export type ConversationMessageReacted =
  typeof ConversationMessageReactedSchema.Type
