import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import { Schema } from "effect"
import {
  AppUploadChunkInputSchema,
  AppUploadIdSchema,
  AppUploadStatusSchema,
} from "@outer/gate/contracts/apps"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import {
  SpaceFolderIdSchema,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"

export const FOLDER_UPLOAD_SCHEMA_VERSION = "folder-upload.v1" as const
export const FOLDER_UPLOAD_PEER_PATH = "/gateway/v1/computers/folder-upload"
export const FOLDER_UPLOAD_KIND_ID = "outer.native.managed-file-tree"
export const FOLDER_PACK_MEDIA_TYPE = "application/vnd.outer.folder-pack"
export const FOLDER_PACK_FILE_NAME = "the files you sent"
export const FOLDER_PACK_MAGIC = "outer-folder-pack.v1\n"
export const FOLDER_PACK_MAX_ENTRIES = 250_000
export const FOLDER_PACK_MAX_MANIFEST_BYTES = 64 * 1024 * 1024
export const FOLDER_PACK_LEFT_OUT_FOLDERS: ReadonlyArray<string> = [
  ".git",
  ".jj",
]
export const FOLDER_PACK_DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/

const MENTION_HANDLE_MAX_LENGTH = 64

export function folderMentionHandle(
  displayName: string,
  existing: ReadonlyArray<string>,
) {
  const base =
    displayName
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .slice(0, MENTION_HANDLE_MAX_LENGTH)
      .replace(/^-|-$/gu, "") || "folder"
  const taken = new Set(existing)
  let handle = base
  let suffix = 2
  while (taken.has(handle)) {
    const ending = `-${suffix}`
    handle = `${base.slice(0, MENTION_HANDLE_MAX_LENGTH - ending.length).replace(/-$/u, "")}${ending}`
    suffix += 1
  }
  return handle
}

const PATH_MAX_LENGTH = 4096
const SEGMENT_MAX_LENGTH = 255
const REFUSED_PATH_CHARACTERS = /[\u0000\\]/u

export function folderPackPathIssue(path: string): string | undefined {
  if (path === "" || path.length > PATH_MAX_LENGTH)
    return "A path in the upload is empty or too long."
  if (path.startsWith("/") || REFUSED_PATH_CHARACTERS.test(path))
    return `The upload names ${JSON.stringify(path)}, which is not a path inside the folder.`
  const segments = path.split("/")
  if (
    segments.some(
      (segment) =>
        segment === "" ||
        segment === "." ||
        segment === ".." ||
        segment.length > SEGMENT_MAX_LENGTH,
    )
  )
    return `The upload names ${JSON.stringify(path)}, which is not a path inside the folder.`
  return undefined
}

const FolderPackPathSchema = Schema.String.check(
  Schema.makeFilter((path) => folderPackPathIssue(path)),
)

export const FolderPackEntrySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("directory"),
    path: FolderPackPathSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    path: FolderPackPathSchema,
    size: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    executable: Schema.Boolean,
  }),
])
export type FolderPackEntry = typeof FolderPackEntrySchema.Type

function manifestIssue(entries: ReadonlyArray<FolderPackEntry>) {
  if (entries.length > FOLDER_PACK_MAX_ENTRIES)
    return `An upload holds at most ${FOLDER_PACK_MAX_ENTRIES.toLocaleString("en-US")} files and folders.`
  const kinds = new Map<string, FolderPackEntry["kind"]>()
  for (const entry of entries) {
    if (kinds.has(entry.path))
      return `The upload names ${JSON.stringify(entry.path)} twice.`
    kinds.set(entry.path, entry.kind)
  }
  for (const entry of entries) {
    const segments = entry.path.split("/")
    for (let end = 1; end < segments.length; end += 1)
      if (kinds.get(segments.slice(0, end).join("/")) === "file")
        return `The upload puts ${JSON.stringify(entry.path)} inside a file.`
  }
  return undefined
}

export const FolderPackManifestSchema = Schema.Struct({
  entries: Schema.Array(FolderPackEntrySchema).check(
    Schema.makeFilter(manifestIssue),
  ),
}).annotate({
  identifier: "FolderPackManifest",
  description:
    "The folders and files of a folder sent from a person's device, in the order their bytes follow the manifest.",
})
export type FolderPackManifest = typeof FolderPackManifestSchema.Type

export function folderPackHeader(manifestJson: string) {
  return `${FOLDER_PACK_MAGIC}${new TextEncoder().encode(manifestJson).byteLength}\n`
}

const UploadDigestSchema = Schema.String.check(
  Schema.isPattern(FOLDER_PACK_DIGEST_PATTERN),
)

export const FolderUploadStepSchema = Schema.Union([
  Schema.Struct({
    step: Schema.Literal("start"),
    sizeBytes: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
  }),
  Schema.Struct({ step: Schema.Literal("status") }),
  Schema.Struct({
    step: Schema.Literal("append"),
    chunk: AppUploadChunkInputSchema,
  }),
  Schema.Struct({
    step: Schema.Literal("complete"),
    expectedContentSha256: Schema.optional(UploadDigestSchema),
  }),
  Schema.Struct({ step: Schema.Literal("cancel") }),
  Schema.Struct({
    step: Schema.Literal("create"),
    contentSha256: UploadDigestSchema,
    displayName: GatewayNonEmptyStringSchema,
    attachTo: Schema.Array(SpaceFolderSpaceIdSchema),
  }),
]).annotate({
  identifier: "FolderUploadStep",
  description:
    "One step of a folder or files sent from the person's device to become a new folder: start or resume the upload, read how much arrived, send one part, finish it, cancel it and drop what arrived, or create the folder from the finished upload.",
})
export type FolderUploadStep = typeof FolderUploadStepSchema.Type

export const FolderUploadInputSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FOLDER_UPLOAD_SCHEMA_VERSION),
  computer: GatewayNonEmptyStringSchema.annotate({
    description:
      "The computer id of the computer that keeps the upload and holds the new folder: this computer, or another computer of the person's, through which this one passes each step.",
  }),
  step: FolderUploadStepSchema,
}).annotate({ identifier: "FolderUploadInput" })
export type FolderUploadInput = typeof FolderUploadInputSchema.Type

export const FOLDER_UPLOAD_REFUSAL_CODES = [
  "not_found",
  "chunk_conflict",
  "content_changed",
  "idempotency_conflict",
  "incomplete",
  "expired",
  "space_forbidden",
  "storage_failure",
  "storage_insufficient",
  "unsafe_content",
  "invalid_upload",
  "not_created",
  "unreachable",
  "needs_update",
] as const

export const FolderUploadAnswerSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("status"),
    status: AppUploadStatusSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("cancelled") }),
  Schema.Struct({
    kind: Schema.Literal("created"),
    folderId: SpaceFolderIdSchema,
    displayName: GatewayNonEmptyStringSchema,
    preparing: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.Literals(FOLDER_UPLOAD_REFUSAL_CODES),
    message: GatewayNonEmptyStringSchema,
  }),
]).annotate({
  identifier: "FolderUploadAnswer",
  description:
    "What the computer keeping the upload did with the step: the upload's progress, its cancellation, the folder it created, or why it refused.",
})
export type FolderUploadAnswer = typeof FolderUploadAnswerSchema.Type

export const FolderUploadPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FOLDER_UPLOAD_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  uploadId: AppUploadIdSchema,
  step: FolderUploadStepSchema.annotate(KEPT_EXACT_CONTRACT_BODY),
}).annotate({
  identifier: "FolderUploadPeerRequest",
  description:
    "One step of a person's folder upload, passed by the computer their device is connected to, to the computer of theirs that keeps the upload and holds the new folder.",
})
export type FolderUploadPeerRequest = typeof FolderUploadPeerRequestSchema.Type

export const FolderUploadPeerReplySchema = FolderUploadAnswerSchema
