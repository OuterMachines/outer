import type { TaskRecord } from "@outer/gate/contracts/task"
import { Effect, Option, Schema } from "effect"
import type { ConversationReaderApi } from "#outer/conversation/conversation-reader"
import {
  type MessageFile,
  MessageFileSchema,
  messageFilesNamedApart,
} from "#outer/conversation/turn-attachments"

export const TASK_HANDED_FILES_KEY = "files" as const

const decodeHandedFiles = Schema.decodeUnknownOption(
  Schema.Array(MessageFileSchema),
)

export function handedFilesOf(
  task: Pick<TaskRecord, "origin">,
): ReadonlyArray<MessageFile> {
  return Option.getOrElse(
    decodeHandedFiles(task.origin.metadata?.[TASK_HANDED_FILES_KEY]),
    () => [],
  )
}

function plain(file: MessageFile): MessageFile {
  return {
    name: file.name,
    mediaType: file.mediaType,
    sizeBytes: file.sizeBytes,
    sha256: file.sha256,
  }
}

function turnFilesOf(input: {
  readonly conversations: Pick<ConversationReaderApi, "attachedFiles">
  readonly taskId: string
}) {
  return input.conversations.attachedFiles({ taskId: input.taskId }).pipe(
    Effect.map((attached) => attached.map(plain)),
    Effect.catchIf(
      (cause) => cause.code === "place_missing",
      () => Effect.succeed([]),
    ),
  )
}

export function taskMessageFiles(input: {
  readonly conversations: Pick<ConversationReaderApi, "attachedFiles">
  readonly task: Pick<TaskRecord, "taskId" | "origin">
}) {
  return turnFilesOf({
    conversations: input.conversations,
    taskId: input.task.taskId,
  }).pipe(
    Effect.map((own) =>
      messageFilesNamedApart([...handedFilesOf(input.task), ...own]),
    ),
  )
}

export function filesHandedOnBy(input: {
  readonly conversations: Pick<ConversationReaderApi, "latestTurn">
  readonly task: Pick<TaskRecord, "taskId" | "origin">
}) {
  return input.conversations
    .latestTurn({
      taskId: input.task.taskId,
      matching: (item) =>
        item.attached.length > 0 ||
        (item.turn !== null && item.turn.origin.kind !== "system"),
    })
    .pipe(
      Effect.map((latest) =>
        latest === undefined
          ? handedFilesOf(input.task)
          : latest.attached.map(plain),
      ),
      Effect.catchIf(
        (cause) => cause.code === "place_missing",
        () => Effect.succeed(handedFilesOf(input.task)),
      ),
    )
}
