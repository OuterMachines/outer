import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { asc, eq, inArray } from "drizzle-orm"
import { Effect } from "effect"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  personCommandDeliveredKind,
  personCommandRequestedKind,
} from "#outer/journal/command-kinds"
import { Journal } from "#outer/journal/journal"
import { readJournalEntry } from "#outer/journal/record-reads"

const CUSTODY_CARRIES_ACCOUNTS =
  "Since peer protocol 49 a person's plugin accounts and model sign-ins reach each of their computers through sealed custody, so this copy has nothing left to carry."

const ADDRESSED_TO_THE_TASK =
  "Since peer protocol 93 a command about a Task is written on that Task's stream and its holder applies it, so this queued copy has nothing left to deliver."

const RETIRED_PERSON_COMMAND_KINDS: ReadonlyMap<string, string> = new Map([
  ["task.command.relay", ADDRESSED_TO_THE_TASK],
  ["conversation.react", ADDRESSED_TO_THE_TASK],
  ["request.answer", ADDRESSED_TO_THE_TASK],
  ["request.answer.task", ADDRESSED_TO_THE_TASK],
  ["task.ask", ADDRESSED_TO_THE_TASK],
  ["task.source-event", ADDRESSED_TO_THE_TASK],
  ["plugin.account.copy", CUSTODY_CARRIES_ACCOUNTS],
  ["provider.login.copy", CUSTODY_CARRIES_ACCOUNTS],
  [
    "provider.login.lock",
    "Since peer protocol 49 a sign-in whose refresh token rotates is refreshed only by the computer that keeps it, which lends the others its access, so this lock has nothing left to hold.",
  ],
])

const RETIRED_IDS_LOGGED = 8

type RetiredRow = Pick<
  typeof outerCommandOutbox.$inferSelect,
  "commandId" | "kind" | "sourceEntryId" | "target"
>

function retireOne(
  database: SqliteGatewayDatabaseService,
  row: RetiredRow,
  reason: string,
) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    const source = yield* readJournalEntry({
      database,
      entryId: row.sourceEntryId,
    }).pipe(Effect.orElseSucceed(() => null))
    const person =
      source !== null &&
      source.kind === personCommandRequestedKind.kind &&
      source.author.kind === "person"
        ? source.author.person
        : null
    yield* withSqliteTransaction(
      Effect.gen(function* () {
        if (person !== null) {
          const value = yield* personCommandDeliveredKind.encode({
            commandId: row.commandId,
            sourceEntryId: row.sourceEntryId,
            target: row.target,
            outcomeEntryId: row.sourceEntryId,
            result: { kind: "retired", message: reason },
          })
          yield* journal.commit({
            owner: person,
            kind: personCommandDeliveredKind.kind,
            subject: row.commandId,
            idempotencyKey: row.commandId,
            input: value,
            author: { kind: "runtime", for: person },
            decide: Effect.succeed([
              {
                kind: personCommandDeliveredKind,
                value,
                changes: [],
                causes: [],
                content: [],
              },
            ]),
          })
        }
        yield* database.db
          .delete(outerCommandOutbox)
          .where(eq(outerCommandOutbox.commandId, row.commandId))
          .run()
      }),
      database,
    )
    return person !== null
  })
}

export function retireRetiredCommands() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({
        commandId: outerCommandOutbox.commandId,
        kind: outerCommandOutbox.kind,
        sourceEntryId: outerCommandOutbox.sourceEntryId,
        target: outerCommandOutbox.target,
      })
      .from(outerCommandOutbox)
      .where(
        inArray(outerCommandOutbox.kind, [
          ...RETIRED_PERSON_COMMAND_KINDS.keys(),
        ]),
      )
      .orderBy(asc(outerCommandOutbox.createdAt))
      .all()
    const byKind = new Map<string, Array<RetiredRow>>()
    for (const row of rows)
      byKind.set(row.kind, [...(byKind.get(row.kind) ?? []), row])
    for (const [kind, queued] of byKind) {
      const reason = RETIRED_PERSON_COMMAND_KINDS.get(kind) ?? ""
      const closed = yield* Effect.forEach(queued, (row) =>
        retireOne(database, row, reason),
      )
      yield* Effect.logWarning(
        `Retired ${queued.length} queued ${kind} ${queued.length === 1 ? "command" : "commands"} an earlier build left, since this build no longer delivers that kind: ${reason}`,
        {
          kind,
          commandIds: queued
            .slice(0, RETIRED_IDS_LOGGED)
            .map((row) => row.commandId),
          targets: [...new Set(queued.map((row) => row.target))],
          closedInJournal: closed.filter(Boolean).length,
        },
      )
    }
    return rows.length
  })
}
