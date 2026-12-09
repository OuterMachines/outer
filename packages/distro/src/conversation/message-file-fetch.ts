import { Effect, Option } from "effect"
import type { MessageFileCarrier } from "#outer/conversation/message-file-read"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import type { MessageFile } from "#outer/conversation/turn-attachments"
import { FleetBlobPeerClient } from "#outer/fleet/blob-peer-client"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

export function messageFileHere(input: {
  readonly personId: string
  readonly file: MessageFile
  readonly carrier: MessageFileCarrier | null
}) {
  return Effect.gen(function* () {
    const store = yield* MessageFileStore
    if (yield* store.has(input.file)) return true
    const carrier = input.carrier
    if (carrier === null) return false
    const blobs = yield* Effect.serviceOption(FleetBlobPeerClient)
    const computers = yield* Effect.serviceOption(LocalComputerIdentity)
    if (Option.isNone(blobs) || Option.isNone(computers)) return false
    if ((yield* computers.value.current()).computerId === carrier.computerId)
      return false
    const fetched = yield* blobs.value
      .fetchMessageFiles({
        personId: input.personId,
        peerComputerId: carrier.computerId,
        entryId: carrier.entryId,
        files: [{ sha256: input.file.sha256 }],
      })
      .pipe(
        Effect.tapError((cause) =>
          Effect.logInfo(
            "A message's file is not on this computer and the computer that sent it could not hand it over.",
            {
              sha256: input.file.sha256,
              peer: carrier.computerId,
              cause: cause.message,
            },
          ),
        ),
        Effect.option,
      )
    return (
      Option.exists(fetched, (files) =>
        files.some(
          (served) =>
            served.sha256 === input.file.sha256 &&
            served.sizeBytes === input.file.sizeBytes,
        ),
      ) && (yield* store.has(input.file))
    )
  })
}
