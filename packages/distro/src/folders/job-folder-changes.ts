import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  SpaceFolderError,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import { foldedFolderPath } from "@outer/services/sandbox"
import { Effect, Option } from "effect"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { FolderMerge } from "#outer/folders/folder-merge"
import { JobFolderDecision } from "#outer/folders/folder-merge-authority"
import {
  fileFailure,
  fileConflict,
  fileMismatch,
  fileReview,
  fileWait,
  sameFileValue,
  type CustodyOutput,
} from "#outer/folders/job-file-identity"
import {
  recordStageDecision,
  stageRecord,
  stageStatus,
  type StageRecord,
} from "#outer/folders/job-folder-ledger"
import { jobVersionIds } from "#outer/folders/job-version-history"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { manifestAddressOf } from "#outer/folders/space-folder-files"
import { volumeDisk } from "#outer/folders/volume-storage"

const dispatchId = (output: CustodyOutput) => "job:" + output.commitId
function checkedHead(output: CustodyOutput) {
  return Effect.gen(function* () {
    const { actor, folder, target } = output
    const head = yield* (yield* SpaceFolderRepository)
      .head(actor, folder.id)
      .pipe(Effect.mapError(fileWait))
    if (
      Option.isNone(manifestAddressOf(head)) ||
      head.ref.kindId !== folder.providerId
    )
      return yield* Effect.fail(
        jobFailure(
          "unsupported",
          "The job requires an immutable managed Folder.",
        ),
      )
    const runtime = yield* SpaceFolderRuntimeService
    const parts = target.path.split("/")
    if (
      parts.some(
        (part) =>
          [".git", ".jj", ".outer"].includes(foldedFolderPath(part)) ||
          /[. ]$/u.test(part) ||
          /[\u0000-\u001F]/u.test(part),
      )
    )
      return yield* Effect.fail(fileMismatch())
    const replace = target.expected.kind === "revision"
    if (
      target.expected.kind === "revision" &&
      (target.expected.value.mode !== "versioned" ||
        !sameFileValue(head.ref, target.expected.value.version))
    )
      return yield* Effect.fail(fileConflict())
    let prefix = ""
    for (let i = 0; i < parts.length; i++) {
      const entries = yield* runtime
        .committedDirectory(head, prefix)
        .pipe(Effect.mapError(fileWait))
      if (!entries) return yield* Effect.fail(fileWait())
      const name = parts[i]!
      const matching = entries.filter(
        (entry) => foldedFolderPath(entry.name) === foldedFolderPath(name),
      )
      const [entry] = matching
      if (!entry) {
        if (replace) return yield* Effect.fail(fileConflict())
        return head
      }
      if (
        matching.length !== 1 ||
        entry.name !== name ||
        (i === parts.length - 1
          ? !replace || entry.kind !== "file"
          : entry.kind !== "directory")
      )
        return yield* Effect.fail(fileConflict())
      prefix = prefix ? prefix + "/" + name : name
    }
    return head
  })
}

function decision(
  output: CustodyOutput,
  row: StageRecord,
  base: SpaceFolderVersion,
  phase: "stage" | "merge",
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const { actor, taskId, folder } = output
    const folderId = folder.id
    const versionId = (yield* jobVersionIds(output, row.source))[phase]
    const refused = () =>
      new SpaceFolderError({
        code: "folder_authorization_denied",
        folderId,
        message: "The approved output, Folder or Task authority has changed.",
      })
    const verify = Effect.gen(function* () {
      yield* output.authorize(phase)
      yield* output.assertLocal
      const head = yield* checkedHead(output)
      if (!sameFileValue(head.ref, base.ref))
        return yield* Effect.fail(fileConflict())
      return yield* Effect.void
    }).pipe(Effect.mapError(refused))
    const context = yield* Effect.context<Effect.Services<typeof verify>>()
    const record = (version: SpaceFolderVersion) =>
      Effect.gen(function* () {
        if (
          version.ref.folderId !== folderId ||
          version.ref.versionId !== versionId ||
          version.parentVersionRef?.versionId !== base.ref.versionId
        )
          return yield* Effect.fail(refused())
        yield* recordStageDecision(
          row,
          phase === "stage"
            ? {
                state: "task_change",
                changeId: version.ref.versionId,
                baseVersionId: base.ref.versionId,
              }
            : { mergedVersionId: version.ref.versionId },
        ).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.mapError(refused),
        )
        return yield* Effect.void
      })
    return {
      actor,
      taskId,
      folderId,
      phase,
      versionId,
      record,
      verify: verify.pipe(Effect.provide(context)),
    }
  })
}

export function sealJobChange(output: CustodyOutput, row: StageRecord) {
  return Effect.scoped(
    Effect.gen(function* () {
      if (output.mode !== "versioned" || row.state !== "accepted")
        return yield* Effect.fail(fileMismatch())
      yield* output.authorize("stage")
      const base = yield* checkedHead(output).pipe(
        Effect.tapError((error) =>
          error.code === "conflict"
            ? recordStageDecision(row, { state: "conflict" })
            : Effect.void,
        ),
      )
      const entry = yield* output.identify(row.source)
      const disk = yield* volumeDisk(
        output.actor,
        output.folder.id,
        "job-stages-v1",
      )
      yield* disk.capacity(entry.bytes)
      const path = output.target.path
      const files = yield* disk.writeContents(entry, path)
      const runtime = yield* SpaceFolderRuntimeService
      const grant = yield* decision(output, row, base, "stage")
      const sealed = yield* runtime
        .commitTaskFiles(output.actor, {
          taskId: output.taskId,
          copyId: dispatchId(output),
          title: "Job output " + output.key,
          base: base.ref,
          parent: base.ref,
          files,
          written: [{ path, executable: false }],
          removed: [],
        })
        .pipe(
          Effect.provideService(JobFolderDecision, grant),
          Effect.mapError(fileReview),
        )
      if (!sealed.sealedVersionId)
        return yield* Effect.fail(
          jobFailure(
            "conflict",
            "The output is identical to the destination. No change was sealed.",
          ),
        )
      const committed = yield* stageRecord(output, "custodian", row.source)
      if (!committed || committed.changeId !== sealed.sealedVersionId)
        return yield* Effect.fail(fileReview())
      return yield* stageStatus(committed)
    }),
  ).pipe(Effect.mapError(fileFailure))
}

export function mergeJobChange(output: CustodyOutput) {
  return Effect.gen(function* () {
    const here = yield* output.assertLocal
    yield* output.authorize("merge")
    const row = yield* stageRecord(output, "custodian")
    if (
      !row ||
      row.accepted.computerId !== here ||
      row.state !== "task_change" ||
      !row.baseVersionId ||
      !row.changeId ||
      output.mode !== "versioned"
    )
      return yield* Effect.fail(fileReview())
    if (row.mergedVersionId) return row.mergedVersionId
    const base = yield* checkedHead(output)
    const grant = yield* decision(output, row, base, "merge")
    const merger = yield* FolderMerge
    const result = yield* merger
      .merge({
        taskId: output.taskId,
        copies: [
          {
            copyId: dispatchId(output),
            folderId: row.folderId,
            computerId: here,
            baseVersionId: row.baseVersionId,
            sealedVersionId: row.changeId,
          },
        ],
      })
      .pipe(
        Effect.provideService(JobFolderDecision, grant),
        Effect.mapError(fileReview),
      )
    if (result.outcome === "conflict") return yield* Effect.fail(fileConflict())
    const committed = yield* stageRecord(output, "custodian", row.source)
    if (!committed?.mergedVersionId) return yield* Effect.fail(fileReview())
    return committed.mergedVersionId
  })
}
