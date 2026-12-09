import {
  SqliteGatewayDatabase,
  SqliteReadSnapshot,
} from "@outer/gate-adapters/sqlite"
import {
  TASK_INSPECTION_MAX_BYTES,
  TASK_INSPECTION_VERSION,
  type TaskInspectionArtifact,
} from "@outer/gate/contracts/task-inspection"
import { Effect } from "effect"
import {
  readTaskArtifactContent,
  readTaskArtifactListings,
} from "#outer/task/artifacts/task-artifacts"
import {
  inspectionNotFound,
  inspectionTime,
  readInspectionTask,
} from "#outer/inspection/queries"

export function inspectArtifact(input: {
  readonly personId: string
  readonly taskId: string
  readonly contentAddress: string
}) {
  return Effect.gen(function* () {
    yield* readInspectionTask(input)
    const listing = (yield* readTaskArtifactListings({
      database: yield* SqliteGatewayDatabase,
      taskId: input.taskId,
    })).find((artifact) => artifact.contentAddress === input.contentAddress)
    if (!listing) return yield* inspectionNotFound()
    const content: TaskInspectionArtifact["content"] =
      listing.byteLength > TASK_INSPECTION_MAX_BYTES
        ? { status: "unavailable", reason: "not_observed" }
        : yield* readTaskArtifactContent({
            listing,
            maxByteLength: TASK_INSPECTION_MAX_BYTES,
          }).pipe(
            Effect.as({
              status: "available" as const,
              sha256: listing.contentAddress.slice("sha256:".length),
            }),
            Effect.catch(() =>
              Effect.succeed({
                status: "unavailable" as const,
                reason: "read_failed" as const,
              }),
            ),
          )
    const result: TaskInspectionArtifact = {
      schemaVersion: TASK_INSPECTION_VERSION,
      observedAt: yield* inspectionTime,
      taskId: input.taskId,
      attemptId: listing.attemptId,
      contentAddress: listing.contentAddress,
      byteLength: listing.byteLength,
      mediaType: listing.mediaType,
      content,
    }
    return result
  }).pipe(Effect.provideService(SqliteReadSnapshot, true))
}
