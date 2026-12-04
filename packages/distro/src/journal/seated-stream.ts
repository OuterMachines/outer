import { decodeStoredEnvelope } from "#outer/journal/stored-envelope"
import { resolveJournalEntry } from "#outer/journal/content"
import {
  cachedJournalEntries,
  journalKindChannel,
  journalSeatChannel,
  makeJournalReadCache,
  onJournalSubjectForgotten,
} from "#outer/journal/journal-read-cache"
import { journalEnvelopeWeight } from "#outer/journal/journal-read-weights"
import { makeWeighedCache, type WeighedCache } from "#outer/util/weighed-cache"
import {
  FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
  FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
  decodeFleetSeatEnvelope,
  fleetSeatChainFrom,
  fleetSeatCheckpointsOf,
  decodeFleetSeatTransition,
  fleetSeatLease,
  fleetSeatBuiltOn,
  fleetSeatSupersededFacts,
  type FleetSeatEnvelope,
  type FleetSeatTransition,
} from "@outer/gate/contracts/fleet-seat"
import {
  type FleetFactEnvelope,
  type FleetFactRecordFamily,
  type FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { compareLeaseFences, leaseFenceAdmits } from "@outer/fencing/lease"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  max,
  ne,
  sql,
  type SQL,
} from "drizzle-orm"
import { Effect, Option } from "effect"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import {
  decodeJournalEntryHeader,
  journalPersistence,
  journalRefusal,
  journalScopeIdentityId,
  journalSeatedFamilies,
  journalSeatedStreamId,
  journalStreamId,
  type JournalEntry,
  type JournalPersistenceError,
  type JournalRefusal,
  type JournalSeatedFamily,
} from "#outer/journal/entry"
import type { JournalKind } from "#outer/journal/registry"
import {
  seatFactWrittenBy,
  walkSeatChain,
  type SeatChainBreakReason,
} from "#outer/fleet/seat-chain"
import {
  seatBirthsForked,
  seatBirthsForkedIn,
  seatWalkInputs,
} from "#outer/fleet/seat-births"

export const seatSchemaVersions: ReadonlyArray<string> = [
  FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
  FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
]

const chainLinkVersions: ReadonlyArray<string> = [
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
  FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
]

export type SeatLineage = {
  readonly recoveryGeneration: number
  readonly epoch: number
}

type SeatFence =
  | {
      readonly kind: "lineage"
      readonly lineage: SeatLineage
      readonly history: ReadonlySet<string>
    }
  | {
      readonly kind: "superseded_seat"
      readonly seatFacts: ReadonlySet<string>
    }

type SeatedStream = {
  readonly entries: ReadonlyArray<JournalEntry>
  readonly fences: ReadonlyArray<SeatFence>
  readonly after?: JournalEntry
}

type SeatedStreamInterpretation = {
  readonly chain: ReadonlyArray<JournalEntry>
  readonly superseded: ReadonlyArray<JournalEntry>
}

function compareLineage(left: SeatLineage, right: SeatLineage) {
  return compareLeaseFences(
    { generation: left.recoveryGeneration, epoch: left.epoch },
    { generation: right.recoveryGeneration, epoch: right.epoch },
  )
}

function lineageOrder(left: JournalEntry, right: JournalEntry) {
  const a = left.seat
  const b = right.seat
  if (a === null || b === null) return 0
  return compareLineage(a, b)
}

function fencedOut(entry: JournalEntry, fences: ReadonlyArray<SeatFence>) {
  const seat = entry.seat
  return (
    seat !== null &&
    fences.some((fence) =>
      fence.kind === "superseded_seat"
        ? fence.seatFacts.has(seat.seatFact.factId)
        : compareLineage(seat, fence.lineage) <= 0 &&
          !fence.history.has(entry.entryId),
    )
  )
}

function seatLink(position: number, previous: string | undefined) {
  return `${position}\u0000${previous ?? ""}`
}

export const SEATED_STREAM_CLOSING_KIND = "task.settled"

function followers(
  linked: ReadonlyMap<string, ReadonlyArray<JournalEntry>>,
  head: JournalEntry | undefined,
) {
  return (
    linked.get(seatLink((head?.seat?.position ?? 0) + 1, head?.entryId)) ?? []
  ).filter((entry) => head === undefined || lineageOrder(entry, head) >= 0)
}

function closingTimes(
  linked: ReadonlyMap<string, ReadonlyArray<JournalEntry>>,
) {
  const closes = new Map<string, number>()
  const entries = [...linked.values()]
    .flat()
    .toSorted(
      (left, right) => (right.seat?.position ?? 0) - (left.seat?.position ?? 0),
    )
  for (const entry of entries) {
    const later = followers(linked, entry).flatMap((next) => {
      const at = closes.get(next.entryId)
      return at === undefined ? [] : [at]
    })
    const own =
      entry.kind === SEATED_STREAM_CLOSING_KIND
        ? [Date.parse(entry.authoredAt)]
        : []
    const earliest = Math.min(...own, ...later)
    if (Number.isFinite(earliest)) closes.set(entry.entryId, earliest)
  }
  return closes
}

function closingOrder(
  closes: ReadonlyMap<string, number>,
  left: JournalEntry,
  right: JournalEntry,
) {
  const a = closes.get(left.entryId)
  const b = closes.get(right.entryId)
  if (a === undefined) return b === undefined ? 0 : 1
  return b === undefined ? -1 : a - b
}

export function closedOverLaterLineage(stream: {
  readonly chain: ReadonlyArray<JournalEntry>
  readonly superseded: ReadonlyArray<JournalEntry>
}) {
  const closing = stream.chain.findLast(
    (entry) => entry.kind === SEATED_STREAM_CLOSING_KIND,
  )
  if (closing === undefined) return []
  return stream.superseded.filter((entry) => lineageOrder(entry, closing) > 0)
}

export function interpretSeatedStream(
  stream: SeatedStream,
): SeatedStreamInterpretation {
  const seated = [
    ...new Map(
      stream.entries
        .filter((entry) => entry.seat !== null)
        .map((entry) => [entry.entryId, entry]),
    ).values(),
  ]
  const linked = new Map<string, Array<JournalEntry>>()
  for (const entry of seated) {
    if (entry.seat === null || fencedOut(entry, stream.fences)) continue
    const link = seatLink(entry.seat.position, entry.seat.previous?.factId)
    const held = linked.get(link)
    if (held === undefined) linked.set(link, [entry])
    else held.push(entry)
  }
  const closes = [...linked.values()].some((held) => held.length > 1)
    ? closingTimes(linked)
    : new Map<string, number>()
  const chain: Array<JournalEntry> = []
  for (;;) {
    const head = chain.at(-1) ?? stream.after
    const candidates = followers(linked, head).toSorted(
      (left, right) =>
        closingOrder(closes, left, right) ||
        lineageOrder(right, left) ||
        compareCanonicalText(left.entryId, right.entryId),
    )
    const next = candidates[0]
    if (next === undefined) break
    chain.push(next)
  }
  const kept = new Set(chain.map((entry) => entry.entryId))
  return {
    chain,
    superseded: seated.filter((entry) => !kept.has(entry.entryId)),
  }
}

function seatRefused(message: string) {
  return journalRefusal("seat_not_held", message)
}

type StoredSeatTransition = {
  readonly envelope: FleetFactEnvelope
  readonly transition: FleetSeatTransition
}

function decodeSeatTransitions(input: {
  readonly subject: string
  readonly seatFacts: ReadonlyArray<FleetFactEnvelope>
}): Effect.Effect<ReadonlyArray<StoredSeatTransition>, JournalRefusal> {
  return Effect.forEach(
    input.seatFacts.flatMap((envelope) => {
      const inline = envelope.payload.payload
      return envelope.payload.recordFamily === "seat" &&
        envelope.payload.recordRef === input.subject &&
        envelope.payload.recordSchemaVersion ===
          FLEET_SEAT_TRANSITION_SCHEMA_VERSION &&
        inline.kind === "inline"
        ? [{ envelope, value: inline.value }]
        : []
    }),
    ({ envelope, value }) =>
      Effect.try({
        try: () => ({ envelope, transition: decodeFleetSeatTransition(value) }),
        catch: () =>
          seatRefused("A stored seat transition is not an exact contract."),
      }),
  )
}

function checkpointFences(
  subject: string,
  seatFacts: ReadonlyArray<FleetFactEnvelope>,
): ReadonlyArray<SeatPark> {
  return fleetSeatCheckpointsOf(
    seatFacts.filter((fact) => fact.payload.recordRef === subject),
  ).flatMap(({ checkpoint }) =>
    checkpoint.fence === null
      ? []
      : [
          {
            lineage: {
              recoveryGeneration: checkpoint.fence.recoveryGeneration,
              epoch: checkpoint.fence.epoch,
            },
            cites: new Set(checkpoint.fence.cites),
          },
        ],
  )
}

function fencingTransitions(transitions: ReadonlyArray<StoredSeatTransition>) {
  return transitions.flatMap(({ envelope, transition }) =>
    transition.kind === "park"
      ? [
          {
            lineage: {
              recoveryGeneration: transition.expectedRecoveryGeneration,
              epoch: transition.expectedEpoch,
            },
            cites: new Set(
              envelope.payload.causalParents.map(({ factId }) => factId),
            ),
          } satisfies SeatPark,
        ]
      : [],
  )
}

function seatFencesOf(input: {
  readonly subject: string
  readonly seatFacts: ReadonlyArray<FleetFactEnvelope>
  readonly entries: ReadonlyArray<JournalEntry>
  readonly pairingOrder: ReadonlyArray<string>
  readonly standingBirth?: string | undefined
}): Effect.Effect<ReadonlyArray<SeatFence>, JournalRefusal> {
  return Effect.gen(function* () {
    const byId = new Map(
      input.entries
        .filter((entry) => entry.seat !== null)
        .map((entry) => [entry.entryId, entry]),
    )
    const lineages = [
      ...fencingTransitions(yield* decodeSeatTransitions(input)),
      ...checkpointFences(input.subject, input.seatFacts),
    ].map((fence): SeatFence => {
      const history = new Set<string>()
      for (const cause of fence.cites) {
        let current = byId.get(cause)
        while (current !== undefined && !history.has(current.entryId)) {
          history.add(current.entryId)
          const previous = current.seat?.previous ?? null
          current = previous === null ? undefined : byId.get(previous.factId)
        }
      }
      return { kind: "lineage", lineage: fence.lineage, history }
    })
    const supersededSeats = fleetSeatSupersededFacts(
      input.seatFacts,
      input.pairingOrder,
      input.standingBirth,
    )
    return supersededSeats.size === 0
      ? lineages
      : [
          ...lineages,
          { kind: "superseded_seat", seatFacts: supersededSeats } as const,
        ]
  })
}

const SEAT_READS_KEPT = 256
const SEAT_READ_BYTES = 64 * 1024 * 1024

type SeatFact = {
  readonly envelope: FleetFactEnvelope
  readonly recordSchemaVersion: string
}

const cachedSeatFacts = makeJournalReadCache<ReadonlyArray<SeatFact>>({
  entries: SEAT_READS_KEPT,
  bytes: SEAT_READ_BYTES,
  weigh: (facts) =>
    facts.reduce(
      (total, fact) => total + journalEnvelopeWeight(fact.envelope),
      0,
    ),
})

export function readSeatFacts(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly subject: string
  readonly from?: string
}) {
  const scopeIdentityId = journalScopeIdentityId(input.scope)
  return cachedSeatFacts({
    database: input.database,
    scopeKind: input.scope.kind,
    scopeIdentityId,
    subject: journalSeatChannel(input.subject),
    appendsOnly: true,
    key: JSON.stringify([
      input.scope.kind,
      scopeIdentityId,
      input.subject,
      input.from ?? null,
    ]),
    read: readSeatFactsNow(input),
    extend: (held) => {
      const last = held.at(-1)
      return last === undefined
        ? readSeatFactsNow(input)
        : readSeatFactsNow(input, last.envelope.factId).pipe(
            Effect.map((appended) => [...held, ...appended]),
          )
    },
  })
}

function readSeatFactsNow(
  input: Parameters<typeof readSeatFacts>[0],
  after?: string,
) {
  return Effect.gen(function* () {
    const rows = yield* input.database.db
      .select({
        envelopeJson: outerFleetFacts.envelopeJson,
        recordSchemaVersion: outerFleetFacts.recordSchemaVersion,
      })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, input.scope.kind),
          eq(
            outerFleetFacts.scopeIdentityId,
            journalScopeIdentityId(input.scope),
          ),
          eq(outerFleetFacts.recordFamily, "seat"),
          eq(outerFleetFacts.recordRef, input.subject),
          input.from === undefined
            ? undefined
            : gte(
                sql<number>`rowid`,
                input.database.db
                  .select({ position: sql<number>`rowid` })
                  .from(outerFleetFacts)
                  .where(eq(outerFleetFacts.factId, input.from)),
              ),
          after === undefined
            ? undefined
            : gt(
                sql<number>`rowid`,
                input.database.db
                  .select({ position: sql<number>`rowid` })
                  .from(outerFleetFacts)
                  .where(eq(outerFleetFacts.factId, after)),
              ),
        ),
      )
      .orderBy(sql`rowid`)
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence("The seat chain could not be read."),
        ),
      )
    return yield* Effect.forEach(
      rows.filter((row) =>
        seatSchemaVersions.includes(row.recordSchemaVersion),
      ),
      (row) =>
        decodeStoredEnvelope(row.envelopeJson).pipe(
          Effect.map((envelope) => ({
            envelope,
            recordSchemaVersion: row.recordSchemaVersion,
          })),
          Effect.mapError((cause) =>
            seatRefused(`A stored seat fact is unreadable: ${String(cause)}`),
          ),
        ),
    )
  })
}

type SeatMemo<A> = { readonly factId: string; readonly value: A }

type SeatMemos<A> = WeakMap<
  SqliteGatewayDatabaseService["db"],
  WeighedCache<string, SeatMemo<A>>
>

const SEAT_MEMOS_KEPT = 512

function readSeatFactsSince<A>(
  memos: SeatMemos<A>,
  input: {
    readonly database: SqliteGatewayDatabaseService
    readonly scope: FleetFactScope
    readonly subject: string
  },
) {
  return Effect.gen(function* () {
    const held =
      memos.get(input.database.db) ??
      makeWeighedCache<string, SeatMemo<A>>({
        entries: SEAT_MEMOS_KEPT,
        bytes: Number.POSITIVE_INFINITY,
        weigh: () => 0,
      })
    memos.set(input.database.db, held)
    const key = canonicalJson([input.scope, input.subject])
    const known = held.get(key)
    const since =
      known === undefined
        ? []
        : yield* readSeatFacts({ ...input, from: known.factId })
    const remember = (factId: string, value: A) =>
      Effect.sync(() => {
        held.set(key, { factId, value })
      })
    return known !== undefined && since[0]?.envelope.factId === known.factId
      ? { prior: Option.some(known.value), facts: since.slice(1), remember }
      : {
          prior: Option.none<A>(),
          facts: yield* readSeatFacts(input),
          remember,
        }
  })
}

export function readSeatFences(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly subject: string
  readonly entries: ReadonlyArray<JournalEntry>
}) {
  return Effect.gen(function* () {
    const seatFacts = (yield* readSeatFacts(input)).map((fact) => fact.envelope)
    return yield* seatFencesOf({
      subject: input.subject,
      seatFacts,
      entries: input.entries,
      ...(yield* seatWalkInputs(input.database, seatFacts)),
    })
  })
}

const ENTRY_HEADERS_KEPT = 16_384
const ENTRY_HEADER_BYTES = 16 * 1024 * 1024

const entryHeaders = makeWeighedCache<
  string,
  { readonly envelopeJson: string; readonly entry: JournalEntry }
>({
  entries: ENTRY_HEADERS_KEPT,
  bytes: ENTRY_HEADER_BYTES,
  weigh: (held) => held.envelopeJson.length * 2,
})

onJournalSubjectForgotten((_database, subject) =>
  entryHeaders.deleteWhere((held) => held.entry.subject === subject),
)

export function storedEntryHeader(row: {
  readonly factId: string
  readonly envelopeJson: string
}) {
  return Effect.gen(function* () {
    const known = entryHeaders.get(row.factId)
    if (known !== undefined && known.envelopeJson === row.envelopeJson)
      return known.entry
    const entry = yield* decodeStoredEnvelope(row.envelopeJson).pipe(
      Effect.flatMap(decodeJournalEntryHeader),
    )
    entryHeaders.set(row.factId, { envelopeJson: row.envelopeJson, entry })
    return entry
  })
}

const decodeStoredEntry = (
  row: { readonly factId: string; readonly envelopeJson: string },
  database: SqliteGatewayDatabaseService,
) => {
  const known = entryHeaders.get(row.factId)
  if (
    known !== undefined &&
    known.entry.valueRef === undefined &&
    known.envelopeJson === row.envelopeJson
  )
    return Effect.succeed(known.entry)
  return decodeStoredEnvelope(row.envelopeJson).pipe(
    Effect.mapError((cause) =>
      journalRefusal(
        "invalid_entry",
        "A stored Journal entry is not an exact fact envelope.",
        cause,
      ),
    ),
    Effect.flatMap((envelope) => resolveJournalEntry(envelope, database)),
    Effect.tap((entry) =>
      Effect.sync(() => {
        if (entry.valueRef === undefined)
          entryHeaders.set(row.factId, {
            envelopeJson: row.envelopeJson,
            entry,
          })
      }),
    ),
  )
}

export function readJournalEntries(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly groups: ReadonlyArray<FleetFactRecordFamily>
  readonly subject?: string
  readonly afterEntryId?: string | undefined
  readonly commandId?: string | undefined
  readonly rootId?: string
  readonly recordSchemaVersions?: ReadonlyArray<string>
  readonly readable?: (
    recordFamily: string,
    recordSchemaVersion: string,
  ) => boolean
}): Effect.Effect<
  ReadonlyArray<JournalEntry>,
  JournalRefusal | JournalPersistenceError
> {
  if (input.groups.length === 0) return Effect.succeed([])
  if (input.readable !== undefined || input.afterEntryId !== undefined)
    return readJournalEntriesNow(input, input.afterEntryId)
  const scopeIdentityId = journalScopeIdentityId(input.scope)
  const channel =
    input.subject === undefined || input.recordSchemaVersions === undefined
      ? undefined
      : journalKindChannel(input.subject, input.recordSchemaVersions)
  return cachedJournalEntries({
    database: input.database,
    scopeKind: input.scope.kind,
    scopeIdentityId,
    subject: channel ?? input.subject,
    appendsOnly: channel !== undefined,
    key: JSON.stringify([
      input.scope.kind,
      scopeIdentityId,
      input.groups,
      input.subject ?? null,
      input.commandId ?? null,
      input.rootId ?? null,
      input.recordSchemaVersions ?? null,
    ]),
    read: readJournalEntriesNow(input),
    extend:
      input.subject === undefined
        ? undefined
        : (held) => {
            const last = held.at(-1)
            return last === undefined
              ? readJournalEntriesNow(input)
              : readJournalEntriesNow(input, last.entryId).pipe(
                  Effect.map((appended) => [...held, ...appended]),
                )
          },
  })
}

function readJournalEntriesNow(
  input: Parameters<typeof readJournalEntries>[0],
  after?: string,
) {
  return Effect.gen(function* () {
    const rows = yield* input.database.db
      .select({
        factId: outerFleetFacts.factId,
        envelopeJson: outerFleetFacts.envelopeJson,
        recordFamily: outerFleetFacts.recordFamily,
        recordSchemaVersion: outerFleetFacts.recordSchemaVersion,
      })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, input.scope.kind),
          eq(
            outerFleetFacts.scopeIdentityId,
            journalScopeIdentityId(input.scope),
          ),
          inArray(outerFleetFacts.recordFamily, [...input.groups]),
          input.subject === undefined
            ? undefined
            : eq(outerFleetFacts.recordRef, input.subject),
          input.commandId === undefined
            ? undefined
            : eq(outerFleetFacts.commandId, input.commandId),
          input.rootId === undefined
            ? undefined
            : eq(outerFleetFacts.rootId, input.rootId),
          input.recordSchemaVersions === undefined
            ? undefined
            : inArray(outerFleetFacts.recordSchemaVersion, [
                ...input.recordSchemaVersions,
              ]),
          after === undefined
            ? undefined
            : sql`rowid > (${input.database.db
                .select({ position: sql<number>`rowid` })
                .from(outerFleetFacts)
                .where(eq(outerFleetFacts.factId, after))})`,
        ),
      )
      .orderBy(sql`rowid`)
      .all()
      .pipe(
        Effect.mapError(journalPersistence("Journal entries are unreadable.")),
      )
    const readable = input.readable
    return yield* Effect.forEach(
      readable === undefined
        ? rows
        : rows.filter((row) =>
            readable(row.recordFamily, row.recordSchemaVersion),
          ),
      (row) => decodeStoredEntry(row, input.database),
    )
  })
}

export function readJournalEntry(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entryId: string
}): Effect.Effect<
  JournalEntry | null,
  JournalRefusal | JournalPersistenceError
> {
  return Effect.gen(function* () {
    const row = yield* input.database.db
      .select({ envelopeJson: outerFleetFacts.envelopeJson })
      .from(outerFleetFacts)
      .where(eq(outerFleetFacts.factId, input.entryId))
      .get()
      .pipe(
        Effect.mapError(journalPersistence("A Journal entry is unreadable.")),
      )
    return row === undefined
      ? null
      : yield* decodeStoredEntry(
          { factId: input.entryId, envelopeJson: row.envelopeJson },
          input.database,
        )
  })
}

type StreamBirthAuthorsInput = {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly birth: Pick<JournalKind, "group" | "recordSchemaVersion">
  readonly subjects: ReadonlyArray<string>
}

function streamBirthAuthorsQuery(input: StreamBirthAuthorsInput) {
  return input.database.db
    .select({
      subject: outerFleetFacts.recordRef,
      authorComputerId: outerFleetFacts.authorComputerId,
    })
    .from(outerFleetFacts)
    .where(
      and(
        eq(outerFleetFacts.scopeKind, input.scope.kind),
        eq(
          outerFleetFacts.scopeIdentityId,
          journalScopeIdentityId(input.scope),
        ),
        eq(outerFleetFacts.recordFamily, input.birth.group),
        eq(
          outerFleetFacts.recordSchemaVersion,
          input.birth.recordSchemaVersion,
        ),
        inArray(outerFleetFacts.recordRef, [...input.subjects]),
        eq(outerFleetFacts.streamSequence, 1),
      ),
    )
}

export function readStreamBirthAuthors(
  input: StreamBirthAuthorsInput,
): Effect.Effect<ReadonlyMap<string, string>, JournalPersistenceError> {
  return Effect.gen(function* () {
    if (input.subjects.length === 0) return new Map<string, string>()
    const rows = yield* streamBirthAuthorsQuery(input)
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence("The stream birth entries are unreadable."),
        ),
      )
    return new Map(rows.map((row) => [row.subject, row.authorComputerId]))
  })
}

export function readLatestSeatedEntries(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly group: JournalSeatedFamily
  readonly recordSchemaVersions: ReadonlyArray<string>
}): Effect.Effect<
  ReadonlyArray<JournalEntry>,
  JournalRefusal | JournalPersistenceError
> {
  return Effect.gen(function* () {
    const inStreams = and(
      eq(outerFleetFacts.scopeKind, input.scope.kind),
      eq(outerFleetFacts.scopeIdentityId, journalScopeIdentityId(input.scope)),
      eq(outerFleetFacts.recordFamily, input.group),
      inArray(outerFleetFacts.recordSchemaVersion, [
        ...input.recordSchemaVersions,
      ]),
      eq(
        outerFleetFacts.streamId,
        sql`${journalSeatedStreamId(input.group, "")} || ${outerFleetFacts.recordRef}`,
      ),
    )
    const latest = input.database.db
      .select({
        recordRef: outerFleetFacts.recordRef,
        authorComputerId: outerFleetFacts.authorComputerId,
        sequence: max(outerFleetFacts.streamSequence).as("sequence"),
      })
      .from(outerFleetFacts)
      .where(inStreams)
      .groupBy(outerFleetFacts.recordRef, outerFleetFacts.authorComputerId)
      .as("latest")
    const rows = yield* input.database.db
      .select({
        factId: outerFleetFacts.factId,
        envelopeJson: outerFleetFacts.envelopeJson,
      })
      .from(outerFleetFacts)
      .innerJoin(
        latest,
        and(
          eq(outerFleetFacts.recordRef, latest.recordRef),
          eq(outerFleetFacts.authorComputerId, latest.authorComputerId),
          eq(outerFleetFacts.streamSequence, latest.sequence),
        ),
      )
      .where(inStreams)
      .orderBy(outerFleetFacts.recordRef, sql`${outerFleetFacts}.rowid`)
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence("The latest seated entries are unreadable."),
        ),
      )
    const candidates = yield* Effect.forEach(rows, (row) =>
      decodeStoredEntry(row, input.database),
    )
    const heads = new Map<string, JournalEntry>()
    for (const entry of candidates) {
      const prior = heads.get(entry.subject)
      if (
        prior === undefined ||
        (prior.seat?.position ?? 0) <= (entry.seat?.position ?? 0)
      )
        heads.set(entry.subject, entry)
    }
    return [...heads.values()]
  })
}

export function readSeatedStream(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly groups: ReadonlyArray<FleetFactRecordFamily>
  readonly subject: string
  readonly readable: (
    recordFamily: string,
    recordSchemaVersion: string,
  ) => boolean
}): Effect.Effect<SeatedStream, JournalRefusal | JournalPersistenceError> {
  return Effect.gen(function* () {
    if (input.groups.length === 0) return { entries: [], fences: [] }
    const entries = (yield* readJournalEntries(input)).filter(
      (entry) => entry.seat !== null,
    )
    return {
      entries,
      fences: yield* readSeatFences({
        database: input.database,
        scope: input.scope,
        subject: input.subject,
        entries,
      }),
    }
  })
}

export function readAuthorEntries(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly group: FleetFactRecordFamily
  readonly recordSchemaVersions: ReadonlyArray<string>
  readonly subject: string
}): Effect.Effect<
  ReadonlyArray<JournalEntry>,
  JournalRefusal | JournalPersistenceError
> {
  return Effect.gen(function* () {
    const streamId = journalStreamId(input.scope, input.group)
    if (streamId === null || input.recordSchemaVersions.length === 0) return []
    const rows = yield* input.database.db
      .select({ envelopeJson: outerFleetFacts.envelopeJson })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, input.scope.kind),
          eq(
            outerFleetFacts.scopeIdentityId,
            journalScopeIdentityId(input.scope),
          ),
          eq(outerFleetFacts.recordFamily, input.group),
          inArray(outerFleetFacts.recordSchemaVersion, [
            ...input.recordSchemaVersions,
          ]),
          eq(outerFleetFacts.recordRef, input.subject),
          eq(outerFleetFacts.streamId, streamId),
        ),
      )
      .orderBy(sql`rowid`)
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence("The author stream entries could not be read."),
        ),
      )
    const entries: Array<JournalEntry> = []
    for (const row of rows) {
      const envelope = yield* decodeStoredEnvelope(row.envelopeJson).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A stored author stream entry is not an exact fact envelope.",
            cause,
          ),
        ),
      )
      entries.push(yield* resolveJournalEntry(envelope, input.database))
    }
    return entries
  })
}

type HeldSeat = { readonly factId: string; readonly state: FleetSeatEnvelope }

const heldSeats: SeatMemos<HeldSeat> = new WeakMap()

const seatChainRefusals = {
  disconnected:
    "The cited seat fact is not on one connected seat chain on this computer.",
  diverged:
    "The cited seat fact is not on one connected seat chain on this computer.",
  not_inline: "Seat facts are retained inline.",
  not_contract: "A seat transition is not an exact contract.",
  wrong_writer: "A seat transition was not written by its holder.",
  regressed: "A seat transition goes back in time.",
  refused: "A seat transition was refused.",
} as const satisfies Record<SeatChainBreakReason, string>

function walkHeldSeatChain(input: {
  readonly from: HeldSeat
  readonly transitions: ReadonlyArray<SeatFact>
  readonly until: string
}) {
  return walkSeatChain({
    fromFactId: input.from.factId,
    from: input.from.state,
    transitions: input.transitions,
    envelopeOf: ({ envelope }) => envelope,
    until: input.until,
  }).pipe(
    Effect.mapError((broken) =>
      seatRefused(
        broken.refusal === undefined
          ? seatChainRefusals[broken.reason]
          : `A seat transition was refused: ${broken.refusal}.`,
      ),
    ),
    Effect.map(({ factId, seat, settled }) => ({
      held: { factId, state: seat },
      settled,
    })),
  )
}

export function requireSeatHeld(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entry: JournalEntry
  readonly objectFamily: JournalSeatedFamily
}) {
  return Effect.gen(function* () {
    const { entry } = input
    const seat = entry.seat
    if (
      seat === null ||
      !entry.causes.some((cause) => cause.factId === seat.seatFact.factId)
    )
      return yield* Effect.fail(
        seatRefused("A seated entry must cite the seat fact its writer held."),
      )
    const foldSeat = (
      start: Option.Option<HeldSeat>,
      facts: ReadonlyArray<SeatFact>,
    ) =>
      Effect.gen(function* () {
        const envelopes = facts.map(({ envelope }) => envelope)
        const walkInputs = Option.isSome(start)
          ? { pairingOrder: [], standingBirth: undefined }
          : yield* seatWalkInputs(input.database, envelopes)
        const births = facts.filter(
          (fact) =>
            fact.recordSchemaVersion === FLEET_SEAT_ENVELOPE_SCHEMA_VERSION &&
            (walkInputs.standingBirth === undefined ||
              fact.envelope.factId === walkInputs.standingBirth),
        )
        const birth = births[0]
        const from = Option.isSome(start)
          ? births.length === 0
            ? start.value
            : undefined
          : births.length === 1 && birth !== undefined
            ? {
                factId: birth.envelope.factId,
                state: yield* Effect.try({
                  try: () =>
                    decodeFleetSeatEnvelope(
                      birth.envelope.payload.payload.kind === "inline"
                        ? birth.envelope.payload.payload.value
                        : null,
                    ),
                  catch: () =>
                    seatRefused(
                      birth.envelope.payload.payload.kind === "inline"
                        ? "The seat birth is not an exact envelope."
                        : "Seat facts are retained inline.",
                    ),
                }),
              }
            : undefined
        if (from === undefined)
          return yield* Effect.fail(
            seatRefused(
              "The seated object has no single seat birth on this computer.",
            ),
          )
        if (
          (Option.isNone(start) &&
            (birth === undefined ||
              !seatFactWrittenBy(
                birth.envelope,
                from.state,
                from.state.holderComputer.computerId,
              ))) ||
          from.state.object.family !== input.objectFamily ||
          from.state.object.objectId !== entry.subject
        )
          return yield* Effect.fail(
            seatRefused("The seat birth does not name this seated object."),
          )
        const superseded = Option.isSome(start)
          ? new Set<string>()
          : fleetSeatSupersededFacts(
              envelopes,
              walkInputs.pairingOrder,
              walkInputs.standingBirth,
            )
        const sealed =
          Option.isSome(start) || birth === undefined
            ? null
            : fleetSeatChainFrom(envelopes, birth.envelope.factId)
        const fromSealed =
          sealed !== null && sealed.built.has(seat.seatFact.factId)
            ? sealed
            : null
        return yield* walkHeldSeatChain({
          from:
            fromSealed === null
              ? from
              : {
                  factId: fromSealed.start.fact.factId,
                  state: fromSealed.start.checkpoint.seat,
                },
          transitions: facts.filter(
            (fact) =>
              chainLinkVersions.includes(fact.recordSchemaVersion) &&
              !superseded.has(fact.envelope.factId) &&
              (fromSealed === null ||
                (fromSealed.built.has(fact.envelope.factId) &&
                  fact.envelope.factId !== fromSealed.start.fact.factId)),
          ),
          until: seat.seatFact.factId,
        })
      })
    const read = yield* readSeatFactsSince(heldSeats, {
      database: input.database,
      scope: entry.scope,
      subject: entry.subject,
    })
    const prior = Option.filter(
      read.prior,
      (held) =>
        held.factId === seat.seatFact.factId ||
        read.facts.some(
          ({ envelope }) => envelope.factId === seat.seatFact.factId,
        ),
    )
    const fromKept =
      Option.isSome(prior) && !seatBirthsForked(entry.subject)
        ? Option.filter(
            yield* Effect.option(foldSeat(prior, read.facts)),
            ({ settled }) => settled,
          )
        : Option.none()
    const { held, settled } = Option.isSome(fromKept)
      ? fromKept.value
      : yield* foldSeat(
          Option.none(),
          Option.isSome(read.prior)
            ? yield* readSeatFacts({
                database: input.database,
                scope: entry.scope,
                subject: entry.subject,
              })
            : read.facts,
        )
    if (settled) yield* read.remember(held.factId, held)
    if (!writerHeld(held.state, entry))
      return yield* Effect.fail(
        seatRefused(
          "The writer did not hold the active seat at the recorded epoch.",
        ),
      )
    return yield* Effect.void
  })
}

function writerHeld(state: FleetSeatEnvelope, entry: JournalEntry) {
  const seat = entry.seat
  const lease = fleetSeatLease(state)
  return (
    seat !== null &&
    state.status === "active" &&
    lease.holder === entry.admittedBy.computer.computerId &&
    leaseFenceAdmits(
      { generation: seat.recoveryGeneration, epoch: seat.epoch },
      lease.fence,
    )
  )
}

function seatFactParents(envelope: FleetFactEnvelope) {
  const previous = envelope.payload.stream.previousFact
  return [
    ...envelope.payload.causalParents.map(({ factId }) => factId),
    ...(previous === null ? [] : [previous.factId]),
  ]
}

export function seatHeldOnSupersededBranch(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entry: JournalEntry
  readonly objectFamily: JournalSeatedFamily
}) {
  return Effect.gen(function* () {
    const { entry } = input
    const cited = entry.seat?.seatFact.factId
    if (cited === undefined) return false
    const facts = yield* readSeatFacts({
      database: input.database,
      scope: entry.scope,
      subject: entry.subject,
    })
    const envelopes = facts.map(({ envelope }) => envelope)
    const { pairingOrder, standingBirth } = yield* seatWalkInputs(
      input.database,
      envelopes,
    )
    const supersededHere = fleetSeatSupersededFacts(
      envelopes,
      pairingOrder,
      standingBirth,
    )
    if (!supersededHere.has(cited)) return false
    const allBirths = facts.filter(
      (fact) => fact.recordSchemaVersion === FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
    )
    const setAsideBirth =
      standingBirth === undefined
        ? undefined
        : allBirths.find(
            (fact) =>
              fact.envelope.factId !== standingBirth &&
              fleetSeatBuiltOn(envelopes, new Set([fact.envelope.factId])).has(
                cited,
              ),
          )
    const births =
      setAsideBirth !== undefined
        ? [setAsideBirth]
        : allBirths.filter(
            (fact) =>
              standingBirth === undefined ||
              fact.envelope.factId === standingBirth,
          )
    const birth = births[0]
    if (births.length !== 1 || birth === undefined) return false
    const inline = birth.envelope.payload.payload
    const state = Option.liftThrowable(decodeFleetSeatEnvelope)(
      inline.kind === "inline" ? inline.value : null,
    )
    if (
      Option.isNone(state) ||
      !seatFactWrittenBy(
        birth.envelope,
        state.value,
        state.value.holderComputer.computerId,
      ) ||
      state.value.object.family !== input.objectFamily ||
      state.value.object.objectId !== entry.subject
    )
      return false
    const transitions = new Map(
      facts.flatMap((fact) =>
        fact.recordSchemaVersion === FLEET_SEAT_TRANSITION_SCHEMA_VERSION
          ? [[fact.envelope.factId, fact] as const]
          : [],
      ),
    )
    const branch = new Set<string>()
    const pending = [cited]
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const fact = transitions.get(next)
      if (fact === undefined || branch.has(next)) continue
      branch.add(next)
      pending.push(...seatFactParents(fact.envelope))
    }
    const lostOnBranch = fleetSeatSupersededFacts(
      facts.flatMap(({ envelope }) =>
        envelope.factId === birth.envelope.factId || branch.has(envelope.factId)
          ? [envelope]
          : [],
      ),
      pairingOrder,
    )
    const walked = yield* Effect.option(
      walkHeldSeatChain({
        from: { factId: birth.envelope.factId, state: state.value },
        transitions: facts.filter(
          ({ envelope }) =>
            branch.has(envelope.factId) && !lostOnBranch.has(envelope.factId),
        ),
        until: cited,
      }),
    )
    return Option.isSome(walked) && writerHeld(walked.value.held.state, entry)
  })
}

export type SeatPark = {
  readonly lineage: SeatLineage
  readonly cites: ReadonlySet<string>
}

type HeldParks = {
  readonly parks: ReadonlyArray<StoredSeatTransition>
  readonly sealed: ReadonlyArray<SeatPark>
}

const seatParks: SeatMemos<HeldParks> = new WeakMap()

function readSeatParks(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly subject: string
}) {
  return Effect.gen(function* () {
    const read = yield* readSeatFactsSince(seatParks, input)
    const prior = Option.getOrElse(read.prior, () => ({
      parks: [],
      sealed: [],
    }))
    const added = read.facts.map(({ envelope }) => envelope)
    const held: HeldParks = {
      parks: [
        ...prior.parks,
        ...(yield* decodeSeatTransitions({
          subject: input.subject,
          seatFacts: added,
        })).filter(({ transition }) => transition.kind === "park"),
      ],
      sealed: [...prior.sealed, ...checkpointFences(input.subject, added)],
    }
    const last = read.facts.at(-1)
    if (last !== undefined) yield* read.remember(last.envelope.factId, held)
    return [...fencingTransitions(held.parks), ...held.sealed]
  })
}

export type SeatedHead =
  | { readonly kind: "empty" }
  | { readonly kind: "head"; readonly entry: JournalEntry }
  | { readonly kind: "unsettled" }

function standingChainHead(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly groups: ReadonlyArray<FleetFactRecordFamily>
  readonly subject: string
  readonly readable: (
    recordFamily: string,
    recordSchemaVersion: string,
  ) => boolean
  readonly excluding?: string
}): Effect.Effect<SeatedHead, JournalRefusal | JournalPersistenceError> {
  return Effect.gen(function* () {
    const stream = yield* readSeatedStream(input)
    const entries = stream.entries.filter(
      (entry) => entry.entryId !== input.excluding,
    )
    if (entries.length === 0) return { kind: "empty" }
    const tip = interpretSeatedStream({ ...stream, entries }).chain.at(-1)
    return tip === undefined
      ? { kind: "unsettled" }
      : { kind: "head", entry: tip }
  })
}

export function readSeatedHead(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: FleetFactScope
  readonly groups: ReadonlyArray<FleetFactRecordFamily>
  readonly subject: string
  readonly readable: (
    recordFamily: string,
    recordSchemaVersion: string,
  ) => boolean
  readonly excluding?: string
}): Effect.Effect<
  { readonly head: SeatedHead; readonly parks: ReadonlyArray<SeatPark> },
  JournalRefusal | JournalPersistenceError
> {
  return Effect.gen(function* () {
    const parks = yield* readSeatParks(input)
    if (input.groups.length === 0) return { head: { kind: "empty" }, parks }
    const forked = yield* seatBirthsForkedIn(input.database, {
      scope: input.scope,
      scopeIdentityId: journalScopeIdentityId(input.scope),
      objectId: input.subject,
    }).pipe(
      Effect.mapError(
        journalPersistence("The seat's births could not be counted."),
      ),
    )
    if (forked) return { head: yield* standingChainHead(input), parks }
    const inStream = [
      eq(outerFleetFacts.scopeKind, input.scope.kind),
      eq(outerFleetFacts.scopeIdentityId, journalScopeIdentityId(input.scope)),
      inArray(outerFleetFacts.recordFamily, [...input.groups]),
      eq(outerFleetFacts.recordRef, input.subject),
      inArray(
        outerFleetFacts.streamId,
        journalSeatedFamilies.map((family) =>
          journalSeatedStreamId(family, input.subject),
        ),
      ),
      ...(input.excluding === undefined
        ? []
        : [ne(outerFleetFacts.factId, input.excluding)]),
    ]
    const latest = yield* input.database.db
      .select({
        envelopeJson: outerFleetFacts.envelopeJson,
        recordFamily: outerFleetFacts.recordFamily,
        recordSchemaVersion: outerFleetFacts.recordSchemaVersion,
      })
      .from(outerFleetFacts)
      .where(and(...inStream))
      .orderBy(desc(sql`rowid`))
      .limit(1)
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence("The seated stream head could not be read."),
        ),
      )
    if (latest === undefined) return { head: { kind: "empty" }, parks }
    if (!input.readable(latest.recordFamily, latest.recordSchemaVersion))
      return { head: { kind: "unsettled" }, parks }
    const entry = yield* decodeStoredEnvelope(latest.envelopeJson).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          "A stored seated stream entry is not an exact fact envelope.",
          cause,
        ),
      ),
      Effect.flatMap((envelope) =>
        resolveJournalEntry(envelope, input.database),
      ),
    )
    const seat = entry.seat
    if (
      seat === null ||
      parks.some(
        (park) =>
          compareLineage(seat, park.lineage) <= 0 &&
          !park.cites.has(entry.entryId),
      )
    )
      return { head: { kind: "unsettled" }, parks }
    const inStreamWhere = (where: SQL | undefined) =>
      input.database.db
        .select({ factId: outerFleetFacts.factId })
        .from(outerFleetFacts)
        .where(and(...inStream, where))
    const closingVersion = and(
      gte(
        outerFleetFacts.recordSchemaVersion,
        `${SEATED_STREAM_CLOSING_KIND}.v`,
      ),
      lt(
        outerFleetFacts.recordSchemaVersion,
        `${SEATED_STREAM_CLOSING_KIND}.w`,
      ),
    )
    const outranked = yield* inStreamWhere(
      gt(outerFleetFacts.seatRecoveryGeneration, seat.recoveryGeneration),
    )
      .unionAll(
        inStreamWhere(
          and(
            eq(outerFleetFacts.seatRecoveryGeneration, seat.recoveryGeneration),
            gt(outerFleetFacts.seatEpoch, seat.epoch),
          ),
        ),
      )
      .unionAll(
        inStreamWhere(
          and(
            closingVersion,
            lt(outerFleetFacts.seatRecoveryGeneration, seat.recoveryGeneration),
          ),
        ),
      )
      .unionAll(
        inStreamWhere(
          and(
            closingVersion,
            eq(outerFleetFacts.seatRecoveryGeneration, seat.recoveryGeneration),
            lt(outerFleetFacts.seatEpoch, seat.epoch),
          ),
        ),
      )
      .limit(1)
      .get()
      .pipe(
        Effect.mapError(
          journalPersistence("The seated stream head could not be read."),
        ),
      )
    if (outranked !== undefined) return { head: { kind: "unsettled" }, parks }
    return { head: { kind: "head", entry }, parks }
  })
}

export function extendsSeatedHead(input: {
  readonly entry: JournalEntry
  readonly head: SeatedHead
  readonly parks: ReadonlyArray<SeatPark>
}) {
  const seat = input.entry.seat
  if (
    seat === null ||
    input.parks.some((park) => compareLineage(seat, park.lineage) <= 0)
  )
    return false
  if (input.head.kind === "empty")
    return seat.position === 1 && seat.previous === null
  if (input.head.kind !== "head") return false
  const head = input.head.entry
  return (
    head.seat !== null &&
    seat.previous?.factId === head.entryId &&
    seat.position === head.seat.position + 1 &&
    compareLineage(seat, head.seat) >= 0
  )
}
