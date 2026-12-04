import type {
  FleetFactRecordFamily,
  FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import { type JournalContent, readJournalContent } from "#outer/journal/content"
import type {
  JournalEntry,
  JournalPersistenceError,
  JournalRefusal,
} from "#outer/journal/entry"
import {
  readJournalEntries,
  readJournalEntry,
} from "#outer/journal/seated-stream"

export type JournalEntriesQuery = {
  readonly scope: FleetFactScope
  readonly groups: ReadonlyArray<FleetFactRecordFamily>
  readonly subject: string
  readonly commandId?: string | undefined
  readonly recordSchemaVersions: ReadonlyArray<string>
}

export type JournalReads = {
  readonly entries: (
    query: JournalEntriesQuery,
  ) => Effect.Effect<
    ReadonlyArray<JournalEntry>,
    JournalRefusal | JournalPersistenceError
  >
  readonly entry: (
    entryId: string,
  ) => Effect.Effect<
    JournalEntry | null,
    JournalRefusal | JournalPersistenceError
  >
  readonly content: (
    digests: ReadonlyArray<string>,
  ) => Effect.Effect<JournalContent, JournalPersistenceError>
}

export function directJournalReads(
  database: SqliteGatewayDatabaseService,
): JournalReads {
  return {
    entries: (query) => readJournalEntries({ database, ...query }),
    entry: (entryId) => readJournalEntry({ database, entryId }),
    content: (digests) => readJournalContent({ database, digests }),
  }
}
