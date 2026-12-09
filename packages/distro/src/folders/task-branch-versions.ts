import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import type { SealedEditCopy, TaskView } from "@outer/gate/contracts/task"
import { Clock, Effect, Option, Schema } from "effect"
import { liveUsesOf } from "#outer/folders/copy-on-edit/copies"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  type BranchVersion,
  type BranchVersionMade,
  branchVersionName,
  branchVersionNamed,
  branchVersionsOf,
  keepBranchVersions,
  lastBranchVersion,
  releaseBranchVersions,
} from "#outer/folders/branch-versions"
import { FolderMergeRefused } from "#outer/folders/folder-merge-types"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import type { BranchVersionKind } from "#outer/folders/task-version-schema"
import { TaskQueryService } from "#outer/task/queries/service"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"

const decodeFolderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)
const decodeVersionId = Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)

export type ListedBranchVersion = {
  readonly name: string
  readonly number: number
  readonly kind: BranchVersionKind
  readonly note: string | null
  readonly turn: number | null
  readonly madeAt: string
  readonly folders: ReadonlyArray<{
    readonly folderId: string
    readonly versionId: string
    readonly baseVersionId: string
    readonly filesChanged: number | null
  }>
}

type SavedBranchVersion = {
  readonly name: string
  readonly number: number
  readonly folders: ReadonlyArray<BranchVersionMade>
}

function refusedWith(message: string) {
  return (cause: unknown) =>
    cause instanceof FolderMergeRefused
      ? cause
      : new FolderMergeRefused({
          code: "failed",
          message:
            cause instanceof Error && cause.message !== ""
              ? cause.message
              : message,
          cause,
        })
}

export const makeTaskBranchVersions = Effect.gen(function* () {
  const runtime = yield* SpaceFolderRuntimeService
  const queries = yield* TaskQueryService
  const local = yield* LocalComputerIdentity
  const database = yield* SqliteGatewayDatabase
  const stored = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    effect.pipe(Effect.provideService(SqliteGatewayDatabase, database))
  const now = Clock.currentTimeMillis.pipe(
    Effect.map((millis) => new Date(millis).toISOString()),
  )

  const titleOf = (task: Pick<TaskView, "taskId" | "title">) =>
    redactCredentialTextForModel(task.title ?? `Version of ${task.taskId}`)

  const branchFolders = (taskId: string) =>
    Effect.gen(function* () {
      const here = (yield* local.current()).computerId
      return [
        ...new Set(
          (yield* stored(liveUsesOf(taskId)))
            .filter(
              (use) =>
                use.computerId === here &&
                (use.scope === "task" || use.scope === "held"),
            )
            .map((use) => use.folderId),
        ),
      ].toSorted()
    })

  const turnOf = (task: Pick<TaskView, "attempts">, attemptId: string | null) =>
    attemptId === null
      ? null
      : (() => {
          const at = task.attempts.findIndex(
            (attempt) => attempt.attemptId === attemptId,
          )
          return at < 0 ? null : at + 1
        })()

  const madeOf = (sealed: {
    readonly folderId: string
    readonly baseVersionId: string
    readonly sealedVersionId: string | null
  }): BranchVersionMade => ({
    folderId: sealed.folderId,
    versionId: sealed.sealedVersionId ?? sealed.baseVersionId,
    baseVersionId: sealed.baseVersionId,
  })

  const sealFolders = (
    task: Pick<TaskView, "taskId" | "title">,
    folderIds: ReadonlyArray<string>,
  ) =>
    Effect.forEach(folderIds, (folderId) =>
      runtime
        .versionOfBranch({
          taskId: task.taskId,
          folderId: decodeFolderId(folderId),
          title: titleOf(task),
        })
        .pipe(
          Effect.map((sealed) => (sealed === null ? [] : [madeOf(sealed)])),
        ),
    ).pipe(Effect.map((made) => made.flat()))

  const keep = (input: {
    readonly taskId: string
    readonly kind: BranchVersionKind
    readonly note: string | null
    readonly turn: number | null
    readonly made: ReadonlyArray<BranchVersionMade>
  }) =>
    Effect.gen(function* () {
      const number = yield* stored(
        keepBranchVersions({ ...input, at: yield* now }),
      )
      return {
        name: branchVersionName(number),
        number,
        folders: input.made,
      } satisfies SavedBranchVersion
    })

  const save = (input: {
    readonly task: Pick<TaskView, "taskId" | "title" | "attempts">
    readonly folderIds: ReadonlyArray<string> | undefined
    readonly note: string | null
    readonly attemptId: string | null
    readonly kind: Extract<BranchVersionKind, "saved" | "before_restore">
  }) =>
    Effect.gen(function* () {
      const held = yield* branchFolders(input.task.taskId)
      const folderIds = input.folderIds ?? held
      const made = yield* sealFolders(
        input.task,
        folderIds.filter((folderId) => held.includes(folderId)),
      )
      if (made.length === 0) return null
      const saved = yield* keep({
        taskId: input.task.taskId,
        kind: input.kind,
        note: input.note,
        turn: turnOf(input.task, input.attemptId),
        made,
      })
      return saved
    }).pipe(
      Effect.mapError(refusedWith("A version of your branch was not made.")),
      Effect.withSpan("task_versions.save"),
    )

  const changedSince = (made: BranchVersionMade, last: BranchVersion | null) =>
    Effect.gen(function* () {
      const since = last?.versionId ?? made.baseVersionId
      if (since === made.versionId) return false
      const paths = yield* runtime
        .versionChangedPaths(
          decodeFolderId(made.folderId),
          decodeVersionId(since),
          decodeVersionId(made.versionId),
        )
        .pipe(Effect.orElseSucceed(() => Option.none()))
      return Option.isNone(paths) || paths.value.length > 0
    })

  const recordChanged = (input: {
    readonly taskId: string
    readonly kind: Extract<
      BranchVersionKind,
      "turn_end" | "merge" | "hand_over"
    >
    readonly attemptId: string | null
    readonly sealed: ReadonlyArray<SealedEditCopy>
  }) =>
    Effect.gen(function* () {
      const made: Array<BranchVersionMade> = []
      for (const sealed of input.sealed) {
        if (sealed.sealedVersionId === null) continue
        const each = madeOf(sealed)
        const last = yield* stored(
          lastBranchVersion({ taskId: input.taskId, folderId: each.folderId }),
        )
        if (yield* changedSince(each, last)) made.push(each)
      }
      if (made.length === 0) return null
      const task = yield* queries.getTask(input.taskId)
      return yield* keep({
        taskId: input.taskId,
        kind: input.kind,
        note: null,
        turn: Option.isNone(task) ? null : turnOf(task.value, input.attemptId),
        made,
      })
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "A version of a Task's branch was not recorded; the next turn's end records one.",
          { taskId: input.taskId, kind: input.kind, cause },
        ),
      ),
      Effect.withSpan("task_versions.record"),
    )

  const listed = (input: {
    readonly taskId: string
    readonly folderIds: ReadonlyArray<string> | undefined
  }) =>
    Effect.gen(function* () {
      const rows = yield* stored(branchVersionsOf(input))
      const numbers = [...new Set(rows.map((row) => row.number))]
      return yield* Effect.forEach(
        numbers,
        (number) =>
          Effect.gen(function* () {
            const of = rows.filter((row) => row.number === number)
            const [first] = of
            const folders = yield* Effect.forEach(of, (row) =>
              row.versionId === row.baseVersionId
                ? Effect.succeed({ ...row, filesChanged: 0 })
                : runtime
                    .versionChangedPaths(
                      decodeFolderId(row.folderId),
                      decodeVersionId(row.baseVersionId),
                      decodeVersionId(row.versionId),
                    )
                    .pipe(
                      Effect.map(
                        Option.match({
                          onNone: () => ({ ...row, filesChanged: null }),
                          onSome: (paths) => ({
                            ...row,
                            filesChanged: paths.length,
                          }),
                        }),
                      ),
                      Effect.orElseSucceed(() => ({
                        ...row,
                        filesChanged: null,
                      })),
                    ),
            )
            return {
              name: branchVersionName(number),
              number,
              kind: first?.kind ?? "saved",
              note: first?.note ?? null,
              turn: first?.turn ?? null,
              madeAt: first?.madeAt ?? "",
              folders: folders.map((row) => ({
                folderId: row.folderId,
                versionId: row.versionId,
                baseVersionId: row.baseVersionId,
                filesChanged: row.filesChanged,
              })),
            } satisfies ListedBranchVersion
          }),
        { concurrency: 4 },
      )
    }).pipe(Effect.mapError(refusedWith("Your versions could not be read.")))

  const named = (input: {
    readonly taskId: string
    readonly folderId: string
    readonly number: number
  }) =>
    stored(branchVersionNamed(input)).pipe(
      Effect.mapError(refusedWith("The version could not be read.")),
    )

  const numbered = (input: {
    readonly taskId: string
    readonly number: number
    readonly folderIds: ReadonlyArray<string> | undefined
  }) =>
    stored(branchVersionsOf(input)).pipe(
      Effect.map((rows) => rows.filter((row) => row.number === input.number)),
      Effect.mapError(refusedWith("The version could not be read.")),
    )

  const released = (input: {
    readonly taskId: string
    readonly folderIds?: ReadonlyArray<string> | undefined
  }) =>
    Effect.gen(function* () {
      return yield* stored(releaseBranchVersions({ ...input, at: yield* now }))
    }).pipe(
      Effect.mapError(
        refusedWith("The Task's versions could not be let go of."),
      ),
    )

  return {
    save,
    recordChanged,
    listed,
    named,
    numbered,
    released,
    branchFolders,
  }
})

export type TaskBranchVersions = Effect.Success<typeof makeTaskBranchVersions>
