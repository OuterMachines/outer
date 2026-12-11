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
        "The place to send it from, as the places tool names it; when omitted, the place where this Task last changed files is read first.",
    }),
  }).annotate({
    description:
      'A file of the Task, by its path relative to your Task folder: a file made for the person under .outer/files/, a deliverable at <Folder name>/<path>, or a file a command wrote in temporary/, which is read from your place in use or the one place names; with no checkout, or by the full path you see there. A file a tool returned, such as a screenshot, may be passed as the tool gave it, {type: "file", path, mimeType, bytes}, with its absolute path under .outer/files/tool-files/. Its bytes are stored with the message.',
  }),
  Schema.Struct({ value: Text }).annotate({
    description: "A value the Task stored with store(key, value), by its key.",
  }),
  Schema.Struct({
    task: Text.annotate({
      description:
        "The id of a Task in your tree, or one started from it in another Space, whose message carries it.",
    }),
    file: Text.annotate({
      description:
        "The file's sha256, or its name, as read_task or a settled Task's result lists it.",
    }),
  }).annotate({
    description:
      "A file already sent on a message of a Task in your tree, or of one started from it in another Space, such as a screenshot a Task you created sent in its own thread. Its stored bytes are attached as they are, with nothing copied.",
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
    url: Text.check(Schema.makeFilter(webAddressIssue)).annotate({
      description: "An ordinary http or https web address.",
    }),
    title: Schema.optional(Text).annotate({
      description:
        "What the card is titled; the page's own title or the address when omitted.",
    }),
  }).annotate({
    description:
      "A web page anyone can open, such as a site or an article. The person sees a card with the title, the address, an Open button and the page's preview image when it has one.",
  }),
  Schema.Struct({
    port: ServedPortRefSchema.fields.port.annotate({
      description: "The port the server listens on in its place.",
    }),
    title: Text.annotate({ description: "What the card is titled." }),
    taskId: Schema.optional(Text).annotate({
      description:
        "The Task that opened the port and runs the server: this Task when omitted.",
    }),
    placeId: Schema.optional(Text).annotate({
      description:
        "The place the server runs in: when omitted, the one place that Task has this port open in, or else its place in use.",
    }),
  }).annotate({
    description:
      "A port a Task opened in one of its places. A web page opens from the card; any other port shows a host and port the person copies into their own tool. The card says when the port has closed.",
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
      "What the person reads. When a message combines prose with files or links you attach, you may place an attached image, video, audio or document (PDF, DOCX, PPTX, XLSX, etc.) inline in narrative order with ![caption](attachment:<filename or sha256>), a diff or artifact strip with ![name](artifact:<filename or sha256>), a web or port link card from links with ![caption](link:<url, title or port>), or a before/after pair in :::compare[Title]\\n![Before — caption](attachment:...)\\n![After — caption](attachment:...)\\n:::. Wrap filenames with spaces in angle brackets, e.g. ![Q4 Deck](<attachment:Autumn product review.pptx>). Embedded files and links render inside one Unified Card in the app and deliver in order with their captions on external channels; unreferenced files and links stay standalone cards. When question is set on the same message, it docks at the bottom of the card, so do not repeat the question in text.",
  }),
  to: Schema.optional(MessageDestinationSchema).annotate({
    description:
      "Where it goes: this Task's own thread when omitted, or the channel thread it came from in a channel conversation. To reach the person on a channel, name the channel in channel instead. The person hears only from the Task they talk to (the conversation's agent, or a chat's own Task): from any other Task, a message to a chat or the conversation goes to that Task as a turn instead, which decides what the person reads, and stays in your own thread. taskId \"$conversation\" names the Space's conversation for the person this Task runs as. Any other thread, conversation or channel needs that place in this Task's outward effects, which it gets from its creator or a Task above it unless its creator narrowed them.",
  }),
  replyTo: Schema.optional(Text).annotate({
    description:
      "The message this one replies to: a sent message's id, a person's turn id, or the channel's own message id. In an in-app thread your message shows with a quote of that one above it.",
  }),
  files: Schema.optional(Schema.Array(MessageFileSchema)).annotate({
    description:
      'Files to attach. To show the person something to look at or use, make an artifact: a folder <Folder>/.outer/artifacts/<name>/ with page.tsx, a React component built from @outer/artifact\'s kit as its default export, and artifact.json naming its title, attached as {"path": "<Folder>/.outer/artifacts/<name>"}; the person opens it from your message on any device. It has no network, so its data goes in its files. The outer-docs skill\'s artifacts reference lists the kit.',
  }),
  links: Schema.optional(
    Schema.Array(MessageLinkSchema).check(Schema.isMaxLength(10)),
  ).annotate({
    description:
      "Web pages and ports the person opens from the message, each shown as a card; a channel that cannot show cards gets each one's title and address in the text.",
  }),
  question: Schema.optional(QuestionOrReferenceSchema).annotate({
    description:
      "A question for the person, sent with this message: one prompt and one or more fields (choice, text, secret, file). With a Task above you it goes to that Task instead, which answers it or passes it on, and the person sees it only if it reaches them. The answer, a no, a skip or an expiry comes back to you as a turn with one value per field, and you act on it. passOn takes a question or card a Task below you asked, by its request Task's id, unchanged: with a Task above you it goes up to that Task, and with none this message shows it to the person. Its answer goes straight to the Task that asked. In a channel thread the channel's own answer controls show it.",
  }),
  channel: Schema.optional(Schema.Union([Text, GatewayRecordSchema])).annotate({
    description:
      'A channel\'s name, such as "linq", "telegram", "discord", "slack" or "imessage", sends the message to the person\'s own chat on that channel, the one they last wrote from; without it the message goes where to says. It is not taken with to. An object instead carries options the destination\'s channel understands.',
  }),
  wake: Schema.optional(Schema.Boolean).annotate({
    description:
      "With to naming another Task's thread or a conversation, also wake that Task: it gets your message as a turn from you and acts on it. Off by default, when the message only shows in that thread.",
  }),
  forward: Schema.optional(
    Schema.Struct({
      task: Text.annotate({ description: "The Task that wrote it." }),
      message: Text.annotate({
        description:
          "Its Message id, as the turn that gave it to you names it.",
      }),
    }),
  ).annotate({
    description:
      "A message another Task wrote for the person that came to you as a turn: it is sent as written, quoted under your text and marked as forwarded from that Task, which the person opens from the mark (in a chat, the mark names it), with the message's files.",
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
      "The message: the Message id shown with a person's message (read_task lists earlier ones), a sent message's id, or in a channel thread the Channel message id shown with it. Omit in a conversation to react to the person's latest message.",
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
