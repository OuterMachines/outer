import { Buffer } from "node:buffer"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { TranscriptionService } from "@outer/gate"
import type { RuntimeRpcChannelsInboundSubmitParams } from "@outer/gate/contracts/runtime-rpc"
import {
  TRIGGER_DELIVERED_FILES_MAX,
  TRIGGER_DELIVERED_TRANSCRIPT_MAX_LENGTH,
  TRIGGER_DELIVERED_UNTRANSCRIBED_MAX_LENGTH,
  type TriggerDeliveredFile,
  TriggerDeliveredFileSchema,
  extractTriggerPayloadPath,
} from "@outer/services/trigger"
import {
  Cause,
  Effect,
  FileSystem,
  Option,
  Path,
  Ref,
  Schema,
  type Types,
} from "effect"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import { mediaTypeOfFileName } from "#outer/conversation/turn-attachments"
import { mediaTypeOfTracks } from "#outer/conversation/media-tracks"
import { MESSAGE_FILE_READ_WHOLE_MAXIMUM_BYTES } from "@outer/gate/contracts/task-files"
import {
  outerRuntimeRoots,
  pluginStoragePaths,
} from "#outer/runtime/services/plugin-runtime/runtime-paths"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { outerIngressArrivals } from "#outer/database/ingress-arrival-schema"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"

type ChannelAttachment = NonNullable<
  RuntimeRpcChannelsInboundSubmitParams["message"]["attachments"]
>[number]

const FILE_NAME_REFUSED = /[\u0000-\u001f\u007f/\\:*?"<>|]+/gu
const MEDIA_TYPE =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/u

function fileNameOf(attachment: ChannelAttachment, base: string) {
  const named = (attachment.fileName ?? base)
    .replace(FILE_NAME_REFUSED, "-")
    .trim()
    .slice(0, 160)
  return named.replace(/^[.-]+/u, "").length > 0 ? named : "file"
}

function mediaTypeOf(attachment: ChannelAttachment, name: string) {
  const given = (attachment.contentType ?? "")
    .split(";")[0]
    ?.trim()
    .toLowerCase()
  return given !== undefined && MEDIA_TYPE.test(given)
    ? given
    : mediaTypeOfFileName(name)
}

function isAudio(attachment: ChannelAttachment, mediaType: string) {
  return attachment.kind === "audio" || mediaType.startsWith("audio/")
}

function shortened(text: string, limit: number) {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`
}

function insideFolder(folder: string, file: string, separator: string) {
  return file.startsWith(
    folder.endsWith(separator) ? folder : folder + separator,
  )
}

function transcribed(input: {
  readonly personId: string
  readonly name: string
  readonly mediaType: string
  readonly bytes: Uint8Array
  readonly room: number
}) {
  return Effect.gen(function* () {
    const transcription = yield* Effect.serviceOption(TranscriptionService)
    if (Option.isNone(transcription))
      return {
        untranscribed:
          "This computer has no transcription service to turn it into words.",
      }
    return yield* transcription.value
      .transcribe({
        personId: input.personId,
        inferSelectedDictationService: true,
        dataBase64: Buffer.from(input.bytes).toString("base64"),
        mimeType: input.mediaType,
        filename: input.name,
      })
      .pipe(
        Effect.map((result) => {
          const text = result.text.trim()
          return text.length > 0
            ? {
                transcript: shortened(text, input.room),
              }
            : { untranscribed: "Its transcription heard no words." }
        }),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.succeed({
                untranscribed: shortened(
                  messageFromUnknown(Cause.squash(cause)),
                  TRIGGER_DELIVERED_UNTRANSCRIBED_MAX_LENGTH,
                ),
              }),
        ),
      )
  })
}

function keptFile(input: {
  readonly personId: string
  readonly folder: string
  readonly attachment: ChannelAttachment
  readonly path: string
  readonly room: Ref.Ref<number>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const store = yield* MessageFileStore
    const real = yield* fileSystem.realPath(input.path)
    if (!insideFolder(input.folder, real, paths.sep))
      return yield* Effect.fail(
        new Error(
          "an app hands Outer only a file inside its own data folder, so this one was not kept",
        ),
      )
    const info = yield* fileSystem.stat(real)
    if (info.type !== "File")
      return yield* Effect.fail(new Error("it is not a file"))
    if (Number(info.size) > MESSAGE_FILE_READ_WHOLE_MAXIMUM_BYTES)
      return yield* Effect.fail(
        new Error(
          `it is larger than the ${String(MESSAGE_FILE_READ_WHOLE_MAXIMUM_BYTES)} bytes a message's file may be`,
        ),
      )
    const bytes = yield* fileSystem.readFile(real)
    const name = fileNameOf(input.attachment, paths.basename(real))
    const mediaType = mediaTypeOfTracks({
      mediaType: mediaTypeOf(input.attachment, name),
      head: bytes,
    })
    const stored = yield* store.put({ mediaType, bytes })
    const file: Types.Mutable<TriggerDeliveredFile> = {
      name,
      mediaType,
      sizeBytes: stored.sizeBytes,
      sha256: stored.sha256,
    }
    const placeholder = input.attachment.placeholder?.trim()
    if (placeholder !== undefined && placeholder.length > 0)
      file.placeholder = placeholder.slice(0, 512)
    if (isAudio(input.attachment, mediaType)) {
      const heard = yield* transcribed({
        personId: input.personId,
        name,
        mediaType,
        bytes,
        room: Math.max(1, yield* Ref.get(input.room)),
      })
      yield* Ref.update(
        input.room,
        (left) =>
          left - ("transcript" in heard ? (heard.transcript?.length ?? 0) : 0),
      )
      Object.assign(file, heard)
    }
    return file
  })
}

function namesOf(attachments: ReadonlyArray<ChannelAttachment>) {
  return attachments.map((attachment, index) =>
    fileNameOf(attachment, `file ${index + 1}`),
  )
}

function encodedBytes(files: ReadonlyArray<TriggerDeliveredFile>) {
  return Buffer.byteLength(JSON.stringify(encodeDeliveredFiles(files)))
}

function fittingFiles(
  files: ReadonlyArray<TriggerDeliveredFile>,
  roomBytes: number,
) {
  let fitting = files.length
  while (fitting > 0 && encodedBytes(files.slice(0, fitting)) > roomBytes)
    fitting -= 1
  return files.slice(0, fitting)
}

export function keepChannelMessageFiles(input: {
  readonly personId: string
  readonly pluginId: string
  readonly messageId: string
  readonly attachments: ReadonlyArray<ChannelAttachment>
  readonly roomBytes: number
}) {
  return Effect.gen(function* () {
    const withFiles = input.attachments.flatMap((attachment) =>
      attachment.path === undefined
        ? []
        : [{ attachment, path: attachment.path }],
    )
    const withPaths = withFiles.slice(0, TRIGGER_DELIVERED_FILES_MAX)
    const overCount = withFiles
      .slice(TRIGGER_DELIVERED_FILES_MAX)
      .map(({ attachment }) => attachment)
    if (overCount.length > 0)
      yield* Effect.logWarning(
        `A channel message carried more than the ${TRIGGER_DELIVERED_FILES_MAX} files one message keeps, so these were not kept.`,
        {
          code: "channel_message_files_over_limit",
          messageId: input.messageId,
          notKept: namesOf(overCount),
        },
      )
    const none: ReadonlyArray<TriggerDeliveredFile> = []
    if (withPaths.length === 0) return none
    if (Option.isNone(yield* Effect.serviceOption(MessageFileStore))) {
      yield* Effect.logWarning(
        "A channel message's files were not kept: this Gateway keeps no message files.",
        { code: "channel_message_files_unkept", messageId: input.messageId },
      )
      return none
    }
    const fileSystem = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const storage = yield* pluginStoragePaths({
      path: paths,
      dataRoot: outerRuntimeRoots(paths).dataRoot,
      personId: input.personId,
      pluginId: input.pluginId,
    })
    const folder = yield* fileSystem
      .realPath(storage.userDataDir)
      .pipe(Effect.orElseSucceed(() => storage.userDataDir))
    const room = yield* Ref.make(TRIGGER_DELIVERED_TRANSCRIPT_MAX_LENGTH)
    const kept = yield* Effect.forEach(withPaths, ({ attachment, path }) =>
      keptFile({
        personId: input.personId,
        folder,
        attachment,
        path,
        room,
      }).pipe(
        Effect.map((file) => [file]),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("A channel message's file was not kept.", {
                code: "channel_message_file_unkept",
                messageId: input.messageId,
                reason: messageFromUnknown(Cause.squash(cause)),
              }).pipe(Effect.as(none)),
        ),
      ),
    )
    const all = kept.flat()
    const fitting = fittingFiles(all, input.roomBytes)
    if (fitting.length < all.length)
      yield* Effect.logWarning(
        "A channel message's files would not all fit in the payload its plugin allows, so the last of them were not kept.",
        {
          code: "channel_message_files_over_limit",
          messageId: input.messageId,
          roomBytes: input.roomBytes,
          notKept: all.slice(fitting.length).map((file) => file.name),
        },
      )
    return fitting
  }).pipe(Effect.provide(BunFileSystem.layer), Effect.provide(BunPath.layer))
}

const decodeJsonObject = Schema.decodeUnknownOption(Schema.JsonObject)
const encodeDeliveredFiles = Schema.encodeSync(
  Schema.Array(TriggerDeliveredFileSchema),
)
const decodeJson = Schema.decodeUnknownSync(Schema.Json)

export function payloadWithFiles(input: {
  readonly payload: Schema.JsonObject
  readonly path: string
  readonly files: ReadonlyArray<TriggerDeliveredFile>
}): Schema.JsonObject {
  const [head, ...rest] = input.path.split(".")
  if (head === undefined) return input.payload
  const { [head]: inner, ...others } = input.payload
  if (rest.length === 0)
    return input.files.length === 0
      ? others
      : { ...others, [head]: decodeJson(encodeDeliveredFiles(input.files)) }
  const nested = Option.getOrUndefined(decodeJsonObject(inner))
  if (nested === undefined && input.files.length === 0) return input.payload
  return {
    ...others,
    [head]: payloadWithFiles({
      payload: nested ?? {},
      path: rest.join("."),
      files: input.files,
    }),
  }
}

const decodeRecordedPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      payload: Schema.Struct({
        kind: Schema.Literal("inline_json"),
        value: Schema.Json,
      }),
    }),
  ),
)
const decodeDeliveredFiles = Schema.decodeUnknownOption(
  Schema.Array(TriggerDeliveredFileSchema),
)

export function recordedChannelMessageFiles(input: {
  readonly personId: string
  readonly appId: string
  readonly event: string
  readonly namespace: string
  readonly externalEventId: string
  readonly path: string
}) {
  return Effect.gen(function* () {
    const none = Option.none<ReadonlyArray<TriggerDeliveredFile>>()
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isNone(database)) return none
    const row = yield* database.value.db
      .select({ arrivalJson: outerIngressArrivals.arrivalJson })
      .from(outerIngressArrivals)
      .where(
        and(
          eq(
            outerIngressArrivals.ownerPrincipalRef,
            `principal:person:${input.personId}`,
          ),
          eq(outerIngressArrivals.sourceInstanceRef, `app:${input.appId}`),
          eq(outerIngressArrivals.event, input.event),
          eq(outerIngressArrivals.identityNamespace, input.namespace),
          eq(outerIngressArrivals.externalEventId, input.externalEventId),
        ),
      )
      .limit(1)
      .get()
      .pipe(Effect.orElseSucceed(() => undefined))
    if (row === undefined) return none
    const recorded = decodeRecordedPayload(row.arrivalJson)
    if (Option.isNone(recorded)) return none
    const found = extractTriggerPayloadPath(
      recorded.value.payload.value,
      input.path,
    )
    return found.present
      ? decodeDeliveredFiles(found.values[0])
      : Option.some<ReadonlyArray<TriggerDeliveredFile>>([])
  })
}
