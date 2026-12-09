import { StoredMessageFileSchema } from "@outer/gate/contracts/task-files"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import type { AuthoredSubmission } from "@outer/gate/contracts/task"
import { Effect, Option, Schema } from "effect"

const UploadedPartSchema = Schema.Struct({
  pairedUpload: Schema.StructWithRest(
    Schema.Struct({
      reference: Schema.NonEmptyString,
      uploadId: Schema.NonEmptyString,
      fileName: Schema.NonEmptyString,
      mediaType: Schema.NonEmptyString,
      contentSha256: Schema.NonEmptyString,
    }),
    [Schema.Record(Schema.String, Schema.Json)],
  ),
})

const decodeUploadedPart = Schema.decodeUnknownOption(UploadedPartSchema)

export function uploadOfPart(part: AuthoredSubmission["parts"][number]) {
  return Option.map(
    decodeUploadedPart(part.metadata),
    (metadata) => metadata.pairedUpload,
  )
}

export const MessageFileSchema = StoredMessageFileSchema
export type MessageFile = Schema.Schema.Type<typeof MessageFileSchema>

export const TurnAttachedFileSchema = Schema.Struct({
  ...MessageFileSchema.fields,
  reference: Schema.optional(Schema.NonEmptyString),
  textRef: Schema.optional(Schema.NonEmptyString),
})
export type TurnAttachedFile = Omit<
  Schema.Schema.Type<typeof TurnAttachedFileSchema>,
  "textRef"
> & { readonly text?: string }

const TURN_ATTACHED_TEXT_INLINE_MAXIMUM_BYTES = 32 * 1024

const TEXT_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "application/json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/javascript",
  "application/typescript",
  "application/x-sh",
  "application/sql",
  "application/csv",
  "application/x-ndjson",
  "application/graphql",
])
const TEXT_MEDIA_SUFFIXES = ["+json", "+xml", "+yaml"]

function isTextLikeMediaType(mediaType: string) {
  const type = mediaType.split(";")[0]?.trim().toLowerCase() ?? ""
  return (
    type.startsWith("text/") ||
    TEXT_MEDIA_TYPES.has(type) ||
    TEXT_MEDIA_SUFFIXES.some((suffix) => type.endsWith(suffix))
  )
}

export function inlinesFileText(input: {
  readonly mediaType: string
  readonly sizeBytes: number
}) {
  return (
    isTextLikeMediaType(input.mediaType) &&
    input.sizeBytes <= TURN_ATTACHED_TEXT_INLINE_MAXIMUM_BYTES
  )
}

export function inlinedFileText(input: {
  readonly mediaType: string
  readonly bytes: Uint8Array
}): Effect.Effect<Option.Option<string>> {
  return !isTextLikeMediaType(input.mediaType) ||
    input.bytes.byteLength > TURN_ATTACHED_TEXT_INLINE_MAXIMUM_BYTES
    ? Effect.succeed(Option.none())
    : Effect.try(() =>
        new TextDecoder("utf-8", { fatal: true }).decode(input.bytes),
      ).pipe(Effect.option)
}

const UNSAFE_NAME_CHARACTERS = /[^A-Za-z0-9._ ()+@,=-]/gu

export function messageFileBaseName(fileName: string) {
  const leaf = fileName.split(/[\\/]/u).at(-1) ?? ""
  const cleaned = leaf
    .normalize("NFC")
    .replace(UNSAFE_NAME_CHARACTERS, "_")
    .replace(/^\.+/u, "")
    .trim()
  return cleaned.length === 0 ? "file" : cleaned.slice(0, 180)
}

function suffixed(name: string, ordinal: number) {
  const dot = name.lastIndexOf(".")
  return dot <= 0
    ? `${name}-${ordinal}`
    : `${name.slice(0, dot)}-${ordinal}${name.slice(dot)}`
}

export function messageFileNameIn(input: {
  readonly taken: ReadonlyArray<Pick<MessageFile, "name" | "sha256">>
  readonly fileName: string
  readonly sha256: string
}) {
  const base = messageFileBaseName(input.fileName)
  const holder = (name: string) =>
    input.taken.find((file) => file.name.toLowerCase() === name.toLowerCase())
  let ordinal = 1
  for (;;) {
    const name = ordinal === 1 ? base : suffixed(base, ordinal)
    const held = holder(name)
    if (held === undefined || held.sha256 === input.sha256) return name
    ordinal += 1
  }
}

export function messageFilesNamedApart<File extends MessageFile>(
  files: ReadonlyArray<File>,
): ReadonlyArray<File> {
  const placed: Array<File> = []
  for (const file of files) {
    const name = messageFileNameIn({
      taken: placed,
      fileName: file.name,
      sha256: file.sha256,
    })
    if (
      !placed.some((held) => held.name === name && held.sha256 === file.sha256)
    )
      placed.push({ ...file, name })
  }
  return placed
}

export function messageFilePath(file: Pick<MessageFile, "name">) {
  return `${MESSAGE_FILES_DIRECTORY}/${file.name}`
}

function attachedFileLine(file: TurnAttachedFile) {
  const named = `Attached file ${file.name} (${file.mediaType}, ${file.sizeBytes} bytes) at ${messageFilePath(file)}`
  return file.text === undefined ? named : `${named}:\n${file.text}`
}

export function messageFilesShown(input: {
  readonly text: string
  readonly notInFolder: ReadonlyArray<MessageFile>
  readonly taskFolders: boolean
}) {
  const withoutPaths = input.notInFolder.reduce(
    (text, file) =>
      text
        .replaceAll(` at ${messageFilePath(file)}`, "")
        .replaceAll(messageFilePath(file), file.name),
    input.text,
  )
  return input.taskFolders && input.notInFolder.length > 0
    ? [
        withoutPaths,
        ...input.notInFolder.map(
          (file) =>
            `${file.name} came with a message, but its bytes are not on this computer, so it is not in your Task folder.`,
        ),
      ].join("\n")
    : withoutPaths
}

export function attachedFileLines(files: ReadonlyArray<TurnAttachedFile>) {
  return files.map(attachedFileLine)
}

export function handedFileLines(files: ReadonlyArray<MessageFile>) {
  return files.length === 0
    ? []
    : [
        [
          "Files that came with the message this Task was created for:",
          ...files.map(
            (file) =>
              `- ${messageFilePath(file)} (${file.mediaType}, ${file.sizeBytes} bytes)`,
          ),
        ].join("\n"),
      ]
}

const MEDIA_TYPES_BY_EXTENSION = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["svg", "image/svg+xml"],
  ["pdf", "application/pdf"],
  ["txt", "text/plain"],
  ["md", "text/markdown"],
  ["csv", "text/csv"],
  ["diff", "text/x-diff"],
  ["patch", "text/x-diff"],
  ["html", "text/html"],
  ["htm", "text/html"],
  ["json", "application/json"],
  ["xml", "application/xml"],
  ["yaml", "application/yaml"],
  ["yml", "application/yaml"],
  ["zip", "application/zip"],
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["m4a", "audio/mp4"],
  ["aac", "audio/aac"],
  ["caf", "audio/x-caf"],
  ["ogg", "audio/ogg"],
  ["opus", "audio/ogg"],
  ["flac", "audio/flac"],
  ["webm", "video/webm"],
  ["weba", "audio/webm"],
  ["mp4", "video/mp4"],
  ["mov", "video/quicktime"],
])

export function mediaTypeOfFileName(fileName: string) {
  const dot = fileName.lastIndexOf(".")
  const extension = dot < 0 ? "" : fileName.slice(dot + 1).toLowerCase()
  return MEDIA_TYPES_BY_EXTENSION.get(extension) ?? "application/octet-stream"
}

export function fileNameForMediaType(stem: string, mediaType: string) {
  const extension = [...MEDIA_TYPES_BY_EXTENSION].find(
    ([, known]) => known === mediaType,
  )?.[0]
  return extension === undefined ? stem : `${stem}.${extension}`
}

export function storedMessageFilesIn(
  value: Schema.Schema.Type<typeof Schema.Json>,
): ReadonlyArray<MessageFile> {
  const files: Array<MessageFile> = []
  const pending: Array<Schema.Schema.Type<typeof Schema.Json>> = [value]
  while (pending.length > 0) {
    const candidate = pending.pop()
    const file = Schema.decodeUnknownOption(MessageFileSchema)(candidate)
    if (Option.isSome(file)) files.push(file.value)
    else if (Array.isArray(candidate)) pending.push(...candidate)
    else {
      const object = Schema.decodeUnknownOption(Schema.JsonObject)(candidate)
      if (Option.isSome(object)) pending.push(...Object.values(object.value))
    }
  }
  return files
}
