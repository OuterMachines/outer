import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { ExecutionSurfaceAttemptBindingSchema } from "@outer/gate/contracts/execution-surface-placement"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { SpaceFolderVersionRefSchema } from "@outer/gate/contracts/space-folders"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Result, Schema } from "effect"
import * as Base64 from "effect/encoding/Base64"
import { Digest, Id, Path, Positive, Size } from "#space-resources/common.js"
import {
  LibraryFolderRefSchema,
  ResourceBindingStampSchema,
  SpaceResourceViewSchema,
} from "#space-resources/library.js"

const Revision = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("versioned"),
    version: SpaceFolderVersionRefSchema,
  }),
  Schema.Struct({ mode: Schema.Literal("volume"), revision: Id }),
])
export const FolderFileTargetSchema = Schema.Struct({
  folder: LibraryFolderRefSchema,
  path: Path,
})
const file = {
  schemaVersion: Schema.Literal("outer.folder-file-ref.v1"),
  ...FolderFileTargetSchema.fields,
}
export const FolderReadFileSchema = Schema.Struct({
  ...file,
  intent: Schema.Literal("read"),
  revision: Revision,
}).check(
  Schema.makeFilter((value) =>
    value.revision.mode === "versioned" &&
    value.revision.version.folderId !== value.folder.id
      ? "The version belongs to a different Folder."
      : undefined,
  ),
)
export type FolderReadFile = Schema.Schema.Type<typeof FolderReadFileSchema>
export const FolderPublishFileSchema = Schema.Struct({
  ...file,
  intent: Schema.Literal("publish"),
  expected: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("absent") }),
    Schema.Struct({ kind: Schema.Literal("revision"), value: Revision }),
  ]),
}).check(
  Schema.makeFilter((value) =>
    value.expected.kind === "revision" &&
    value.expected.value.mode === "versioned" &&
    value.expected.value.version.folderId !== value.folder.id
      ? "The precondition belongs to a different Folder."
      : undefined,
  ),
)
export type FolderPublishFile = Schema.Schema.Type<
  typeof FolderPublishFileSchema
>
export const FolderFileRefSchema = Schema.Union([
  FolderReadFileSchema,
  FolderPublishFileSchema,
])
export type FolderFileRef = Schema.Schema.Type<typeof FolderFileRefSchema>

export const FolderByteCountSchema = Schema.Union([
  Size,
  Schema.String.check(
    Schema.isPattern(/^[1-9][0-9]{15,127}$/u),
    Schema.makeFilter((value) =>
      value.length > 16 ||
      (value.length === 16 && value > String(Number.MAX_SAFE_INTEGER))
        ? undefined
        : "Use an exact integer for small byte counts.",
    ),
  ),
])
export type FolderByteCount = typeof FolderByteCountSchema.Type

const integrity = {
  bytes: FolderByteCountSchema,
  integrity: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("file"), digest: Digest }),
    Schema.Struct({
      kind: Schema.Literal("verified_ranges"),
      manifestDigest: Digest,
      chunkBytes: Positive,
    }),
  ]),
}
export const ResolvedFolderFileSchema = Schema.Struct({
  file: FolderReadFileSchema,
  ...integrity,
})
export type ResolvedFolderFile = Schema.Schema.Type<
  typeof ResolvedFolderFileSchema
>

const scope = { principal: OwnerPrincipalRefSchema, operationId: Id }
export const TaskFolderCallScopeSchema = Schema.Struct({
  ...scope,
  kind: Schema.Literal("task"),
  binding: ResourceBindingStampSchema,
  attempt: ExecutionSurfaceAttemptBindingSchema,
}).check(
  Schema.makeFilter((value) =>
    value.binding.resource.kind === "folder" &&
    value.operationId === value.attempt.operationRef.operationId
      ? undefined
      : "Expected a Folder binding for this operation.",
  ),
)
export const FolderCallScopeSchema = Schema.Union([
  TaskFolderCallScopeSchema,
  Schema.Struct({
    ...scope,
    kind: Schema.Literal("desktop"),
    grantRevision: Id,
    resource: LibraryFolderRefSchema,
  }),
  Schema.Struct({
    ...scope,
    kind: Schema.Literal("replication"),
    grantRevision: Id,
    resource: LibraryFolderRefSchema,
    generation: Positive,
  }),
])
export type FolderCallScope = Schema.Schema.Type<typeof FolderCallScopeSchema>

export const FolderListRequestSchema = Schema.Struct({
  folder: LibraryFolderRefSchema,
  prefix: Schema.optional(Path),
  limit: Positive.check(Schema.isLessThanOrEqualTo(1000)),
  cursor: Schema.optional(Id),
})
export const FolderFilePageSchema = Schema.Struct({
  entries: Schema.Array(
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("file"),
        path: Path,
        bytes: FolderByteCountSchema,
      }),
      Schema.Struct({ kind: Schema.Literal("directory"), path: Path }),
    ]),
  ).check(Schema.isMaxLength(1000)),
  nextCursor: Schema.optional(Id),
})

export const FolderByteRangeSchema = Schema.Struct({
  offset: FolderByteCountSchema,
  length: FolderByteCountSchema,
})

export const StagedFolderFileSchema = Schema.Struct({
  ...integrity,
  stageId: Id,
  computerId: ComputerIdSchema,
  scope: FolderCallScopeSchema,
  target: FolderPublishFileSchema,
}).check(
  Schema.makeFilter((value) =>
    canonicalJson(value.target.folder) ===
    canonicalJson(scopeResource(value.scope))
      ? undefined
      : "The stage must name its intended Folder.",
  ),
)
export type StagedFolderFile = Schema.Schema.Type<typeof StagedFolderFileSchema>

export const FolderStageHandoffSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.folder-handoff.v1"),
  transferId: Id,
  source: StagedFolderFileSchema,
  accepted: StagedFolderFileSchema,
}).check(
  Schema.makeFilter(({ source, accepted }) =>
    source.bytes === accepted.bytes &&
    canonicalJson(source.integrity) === canonicalJson(accepted.integrity) &&
    canonicalJson(source.target) === canonicalJson(accepted.target) &&
    canonicalJson(source.scope) === canonicalJson(accepted.scope)
      ? undefined
      : "Custody must preserve verified content, target and authority.",
  ),
)
export type FolderStageHandoff = Schema.Schema.Type<
  typeof FolderStageHandoffSchema
>

function scopeResource(value: FolderCallScope) {
  return value.kind === "task" ? value.binding.resource : value.resource
}

export const FolderCommitRequestSchema = Schema.Struct({
  commitId: Digest,
  staged: StagedFolderFileSchema,
})
export const FolderCommitResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("task_change"), changeId: Id }),
  Schema.Struct({
    kind: Schema.Literal("published"),
    file: FolderReadFileSchema.check(
      Schema.makeFilter((file) =>
        file.revision.mode === "volume"
          ? undefined
          : "Only Volumes publish directly.",
      ),
    ),
  }),
])
export const FolderCommitStatusSchema = Schema.Union([
  FolderCommitResultSchema,
  Schema.Struct({
    kind: Schema.Literals(["absent", "pending", "needs_review"]),
  }),
])

export const FolderTransferRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.folder-transfer.v1"),
  transferId: Id,
  scope: FolderCallScopeSchema,
  source: ComputerIdSchema,
  destination: ComputerIdSchema,
  object: Schema.Union([ResolvedFolderFileSchema, StagedFolderFileSchema]),
  range: FolderByteRangeSchema,
  traffic: Schema.Literals(["bulk", "background"]),
}).check(
  Schema.makeFilter(({ scope, object, source, range }) => {
    if ("stageId" in object) {
      if (
        object.computerId !== source ||
        canonicalJson(object.scope) !== canonicalJson(scope)
      )
        return "Stage source or operation mismatch."
    } else if (
      canonicalJson(object.file.folder) !== canonicalJson(scopeResource(scope))
    )
      return "Read scope mismatch."
    const start = BigInt(range.offset)
    const length = BigInt(range.length)
    const end = start + length
    const size = BigInt(object.bytes)
    if (end > size || (length === 0n && size !== 0n))
      return "Invalid byte range."
    if (start === 0n && end === size) return undefined
    if (object.integrity.kind !== "verified_ranges")
      return "A partial transfer requires an authenticated range manifest."
    const chunk = BigInt(object.integrity.chunkBytes)
    return start % chunk === 0n && (end === size || end % chunk === 0n)
      ? undefined
      : "Range must contain complete chunks."
  }),
)
export type FolderTransferRequest = Schema.Schema.Type<
  typeof FolderTransferRequestSchema
>

const maxBoundBytes = 4 * 1024 * 1024
const pageLength = Size.check(Schema.isLessThanOrEqualTo(maxBoundBytes))
const pageRequest = Schema.Struct({
  offset: FolderByteCountSchema,
  length: pageLength.check(Schema.isGreaterThan(0)),
})
export const BoundFolderReadOptionsSchema = Schema.Struct({
  range: Schema.optionalKey(pageRequest),
  revision: Schema.optionalKey(Revision),
})
export const BoundFolderReadSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.bound-folder-read.v1"),
  binding: ResourceBindingStampSchema,
  alias: Id,
  path: Path,
  ...BoundFolderReadOptionsSchema.fields,
})
export const BoundFolderContentSchema = Schema.Struct({
  file: FolderReadFileSchema,
  contentBase64: Schema.String,
  page: Schema.optionalKey(
    Schema.Struct({
      bytes: FolderByteCountSchema,
      offset: FolderByteCountSchema,
      length: pageLength,
    }),
  ),
})

export function boundFolderPage(
  bytes: FolderByteCount,
  { offset, length }: typeof pageRequest.Type,
) {
  const remaining = BigInt(bytes) - BigInt(offset)
  if (remaining < 0n) return undefined
  return {
    bytes,
    offset,
    length: remaining < BigInt(length) ? Number(remaining) : length,
  }
}

export function boundFolderBytes(
  request: typeof BoundFolderReadSchema.Type,
  { file, contentBase64, page }: typeof BoundFolderContentSchema.Type,
) {
  if (
    file.path !== request.path ||
    canonicalJson(file.folder) !== canonicalJson(request.binding.resource) ||
    (request.revision &&
      canonicalJson(request.revision) !== canonicalJson(file.revision)) ||
    contentBase64.length > Math.ceil(maxBoundBytes / 3) * 4
  )
    return undefined
  if (request.range) {
    if (!page) return undefined
    const expected = boundFolderPage(page.bytes, request.range)
    if (
      !expected ||
      expected.offset !== page.offset ||
      expected.length !== page.length
    )
      return undefined
  } else if (page) return undefined
  const body = Base64.decode(contentBase64)
  if (
    Result.isFailure(body) ||
    body.success.byteLength > maxBoundBytes ||
    (page && page.length !== body.success.byteLength) ||
    Base64.encode(body.success) !== contentBase64
  )
    return undefined
  return body.success
}

export const RoomResourcesSchema = Schema.Struct({
  protocol: Schema.Literal(1),
  view: SpaceResourceViewSchema,
})
export const RoomFolderReadSchema = Schema.Struct({
  protocol: Schema.Literal(1),
  request: BoundFolderReadSchema,
})
export const RoomFolderContentSchema = Schema.Struct({
  protocol: Schema.Literal(1),
  content: BoundFolderContentSchema,
  digest: Digest,
})
