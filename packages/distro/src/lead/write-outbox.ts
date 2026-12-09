import type { LeadWrite } from "@outer/gate/contracts/lead"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq, max } from "drizzle-orm"
import { Effect } from "effect"
import { outerLeadWriteOutbox } from "#outer/lead/records-schema"

export const insertQueuedWrite = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly owner: string
    readonly write: LeadWrite
    readonly queuedAt: string
  },
) =>
  Effect.gen(function* () {
    const top = yield* database.db
      .select({ sequence: max(outerLeadWriteOutbox.sequence) })
      .from(outerLeadWriteOutbox)
      .where(eq(outerLeadWriteOutbox.owner, input.owner))
      .get()
    yield* database.db
      .insert(outerLeadWriteOutbox)
      .values({
        writeId: input.write.id,
        sequence: (top?.sequence ?? 0) + 1,
        owner: input.owner,
        objectKey: input.write.body.key,
        writeJson: JSON.stringify(input.write),
        queuedAt: input.queuedAt,
      })
      .onConflictDoNothing({ target: outerLeadWriteOutbox.writeId })
      .run()
  })
