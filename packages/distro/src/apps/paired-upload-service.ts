import { appReachedSpaceId } from "#outer/apps/app-space-reach"
import { bytesOfBase64 } from "#outer/shared/base64"
import { standingSpaceIdOf } from "#outer/spaces/designations"
import { open as openFile } from "node:fs/promises"
import {
  constants as fileConstants,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH,
  APP_UPLOAD_SCHEMA_VERSION,
  type AppUploadCancelResult,
  type AppUploadChunkInput,
  type AppUploadCompleteInput,
  type AppUploadReference,
  type AppUploadReferenceId,
  AppUploadReferenceSchema,
  type AppUploadStartInput,
  type AppUploadStatus,
  AppUploadStatusSchema,
  type AppUploadValidatedReferences,
  AppUploadValidatedReferencesSchema,
  type OwnerPrincipalRef,
  type OwnerUploadStartInput,
} from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  requireVolumeSpace,
  type VolumeSpaceError,
} from "@outer/services/object-store"
import {
  StreamingHash,
  nodeStreamingHashLayer,
} from "@outer/services/streaming-hash"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { and, eq, lte, or } from "drizzle-orm"
import {
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import { durableIdentityPathSegment, sha256Hex } from "../crypto/hash.js"
import { withSqliteTransaction } from "../database/sqlite-transaction.js"
import {
  ContentObjects,
  contentObjectKey,
} from "#outer/content-objects/content-objects"
import { LocalComputerIdentity } from "../computers/local-computer-identity.js"
import { outerRuntimeRoots } from "../runtime/services/plugin-runtime/runtime-paths.js"
import { OuterSpacesRepository } from "../spaces/repository.js"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { standsInSpace } from "#outer/spaces/space-standing"
import {
  pairedUploads,
  pairedUploadChunks,
} from "#outer/database/paired-upload-schema"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const ACTIVE_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000
const UPLOAD_COPIES_WITHOUT_CLONES = 2
const UPLOAD_COPIES_WITH_CLONES = 1
const COMPLETED_UPLOAD_TTL_MS = 7 * 24 * 60 * 60 * 1000

const PairedUploadRecordSchema = Schema.Struct({
  uploadId: Schema.String,
  idempotencyKey: Schema.String,
  personId: Schema.String,
  ownerPrincipal: Schema.Unknown,
  connectionId: Schema.String,
  spaceId: Schema.String,
  spaceSlug: Schema.String,
  fileName: Schema.String,
  mediaType: Schema.String,
  sizeBytes: Schema.Number,
  expectedContentSha256: Schema.NullOr(Schema.String),
  state: Schema.Literals(["active", "completed"]),
  receivedBytes: Schema.Number,
  nextChunkIndex: Schema.Number,
  contentSha256: Schema.NullOr(Schema.String),
  objectRef: Schema.NullOr(
    Schema.Struct({
      store: Schema.Literal("local"),
      key: Schema.String,
      mediaType: Schema.String,
      contentAddress: Schema.String,
    }),
  ),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  completedAt: Schema.NullOr(Schema.String),
  expiresAt: Schema.String,
})

type PairedUploadRecord = Schema.Schema.Type<typeof PairedUploadRecordSchema>

type PairedUploadChunk = {
  readonly uploadId: string
  readonly chunkIndex: number
  readonly offset: number
  readonly byteLength: number
  readonly contentSha256: string
  readonly createdAt: string
}

function uploadRecord(
  row: typeof pairedUploads.$inferSelect,
  spaceSlug: string,
): PairedUploadRecord {
  return Schema.decodeUnknownSync(PairedUploadRecordSchema)({
    uploadId: row.uploadId,
    idempotencyKey: row.idempotencyKey,
    personId: row.personId,
    ownerPrincipal: JSON.parse(row.ownerPrincipalJson),
    connectionId: row.connectionId,
    spaceId: row.spaceId,
    spaceSlug,
    fileName: row.fileName,
    mediaType: row.mediaType,
    sizeBytes: row.sizeBytes,
    expectedContentSha256: row.expectedContentSha256,
    state: row.state,
    receivedBytes: row.receivedBytes,
    nextChunkIndex: row.nextChunkIndex,
    contentSha256: row.contentSha256,
    objectRef: row.objectRefJson ? JSON.parse(row.objectRefJson) : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
    expiresAt: row.expiresAt,
  })
}

function chunkRecord(
  row: typeof pairedUploadChunks.$inferSelect,
): PairedUploadChunk {
  return {
    uploadId: row.uploadId,
    chunkIndex: row.chunkIndex,
    offset: row.offset,
    byteLength: row.byteLength,
    contentSha256: row.contentSha256,
    createdAt: row.createdAt,
  }
}

type PairedUploadRepositoryApi = {
  readonly begin: (
    record: PairedUploadRecord,
  ) => Effect.Effect<
    | { readonly kind: "created"; readonly upload: PairedUploadRecord }
    | { readonly kind: "existing"; readonly upload: PairedUploadRecord }
    | { readonly kind: "conflict" }
  >
  readonly get: (uploadId: string) => Effect.Effect<PairedUploadRecord | null>
  readonly append: (input: {
    readonly uploadId: string
    readonly chunkIndex: number
    readonly offset: number
    readonly byteLength: number
    readonly contentSha256: string
    readonly updatedAt: string
  }) => Effect.Effect<
    | {
        readonly kind: "appended" | "duplicate"
        readonly upload: PairedUploadRecord
      }
    | { readonly kind: "missing" | "conflict" }
  >
  readonly chunks: (
    uploadId: string,
  ) => Effect.Effect<ReadonlyArray<PairedUploadChunk>>
  readonly complete: (input: {
    readonly uploadId: string
    readonly contentSha256: string
    readonly objectRef: NonNullable<PairedUploadRecord["objectRef"]>
    readonly completedAt: string
    readonly expiresAt: string
  }) => Effect.Effect<PairedUploadRecord | null>
  readonly remove: (
    uploadId: string,
  ) => Effect.Effect<PairedUploadRecord | null>
  readonly removeForConnection: (
    connectionId: string,
  ) => Effect.Effect<ReadonlyArray<PairedUploadRecord>>
  readonly removeExpiredActive: (
    now: string,
  ) => Effect.Effect<ReadonlyArray<string>>
}

class PairedUploadRepository extends EffectContext.Service<
  PairedUploadRepository,
  PairedUploadRepositoryApi
>()("@outer/distro/PairedUploadRepository") {}

function sameStart(
  existing: PairedUploadRecord,
  input: PairedUploadRecord,
): boolean {
  return (
    existing.uploadId === input.uploadId &&
    existing.idempotencyKey === input.idempotencyKey &&
    existing.personId === input.personId &&
    existing.connectionId === input.connectionId &&
    existing.spaceId === input.spaceId &&
    existing.fileName === input.fileName &&
    existing.mediaType === input.mediaType &&
    existing.sizeBytes === input.sizeBytes &&
    existing.expectedContentSha256 === input.expectedContentSha256 &&
    JSON.stringify(existing.ownerPrincipal) ===
      JSON.stringify(input.ownerPrincipal)
  )
}

const pairedUploadRepositoryLayer = Layer.effect(
  PairedUploadRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    return PairedUploadRepository.of({
      begin: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const existingRow = yield* db
              .select({
                upload: pairedUploads,
                spaceSlug: outerUserSpaces.slug,
              })
              .from(pairedUploads)
              .innerJoin(
                outerUserSpaces,
                eq(outerUserSpaces.id, pairedUploads.spaceId),
              )
              .where(
                or(
                  eq(pairedUploads.uploadId, input.uploadId),
                  and(
                    eq(pairedUploads.connectionId, input.connectionId),
                    eq(pairedUploads.idempotencyKey, input.idempotencyKey),
                  ),
                ),
              )
              .limit(1)
              .get()
            if (existingRow) {
              const existing = uploadRecord(
                existingRow.upload,
                existingRow.spaceSlug,
              )
              return sameStart(existing, input)
                ? { kind: "existing" as const, upload: existing }
                : { kind: "conflict" as const }
            }
            yield* db.insert(pairedUploads).values({
              uploadId: input.uploadId,
              idempotencyKey: input.idempotencyKey,
              personId: input.personId,
              ownerPrincipalJson: JSON.stringify(input.ownerPrincipal),
              connectionId: input.connectionId,
              spaceId: input.spaceId,
              fileName: input.fileName,
              mediaType: input.mediaType,
              sizeBytes: input.sizeBytes,
              expectedContentSha256: input.expectedContentSha256,
              state: input.state,
              receivedBytes: input.receivedBytes,
              nextChunkIndex: input.nextChunkIndex,
              contentSha256: input.contentSha256,
              objectRefJson: null,
              createdAt: input.createdAt,
              updatedAt: input.updatedAt,
              completedAt: input.completedAt,
              expiresAt: input.expiresAt,
            })
            return { kind: "created" as const, upload: input }
          }),
          sqlite,
        ).pipe(Effect.orDie),
      get: (uploadId) =>
        db
          .select({ upload: pairedUploads, spaceSlug: outerUserSpaces.slug })
          .from(pairedUploads)
          .innerJoin(
            outerUserSpaces,
            eq(outerUserSpaces.id, pairedUploads.spaceId),
          )
          .where(eq(pairedUploads.uploadId, uploadId))
          .limit(1)
          .get()
          .pipe(
            Effect.map((row) =>
              row ? uploadRecord(row.upload, row.spaceSlug) : null,
            ),
            Effect.orDie,
          ),
      append: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const uploadRow = yield* db
              .select({
                upload: pairedUploads,
                spaceSlug: outerUserSpaces.slug,
              })
              .from(pairedUploads)
              .innerJoin(
                outerUserSpaces,
                eq(outerUserSpaces.id, pairedUploads.spaceId),
              )
              .where(eq(pairedUploads.uploadId, input.uploadId))
              .limit(1)
              .get()
            if (!uploadRow) return { kind: "missing" as const }
            const current = uploadRecord(uploadRow.upload, uploadRow.spaceSlug)
            if (current.state !== "active") return { kind: "conflict" as const }
            const existingRow = yield* db
              .select()
              .from(pairedUploadChunks)
              .where(
                and(
                  eq(pairedUploadChunks.uploadId, input.uploadId),
                  eq(pairedUploadChunks.chunkIndex, input.chunkIndex),
                ),
              )
              .limit(1)
              .get()
            if (existingRow) {
              const existing = chunkRecord(existingRow)
              return existing.offset === input.offset &&
                existing.byteLength === input.byteLength &&
                existing.contentSha256 === input.contentSha256
                ? { kind: "duplicate" as const, upload: current }
                : { kind: "conflict" as const }
            }
            if (
              input.chunkIndex !== current.nextChunkIndex ||
              input.offset !== current.receivedBytes ||
              input.byteLength <= 0 ||
              input.byteLength > APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH ||
              current.receivedBytes + input.byteLength > current.sizeBytes
            ) {
              return { kind: "conflict" as const }
            }
            yield* db.insert(pairedUploadChunks).values({
              uploadId: input.uploadId,
              chunkIndex: input.chunkIndex,
              offset: input.offset,
              byteLength: input.byteLength,
              contentSha256: input.contentSha256,
              createdAt: input.updatedAt,
            })
            const receivedBytes = current.receivedBytes + input.byteLength
            const nextChunkIndex = current.nextChunkIndex + 1
            yield* db
              .update(pairedUploads)
              .set({
                receivedBytes,
                nextChunkIndex,
                updatedAt: input.updatedAt,
              })
              .where(eq(pairedUploads.uploadId, input.uploadId))
            return {
              kind: "appended" as const,
              upload: {
                ...current,
                receivedBytes,
                nextChunkIndex,
                updatedAt: input.updatedAt,
              },
            }
          }),
          sqlite,
        ).pipe(Effect.orDie),
      chunks: (uploadId) =>
        db
          .select()
          .from(pairedUploadChunks)
          .where(eq(pairedUploadChunks.uploadId, uploadId))
          .orderBy(pairedUploadChunks.chunkIndex)
          .all()
          .pipe(
            Effect.map((rows) => rows.map(chunkRecord)),
            Effect.orDie,
          ),
      complete: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const row = yield* db
              .select({
                upload: pairedUploads,
                spaceSlug: outerUserSpaces.slug,
              })
              .from(pairedUploads)
              .innerJoin(
                outerUserSpaces,
                eq(outerUserSpaces.id, pairedUploads.spaceId),
              )
              .where(eq(pairedUploads.uploadId, input.uploadId))
              .limit(1)
              .get()
            if (!row) return null
            const current = uploadRecord(row.upload, row.spaceSlug)
            if (current.state === "completed") return current
            yield* db
              .update(pairedUploads)
              .set({
                state: "completed",
                contentSha256: input.contentSha256,
                objectRefJson: JSON.stringify(input.objectRef),
                completedAt: input.completedAt,
                updatedAt: input.completedAt,
                expiresAt: input.expiresAt,
              })
              .where(eq(pairedUploads.uploadId, input.uploadId))
            return {
              ...current,
              state: "completed" as const,
              contentSha256: input.contentSha256,
              objectRef: input.objectRef,
              completedAt: input.completedAt,
              updatedAt: input.completedAt,
              expiresAt: input.expiresAt,
            }
          }),
          sqlite,
        ).pipe(Effect.orDie),
      remove: (uploadId) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const row = yield* db
              .select({
                upload: pairedUploads,
                spaceSlug: outerUserSpaces.slug,
              })
              .from(pairedUploads)
              .innerJoin(
                outerUserSpaces,
                eq(outerUserSpaces.id, pairedUploads.spaceId),
              )
              .where(eq(pairedUploads.uploadId, uploadId))
              .limit(1)
              .get()
            if (!row) return null
            yield* db
              .delete(pairedUploadChunks)
              .where(eq(pairedUploadChunks.uploadId, uploadId))
            yield* db
              .delete(pairedUploads)
              .where(eq(pairedUploads.uploadId, uploadId))
            return uploadRecord(row.upload, row.spaceSlug)
          }),
          sqlite,
        ).pipe(Effect.orDie),
      removeForConnection: (connectionId) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const rows = yield* db
              .select({
                upload: pairedUploads,
                spaceSlug: outerUserSpaces.slug,
              })
              .from(pairedUploads)
              .innerJoin(
                outerUserSpaces,
                eq(outerUserSpaces.id, pairedUploads.spaceId),
              )
              .where(eq(pairedUploads.connectionId, connectionId))
              .all()
            for (const row of rows) {
              yield* db
                .delete(pairedUploadChunks)
                .where(eq(pairedUploadChunks.uploadId, row.upload.uploadId))
            }
            yield* db
              .delete(pairedUploads)
              .where(eq(pairedUploads.connectionId, connectionId))
            return rows.map((row) => uploadRecord(row.upload, row.spaceSlug))
          }),
          sqlite,
        ).pipe(Effect.orDie),
      removeExpiredActive: (now) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const expired = yield* db
              .select({ uploadId: pairedUploads.uploadId })
              .from(pairedUploads)
              .where(
                and(
                  eq(pairedUploads.state, "active"),
                  lte(pairedUploads.expiresAt, now),
                ),
              )
              .all()
            for (const { uploadId } of expired) {
              yield* db
                .delete(pairedUploadChunks)
                .where(eq(pairedUploadChunks.uploadId, uploadId))
              yield* db
                .delete(pairedUploads)
                .where(eq(pairedUploads.uploadId, uploadId))
            }
            return expired.map(({ uploadId }) => uploadId)
          }),
          sqlite,
        ).pipe(Effect.orDie),
    })
  }),
)

export const OWNER_UPLOAD_CONNECTION_ID = "owner-client"

export type PairedUploadAuthority = {
  readonly personId: string
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly connectionId: string
  readonly approvedSpaceIds: ReadonlySet<string> | null
}

export type PairedUploadAttachedFile = {
  readonly fileName: string
  readonly mediaType: string
  readonly sizeBytes: number
  readonly contentSha256: string
}

export class PairedUploadNotFoundError extends Data.TaggedError(
  "PairedUploadNotFoundError",
)<{}> {}

export class PairedUploadConflictError extends Data.TaggedError(
  "PairedUploadConflictError",
)<{
  readonly code:
    | "chunk_conflict"
    | "content_changed"
    | "idempotency_conflict"
    | "incomplete"
  readonly message: string
}> {}

export class PairedUploadPolicyError extends Data.TaggedError(
  "PairedUploadPolicyError",
)<{
  readonly code:
    | "expired"
    | "space_forbidden"
    | "storage_failure"
    | "storage_insufficient"
    | "unsafe_content"
  readonly message: string
}> {}

export class PairedUploadReferenceError extends Data.TaggedError(
  "PairedUploadReferenceError",
)<{
  readonly code:
    | "not_found"
    | "unauthorized"
    | "space_forbidden"
    | "expired"
    | "incomplete"
    | "digest_mismatch"
    | "cross_space"
    | "storage_failure"
  readonly reference: string
  readonly message: string
}> {}

export type PairedUploadServiceApi = {
  readonly start: (
    authority: PairedUploadAuthority,
    input: AppUploadStartInput,
  ) => Effect.Effect<
    AppUploadStatus,
    | PairedUploadConflictError
    | PairedUploadNotFoundError
    | PairedUploadPolicyError
  >
  readonly startInSpace: (
    authority: PairedUploadAuthority,
    uploadId: string,
    input: OwnerUploadStartInput,
  ) => Effect.Effect<
    AppUploadStatus,
    | PairedUploadConflictError
    | PairedUploadNotFoundError
    | PairedUploadPolicyError
  >
  readonly status: (
    authority: PairedUploadAuthority,
    uploadId: string,
  ) => Effect.Effect<
    AppUploadStatus,
    PairedUploadNotFoundError | PairedUploadPolicyError
  >
  readonly append: (
    authority: PairedUploadAuthority,
    uploadId: string,
    input: AppUploadChunkInput,
  ) => Effect.Effect<
    AppUploadStatus,
    | PairedUploadConflictError
    | PairedUploadNotFoundError
    | PairedUploadPolicyError
  >
  readonly complete: (
    authority: PairedUploadAuthority,
    uploadId: string,
    input: AppUploadCompleteInput,
  ) => Effect.Effect<
    AppUploadStatus,
    | PairedUploadConflictError
    | PairedUploadNotFoundError
    | PairedUploadPolicyError
  >
  readonly cancel: (
    authority: PairedUploadAuthority,
    uploadId: string,
  ) => Effect.Effect<AppUploadCancelResult>
  readonly validateReferences: (
    authority: PairedUploadAuthority,
    references: ReadonlyArray<AppUploadReferenceId>,
  ) => Effect.Effect<AppUploadValidatedReferences, PairedUploadReferenceError>
  readonly carry: (input: {
    readonly uploadId: string
    readonly connectionId: string
    readonly personId: string
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly spaceId: string
    readonly spaceSlug: string
    readonly fileName: string
    readonly mediaType: string
    readonly contentSha256: string
    readonly content:
      | { readonly kind: "bytes"; readonly bytes: Uint8Array }
      | { readonly kind: "held"; readonly sizeBytes: number }
  }) => Effect.Effect<void, PairedUploadConflictError | PairedUploadPolicyError>
  readonly hold: (
    authority: PairedUploadAuthority,
    input: {
      readonly uploadId: string
      readonly spaceId: string
      readonly fileName: string
      readonly mediaType: string
      readonly bytes: Uint8Array
    },
  ) => Effect.Effect<
    AppUploadReference,
    | PairedUploadConflictError
    | PairedUploadNotFoundError
    | PairedUploadPolicyError
  >
  readonly release: (uploadId: string) => Effect.Effect<void>
  readonly attachedFile: (input: {
    readonly uploadId: string
    readonly personId: string
    readonly spaceId: string
    readonly contentSha256: string
  }) => Effect.Effect<
    Option.Option<PairedUploadAttachedFile>,
    PairedUploadPolicyError
  >
  readonly purgeConnection: (connectionId: string) => Effect.Effect<void>
}

export class PairedUploadService extends EffectContext.Service<
  PairedUploadService,
  PairedUploadServiceApi
>()("@outer/distro/PairedUploadService") {}

const nowIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString()),
)

function expiresAt(now: string, ttlMs: number) {
  return new Date(Date.parse(now) + ttlMs).toISOString()
}

type UploadCustodian = { readonly computerId: string }

function referenceFor(
  upload: PairedUploadRecord,
  custodian: UploadCustodian,
): AppUploadReference {
  if (
    upload.state !== "completed" ||
    !upload.contentSha256 ||
    !upload.completedAt
  ) {
    throw new Error("Cannot project an incomplete paired upload reference.")
  }
  return Schema.decodeUnknownSync(AppUploadReferenceSchema)({
    schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
    reference: `app-upload:${upload.uploadId}`,
    uploadId: upload.uploadId,
    custodian: { computerId: custodian.computerId },
    spaceSlug: upload.spaceSlug,
    fileName: upload.fileName,
    mediaType: upload.mediaType,
    sizeBytes: upload.sizeBytes,
    contentSha256: upload.contentSha256,
    completedAt: upload.completedAt,
    expiresAt: upload.expiresAt,
  })
}

function statusFor(
  upload: PairedUploadRecord,
  custodian: UploadCustodian,
): AppUploadStatus {
  return Schema.decodeUnknownSync(AppUploadStatusSchema)({
    schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
    uploadId: upload.uploadId,
    state: upload.state,
    custodian: { computerId: custodian.computerId },
    spaceSlug: upload.spaceSlug,
    fileName: upload.fileName,
    mediaType: upload.mediaType,
    sizeBytes: upload.sizeBytes,
    receivedBytes: upload.receivedBytes,
    nextChunkIndex: upload.nextChunkIndex,
    createdAt: upload.createdAt,
    updatedAt: upload.updatedAt,
    expiresAt: upload.expiresAt,
    ...(upload.state === "completed"
      ? { reference: referenceFor(upload, custodian) }
      : {}),
  })
}

function stagingDirectory(path: EffectPath, uploadId: string) {
  return durableIdentityPathSegment(
    "upload",
    "outer.paired-app-upload-staging.v1",
    [uploadId],
  ).pipe(
    Effect.map((segment) =>
      path.join(
        outerRuntimeRoots(path).dataRoot,
        "paired-app-uploads",
        ".staging",
        segment,
      ),
    ),
  )
}

function stagedDataPath(path: EffectPath, uploadId: string) {
  return stagingDirectory(path, uploadId).pipe(
    Effect.map((directory) => path.join(directory, "data")),
  )
}

function writeStagedChunk(input: {
  readonly path: string
  readonly offset: number
  readonly bytes: Uint8Array
}) {
  return Effect.acquireUseRelease(
    Effect.tryPromise(() =>
      openFile(
        input.path,
        fileConstants.O_RDWR | fileConstants.O_CREAT | fileConstants.O_NOFOLLOW,
        0o600,
      ),
    ),
    (handle) =>
      Effect.gen(function* () {
        let written = 0
        while (written < input.bytes.byteLength) {
          const { bytesWritten } = yield* Effect.tryPromise(() =>
            handle.write(
              input.bytes,
              written,
              input.bytes.byteLength - written,
              input.offset + written,
            ),
          )
          if (bytesWritten === 0)
            return yield* Effect.fail(new Error("A write wrote no bytes."))
          written += bytesWritten
        }
        return yield* Effect.void
      }),
    (handle) => Effect.promise(() => handle.close()),
  )
}

const TERABYTE = 1_000_000_000_000
function volumeClones(
  directory: string,
  join: (...parts: Array<string>) => string,
) {
  return Effect.sync(() => {
    mkdirSync(directory, { recursive: true })
    const probe = mkdtempSync(join(directory, ".clone-probe-"))
    try {
      writeFileSync(join(probe, "source"), "outer")
      copyFileSync(
        join(probe, "source"),
        join(probe, "clone"),
        fileConstants.COPYFILE_FICLONE_FORCE,
      )
      return true
    } catch {
      return false
    } finally {
      rmSync(probe, { recursive: true, force: true })
    }
  })
}

const GIGABYTE = 1_000_000_000
const MEGABYTE = 1_000_000

function readableBytes(bytes: number) {
  if (bytes >= TERABYTE) return `${(bytes / TERABYTE).toFixed(1)} TB`
  if (bytes >= GIGABYTE) return `${(bytes / GIGABYTE).toFixed(1)} GB`
  if (bytes >= MEGABYTE) return `${(bytes / MEGABYTE).toFixed(1)} MB`
  return `${Math.max(1, Math.ceil(bytes / 1000))} KB`
}

function roomRefusal(fileName: string, cause: VolumeSpaceError) {
  return cause.code === "storage_insufficient" &&
    cause.requiredBytes !== undefined &&
    cause.availableBytes !== undefined
    ? new PairedUploadPolicyError({
        code: "storage_insufficient",
        message: `This computer has ${readableBytes(cause.availableBytes)} free, and keeping ${fileName} needs ${readableBytes(cause.requiredBytes)}, so it was not sent.`,
      })
    : cause.code === "storage_insufficient"
      ? new PairedUploadPolicyError({
          code: "storage_insufficient",
          message: `This computer lacks the room to keep ${fileName}, so it was not sent.`,
        })
      : new PairedUploadPolicyError({
          code: "storage_failure",
          message: "Upload storage is temporarily unavailable.",
        })
}

function decodeBase64Chunk(value: string) {
  const decoded = bytesOfBase64(value)
  if (Option.isNone(decoded)) {
    return Effect.fail(
      new PairedUploadPolicyError({
        code: "unsafe_content",
        message: "Upload chunk encoding is invalid.",
      }),
    )
  }
  if (
    decoded.value.byteLength === 0 ||
    decoded.value.byteLength > APP_UPLOAD_MAX_CHUNK_BYTE_LENGTH
  ) {
    return Effect.fail(
      new PairedUploadPolicyError({
        code: "unsafe_content",
        message: "Upload chunk exceeds the bounded chunk policy.",
      }),
    )
  }
  return Effect.succeed(decoded.value)
}

export const pairedUploadServiceLayer = Layer.effect(
  PairedUploadService,
  Effect.gen(function* () {
    const repository = yield* PairedUploadRepository
    const database = yield* SqliteGatewayDatabase
    const spaces = yield* OuterSpacesRepository
    const contentObjects = yield* ContentObjects
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const crypto = yield* Crypto.Crypto
    const local = yield* LocalComputerIdentity
    const streamingHash = yield* StreamingHash
    const appends = makeKeyedPermits()

    const uploadsRoot = path.join(
      outerRuntimeRoots(path).dataRoot,
      "paired-app-uploads",
    )

    const custodian = local.current().pipe(
      Effect.mapError(
        () =>
          new PairedUploadPolicyError({
            code: "storage_failure",
            message: "Upload custody identity is temporarily unavailable.",
          }),
      ),
    )

    const storageUnavailable = () =>
      new PairedUploadPolicyError({
        code: "storage_failure",
        message: "Upload storage is temporarily unavailable.",
      })

    const storageCrypto = <A, E>(effect: Effect.Effect<A, E, Crypto.Crypto>) =>
      effect.pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError(storageUnavailable),
      )

    const heldContent = (ref: {
      readonly contentAddress: string
      readonly byteLength: number
    }) =>
      contentObjects.stat(ref.contentAddress).pipe(
        Effect.map(
          (held) =>
            Option.isSome(held) && held.value.byteLength === ref.byteLength,
        ),
        Effect.mapError(storageUnavailable),
      )

    const removeStaging = (uploadId: string) =>
      Effect.gen(function* () {
        const directory = yield* storageCrypto(stagingDirectory(path, uploadId))
        yield* fileSystem.remove(directory, {
          recursive: true,
          force: true,
        })
      }).pipe(Effect.ignore)

    const sweepExpired = Effect.gen(function* () {
      const expired = yield* repository.removeExpiredActive(yield* nowIso)
      yield* Effect.forEach(
        expired,
        (uploadId) => appends.withPermit(uploadId, removeStaging(uploadId)),
        { discard: true },
      )
    })

    const currentOwnedSpace = (
      authority: PairedUploadAuthority,
      named: { readonly slug: string } | { readonly id: string },
    ) =>
      Effect.gen(function* () {
        const approved = authority.approvedSpaceIds
        const spaceId =
          "id" in named
            ? Option.some(named.id)
            : approved === null
              ? yield* standingSpaceIdOf(authority.personId, named.slug).pipe(
                  Effect.provideService(SqliteGatewayDatabase, database),
                )
              : yield* appReachedSpaceId({
                  personId: authority.personId,
                  spaceIds: approved,
                  spaceSlug: named.slug,
                }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
        if (
          Option.isNone(spaceId) ||
          (approved !== null && !approved.has(spaceId.value))
        )
          return null
        const owned = yield* spaces.listUserSpaces(authority.ownerPrincipal)
        const space = owned.find((candidate) => candidate.id === spaceId.value)
        if (space !== undefined) return { id: space.id, slug: space.slug }
        if (
          !(yield* standsInSpace(database, {
            spaceId: spaceId.value,
            contextIdentityId: authority.personId,
          }))
        )
          return null
        return {
          id: spaceId.value,
          slug: (yield* readRulesSpace(database, spaceId.value)).slug,
        }
      }).pipe(Effect.catch(() => Effect.succeed(null)))

    const admitted = (
      authority: PairedUploadAuthority,
      upload: PairedUploadRecord,
    ) =>
      Effect.gen(function* () {
        if (
          upload.personId !== authority.personId ||
          upload.connectionId !== authority.connectionId
        ) {
          return yield* Effect.fail(new PairedUploadNotFoundError())
        }
        if (!(yield* currentOwnedSpace(authority, { id: upload.spaceId }))) {
          yield* repository.remove(upload.uploadId)
          yield* removeStaging(upload.uploadId)
          return yield* Effect.fail(
            new PairedUploadPolicyError({
              code: "space_forbidden",
              message: "Upload Space is no longer authorized.",
            }),
          )
        }
        if (Date.parse(upload.expiresAt) <= (yield* Clock.currentTimeMillis)) {
          yield* repository.remove(upload.uploadId)
          yield* removeStaging(upload.uploadId)
          return yield* Effect.fail(
            new PairedUploadPolicyError({
              code: "expired",
              message: "Upload is no longer available.",
            }),
          )
        }
        return upload
      })

    const copiesKept = yield* Effect.cached(
      volumeClones(uploadsRoot, (...parts) => path.join(...parts)).pipe(
        Effect.map((clones) =>
          clones ? UPLOAD_COPIES_WITH_CLONES : UPLOAD_COPIES_WITHOUT_CLONES,
        ),
      ),
    )

    const roomFor = (fileName: string, bytes: number) =>
      requireVolumeSpace({
        path: uploadsRoot,
        bytes,
        purpose: `Taking the upload ${fileName}`,
      }).pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Effect.mapError((cause) => roomRefusal(fileName, cause)),
      )

    const carry = (input: Parameters<PairedUploadServiceApi["carry"]>[0]) =>
      Effect.gen(function* () {
        const content = input.content
        const sizeBytes =
          content.kind === "bytes"
            ? content.bytes.byteLength
            : content.sizeBytes
        if (content.kind === "bytes") {
          const contentSha256 = `sha256:${yield* storageCrypto(
            sha256Hex([content.bytes]),
          )}`
          if (contentSha256 !== input.contentSha256)
            return yield* new PairedUploadConflictError({
              code: "content_changed",
              message:
                "The carried file's bytes do not match the digest its turn names.",
            })
          if (
            !(yield* heldContent({
              contentAddress: contentSha256,
              byteLength: sizeBytes,
            }))
          ) {
            yield* roomFor(input.fileName, sizeBytes)
            yield* storageCrypto(
              contentObjects.put({
                mediaType: input.mediaType,
                bytes: content.bytes,
              }),
            )
          }
        } else if (
          !(yield* heldContent({
            contentAddress: input.contentSha256,
            byteLength: sizeBytes,
          }))
        )
          return yield* new PairedUploadConflictError({
            code: "incomplete",
            message: "The carried file's bytes are not held on this computer.",
          })
        const now = yield* nowIso
        const started = yield* repository.begin({
          uploadId: input.uploadId,
          idempotencyKey: input.uploadId,
          personId: input.personId,
          ownerPrincipal: input.ownerPrincipal,
          connectionId: input.connectionId,
          spaceId: input.spaceId,
          spaceSlug: input.spaceSlug,
          fileName: input.fileName,
          mediaType: input.mediaType,
          sizeBytes,
          expectedContentSha256: input.contentSha256,
          state: "active",
          receivedBytes: 0,
          nextChunkIndex: 0,
          contentSha256: null,
          objectRef: null,
          createdAt: now,
          updatedAt: now,
          completedAt: null,
          expiresAt: expiresAt(now, ACTIVE_UPLOAD_TTL_MS),
        })
        if (
          started.kind === "conflict" ||
          (started.kind === "existing" &&
            started.upload.expectedContentSha256 !== input.contentSha256)
        )
          return yield* new PairedUploadConflictError({
            code: "idempotency_conflict",
            message: "The carried file's identity already names another file.",
          })
        yield* repository.complete({
          uploadId: input.uploadId,
          contentSha256: input.contentSha256,
          objectRef: {
            store: "local",
            key: contentObjectKey(input.contentSha256),
            mediaType: input.mediaType,
            contentAddress: input.contentSha256,
          },
          completedAt: now,
          expiresAt: expiresAt(now, COMPLETED_UPLOAD_TTL_MS),
        })
        return yield* Effect.void
      })

    const begin = (
      authority: PairedUploadAuthority,
      input: {
        readonly uploadId: string
        readonly idempotencyKey: string
        readonly space: { readonly slug: string } | { readonly id: string }
        readonly fileName: string
        readonly mediaType: string
        readonly sizeBytes: number
        readonly expectedContentSha256: string | undefined
      },
    ) =>
      Effect.gen(function* () {
        const space = yield* currentOwnedSpace(authority, input.space)
        if (input.sizeBytes <= 0 || space === null) {
          return yield* Effect.fail(
            new PairedUploadPolicyError({
              code: "space_forbidden",
              message: "Upload is outside the approved Space.",
            }),
          )
        }
        yield* sweepExpired
        const known = yield* repository.get(input.uploadId)
        if (known === null)
          yield* roomFor(input.fileName, input.sizeBytes * (yield* copiesKept))
        const now = yield* nowIso
        const started = yield* repository.begin({
          uploadId: input.uploadId,
          idempotencyKey: input.idempotencyKey,
          personId: authority.personId,
          ownerPrincipal: authority.ownerPrincipal,
          connectionId: authority.connectionId,
          spaceId: space.id,
          spaceSlug: space.slug,
          fileName: input.fileName,
          mediaType: input.mediaType,
          sizeBytes: input.sizeBytes,
          expectedContentSha256: input.expectedContentSha256 ?? null,
          state: "active",
          receivedBytes: 0,
          nextChunkIndex: 0,
          contentSha256: null,
          objectRef: null,
          createdAt: now,
          updatedAt: now,
          completedAt: null,
          expiresAt: expiresAt(now, ACTIVE_UPLOAD_TTL_MS),
        })
        if (started.kind === "conflict") {
          return yield* Effect.fail(
            new PairedUploadConflictError({
              code: "idempotency_conflict",
              message:
                "Upload identity or idempotency key was reused with different metadata.",
            }),
          )
        }
        return statusFor(
          yield* admitted(authority, started.upload),
          yield* custodian,
        )
      })

    const verifiedStaging = (
      upload: PairedUploadRecord,
      chunks: ReadonlyArray<PairedUploadChunk>,
      dataPath: string,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const gone = new PairedUploadConflictError({
            code: "incomplete",
            message:
              "The upload's received bytes are no longer all on this computer; send the file again.",
          })
          const info = yield* fileSystem.stat(dataPath).pipe(Effect.option)
          if (
            Option.isNone(info) ||
            info.value.type !== "File" ||
            Number(info.value.size) !== upload.sizeBytes
          )
            return yield* gone
          const file = yield* fileSystem
            .open(dataPath, { flag: "r" })
            .pipe(Effect.mapError(storageUnavailable))
          const whole = yield* streamingHash.makeSha256.pipe(
            Effect.mapError(storageUnavailable),
          )
          for (const chunk of chunks) {
            const piece = yield* streamingHash.makeSha256.pipe(
              Effect.mapError(storageUnavailable),
            )
            let left = chunk.byteLength
            while (left > 0) {
              const read = yield* file
                .readAlloc(left)
                .pipe(Effect.mapError(storageUnavailable))
              if (Option.isNone(read) || read.value.byteLength === 0)
                return yield* gone
              yield* piece
                .update(read.value)
                .pipe(Effect.mapError(storageUnavailable))
              yield* whole
                .update(read.value)
                .pipe(Effect.mapError(storageUnavailable))
              left -= read.value.byteLength
            }
            const pieceDigest = yield* piece.finalize.pipe(
              Effect.mapError(storageUnavailable),
            )
            if (`sha256:${Hex.encode(pieceDigest)}` !== chunk.contentSha256)
              return yield* new PairedUploadConflictError({
                code: "content_changed",
                message:
                  "A received part of the upload no longer matches what arrived; send the file again.",
              })
          }
          const wholeDigest = yield* whole.finalize.pipe(
            Effect.mapError(storageUnavailable),
          )
          return `sha256:${Hex.encode(wholeDigest)}`
        }),
      )

    return PairedUploadService.of({
      start: (authority, input) =>
        begin(authority, {
          uploadId: input.uploadId,
          idempotencyKey: input.idempotencyKey,
          space: { slug: input.spaceSlug },
          fileName: input.fileName,
          mediaType: input.mediaType,
          sizeBytes: input.sizeBytes,
          expectedContentSha256: input.expectedContentSha256,
        }),
      startInSpace: (authority, uploadId, input) =>
        begin(authority, {
          uploadId,
          idempotencyKey: uploadId,
          space: { id: input.spaceId },
          fileName: input.fileName,
          mediaType: input.mediaType,
          sizeBytes: input.sizeBytes,
          expectedContentSha256: input.expectedContentSha256,
        }),
      status: (authority, uploadId) =>
        Effect.gen(function* () {
          const upload = yield* repository.get(uploadId)
          if (!upload) {
            return yield* Effect.fail(new PairedUploadNotFoundError())
          }
          return statusFor(yield* admitted(authority, upload), yield* custodian)
        }),
      append: (authority, uploadId, input) =>
        appends.withPermit(
          uploadId,
          Effect.gen(function* () {
            const upload = yield* repository.get(uploadId)
            if (!upload) {
              return yield* Effect.fail(new PairedUploadNotFoundError())
            }
            yield* admitted(authority, upload)
            if (upload.state !== "active") {
              return yield* Effect.fail(
                new PairedUploadConflictError({
                  code: "chunk_conflict",
                  message: "Completed uploads cannot accept more chunks.",
                }),
              )
            }
            const bytes = yield* decodeBase64Chunk(input.dataBase64)
            const contentSha256 = `sha256:${yield* storageCrypto(
              sha256Hex([bytes]),
            )}`
            if (input.chunkSha256 && input.chunkSha256 !== contentSha256) {
              return yield* Effect.fail(
                new PairedUploadConflictError({
                  code: "content_changed",
                  message: "Upload chunk content does not match its digest.",
                }),
              )
            }
            if (
              input.chunkIndex === upload.nextChunkIndex &&
              input.offset === upload.receivedBytes &&
              upload.receivedBytes + bytes.byteLength <= upload.sizeBytes
            ) {
              const dataPath = yield* storageCrypto(
                stagedDataPath(path, uploadId),
              )
              yield* fileSystem
                .makeDirectory(path.dirname(dataPath), { recursive: true })
                .pipe(Effect.mapError(storageUnavailable))
              yield* writeStagedChunk({
                path: dataPath,
                offset: input.offset,
                bytes,
              }).pipe(Effect.mapError(storageUnavailable))
            }
            const appended = yield* repository.append({
              uploadId,
              chunkIndex: input.chunkIndex,
              offset: input.offset,
              byteLength: bytes.byteLength,
              contentSha256,
              updatedAt: yield* nowIso,
            })
            if (appended.kind !== "appended" && appended.kind !== "duplicate") {
              return yield* Effect.fail(
                new PairedUploadConflictError({
                  code: "chunk_conflict",
                  message:
                    "Upload chunks must resume at the exact next index and byte offset.",
                }),
              )
            }
            return statusFor(appended.upload, yield* custodian)
          }),
        ),
      complete: (authority, uploadId, input) =>
        appends.withPermit(
          uploadId,
          Effect.gen(function* () {
            const found = yield* repository.get(uploadId)
            if (!found) {
              return yield* Effect.fail(new PairedUploadNotFoundError())
            }
            const upload = yield* admitted(authority, found)
            if (upload.state === "completed") {
              if (
                input.expectedContentSha256 &&
                input.expectedContentSha256 !== upload.contentSha256
              ) {
                return yield* Effect.fail(
                  new PairedUploadConflictError({
                    code: "content_changed",
                    message:
                      "Completed upload content differs from the requested digest.",
                  }),
                )
              }
              return statusFor(upload, yield* custodian)
            }
            if (upload.receivedBytes !== upload.sizeBytes) {
              return yield* Effect.fail(
                new PairedUploadConflictError({
                  code: "incomplete",
                  message: "Upload has not received its declared byte length.",
                }),
              )
            }
            const chunks = yield* repository.chunks(uploadId)
            let expectedOffset = 0
            for (const [index, chunk] of chunks.entries()) {
              if (
                chunk.chunkIndex !== index ||
                chunk.offset !== expectedOffset
              ) {
                return yield* Effect.fail(
                  new PairedUploadConflictError({
                    code: "incomplete",
                    message: "Upload chunks are not contiguous.",
                  }),
                )
              }
              expectedOffset += chunk.byteLength
            }
            if (expectedOffset !== upload.sizeBytes) {
              return yield* Effect.fail(
                new PairedUploadConflictError({
                  code: "incomplete",
                  message: "Upload chunks do not match the declared size.",
                }),
              )
            }
            const dataPath = yield* storageCrypto(
              stagedDataPath(path, uploadId),
            )
            const verified = yield* verifiedStaging(
              upload,
              chunks,
              dataPath,
            ).pipe(
              Effect.tapError((cause) =>
                cause instanceof PairedUploadConflictError
                  ? repository
                      .remove(uploadId)
                      .pipe(Effect.andThen(removeStaging(uploadId)))
                  : Effect.void,
              ),
            )
            const expected =
              input.expectedContentSha256 ?? upload.expectedContentSha256
            if (expected !== null && expected !== verified) {
              yield* repository.remove(uploadId)
              yield* removeStaging(uploadId)
              return yield* Effect.fail(
                new PairedUploadConflictError({
                  code: "content_changed",
                  message:
                    "Completed upload content does not match its declared digest or size.",
                }),
              )
            }
            const stored = yield* contentObjects
              .adoptVerified({
                path: dataPath,
                mediaType: upload.mediaType,
                contentAddress: verified,
                byteLength: upload.sizeBytes,
              })
              .pipe(Effect.mapError(storageUnavailable))
            const completedAt = yield* nowIso
            const completed = yield* repository.complete({
              uploadId,
              contentSha256: stored.contentAddress,
              objectRef: {
                store: "local",
                key: contentObjectKey(stored.contentAddress),
                mediaType: upload.mediaType,
                contentAddress: stored.contentAddress,
              },
              completedAt,
              expiresAt: expiresAt(completedAt, COMPLETED_UPLOAD_TTL_MS),
            })
            if (!completed) {
              return yield* Effect.fail(new PairedUploadNotFoundError())
            }
            yield* removeStaging(uploadId)
            return statusFor(completed, yield* custodian)
          }),
        ),
      cancel: (authority, uploadId) =>
        appends.withPermit(
          uploadId,
          Effect.gen(function* () {
            const upload = yield* repository.get(uploadId)
            if (
              upload &&
              upload.personId === authority.personId &&
              upload.connectionId === authority.connectionId
            ) {
              yield* repository.remove(uploadId)
              yield* removeStaging(uploadId)
            }
            return {
              schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
              cancelled: true,
              uploadId,
            }
          }),
        ),
      validateReferences: (authority, references) =>
        Effect.gen(function* () {
          const computer = yield* custodian.pipe(
            Effect.mapError(
              (cause) =>
                new PairedUploadReferenceError({
                  code: "storage_failure",
                  reference: references[0] ?? "",
                  message: cause.message,
                }),
            ),
          )
          const validated = yield* Effect.forEach(references, (reference) =>
            Effect.gen(function* () {
              const refuse = (
                code: PairedUploadReferenceError["code"],
                message: string,
              ) =>
                Effect.fail(
                  new PairedUploadReferenceError({ code, reference, message }),
                )
              const uploadId = reference.slice("app-upload:".length)
              const upload = yield* repository.get(uploadId)
              if (!upload)
                return yield* refuse(
                  "not_found",
                  "Upload reference is unknown to this custodian.",
                )
              if (
                upload.personId !== authority.personId ||
                upload.connectionId !== authority.connectionId
              )
                return yield* refuse(
                  "unauthorized",
                  "Upload reference belongs to a different paired connection.",
                )
              const admittedUpload = yield* admitted(authority, upload).pipe(
                Effect.mapError((cause) =>
                  cause instanceof PairedUploadPolicyError
                    ? new PairedUploadReferenceError({
                        code:
                          cause.code === "expired"
                            ? "expired"
                            : cause.code === "space_forbidden"
                              ? "space_forbidden"
                              : "storage_failure",
                        reference,
                        message: cause.message,
                      })
                    : cause instanceof PairedUploadNotFoundError
                      ? new PairedUploadReferenceError({
                          code: "unauthorized",
                          reference,
                          message:
                            "Upload reference belongs to a different paired connection.",
                        })
                      : new PairedUploadReferenceError({
                          code: "storage_failure",
                          reference,
                          message: "Upload custody state is unavailable.",
                        }),
                ),
              )
              if (
                admittedUpload.state !== "completed" ||
                !admittedUpload.objectRef ||
                !admittedUpload.contentSha256
              )
                return yield* refuse(
                  "incomplete",
                  "Upload reference has not completed at its custodian.",
                )
              const held = yield* heldContent({
                contentAddress: admittedUpload.objectRef.contentAddress,
                byteLength: admittedUpload.sizeBytes,
              }).pipe(
                Effect.mapError(
                  () =>
                    new PairedUploadReferenceError({
                      code: "storage_failure",
                      reference,
                      message: "Upload custody bytes are unavailable.",
                    }),
                ),
              )
              if (
                !held ||
                admittedUpload.objectRef.contentAddress !==
                  admittedUpload.contentSha256
              )
                return yield* refuse(
                  "digest_mismatch",
                  "Upload custody bytes no longer match the completed digest.",
                )
              return referenceFor(admittedUpload, computer)
            }),
          )
          const spaceSlugs = new Set(validated.map((entry) => entry.spaceSlug))
          if (spaceSlugs.size > 1)
            return yield* Effect.fail(
              new PairedUploadReferenceError({
                code: "cross_space",
                reference: references[0] ?? "",
                message: "Upload references must belong to one Space.",
              }),
            )
          return Schema.decodeUnknownSync(AppUploadValidatedReferencesSchema)({
            schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
            custodian: { computerId: computer.computerId },
            references: validated,
          })
        }),
      carry,
      hold: (authority, input) =>
        Effect.gen(function* () {
          const space = yield* currentOwnedSpace(authority, {
            id: input.spaceId,
          })
          if (space === null || input.bytes.byteLength === 0)
            return yield* new PairedUploadPolicyError({
              code: "space_forbidden",
              message: "Upload is outside the approved Space.",
            })
          yield* carry({
            uploadId: input.uploadId,
            connectionId: authority.connectionId,
            personId: authority.personId,
            ownerPrincipal: authority.ownerPrincipal,
            spaceId: space.id,
            spaceSlug: space.slug,
            fileName: input.fileName,
            mediaType: input.mediaType,
            contentSha256: `sha256:${yield* storageCrypto(
              sha256Hex([input.bytes]),
            )}`,
            content: { kind: "bytes", bytes: input.bytes },
          })
          const held = yield* repository.get(input.uploadId)
          if (!held) return yield* new PairedUploadNotFoundError()
          return referenceFor(
            yield* admitted(authority, held),
            yield* custodian,
          )
        }),
      release: (uploadId) =>
        appends.withPermit(
          uploadId,
          repository
            .remove(uploadId)
            .pipe(Effect.andThen(removeStaging(uploadId))),
        ),
      attachedFile: (input) =>
        Effect.gen(function* () {
          const upload = yield* repository.get(input.uploadId)
          if (
            !upload ||
            upload.state !== "completed" ||
            upload.objectRef === null ||
            upload.personId !== input.personId ||
            upload.spaceId !== input.spaceId ||
            upload.contentSha256 !== input.contentSha256
          )
            return Option.none()
          if (
            upload.objectRef.contentAddress !== upload.contentSha256 ||
            !(yield* heldContent({
              contentAddress: upload.objectRef.contentAddress,
              byteLength: upload.sizeBytes,
            }))
          )
            return yield* new PairedUploadPolicyError({
              code: "storage_failure",
              message: "Upload custody bytes no longer match their digest.",
            })
          return Option.some({
            fileName: upload.fileName,
            mediaType: upload.mediaType,
            sizeBytes: upload.sizeBytes,
            contentSha256: upload.contentSha256,
          })
        }),
      purgeConnection: (connectionId) =>
        Effect.gen(function* () {
          const removed = yield* repository.removeForConnection(connectionId)
          yield* Effect.forEach(
            removed,
            (upload) =>
              appends.withPermit(
                upload.uploadId,
                removeStaging(upload.uploadId),
              ),
            { discard: true },
          )
        }),
    })
  }),
).pipe(
  Layer.provide(pairedUploadRepositoryLayer),
  Layer.provide(BunFileSystem.layer),
  Layer.provide(BunPath.layer),
  Layer.provide(nodeStreamingHashLayer),
)
