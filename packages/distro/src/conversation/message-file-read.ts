import { Effect, Option } from "effect"
import {
  ConversationReader,
  type ConversationItem,
} from "#outer/conversation/conversation-reader"
import type { MessageFile } from "#outer/conversation/turn-attachments"
import { handedFilesOf } from "#outer/conversation/task-message-files"
import type { TaskRecord } from "@outer/gate/contracts/task"
import type { JournalHistoryReader } from "#outer/journal/read"

export type MessageFileCarrier = {
  readonly entryId: string
  readonly computerId: string
}

type NamedMessageFile = {
  readonly taskId: string
  readonly file: MessageFile
  readonly carrier: MessageFileCarrier
}

type TaskNamedMessageFile = {
  readonly file: MessageFile
  readonly carrier: MessageFileCarrier | null
}

function linkImagesOf(item: ConversationItem): ReadonlyArray<MessageFile> {
  return item.kind === "message"
    ? (item.content?.links ?? []).flatMap((link) =>
        link.kind === "web"
          ? [
              ...(link.image === null ? [] : [link.image]),
              ...(link.icon === undefined ? [] : [link.icon]),
            ]
          : [],
      )
    : []
}

function filesOf(item: ConversationItem): ReadonlyArray<MessageFile> {
  return item.kind === "turn"
    ? item.attached
    : item.kind === "message"
      ? [...item.files, ...linkImagesOf(item)]
      : []
}

function carrierOf(item: ConversationItem): MessageFileCarrier | null {
  return item.kind === "turn" || item.kind === "message"
    ? {
        entryId: item.entry.entryId,
        computerId: item.entry.writtenBy.computer.computerId,
      }
    : null
}

function plainFile(file: MessageFile): MessageFile {
  return {
    name: file.name,
    mediaType: file.mediaType,
    sizeBytes: file.sizeBytes,
    sha256: file.sha256,
  }
}

export function messageFileNamedByEntry(input: {
  readonly reader: JournalHistoryReader
  readonly entryId: string
  readonly sha256: string
}) {
  return Effect.gen(function* () {
    const item = yield* (yield* ConversationReader).entry({
      reader: input.reader,
      entryId: input.entryId,
    })
    if (item === null || (item.kind !== "turn" && item.kind !== "message"))
      return Option.none<NamedMessageFile>()
    const named = filesOf(item).find((file) => file.sha256 === input.sha256)
    return named === undefined
      ? Option.none<NamedMessageFile>()
      : Option.some({
          taskId: item.value.taskId,
          file: plainFile(named),
          carrier: {
            entryId: item.entry.entryId,
            computerId: item.entry.writtenBy.computer.computerId,
          },
        })
  })
}

export function taskMessageFileNamed(input: {
  readonly reader: JournalHistoryReader
  readonly task: Pick<TaskRecord, "taskId" | "origin">
  readonly sha256: string
}) {
  return Effect.gen(function* () {
    const items = yield* (yield* ConversationReader)
      .taskConversation({ taskId: input.task.taskId, reader: input.reader })
      .pipe(
        Effect.catchIf(
          (cause) => cause.code === "place_missing",
          () => Effect.succeed([]),
        ),
      )
    for (const item of items) {
      const named = filesOf(item).find((file) => file.sha256 === input.sha256)
      if (named !== undefined)
        return Option.some({
          file: plainFile(named),
          carrier: carrierOf(item),
        })
    }
    const handed = handedFilesOf(input.task).find(
      (file) => file.sha256 === input.sha256,
    )
    return handed === undefined
      ? Option.none<TaskNamedMessageFile>()
      : Option.some<TaskNamedMessageFile>({
          file: plainFile(handed),
          carrier: null,
        })
  })
}
