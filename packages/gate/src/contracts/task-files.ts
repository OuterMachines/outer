import { Schema } from "effect"

export const TASK_FILE_IMAGE_PART = "TaskFileImagePart"
export const TaskFileImagePartSchema = Schema.Struct({
  type: Schema.Literal("image"),
  data: Schema.String,
  mimeType: Schema.String,
}).annotate({ identifier: TASK_FILE_IMAGE_PART })

export const StoredToolFileSchema = Schema.Struct({
  type: Schema.Literal("file"),
  path: Schema.NonEmptyString,
  mimeType: Schema.NonEmptyString,
  bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})

export const StoredMessageFileSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  mediaType: Schema.NonEmptyString,
  sizeBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  sha256: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
})
export type StoredMessageFile = Schema.Schema.Type<
  typeof StoredMessageFileSchema
>

export const ForwardedFromSchema = Schema.Struct({
  taskId: Schema.NonEmptyString,
  turnId: Schema.NonEmptyString,
  sentAt: Schema.NonEmptyString,
})

export const ForwardedMessageSchema = Schema.Struct({
  from: ForwardedFromSchema,
  text: Schema.NonEmptyString,
})
export type ForwardedMessage = Schema.Schema.Type<typeof ForwardedMessageSchema>

export const ForwardedTurnSchema = Schema.Struct({
  from: ForwardedFromSchema,
  text: Schema.NonEmptyString,
  files: Schema.Array(StoredMessageFileSchema),
})

export const MESSAGE_FILE_READ_WHOLE_MAXIMUM_BYTES = 64 * 1024 * 1024

export const TaskMessageFileContentSchema = Schema.Struct({
  ...StoredMessageFileSchema.fields,
  dataBase64: Schema.String,
}).annotate({
  identifier: "TaskMessageFileContent",
  description:
    "A file on one of a Task's messages, with its stored bytes in base64.",
})
export type TaskMessageFileContent = Schema.Schema.Type<
  typeof TaskMessageFileContentSchema
>

export const MESSAGE_DIFF_FILE_MAXIMUM_BYTES = 1024 * 1024

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const MessageDiffFileSchema = Schema.Struct({
  path: Schema.NonEmptyString,
  previousPath: Schema.optional(Schema.NonEmptyString),
  change: Schema.Literals(["added", "deleted", "modified", "renamed"]),
  binary: Schema.Boolean,
  additions: count,
  deletions: count,
  lines: count,
  sizeBytes: count,
})
export type MessageDiffFile = Schema.Schema.Type<typeof MessageDiffFileSchema>

export const TaskMessageFileDiffSchema = Schema.Struct({
  files: Schema.Array(MessageDiffFileSchema),
}).annotate({
  identifier: "TaskMessageFileDiff",
  description:
    "The files a diff on one of a Task's messages changes, in the diff's order, each with its counts and without its changes.",
})
export type TaskMessageFileDiff = Schema.Schema.Type<
  typeof TaskMessageFileDiffSchema
>

export const TaskMessageFileDiffPartSchema = Schema.Struct({
  index: count,
  text: Schema.String,
}).annotate({
  identifier: "TaskMessageFileDiffPart",
  description:
    "One file's changes from a diff on one of a Task's messages, as the diff's own text for that file.",
})
export type TaskMessageFileDiffPart = Schema.Schema.Type<
  typeof TaskMessageFileDiffPartSchema
>

export const TaskFileHandoffSchema = Schema.Array(
  Schema.Struct({
    taskKey: Schema.NonEmptyString,
    files: Schema.Array(StoredMessageFileSchema),
  }),
)
export type TaskFileHandoff = Schema.Schema.Type<typeof TaskFileHandoffSchema>

export const MESSAGE_FILE_PLAYBACK_ROUTE_PREFIX =
  "/gateway/v1/message-file-playback/" as const

const messageFilePlaybackPathPattern =
  /^\/gateway\/v1\/message-file-playback\/([A-Za-z0-9_-]{43})$/u

export const messageFilePlaybackPath = (ticket: string) =>
  `${MESSAGE_FILE_PLAYBACK_ROUTE_PREFIX}${ticket}`

export const messageFilePlaybackTicket = (pathname: string) =>
  messageFilePlaybackPathPattern.exec(pathname)?.[1]

const positivePixelCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

export const TaskMessageFilePlaybackSchema = Schema.Struct({
  path: Schema.String.check(Schema.isPattern(messageFilePlaybackPathPattern)),
  expiresAt: Schema.String,
  width: Schema.optional(positivePixelCount),
  height: Schema.optional(positivePixelCount),
}).annotate({
  identifier: "TaskMessageFilePlayback",
  description:
    "A short-lived address on this Gateway that serves one file on a Task's message to a media element, with byte ranges, optional intrinsic image dimensions, and no bearer.",
})
export type TaskMessageFilePlayback = Schema.Schema.Type<
  typeof TaskMessageFilePlaybackSchema
>
