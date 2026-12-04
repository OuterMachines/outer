import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { journalReadableRecordSchemaVersions } from "#outer/journal/entry"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import { readJournalEntries } from "#outer/journal/seated-stream"

export const ACCOUNT_ENDED = "context.account.ended"
export const ACCOUNT_ENDED_VERSION = 1
export const ACCOUNT_SUBJECT = "account"

export function accountEnded(
  database: SqliteGatewayDatabaseService,
  person: ContextIdentityRef,
) {
  return readJournalEntries({
    database,
    scope: { kind: "context", context: person },
    groups: ["configuration"],
    subject: ACCOUNT_SUBJECT,
    recordSchemaVersions: journalReadableRecordSchemaVersions(
      ACCOUNT_ENDED,
      ACCOUNT_ENDED_VERSION,
    ),
  }).pipe(Effect.map((entries) => entries.length > 0))
}
