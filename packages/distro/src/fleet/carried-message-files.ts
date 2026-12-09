import type { TaskAsk } from "@outer/gate/contracts/journal-command-kinds"
import { Effect } from "effect"
import { FleetBlobPeerClient } from "#outer/fleet/blob-peer-client"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import type { MessageFile } from "#outer/conversation/turn-attachments"

export function filesOfAsk(ask: TaskAsk): ReadonlyArray<MessageFile> {
  if (ask.kind !== "graph") return []
  return [
    ...(ask.fileHandoff ?? []).flatMap((handoff) => handoff.files),
    ...(ask.forwarded ?? []).flatMap((each) =>
      each.turns.flatMap((turn) => turn.files),
    ),
  ]
}

export function carriedMessageFilesHere(
  files: ReadonlyArray<MessageFile>,
  input: Pick<JournalCommandReceiveInput, "sourceComputer" | "sourceEntry"> & {
    readonly personId?: string
  },
) {
  return Effect.gen(function* () {
    if (files.length === 0) return yield* Effect.void
    const store = yield* MessageFileStore
    const missing = yield* Effect.filter(files, (file) =>
      store.has(file).pipe(Effect.map((held) => !held)),
    )
    if (missing.length === 0) return yield* Effect.void
    const fetched = yield* (yield* FleetBlobPeerClient).fetchMessageFiles({
      personId: input.personId,
      peerComputerId: input.sourceComputer.computerId,
      entryId: input.sourceEntry.entryId,
      files: missing.map((file) => ({ sha256: file.sha256 })),
    })
    for (const file of missing)
      if (
        !fetched.some(
          (served) =>
            served.sha256 === file.sha256 &&
            served.sizeBytes === file.sizeBytes,
        )
      )
        return yield* new JournalCommandRelayError({
          message: `The file ${file.name} has not arrived; this waits for its exact bytes.`,
        })
    return yield* Effect.void
  })
}
