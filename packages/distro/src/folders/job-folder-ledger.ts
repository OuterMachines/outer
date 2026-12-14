import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  StagedFolderFileSchema,
  type StagedFolderFile,
  type FolderCommitStatusSchema,
} from "@outer/gate/contracts/space-resources"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq, isNull } from "drizzle-orm"
import { Clock, Effect, Schema } from "effect"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { outerTaskJobFolderCommits as commits } from "#outer/folders/copy-on-edit/schema"
import {
  fileIdentityFailure,
  fileConflict,
  fileMismatch,
  fileReview,
  fileWait,
  sameFileValue,
  type CustodyOutput,
} from "#outer/folders/job-file-identity"

export const stageWrites = makeKeyedPermits()
type StageRow = typeof commits.$inferSelect
const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(StagedFolderFileSchema),
  { onExcessProperty: "error" },
)
export type StageRecord = StageRow & {
  readonly source: StagedFolderFile
  readonly accepted: StagedFolderFile
}
const match = (side: StageRow["side"], commitId: string) =>
  and(eq(commits.side, side), eq(commits.commitId, commitId))

export function recordedStage(row: StageRow) {
  return Effect.gen(function* () {
    const source = yield* decode(row.sourceJson).pipe(
      Effect.mapError(fileReview),
    )
    const accepted = yield* decode(row.acceptedJson).pipe(
      Effect.mapError(fileReview),
    )
    if (
      !sameFileValue(
        { ...source, computerId: accepted.computerId },
        accepted,
      ) ||
      (row.side === "worker" && accepted.computerId !== source.computerId)
    )
      return yield* Effect.fail(fileReview())
    return { ...row, source, accepted } satisfies StageRecord
  })
}

export function stageRecord(
  output: CustodyOutput,
  side: StageRow["side"],
  expected?: StagedFolderFile,
) {
  return Effect.gen(function* () {
    const db = (yield* SqliteGatewayDatabase).db
    const row = yield* db
      .select()
      .from(commits)
      .where(match(side, output.commitId))
      .get()
      .pipe(Effect.mapError(fileWait))
    if (!row) return null
    if (
      row.requestDigest !== output.requestDigest ||
      row.folderId !== output.folder.id ||
      row.taskId !== output.taskId ||
      row.key !== output.key ||
      row.path !== output.target.path ||
      row.alias !== output.alias
    )
      return yield* Effect.fail(
        fileIdentityFailure(
          "The saved output belongs to a different Task, path or binding.",
        ),
      )
    const record = yield* recordedStage(row)
    yield* output.identify(record.source)
    if (expected && !sameFileValue(expected, record.source))
      return yield* Effect.fail(
        fileIdentityFailure(
          "The recorded stage no longer matches its source or accepted custody.",
        ),
      )
    return record
  })
}

export function storeStage(
  output: CustodyOutput,
  side: StageRow["side"],
  source: StagedFolderFile,
  computerId: string,
  abandon = false,
) {
  return Effect.gen(function* () {
    yield* output.identify(source)
    const accepted = { ...source, computerId }
    const db = (yield* SqliteGatewayDatabase).db
    yield* db
      .insert(commits)
      .values({
        side,
        commitId: output.commitId,
        taskId: output.taskId,
        folderId: output.folder.id,
        path: output.target.path,
        alias: output.alias,
        key: output.key,
        requestDigest: output.requestDigest,
        sourceJson: canonicalJson(source),
        acceptedJson: canonicalJson(accepted),
        state: abandon
          ? "abandoned"
          : side === "worker"
            ? "staged"
            : "accepted",
        updatedAt: yield* Clock.currentTimeMillis,
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.mapError(fileReview))
    const row = yield* stageRecord(output, side, source)
    if (!row || !sameFileValue(accepted, row.accepted))
      return yield* Effect.fail(
        fileIdentityFailure(
          "The host could not confirm custody of this exact stage.",
        ),
      )
    return row
  })
}

type Decision =
  | {
      readonly state: "task_change"
      readonly changeId: string
      readonly baseVersionId: string
    }
  | { readonly mergedVersionId: string }
  | { readonly state: "published" | "conflict" | "abandoned" | "released" }
export function recordStageDecision(row: StageRecord, decision: Decision) {
  return Effect.gen(function* () {
    const db = (yield* SqliteGatewayDatabase).db
    const changed = yield* db
      .update(commits)
      .set({ ...decision, updatedAt: yield* Clock.currentTimeMillis })
      .where(
        and(
          match(row.side, row.commitId),
          eq(commits.state, row.state),
          eq(commits.sourceJson, row.sourceJson),
          eq(commits.acceptedJson, row.acceptedJson),
          isNull(commits.mergedVersionId),
        ),
      )
      .returning({ id: commits.commitId })
      .get()
      .pipe(Effect.mapError(fileReview))
    if (!changed) return yield* Effect.fail(fileReview())
    return yield* Effect.void
  })
}
export function stageStatus(
  row: StageRecord | null,
): Effect.Effect<
  typeof FolderCommitStatusSchema.Type,
  ReturnType<typeof fileMismatch>
> {
  if (!row || row.state === "accepted")
    return Effect.succeed({ kind: "absent" })
  if (row.state === "task_change" && row.changeId)
    return Effect.succeed({ kind: "task_change", changeId: row.changeId })
  if (row.state === "published")
    return Effect.succeed({
      kind: "published",
      file: {
        schemaVersion: "outer.folder-file-ref.v1",
        intent: "read",
        folder: row.source.target.folder,
        path: row.path,
        revision: { mode: "volume", revision: row.commitId },
      },
    })
  if (row.state === "conflict") return Effect.fail(fileConflict())
  if (row.state === "abandoned")
    return Effect.fail(
      jobFailure("canceled", "This job output has been abandoned."),
    )
  return Effect.succeed({ kind: "needs_review" })
}

export function taskFileStage(input: {
  readonly taskId: string
  readonly alias: string
  readonly folderId: string
  readonly path: string
  readonly stageId: string
}) {
  return Effect.gen(function* () {
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select({ sourceJson: commits.sourceJson })
      .from(commits)
      .where(
        and(
          match("custodian", input.stageId),
          eq(commits.taskId, input.taskId),
          eq(commits.folderId, input.folderId),
          eq(commits.path, input.path),
          eq(commits.alias, input.alias),
          eq(commits.key, "ordinary-file"),
        ),
      )
      .get()
      .pipe(Effect.mapError(fileWait))
    if (!row)
      return yield* Effect.fail(
        jobFailure("not_found", "No matching stage is available to this Task."),
      )
    return yield* decode(row.sourceJson).pipe(Effect.mapError(fileReview))
  })
}
