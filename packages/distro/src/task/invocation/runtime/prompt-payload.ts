import type { ProcessorAttachmentRef } from "@outer/processor"
import { ModelRouteRefSchema } from "@outer/services/model-graph"
import type { SandboxRunInput } from "@outer/services/sandbox"
import { Option, Schema } from "effect"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const AbsolutePathStringSchema = NonEmptyTrimmedString.check(
  Schema.makeFilter((value) =>
    value.startsWith("/")
      ? undefined
      : "Expected an absolute slash-prefixed path",
  ),
)
const FileUrlStringSchema = NonEmptyTrimmedString.check(
  Schema.makeFilter((value) => {
    try {
      return new URL(value).protocol === "file:"
        ? undefined
        : "Expected a file:// URL"
    } catch {
      return "Expected a valid file:// URL"
    }
  }),
)
const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const PromptPartRecordsSchema = Schema.Array(UnknownRecordSchema)
const StringSchema = Schema.String
const decodeStringOption = Schema.decodeUnknownOption(StringSchema)
const decodeFileUrlOption = Schema.decodeUnknownOption(FileUrlStringSchema)

const ModelDescriptorSchema = Schema.Struct({
  providerID: NonEmptyTrimmedString,
  modelID: NonEmptyTrimmedString,
})

const ThreadPromptControlSchema = Schema.Struct({
  roleRef: Schema.optional(Schema.Never),
  roleId: Schema.optional(Schema.Never),
  roleLabel: Schema.optional(Schema.Never),
  itemID: Schema.optional(NonEmptyTrimmedString),
  createdAt: Schema.optional(Schema.Number),
  processorId: Schema.optional(NonEmptyTrimmedString),
  model: Schema.optional(ModelDescriptorSchema),
  modelRouteRef: Schema.optional(ModelRouteRefSchema),
  noReply: Schema.optional(Schema.Boolean),
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  format: Schema.optional(
    Schema.Struct({
      type: Schema.Literal("text"),
    }),
  ),
  system: Schema.optional(Schema.Trim),
  variant: Schema.optional(NonEmptyTrimmedString),
  workingLabel: Schema.optional(NonEmptyTrimmedString),
  serviceTier: Schema.optional(NonEmptyTrimmedString),
  crawl: Schema.optional(Schema.Boolean),
})

const PromptControlPayloadSchema = Schema.Struct({
  threadPromptInput: Schema.optional(ThreadPromptControlSchema),
})

const PromptPartsPayloadSchema = Schema.Struct({
  parts: Schema.optional(PromptPartRecordsSchema),
  threadPromptInput: Schema.optional(
    Schema.Struct({
      parts: Schema.optional(PromptPartRecordsSchema),
      transcriptParts: Schema.optional(PromptPartRecordsSchema),
    }),
  ),
})
const PromptInputImagePartSchema = Schema.Struct({
  type: Schema.Literal("input_image"),
  id: Schema.optional(NonEmptyTrimmedString),
  imageUrl: Schema.optional(NonEmptyTrimmedString),
  url: Schema.optional(NonEmptyTrimmedString),
  mime: Schema.optional(NonEmptyTrimmedString),
})
const PromptFilePartSchema = Schema.Struct({
  type: Schema.Literal("file"),
  id: Schema.optional(NonEmptyTrimmedString),
  mime: NonEmptyTrimmedString,
  url: NonEmptyTrimmedString,
  filename: Schema.optional(NonEmptyTrimmedString),
  source: Schema.optional(Schema.Unknown),
  metadata: Schema.optional(UnknownRecordSchema),
  previewUrl: Schema.optional(NonEmptyTrimmedString),
})
const InlineFilePromptSourceSchema = Schema.Struct({
  type: Schema.Literal("file"),
  text: Schema.Struct({
    value: Schema.NonEmptyString,
  }),
})
const PromptReferenceSourceSchema = Schema.Struct({
  value: Schema.String,
  start: Schema.Number.check(Schema.isFinite()),
  end: Schema.Number.check(Schema.isFinite()),
})
const PromptReferencePartSchema = Schema.Struct({
  type: Schema.Literal("mention"),
  name: NonEmptyTrimmedString,
  path: NonEmptyTrimmedString,
  resolverId: Schema.optional(NonEmptyTrimmedString),
  source: Schema.optional(PromptReferenceSourceSchema),
})
const decodePromptInputImagePartOption = Schema.decodeUnknownOption(
  PromptInputImagePartSchema,
)
const decodePromptFilePartOption =
  Schema.decodeUnknownOption(PromptFilePartSchema)
const decodeInlineFilePromptSourceOption = Schema.decodeUnknownOption(
  InlineFilePromptSourceSchema,
)
const decodePromptReferencePartOption = Schema.decodeUnknownOption(
  PromptReferencePartSchema,
)

type PromptPayloadRecord = Schema.Schema.Type<typeof UnknownRecordSchema>
type PromptInputImagePart = Schema.Schema.Type<
  typeof PromptInputImagePartSchema
>
type PromptFilePart = Schema.Schema.Type<typeof PromptFilePartSchema>
type PromptReferencePart = Schema.Schema.Type<typeof PromptReferencePartSchema>

type PromptPayloadMount = {
  readonly hostPath: string
  readonly targetPath?: string | null
}

function recordFromPromptPayload(
  value: unknown,
): PromptPayloadRecord | undefined {
  const decoded = Schema.decodeUnknownOption(UnknownRecordSchema)(value)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function recordField(
  record: PromptPayloadRecord | undefined,
  key: string,
): PromptPayloadRecord | undefined {
  return recordFromPromptPayload(record?.[key])
}

function stringFromRecord(
  record: PromptPayloadRecord | undefined,
  key: string,
): string {
  return rawStringFromRecord(record, key).trim()
}

function rawStringFromRecord(
  record: PromptPayloadRecord | undefined,
  key: string,
): string {
  const decoded = decodeStringOption(record?.[key])
  return Option.isSome(decoded) ? decoded.value : ""
}

function partSourceValue(part: PromptPayloadRecord): string {
  return rawStringFromRecord(recordField(part, "source"), "value")
}

function inlineFileSourceValue(part: PromptPayloadRecord): string {
  const source = recordField(part, "source")
  if (stringFromRecord(source, "type") !== "file") return ""
  return rawStringFromRecord(recordField(source, "text"), "value")
}

function renderPromptPart(part: PromptPayloadRecord): string {
  const type = stringFromRecord(part, "type")
  if (type === "text") return rawStringFromRecord(part, "text")
  if (type === "file") {
    const inlineValue = inlineFileSourceValue(part)
    if (inlineValue) return inlineValue
    return (
      stringFromRecord(part, "filename") ||
      stringFromRecord(part, "url") ||
      stringFromRecord(part, "mime")
    )
  }
  if (type === "role") return ""
  if (type === "mention") {
    const sourceValue = partSourceValue(part)
    if (sourceValue) return sourceValue
    return stringFromRecord(part, "name") || stringFromRecord(part, "path")
  }
  return stringFromRecord(part, "text") || stringFromRecord(part, "content")
}

function isInlinePromptPart(part: PromptPayloadRecord): boolean {
  const type = stringFromRecord(part, "type")
  return (
    type === "text" ||
    type === "role" ||
    type === "mention" ||
    Boolean(inlineFileSourceValue(part))
  )
}

function shouldInsertPromptSeparator(input: {
  readonly previousPart: PromptPayloadRecord
  readonly previousRendered: string
  readonly part: PromptPayloadRecord
  readonly rendered: string
}): boolean {
  const previousType = stringFromRecord(input.previousPart, "type")
  const type = stringFromRecord(input.part, "type")
  if (
    previousType !== "role" &&
    previousType !== "mention" &&
    type !== "role" &&
    type !== "mention"
  ) {
    return false
  }
  return (
    input.previousRendered.length > 0 &&
    input.rendered.length > 0 &&
    !/\s$/.test(input.previousRendered) &&
    !/^\s/.test(input.rendered)
  )
}

function renderTranscriptPromptPart(part: PromptPayloadRecord): string {
  if (stringFromRecord(part, "type") === "file") return ""

  return renderPromptPart(part)
}

function renderTranscriptPromptParts(
  parts: ReadonlyArray<PromptPayloadRecord>,
): string {
  let content = ""
  let previousInline = false
  let previousPart: PromptPayloadRecord | undefined
  let previousRendered = ""

  for (const part of parts) {
    const rendered = renderTranscriptPromptPart(part)
    if (!rendered) continue
    const inline = isInlinePromptPart(part)
    if (!content) {
      content = rendered
    } else if (inline && previousInline) {
      if (
        previousPart &&
        shouldInsertPromptSeparator({
          previousPart,
          previousRendered,
          part,
          rendered,
        })
      ) {
        content += " "
      }
      content += rendered
    } else {
      content += `\n\n${rendered}`
    }
    previousInline = inline
    previousPart = part
    previousRendered = rendered
  }

  return content.trim()
}

function promptPartRecordsFromPayload(
  payload: unknown,
): ReadonlyArray<PromptPayloadRecord> {
  const decoded = Schema.decodeUnknownOption(PromptPartsPayloadSchema)(payload)
  if (Option.isNone(decoded)) return []

  const threadPromptParts = decoded.value.threadPromptInput?.parts ?? []
  if (threadPromptParts.length > 0) return threadPromptParts

  return decoded.value.parts ?? []
}

function transcriptPromptPartRecordsFromPayload(
  payload: unknown,
): ReadonlyArray<PromptPayloadRecord> {
  const decoded = Schema.decodeUnknownOption(PromptPartsPayloadSchema)(payload)
  if (Option.isNone(decoded)) return []

  const transcriptParts = decoded.value.threadPromptInput?.transcriptParts ?? []
  if (transcriptParts.length > 0) return transcriptParts

  return promptPartRecordsFromPayload(payload)
}

function promptInputImagePartFromRecord(
  part: PromptPayloadRecord,
): PromptInputImagePart | undefined {
  const decoded = decodePromptInputImagePartOption(part)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function promptFilePartFromRecord(
  part: PromptPayloadRecord,
): PromptFilePart | undefined {
  const decoded = decodePromptFilePartOption(part)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function promptReferencePartFromRecord(
  part: PromptPayloadRecord,
): PromptReferencePart | undefined {
  const decoded = decodePromptReferencePartOption(part)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function isInlineFilePromptPart(part: PromptFilePart): boolean {
  const source = decodeInlineFilePromptSourceOption(part.source)
  return Option.isSome(source)
}

function trimTrailingPathSeparators(value: string): string {
  const trimmed = value.trim()
  if (trimmed === "/") return trimmed
  return trimmed.replace(/\/+$/g, "")
}

function absolutePathFromUnknown(value: unknown): string | undefined {
  const decoded = Schema.decodeUnknownOption(AbsolutePathStringSchema)(value)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function hasUnsafePathSegments(value: string): boolean {
  return (
    value.includes("\0") ||
    value.includes("\\") ||
    value.split("/").some((segment) => segment === "..")
  )
}

function filePathFromFileUrl(value: string): string | undefined {
  const decoded = decodeFileUrlOption(value)
  if (Option.isNone(decoded)) return undefined

  try {
    const withoutScheme = decoded.value.slice("file://".length)
    const rawPath = withoutScheme.split(/[?#]/, 1)[0] ?? ""
    if (hasUnsafePathSegments(decodeURIComponent(rawPath))) return undefined
    const parsed = new URL(decoded.value)
    if (parsed.hostname && parsed.hostname !== "localhost") return undefined
    const pathname = decodeURIComponent(parsed.pathname)
    return hasUnsafePathSegments(pathname) ? undefined : pathname
  } catch {
    return undefined
  }
}

function fileUrlFromAbsolutePath(value: string): string | undefined {
  const absolutePath = absolutePathFromUnknown(value)
  if (!absolutePath) return undefined

  const encodedPath = absolutePath
    .split("/")
    .map((segment, index) => (index === 0 ? "" : encodeURIComponent(segment)))
    .join("/")
  return `file://${encodedPath}`
}

function attachmentIdFromRecord(input: {
  readonly id?: string
  readonly url?: string
  readonly filename?: string
  readonly mime: string
}): string {
  return input.id || input.url || input.filename || input.mime
}

function attachmentKindFromMime(mime: string): ProcessorAttachmentRef["kind"] {
  if (mime.toLowerCase().startsWith("image/")) return "image"
  if (mime.toLowerCase().startsWith("audio/")) return "audio"
  return "file"
}

function attachmentKindFromFilePart(
  filePart: PromptFilePart,
): ProcessorAttachmentRef["kind"] {
  if (
    stringFromRecord(recordFromPromptPayload(filePart.source), "type") ===
    "resource"
  ) {
    return "resource"
  }
  return attachmentKindFromMime(filePart.mime)
}

function joinPathSegments(root: string, suffix: string): string {
  const normalizedRoot = trimTrailingPathSeparators(root)
  const normalizedSuffix = suffix.replace(/^\/+/g, "")
  return normalizedSuffix
    ? `${normalizedRoot}/${normalizedSuffix}`
    : normalizedRoot
}

function mountPathContains(input: {
  readonly root: string
  readonly path: string
}) {
  const root = trimTrailingPathSeparators(input.root)
  const candidate = trimTrailingPathSeparators(input.path)
  return candidate === root || candidate.startsWith(`${root}/`)
}

function hostPathForMountedTargetPath(input: {
  readonly targetPath: string
  readonly mounts: ReadonlyArray<PromptPayloadMount>
}): string | undefined {
  const targetPath = absolutePathFromUnknown(input.targetPath)
  if (!targetPath || hasUnsafePathSegments(targetPath)) return undefined

  const matchingMounts = input.mounts
    .flatMap((mount) => {
      const mountHostPath = absolutePathFromUnknown(mount.hostPath)
      if (!mountHostPath) return []

      const mountTargetPath = absolutePathFromUnknown(
        mount.targetPath ?? mount.hostPath,
      )
      if (!mountTargetPath) return []

      return {
        hostPath: trimTrailingPathSeparators(mountHostPath),
        targetPath: trimTrailingPathSeparators(mountTargetPath),
      }
    })
    .filter(
      (mount) =>
        mount.hostPath.length > 0 &&
        mount.targetPath.length > 0 &&
        mountPathContains({
          root: mount.targetPath,
          path: targetPath,
        }),
    )
    .sort((left, right) => right.targetPath.length - left.targetPath.length)

  const mount = matchingMounts[0]
  if (!mount) return undefined

  const suffix = targetPath
    .slice(trimTrailingPathSeparators(mount.targetPath).length)
    .replace(/^\/+/g, "")
  const hostPath = joinPathSegments(mount.hostPath, suffix)
  return mountPathContains({ root: mount.hostPath, path: hostPath })
    ? hostPath
    : undefined
}

function hostUrlForMountedFileUrl(input: {
  readonly url: string
  readonly mounts: ReadonlyArray<PromptPayloadMount>
}): string | undefined {
  const targetPath = filePathFromFileUrl(input.url)
  if (!targetPath) return undefined

  const hostPath = hostPathForMountedTargetPath({
    targetPath,
    mounts: input.mounts,
  })
  if (!hostPath || hostPath === targetPath) return undefined
  return fileUrlFromAbsolutePath(hostPath)
}

function promptAttachmentPartFromRecord(
  part: PromptPayloadRecord,
  mounts: ReadonlyArray<PromptPayloadMount> = [],
): ProcessorAttachmentRef | undefined {
  const imagePart = promptInputImagePartFromRecord(part)
  if (imagePart) {
    const imageUrl = imagePart.imageUrl || imagePart.url
    if (!imageUrl) return undefined
    if (
      imageUrl.startsWith("file://") &&
      filePathFromFileUrl(imageUrl) === undefined
    )
      return undefined
    return {
      type: "attachment",
      attachmentId: attachmentIdFromRecord({
        id: imagePart.id,
        url: imageUrl,
        mime: imagePart.mime || "image/png",
      }),
      kind: "image",
      url: imageUrl,
      mime: imagePart.mime || "image/png",
      source: {
        inputType: "input_image",
      },
    }
  }

  const filePart = promptFilePartFromRecord(part)
  if (!filePart || isInlineFilePromptPart(filePart)) return undefined
  if (
    filePart.url.startsWith("file://") &&
    filePathFromFileUrl(filePart.url) === undefined
  )
    return undefined

  const hostUrl = hostUrlForMountedFileUrl({
    url: filePart.url,
    mounts,
  })
  const attachmentUrl = hostUrl || filePart.url
  const sourcePath = attachmentUrl.startsWith("file://")
    ? filePathFromFileUrl(attachmentUrl)
    : undefined
  const fileMetadata = recordFromPromptPayload(filePart.metadata)
  const previewMetadata = filePart.previewUrl
    ? {
        ...fileMetadata,
        previewUrl: filePart.previewUrl,
      }
    : fileMetadata
  const source: NonNullable<ProcessorAttachmentRef["source"]> = {
    originalUrl: filePart.url,
  }
  if (hostUrl) Object.assign(source, { hostUrl })
  if (sourcePath) Object.assign(source, { path: sourcePath })
  if (filePart.source !== undefined) {
    Object.assign(source, { promptSource: filePart.source })
  }
  if (previewMetadata) Object.assign(source, { metadata: previewMetadata })
  const attachment: ProcessorAttachmentRef = {
    type: "attachment",
    attachmentId: attachmentIdFromRecord({
      id: filePart.id,
      url: filePart.url,
      filename: filePart.filename,
      mime: filePart.mime,
    }),
    kind: attachmentKindFromFilePart(filePart),
    mime: filePart.mime,
    url: attachmentUrl,
    source,
  }
  if (filePart.filename)
    Object.assign(attachment, { filename: filePart.filename })
  return attachment
}

function referencePromptPartFromRecord(
  part: PromptPayloadRecord,
):
  | Extract<
      NonNullable<SandboxRunInput["transcriptPromptParts"]>[number],
      { type: "mention" }
    >
  | undefined {
  const referencePart = promptReferencePartFromRecord(part)
  if (!referencePart) return undefined

  const referenceSource =
    referencePart.source && referencePart.source.value
      ? {
          value: referencePart.source.value,
          start: referencePart.source.start,
          end: referencePart.source.end,
        }
      : undefined

  if (referencePart.type === "mention" && referencePart.path) {
    const mention: Extract<
      NonNullable<SandboxRunInput["transcriptPromptParts"]>[number],
      { type: "mention" }
    > = {
      type: referencePart.type,
      name: referencePart.name,
      path: referencePart.path,
    }
    if (referencePart.resolverId)
      Object.assign(mention, { resolverId: referencePart.resolverId })
    if (referenceSource) Object.assign(mention, { source: referenceSource })
    return mention
  }

  return undefined
}

export function sandboxPromptPartsFromPayload(input: {
  readonly payload: unknown
  readonly prompt: string
  readonly mounts?: ReadonlyArray<PromptPayloadMount>
}): SandboxRunInput["promptParts"] | undefined {
  const promptRecords = promptPartRecordsFromPayload(input.payload)
  if (promptRecords.length === 0) return undefined

  const promptParts: NonNullable<SandboxRunInput["promptParts"]> = []
  if (input.prompt.trim()) {
    promptParts.push({ type: "text", text: input.prompt })
  }

  for (const record of promptRecords) {
    const attachmentPart = promptAttachmentPartFromRecord(
      record,
      input.mounts ?? [],
    )
    if (attachmentPart) promptParts.push(attachmentPart)
  }

  return promptParts.length > 0 ? promptParts : undefined
}

export function sandboxTranscriptPromptPartsFromPayload(input: {
  readonly payload: unknown
  readonly prompt: string
}): SandboxRunInput["transcriptPromptParts"] | undefined {
  const promptRecords = transcriptPromptPartRecordsFromPayload(input.payload)
  if (promptRecords.length === 0) return undefined

  const promptText = renderTranscriptPromptParts(promptRecords) || input.prompt
  const promptParts: NonNullable<SandboxRunInput["transcriptPromptParts"]> = []
  if (promptText.trim()) {
    promptParts.push({ type: "text", text: promptText })
  }

  for (const record of promptRecords) {
    const attachmentPart = promptAttachmentPartFromRecord(record)
    if (attachmentPart) {
      promptParts.push(attachmentPart)
      continue
    }

    const referencePart = referencePromptPartFromRecord(record)
    if (referencePart) promptParts.push(referencePart)
  }

  return promptParts.length > 0 ? promptParts : undefined
}

export function threadPromptFromPayload(
  payload: unknown,
): SandboxRunInput["threadPrompt"] | undefined {
  const decoded = Schema.decodeUnknownOption(PromptControlPayloadSchema)(
    payload,
  )
  if (Option.isNone(decoded)) return undefined

  const threadPrompt = decoded.value.threadPromptInput
  return threadPrompt && Object.keys(threadPrompt).length > 0
    ? threadPrompt
    : undefined
}
