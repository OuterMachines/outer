import type { GatewayRecord } from "@outer/gate/contracts/common"
import {
  type Question,
  type QuestionFileValue,
  QuestionFileValueSchema,
  questionFileFieldIds,
} from "@outer/gate/contracts/question"
import { Effect, Option, Schema } from "effect"
import type { PairedUploadServiceApi } from "#outer/apps/paired-upload-service"
import type { MessageFileStoreApi } from "#outer/conversation/message-file-store"
import {
  type MessageFile,
  messageFileNameIn,
  messageFilePath,
} from "#outer/conversation/turn-attachments"

const decodeValues = Schema.decodeUnknownOption(
  Schema.Struct({ values: Schema.Record(Schema.String, Schema.Unknown) }),
)
const decodeFiles = Schema.decodeUnknownOption(
  Schema.Array(QuestionFileValueSchema),
)

type ClaimedFileAnswer =
  | { readonly kind: "claimed"; readonly response: GatewayRecord }
  | { readonly kind: "refused"; readonly message: string }

const NOT_UPLOADED =
  "file_not_uploaded: a file field is answered with the completed uploads of the answering person to the question's Space, named by upload; nothing was answered."

export function claimAnsweredFiles(input: {
  readonly question: Question
  readonly response: GatewayRecord
  readonly personId: string
  readonly spaceId: string
  readonly held: ReadonlyArray<Pick<MessageFile, "name" | "sha256">>
  readonly uploads: Option.Option<Pick<PairedUploadServiceApi, "attachedFile">>
  readonly store: Option.Option<Pick<MessageFileStoreApi, "has">>
}): Effect.Effect<ClaimedFileAnswer> {
  return Effect.gen(function* () {
    const answer = decodeValues(input.response)
    const fields = questionFileFieldIds(input.question)
    if (Option.isNone(answer) || fields.length === 0)
      return { kind: "claimed", response: input.response } as const
    const refused = { kind: "refused", message: NOT_UPLOADED } as const
    const taken = [...input.held]
    const values = new Map(Object.entries(answer.value.values))
    for (const id of fields) {
      if (values.get(id) === undefined) continue
      const files = decodeFiles(values.get(id))
      if (Option.isNone(files)) return refused
      const claimed: Array<QuestionFileValue> = []
      for (const file of files.value) {
        if (
          file.uploadId === undefined ||
          Option.isNone(input.uploads) ||
          Option.isNone(input.store)
        )
          return refused
        const waiting = yield* input.uploads.value
          .attachedFile({
            uploadId: file.uploadId,
            personId: input.personId,
            spaceId: input.spaceId,
            contentSha256: file.sha256,
          })
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(waiting)) return refused
        if (
          !(yield* input.store.value.has({
            sha256: file.sha256,
            sizeBytes: waiting.value.sizeBytes,
          }))
        )
          return refused
        const name = messageFileNameIn({
          taken,
          fileName: waiting.value.fileName,
          sha256: file.sha256,
        })
        taken.push({ name, sha256: file.sha256 })
        claimed.push({
          name,
          mediaType: waiting.value.mediaType,
          sizeBytes: waiting.value.sizeBytes,
          sha256: file.sha256,
          uploadId: file.uploadId,
          path: messageFilePath({ name }),
        })
      }
      values.set(id, claimed)
    }
    return {
      kind: "claimed",
      response: { ...input.response, values: Object.fromEntries(values) },
    } as const
  })
}
