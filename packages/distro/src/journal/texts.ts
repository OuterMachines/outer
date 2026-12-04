import { createHash } from "node:crypto"
import {
  FleetFactJsonValueSchema,
  type FleetFactJsonValue,
  type FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import type {
  TaskAttemptRef,
  TaskResultRevision,
  TaskSettlement,
} from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq, inArray, sql } from "drizzle-orm"
import { Data, Effect, Option, Predicate, Schema } from "effect"
import { outerJournalContent } from "#outer/database/fleet-fact-schema"
import {
  afterSqliteTransactionCommit,
  SqliteTransactionContext,
  type SqliteTransactionState,
} from "#outer/database/sqlite-transaction"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"

const JOURNAL_TEXT_MIN_LENGTH = 1024
export const JOURNAL_TEXTS_MEMBER = "$texts"

const TEXT_NONCE_NAMESPACE = "outer.journal.text.v1"
export const CONTENT_NAMESPACE = "outer.journal.content.v1"
const LONE_SURROGATE = /[\uD800-\uDFFF]/u
const NONCES_KEPT = 1024
const DIGEST_CHARACTERS_KEPT = 1024 * 1024
const TEXT_CHARACTERS_KEPT = 4 * 1024 * 1024
const STORED_KEPT = 65_536

type JournalTextPlace = {
  readonly scopeKind: FleetFactScope["kind"]
  readonly scopeIdentityId: string
  readonly subject: string
}

type JournalTextRefs = Readonly<Record<string, string>>

type Interned = {
  readonly value: FleetFactJsonValue
  readonly refs: JournalTextRefs | null
  readonly texts: ReadonlyMap<string, string>
}

export class JournalTextError extends Data.TaggedError("JournalTextError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const textFailure = (message: string) => (cause: unknown) =>
  new JournalTextError({ message, cause })

function sha256Hex(text: string) {
  return createHash("sha256").update(text).digest("hex")
}

export function journalTextPlace(
  scope: FleetFactScope,
  subject: string,
): JournalTextPlace {
  return {
    scopeKind: scope.kind,
    scopeIdentityId:
      scope.kind === "context"
        ? scope.context.contextIdentityId
        : scope.kind === "collective"
          ? scope.collective.collectiveContextId
          : scope.space.spaceId,
    subject,
  }
}

export function taskTextPlace(spaceId: string, taskId: string) {
  return journalTextPlace(
    { kind: "space", space: { kind: "space", spaceId } },
    taskId,
  )
}

const noncesByPlace = new Map<string, string>()

export function journalTextNonce(place: JournalTextPlace) {
  const key = canonicalJson({
    namespace: TEXT_NONCE_NAMESPACE,
    scopeKind: place.scopeKind,
    scopeIdentityId: place.scopeIdentityId,
    subject: place.subject,
  })
  const known = noncesByPlace.get(key)
  if (known !== undefined) return known
  const made = sha256Hex(key)
  noncesByPlace.set(key, made)
  if (noncesByPlace.size > NONCES_KEPT) {
    const oldest = noncesByPlace.keys().next()
    if (oldest.done !== true) noncesByPlace.delete(oldest.value)
  }
  return made
}

const digestsByText = new Map<
  string,
  { readonly nonce: string; readonly digest: string }
>()
let digestCharacters = 0

function journalTextDigest(place: JournalTextPlace, text: string) {
  const nonce = journalTextNonce(place)
  const known = digestsByText.get(text)
  if (known !== undefined && known.nonce === nonce) return known.digest
  const digest = `sha256:${sha256Hex(
    canonicalJson({
      namespace: CONTENT_NAMESPACE,
      value: { nonce, value: text },
    }),
  )}`
  if (known !== undefined) digestCharacters -= text.length
  digestsByText.delete(text)
  if (text.length > DIGEST_CHARACTERS_KEPT) return digest
  digestsByText.set(text, { nonce, digest })
  digestCharacters += text.length
  for (const kept of digestsByText.keys()) {
    if (digestCharacters <= DIGEST_CHARACTERS_KEPT) break
    digestsByText.delete(kept)
    digestCharacters -= kept.length
  }
  return digest
}

function pointerToken(token: string) {
  return token.replaceAll("~", "~0").replaceAll("/", "~1")
}

function pointerTokens(pointer: string) {
  return pointer === ""
    ? []
    : pointer
        .slice(1)
        .split("/")
        .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"))
}

function interned(text: string) {
  return text.length >= JOURNAL_TEXT_MIN_LENGTH && !LONE_SURROGATE.test(text)
}

type JsonRecord = { readonly [key: string]: FleetFactJsonValue }

function isJsonArray(
  value: FleetFactJsonValue,
): value is ReadonlyArray<FleetFactJsonValue> {
  return Array.isArray(value)
}

function isJsonRecord(value: FleetFactJsonValue): value is JsonRecord {
  return Predicate.isObject(value) && !Array.isArray(value)
}

const JSON_SLOT_BYTES = 16

export function journalJsonWeight(value: FleetFactJsonValue): number {
  if (Predicate.isString(value)) return value.length + JSON_SLOT_BYTES
  let total = JSON_SLOT_BYTES
  if (isJsonArray(value))
    for (const item of value) total += journalJsonWeight(item)
  else if (isJsonRecord(value))
    for (const [key, item] of Object.entries(value))
      total += JSON_SLOT_BYTES + key.length + journalJsonWeight(item)
  return total
}

export function internJson(
  value: FleetFactJsonValue,
  place: JournalTextPlace,
  only?: ReadonlySet<string>,
): Interned {
  const refs: Record<string, string> = {}
  const texts = new Map<string, string>()
  const walk = (
    current: FleetFactJsonValue,
    pointer: string,
  ): FleetFactJsonValue => {
    if (Predicate.isString(current)) {
      if (!interned(current) || only?.has(pointer) === false) return current
      const digest = journalTextDigest(place, current)
      refs[pointer] = digest
      texts.set(digest, current)
      return ""
    }
    if (isJsonArray(current)) {
      let copy: Array<FleetFactJsonValue> | undefined
      current.forEach((item, at) => {
        const next = walk(item, `${pointer}/${at}`)
        if (next === item) return
        copy ??= [...current]
        copy[at] = next
      })
      return copy ?? current
    }
    if (isJsonRecord(current)) {
      let copy: Record<string, FleetFactJsonValue> | undefined
      for (const [key, item] of Object.entries(current)) {
        const next = walk(item, `${pointer}/${pointerToken(key)}`)
        if (next === item) continue
        copy ??= { ...current }
        copy[key] = next
      }
      return copy ?? current
    }
    return current
  }
  const stored = walk(value, "")
  return { value: stored, refs: texts.size === 0 ? null : refs, texts }
}

function placed(
  current: FleetFactJsonValue,
  tokens: ReadonlyArray<string>,
  text: string,
): FleetFactJsonValue {
  const [token, ...rest] = tokens
  if (token === undefined) return text
  if (isJsonArray(current)) {
    const at = Number(token)
    const item = current[at]
    if (item === undefined) return current
    const copy = [...current]
    copy[at] = placed(item, rest, text)
    return copy
  }
  if (isJsonRecord(current)) {
    const item = current[token]
    return item === undefined
      ? current
      : { ...current, [token]: placed(item, rest, text) }
  }
  return current
}

export function expandJson(
  value: FleetFactJsonValue,
  refs: JournalTextRefs,
  texts: ReadonlyMap<string, string>,
) {
  return Effect.gen(function* () {
    let expanded = value
    for (const [pointer, digest] of Object.entries(refs)) {
      const text = texts.get(digest)
      if (text === undefined)
        return yield* new JournalTextError({
          message: `The text ${digest} a stored value names is not stored.`,
        })
      expanded = placed(expanded, pointerTokens(pointer), text)
    }
    return expanded
  })
}

const TextRefsSchema = Schema.Record(Schema.String, Schema.String)
const decodeRefs = Schema.decodeUnknownEffect(TextRefsSchema)
const decodeRefsJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(TextRefsSchema),
)
const decodeJsonText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FleetFactJsonValueSchema),
)

export function journalTextRefsOf(
  json: string | null,
): Effect.Effect<JournalTextRefs | null, JournalTextError> {
  return json === null
    ? Effect.succeed(null)
    : decodeRefsJson(json).pipe(
        Effect.mapError(
          textFailure("Stored text references are not a pointer map."),
        ),
      )
}

type JournalProjection = TaskAttemptRef | TaskSettlement | TaskResultRevision

export function journalJsonOf(value: JournalProjection) {
  return decodeJsonText(JSON.stringify(value)).pipe(
    Effect.mapError(textFailure("A stored value is not JSON.")),
  )
}

export function encodeJournalObject(
  value: FleetFactJsonValue,
  place: JournalTextPlace,
  only: ReadonlySet<string>,
) {
  if (!isJsonRecord(value))
    return { json: JSON.stringify(value), texts: new Map<string, string>() }
  const held = internJson(value, place, only)
  return {
    json: JSON.stringify(
      held.refs === null || !isJsonRecord(held.value)
        ? held.value
        : { ...held.value, [JOURNAL_TEXTS_MEMBER]: held.refs },
    ),
    texts: held.texts,
  }
}

const textValues = new Map<string, string>()
let textCharacters = 0

function rememberText(digest: string, text: string) {
  const known = textValues.get(digest)
  if (known !== undefined) {
    textValues.delete(digest)
    textValues.set(digest, known)
    return
  }
  if (text.length > TEXT_CHARACTERS_KEPT) return
  textValues.set(digest, text)
  textCharacters += text.length
  for (const [oldest, kept] of textValues) {
    if (textCharacters <= TEXT_CHARACTERS_KEPT) break
    textValues.delete(oldest)
    textCharacters -= kept.length
  }
}

const storedTexts = new WeakMap<object, Set<string>>()

function storedOf(database: SqliteGatewayDatabaseService) {
  const known = storedTexts.get(database.db)
  if (known !== undefined) return known
  const made = new Set<string>()
  storedTexts.set(database.db, made)
  return made
}

function noteStored(
  database: SqliteGatewayDatabaseService,
  digests: Iterable<string>,
) {
  const stored = storedOf(database)
  for (const digest of digests) {
    stored.delete(digest)
    stored.add(digest)
  }
  for (const oldest of stored) {
    if (stored.size <= STORED_KEPT) break
    stored.delete(oldest)
  }
}

const textsInTransaction = new WeakMap<
  SqliteTransactionState,
  Map<string, string>
>()

const writeTransactionOf = (database: SqliteGatewayDatabaseService) =>
  Effect.map(SqliteTransactionContext, (transaction) =>
    Option.isSome(transaction) &&
    transaction.value.database === database.db &&
    transaction.value.readOnly !== true
      ? transaction.value
      : undefined,
  )

export function journalTextRows(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly place: JournalTextPlace
  readonly texts: ReadonlyMap<string, string>
}) {
  return Effect.gen(function* () {
    if (input.texts.size === 0) return []
    const transaction = yield* writeTransactionOf(input.database)
    const held =
      transaction === undefined
        ? undefined
        : textsInTransaction.get(transaction)
    const stored = storedOf(input.database)
    const nonce = journalTextNonce(input.place)
    return [...input.texts]
      .filter(([digest]) => !stored.has(digest) && held?.has(digest) !== true)
      .map(([digest, text]) => ({
        digest,
        scopeKind: input.place.scopeKind,
        scopeIdentityId: input.place.scopeIdentityId,
        subject: input.place.subject,
        nonce,
        valueJson: JSON.stringify(text),
        textsJson: null,
      }))
  })
}

export function noteJournalTextsWritten(
  database: SqliteGatewayDatabaseService,
  texts: ReadonlyMap<string, string>,
) {
  return Effect.gen(function* () {
    if (texts.size === 0) return
    const transaction = yield* writeTransactionOf(database)
    if (transaction === undefined) {
      noteStored(database, texts.keys())
      for (const [digest, text] of texts) rememberText(digest, text)
      return
    }
    const held = textsInTransaction.get(transaction) ?? new Map()
    textsInTransaction.set(transaction, held)
    for (const [digest, text] of texts) held.set(digest, text)
    yield* afterSqliteTransactionCommit(
      Effect.sync(() => {
        noteStored(database, held.keys())
        for (const [digest, text] of held) rememberText(digest, text)
      }),
      database,
      "journal-texts-stored",
    )
  })
}

export function storeJournalTexts(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly place: JournalTextPlace
  readonly texts: ReadonlyMap<string, string>
}) {
  return Effect.gen(function* () {
    const rows = yield* journalTextRows(input)
    if (rows.length > 0)
      yield* input.database.db
        .insert(outerJournalContent)
        .values(rows)
        .onConflictDoNothing()
        .run()
        .pipe(Effect.mapError(textFailure("Texts could not be stored.")))
    yield* noteJournalTextsWritten(input.database, input.texts)
  })
}

const decodeText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.String),
)

export function readJournalTexts(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly digests: Iterable<string>
}) {
  return Effect.gen(function* () {
    const found = new Map<string, string>()
    const transaction = yield* writeTransactionOf(input.database)
    const held =
      transaction === undefined
        ? undefined
        : textsInTransaction.get(transaction)
    const missing: Array<string> = []
    for (const digest of new Set(input.digests)) {
      const known = held?.get(digest) ?? textValues.get(digest)
      if (known === undefined) missing.push(digest)
      else found.set(digest, known)
    }
    if (missing.length === 0) return found
    const rows = yield* input.database.db
      .select({
        digest: outerJournalContent.digest,
        valueJson: outerJournalContent.valueJson,
      })
      .from(outerJournalContent)
      .where(inArray(outerJournalContent.digest, missing))
      .all()
      .pipe(Effect.mapError(textFailure("Stored texts are unreadable.")))
    for (const row of rows) {
      const text = yield* decodeText(row.valueJson).pipe(
        Effect.mapError(textFailure("A stored text is not a string.")),
      )
      rememberText(row.digest, text)
      found.set(row.digest, text)
    }
    return found
  })
}

export function expandJournalValue(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly value: FleetFactJsonValue
  readonly refs: JournalTextRefs | null
}) {
  const refs = input.refs
  return refs === null
    ? Effect.succeed(input.value)
    : readJournalTexts({
        database: input.database,
        digests: Object.values(refs),
      }).pipe(Effect.flatMap((texts) => expandJson(input.value, refs, texts)))
}

export function decodeJournalObject(
  database: SqliteGatewayDatabaseService,
  json: string,
) {
  return Effect.gen(function* () {
    const parsed = yield* decodeJsonText(json).pipe(
      Effect.mapError(textFailure("A stored value is not JSON.")),
    )
    if (!isJsonRecord(parsed)) return parsed
    const { [JOURNAL_TEXTS_MEMBER]: refs, ...rest } = parsed
    if (refs === undefined) return parsed
    return yield* expandJournalValue({
      database,
      value: rest,
      refs: yield* decodeRefs(refs).pipe(
        Effect.mapError(
          textFailure("Stored text references are not a pointer map."),
        ),
      ),
    })
  })
}

function forgetJournalTexts(
  database: SqliteGatewayDatabaseService,
  digests?: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const forget = Effect.sync(() => {
      const stored = storedOf(database)
      if (digests === undefined) stored.clear()
      else for (const digest of digests) stored.delete(digest)
    })
    yield* forget
    const transaction = yield* writeTransactionOf(database)
    if (transaction === undefined) return
    const held = textsInTransaction.get(transaction)
    if (held !== undefined) {
      if (digests === undefined) held.clear()
      else for (const digest of digests) held.delete(digest)
    }
    yield* afterSqliteTransactionCommit(
      forget,
      database,
      `journal-texts-forgotten:${digests?.join(",") ?? "*"}`,
    )
  })
}

function namedJournalTexts(place: JournalTextPlace) {
  const contentNames = sql`select named.value from ${outerJournalContent} as held, json_each(held.texts_json) as named where held.scope_kind = ${place.scopeKind} and held.scope_identity_id = ${place.scopeIdentityId} and held.subject = ${place.subject} and held.texts_json is not null`
  const member = `$."${JOURNAL_TEXTS_MEMBER}"`
  const revisionNames = sql`select named.value from ${taskRows}, json_each(${taskRows.revisionJson}, ${member}) as named where ${taskRows.taskId} = ${place.subject}`
  const settlementNames = sql`select named.value from ${taskRows}, json_each(${taskRows.settlementJson}, ${member}) as named where ${taskRows.taskId} = ${place.subject}`
  const viewNames = sql`select named.value from ${executionAttempts}, json_each(${executionAttempts.viewJson}, ${member}) as named where ${executionAttempts.taskId} = ${place.subject}`
  return sql`${contentNames} union ${revisionNames} union ${settlementNames} union ${viewNames}`
}

export function collectUnnamedJournalTexts(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly place: JournalTextPlace
  readonly digests?: ReadonlyArray<string>
}) {
  if (input.digests?.length === 0) return Effect.succeed([])
  return input.database.db
    .delete(outerJournalContent)
    .where(
      and(
        eq(outerJournalContent.scopeKind, input.place.scopeKind),
        eq(outerJournalContent.scopeIdentityId, input.place.scopeIdentityId),
        eq(outerJournalContent.subject, input.place.subject),
        eq(outerJournalContent.nonce, journalTextNonce(input.place)),
        sql`${outerJournalContent.digest} not in (${namedJournalTexts(input.place)})`,
        input.digests === undefined
          ? undefined
          : inArray(outerJournalContent.digest, [...input.digests]),
      ),
    )
    .returning({ digest: outerJournalContent.digest })
    .all()
    .pipe(
      Effect.map((rows) => rows.map((row) => row.digest)),
      Effect.tap((digests) => forgetJournalTexts(input.database, digests)),
      Effect.mapError(textFailure("Unnamed texts could not be collected.")),
    )
}
