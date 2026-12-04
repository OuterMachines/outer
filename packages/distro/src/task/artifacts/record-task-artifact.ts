import type { ArtifactRole } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect } from "effect"
import { ContentObjects } from "#outer/content-objects/content-objects"
import { indexEvidenceSearch } from "#outer/evidence-search/admission"
import { taskArtifactSearchInput } from "#outer/evidence-search/artifact-text"
import { TaskCommandService } from "#outer/task/commands/service"

export class TaskArtifactRecordError extends Data.TaggedError(
  "TaskArtifactRecordError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

type RecordTaskArtifactInput = {
  readonly taskId: string
  readonly attemptId?: string | undefined
  readonly bytes: Uint8Array
  readonly mediaType: string
  readonly role: ArtifactRole
  readonly summary: string
  readonly fileName?: string | undefined
}

function refused(message: string) {
  return (cause: unknown) => new TaskArtifactRecordError({ message, cause })
}

export function recordTaskArtifact(input: RecordTaskArtifactInput) {
  return Effect.gen(function* () {
    const objects = yield* ContentObjects
    const stored = yield* objects
      .put({ mediaType: input.mediaType, bytes: input.bytes })
      .pipe(Effect.mapError(refused("The artifact's bytes were not stored.")))
    const recorded = yield* (yield* TaskCommandService)
      .recordAttemptArtifact({
        taskId: input.taskId,
        attemptId: input.attemptId,
        artifact: {
          contentAddress: stored.contentAddress,
          mediaType: stored.mediaType,
          byteLength: stored.byteLength,
          role: input.role,
          summary: input.summary,
          ...(input.fileName === undefined ? {} : { fileName: input.fileName }),
        },
      })
      .pipe(
        Effect.mapError(
          refused("The artifact was not listed on its producing Attempt."),
        ),
      )
    yield* indexEvidenceSearch({
      ...(yield* taskArtifactSearchInput(recorded.listing)),
      database: yield* SqliteGatewayDatabase,
    }).pipe(
      Effect.mapError(refused("The artifact's text could not be indexed.")),
    )
    return recorded.listing
  })
}
