import { SpaceRetentionService } from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { dispatchOutbox } from "#outer/journal/command-outbox"
import { SPACE_ERASE_COMMAND } from "#outer/spaces/space-deleted-stream"

export function deliverSpaceErasures() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const retention = yield* SpaceRetentionService
    return yield* dispatchOutbox({
      kind: SPACE_ERASE_COMMAND,
      deliver: (command) =>
        Effect.gen(function* () {
          const spaceId = command.target
          const held = yield* database.db
            .select({ id: outerUserSpaces.id })
            .from(outerUserSpaces)
            .where(eq(outerUserSpaces.id, spaceId))
            .get()
          if (held === undefined) return
          const job = yield* retention.eraseDeletedElsewhere(spaceId)
          yield* job === null || job.status === "completed"
            ? Effect.logInfo(
                "A Space deleted on another of the person's computers was erased here.",
                { spaceId },
              )
            : Effect.logInfo(
                "A Space deleted on another of the person's computers is being erased here; its retention job goes on by itself.",
                { spaceId, jobId: job.jobId, status: job.status },
              )
        }),
      recordOutcome: () => Effect.void,
    })
  })
}
