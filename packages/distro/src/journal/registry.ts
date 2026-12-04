import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { decodeStoredEnvelope } from "#outer/journal/stored-envelope"
import {
  FleetEd25519Verifier,
  type FleetFactEnvelope,
  type FleetFactJsonValue,
  type FleetFactRecordFamily,
  type FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import {
  decodeFleetSeatTransition,
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-seat"
import {
  decodeJournalPolicyBinding,
  JournalEntryBodySchema,
  journalRecordSchemaVersion,
  type JournalDisclosureClass,
  type JournalContentObject,
} from "@outer/gate/contracts/journal"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { asc, eq, inArray, sql } from "drizzle-orm"
import {
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Option,
  Schema,
} from "effect"
import { outerCollectiveContexts } from "#outer/database/collective-context-schema"
import { outerContextIdentities } from "#outer/database/context-identity-schema"
import {
  outerFleetFacts,
  outerJournalHolds,
} from "#outer/database/fleet-fact-schema"
import {
  FleetFactAdmissionRegistryError,
  type FleetCitedFactRow,
  type FleetCitedFacts,
  type FleetFactFamilyContribution,
  type FleetFactHeldFamily,
} from "#outer/fleet/fact-admission-registry"
import { fleetSeatFactFamilyContributions } from "#outer/fleet/task-seat-authority"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  resolveJournalEntry,
  decodeJournalEntryValue,
  exportJournalContent,
  type JournalContent,
} from "#outer/journal/content"
import {
  decodeJournalEntryHeader,
  journalBindingDigest,
  journalInputKeyed,
  journalPersistence,
  journalReadableRecordSchemaVersions,
  journalPolicyBindingOf,
  journalRefusal,
  journalSeatedFamilyOf,
  journalStreamId,
  type JournalEntry,
  type JournalPersistenceError,
  JournalRefusal,
  type JournalSeatedFamily,
} from "#outer/journal/entry"
import {
  extendsSeatedHead,
  closedOverLaterLineage,
  interpretSeatedStream,
  readSeatedHead,
  readSeatedStream,
  requireSeatHeld,
  seatHeldOnSupersededBranch,
  type SeatedHead,
  type SeatPark,
} from "#outer/journal/seated-stream"
import { forkedSeatsUnder } from "#outer/fleet/seat-births"

function parksSeat(envelope: FleetFactEnvelope) {
  const inline = envelope.payload.payload
  if (
    envelope.payload.recordSchemaVersion !==
      FLEET_SEAT_TRANSITION_SCHEMA_VERSION ||
    inline.kind !== "inline"
  )
    return false
  try {
    return decodeFleetSeatTransition(inline.value).kind === "park"
  } catch {
    return true
  }
}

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

function registryRefusal(cause: JournalRefusal | JournalPersistenceError) {
  return new FleetFactAdmissionRegistryError({
    code:
      cause._tag === "JournalRefusal"
        ? "domain_refused"
        : "verification_unavailable",
    message: cause.message,
    cause,
  })
}

function storedEnvelope(json: string) {
  return decodeStoredEnvelope(json).pipe(
    Effect.mapError((cause) =>
      journalRefusal(
        "invalid_entry",
        "A stored Journal entry is not an exact fact envelope.",
        cause,
      ),
    ),
  )
}

function bindingFollowsLaw(input: {
  readonly scope: FleetFactScope
  readonly law: ReturnType<typeof journalPolicyBindingOf>
  readonly entry: ReturnType<typeof journalPolicyBindingOf>
}) {
  if (input.scope.kind !== "space")
    return canonicalJson(input.law) === canonicalJson(input.entry)
  return (
    input.law.lawFrontierDigest === input.entry.lawFrontierDigest &&
    canonicalJson(input.law.authorPolicy) ===
      canonicalJson(input.entry.authorPolicy) &&
    canonicalJson(input.law.retention) ===
      canonicalJson(input.entry.retention) &&
    input.law.entitlement.entitlementId ===
      input.entry.entitlement.entitlementId &&
    input.law.entitlement.revision === input.entry.entitlement.revision &&
    input.law.entitlement.lawFrontierDigest ===
      input.entry.entitlement.lawFrontierDigest &&
    input.law.entitlement.revocationFrontierDigest ===
      input.entry.entitlement.revocationFrontierDigest
  )
}

export type LocalSeatedPlacement = {
  readonly head: SeatedHead
  readonly parks: ReadonlyArray<SeatPark>
}

export type LocalCauses = {
  readonly entries: ReadonlyMap<string, JournalEntry>
  readonly facts: ReadonlySet<string>
}

const noLocalCauses: LocalCauses = { entries: new Map(), facts: new Set() }

const LAW_ENTRIES_KEPT = 256

const lawEntries = new WeakMap<
  SqliteGatewayDatabaseService["db"],
  Map<string, FleetFactEnvelope>
>()

type JournalRegistry = {
  readonly kinds: ReadonlyArray<JournalKind>
  readonly groups: ReadonlyArray<FleetFactRecordFamily>
  readonly find: (
    group: string,
    recordSchemaVersion: string,
  ) => JournalKind | undefined
  readonly factContributions: ReadonlyArray<FleetFactFamilyContribution>
  readonly heldFamilies: ReadonlyArray<FleetFactHeldFamily>
  readonly validate: (
    kind: JournalKind,
    envelope: FleetFactEnvelope,
    valueContent?: JournalContentObject,
  ) => Effect.Effect<JournalEntry, JournalRefusal, FleetEd25519Verifier>
  readonly admitLocal: (input: {
    readonly kind: JournalKind
    readonly envelope: FleetFactEnvelope
    readonly valueContent: JournalContentObject | undefined
    readonly placed: LocalSeatedPlacement | undefined
    readonly known: LocalCauses
    readonly database: SqliteGatewayDatabaseService
    readonly localComputerId: string | null
  }) => Effect.Effect<
    JournalEntry,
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
  readonly rebuild: (
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
  ) => Effect.Effect<void, JournalRefusal | JournalPersistenceError>
}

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

function journalRosterProblems(kinds: ReadonlyArray<JournalKind>) {
  const seen = new Set<string>()
  const problems: Array<string> = []
  for (const kind of kinds) {
    const problem = continuityProblem(kind)
    if (problem !== undefined) problems.push(problem)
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

  const validate: JournalRegistry["validate"] = (
    kind,
    envelope,
    valueContent,
  ) =>
    Effect.gen(function* () {
      const entry = yield* decodeJournalEntryValue(envelope, valueContent)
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
      const seat = entry.seat
      const family = journalSeatedFamilyOf(entry.stream.streamId, entry.subject)
      if (
        entry.scope.kind !== kind.scope ||
        (kind.streams !== "author"
          ? seat === null ||
            family === null ||
            !kind.streams.includes(family) ||
            !entry.causes.some(
              (cause) => cause.factId === seat.seatFact.factId,
            ) ||
            (seat.previous !== null &&
              !entry.causes.some(
                (cause) => cause.factId === seat.previous?.factId,
              ))
          : seat !== null ||
            journalStreamId(entry.scope, kind.group) !== entry.stream.streamId)
      )
        return yield* Effect.fail(
          journalRefusal(
            "invalid_entry",
            "The Journal entry is outside its kind's scope or stream, or does not cite its seat and predecessor.",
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
      const binding = yield* decodeJournalPolicyBinding(
        journalPolicyBindingOf(envelope),
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "binding_mismatch",
            "The Journal policy binding does not hold one law revision.",
            cause,
          ),
        ),
      )
      const bindingDigest = yield* journalBindingDigest(binding).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "binding_mismatch",
            "The Journal policy binding could not be digested.",
            cause,
          ),
        ),
      )
      if (
        bindingDigest !== entry.binding.bindingDigest ||
        !entry.causes.some(
          (cause) => cause.factId === entry.binding.introducedBy.factId,
        )
      )
        return yield* Effect.fail(
          journalRefusal(
            "binding_mismatch",
            "The Journal entry must reference its exact policy binding and cite the entry that introduced it.",
          ),
        )
      yield* kind.validate(entry)
      return entry
    })

  const validateStored = (
    kind: JournalKind,
    envelope: FleetFactEnvelope,
    database: SqliteGatewayDatabaseService,
  ) =>
    Effect.gen(function* () {
      const entry = yield* decodeJournalEntryHeader(envelope)
      const value =
        entry.valueRef === undefined
          ? undefined
          : (yield* exportJournalContent({
              database,
              digests: [entry.valueRef],
            }))[0]
      return yield* validate(kind, envelope, value)
    })

  const heldCollective = (
    scope: Extract<FleetFactScope, { readonly kind: "collective" }>,
    owner: JournalEntry["admittedBy"]["owner"],
    opensScope: boolean,
    database: SqliteGatewayDatabaseService,
  ) =>
    Effect.gen(function* () {
      if (
        owner.kind !== "collective" ||
        owner.collectiveContextId !== scope.collective.collectiveContextId
      )
        return undefined
      const row = yield* database.db
        .select({ id: outerCollectiveContexts.collectiveContextId })
        .from(outerCollectiveContexts)
        .where(
          eq(
            outerCollectiveContexts.collectiveContextId,
            scope.collective.collectiveContextId,
          ),
        )
        .get()
        .pipe(
          Effect.mapError(
            journalPersistence("The held collective could not be read."),
          ),
        )
      return row ?? (opensScope ? { id: owner.collectiveContextId } : undefined)
    })

  const lawEntry = (factId: string, database: SqliteGatewayDatabaseService) =>
    Effect.gen(function* () {
      const kept =
        lawEntries.get(database.db) ?? new Map<string, FleetFactEnvelope>()
      lawEntries.set(database.db, kept)
      const known = kept.get(factId)
      if (known !== undefined) return known
      const law = yield* database.db
        .select({ envelopeJson: outerFleetFacts.envelopeJson })
        .from(outerFleetFacts)
        .where(eq(outerFleetFacts.factId, factId))
        .get()
        .pipe(
          Effect.mapError(
            journalPersistence(
              "The binding's introducing entry could not be read.",
            ),
          ),
        )
      if (law === undefined) return null
      const envelope = yield* storedEnvelope(law.envelopeJson)
      kept.set(factId, envelope)
      if (kept.size > LAW_ENTRIES_KEPT) {
        const oldest = kept.keys().next()
        if (oldest.done !== true) kept.delete(oldest.value)
      }
      return envelope
    })

  const requireEligible = (
    entry: JournalEntry,
    database: SqliteGatewayDatabaseService,
  ) =>
    Effect.gen(function* () {
      const scope = entry.scope
      const owner = entry.admittedBy.owner
      const held =
        scope.kind === "collective"
          ? yield* heldCollective(
              scope,
              owner,
              find(entry.group, entry.envelope.payload.recordSchemaVersion)
                ?.opensScope === true,
              database,
            )
          : scope.kind === "context"
            ? yield* database.db
                .select({ id: outerContextIdentities.contextIdentityId })
                .from(outerContextIdentities)
                .where(
                  eq(
                    outerContextIdentities.contextIdentityId,
                    scope.context.contextIdentityId,
                  ),
                )
                .get()
                .pipe(
                  Effect.mapError(
                    journalPersistence("The held Context could not be read."),
                  ),
                )
            : yield* readSpaceIdentity(database, scope.space.spaceId).pipe(
                Effect.map((identity) =>
                  identity !== undefined &&
                  identity.ownerKind === owner.kind &&
                  identity.ownerId ===
                    (owner.kind === "context_identity"
                      ? owner.contextIdentityId
                      : owner.collectiveContextId)
                    ? { id: identity.spaceId }
                    : undefined,
                ),
                Effect.mapError(
                  journalPersistence("The held Space could not be read."),
                ),
              )
      if (held === undefined)
        return yield* Effect.fail(
          journalRefusal(
            "scope_not_entitled",
            "This computer does not hold the Journal entry's scope under its author's owner.",
          ),
        )
      const lawEnvelope = yield* lawEntry(
        entry.binding.introducedBy.factId,
        database,
      )
      const lawAuthor = lawEnvelope?.payload.author
      if (
        lawEnvelope === null ||
        lawAuthor === undefined ||
        lawEnvelope.payload.recordFamily !== "fleet_trust" ||
        lawAuthor.principalId !== entry.admittedBy.principalId ||
        lawAuthor.computer.computerId !==
          entry.admittedBy.computer.computerId ||
        !bindingFollowsLaw({
          scope,
          law: journalPolicyBindingOf(lawEnvelope),
          entry: journalPolicyBindingOf(entry.envelope),
        })
      )
        return yield* Effect.fail(
          journalRefusal(
            "author_not_eligible",
            "The author is not eligible under the referenced policy binding.",
          ),
        )
      return yield* Effect.void
    })

  const citedRows = (
    factIds: ReadonlyArray<string>,
    database: SqliteGatewayDatabaseService,
    cited: FleetCitedFacts | undefined,
  ) =>
    Effect.gen(function* () {
      const unread =
        cited === undefined
          ? factIds
          : factIds.filter((factId) => !cited.has(factId))
      const read =
        unread.length === 0
          ? []
          : yield* database.db
              .select({
                factId: outerFleetFacts.factId,
                envelopeJson: outerFleetFacts.envelopeJson,
                recordFamily: outerFleetFacts.recordFamily,
                recordSchemaVersion: outerFleetFacts.recordSchemaVersion,
              })
              .from(outerFleetFacts)
              .where(inArray(outerFleetFacts.factId, [...unread]))
              .orderBy(asc(outerFleetFacts.factId))
              .all()
              .pipe(
                Effect.mapError(
                  journalPersistence(
                    "The entry's cited causes could not be read.",
                  ),
                ),
              )
      if (cited === undefined || unread.length === factIds.length) return read
      return [
        ...read,
        ...factIds.flatMap((factId) => {
          const row = cited.get(factId)
          return row === undefined || row === null ? [] : [row]
        }),
      ].sort((left, right) =>
        left.factId < right.factId ? -1 : left.factId > right.factId ? 1 : 0,
      )
    })

  const citedTogether = (
    entries: ReadonlyArray<JournalEntry>,
    database: SqliteGatewayDatabaseService,
    cited: FleetCitedFacts | undefined,
  ) =>
    Effect.gen(function* () {
      const unread = [
        ...new Set(
          entries.flatMap((entry) => entry.causes.map((cause) => cause.factId)),
        ),
      ].filter((factId) => cited?.has(factId) !== true)
      if (entries.length < 2 || unread.length === 0) return cited
      const together = new Map<string, FleetCitedFactRow | null>(cited)
      for (const factId of unread) together.set(factId, null)
      for (const row of yield* citedRows(unread, database, undefined))
        together.set(row.factId, row)
      return together
    })

  const citedCauses = (
    entry: JournalEntry,
    database: SqliteGatewayDatabaseService,
    stored: "all" | "found" = "found",
    known: LocalCauses = noLocalCauses,
    cited?: FleetCitedFacts,
  ) =>
    Effect.gen(function* () {
      if (entry.causes.length === 0) return []
      const held = entry.causes.flatMap((cause) => {
        const local = known.entries.get(cause.factId)
        return local === undefined ||
          find(local.group, local.envelope.payload.recordSchemaVersion) ===
            undefined
          ? []
          : [local]
      })
      const unknown = entry.causes.filter(
        (cause) =>
          !known.entries.has(cause.factId) && !known.facts.has(cause.factId),
      )
      if (unknown.length === 0) return held
      const rows = yield* citedRows(
        unknown.map((cause) => cause.factId),
        database,
        cited,
      )
      if (stored === "all" && rows.length !== unknown.length)
        return yield* Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A Journal entry cannot be recorded before every entry and fact it cites.",
          ),
        )
      const causes: Array<JournalEntry> = [...held]
      for (const row of rows) {
        if (find(row.recordFamily, row.recordSchemaVersion) === undefined)
          continue
        causes.push(
          yield* resolveJournalEntry(
            yield* storedEnvelope(row.envelopeJson),
            database,
          ),
        )
      }
      return causes
    })

  const seatedGroups = [
    ...new Set(kinds.filter(isSeatedKind).map((kind) => kind.group)),
  ].sort()
  const chained = (recordFamily: string) =>
    seatedGroups.some((group) => group === recordFamily)

  const seatedChain = (
    scope: FleetFactScope,
    subject: string,
    database: SqliteGatewayDatabaseService,
  ) =>
    readSeatedStream({
      database,
      scope,
      groups: seatedGroups,
      subject,
      readable: chained,
    }).pipe(Effect.map(interpretSeatedStream))

  const placeSeated = (
    entry: JournalEntry,
    database: SqliteGatewayDatabaseService,
  ) =>
    Effect.gen(function* () {
      const { head, parks } = yield* readSeatedHead({
        database,
        scope: entry.scope,
        groups: seatedGroups,
        subject: entry.subject,
        readable: chained,
        excluding: entry.entryId,
      })
      if (extendsSeatedHead({ entry, head, parks }))
        return { kind: "extends" as const }
      const { chain, superseded } = yield* seatedChain(
        entry.scope,
        entry.subject,
        database,
      )
      if (!chain.some((admitted) => admitted.entryId === entry.entryId))
        return yield* Effect.fail(
          journalRefusal(
            "seat_superseded",
            "The seat was handed off at an earlier stream position, or a later seat epoch already continued this stream at or before this entry's position.",
          ),
        )
      return { kind: "chain" as const, chain, superseded }
    })

  type SeatedPlacement = Effect.Success<ReturnType<typeof placeSeated>>

  const ownClosedOver = (
    stream: {
      readonly chain: ReadonlyArray<JournalEntry>
      readonly superseded: ReadonlyArray<JournalEntry>
    },
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
  ) =>
    Effect.gen(function* () {
      if (localComputerId === null) return
      for (const entry of closedOverLaterLineage(stream)) {
        if (entry.admittedBy.computer.computerId !== localComputerId) continue
        const kind = find(
          entry.group,
          entry.envelope.payload.recordSchemaVersion,
        )
        if (kind !== undefined) yield* kind.closedOver({ entry, database })
      }
    })

  const refoldChain = (
    stream: {
      readonly chain: ReadonlyArray<JournalEntry>
      readonly superseded: ReadonlyArray<JournalEntry>
    },
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
    cited?: FleetCitedFacts,
  ) =>
    Effect.gen(function* () {
      const { chain } = stream
      const latestOfKind = new Map<JournalKind, JournalEntry>()
      for (const entry of chain) {
        const kind = find(
          entry.group,
          entry.envelope.payload.recordSchemaVersion,
        )
        if (kind === undefined) continue
        latestOfKind.delete(kind)
        latestOfKind.set(kind, entry)
      }
      const chainCited = yield* citedTogether(
        [...latestOfKind.values()],
        database,
        cited,
      )
      for (const [kind, entry] of latestOfKind) {
        const causes = yield* citedCauses(
          entry,
          database,
          "found",
          noLocalCauses,
          chainCited,
        )
        yield* kind.fold({
          entry,
          causes,
          stream: chain,
          database,
          localComputerId,
        })
      }
      yield* ownClosedOver(stream, database, localComputerId)
    })

  const fold = (
    kind: JournalKind,
    entry: JournalEntry,
    placement: SeatedPlacement | null,
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
    stored: "all" | "found" = "found",
    known: LocalCauses = noLocalCauses,
    cited?: FleetCitedFacts,
  ) =>
    Effect.gen(function* () {
      if (placement === null) {
        const causes = yield* citedCauses(entry, database, stored, known, cited)
        return yield* kind.fold({
          entry,
          causes,
          stream: [],
          database,
          localComputerId,
        })
      }
      if (placement.kind === "chain")
        return yield* refoldChain(placement, database, localComputerId, cited)
      const causes = yield* citedCauses(entry, database, stored, known, cited)
      yield* kind.extend({ entry, causes, database, localComputerId })
      return yield* Effect.void
    })

  const admitSeated = (
    kind: JournalKind,
    entry: JournalEntry,
    database: SqliteGatewayDatabaseService,
  ) =>
    Effect.gen(function* () {
      if (!isSeatedKind(kind)) return null
      const family = journalSeatedFamilyOf(entry.stream.streamId, entry.subject)
      if (family === null)
        return yield* Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A seated entry names a root Task, Task or Folder-head stream.",
          ),
        )
      yield* requireSeatHeld({ database, entry, objectFamily: family })
      return yield* placeSeated(entry, database)
    })

  const admitReceived = (
    kind: JournalKind,
    entry: JournalEntry,
    database: SqliteGatewayDatabaseService,
  ) =>
    admitSeated(kind, entry, database).pipe(
      Effect.map(Option.some),
      Effect.catchIf(
        (cause): cause is JournalRefusal =>
          cause._tag === "JournalRefusal" &&
          (cause.code === "seat_superseded" || cause.code === "seat_not_held"),
        (refusal) => {
          const family = journalSeatedFamilyOf(
            entry.stream.streamId,
            entry.subject,
          )
          if (refusal.code === "seat_superseded") return Effect.succeedNone
          if (family === null) return Effect.fail(refusal)
          return seatHeldOnSupersededBranch({
            database,
            entry,
            objectFamily: family,
          }).pipe(
            Effect.flatMap((held) =>
              held ? Effect.succeedNone : Effect.fail(refusal),
            ),
          )
        },
      ),
    )

  const placeLocal = (
    entry: JournalEntry,
    placed: LocalSeatedPlacement | undefined,
    database: SqliteGatewayDatabaseService,
  ) =>
    Effect.gen(function* () {
      const family = journalSeatedFamilyOf(entry.stream.streamId, entry.subject)
      if (family === null)
        return yield* Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A seated entry names a root Task, Task or Folder-head stream.",
          ),
        )
      yield* requireSeatHeld({ database, entry, objectFamily: family })
      if (
        placed !== undefined &&
        extendsSeatedHead({ entry, head: placed.head, parks: placed.parks })
      )
        return { kind: "extends" as const }
      return yield* placeSeated(entry, database)
    })

  const admitLocal: JournalRegistry["admitLocal"] = (input) =>
    Effect.gen(function* () {
      const entry = yield* validate(
        input.kind,
        input.envelope,
        input.valueContent,
      )
      yield* requireEligible(entry, input.database)
      const placement = isSeatedKind(input.kind)
        ? yield* placeLocal(entry, input.placed, input.database)
        : null
      yield* input.kind.admitted({ entry, database: input.database })
      yield* fold(
        input.kind,
        entry,
        placement,
        input.database,
        input.localComputerId,
        "all",
        input.known,
      )
      return entry
    })

  const refoldSeatedStream = (
    scope: FleetFactScope,
    subject: string,
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
    cited?: FleetCitedFacts,
  ) =>
    Effect.gen(function* () {
      if (seatedGroups.length === 0) return
      yield* refoldChain(
        yield* seatedChain(scope, subject, database),
        database,
        localComputerId,
        cited,
      )
    })

  const seatContributions = fleetSeatFactFamilyContributions.map(
    (contribution): FleetFactFamilyContribution => ({
      ...contribution,
      interpret: ({ envelope, database, localComputerId, cited }) =>
        Effect.gen(function* () {
          if (parksSeat(envelope))
            yield* refoldSeatedStream(
              envelope.payload.scope,
              envelope.payload.recordRef,
              database,
              localComputerId,
              cited,
            ).pipe(Effect.mapError(registryRefusal))
          for (const subject of forkedSeatsUnder(envelope.payload.recordRef))
            yield* refoldSeatedStream(
              envelope.payload.scope,
              subject,
              database,
              localComputerId,
            ).pipe(
              Effect.catchTags({
                JournalRefusal: (cause) =>
                  Effect.logWarning(
                    "A Task born twice could not be read again after the seat that decides between its births moved; its next entry reads it again.",
                    { subject, cause: cause.message },
                  ),
                JournalPersistenceError: (cause) =>
                  Effect.logWarning(
                    "A Task born twice could not be read again after the seat that decides between its births moved; its next entry reads it again.",
                    { subject, cause: cause.message },
                  ),
              }),
            )
        }),
    }),
  )

  const awaiting = new Set<string>()

  const awaitsRecord = (
    cause: JournalRefusal | JournalPersistenceError,
  ): cause is JournalRefusal =>
    cause._tag === "JournalRefusal" && cause.code === "awaits_record"

  const holdUntilRecorded = (
    envelope: FleetFactEnvelope,
    heldAt: string,
    database: SqliteGatewayDatabaseService,
  ) =>
    database.db
      .insert(outerJournalHolds)
      .values({
        sequence: envelope.payload.stream.sequence,
        heldFactId: envelope.factId,
        recordFamily: envelope.payload.recordFamily,
        recordSchemaVersion: envelope.payload.recordSchemaVersion,
        heldAt,
      })
      .onConflictDoNothing()
      .run()
      .pipe(
        Effect.andThen(Effect.sync(() => awaiting.add(envelope.factId))),
        Effect.asVoid,
        Effect.mapError(
          journalPersistence(
            "A Journal entry that waits for its record could not be held.",
          ),
        ),
      )

  const foldAwaiting = (
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
  ) =>
    Effect.gen(function* () {
      if (awaiting.size === 0) return
      const holds = yield* database.db
        .select()
        .from(outerJournalHolds)
        .where(inArray(outerJournalHolds.heldFactId, [...awaiting]))
        .orderBy(asc(outerJournalHolds.heldAt), asc(outerJournalHolds.sequence))
        .all()
        .pipe(
          Effect.mapError(journalPersistence("Journal holds are unreadable.")),
        )
      const held = new Set(holds.map((hold) => hold.heldFactId))
      for (const factId of awaiting)
        if (!held.has(factId)) awaiting.delete(factId)
      for (const hold of holds) yield* foldHeld(hold, database, localComputerId)
    })

  const foldHeld = (
    hold: typeof outerJournalHolds.$inferSelect,
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
  ) =>
    Effect.gen(function* () {
      const kind = find(hold.recordFamily, hold.recordSchemaVersion)
      const row = yield* database.db
        .select({ envelopeJson: outerFleetFacts.envelopeJson })
        .from(outerFleetFacts)
        .where(eq(outerFleetFacts.factId, hold.heldFactId))
        .get()
        .pipe(
          Effect.mapError(journalPersistence("A held entry is unreadable.")),
        )
      if (kind === undefined || row === undefined) {
        awaiting.delete(hold.heldFactId)
        return
      }
      const entry = yield* resolveJournalEntry(
        yield* storedEnvelope(row.envelopeJson),
        database,
      )
      const folded = yield* admitReceived(kind, entry, database).pipe(
        Effect.flatMap((placement) =>
          Option.isNone(placement)
            ? Effect.void
            : kind
                .admitted({ entry, database })
                .pipe(
                  Effect.andThen(
                    fold(
                      kind,
                      entry,
                      placement.value,
                      database,
                      localComputerId,
                    ),
                  ),
                ),
        ),
        Effect.as(true),
        Effect.catchTag("JournalRefusal", (refusal) =>
          refusal.code === "awaits_record"
            ? Effect.succeed(false)
            : Effect.logWarning(
                "A Journal entry that waited for its record was refused once its record arrived; it stays held until this computer starts again.",
                { factId: hold.heldFactId, cause: refusal.message },
              ).pipe(
                Effect.andThen(
                  Effect.sync(() => awaiting.delete(hold.heldFactId)),
                ),
                Effect.as(false),
              ),
        ),
      )
      if (!folded) return
      yield* database.db
        .delete(outerJournalHolds)
        .where(eq(outerJournalHolds.heldFactId, hold.heldFactId))
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence("A read Journal hold could not be released."),
          ),
        )
      awaiting.delete(hold.heldFactId)
    })

  const factContributions = [
    ...seatContributions,
    ...kinds.flatMap((kind) =>
      kind.recordSchemaVersions.map(
        (recordSchemaVersion): FleetFactFamilyContribution => ({
          recordFamily: kind.group,
          recordSchemaVersion,
          payloadSchema: JournalEntryBodySchema,
          validate: ({ envelope, journalValue }) =>
            validate(kind, envelope, journalValue).pipe(
              Effect.asVoid,
              Effect.mapError(registryRefusal),
            ),
          interpret: ({
            envelope,
            admittedAt,
            database,
            localComputerId,
            cited,
            journalValue,
          }) =>
            Effect.gen(function* () {
              const entry = yield* resolveJournalEntry(
                envelope,
                database,
                journalValue === undefined
                  ? undefined
                  : new Map([[journalValue.digest, journalValue.value]]),
              )
              yield* requireEligible(entry, database)
              const placement = yield* admitReceived(kind, entry, database)
              if (Option.isNone(placement)) return
              yield* kind.admitted({ entry, database })
              const folded = yield* fold(
                kind,
                entry,
                placement.value,
                database,
                localComputerId,
                "found",
                noLocalCauses,
                cited,
              ).pipe(
                Effect.as(true),
                Effect.catchIf(awaitsRecord, () =>
                  holdUntilRecorded(envelope, admittedAt, database).pipe(
                    Effect.as(false),
                  ),
                ),
              )
              if (folded) yield* foldAwaiting(database, localComputerId)
            }).pipe(Effect.mapError(registryRefusal)),
        }),
      ),
    ),
  ]

  const heldFamilies = groups.map(
    (group): FleetFactHeldFamily => ({
      recordFamily: group,
      validate: ({ envelope, journalValue }) =>
        decodeJournalEntryValue(envelope, journalValue).pipe(
          Effect.asVoid,
          Effect.mapError(registryRefusal),
        ),
      hold: ({ envelope, admittedAt, database }) =>
        decodeJournalEntryHeader(envelope).pipe(
          Effect.flatMap((entry) => requireEligible(entry, database)),
          Effect.mapError(registryRefusal),
          Effect.andThen(
            database.db
              .insert(outerJournalHolds)
              .values({
                sequence: envelope.payload.stream.sequence,
                heldFactId: envelope.factId,
                recordFamily: envelope.payload.recordFamily,
                recordSchemaVersion: envelope.payload.recordSchemaVersion,
                heldAt: admittedAt,
              })
              .onConflictDoNothing()
              .run()
              .pipe(
                Effect.asVoid,
                Effect.mapError(
                  (cause) =>
                    new FleetFactAdmissionRegistryError({
                      code: "verification_unavailable",
                      message: "The Journal hold could not be recorded.",
                      cause,
                    }),
                ),
              ),
          ),
        ),
    }),
  )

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
      for (const hold of holds) {
        yield* resumeHold(hold, database, localComputerId)
      }
    })

  const resumeHold = (
    hold: typeof outerJournalHolds.$inferSelect,
    database: SqliteGatewayDatabaseService,
    localComputerId: string | null,
  ) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const kind = find(hold.recordFamily, hold.recordSchemaVersion)
        if (kind === undefined) return
        const row = yield* database.db
          .select({ envelopeJson: outerFleetFacts.envelopeJson })
          .from(outerFleetFacts)
          .where(eq(outerFleetFacts.factId, hold.heldFactId))
          .get()
          .pipe(
            Effect.mapError(journalPersistence("A held entry is unreadable.")),
          )
        if (row === undefined) return
        const envelope = yield* storedEnvelope(row.envelopeJson)
        const interpreted = yield* validateStored(
          kind,
          envelope,
          database,
        ).pipe(
          Effect.flatMap((validated) =>
            admitReceived(kind, validated, database).pipe(
              Effect.flatMap((placement) =>
                Option.isNone(placement)
                  ? Effect.void
                  : kind
                      .admitted({ entry: validated, database })
                      .pipe(
                        Effect.andThen(
                          fold(
                            kind,
                            validated,
                            placement.value,
                            database,
                            localComputerId,
                          ),
                        ),
                      ),
              ),
            ),
          ),
          Effect.as(true),
          Effect.catchTag("JournalRefusal", (refusal) =>
            Effect.sync(() => {
              if (refusal.code === "awaits_record")
                awaiting.add(hold.heldFactId)
              return false
            }),
          ),
        )
        if (!interpreted) return
        yield* database.db
          .delete(outerJournalHolds)
          .where(eq(outerJournalHolds.heldFactId, hold.heldFactId))
          .run()
          .pipe(
            Effect.mapError(
              journalPersistence("A read Journal hold could not be released."),
            ),
          )
        awaiting.delete(hold.heldFactId)
      }),
      database,
    )

  const rebuild: JournalRegistry["rebuild"] = (database, localComputerId) =>
    Effect.gen(function* () {
      for (const kind of kinds) yield* kind.resetFold(database)
      if (groups.length === 0) return
      const rows = yield* database.db
        .select({
          envelopeJson: outerFleetFacts.envelopeJson,
          recordFamily: outerFleetFacts.recordFamily,
          recordSchemaVersion: outerFleetFacts.recordSchemaVersion,
        })
        .from(outerFleetFacts)
        .where(inArray(outerFleetFacts.recordFamily, groups))
        .orderBy(sql`rowid`)
        .all()
        .pipe(
          Effect.mapError(
            journalPersistence("Journal entries are unreadable."),
          ),
        )
      const streams = new Map<
        string,
        { readonly scope: FleetFactScope; readonly subject: string }
      >()
      const waiting: Array<{
        readonly kind: JournalKind
        readonly entry: JournalEntry
        readonly envelope: FleetFactEnvelope
      }> = []
      for (const row of rows) {
        const kind = find(row.recordFamily, row.recordSchemaVersion)
        if (kind === undefined) continue
        const envelope = yield* storedEnvelope(row.envelopeJson)
        if (isSeatedKind(kind)) {
          streams.set(
            canonicalJson({
              scope: envelope.payload.scope,
              subject: envelope.payload.recordRef,
            }),
            {
              scope: envelope.payload.scope,
              subject: envelope.payload.recordRef,
            },
          )
          continue
        }
        const entry = yield* resolveJournalEntry(envelope, database)
        yield* fold(kind, entry, null, database, localComputerId).pipe(
          Effect.catchIf(awaitsRecord, () =>
            Effect.sync(() => waiting.push({ kind, entry, envelope })),
          ),
        )
      }
      for (const stream of streams.values())
        yield* refoldSeatedStream(
          stream.scope,
          stream.subject,
          database,
          localComputerId,
        )
      const heldAt = new Date(yield* Clock.currentTimeMillis).toISOString()
      for (const { kind, entry, envelope } of waiting)
        yield* fold(kind, entry, null, database, localComputerId).pipe(
          Effect.catchIf(awaitsRecord, () =>
            holdUntilRecorded(envelope, heldAt, database),
          ),
        )
    })

  return {
    kinds,
    groups,
    find,
    factContributions,
    heldFamilies,
    validate,
    admitLocal,
    resumeHeld,
    rebuild,
  }
}
