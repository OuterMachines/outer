import { conversationTurnKind } from "#outer/conversation/conversation-kinds"
import {
  outerRecords,
  recordEntryValuePath,
  recordTakesEffect,
} from "#outer/lead/records-schema"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, sql } from "drizzle-orm"
import { Effect } from "effect"

const DIRECT_CHAT = "direct"

function turnFrom(field: string) {
  return sql<
    string | null
  >`json_extract(${outerRecords.recordJson}, ${recordEntryValuePath(`$.frame.origin.from.${field}`)})`
}

export function personLineThread(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly personId: string
  readonly channel: string
}) {
  return input.database.db
    .select({ thread: turnFrom("thread") })
    .from(outerRecords)
    .where(
      and(
        eq(outerRecords.scopeKind, "space"),
        eq(outerRecords.scopeIdentityId, input.spaceId),
        eq(outerRecords.recordFamily, "conversation"),
        inArray(outerRecords.recordSchemaVersion, [
          ...conversationTurnKind.recordSchemaVersions,
        ]),
        sql`${turnFrom("kind")} = 'channel'`,
        sql`${turnFrom("channel")} = ${input.channel}`,
        sql`${turnFrom("chat")} = ${DIRECT_CHAT}`,
        sql`${turnFrom("sender.personId")} = ${input.personId}`,
        recordTakesEffect,
      ),
    )
    .orderBy(desc(outerRecords.position))
    .limit(1)
    .get()
    .pipe(Effect.map((row) => row?.thread ?? undefined))
}
