import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import type { DeclaredJobRequest } from "@outer/gate/contracts/space-resources"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { foldedFolderPath } from "@outer/services/sandbox"
import { and, eq, isNull } from "drizzle-orm"
import { Effect } from "effect"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { liveUsesOf } from "#outer/folders/copy-on-edit/copies"
import { outerTaskJobFolderCommits as commits } from "#outer/folders/copy-on-edit/schema"
import { SpaceFolderRuntimeService } from "#outer/folders/service"

export function checkJobInputBases(
  actor: ContextIdentityRef,
  request: DeclaredJobRequest,
) {
  return Effect.gen(function* () {
    if (!ownerPrincipalRefsEqual(actor, request.principal))
      return yield* Effect.fail(
        jobFailure("denied", "Only the Task owner can resolve its job inputs."),
      )
    const { taskId } = request.attempt.operationRef
    const pins = Object.values(request.job.inputs).filter(
      ({ file }) => file.revision.mode === "versioned",
    )
    if (!pins.length) return yield* Effect.void
    const matches = (folderId: string, path?: string) =>
      pins.some(({ file }) => {
        if (folderId !== file.folder.id) return false
        if (path === undefined) return true
        const held = foldedFolderPath(path)
        const pinned = foldedFolderPath(file.path)
        return (
          held === pinned ||
          held.startsWith(pinned + "/") ||
          pinned.startsWith(held + "/")
        )
      })
    const unavailable = () =>
      jobFailure(
        "unavailable",
        "The Task’s unmerged files could not be checked.",
      )
    const pending = () =>
      jobFailure(
        "conflict",
        "Merge the Task’s edits to this input before sending a committed revision to a job.",
      )
    const runtime = yield* SpaceFolderRuntimeService
    const held = yield* runtime
      .heldFiles(taskId)
      .pipe(Effect.mapError(unavailable))
    if (
      held.some((branch) =>
        branch.paths.some((item) => matches(branch.folderId, item.path)),
      )
    )
      return yield* Effect.fail(pending())
    const stages = yield* (yield* SqliteGatewayDatabase).db
      .select({ folderId: commits.folderId, path: commits.path })
      .from(commits)
      .where(
        and(
          eq(commits.side, "custodian"),
          eq(commits.taskId, taskId),
          eq(commits.state, "task_change"),
          isNull(commits.mergedVersionId),
        ),
      )
      .all()
      .pipe(Effect.mapError(unavailable))
    if (stages.some((item) => matches(item.folderId, item.path)))
      return yield* Effect.fail(pending())
    const live = yield* liveUsesOf(taskId).pipe(Effect.mapError(unavailable))
    if (!live.some((copy) => copy.scope !== "held" && matches(copy.folderId)))
      return yield* Effect.void
    if (live.some((copy) => copy.scope === "attempt" && matches(copy.folderId)))
      return yield* Effect.fail(pending())
    const changes = yield* runtime.taskMerges.pipe(
      Effect.flatMap((merges) => merges.unmerged({ taskId })),
      Effect.mapError(unavailable),
    )
    if (
      changes.folders.some((folder) =>
        folder.paths.length
          ? folder.paths.some((path) => matches(folder.folderId, path))
          : matches(folder.folderId),
      ) ||
      changes.waiting.some((item) => matches(item.folderId))
    )
      return yield* Effect.fail(pending())
    return yield* Effect.void
  })
}
