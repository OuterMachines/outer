import {
  forgetJournalReads,
  journalScopeChanged,
  noteJournalContentCollected,
} from "#outer/journal/journal-read-cache"
import {
  type FleetFactEnvelope,
  type FleetFactJsonValue,
  type FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import {
  decodeJournalContentObject,
  type JournalContentObject,
} from "@outer/gate/contracts/journal"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  type CanonicalJsonEncoder,
} from "@outer/utils/canonical-json"
import { and, eq, inArray, isNotNull, ne, notInArray, sql } from "drizzle-orm"
import { Effect, Option } from "effect"
import {
  outerFleetFacts,
  outerJournalContent,
} from "#outer/database/fleet-fact-schema"
import {
  decodeJournalEntryHeader,
  journalDigest,
  journalEntryWithValue,
  journalInputDigest,
  journalKeyedInputDigest,
  journalPersistence,
  journalRefusal,
  journalScopeIdentityId,
  type JournalEntry,
} from "#outer/journal/entry"
import {
  removeJournalSearchContent,
  removeSearchContentDigests,
} from "#outer/search/search-index"
import { refreshTaskSearchState } from "#outer/search/task-state"
import {
  afterSqliteTransactionCommit,
  SqliteTransactionContext,
  type SqliteTransactionState,
} from "#outer/database/sqlite-transaction"
import { lastWrittenAt, noteTablesRead } from "#outer/database/table-read-cache"
import { writeClockOf } from "#outer/database/write-clock"
import {
  collectUnnamedJournalTexts,
  expandJournalValue,
  expandJson,
  internJson,
  journalJsonWeight,
  journalTextNonce,
  journalTextPlace,
  journalTextRefsOf,
  journalTextRows,
  noteJournalTextsWritten,
  readJournalTexts,
  CONTENT_NAMESPACE,
} from "#outer/journal/texts"
import { makeWeighedCache } from "#outer/util/weighed-cache"

export type JournalContent = ReadonlyMap<string, FleetFactJsonValue>

const decodeStoredValue = (text: string) =>
  Effect.try({
    try: (): FleetFactJsonValue => JSON.parse(text),
    catch: (cause) => cause,
  })

export function journalValueAsStored(
  value: FleetFactJsonValue,
  encoder?: CanonicalJsonEncoder,
) {
  return value !== null && typeof value === "object"
    ? decodeStoredValue((encoder?.encode ?? canonicalJson)(value))
    : Effect.succeed(value)
}

export function journalContentDigest(
  input: {
    readonly nonce: string
    readonly value: FleetFactJsonValue
  },
  encoder?: CanonicalJsonEncoder,
) {
  return journalDigest(
    CONTENT_NAMESPACE,
    {
      nonce: input.nonce,
      value: input.value,
    },
    encoder,
  )
}

export function journalValueDigest(
  input: {
    readonly scope: FleetFactScope
    readonly subject: string
    readonly nonce: string
    readonly value: FleetFactJsonValue
  },
  encoder?: CanonicalJsonEncoder,
) {
  return journalDigest("outer.journal.entry-value.v1", input, encoder)
}

type JournalValueBinding = {
  readonly scope: FleetFactScope
  readonly subject: string
}

const CONTENT_BINDING = "content"
const digestedHere = new WeakMap<JournalContentObject, string>()

function bindingOf(value: JournalValueBinding | undefined) {
  return value === undefined
    ? CONTENT_BINDING
    : `value\n${value.scope.kind}\n${journalScopeIdentityId(value.scope)}\n${value.subject}`
}

export function noteJournalContentDigested(
  object: JournalContentObject,
  value?: JournalValueBinding,
) {
  digestedHere.set(object, `${object.digest}\n${bindingOf(value)}`)
  return object
}

export function verifyJournalContent(
  objects: ReadonlyArray<JournalContentObject>,
  entryValue?: {
    readonly digest: string
    readonly scope: FleetFactScope
    readonly subject: string
  },
) {
  return Effect.forEach(objects, (object) =>
    Effect.gen(function* () {
      const decoded = yield* decodeJournalContentObject(object).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A Journal content object is not an exact current contract.",
            cause,
          ),
        ),
      )
      const bound = entryValue?.digest === decoded.digest
      if (
        digestedHere.get(object) ===
        `${decoded.digest}\n${bindingOf(bound ? entryValue : undefined)}`
      )
        return decoded
      const digest = bound
        ? yield* journalValueDigest({
            scope: entryValue.scope,
            subject: entryValue.subject,
            nonce: decoded.nonce,
            value: decoded.value,
          })
        : yield* journalContentDigest(decoded)
      if (digest !== decoded.digest)
        return yield* Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A Journal content object does not match its digest.",
          ),
        )
      return decoded
    }),
  )
}

export function storeJournalContent(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly subject: string
  readonly objects: ReadonlyArray<JournalContentObject>
  readonly valueRef?: string
  readonly encoder?: CanonicalJsonEncoder
}) {
  return Effect.gen(function* () {
    const objects = yield* verifyJournalContent(
      input.objects,
      input.valueRef === undefined
        ? undefined
        : {
            digest: input.valueRef,
            scope: input.scope,
            subject: input.subject,
          },
    )
    if (objects.length === 0) return
    const place = journalTextPlace(input.scope, input.subject)
    const encode = input.encoder?.encode ?? canonicalJson
    const texts = new Map<string, string>()
    const rows = objects.map((object) => {
      const held =
        object.digest === input.valueRef
          ? { value: object.value, refs: null, texts: new Map() }
          : internJson(object.value, place)
      for (const [digest, text] of held.texts) texts.set(digest, text)
      return {
        digest: object.digest,
        scopeKind: input.scope.kind,
        scopeIdentityId: journalScopeIdentityId(input.scope),
        subject: input.subject,
        nonce: object.nonce,
        valueJson: encode(held.value),
        textsJson: held.refs === null ? null : canonicalJson(held.refs),
      }
    })
    yield* input.database.db
      .insert(outerJournalContent)
      .values([
        ...(yield* journalTextRows({ database: input.database, place, texts })),
        ...rows,
      ])
      .onConflictDoNothing()
      .run()
      .pipe(
        Effect.mapError(
          journalPersistence("Journal content could not be stored."),
        ),
      )
    yield* noteJournalTextsWritten(input.database, texts)
    const transaction = yield* writeTransactionOf(input.database)
    if (transaction !== undefined) {
      const held =
        contentInTransaction.get(transaction) ??
        new Map<string, FleetFactJsonValue>()
      contentInTransaction.set(transaction, held)
      for (const object of objects) held.set(object.digest, object.value)
    }
    yield* afterSqliteTransactionCommit(
      Effect.sync(() => {
        for (const object of objects)
          rememberContent(object.digest, object.value)
      }),
      input.database,
      `journal-content-stored:${objects.map((object) => object.digest).join(",")}`,
    )
  })
}

function contentRows(
  database: SqliteGatewayDatabaseService,
  digests: ReadonlyArray<string>,
) {
  return digests.length === 0
    ? Effect.succeed([])
    : database.db
        .select()
        .from(outerJournalContent)
        .where(inArray(outerJournalContent.digest, [...new Set(digests)]))
        .all()
        .pipe(
          Effect.mapError(journalPersistence("Journal content is unreadable.")),
        )
}

function storedContentValues(
  database: SqliteGatewayDatabaseService,
  rows: ReadonlyArray<typeof outerJournalContent.$inferSelect>,
) {
  return Effect.gen(function* () {
    const decoded = yield* Effect.forEach(rows, (row) =>
      Effect.all({
        value: decodeStoredValue(row.valueJson),
        refs: journalTextRefsOf(row.textsJson),
      }).pipe(Effect.map((stored) => ({ row, ...stored }))),
    )
    const texts = yield* readJournalTexts({
      database,
      digests: decoded.flatMap(({ refs }) =>
        refs === null ? [] : Object.values(refs),
      ),
    })
    return yield* Effect.forEach(decoded, ({ row, value, refs }) =>
      refs === null
        ? Effect.succeed({ row, value })
        : expandJson(value, refs, texts).pipe(
            Effect.map((expanded) => ({ row, value: expanded })),
          ),
    )
  }).pipe(
    Effect.mapError(journalPersistence("Stored Journal content is not JSON.")),
  )
}

const CONTENT_CACHE_SIZE = 1024
const CONTENT_CACHE_BYTES = 4 * 1024 * 1024
const contentByDigest = makeWeighedCache<string, FleetFactJsonValue>({
  entries: CONTENT_CACHE_SIZE,
  bytes: CONTENT_CACHE_BYTES,
  weigh: journalJsonWeight,
})

function rememberContent(digest: string, value: FleetFactJsonValue) {
  contentByDigest.set(digest, value)
}

const contentInTransaction = new WeakMap<
  SqliteTransactionState,
  Map<string, FleetFactJsonValue>
>()
const contentCollectedIn = new WeakSet<SqliteTransactionState>()

const writeTransactionOf = (database: SqliteGatewayDatabaseService) =>
  Effect.map(SqliteTransactionContext, (transaction) =>
    Option.isSome(transaction) &&
    transaction.value.database === database.db &&
    transaction.value.readOnly !== true
      ? transaction.value
      : undefined,
  )

const forgetJournalContent = (digests?: ReadonlyArray<string>) =>
  Effect.sync(() => {
    if (digests === undefined) contentByDigest.clear()
    else for (const digest of digests) contentByDigest.delete(digest)
  })

function forgetCollectedContent(
  database: SqliteGatewayDatabaseService,
  digests?: ReadonlyArray<string>,
) {
  return writeTransactionOf(database).pipe(
    Effect.tap((transaction) =>
      Effect.sync(() => {
        if (transaction === undefined) return
        contentCollectedIn.add(transaction)
        const held = contentInTransaction.get(transaction)
        if (held === undefined) return
        if (digests === undefined) held.clear()
        else for (const digest of digests) held.delete(digest)
      }),
    ),
    Effect.andThen(forgetJournalContent(digests)),
    Effect.andThen(
      afterSqliteTransactionCommit(
        forgetJournalContent(digests),
        database,
        `journal-content-collected:${digests?.join(",") ?? "*"}`,
      ),
    ),
  )
}

const CONTENT_TABLES = ["outer_journal_content"]
const ABSENCES_KEPT = 4096
const contentAbsences = new WeakMap<object, Map<string, number>>()

function absencesOf(database: SqliteGatewayDatabaseService) {
  const known = contentAbsences.get(database.db)
  if (known !== undefined) return known
  const made = new Map<string, number>()
  contentAbsences.set(database.db, made)
  return made
}

const absenceReader = (database: SqliteGatewayDatabaseService) =>
  Effect.map(SqliteTransactionContext, (transaction) =>
    Option.isNone(transaction)
      ? { usable: true, records: true, openedAt: null, held: undefined }
      : transaction.value.database !== database.db
        ? { usable: false, records: false, openedAt: null, held: undefined }
        : transaction.value.readOnly === true
          ? {
              usable: transaction.value.openedAt !== undefined,
              records: transaction.value.openedAt !== undefined,
              openedAt: transaction.value.openedAt ?? null,
              held: undefined,
            }
          : {
              usable: true,
              records: !contentCollectedIn.has(transaction.value),
              openedAt: null,
              held: contentInTransaction.get(transaction.value),
            },
  )

export function readJournalContent(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly digests: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const content = new Map<string, FleetFactJsonValue>()
    const clock = writeClockOf(input.database)
    const absent = absencesOf(input.database)
    const reader = yield* absenceReader(input.database)
    const changedAt = lastWrittenAt(clock, CONTENT_TABLES)
    const settledFor =
      reader.usable &&
      (reader.openedAt === null || changedAt <= reader.openedAt)
    const missing: Array<string> = []
    for (const digest of input.digests) {
      const known = contentByDigest.get(digest) ?? reader.held?.get(digest)
      const absentSince = absent.get(digest)
      if (known !== undefined) content.set(digest, known)
      else if (
        !settledFor ||
        absentSince === undefined ||
        changedAt > absentSince
      )
        missing.push(digest)
    }
    if (missing.length < input.digests.length)
      yield* noteTablesRead(CONTENT_TABLES)
    const startedAt = clock.generation
    const found = new Set<string>()
    for (const { row, value } of yield* storedContentValues(
      input.database,
      yield* contentRows(input.database, missing),
    )) {
      rememberContent(row.digest, value)
      content.set(row.digest, value)
      found.add(row.digest)
    }
    if (
      reader.records &&
      (reader.openedAt === null ||
        lastWrittenAt(clock, CONTENT_TABLES) <= reader.openedAt)
    )
      for (const digest of missing) {
        if (found.has(digest)) continue
        absent.delete(digest)
        absent.set(digest, startedAt)
        if (absent.size > ABSENCES_KEPT) {
          const oldest = absent.keys().next()
          if (oldest.done !== true) absent.delete(oldest.value)
        }
      }
    return content satisfies JournalContent
  })
}

export function readStoredJournalContentWithin(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly subject: string
  readonly digest: string
  readonly budget: number
}) {
  return Effect.gen(function* () {
    const stored = yield* input.database.db
      .select({
        valueJson: sql<
          string | null
        >`case when length(cast(${outerJournalContent.valueJson} as blob)) <= ${input.budget} then ${outerJournalContent.valueJson} else null end`,
        bytes: sql<number>`length(cast(${outerJournalContent.valueJson} as blob))`,
        textsJson: outerJournalContent.textsJson,
      })
      .from(outerJournalContent)
      .where(
        and(
          eq(outerJournalContent.digest, input.digest),
          eq(outerJournalContent.scopeKind, input.scope.kind),
          eq(
            outerJournalContent.scopeIdentityId,
            journalScopeIdentityId(input.scope),
          ),
          eq(outerJournalContent.subject, input.subject),
        ),
      )
      .get()
      .pipe(
        Effect.mapError(journalPersistence("Journal content is unreadable.")),
      )
    if (stored === undefined) return { kind: "absent" as const }
    if (stored.valueJson === null) return { kind: "over" as const }
    const refs = yield* journalTextRefsOf(stored.textsJson).pipe(
      Effect.mapError(journalPersistence("Journal content is unreadable.")),
    )
    const named = refs === null ? [] : [...new Set(Object.values(refs))]
    const textBytes =
      named.length === 0
        ? 0
        : (yield* input.database.db
            .select({
              bytes: sql<number>`length(cast(${outerJournalContent.valueJson} as blob))`,
            })
            .from(outerJournalContent)
            .where(inArray(outerJournalContent.digest, named))
            .all()
            .pipe(
              Effect.mapError(
                journalPersistence("Journal content is unreadable."),
              ),
            )).reduce((total, row) => total + row.bytes, 0)
    if (stored.bytes + textBytes > input.budget)
      return { kind: "over" as const }
    const value = yield* decodeStoredValue(stored.valueJson).pipe(
      Effect.flatMap((parsed) =>
        expandJournalValue({ database: input.database, value: parsed, refs }),
      ),
      Effect.mapError(
        journalPersistence("Stored Journal content is not JSON."),
      ),
    )
    return {
      kind: "read" as const,
      value,
      bytes: stored.bytes + textBytes,
    }
  })
}

export function heldJournalContent(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly digests: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const transaction = yield* writeTransactionOf(input.database)
    const held =
      transaction === undefined
        ? undefined
        : contentInTransaction.get(transaction)
    const unknown = input.digests.filter(
      (digest) => !contentByDigest.has(digest) && held?.has(digest) !== true,
    )
    if (unknown.length === 0) return input.digests
    const stored = new Set(
      (yield* input.database.db
        .select({ digest: outerJournalContent.digest })
        .from(outerJournalContent)
        .where(inArray(outerJournalContent.digest, unknown))
        .all()
        .pipe(
          Effect.mapError(journalPersistence("Journal content is unreadable.")),
        )).map((row) => row.digest),
    )
    return input.digests.filter(
      (digest) => !unknown.includes(digest) || stored.has(digest),
    )
  })
}

export function exportJournalContent(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly digests: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const objects: Array<JournalContentObject> = []
    for (const { row, value } of yield* storedContentValues(
      input.database,
      yield* contentRows(input.database, input.digests),
    ))
      objects.push({ digest: row.digest, nonce: row.nonce, value })
    return objects
  })
}

export function journalEntryContentDigests(
  entry: Pick<JournalEntry, "content" | "command" | "valueRef">,
) {
  return [
    ...entry.content,
    ...(entry.command.inputKey === undefined ? [] : [entry.command.inputKey]),
    ...(entry.valueRef === undefined ? [] : [entry.valueRef]),
  ]
}

export function journalContentDigestsOf(envelope: FleetFactEnvelope) {
  return decodeJournalEntryHeader(envelope).pipe(
    Effect.map(journalEntryContentDigests),
  )
}

export function journalCommandInputMatches(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entries: ReadonlyArray<Pick<JournalEntry, "content" | "command">>
  readonly input: FleetFactJsonValue
}) {
  return Effect.gen(function* () {
    const keyRefs = [
      ...new Set(
        input.entries.flatMap((entry) =>
          entry.command.inputKey === undefined ? [] : [entry.command.inputKey],
        ),
      ),
    ]
    const keys = new Map(
      (yield* contentRows(input.database, keyRefs)).map((row) => [
        row.digest,
        row.nonce,
      ]),
    )
    const plain = yield* journalInputDigest(input.input)
    for (const entry of input.entries) {
      const keyRef = entry.command.inputKey
      if (keyRef === undefined) {
        if (entry.command.inputDigest !== plain) return false
        continue
      }
      const key = keys.get(keyRef)
      if (key === undefined) return false
      if (
        entry.command.inputDigest !==
        (yield* journalKeyedInputDigest({ key, input: input.input }))
      )
        return false
    }
    return true
  })
}

export function receiveJournalContent(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly envelope: FleetFactEnvelope
  readonly content: ReadonlyArray<JournalContentObject>
}) {
  return Effect.gen(function* () {
    if (input.content.length === 0) return yield* Effect.void
    const entry = yield* decodeJournalEntryHeader(input.envelope)
    const referenced = journalEntryContentDigests(entry)
    if (input.content.some((object) => !referenced.includes(object.digest)))
      return yield* Effect.fail(
        journalRefusal(
          "invalid_entry",
          "Received Journal content must be referenced by the entry it travels with.",
        ),
      )
    yield* storeJournalContent({
      database: input.database,
      scope: entry.scope,
      subject: entry.subject,
      objects: input.content,
      ...(entry.valueRef === undefined ? {} : { valueRef: entry.valueRef }),
    })
    return yield* Effect.void
  })
}

function retainedJournalValues(database: SqliteGatewayDatabaseService) {
  return database.db
    .select({ digest: outerFleetFacts.valueRef })
    .from(outerFleetFacts)
    .where(isNotNull(outerFleetFacts.valueRef))
}

function retainedJournalValuesOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly subject: string
  readonly digests?: ReadonlyArray<string>
}) {
  return input.database.db
    .select({ digest: outerFleetFacts.valueRef })
    .from(outerFleetFacts)
    .where(
      and(
        eq(outerFleetFacts.scopeKind, input.scope.kind),
        eq(
          outerFleetFacts.scopeIdentityId,
          journalScopeIdentityId(input.scope),
        ),
        eq(outerFleetFacts.recordRef, input.subject),
        isNotNull(outerFleetFacts.valueRef),
        input.digests === undefined
          ? undefined
          : inArray(outerFleetFacts.valueRef, [...input.digests]),
      ),
    )
}

export function collectJournalContent(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly subject: string
  readonly digests?: ReadonlyArray<string>
}) {
  if (input.digests?.length === 0) return Effect.void
  const place = journalTextPlace(input.scope, input.subject)
  return removeJournalSearchContent(input).pipe(
    Effect.mapError(
      journalPersistence("Indexed Journal content could not be removed."),
    ),
    Effect.andThen(
      input.database.db
        .delete(outerJournalContent)
        .where(
          and(
            eq(outerJournalContent.scopeKind, input.scope.kind),
            eq(
              outerJournalContent.scopeIdentityId,
              journalScopeIdentityId(input.scope),
            ),
            eq(outerJournalContent.subject, input.subject),
            ne(outerJournalContent.nonce, journalTextNonce(place)),
            notInArray(
              outerJournalContent.digest,
              retainedJournalValuesOf(input),
            ),
            input.digests === undefined
              ? undefined
              : inArray(outerJournalContent.digest, [...input.digests]),
          ),
        )
        .returning({ textsJson: outerJournalContent.textsJson })
        .all()
        .pipe(
          Effect.flatMap((removed) =>
            Effect.forEach(removed, (row) => journalTextRefsOf(row.textsJson)),
          ),
          Effect.flatMap((named) =>
            collectUnnamedJournalTexts({
              database: input.database,
              place,
              ...(input.digests === undefined
                ? {}
                : {
                    digests: [
                      ...new Set(
                        named.flatMap((refs) =>
                          refs === null ? [] : Object.values(refs),
                        ),
                      ),
                    ],
                  }),
            }),
          ),
          Effect.asVoid,
          Effect.ensuring(
            forgetCollectedContent(input.database, input.digests).pipe(
              Effect.andThen(
                Effect.sync(() =>
                  noteJournalContentCollected(
                    input.database,
                    input.scope.kind,
                    journalScopeIdentityId(input.scope),
                    input.digests,
                  ),
                ),
              ),
              Effect.andThen(
                journalScopeChanged(
                  input.database,
                  input.scope.kind,
                  journalScopeIdentityId(input.scope),
                ),
              ),
            ),
          ),
          Effect.mapError(
            journalPersistence("Journal content could not be collected."),
          ),
        ),
    ),
    Effect.andThen(() =>
      input.scope.kind === "space"
        ? refreshTaskSearchState({
            database: input.database,
            taskId: input.subject,
          })
        : Effect.void,
    ),
  )
}

export function collectJournalTextsOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly subject: string
}) {
  return collectUnnamedJournalTexts({
    database: input.database,
    place: journalTextPlace(input.scope, input.subject),
  }).pipe(
    Effect.asVoid,
    Effect.mapError(
      journalPersistence("The Task's unnamed texts could not be collected."),
    ),
  )
}

export function discardUnadmittedJournalContent(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly deliveries: ReadonlyArray<{
    readonly envelope: FleetFactEnvelope
    readonly content: ReadonlyArray<JournalContentObject>
  }>
}) {
  return Effect.gen(function* () {
    const carrying = input.deliveries.filter(
      (delivery) => delivery.content.length > 0,
    )
    if (carrying.length === 0) return
    const stored = new Set(
      (yield* input.database.db
        .select({ factId: outerFleetFacts.factId })
        .from(outerFleetFacts)
        .where(
          inArray(
            outerFleetFacts.factId,
            carrying.map((delivery) => delivery.envelope.factId),
          ),
        )
        .all()
        .pipe(
          Effect.mapError(
            journalPersistence("Admitted Journal entries are unreadable."),
          ),
        )).map((row) => row.factId),
    )
    const orphaned = carrying
      .filter((delivery) => !stored.has(delivery.envelope.factId))
      .flatMap((delivery) => delivery.content.map((object) => object.digest))
    if (orphaned.length === 0) return
    yield* removeSearchContentDigests({
      database: input.database,
      digests: orphaned,
    }).pipe(
      Effect.mapError(
        journalPersistence("Indexed unadmitted content could not be removed."),
      ),
    )
    yield* input.database.db
      .delete(outerJournalContent)
      .where(
        and(
          inArray(outerJournalContent.digest, orphaned),
          notInArray(
            outerJournalContent.digest,
            retainedJournalValues(input.database),
          ),
        ),
      )
      .returning({
        scopeKind: outerJournalContent.scopeKind,
        scopeIdentityId: outerJournalContent.scopeIdentityId,
        subject: outerJournalContent.subject,
        textsJson: outerJournalContent.textsJson,
      })
      .all()
      .pipe(
        Effect.flatMap((removed) =>
          Effect.forEach(
            removed.filter((row) => row.textsJson !== null),
            (row) =>
              journalTextRefsOf(row.textsJson).pipe(
                Effect.flatMap((refs) =>
                  collectUnnamedJournalTexts({
                    database: input.database,
                    place: row,
                    digests: refs === null ? [] : Object.values(refs),
                  }),
                ),
              ),
            { discard: true },
          ),
        ),
        Effect.ensuring(
          forgetCollectedContent(input.database, orphaned).pipe(
            Effect.andThen(forgetJournalReads(input.database)),
          ),
        ),
        Effect.mapError(
          journalPersistence(
            "Unadmitted Journal content could not be removed.",
          ),
        ),
      )
  })
}

export function resolveJournalEntry(
  envelope: FleetFactEnvelope,
  database: SqliteGatewayDatabaseService,
  held?: JournalContent,
) {
  return Effect.gen(function* () {
    const entry = yield* decodeJournalEntryHeader(envelope)
    if (entry.valueRef === undefined) return entry
    return yield* journalEntryWithValue(
      entry,
      held?.has(entry.valueRef) === true
        ? held
        : yield* readJournalContent({
            database,
            digests: [entry.valueRef],
          }),
    )
  })
}

export function decodeJournalEntryValue(
  envelope: FleetFactEnvelope,
  valueContent?: JournalContentObject,
) {
  return Effect.gen(function* () {
    const entry = yield* decodeJournalEntryHeader(envelope)
    if (valueContent !== undefined && entry.valueRef !== valueContent.digest)
      return yield* Effect.fail(
        journalRefusal(
          "invalid_entry",
          "The Journal entry does not reference the supplied value.",
        ),
      )
    const objects = yield* verifyJournalContent(
      valueContent === undefined ? [] : [valueContent],
      entry.valueRef === undefined
        ? undefined
        : {
            digest: entry.valueRef,
            scope: entry.scope,
            subject: entry.subject,
          },
    ).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          "The referenced Journal value does not verify.",
          cause,
        ),
      ),
    )
    return yield* journalEntryWithValue(
      entry,
      new Map(objects.map((object) => [object.digest, object.value])),
    )
  })
}
