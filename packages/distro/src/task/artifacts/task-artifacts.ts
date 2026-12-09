import {
  EVIDENCE_SCHEMA_VERSION,
  type EvidenceRecord,
} from "@outer/gate/contracts/evidence"
import {
  type TaskArtifact,
  type TaskArtifactListing,
  TaskArtifactSchema,
  type TaskEvidenceRef,
} from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, gt, sql } from "drizzle-orm"
import { Effect, Schema } from "effect"
import {
  ContentObjects,
  contentObjectKey,
} from "#outer/content-objects/content-objects"
import { executionAttempts } from "#outer/execution-core/schema"

type ArtifactAttempt = {
  readonly attemptId: string
  readonly artifacts?: ReadonlyArray<TaskArtifact> | undefined
}

type TaskArtifactSource = {
  readonly taskId: string
  readonly attempts: ReadonlyArray<ArtifactAttempt>
}

const decodeAttemptArtifacts = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(TaskArtifactSchema)),
)

export function taskArtifactListings(
  task: TaskArtifactSource,
): ReadonlyArray<TaskArtifactListing> {
  const seen = new Set<string>()
  return task.attempts.flatMap((attempt) =>
    (attempt.artifacts ?? []).flatMap((artifact) => {
      if (seen.has(artifact.contentAddress)) return []
      seen.add(artifact.contentAddress)
      return [
        {
          taskId: task.taskId,
          attemptId: attempt.attemptId,
          ...artifact,
        },
      ]
    }),
  )
}

export function taskArtifactAddress(input: {
  readonly taskId: string
  readonly contentAddress: string
}) {
  return `task/${input.taskId}/artifacts/${input.contentAddress}`
}

export function taskArtifactEvidenceRef(input: {
  readonly taskId: string
  readonly contentAddress: string
}): TaskEvidenceRef {
  return {
    kind: "artifact",
    taskId: input.taskId,
    evidenceId: input.contentAddress,
    contentAddress: input.contentAddress,
  }
}

export function taskArtifactEvidenceRecord(
  listing: TaskArtifactListing,
): EvidenceRecord {
  const subject = {
    kind: "artifact" as const,
    taskId: listing.taskId,
    contentAddress: listing.contentAddress,
  }
  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    evidenceId: listing.contentAddress,
    taskId: listing.taskId,
    kind: "artifact",
    source: { kind: "system", label: "task artifact", ref: subject },
    summary: listing.summary,
    visibility: "task",
    objectRef: {
      store: "local",
      key: contentObjectKey(listing.contentAddress),
      mediaType: listing.mediaType,
      contentAddress: listing.contentAddress,
    },
    subject,
    createdAt: listing.listedAt,
    metadata: {
      attemptId: listing.attemptId,
      artifactRole: listing.role,
      byteLength: listing.byteLength,
      ...(listing.fileName === undefined ? {} : { fileName: listing.fileName }),
    },
  }
}

export function readTaskArtifactListings(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const rows = yield* input.database.db
      .select({
        attemptId: executionAttempts.attemptId,
        artifacts: sql<
          string | null
        >`json_extract(${executionAttempts.viewJson}, '$.artifacts')`,
      })
      .from(executionAttempts)
      .where(eq(executionAttempts.taskId, input.taskId))
      .orderBy(asc(executionAttempts.number))
      .all()
    return taskArtifactListings({
      taskId: input.taskId,
      attempts: yield* Effect.forEach(rows, (row) =>
        decodeAttemptArtifacts(row.artifacts ?? "[]").pipe(
          Effect.map((artifacts) => ({ attemptId: row.attemptId, artifacts })),
        ),
      ),
    })
  })
}

export function readTaskArtifactsAfter(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly afterNumber: number
}) {
  return Effect.gen(function* () {
    const rows = yield* input.database.db
      .select({
        attemptId: executionAttempts.attemptId,
        number: executionAttempts.number,
        ended: sql<number>`${executionAttempts.outcome} IS NOT NULL`,
        artifacts: sql<
          string | null
        >`json_extract(${executionAttempts.viewJson}, '$.artifacts')`,
      })
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.taskId, input.taskId),
          gt(executionAttempts.number, input.afterNumber),
        ),
      )
      .orderBy(asc(executionAttempts.number))
      .all()
    let endedThrough = input.afterNumber
    for (const row of rows) {
      if (row.ended === 0 || row.number !== endedThrough + 1) break
      endedThrough = row.number
    }
    const listings = taskArtifactListings({
      taskId: input.taskId,
      attempts: yield* Effect.forEach(rows, (row) =>
        decodeAttemptArtifacts(row.artifacts ?? "[]").pipe(
          Effect.map((artifacts) => ({ attemptId: row.attemptId, artifacts })),
        ),
      ),
    })
    return { listings, endedThrough }
  })
}

export function readTaskArtifactContent(input: {
  readonly listing: Pick<TaskArtifactListing, "contentAddress" | "byteLength">
  readonly maxByteLength: number
}) {
  return ContentObjects.pipe(
    Effect.flatMap((objects) =>
      objects.read({
        contentAddress: input.listing.contentAddress,
        byteLength: input.listing.byteLength,
        maxByteLength: input.maxByteLength,
      }),
    ),
  )
}
