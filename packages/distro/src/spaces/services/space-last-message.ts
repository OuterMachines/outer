import { buildProjectionData } from "#outer/spaces/services/space-projection-data"
import { allSpaces } from "#outer/spaces/services/space-projection/space"
import { openDeclaredRoots, privateRootHides } from "#outer/spaces/default-root"
import {
  outerRecords,
  recordEntryValuePath,
  recordJsonValue,
  recordTakesEffect,
} from "#outer/lead/records-schema"
import { messageSentKind } from "#outer/conversation/conversation-kinds"
import { journalScopeIdentityId, journalSpaceScope } from "#outer/journal/entry"
import type { SpaceOperationContext } from "@outer/gate"
import {
  SPACE_LAST_MESSAGE_SCHEMA_VERSION,
  SpaceLastMessageResultSchema,
} from "@outer/gate"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { and, eq, inArray, lte, max, sql } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"

const messageTarget = sql<string>`coalesce(${recordJsonValue(outerRecords.recordJson, recordEntryValuePath("$.destination.taskId"))}, ${outerRecords.recordRef})`

const lastConversationMessageAt = (input: {
  readonly spaceId: string
  readonly viewer: string
}) =>
  Effect.gen(function* () {
    const roots = (yield* openDeclaredRoots(input.spaceId)).filter(
      (root) =>
        root.declaration.withoutGoal === true &&
        !privateRootHides({ root, viewer: input.viewer }),
    )
    const defaults = roots.filter((root) => root.declaration.default === true)
    const conversations = (defaults.length > 0 ? defaults : roots).map(
      (root) => root.taskId,
    )
    if (conversations.length === 0) return null
    const database = yield* SqliteGatewayDatabase
    const messages = and(
      eq(outerRecords.scopeKind, "space"),
      eq(
        outerRecords.scopeIdentityId,
        journalScopeIdentityId(journalSpaceScope(input.spaceId)),
      ),
      eq(outerRecords.recordFamily, "conversation"),
      inArray(outerRecords.recordSchemaVersion, [
        ...messageSentKind.recordSchemaVersions,
      ]),
      inArray(messageTarget, conversations),
      recordTakesEffect,
    )
    const writing = Option.exists(
      yield* SqliteTransactionContext,
      (transaction) =>
        transaction.database === database.db && transaction.readOnly !== true,
    )
    if (writing) {
      const [row] = yield* database.db
        .select({ at: max(outerRecords.writtenAt) })
        .from(outerRecords)
        .where(messages)
        .all()
      return row?.at ?? null
    }
    const [top] = yield* database.db
      .select({ through: sql<number | null>`max(rowid)` })
      .from(outerRecords)
      .all()
    const through = top?.through ?? 0
    const key = JSON.stringify([input.spaceId, conversations])
    const held = lastMessagesOf(database).get(key)
    const read =
      held === undefined || held.through > through
        ? yield* database.db
            .select({ at: max(outerRecords.writtenAt) })
            .from(outerRecords)
            .where(and(messages, lte(sql<number>`rowid`, through)))
            .all()
            .pipe(Effect.map(([row]) => row?.at ?? null))
        : held.through === through
          ? held.at
          : yield* database.db
              .all(
                sql`select max(${outerRecords.writtenAt}) as "at" from ${outerRecords} not indexed where ${and(
                  sql`rowid > ${held.through}`,
                  sql`rowid <= ${through}`,
                  messages,
                )}`,
              )
              .pipe(
                Effect.flatMap(decodeLatest),
                Effect.map(([row]) => latestOf(held.at, row?.at ?? null)),
              )
    rememberLastMessage(database, key, { through, at: read })
    return read
  })

type HeldLastMessage = {
  readonly through: number
  readonly at: string | null
}

const LAST_MESSAGES_KEPT = 1024

const lastMessages = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  Map<string, HeldLastMessage>
>()

export const forgetLastMessages = (database: SqliteGatewayDatabaseService) =>
  Effect.sync(() => {
    lastMessages.delete(database.db)
  })

function lastMessagesOf(database: SqliteGatewayDatabaseService) {
  const held = lastMessages.get(database.db) ?? new Map()
  lastMessages.set(database.db, held)
  return held
}

function rememberLastMessage(
  database: SqliteGatewayDatabaseService,
  key: string,
  value: HeldLastMessage,
) {
  const held = lastMessagesOf(database)
  held.delete(key)
  held.set(key, value)
  if (held.size > LAST_MESSAGES_KEPT) {
    const oldest = held.keys().next()
    if (oldest.done !== true) held.delete(oldest.value)
  }
}

const decodeLatest = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ at: Schema.NullOr(Schema.String) })),
)

function latestOf(held: string | null, read: string | null) {
  return held === null ? read : read === null || read <= held ? held : read
}

export function spaceLastMessage(
  context: SpaceOperationContext,
  spaceSlug?: string,
) {
  return Effect.gen(function* () {
    const data = yield* buildProjectionData(context)
    const spaces = (yield* allSpaces(data)).filter(
      (space) => spaceSlug === undefined || space.slug === spaceSlug,
    )
    const rows = yield* Effect.forEach(spaces, (space) =>
      lastConversationMessageAt({
        spaceId: space.id,
        viewer: context.actingPrincipal.contextIdentityId,
      }).pipe(
        Effect.map((lastMessageAt) => ({
          spaceSlug: space.slug,
          lastMessageAt,
        })),
      ),
    )
    return yield* Schema.decodeUnknownEffect(SpaceLastMessageResultSchema, {
      onExcessProperty: "error",
    })({
      schemaVersion: SPACE_LAST_MESSAGE_SCHEMA_VERSION,
      spaces: rows,
    })
  })
}
