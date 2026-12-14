import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { leadDigest } from "@outer/gate/contracts/lead"
import {
  FolderPublishFileSchema,
  TASK_FILE_INLINE_BYTES,
  type LibraryFolderRef,
  type StagedFolderFile,
  type TaskFileMutation,
  type TaskFileResult,
} from "@outer/gate/contracts/space-resources"
import {
  VOLUME_PROVIDER,
  VolumeEntrySchema,
} from "@outer/gate/contracts/volume"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  CHUNK_BYTES,
  byteCount,
  digest,
  manifestDigest,
} from "@outermachines/volume"
import { Effect, Schema, Stream } from "effect"
import * as Base64 from "effect/encoding/Base64"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import {
  fileFailure,
  fileMismatch,
  fileReview,
  sameFileValue,
  type CustodyOutput,
} from "#outer/folders/job-file-identity"
import {
  mergeJobChange,
  sealJobChange,
} from "#outer/folders/job-folder-changes"
import {
  stageRecord,
  stageWrites,
  taskFileStage,
} from "#outer/folders/job-folder-ledger"
import { reconcileJobChange } from "#outer/folders/job-version-history"
import {
  publishJobFile,
  volumeJobStatus,
} from "#outer/folders/job-volume-publication"
import { acceptCustody } from "#outer/folders/volume-custody"
import { validVolumePath } from "#outer/folders/volume"
import { volumeDisk } from "#outer/folders/volume-storage"

type Access = Pick<CustodyOutput, "authorize" | "assertLocal">
const invalid = () =>
  jobFailure(
    "invalid_request",
    "Use a valid relative path, a matching file revision and at most 12 KiB of file contents.",
  )
const conflict = () =>
  jobFailure(
    "conflict",
    "The file changed. Read its current revision before staging again.",
  )

function candidate(mutation: TaskFileMutation, folder: LibraryFolderRef) {
  return Effect.gen(function* () {
    const { scope, operation } = mutation
    const { taskId } = scope.attempt.operationRef
    const { alias, path } = operation
    if (!validVolumePath(path)) return yield* Effect.fail(invalid())
    if (operation.kind !== "folder_stage") {
      const source = yield* taskFileStage({
        taskId,
        alias,
        folderId: folder.id,
        path,
        stageId: operation.stageId,
      })
      if (source.integrity.kind !== "verified_ranges")
        return yield* Effect.fail(fileReview())
      return {
        target: source.target,
        manifest: source.integrity.manifestDigest,
        bytes: source.bytes,
        data: undefined,
      }
    }
    const target = yield* Schema.decodeUnknownEffect(FolderPublishFileSchema, {
      onExcessProperty: "error",
    })({
      schemaVersion: "outer.folder-file-ref.v1",
      intent: "publish",
      folder,
      path,
      expected: operation.expected ?? { kind: "absent" },
    }).pipe(Effect.mapError(invalid))
    const data = yield* Effect.fromResult(
      Base64.decode(operation.contentBase64),
    ).pipe(Effect.mapError(invalid))
    if (
      data.byteLength > TASK_FILE_INLINE_BYTES ||
      Base64.encode(data) !== operation.contentBase64
    )
      return yield* Effect.fail(invalid())
    const bytes = data.byteLength
    const manifest = manifestDigest({
      bytes,
      chunkBytes: CHUNK_BYTES,
      chunks: bytes ? [digest(data)] : [],
    })
    return { target, manifest, bytes, data }
  })
}

function ordinaryOutput(
  actor: ContextIdentityRef,
  mutation: TaskFileMutation,
  folder: LibraryFolderRef,
  access: Access,
) {
  return Effect.gen(function* () {
    const { scope, operation, custodian } = mutation
    const { taskId, rootId } = scope.attempt.operationRef
    const { alias, path } = operation
    const { target, manifest, bytes, data } = yield* candidate(mutation, folder)
    const mode =
      folder.providerId === VOLUME_PROVIDER
        ? ("volume" as const)
        : ("versioned" as const)
    if (
      !sameFileValue(target.folder, folder) ||
      target.path !== path ||
      (target.expected.kind === "revision" &&
        (target.expected.value.mode !== mode ||
          (target.expected.value.mode === "volume" &&
            !Schema.is(VolumeEntrySchema.fields.commitId)(
              target.expected.value.revision,
            )))) ||
      (operation.kind === "folder_merge" && mode !== "versioned") ||
      (operation.kind === "folder_publish" && mode !== "volume")
    )
      return yield* Effect.fail(invalid())
    const requestDigest = leadDigest(
      canonicalJson([
        "outer.task-stage.v1",
        actor,
        taskId,
        rootId,
        scope.binding,
        alias,
        target,
        bytes,
        manifest,
      ]),
    )
    const commitId = leadDigest(
      canonicalJson(["outer.task-stage-commit.v1", requestDigest]),
    )
    if (operation.kind !== "folder_stage" && operation.stageId !== commitId)
      return yield* Effect.fail(
        jobFailure("not_found", "No matching stage is available to this Task."),
      )
    const identify = (source: StagedFolderFile) =>
      Effect.gen(function* () {
        if (
          source.scope.kind !== "task" ||
          source.scope.attempt.operationRef.taskId !== taskId ||
          source.scope.attempt.operationRef.rootId !== rootId ||
          canonicalJson(source.scope.principal) !== canonicalJson(actor) ||
          canonicalJson(source.scope.binding) !==
            canonicalJson(scope.binding) ||
          !sameFileValue(source.target, target) ||
          source.computerId !== custodian ||
          source.stageId !== commitId ||
          source.bytes !== bytes ||
          byteCount(source.bytes) > BigInt(TASK_FILE_INLINE_BYTES) ||
          source.integrity.kind !== "verified_ranges" ||
          source.integrity.chunkBytes !== CHUNK_BYTES ||
          source.integrity.manifestDigest !== manifest
        )
          return yield* Effect.fail(fileMismatch())
        return { commitId, manifestDigest: manifest, bytes }
      })
    const output = {
      ...access,
      actor,
      taskId,
      folder,
      target,
      alias,
      mode,
      requestDigest,
      commitId,
      key: "ordinary-file",
      identify,
    } satisfies CustodyOutput
    const result = {
      stageId: commitId,
      alias,
      path,
      mode,
      bytes,
      manifestDigest: manifest,
    }
    return { output, result, data }
  })
}

export function applyTaskFile(
  actor: ContextIdentityRef,
  mutation: TaskFileMutation,
  access: Access,
) {
  return Effect.gen(function* () {
    const folder = yield* access.authorize("stage")
    const { output, result, data } = yield* ordinaryOutput(
      actor,
      mutation,
      folder,
      access,
    )
    const { commitId } = output
    return yield* stageWrites.withPermit(
      "custodian:" + commitId,
      Effect.gen(function* () {
        const here = yield* output.assertLocal
        yield* output.authorize("stage")
        let row = yield* stageRecord(output, "custodian")
        if (!row) {
          if (!data) return yield* Effect.fail(fileReview())
          const source: StagedFolderFile = {
            scope: mutation.scope,
            target: output.target,
            computerId: here,
            stageId: commitId,
            bytes: result.bytes,
            integrity: {
              kind: "verified_ranges",
              manifestDigest: result.manifestDigest,
              chunkBytes: CHUNK_BYTES,
            },
          }
          const entry = yield* output.identify(source)
          const disk = yield* volumeDisk(actor, folder.id, "job-stages-v1")
          const captured = yield* disk.capture(
            commitId,
            Stream.succeed(data),
            TASK_FILE_INLINE_BYTES,
          )
          if (
            captured.manifestDigest !== entry.manifestDigest ||
            captured.bytes !== entry.bytes
          )
            return yield* Effect.fail(fileReview())
          yield* disk.confirm(entry)
          row = yield* acceptCustody(output, source, here)
        }
        if (row.accepted.computerId !== here)
          return yield* Effect.fail(fileReview())
        if (row.state === "conflict") return yield* Effect.fail(conflict())
        if (output.mode === "versioned") {
          const current = yield* reconcileJobChange(output, row.source, row)
          if (current?.state === "accepted")
            yield* sealJobChange(output, current)
          else if (current?.state !== "task_change")
            return yield* Effect.fail(fileReview())
          if (mutation.operation.kind === "folder_merge") {
            const versionId = yield* mergeJobChange(output)
            return {
              ...result,
              status: "merged",
              versionId,
            } satisfies TaskFileResult
          }
        } else if (mutation.operation.kind === "folder_publish") {
          yield* output.authorize("publish")
          const status =
            (yield* volumeJobStatus(output, row.source, row)) ??
            (yield* publishJobFile(output, row))
          if (status.kind !== "published")
            return yield* Effect.fail(fileReview())
          return {
            ...result,
            status: "published",
            revision: status.file.revision,
          } satisfies TaskFileResult
        } else if (row.state !== "accepted" && row.state !== "published")
          return yield* Effect.fail(fileReview())
        return { ...result, status: "staged" } satisfies TaskFileResult
      }),
    )
  }).pipe(Effect.mapError(fileFailure))
}
