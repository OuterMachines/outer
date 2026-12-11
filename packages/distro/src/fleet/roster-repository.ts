import type { ContextIdentityRef } from "@outer/gate"
import {
  FleetEd25519Verifier,
  type FleetEd25519VerifierRuntime,
} from "@outer/gate/contracts/fleet-fact"
import {
  FLEET_ROSTER_ACCEPTANCE_STATE_SCHEMA_VERSION,
  type FleetRosterAcceptanceState,
  type SignedFleetRoster,
  decodeSignedFleetRoster,
  fleetRosterRevocationDigest,
} from "@outer/gate/contracts/fleet-roster"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { eq, lte } from "drizzle-orm"
import { Data, Effect, Context as EffectContext, Layer } from "effect"
import { outerVerifiedFleetRosters } from "#outer/database/fleet-roster-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"

const FLEET_ROSTER_STALE_RETENTION_MS = 60 * 60 * 1_000

export type VerifiedFleetRosterCacheRecord = {
  readonly roster: SignedFleetRoster
  readonly acceptanceState: FleetRosterAcceptanceState
  readonly frontierSourceComputerId: string
  readonly sourceFingerprint: string | null
  readonly verifiedAt: string
  readonly retainUntil: string
}

export class FleetRosterRepositoryError extends Data.TaggedError(
  "FleetRosterRepositoryError",
)<{
  readonly message: string
  readonly contextIdentityId?: string
  readonly cause?: unknown
}> {}

export type FleetRosterRepositoryApi = {
  readonly get: (
    context: ContextIdentityRef,
  ) => Effect.Effect<
    VerifiedFleetRosterCacheRecord | null,
    FleetRosterRepositoryError
  >
  readonly prune: (
    now: string,
  ) => Effect.Effect<number, FleetRosterRepositoryError>
}

export class FleetRosterRepository extends EffectContext.Service<
  FleetRosterRepository,
  FleetRosterRepositoryApi
>()("@outer/distro/FleetRosterRepository") {}

function repositoryError(input: {
  readonly message: string
  readonly contextIdentityId?: string
  readonly cause?: unknown
}) {
  return new FleetRosterRepositoryError(input)
}

function decodeRow(
  row: typeof outerVerifiedFleetRosters.$inferSelect,
  crypto: FleetEd25519VerifierRuntime,
): Effect.Effect<VerifiedFleetRosterCacheRecord, FleetRosterRepositoryError> {
  return Effect.gen(function* () {
    const encodedRoster = yield* Effect.try(() => JSON.parse(row.rosterJson))
    const roster = yield* decodeSignedFleetRoster(encodedRoster)
    if (
      roster.payload.context.contextIdentityId !== row.contextIdentityId ||
      roster.payload.revision !== row.rosterRevision ||
      roster.payloadDigest !== row.payloadDigest ||
      roster.payload.revocationRevision !== row.revocationRevision ||
      roster.payload.membershipFrontier.frontierId !==
        row.membershipFrontierId ||
      roster.payload.membershipFrontier.admittedSetDigest !==
        row.membershipAdmittedSetDigest ||
      roster.payload.membershipFrontier.sourceComputer.computerId !==
        row.frontierSourceComputerId ||
      roster.payload.expiresAt !== row.expiresAt
    ) {
      return yield* Effect.fail(
        new Error("Stored roster columns do not match the signed payload."),
      )
    }
    return {
      roster,
      acceptanceState: {
        schemaVersion: FLEET_ROSTER_ACCEPTANCE_STATE_SCHEMA_VERSION,
        context: {
          kind: "context_identity",
          contextIdentityId: roster.payload.context.contextIdentityId,
        },
        rosterRevision: row.rosterRevision,
        payloadDigest: row.payloadDigest,
        revocationRevision: row.revocationRevision,
        revocationDigest: yield* fleetRosterRevocationDigest(
          roster.payload.revocations,
        ).pipe(Effect.provideService(FleetEd25519Verifier, crypto)),
        membershipFrontierId: row.membershipFrontierId,
        membershipAdmittedSetDigest: row.membershipAdmittedSetDigest,
      },
      frontierSourceComputerId: row.frontierSourceComputerId,
      sourceFingerprint: row.sourceFingerprint,
      verifiedAt: row.verifiedAt,
      retainUntil: row.retainUntil,
    } satisfies VerifiedFleetRosterCacheRecord
  }).pipe(
    Effect.mapError((cause) =>
      repositoryError({
        message:
          "The verified fleet-roster cache row is not an exact current contract.",
        contextIdentityId: row.contextIdentityId,
        cause,
      }),
    ),
  )
}

export function foldIssuedFleetRoster(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly roster: SignedFleetRoster
    readonly sourceFingerprint: string
    readonly issuedEntryAt: string
  },
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const roster = input.roster
      const contextIdentityId = roster.payload.context.contextIdentityId
      const current = yield* database.db
        .select({
          rosterRevision: outerVerifiedFleetRosters.rosterRevision,
          revocationRevision: outerVerifiedFleetRosters.revocationRevision,
          payloadDigest: outerVerifiedFleetRosters.payloadDigest,
        })
        .from(outerVerifiedFleetRosters)
        .where(
          eq(outerVerifiedFleetRosters.contextIdentityId, contextIdentityId),
        )
        .get()
      if (
        current !== undefined &&
        (current.revocationRevision > roster.payload.revocationRevision ||
          current.rosterRevision > roster.payload.revision ||
          (current.rosterRevision === roster.payload.revision &&
            current.revocationRevision === roster.payload.revocationRevision &&
            compareCanonicalText(current.payloadDigest, roster.payloadDigest) >=
              0))
      )
        return
      const row = {
        rosterRevision: roster.payload.revision,
        payloadDigest: roster.payloadDigest,
        revocationRevision: roster.payload.revocationRevision,
        membershipFrontierId: roster.payload.membershipFrontier.frontierId,
        membershipAdmittedSetDigest:
          roster.payload.membershipFrontier.admittedSetDigest,
        frontierSourceComputerId:
          roster.payload.membershipFrontier.sourceComputer.computerId,
        sourceFingerprint: input.sourceFingerprint,
        rosterJson: canonicalJson(roster),
        verifiedAt: input.issuedEntryAt,
        expiresAt: roster.payload.expiresAt,
        retainUntil: new Date(
          Date.parse(roster.payload.expiresAt) +
            FLEET_ROSTER_STALE_RETENTION_MS,
        ).toISOString(),
      }
      yield* database.db
        .insert(outerVerifiedFleetRosters)
        .values({
          contextIdentityId,
          schemaVersion: "verified-fleet-roster-cache.v2",
          ...row,
        })
        .onConflictDoUpdate({
          target: outerVerifiedFleetRosters.contextIdentityId,
          set: row,
        })
        .run()
    }),
    database,
  )
}

export function resetIssuedFleetRosters(
  database: SqliteGatewayDatabaseService,
) {
  return database.db.delete(outerVerifiedFleetRosters).run()
}

function makeFleetRosterRepository(
  database: SqliteGatewayDatabaseService,
  crypto: FleetEd25519VerifierRuntime,
): FleetRosterRepositoryApi {
  const get: FleetRosterRepositoryApi["get"] = (context) =>
    database.db
      .select()
      .from(outerVerifiedFleetRosters)
      .where(
        eq(
          outerVerifiedFleetRosters.contextIdentityId,
          context.contextIdentityId,
        ),
      )
      .limit(1)
      .get()
      .pipe(
        Effect.mapError((cause) =>
          repositoryError({
            message: "The verified fleet-roster cache could not be read.",
            contextIdentityId: context.contextIdentityId,
            cause,
          }),
        ),
        Effect.flatMap((row) =>
          row ? decodeRow(row, crypto) : Effect.succeed(null),
        ),
      )

  return FleetRosterRepository.of({
    get,
    prune: (now) =>
      database.db
        .delete(outerVerifiedFleetRosters)
        .where(lte(outerVerifiedFleetRosters.retainUntil, now))
        .returning({
          contextIdentityId: outerVerifiedFleetRosters.contextIdentityId,
        })
        .all()
        .pipe(
          Effect.map((rows) => rows.length),
          Effect.mapError((cause) =>
            repositoryError({
              message:
                "Expired verified fleet-roster cache rows could not be pruned.",
              cause,
            }),
          ),
        ),
  })
}

export const fleetRosterRepositoryLayer = Layer.effect(
  FleetRosterRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const crypto = yield* FleetEd25519Verifier
    return makeFleetRosterRepository(database, crypto)
  }),
)
