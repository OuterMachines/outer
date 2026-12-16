import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { Effect } from "effect"
import { outerLeadFeed } from "#outer/lead/lead-schema"
import { recordReceiptAbsent } from "#outer/lead/records-schema"

export const taskRecordLeftUntaken = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  taskId: string,
) =>
  database.db
    .select({ revision: outerLeadFeed.revision })
    .from(outerLeadFeed)
    .where(
      and(
        eq(outerLeadFeed.owner, owner),
        eq(outerLeadFeed.task, taskId),
        inArray(outerLeadFeed.kind, ["record", "set_aside"]),
        recordReceiptAbsent(outerLeadFeed.itemId, outerLeadFeed.revision),
      ),
    )
    .limit(1)
    .all()
    .pipe(Effect.map((rows) => rows.length > 0))
