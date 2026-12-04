import {
  TaskResponsibilityGraphRevisionSchema,
  type TaskResponsibilityGraphRevision,
} from "@outer/gate/contracts/task-responsibility-graph"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Schema } from "effect"
import { outerRootResponsibilityGraphRevisions } from "#outer/database/task-authority-schema"

export const encodeGraphRevision = Schema.encodeSync(
  Schema.fromJsonString(TaskResponsibilityGraphRevisionSchema),
)

export function graphRevisionRow(revision: TaskResponsibilityGraphRevision) {
  return {
    rootId: revision.rootId,
    revisionId: revision.revisionId,
    revision: revision.revision,
    expectedPriorHeadRevisionId: revision.expectedPriorHeadRevisionId,
    rootGoalRevisionId: revision.rootGoalRef.revisionId,
    proposingTaskId: revision.proposingTaskId,
    proposalId: revision.proposalId,
    receiptId: revision.receiptId,
    commandId: revision.provenance.commandId,
    idempotencyKey: revision.provenance.idempotencyKey,
    contentAddress: revision.contentAddress,
    committedAt: revision.committedAt,
    revisionJson: encodeGraphRevision(revision),
  }
}

export function keepGraphRevision(
  database: SqliteGatewayDatabaseService,
  revision: TaskResponsibilityGraphRevision,
) {
  return database.db
    .insert(outerRootResponsibilityGraphRevisions)
    .values(graphRevisionRow(revision))
    .onConflictDoNothing()
    .run()
}
