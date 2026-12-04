import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
  FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
  FleetSeatEnvelopeSchema,
  fleetSeatBirths,
  fleetSeatBuiltOn,
  fleetSeatStandingBirth,
  fleetSeatTenures,
} from "@outer/gate/contracts/fleet-seat"
import {
  decodeFleetFactEnvelope,
  type FleetFactEnvelope,
  type FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import { and, eq, inArray, type SQL } from "drizzle-orm"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Option, Schema } from "effect"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { seatPairingOrder } from "#outer/fleet/seat-pairing-order"
import { ContextLawTaskSeatBirthAdmissionSchema } from "#outer/roots/task-seat-birth-admission"

const decodeSeat = Schema.decodeUnknownOption(FleetSeatEnvelopeSchema)
const decodeContextAdmission = Schema.decodeUnknownOption(
  ContextLawTaskSeatBirthAdmissionSchema,
)

function inlineValue(fact: FleetFactEnvelope) {
  const payload = fact.payload.payload
  return payload.kind === "inline" ? payload.value : undefined
}

function storedFacts(
  database: SqliteGatewayDatabaseService,
  where: SQL | undefined,
) {
  return database.db
    .select({ envelopeJson: outerFleetFacts.envelopeJson })
    .from(outerFleetFacts)
    .where(where)
    .all()
    .pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) =>
          Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
            row.envelopeJson,
          ).pipe(Effect.flatMap(decodeFleetFactEnvelope)),
        ),
      ),
    )
}

function rootOfBirth(
  database: SqliteGatewayDatabaseService,
  taskFactId: string,
) {
  return storedFacts(
    database,
    and(
      eq(outerFleetFacts.factId, taskFactId),
      eq(outerFleetFacts.recordFamily, "task"),
    ),
  ).pipe(
    Effect.map((facts) => {
      const value = facts[0] === undefined ? undefined : inlineValue(facts[0])
      const admission = decodeContextAdmission(value)
      return Option.isSome(admission)
        ? admission.value.space.provisionWitness.declaration.rootId
        : undefined
    }),
  )
}

function spaceHeadOf(
  database: SqliteGatewayDatabaseService,
  scope: FleetFactScope,
) {
  if (scope.kind !== "space") return Effect.succeed(undefined)
  return database.db
    .select({ folderId: outerSpaceFolders.folderId })
    .from(outerSpaceFolders)
    .where(
      and(
        eq(outerSpaceFolders.spaceId, scope.space.spaceId),
        eq(outerSpaceFolders.role, "space_folder"),
        eq(outerSpaceFolders.status, "active"),
      ),
    )
    .all()
    .pipe(
      Effect.map((rows) => (rows.length === 1 ? rows[0]?.folderId : undefined)),
    )
}

const forkedBirths = new Set<string>()
const forkedUnderSeat = new Map<string, Set<string>>()

export function seatBirthsForked(objectId: string) {
  return forkedBirths.has(objectId)
}

export function forkedSeatsUnder(objectId: string): ReadonlyArray<string> {
  return [...(forkedUnderSeat.get(objectId) ?? [])]
}

const BIRTH_COUNTS_KEPT = 16_384
const birthsCounted = new Set<string>()

function countedKey(scope: FleetFactScope, objectId: string) {
  return `${canonicalJson(scope)}\u0000${objectId}`
}

export function seatBornOnce(scope: FleetFactScope, objectId: string) {
  if (forkedBirths.has(objectId)) return
  const key = countedKey(scope, objectId)
  birthsCounted.delete(key)
  birthsCounted.add(key)
  if (birthsCounted.size > BIRTH_COUNTS_KEPT) {
    const oldest = birthsCounted.values().next()
    if (oldest.done !== true) birthsCounted.delete(oldest.value)
  }
}

export function seatBirthsForkedIn(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly scope: FleetFactScope
    readonly scopeIdentityId: string
    readonly objectId: string
  },
) {
  return Effect.gen(function* () {
    if (forkedBirths.has(input.objectId)) return true
    if (birthsCounted.has(countedKey(input.scope, input.objectId))) return false
    const births = yield* database.db
      .select({ factId: outerFleetFacts.factId })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, input.scope.kind),
          eq(outerFleetFacts.scopeIdentityId, input.scopeIdentityId),
          eq(outerFleetFacts.recordFamily, "seat"),
          eq(outerFleetFacts.recordRef, input.objectId),
          eq(
            outerFleetFacts.recordSchemaVersion,
            FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
          ),
        ),
      )
      .limit(2)
      .all()
    if (births.length > 1) {
      forkedBirths.add(input.objectId)
      return true
    }
    if (births.length === 1) seatBornOnce(input.scope, input.objectId)
    return false
  })
}

function standingSeatBirth(
  database: SqliteGatewayDatabaseService,
  seatFacts: ReadonlyArray<FleetFactEnvelope>,
) {
  return Effect.gen(function* () {
    const births = fleetSeatBirths(seatFacts).flatMap((fact) => {
      const seat = decodeSeat(inlineValue(fact))
      return Option.isSome(seat) ? [{ fact, seat: seat.value }] : []
    })
    const first = births[0]
    if (first !== undefined && births.length === 1)
      seatBornOnce(first.fact.payload.scope, first.seat.object.objectId)
    if (births.length < 2 || first === undefined) return undefined
    forkedBirths.add(first.seat.object.objectId)
    const roots = new Set<string | undefined>()
    for (const { seat } of births)
      roots.add(yield* rootOfBirth(database, seat.predecessorFact.factId))
    const [rootId] = roots
    const scope = first.fact.payload.scope
    const decidedBy =
      roots.size === 1 &&
      rootId !== undefined &&
      rootId !== first.seat.object.objectId
        ? rootId
        : yield* spaceHeadOf(database, scope)
    if (decidedBy === undefined) return undefined
    const under = forkedUnderSeat.get(decidedBy) ?? new Set<string>()
    under.add(first.seat.object.objectId)
    forkedUnderSeat.set(decidedBy, under)
    const rootFacts = (yield* storedFacts(
      database,
      and(
        eq(outerFleetFacts.recordFamily, "seat"),
        eq(outerFleetFacts.recordRef, decidedBy),
        inArray(outerFleetFacts.recordSchemaVersion, [
          FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
          FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
          FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
        ]),
      ),
    )).filter(
      (fact) => canonicalJson(fact.payload.scope) === canonicalJson(scope),
    )
    return fleetSeatStandingBirth({
      births: births.map(({ fact, seat }) => ({
        factId: fact.factId,
        holder: seat.holderComputer.computerId,
        authoredAt: fact.payload.authoredAt,
      })),
      rootTenures: fleetSeatTenures(
        rootFacts,
        yield* seatPairingOrder(database, rootFacts),
      ),
    })
  }).pipe(Effect.orElseSucceed(() => undefined))
}

export function seatWalkInputs(
  database: SqliteGatewayDatabaseService,
  seatFacts: ReadonlyArray<FleetFactEnvelope>,
) {
  return Effect.gen(function* () {
    return {
      pairingOrder: yield* seatPairingOrder(database, seatFacts),
      standingBirth: yield* standingSeatBirth(database, seatFacts),
    }
  })
}

export function standingSeatBirthLaw(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly scopeKind: FleetFactScope["kind"]
    readonly scopeIdentityId: string
    readonly recordRef: string
  },
) {
  return Effect.gen(function* () {
    const rows = yield* database.db
      .select({
        factId: outerFleetFacts.factId,
        lawFrontierDigest: outerFleetFacts.lawFrontierDigest,
        envelopeJson: outerFleetFacts.envelopeJson,
      })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, input.scopeKind),
          eq(outerFleetFacts.scopeIdentityId, input.scopeIdentityId),
          eq(outerFleetFacts.recordFamily, "seat"),
          eq(outerFleetFacts.recordRef, input.recordRef),
          inArray(outerFleetFacts.recordSchemaVersion, [
            FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
            FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
            FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
          ]),
        ),
      )
      .all()
    const envelopes = yield* Effect.forEach(rows, (row) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
        row.envelopeJson,
      ).pipe(Effect.flatMap(decodeFleetFactEnvelope)),
    )
    const standing = yield* standingSeatBirth(database, envelopes)
    return Option.fromNullishOr(
      rows.find((row) => row.factId === standing)?.lawFrontierDigest,
    )
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()))
}

export function underStandingBirth(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly scope: FleetFactScope
    readonly objectId: string
    readonly seatFactId: string
  },
) {
  return Effect.gen(function* () {
    if (!seatBirthsForked(input.objectId)) return false
    const seatFacts = (yield* storedFacts(
      database,
      and(
        eq(outerFleetFacts.recordFamily, "seat"),
        eq(outerFleetFacts.recordRef, input.objectId),
      ),
    )).filter(
      (fact) =>
        canonicalJson(fact.payload.scope) === canonicalJson(input.scope),
    )
    const standing = yield* standingSeatBirth(database, seatFacts)
    return (
      standing !== undefined &&
      fleetSeatBuiltOn(seatFacts, new Set([standing])).has(input.seatFactId)
    )
  }).pipe(Effect.orElseSucceed(() => false))
}
