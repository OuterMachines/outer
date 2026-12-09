import type { TaskTriggerEvent } from "@outer/gate/contracts/task-trigger"
import {
  extractTriggerPayloadPath,
  TriggerDeliveredFileSchema,
} from "@outer/services/trigger"
import { Effect, Option, Schema } from "effect"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import type { MessageFile } from "#outer/conversation/turn-attachments"
import { loadedPluginCopies } from "#outer/plugins/loaded-plugins-service"

const decodeDeliveredFiles = Schema.decodeUnknownOption(
  Schema.Array(TriggerDeliveredFileSchema),
)

export function deliveredFilesOf(event: TaskTriggerEvent) {
  return Effect.gen(function* () {
    const none: ReadonlyArray<MessageFile> = []
    if (event.kind !== "source") return none
    const path = (yield* loadedPluginCopies)
      .flatMap(
        (plugin) =>
          plugin.artifact.contributions.contributes.triggerSurface?.contribution
            .sources ?? [],
      )
      .find(
        (source) =>
          source.bundle === event.bundle && source.event === event.event,
      )?.files?.path
    if (path === undefined) return none
    const found = extractTriggerPayloadPath(event.payload, path)
    const listed = decodeDeliveredFiles(found.values[0])
    if (Option.isNone(listed)) return none
    const store = yield* Effect.serviceOption(MessageFileStore)
    if (Option.isNone(store)) return none
    const held = yield* Effect.filter(listed.value, (file) =>
      store.value.has(file),
    )
    if (held.length < listed.value.length)
      yield* Effect.logWarning(
        "A channel message's files are not all on this computer, so the Task it reaches is handed only those that are.",
        {
          code: "channel_message_files_missing",
          arrivalId: event.arrivalId,
          missing: listed.value.length - held.length,
        },
      )
    return held.map(
      (file): MessageFile => ({
        name: file.name,
        mediaType: file.mediaType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
      }),
    )
  })
}
