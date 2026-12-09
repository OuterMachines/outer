import {
  FleetEd25519Verifier,
  type FleetFactJsonValue,
  type FleetFactRecordFamily,
  type FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import {
  journalRecordSchemaVersion,
  type JournalDisclosureClass,
  type JournalContentObject,
} from "@outer/gate/contracts/journal"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Data, Effect, Context as EffectContext, Schema } from "effect"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  resolveJournalEntry,
  decodeJournalEntryValue,
  type JournalContent,
} from "#outer/journal/content"
import {
  rejectedJournalEntry,
  journalInputKeyed,
  journalPersistence,
  journalReadableRecordSchemaVersions,
  journalRefusal,
  type JournalEntry,
  type JournalPersistenceError,
  JournalRefusal,
  type JournalSeatedFamily,
  type StoredJournalRecord,
} from "#outer/journal/entry"
import {
  setAsideRefusedRows,
  type RecordOrderFold,
} from "#outer/journal/record-rows"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import {
  TASK_ADDRESSED_KINDS,
  TASK_HOLDER_ONLY_KINDS,
  taskKindHolderOnly,
} from "#outer/journal/task-stream-writers"
import {
  REFUSED_BY_ITS_KIND,
  outerJournalHolds,
  outerRecords,
  recordTakesEffect,
} from "#outer/lead/records-schema"

export const JOURNAL_CONTINUITY_READERS = [
  "person-computers",
  "space-computers",
  "seat-successor",
  "command-target",
  "collective-computers",
] as const

export type JournalContinuityReader =
  (typeof JOURNAL_CONTINUITY_READERS)[number]

export type JournalContinuity = {
  readonly reader: JournalContinuityReader
  readonly why: string
}

export class JournalRosterInvalid extends Data.TaggedError(
  "JournalRosterInvalid",
)<{
  readonly message: string
}> {}

export type JournalKind = {
  readonly kind: string
  readonly version: number
  readonly group: FleetFactRecordFamily
  readonly recordSchemaVersion: string
  readonly recordSchemaVersions: ReadonlyArray<string>
  readonly valueSchema: Schema.Top
  readonly scope: FleetFactScope["kind"]
  readonly streams: "author" | ReadonlyArray<JournalSeatedFamily>
  readonly disclosure: JournalDisclosureClass
  readonly consumer: string
  readonly continuity: JournalContinuity
  readonly opensScope: boolean
  readonly replayContent:
    | ((entry: JournalEntry) => ReadonlyArray<string>)
    | undefined
  readonly collectibleBody:
    | ((entry: JournalEntry) => string | undefined)
    | undefined
  readonly subjectOf:
    | ((
        value: FleetFactJsonValue,
      ) => Effect.Effect<string, JournalRefusal, FleetEd25519Verifier>)
    | null
  readonly validate: (
    entry: JournalEntry,
  ) => Effect.Effect<void, JournalRefusal, FleetEd25519Verifier>
  readonly summarize: (
    entry: JournalEntry,
    content: JournalContent,
  ) => Effect.Effect<string, JournalRefusal>
  readonly fold: (input: {
    readonly entry: JournalEntry
    readonly causes: ReadonlyArray<JournalEntry>
    readonly stream: ReadonlyArray<JournalEntry>
    readonly database: SqliteGatewayDatabaseService
    readonly localComputerId: string | null
  }) => Effect.Effect<void, JournalRefusal | JournalPersistenceError>
  readonly extend: (input: {
    readonly entry: JournalEntry
    readonly causes: ReadonlyArray<JournalEntry>
    readonly database: SqliteGatewayDatabaseService
    readonly localComputerId: string | null
  }) => Effect.Effect<void, JournalRefusal | JournalPersistenceError>
  readonly orderChanged: RecordOrderFold | undefined
  readonly resetFold: (
    database: SqliteGatewayDatabaseService,
  ) => Effect.Effect<void, JournalPersistenceError>
  readonly admitted: (input: {
    readonly entry: JournalEntry
    readonly database: SqliteGatewayDatabaseService
  }) => Effect.Effect<void, JournalRefusal | JournalPersistenceError>
  readonly closedOver: (input: {
    readonly entry: JournalEntry
    readonly database: SqliteGatewayDatabaseService
  }) => Effect.Effect<void, JournalRefusal | JournalPersistenceError>
}

export function isSeatedKind(kind: JournalKind) {
  return kind.streams !== "author"
}

export function journalKindAdmitsDisclosure(
  kind: Pick<JournalKind, "disclosure" | "streams">,
  disclosure: JournalDisclosureClass,
) {
  if (disclosure === "private") return kind.disclosure === "private"
  return (
    kind.disclosure === "private" &&
    kind.streams !== "author" &&
    kind.streams.includes("task")
  )
}

export type TypedJournalKind<Value> = JournalKind & {
  readonly encode: (
    value: Value,
  ) => Effect.Effect<FleetFactJsonValue, JournalRefusal>
}

export function defineJournalKind<
  Value,
  Encoded extends FleetFactJsonValue,
>(definition: {
  readonly kind: string
  readonly version: number
  readonly group: FleetFactRecordFamily
  readonly scope: FleetFactScope["kind"]
  readonly streams?: ReadonlyArray<JournalSeatedFamily>
  readonly disclosure: JournalDisclosureClass
  readonly consumer: string
  readonly continuity: JournalContinuity
  readonly opensScope?: true
  readonly replayContent?: (entry: JournalEntry) => ReadonlyArray<string>
  readonly collectibleBody?: (entry: JournalEntry) => string | undefined
  readonly schema: Schema.Codec<Value, Encoded>
  readonly subject?: (
    value: Value,
  ) => Effect.Effect<string, never, FleetEd25519Verifier>
  readonly validate: (input: {
    readonly entry: JournalEntry
    readonly value: Value
  }) => Effect.Effect<void, JournalRefusal, FleetEd25519Verifier>
  readonly summary: (input: {
    readonly entry: JournalEntry
    readonly value: Value
    readonly content: JournalContent
  }) => string
  readonly fold: (input: {
    readonly entry: JournalEntry
    readonly value: Value
    readonly causes: ReadonlyArray<JournalEntry>
    readonly stream: ReadonlyArray<JournalEntry>
    readonly database: SqliteGatewayDatabaseService
    readonly localComputerId: string | null
  }) => Effect.Effect<void, JournalRefusal | JournalPersistenceError>
  readonly extend?: (input: {
    readonly entry: JournalEntry
    readonly value: Value
    readonly causes: ReadonlyArray<JournalEntry>
    readonly database: SqliteGatewayDatabaseService
    readonly localComputerId: string | null
  }) => Effect.Effect<void, JournalRefusal | JournalPersistenceError>
  readonly orderChanged?: RecordOrderFold
  readonly resetFold: (
    database: SqliteGatewayDatabaseService,
  ) => Effect.Effect<void, JournalPersistenceError>
  readonly admitted?: (input: {
    readonly entry: JournalEntry
    readonly value: Value
    readonly database: SqliteGatewayDatabaseService
  }) => Effect.Effect<void, JournalRefusal | JournalPersistenceError>
  readonly closedOver?: (input: {
    readonly entry: JournalEntry
    readonly value: Value
    readonly database: SqliteGatewayDatabaseService
  }) => Effect.Effect<void, JournalRefusal | JournalPersistenceError>
}): TypedJournalKind<Value> {
  const decodeValue = (value: FleetFactJsonValue) =>
    Schema.decodeUnknownEffect(definition.schema)(value, {
      onExcessProperty: "error",
    }).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          `The ${definition.kind}@${definition.version} value is not an exact current contract.`,
          cause,
        ),
      ),
    )
  return {
    kind: definition.kind,
    version: definition.version,
    group: definition.group,
    recordSchemaVersion: journalRecordSchemaVersion(
      definition.kind,
      definition.version,
    ),
    recordSchemaVersions: journalReadableRecordSchemaVersions(
      definition.kind,
      definition.version,
    ),
    valueSchema: definition.schema,
    scope: definition.scope,
    streams: definition.streams ?? "author",
    disclosure: definition.disclosure,
    consumer: definition.consumer,
    continuity: definition.continuity,
    opensScope: definition.opensScope === true,
    collectibleBody: definition.collectibleBody,
    replayContent: definition.replayContent,
    subjectOf:
      definition.subject === undefined
        ? null
        : (value) =>
            decodeValue(value).pipe(
              Effect.flatMap((decoded) =>
                definition.subject === undefined
                  ? Effect.succeed("")
                  : definition.subject(decoded),
              ),
            ),
    validate: (entry) =>
      decodeValue(entry.value).pipe(
        Effect.flatMap((value) => definition.validate({ entry, value })),
      ),
    summarize: (entry, content) =>
      decodeValue(entry.value).pipe(
        Effect.map((value) => definition.summary({ entry, value, content })),
      ),
    fold: ({ entry, causes, stream, database, localComputerId }) =>
      decodeValue(entry.value).pipe(
        Effect.flatMap((value) =>
          definition.fold({
            entry,
            value,
            causes,
            stream,
            database,
            localComputerId,
          }),
        ),
      ),
    extend: ({ entry, causes, database, localComputerId }) =>
      decodeValue(entry.value).pipe(
        Effect.flatMap((value) =>
          definition.extend === undefined
            ? definition.fold({
                entry,
                value,
                causes,
                stream: [entry],
                database,
                localComputerId,
              })
            : definition.extend({
                entry,
                value,
                causes,
                database,
                localComputerId,
              }),
        ),
      ),
    orderChanged: definition.orderChanged,
    resetFold: definition.resetFold,
    admitted: ({ entry, database }) =>
      definition.admitted === undefined
        ? Effect.void
        : decodeValue(entry.value).pipe(
            Effect.flatMap((value) =>
              definition.admitted === undefined
                ? Effect.void
                : definition.admitted({ entry, value, database }),
            ),
          ),
    closedOver: ({ entry, database }) =>
      definition.closedOver === undefined
        ? Effect.void
        : decodeValue(entry.value).pipe(
            Effect.flatMap((value) =>
              definition.closedOver === undefined
                ? Effect.void
                : definition.closedOver({ entry, value, database }),
            ),
          ),
    encode: (value) =>
      Schema.encodeEffect(definition.schema)(value).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            `The ${definition.kind}@${definition.version} value cannot be encoded.`,
            cause,
          ),
        ),
      ),
  }
}

type JournalRegistry = {
  readonly kinds: ReadonlyArray<JournalKind>
  readonly groups: ReadonlyArray<FleetFactRecordFamily>
  readonly find: (
    group: string,
    recordSchemaVersion: string,
  ) => JournalKind | undefined
  readonly validateResolved: (
    kind: JournalKind,
    entry: JournalEntry,
  ) => Effect.Effect<JournalEntry, JournalRefusal, FleetEd25519Verifier>
  readonly validate: (
    kind: JournalKind,
    stored: StoredJournalRecord,
    valueContent?: JournalContentObject,
  ) => Effect.Effect<JournalEntry, JournalRefusal, FleetEd25519Verifier>
  readonly admitLocal: (input: {
    readonly kind: JournalKind
    readonly entry: JournalEntry
    readonly valueContent: JournalContentObject | undefined
    readonly database: SqliteGatewayDatabaseService
    readonly localComputerId: string | null
  }) => Effect.Effect<
    JournalEntry,
    JournalRefusal | JournalPersistenceError,
    FleetEd25519Verifier
  >
  readonly admitReceived: (input: {
    readonly stored: StoredJournalRecord
    readonly database: SqliteGatewayDatabaseService
    readonly localComputerId: string | null
  }) => Effect.Effect<
    void,
    JournalRefusal | JournalPersistenceError,
    FleetEd25519Verifier
  >
  readonly resumeHeld: (
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
  ) => Effect.Effect<
    void,
    JournalRefusal | JournalPersistenceError,
    FleetEd25519Verifier
  >
}

export const holderOnlyKind = (kind: JournalKind) =>
  kind.streams !== "author" &&
  kind.streams.includes("task") &&
  taskKindHolderOnly(kind.kind)

export class JournalKinds extends EffectContext.Service<
  JournalKinds,
  JournalRegistry
>()("@outer/distro/JournalKinds") {}

const continuityReaderFits = {
  "person-computers": (kind) => kind.scope === "context",
  "space-computers": (kind) => kind.scope === "space",
  "seat-successor": (kind) => kind.streams !== "author",
  "command-target": () => true,
  "collective-computers": (kind) => kind.scope === "collective",
} satisfies Readonly<
  Record<JournalContinuityReader, (kind: JournalKind) => boolean>
>

function continuityProblem(kind: JournalKind) {
  const name = `${kind.kind}.v${kind.version}`
  if (!JOURNAL_CONTINUITY_READERS.includes(kind.continuity.reader))
    return `${name} names a continuity reader Outer does not know.`
  const why = kind.continuity.why.trim()
  if (why.length === 0 || !why.endsWith("."))
    return `${name} does not say, in a sentence, why its reader needs it while the computer that wrote it is away.`
  if (!continuityReaderFits[kind.continuity.reader](kind))
    return `${name} names ${kind.continuity.reader} as the computer that reads it while its writer is away, which a ${kind.scope} kind on ${kind.streams === "author" ? "its author's" : "seated"} streams cannot have.`
  return undefined
}

function taskWriterProblem(kind: JournalKind) {
  const onTaskStream =
    kind.streams !== "author" && kind.streams.includes("task")
  const holderOnly = TASK_HOLDER_ONLY_KINDS.has(kind.kind)
  const addressed = TASK_ADDRESSED_KINDS.has(kind.kind)
  if (onTaskStream && holderOnly === addressed)
    return `${kind.kind}.v${kind.version} is written on a Task's stream, so it is named once, either among the kinds only the Task's holder writes or among the kinds addressed to the Task.`
  if (!onTaskStream && (holderOnly || addressed))
    return `${kind.kind}.v${kind.version} is not written on a Task's stream, so it is named neither among the kinds only the Task's holder writes nor among the kinds addressed to the Task.`
  return undefined
}

function journalRosterProblems(kinds: ReadonlyArray<JournalKind>) {
  const seen = new Set<string>()
  const problems: Array<string> = []
  for (const kind of kinds) {
    const problem = continuityProblem(kind)
    if (problem !== undefined) problems.push(problem)
    const writers = taskWriterProblem(kind)
    if (writers !== undefined) problems.push(writers)
    for (const recordSchemaVersion of kind.recordSchemaVersions) {
      const key = `${kind.group}:${recordSchemaVersion}`
      if (seen.has(key))
        problems.push(`${key} is registered by more than one kind.`)
      seen.add(key)
    }
  }
  return problems
}

export function makeJournalRegistry(
  kinds: ReadonlyArray<JournalKind>,
): JournalRegistry {
  const problems = journalRosterProblems(kinds)
  if (problems.length > 0)
    throw new JournalRosterInvalid({ message: problems.join(" ") })
  const byKey = new Map<string, JournalKind>(
    kinds.flatMap((kind) =>
      kind.recordSchemaVersions.map((recordSchemaVersion) => [
        `${kind.group}:${recordSchemaVersion}`,
        kind,
      ]),
    ),
  )
  const groups = [...new Set(kinds.map((kind) => kind.group))].sort()
  const find = (group: string, recordSchemaVersion: string) =>
    byKey.get(`${group}:${recordSchemaVersion}`)

  const validateEntry = (kind: JournalKind, entry: JournalEntry) =>
    Effect.gen(function* () {
      if (
        entry.kind !== kind.kind ||
        entry.version !== kind.version ||
        entry.group !== kind.group
      )
        return yield* Effect.fail(
          journalRefusal(
            "invalid_entry",
            "The Journal entry does not carry its registered kind@version.",
          ),
        )
      if (
        entry.scope.kind !== kind.scope ||
        (kind.streams === "author"
          ? entry.stream !== null || entry.task !== null || entry.claim !== null
          : entry.stream === null ||
            !kind.streams.includes(entry.stream.family) ||
            (entry.stream.family === "task"
              ? entry.task !== entry.subject ||
                (entry.claim === null) === taskKindHolderOnly(kind.kind)
              : entry.task !== null || entry.claim !== null))
      )
        return yield* Effect.fail(
          journalRefusal(
            "invalid_entry",
            "The Journal entry is outside its kind's scope or stream, or a Task's entry that only its holder may write carries no claim stamp, or an entry addressed to the Task carries one.",
          ),
        )
      if (
        kind.streams !== "author"
          ? kind.subjectOf !== null
          : kind.subjectOf === null ||
            (yield* kind.subjectOf(entry.value)) !== entry.subject
      )
        return yield* Effect.fail(
          journalRefusal(
            "invalid_entry",
            "The Journal entry subject does not follow its kind's subject rule.",
          ),
        )
      if (!journalKindAdmitsDisclosure(kind, entry.disclosure))
        return yield* Effect.fail(
          journalRefusal(
            "invalid_entry",
            "The Journal entry disclosure class is neither its kind's class nor a Task's read restriction on a Task stream.",
          ),
        )
      if (journalInputKeyed(entry) !== (entry.command.inputKey !== undefined))
        return yield* Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A restricted Journal entry keys its input digest with a key held in its content, and an unrestricted entry does not.",
          ),
        )
      yield* kind.validate(entry)
      return entry
    })

  const validate: JournalRegistry["validate"] = (kind, stored, valueContent) =>
    decodeJournalEntryValue(stored, valueContent).pipe(
      Effect.flatMap((entry) => validateEntry(kind, entry)),
    )

  const citedCauses = (
    entry: JournalEntry,
    database: SqliteGatewayDatabaseService,
    stored: "all" | "found",
  ) =>
    Effect.gen(function* () {
      const ids = [...new Set(entry.causes.map((cause) => cause.factId))]
      if (ids.length === 0) return []
      const rows = yield* database.db
        .select({
          recordJson: outerRecords.recordJson,
          revision: outerRecords.revision,
          recordFamily: outerRecords.recordFamily,
          recordSchemaVersion: outerRecords.recordSchemaVersion,
        })
        .from(outerRecords)
        .where(and(inArray(outerRecords.recordId, ids), recordTakesEffect))
        .orderBy(asc(outerRecords.recordId))
        .all()
        .pipe(
          Effect.mapError(
            journalPersistence("The entry's cited causes could not be read."),
          ),
        )
      if (stored === "all" && rows.length !== ids.length)
        return yield* Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A Journal entry cannot be recorded before every entry it cites.",
          ),
        )
      const causes: Array<JournalEntry> = []
      for (const row of rows) {
        if (find(row.recordFamily, row.recordSchemaVersion) === undefined)
          continue
        causes.push(
          yield* resolveJournalEntry(
            {
              record: yield* decodeStoredRecord(row.recordJson).pipe(
                Effect.mapError((cause) =>
                  journalRefusal(
                    "invalid_entry",
                    "A cited record does not read.",
                    cause,
                  ),
                ),
              ),
              revision: row.revision,
            },
            database,
          ),
        )
      }
      return causes
    })

  const fold = (
    kind: JournalKind,
    entry: JournalEntry,
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
    stored: "all" | "found",
  ) =>
    Effect.gen(function* () {
      const causes = yield* citedCauses(entry, database, stored)
      if (isSeatedKind(kind))
        return yield* kind.extend({ entry, causes, database, localComputerId })
      return yield* kind.fold({
        entry,
        causes,
        stream: [],
        database,
        localComputerId,
      })
    }).pipe(
      Effect.catchTag("JournalRefusal", (failure) => {
        const id = failure.awaitedEntryId
        if (id === undefined) return Effect.fail(failure)
        return Effect.gen(function* () {
          const rejected = yield* database.db
            .select({ id: outerRecords.recordId })
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.recordId, id),
                eq(outerRecords.state, "set_aside"),
                eq(outerRecords.setAsideReason, REFUSED_BY_ITS_KIND),
              ),
            )
            .get()
            .pipe(
              Effect.mapError(
                journalPersistence(
                  "The cited Journal entry's disposition could not be read.",
                ),
              ),
            )
          return yield* Effect.fail(
            rejected === undefined
              ? failure
              : rejectedJournalEntry(
                  entry.entryId,
                  `The required Journal entry ${id} was refused by its kind.`,
                ),
          )
        })
      }),
    )

  const admitLocal: JournalRegistry["admitLocal"] = (input) =>
    Effect.gen(function* () {
      const entry = yield* validate(
        input.kind,
        { record: input.entry.record, revision: input.entry.revision },
        input.valueContent,
      )
      yield* input.kind.admitted({ entry, database: input.database })
      yield* fold(
        input.kind,
        entry,
        input.database,
        input.localComputerId,
        "all",
      )
      return entry
    })

  const storesWithHolds = new WeakSet<SqliteGatewayDatabaseService["db"]>()

  const interpret = (
    kind: JournalKind,
    stored: StoredJournalRecord,
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
  ) =>
    Effect.gen(function* () {
      const entry = yield* resolveJournalEntry(stored, database).pipe(
        Effect.flatMap((resolved) =>
          // This check uses only the signed entry and its resolved value.
          validateEntry(kind, resolved).pipe(
            Effect.mapError((failure) =>
              (failure.code === "invalid_entry" ||
                failure.code === "domain_refused") &&
              (failure.cause === undefined ||
                Schema.isSchemaError(failure.cause))
                ? new JournalRefusal({
                    code: failure.code,
                    message: failure.message,
                    cause: failure.cause,
                    rejectedEntryId: resolved.entryId,
                  })
                : failure,
            ),
          ),
        ),
      )
      yield* kind.admitted({ entry, database })
      yield* fold(kind, entry, database, localComputerId, "found")
      return entry
    })

  const foldAwaiting = (
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
  ) =>
    Effect.gen(function* () {
      if (!storesWithHolds.has(database.db)) return
      const holds = yield* database.db
        .select()
        .from(outerJournalHolds)
        .orderBy(asc(outerJournalHolds.heldAt), asc(outerJournalHolds.sequence))
        .all()
        .pipe(
          Effect.mapError(journalPersistence("Journal holds are unreadable.")),
        )
      if (holds.length === 0) storesWithHolds.delete(database.db)
      for (const hold of holds)
        yield* withSqliteTransaction(
          foldHeld(hold, database, localComputerId),
          database,
        ).pipe(
          Effect.catch((failure) =>
            Effect.logWarning(
              "A previously held Journal entry could not be folded.",
              {
                recordId: hold.heldRecordId,
                message: failure.message,
              },
            ),
          ),
        )
    })

  const foldHeld = (
    hold: typeof outerJournalHolds.$inferSelect,
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
  ) =>
    Effect.gen(function* () {
      const kind = find(hold.recordFamily, hold.recordSchemaVersion)
      if (kind === undefined) return
      const row = yield* database.db
        .select({
          recordJson: outerRecords.recordJson,
          revision: outerRecords.revision,
          state: outerRecords.state,
        })
        .from(outerRecords)
        .where(eq(outerRecords.recordId, hold.heldRecordId))
        .get()
        .pipe(
          Effect.mapError(journalPersistence("A held entry is unreadable.")),
        )
      if (row === undefined) return
      if (row.state === "set_aside") {
        yield* database.db
          .delete(outerJournalHolds)
          .where(eq(outerJournalHolds.heldRecordId, hold.heldRecordId))
          .run()
          .pipe(
            Effect.mapError(
              journalPersistence(
                "A held entry the lead set aside could not be let go.",
              ),
            ),
          )
        return
      }
      const record = yield* decodeStoredRecord(row.recordJson).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A held record does not read.",
            cause,
          ),
        ),
      )
      const interpreted = yield* interpret(
        kind,
        { record, revision: row.revision },
        database,
        localComputerId,
      ).pipe(
        Effect.as(true),
        Effect.catchTag("JournalRefusal", (failure) =>
          Effect.gen(function* () {
            if (failure.code === "awaits_record") return false
            if (failure.rejectedEntryId !== hold.heldRecordId)
              return yield* failure
            yield* setAsideRefusedRows(
              database,
              [hold.heldRecordId],
              REFUSED_BY_ITS_KIND,
            ).pipe(
              Effect.mapError(
                journalPersistence(
                  "A refused Journal hold could not be set aside.",
                ),
              ),
            )
            return true
          }),
        ),
      )
      if (!interpreted) return
      yield* database.db
        .delete(outerJournalHolds)
        .where(eq(outerJournalHolds.heldRecordId, hold.heldRecordId))
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence("A read Journal hold could not be released."),
          ),
        )
    })

  const admitReceived: JournalRegistry["admitReceived"] = (input) =>
    Effect.gen(function* () {
      const entry = yield* resolveJournalEntry(input.stored, input.database)
      const kind = find(
        entry.group,
        journalRecordSchemaVersion(entry.kind, entry.version),
      )
      if (kind === undefined) return
      yield* interpret(
        kind,
        input.stored,
        input.database,
        input.localComputerId,
      )
      // The record that woke a pre-upgrade hold is committed independently
      // of that hold's fold. Coalesce retries from the same intake batch.
      if (storesWithHolds.has(input.database.db)) {
        const verifier = yield* FleetEd25519Verifier
        yield* afterSqliteTransactionCommit(
          foldAwaiting(input.database, input.localComputerId).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
            Effect.catch((failure) => Effect.logWarning(failure.message)),
          ),
          input.database,
          "fold-legacy-journal-holds",
        )
      }
    })

  const resumeHeld: JournalRegistry["resumeHeld"] = (
    database,
    localComputerId,
  ) =>
    Effect.gen(function* () {
      const holds = yield* database.db
        .select()
        .from(outerJournalHolds)
        .orderBy(asc(outerJournalHolds.heldAt), asc(outerJournalHolds.sequence))
        .all()
        .pipe(
          Effect.mapError(journalPersistence("Journal holds are unreadable.")),
        )
      if (holds.length > 0) storesWithHolds.add(database.db)
      for (const hold of holds) {
        yield* withSqliteTransaction(
          foldHeld(hold, database, localComputerId),
          database,
        ).pipe(
          Effect.catch((failure) =>
            Effect.logWarning(
              "A previously held Journal entry could not be folded on startup.",
              {
                recordId: hold.heldRecordId,
                message: failure.message,
              },
            ),
          ),
        )
      }
    })

  return {
    kinds,
    groups,
    find,
    validate,
    validateResolved: validateEntry,
    admitLocal,
    admitReceived,
    resumeHeld,
  }
}
