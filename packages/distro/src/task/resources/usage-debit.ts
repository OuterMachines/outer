import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import { ResourceMeterDebit } from "@outer/services/resource-accounting"
import { Effect, Schema } from "effect"
import { journalPersistence, journalRefusal } from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"
import {
  outerResourceDebits,
  resourceMeterDebitToRow,
} from "#outer/task/resources/resource-debits"

export const USAGE_DEBIT_RECORDED = "usage.debit-recorded"

const UsageDebitRecordedSchema = Schema.Struct({
  debit: FleetFactJsonValueSchema,
})

const decodeDebit = Schema.decodeUnknownEffect(ResourceMeterDebit)

export const usageDebitRecordedKind = defineJournalKind({
  kind: USAGE_DEBIT_RECORDED,
  version: 1,
  group: "usage",
  scope: "space",
  disclosure: "private",
  consumer:
    "The person's usage, read the same on each of their computers: every model request a Task in the Space made, with its tokens, time and price, is one entry by the computer that made it, and each computer keeps it in its usage ledger.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows the same usage, with each model request a Task there made and its tokens, time and price, while the computer that made the request is asleep.",
  },
  schema: UsageDebitRecordedSchema,
  subject: (value) =>
    decodeDebit(value.debit).pipe(
      Effect.map((debit) => debit.debitId),
      Effect.orElseSucceed(() => ""),
    ),
  validate: ({ entry, value }) => {
    if (
      entry.content.length !== 0 ||
      entry.changes.length !== 0 ||
      entry.scope.kind !== "space" ||
      entry.author.kind !== "runtime"
    ) {
      return Effect.fail(
        journalRefusal(
          "invalid_entry",
          "A usage debit carries one exact current debit and nothing else.",
        ),
      )
    }
    const scopeSpaceId = entry.scope.space.spaceId
    const authorFor = entry.author.for
    return decodeDebit(value.debit).pipe(
      Effect.flatMap((debit) =>
        debit.debitId === entry.subject &&
        debit.subject.spaceId === scopeSpaceId &&
        (debit.subject.personId === undefined ||
          (authorFor.kind === "context_identity" &&
            debit.subject.personId === authorFor.contextIdentityId))
          ? Effect.void
          : Effect.fail(
              journalRefusal(
                "invalid_entry",
                "A usage debit is recorded under its own debit id in the Space it was made in.",
              ),
            ),
      ),
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          "A usage debit carries one exact current debit and nothing else.",
          cause,
        ),
      ),
    )
  },
  summary: () => "Recorded the usage of one model request.",
  fold: ({ value, database }) =>
    decodeDebit(value.debit).pipe(
      Effect.mapError(
        journalPersistence("A usage debit could not be read to keep it."),
      ),
      Effect.flatMap((debit) =>
        database.db
          .insert(outerResourceDebits)
          .values(resourceMeterDebitToRow(debit))
          .onConflictDoNothing({ target: outerResourceDebits.debitId })
          .pipe(
            Effect.mapError(
              journalPersistence("A usage debit could not be kept."),
            ),
          ),
      ),
      Effect.asVoid,
    ),
  resetFold: () => Effect.void,
})
