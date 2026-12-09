import type { TaskGoalRevision } from "@outer/gate/contracts/root-goal"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import type { TaskFolderScopeRevision } from "@outer/gate/contracts/space-folders"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect } from "effect"
import { outerRootFolderScopeRevisions } from "#outer/database/space-folder-schema"
import { journalPersistence, journalRefusal } from "#outer/journal/entry"

export function foldTaskOpening(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: StoredTask
  readonly goal: Pick<TaskGoalRevision, "ref" | "rootGoalRef">
  readonly scope: TaskFolderScopeRevision
}) {
  return Effect.gen(function* () {
    const { database, task, goal, scope } = input
    const rootId = task.rootRef.taskId
    if (
      task.taskId !== rootId ||
      goal.ref.taskId !== rootId ||
      goal.rootGoalRef !== null ||
      scope.rootRef.taskId !== rootId ||
      scope.sequence !== 1
    )
      return yield* Effect.fail(
        journalRefusal(
          "domain_refused",
          "A root Task opens from its root Task's admission with its first goal and Folder scope.",
        ),
      )
    yield* database.db
      .insert(outerRootFolderScopeRevisions)
      .values({
        revisionId: scope.revisionId,
        rootId,
        sequence: scope.sequence,
        scopeKind: scope.scope.kind,
        actorJson: canonicalJson(scope.actor),
        receiptId: scope.receiptId,
        sourceKey: null,
        revisionJson: canonicalJson(scope),
        createdAt: scope.createdAt,
      })
      .run()
      .pipe(
        Effect.mapError(
          journalPersistence("The root Task could not be opened."),
        ),
      )
    return yield* Effect.void
  })
}
