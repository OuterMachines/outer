import { TaskReturnSchema } from "@outer/gate/contracts/journal-command-kinds"
import { readJournalContent } from "#outer/journal/content"
import { LeadRecordSchema } from "@outer/gate/contracts/lead"
import {
  TerminalOutcomeKindSchema,
  TaskSettlementSchema,
} from "@outer/gate/contracts/task"
import { journalDisclosureRestriction } from "@outer/gate/contracts/journal"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq, inArray, sql } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { outerTaskReturns } from "#outer/database/task-return-schema"
import {
  journalPersistence,
  journalRefusal,
  type JournalEntry,
} from "#outer/journal/entry"
import { readJournalEntry } from "#outer/journal/record-reads"
import { defineJournalKind } from "#outer/journal/registry"
import {
  outerRecords,
  recordEntryValuePath,
  recordJsonValue,
  recordTakesEffect,
} from "#outer/lead/records-schema"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import { withheldSettlement } from "#outer/task/core/withheld-settlement"

const WithheldTaskReturnSchema = Schema.Struct({
  sourceTaskId: Schema.NonEmptyString,
  sourceEntryId: Schema.NonEmptyString,
  sourceResultRef: Schema.NonEmptyString,
  withheld: Schema.Literal(true),
  settlement: TaskSettlementSchema,
})
export const AdmittedTaskReturnSchema = Schema.Union([
  TaskReturnSchema,
  WithheldTaskReturnSchema,
])
export type AdmittedTaskReturn = Schema.Schema.Type<
  typeof AdmittedTaskReturnSchema
>

export const decodeAdmittedTaskReturn = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AdmittedTaskReturnSchema),
)

const TaskReturnedSchema = Schema.Struct({
  sourceTaskId: Schema.NonEmptyString,
  sourceEntryId: Schema.NonEmptyString,
  sourceResultRef: Schema.NonEmptyString,
  requesterTaskId: Schema.NonEmptyString,
  resultRef: Schema.NonEmptyString,
  outcome: Schema.NullOr(TerminalOutcomeKindSchema),
  sequence: Schema.Number,
})

function withheldReturn(
  entry: JournalEntry,
  value: Schema.Schema.Type<typeof TaskReturnedSchema>,
) {
  return Effect.gen(function* () {
    if (value.outcome === null) return null
    return {
      sourceTaskId: value.sourceTaskId,
      sourceEntryId: value.sourceEntryId,
      sourceResultRef: value.sourceResultRef,
      withheld: true as const,
      settlement: yield* withheldSettlement({
        outcome: value.outcome,
        sequence: value.sequence,
        recordedAt: entry.authoredAt,
        entryRef: entry.entryId,
      }),
    }
  })
}

const sourceSetAside = (
  database: SqliteGatewayDatabaseService,
  sourceEntryId: string,
) =>
  database.db
    .select({ recordId: outerRecords.recordId })
    .from(outerRecords)
    .where(
      and(
        eq(outerRecords.recordId, sourceEntryId),
        eq(outerRecords.state, "set_aside"),
      ),
    )
    .get()
    .pipe(
      Effect.map((row) => row !== undefined),
      Effect.mapError(
        journalPersistence("A returned result's source entry is unreadable."),
      ),
    )

const dropReturn = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entry: JournalEntry
  readonly value: Schema.Schema.Type<typeof TaskReturnedSchema>
}) =>
  input.database.db
    .delete(outerTaskReturns)
    .where(
      and(
        eq(outerTaskReturns.taskId, input.entry.subject),
        eq(outerTaskReturns.sourceTaskId, input.value.sourceTaskId),
        eq(outerTaskReturns.sourceEntryId, input.value.sourceEntryId),
        eq(outerTaskReturns.entryId, input.entry.entryId),
      ),
    )
    .run()
    .pipe(
      Effect.mapError(
        journalPersistence(
          "A return whose source entry was set aside could not be dropped.",
        ),
      ),
    )

function projectReturn(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entry: JournalEntry
  readonly value: Schema.Schema.Type<typeof TaskReturnedSchema>
  readonly returned: AdmittedTaskReturn
  readonly replacing: AdmittedTaskReturn | null
}) {
  const insert = input.database.db.insert(outerTaskReturns).values({
    taskId: input.entry.subject,
    sourceTaskId: input.value.sourceTaskId,
    sourceEntryId: input.value.sourceEntryId,
    entryId: input.entry.entryId,
    admittedAt: input.entry.authoredAt,
    valueJson: canonicalJson(input.returned),
    sequence: input.returned.settlement.sequence,
  })
  return (
    input.replacing === null
      ? insert.onConflictDoNothing()
      : insert.onConflictDoUpdate({
          target: [
            outerTaskReturns.taskId,
            outerTaskReturns.sourceTaskId,
            outerTaskReturns.sourceEntryId,
          ],
          set: {
            valueJson: canonicalJson(input.returned),
            sequence: input.returned.settlement.sequence,
          },
          setWhere: and(
            eq(outerTaskReturns.entryId, input.entry.entryId),
            eq(outerTaskReturns.valueJson, canonicalJson(input.replacing)),
          ),
        })
  )
    .run()
    .pipe(
      Effect.mapError(
        journalPersistence("The admitted return could not be projected."),
      ),
    )
}

export const taskReturnedKind = defineJournalKind({
  kind: "task.returned",
  version: 1,
  group: "conversation",
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  consumer:
    "The requester admits a released result and satisfies its dependency in one commit; the saved conversation workflow consumes detached returns; a computer whose person cannot read the result folds the dependency from the outcome and sequence alone.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the requesting Task's seat next finds the result already admitted and the dependency satisfied, and resumes the Task from it instead of waiting again.",
  },
  schema: TaskReturnedSchema,
  validate: ({ entry, value }) =>
    value.requesterTaskId === entry.subject &&
    value.sourceTaskId !== entry.subject &&
    entry.stream !== null &&
    entry.content[0] === value.resultRef
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A returned result must name its exact requester and a terminal result from another Task.",
          ),
        ),
  summary: ({ value }) => `Received the result of ${value.sourceTaskId}.`,
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      if (yield* sourceSetAside(database, value.sourceEntryId)) {
        yield* dropReturn({ database, entry, value })
        return yield* announceTaskCommit(database, entry.subject)
      }
      const contents = yield* readJournalContent({
        database,
        digests: [value.resultRef],
      }).pipe(
        Effect.mapError(
          journalPersistence("The admitted return content is unavailable."),
        ),
      )
      const held = contents.get(value.resultRef)
      if (
        held === undefined &&
        journalDisclosureRestriction(entry.disclosure).length > 0
      ) {
        const withheld = yield* withheldReturn(entry, value)
        if (withheld !== null)
          yield* projectReturn({
            database,
            entry,
            value,
            returned: withheld,
            replacing: null,
          })
        return yield* announceTaskCommit(database, entry.subject)
      }
      const result = yield* Schema.decodeUnknownEffect(TaskReturnSchema)(
        held,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "The returned result content is malformed.",
            cause,
          ),
        ),
      )
      if (
        result.returnTo.taskId !== entry.subject ||
        result.sourceTaskId !== value.sourceTaskId ||
        result.sourceEntryId !== value.sourceEntryId ||
        result.sourceResultRef !== value.sourceResultRef ||
        result.settlement.lifecycle !== "terminal" ||
        (result.settlement.terminalOutcome?.kind ?? null) !== value.outcome ||
        result.settlement.sequence !== value.sequence ||
        canonicalJson(entry.content.slice(1)) !==
          canonicalJson((result.values ?? []).map((held) => held.ref))
      )
        return yield* journalRefusal(
          "invalid_entry",
          "The returned result content does not match its admission.",
        )
      yield* projectReturn({
        database,
        entry,
        value,
        returned: result,
        replacing:
          journalDisclosureRestriction(entry.disclosure).length > 0
            ? yield* withheldReturn(entry, value)
            : null,
      })
      yield* announceTaskCommit(database, entry.subject)
      return yield* Effect.void
    }),
  resetFold: (database) =>
    database.db
      .delete(outerTaskReturns)
      .run()
      .pipe(
        Effect.asVoid,
        Effect.mapError(
          journalPersistence("The return projection could not be reset."),
        ),
      ),
})

export const refoldReturnsOfSource = (
  database: SqliteGatewayDatabaseService,
  source: { readonly taskId: string; readonly entryId: string },
  takenAgain: boolean,
) =>
  Effect.gen(function* () {
    const sourceEntryId = source.entryId
    if (yield* sourceSetAside(database, sourceEntryId)) {
      const dropped = yield* database.db
        .delete(outerTaskReturns)
        .where(
          and(
            eq(outerTaskReturns.sourceTaskId, source.taskId),
            eq(outerTaskReturns.sourceEntryId, sourceEntryId),
          ),
        )
        .returning({ taskId: outerTaskReturns.taskId })
        .all()
        .pipe(
          Effect.mapError(
            journalPersistence(
              "The returns of a set-aside source entry could not be dropped.",
            ),
          ),
        )
      for (const taskId of new Set(dropped.map((row) => row.taskId)))
        yield* announceTaskCommit(database, taskId)
      return
    }
    if (!takenAgain) return
    const citing = yield* database.db
      .select({ recordId: outerRecords.recordId })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.recordFamily, taskReturnedKind.group),
          inArray(outerRecords.recordSchemaVersion, [
            ...taskReturnedKind.recordSchemaVersions,
          ]),
          recordTakesEffect,
          sql`${recordJsonValue(outerRecords.recordJson, recordEntryValuePath("$.sourceEntryId"))} = ${sourceEntryId}`,
        ),
      )
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence(
            "The returns citing a source entry are unreadable.",
          ),
        ),
      )
    for (const one of citing) {
      const entry = yield* readJournalEntry({
        database,
        entryId: one.recordId,
      })
      if (entry !== null)
        yield* taskReturnedKind.fold({
          entry,
          causes: [],
          stream: [],
          database,
          localComputerId: null,
        })
    }
  })

export const taskReturnAcknowledgedKind = defineJournalKind({
  kind: "task.return.acknowledged",
  version: 2,
  group: "conversation",
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  consumer:
    "The sender records the requester's durable admission before clearing its command outbox.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the sending Task's seat next knows the requester admitted the return and does not send it again.",
  },
  schema: Schema.Struct({
    commandId: Schema.NonEmptyString,
    outcomeEntryId: Schema.NonEmptyString,
    outcomeEntry: LeadRecordSchema,
    requesterTaskId: Schema.NonEmptyString,
  }),
  validate: ({ entry, value }) =>
    entry.stream !== null && entry.subject !== value.requesterTaskId
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A return acknowledgment must belong to its source Task.",
          ),
        ),
  summary: ({ value }) =>
    `The requester ${value.requesterTaskId} admitted the return.`,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})
