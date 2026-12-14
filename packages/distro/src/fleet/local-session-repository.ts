import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  decodeSignedFleetComputerLocalSession,
  decodeSignedManagedWorkloadSession,
  type SignedFleetComputerLocalSession,
  type SignedManagedWorkloadSession,
} from "@outer/gate/contracts/fleet-authority"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm"
import { Data, Effect, Context as EffectContext, Layer } from "effect"
import {
  outerFleetDeviceProofNonces,
  outerFleetLocalSessions,
  outerFleetLocalSessionSlots,
  outerFleetLocalSocketTickets,
} from "#outer/database/fleet-local-session-schema"

export type FleetLocalSessionPrincipalKind = "fleet_device" | "managed_workload"
export type FleetLocalSessionTransportClass = "http" | "socket"
export type FleetLocalSignedSession =
  | SignedFleetComputerLocalSession
  | SignedManagedWorkloadSession

export type FleetLocalSessionRecord = {
  readonly sessionId: string
  readonly slotKey: string
  readonly tokenDigest: string
  readonly principalKind: FleetLocalSessionPrincipalKind
  readonly transportClass: FleetLocalSessionTransportClass
  readonly issuerComputerId: string
  readonly appId: string
  readonly appConnectionId: string
  readonly sourceGeneration: number
  readonly sessionGeneration: number
  readonly signedSession: FleetLocalSignedSession
  readonly bootId: string
  readonly status: "active" | "disposed"
  readonly issuedAt: string
  readonly expiresAt: string
  readonly updatedAt: string
  readonly disposedAt: string | null
}

export class FleetLocalSessionRepositoryError extends Data.TaggedError(
  "FleetLocalSessionRepositoryError",
)<{
  readonly operation: string
  readonly cause: unknown
}> {}

type FleetLocalSessionReservation =
  | { readonly kind: "reserved"; readonly generation: number }
  | { readonly kind: "replayed" }
  | { readonly kind: "grant_generation_downgrade" }

type FleetLocalSessionRepositoryApi = {
  readonly reserveDeviceAdmission: (input: {
    readonly nonceDigest: string
    readonly contextIdentityId: string
    readonly grantId: string
    readonly grantGeneration: number
    readonly deviceId: string
    readonly deviceKeyId: string
    readonly entryComputerId: string
    readonly proofId: string
    readonly proofIssuedAt: string
    readonly proofExpiresAt: string
    readonly consumedAt: string
    readonly slotKey: string
  }) => Effect.Effect<
    FleetLocalSessionReservation,
    FleetLocalSessionRepositoryError
  >
  readonly maxSourceGeneration: (input: {
    readonly slotKeys: ReadonlyArray<string>
  }) => Effect.Effect<number, FleetLocalSessionRepositoryError>
  readonly reserveManagedAdmission: (input: {
    readonly slotKey: string
    readonly reservedAt: string
    readonly sourceGeneration?: number
  }) => Effect.Effect<number, FleetLocalSessionRepositoryError>
  readonly storeReservedSession: (
    record: FleetLocalSessionRecord,
  ) => Effect.Effect<boolean, FleetLocalSessionRepositoryError>
  readonly getByTokenDigest: (
    tokenDigest: string,
  ) => Effect.Effect<
    FleetLocalSessionRecord | null,
    FleetLocalSessionRepositoryError
  >
  readonly issueSocketTicket: (input: {
    readonly ticketDigest: string
    readonly sessionId: string
    readonly issuerComputerId: string
    readonly bootId: string
    readonly issuedAt: string
    readonly expiresAt: string
  }) => Effect.Effect<boolean, FleetLocalSessionRepositoryError>
  readonly consumeSocketTicket: (input: {
    readonly ticketDigest: string
    readonly issuerComputerId: string
    readonly bootId: string
    readonly consumedAt: string
  }) => Effect.Effect<
    FleetLocalSessionRecord | null,
    FleetLocalSessionRepositoryError
  >
  readonly disposeSession: (input: {
    readonly sessionId: string
    readonly disposedAt: string
  }) => Effect.Effect<boolean, FleetLocalSessionRepositoryError>
  readonly disposeConnection: (input: {
    readonly appConnectionId: string
    readonly disposedAt: string
  }) => Effect.Effect<number, FleetLocalSessionRepositoryError>
  readonly disposeOtherBoots: (input: {
    readonly bootId: string
    readonly disposedAt: string
  }) => Effect.Effect<number, FleetLocalSessionRepositoryError>
  readonly disposeBoot: (input: {
    readonly bootId: string
    readonly disposedAt: string
  }) => Effect.Effect<number, FleetLocalSessionRepositoryError>
  readonly pruneExpired: (input: {
    readonly now: string
    readonly currentBootId?: string
  }) => Effect.Effect<
    {
      readonly sessions: number
      readonly nonces: number
      readonly socketTickets: number
    },
    FleetLocalSessionRepositoryError
  >
}

export class FleetLocalSessionRepository extends EffectContext.Service<
  FleetLocalSessionRepository,
  FleetLocalSessionRepositoryApi
>()("@outer/distro/FleetLocalSessionRepository") {}

function repositoryError(operation: string, cause: unknown) {
  return new FleetLocalSessionRepositoryError({ operation, cause })
}

function decodeRecord(
  row: typeof outerFleetLocalSessions.$inferSelect,
): FleetLocalSessionRecord {
  const wire: unknown = JSON.parse(row.signedSessionJson)
  const signedSession =
    row.principalKind === "fleet_device"
      ? decodeSignedFleetComputerLocalSession(wire)
      : decodeSignedManagedWorkloadSession(wire)
  if (
    row.principalKind !== "fleet_device" &&
    row.principalKind !== "managed_workload"
  ) {
    throw new Error("Stored fleet local session has an invalid principal kind.")
  }
  if (row.transportClass !== "http" && row.transportClass !== "socket") {
    throw new Error(
      "Stored fleet local session has an invalid transport class.",
    )
  }
  if (row.status !== "active" && row.status !== "disposed") {
    throw new Error("Stored fleet local session has an invalid status.")
  }
  return {
    sessionId: row.sessionId,
    slotKey: row.slotKey,
    tokenDigest: row.tokenDigest,
    principalKind: row.principalKind,
    transportClass: row.transportClass,
    issuerComputerId: row.issuerComputerId,
    appId: row.appId,
    appConnectionId: row.appConnectionId,
    sourceGeneration: row.sourceGeneration,
    sessionGeneration: row.sessionGeneration,
    signedSession,
    bootId: row.bootId,
    status: row.status,
    issuedAt: row.issuedAt,
    expiresAt: row.expiresAt,
    updatedAt: row.updatedAt,
    disposedAt: row.disposedAt,
  }
}

function boundary<A, E>(operation: string, effect: Effect.Effect<A, E>) {
  return effect.pipe(
    Effect.mapError((cause) => repositoryError(operation, cause)),
    Effect.catchDefect((cause) =>
      Effect.fail(repositoryError(operation, cause)),
    ),
  )
}

function makeFleetLocalSessionRepository(
  database: SqliteGatewayDatabaseService,
): FleetLocalSessionRepositoryApi {
  const db = database.db

  const reserveSlot = (input: {
    readonly slotKey: string
    readonly reservedAt: string
    readonly sourceGeneration?: number
  }) =>
    Effect.gen(function* () {
      const current = yield* db
        .select()
        .from(outerFleetLocalSessionSlots)
        .where(eq(outerFleetLocalSessionSlots.slotKey, input.slotKey))
        .limit(1)
        .get()
      const generation = (current?.generation ?? 0) + 1
      const sourceGeneration = Math.max(
        current?.sourceGeneration ?? 0,
        input.sourceGeneration ?? 0,
      )
      yield* db
        .insert(outerFleetLocalSessionSlots)
        .values({
          slotKey: input.slotKey,
          generation,
          sourceGeneration,
          updatedAt: input.reservedAt,
        })
        .onConflictDoUpdate({
          target: outerFleetLocalSessionSlots.slotKey,
          set: { generation, sourceGeneration, updatedAt: input.reservedAt },
        })
        .run()
      return generation
    })

  const highestSourceGeneration = (slotKeys: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (slotKeys.length === 0) return 0
      const slot = yield* db
        .select({
          sourceGeneration: outerFleetLocalSessionSlots.sourceGeneration,
        })
        .from(outerFleetLocalSessionSlots)
        .where(inArray(outerFleetLocalSessionSlots.slotKey, slotKeys))
        .orderBy(desc(outerFleetLocalSessionSlots.sourceGeneration))
        .limit(1)
        .get()
      const retained = yield* db
        .select({
          sourceGeneration: outerFleetLocalSessions.sourceGeneration,
        })
        .from(outerFleetLocalSessions)
        .where(inArray(outerFleetLocalSessions.slotKey, slotKeys))
        .orderBy(desc(outerFleetLocalSessions.sourceGeneration))
        .limit(1)
        .get()
      return Math.max(
        slot?.sourceGeneration ?? 0,
        retained?.sourceGeneration ?? 0,
      )
    })

  return FleetLocalSessionRepository.of({
    maxSourceGeneration: (input) =>
      boundary(
        "read max source generation",
        highestSourceGeneration(input.slotKeys),
      ),
    reserveDeviceAdmission: (input) =>
      boundary(
        "reserve device admission",
        withSqliteTransaction(
          Effect.gen(function* () {
            const slotKeys = input.slotKey.endsWith(":http")
              ? [input.slotKey, `${input.slotKey.slice(0, -5)}:socket`]
              : input.slotKey.endsWith(":socket")
                ? [input.slotKey, `${input.slotKey.slice(0, -7)}:http`]
                : [input.slotKey]
            const minimumSourceGeneration =
              yield* highestSourceGeneration(slotKeys)
            if (input.grantGeneration < minimumSourceGeneration)
              return { kind: "grant_generation_downgrade" as const }
            const inserted = yield* db
              .insert(outerFleetDeviceProofNonces)
              .values({
                nonceDigest: input.nonceDigest,
                contextIdentityId: input.contextIdentityId,
                grantId: input.grantId,
                grantGeneration: input.grantGeneration,
                deviceId: input.deviceId,
                deviceKeyId: input.deviceKeyId,
                entryComputerId: input.entryComputerId,
                proofId: input.proofId,
                issuedAt: input.proofIssuedAt,
                expiresAt: input.proofExpiresAt,
                consumedAt: input.consumedAt,
              })
              .onConflictDoNothing()
              .returning({
                nonceDigest: outerFleetDeviceProofNonces.nonceDigest,
              })
              .all()
            if (inserted.length !== 1) return { kind: "replayed" as const }
            return {
              kind: "reserved" as const,
              generation: yield* reserveSlot({
                slotKey: input.slotKey,
                reservedAt: input.consumedAt,
                sourceGeneration: input.grantGeneration,
              }),
            }
          }),
          database,
        ),
      ),
    reserveManagedAdmission: (input) =>
      boundary(
        "reserve managed admission",
        withSqliteTransaction(reserveSlot(input), database),
      ),
    storeReservedSession: (record) =>
      boundary(
        "store reserved session",
        withSqliteTransaction(
          Effect.gen(function* () {
            const slot = yield* db
              .select()
              .from(outerFleetLocalSessionSlots)
              .where(eq(outerFleetLocalSessionSlots.slotKey, record.slotKey))
              .limit(1)
              .get()
            if (
              slot?.generation !== record.sessionGeneration ||
              record.sourceGeneration < slot.sourceGeneration
            )
              return false
            yield* db
              .update(outerFleetLocalSessions)
              .set({
                status: "disposed",
                disposedAt: record.issuedAt,
                updatedAt: record.issuedAt,
              })
              .where(
                and(
                  eq(outerFleetLocalSessions.slotKey, record.slotKey),
                  eq(outerFleetLocalSessions.status, "active"),
                ),
              )
              .run()
            const inserted = yield* db
              .insert(outerFleetLocalSessions)
              .values({
                sessionId: record.sessionId,
                schemaVersion: "fleet-local-session-record.v1",
                slotKey: record.slotKey,
                tokenDigest: record.tokenDigest,
                principalKind: record.principalKind,
                transportClass: record.transportClass,
                issuerComputerId: record.issuerComputerId,
                appId: record.appId,
                appConnectionId: record.appConnectionId,
                sourceGeneration: record.sourceGeneration,
                sessionGeneration: record.sessionGeneration,
                signedSessionJson: JSON.stringify(record.signedSession),
                bootId: record.bootId,
                status: "active",
                issuedAt: record.issuedAt,
                expiresAt: record.expiresAt,
                updatedAt: record.updatedAt,
                disposedAt: null,
              })
              .onConflictDoNothing()
              .returning({ sessionId: outerFleetLocalSessions.sessionId })
              .all()
            return inserted.length === 1
          }),
          database,
        ),
      ),
    getByTokenDigest: (tokenDigest) =>
      boundary(
        "resolve local session",
        db
          .select()
          .from(outerFleetLocalSessions)
          .where(eq(outerFleetLocalSessions.tokenDigest, tokenDigest))
          .limit(1)
          .get()
          .pipe(Effect.map((row) => (row ? decodeRecord(row) : null))),
      ),
    issueSocketTicket: (input) =>
      boundary(
        "issue local socket ticket",
        db
          .insert(outerFleetLocalSocketTickets)
          .values(input)
          .onConflictDoNothing()
          .returning({
            ticketDigest: outerFleetLocalSocketTickets.ticketDigest,
          })
          .all()
          .pipe(Effect.map((rows) => rows.length === 1)),
      ),
    consumeSocketTicket: (input) =>
      boundary(
        "consume local socket ticket",
        withSqliteTransaction(
          Effect.gen(function* () {
            const ticket = yield* db
              .select()
              .from(outerFleetLocalSocketTickets)
              .where(
                and(
                  eq(
                    outerFleetLocalSocketTickets.ticketDigest,
                    input.ticketDigest,
                  ),
                  isNull(outerFleetLocalSocketTickets.consumedAt),
                  isNull(outerFleetLocalSocketTickets.disposedAt),
                ),
              )
              .limit(1)
              .get()
            if (
              !ticket ||
              ticket.issuerComputerId !== input.issuerComputerId ||
              ticket.bootId !== input.bootId ||
              ticket.expiresAt <= input.consumedAt
            ) {
              return null
            }
            const session = yield* db
              .select()
              .from(outerFleetLocalSessions)
              .where(eq(outerFleetLocalSessions.sessionId, ticket.sessionId))
              .limit(1)
              .get()
            if (
              !session ||
              session.status !== "active" ||
              session.transportClass !== "socket" ||
              session.issuerComputerId !== input.issuerComputerId ||
              session.bootId !== input.bootId ||
              session.expiresAt <= input.consumedAt
            ) {
              return null
            }
            const consumed = yield* db
              .update(outerFleetLocalSocketTickets)
              .set({ consumedAt: input.consumedAt })
              .where(
                and(
                  eq(
                    outerFleetLocalSocketTickets.ticketDigest,
                    input.ticketDigest,
                  ),
                  isNull(outerFleetLocalSocketTickets.consumedAt),
                  isNull(outerFleetLocalSocketTickets.disposedAt),
                ),
              )
              .returning({
                ticketDigest: outerFleetLocalSocketTickets.ticketDigest,
              })
              .all()
            return consumed.length === 1 ? decodeRecord(session) : null
          }),
          database,
        ),
      ),
    disposeSession: (input) =>
      boundary(
        "dispose local session",
        db
          .update(outerFleetLocalSessions)
          .set({
            status: "disposed",
            disposedAt: input.disposedAt,
            updatedAt: input.disposedAt,
          })
          .where(
            and(
              eq(outerFleetLocalSessions.sessionId, input.sessionId),
              eq(outerFleetLocalSessions.status, "active"),
            ),
          )
          .returning({ sessionId: outerFleetLocalSessions.sessionId })
          .all()
          .pipe(Effect.map((rows) => rows.length === 1)),
      ),
    disposeConnection: (input) =>
      boundary(
        "dispose connection sessions",
        db
          .update(outerFleetLocalSessions)
          .set({
            status: "disposed",
            disposedAt: input.disposedAt,
            updatedAt: input.disposedAt,
          })
          .where(
            and(
              eq(
                outerFleetLocalSessions.appConnectionId,
                input.appConnectionId,
              ),
              eq(outerFleetLocalSessions.status, "active"),
            ),
          )
          .returning({ sessionId: outerFleetLocalSessions.sessionId })
          .all()
          .pipe(Effect.map((rows) => rows.length)),
      ),
    disposeOtherBoots: (input) =>
      boundary(
        "dispose stale boot sessions",
        db
          .update(outerFleetLocalSessions)
          .set({
            status: "disposed",
            disposedAt: input.disposedAt,
            updatedAt: input.disposedAt,
          })
          .where(
            and(
              ne(outerFleetLocalSessions.bootId, input.bootId),
              eq(outerFleetLocalSessions.status, "active"),
            ),
          )
          .returning({ sessionId: outerFleetLocalSessions.sessionId })
          .all()
          .pipe(Effect.map((rows) => rows.length)),
      ),
    disposeBoot: (input) =>
      boundary(
        "dispose current boot sessions",
        db
          .update(outerFleetLocalSessions)
          .set({
            status: "disposed",
            disposedAt: input.disposedAt,
            updatedAt: input.disposedAt,
          })
          .where(
            and(
              eq(outerFleetLocalSessions.bootId, input.bootId),
              eq(outerFleetLocalSessions.status, "active"),
            ),
          )
          .returning({ sessionId: outerFleetLocalSessions.sessionId })
          .all()
          .pipe(Effect.map((rows) => rows.length)),
      ),
    pruneExpired: (input) =>
      boundary(
        "prune expired local authority",
        withSqliteTransaction(
          Effect.gen(function* () {
            const sessions = yield* db
              .update(outerFleetLocalSessions)
              .set({
                status: "disposed",
                disposedAt: input.now,
                updatedAt: input.now,
              })
              .where(
                and(
                  eq(outerFleetLocalSessions.status, "active"),
                  lt(outerFleetLocalSessions.expiresAt, input.now),
                ),
              )
              .returning({ sessionId: outerFleetLocalSessions.sessionId })
              .all()
            const nowMs = Date.parse(input.now)
            const disposedCutoff = Number.isFinite(nowMs)
              ? new Date(nowMs - 5 * 60_000).toISOString()
              : input.now
            const pruneCondition =
              input.currentBootId === undefined
                ? or(
                    lt(outerFleetLocalSessions.expiresAt, input.now),
                    lt(outerFleetLocalSessions.disposedAt, disposedCutoff),
                  )
                : or(
                    lt(outerFleetLocalSessions.expiresAt, input.now),
                    lt(outerFleetLocalSessions.disposedAt, disposedCutoff),
                    ne(outerFleetLocalSessions.bootId, input.currentBootId),
                  )
            yield* db
              .delete(outerFleetLocalSessions)
              .where(
                and(
                  eq(outerFleetLocalSessions.status, "disposed"),
                  pruneCondition,
                  sql`EXISTS (SELECT 1 FROM ${outerFleetLocalSessionSlots} WHERE ${outerFleetLocalSessionSlots.slotKey} = ${outerFleetLocalSessions.slotKey} AND ${outerFleetLocalSessionSlots.sourceGeneration} >= ${outerFleetLocalSessions.sourceGeneration})`,
                ),
              )
              .run()
            const nonces = yield* db
              .delete(outerFleetDeviceProofNonces)
              .where(lt(outerFleetDeviceProofNonces.expiresAt, input.now))
              .returning({
                nonceDigest: outerFleetDeviceProofNonces.nonceDigest,
              })
              .all()
            const socketTickets = yield* db
              .delete(outerFleetLocalSocketTickets)
              .where(lt(outerFleetLocalSocketTickets.expiresAt, input.now))
              .returning({
                ticketDigest: outerFleetLocalSocketTickets.ticketDigest,
              })
              .all()
            return {
              sessions: sessions.length,
              nonces: nonces.length,
              socketTickets: socketTickets.length,
            }
          }),
          database,
        ),
      ),
  })
}

export const fleetLocalSessionRepositoryLayer = Layer.effect(
  FleetLocalSessionRepository,
  Effect.gen(function* () {
    return makeFleetLocalSessionRepository(yield* SqliteGatewayDatabase)
  }),
)
