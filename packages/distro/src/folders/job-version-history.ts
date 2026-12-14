import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  SpaceFolderVersionIdSchema,
  type SpaceFolderVersionId,
} from "@outer/gate/contracts/space-folders"
import type { StagedFolderFile } from "@outer/gate/contracts/space-resources"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  fileReview,
  fileWait,
  type CustodyOutput,
} from "#outer/folders/job-file-identity"
import {
  recordStageDecision,
  stageRecord,
  storeStage,
  type StageRecord,
} from "#outer/folders/job-folder-ledger"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SEALED_VERSION_PREFIX } from "#outer/folders/task-version-changes"

const versionId = Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)

export function jobVersionIds(output: CustodyOutput, source: StagedFolderFile) {
  return Effect.gen(function* () {
    yield* output.identify(source)
    const identity = yield* sha256Hex([
      canonicalJson({
        domain: "outer.job-folder-version.v1",
        commitId: output.commitId,
        alias: output.alias,
        requestDigest: output.requestDigest,
        source,
      }),
    ]).pipe(Effect.mapError(fileWait))
    return {
      stage: versionId(SEALED_VERSION_PREFIX + "job:" + identity),
      merge: versionId(
        "folder_version:merge:job:" + identity + ":" + output.folder.id,
      ),
    }
  })
}

function recordedVersion(output: CustodyOutput, id: SpaceFolderVersionId) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const version = yield* repository
      .getVersion(output.actor, id)
      .pipe(
        Effect.catch((error) =>
          error.code === "folder_missing"
            ? Effect.succeed(null)
            : Effect.fail(fileWait()),
        ),
      )
    if (!version) return null
    if (
      version.ref.versionId !== id ||
      version.ref.folderId !== output.folder.id ||
      version.ref.kindId !== output.folder.providerId ||
      version.producerTaskRef?.taskId !== output.taskId ||
      !version.parentVersionRef ||
      version.restoredFromVersionRef !== null
    )
      return yield* Effect.fail(fileReview())
    if (version.state !== "available") return yield* Effect.fail(fileWait())
    return { id, parent: version.parentVersionRef.versionId }
  })
}

export function reconcileJobChange(
  output: CustodyOutput,
  source: StagedFolderFile,
  prior: StageRecord | null,
) {
  return Effect.gen(function* () {
    if (
      prior &&
      (prior.mergedVersionId ||
        (prior.state !== "accepted" && prior.state !== "task_change"))
    )
      return prior
    const ids = yield* jobVersionIds(output, source)
    const sealed = yield* recordedVersion(output, ids.stage)
    const merged = yield* recordedVersion(output, ids.merge)
    if (!sealed) {
      if (merged) return yield* Effect.fail(fileWait())
      return prior
    }
    if (prior?.state === "task_change") {
      if (prior.changeId !== sealed.id || prior.baseVersionId !== sealed.parent)
        return yield* Effect.fail(fileReview())
      if (!merged) return prior
    }
    yield* output.authorize("stage")
    const here = yield* output.assertLocal
    const database = yield* SqliteGatewayDatabase
    return yield* withSqliteTransaction(
      Effect.gen(function* () {
        const row =
          prior ?? (yield* storeStage(output, "custodian", source, here))
        if (row.state === "accepted")
          yield* recordStageDecision(row, {
            state: "task_change",
            changeId: sealed.id,
            baseVersionId: sealed.parent,
          })
        const current = yield* stageRecord(output, "custodian", source)
        if (
          current?.state !== "task_change" ||
          current.changeId !== sealed.id ||
          current.baseVersionId !== sealed.parent ||
          current.accepted.computerId !== here
        )
          return yield* Effect.fail(fileReview())
        if (!merged) return current
        yield* recordStageDecision(current, { mergedVersionId: merged.id })
        return { ...current, mergedVersionId: merged.id }
      }),
      database,
    )
  })
}
