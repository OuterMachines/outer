import {
  type SignedComputerAddresses,
  SignedComputerAddressesSchema,
} from "@outer/gate/contracts/computer-addresses"
import { ComputerIdentitySchema } from "@outer/gate/contracts/computer-identity"
import { GatewayPointerDocument } from "@outer/gate/host"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, asc, eq, lt } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Option, Schema } from "effect"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { publishRecordsChanges } from "#outer/journal/records-admitted"
import { pairedComputerUpdate } from "#outer/fleet/peer-protocol"
import {
  outerComputerPairRequests,
  outerPairedComputers,
} from "#outer/database/identity-auth-schema"
import {
  type GatewayComputerPairRequestRecord,
  GatewayComputerPairRequestRecordSchema,
  type GatewayPairedComputer,
  GatewayPairedComputerSchema,
} from "#outer/gateway/http/types"

const decodePairRequest = Schema.decodeUnknownSync(
  GatewayComputerPairRequestRecordSchema,
)
const decodePairedComputer = Schema.decodeUnknownSync(
  GatewayPairedComputerSchema,
)
const decodeComputerJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(ComputerIdentitySchema),
)
const decodePointerJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayPointerDocument),
)
const decodeAddressesJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(SignedComputerAddressesSchema),
)

function toPairRequest(
  row: typeof outerComputerPairRequests.$inferSelect,
): GatewayComputerPairRequestRecord {
  return decodePairRequest({
    id: row.id,
    requester: {
      identity: decodeComputerJson(row.requesterComputerJson),
      computerKey: {
        keyId: row.requesterKeyId,
        publicKeyMultibase: row.requesterPublicKey,
      },
      recipientKey: row.requesterRecipientKey,
      gatewayUrl: row.requesterGatewayUrl,
    },
    machineIdHash: row.machineIdHash,
    status: row.status,
    approvedPairId: row.approvedPairId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
    resolvedAt: row.resolvedAt,
  })
}

function pairRequestRow(record: GatewayComputerPairRequestRecord) {
  return {
    id: record.id,
    requesterComputerId: record.requester.identity.computerId,
    requesterComputerJson: JSON.stringify(record.requester.identity),
    requesterKeyId: record.requester.computerKey.keyId,
    requesterPublicKey: record.requester.computerKey.publicKeyMultibase,
    requesterRecipientKey: record.requester.recipientKey,
    requesterGatewayUrl: record.requester.gatewayUrl,
    machineIdHash: record.machineIdHash,
    status: record.status,
    approvedPairId: record.approvedPairId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    expiresAt: record.expiresAt,
    resolvedAt: record.resolvedAt,
  }
}

function toPairedComputer(
  row: typeof outerPairedComputers.$inferSelect,
): GatewayPairedComputer {
  return decodePairedComputer({
    pairId: row.pairId,
    personId: row.personId,
    peer: decodeComputerJson(row.peerComputerJson),
    peerKey: { keyId: row.peerKeyId, publicKeyMultibase: row.peerPublicKey },
    peerRecipientKey: row.peerRecipientKey,
    peerGatewayUrl: row.peerGatewayUrl,
    peerPointer: row.peerPointerJson
      ? Option.getOrNull(decodePointerJson(row.peerPointerJson))
      : null,
    peerAddresses: row.peerAddressesJson
      ? Option.getOrNull(decodeAddressesJson(row.peerAddressesJson))
      : null,
    machineIdHash: row.machineIdHash,
    approval: row.approval,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    revokedAt: row.revokedAt,
  })
}

function pairedComputerRow(record: GatewayPairedComputer) {
  return {
    pairId: record.pairId,
    personId: record.personId,
    peerComputerId: record.peer.computerId,
    peerComputerJson: JSON.stringify(record.peer),
    peerKeyId: record.peerKey.keyId,
    peerPublicKey: record.peerKey.publicKeyMultibase,
    peerRecipientKey: record.peerRecipientKey,
    peerGatewayUrl: record.peerGatewayUrl,
    peerPointerJson: record.peerPointer
      ? JSON.stringify(record.peerPointer)
      : null,
    peerAddressesJson: record.peerAddresses
      ? JSON.stringify(record.peerAddresses)
      : null,
    machineIdHash: record.machineIdHash,
    approval: record.approval,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    revokedAt: record.revokedAt,
  }
}

export const pairedComputerName = (
  pairings: OuterComputerPairingRepositoryApi,
  computerId: string | null,
) =>
  pairings.listPairedComputers({}).pipe(
    Effect.map(
      (pairs) =>
        pairs.findLast((pair) => pair.peer.computerId === computerId)?.peer
          .displayName ?? "another of your computers",
    ),
    Effect.orElseSucceed(() => "another of your computers"),
  )

export const removedComputersAmong = (
  pairings: OuterComputerPairingRepositoryApi,
  computerIds: ReadonlyArray<string>,
) =>
  computerIds.length === 0
    ? Effect.succeed(new Map<string, string>())
    : pairings.listPairedComputers({}).pipe(
        Effect.map((pairs) => {
          const removed = new Map<string, string>()
          for (const computerId of new Set(computerIds)) {
            const its = pairs.filter(
              (pair) => pair.peer.computerId === computerId,
            )
            const latest = its.at(-1)
            if (
              latest !== undefined &&
              its.every((pair) => pair.status !== "active")
            )
              removed.set(computerId, latest.peer.displayName)
          }
          return removed
        }),
      )

export const pairedComputerWait = (
  pairings: OuterComputerPairingRepositoryApi,
  database: SqliteGatewayDatabaseService,
  computerId: string | null,
) =>
  pairedComputerName(pairings, computerId).pipe(
    Effect.map((computer) => ({
      computer,
      update:
        computerId === null
          ? undefined
          : pairedComputerUpdate({
              database,
              peer: { computerId, displayName: computer },
            })?.message,
    })),
  )

export type OuterComputerPairingRepositoryApi = {
  readonly upsertPairRequest: (
    record: GatewayComputerPairRequestRecord,
  ) => Effect.Effect<GatewayComputerPairRequestRecord>
  readonly getPairRequest: (
    pairId: string,
  ) => Effect.Effect<GatewayComputerPairRequestRecord | null>
  readonly deletePairRequestsExpiredBefore: (at: string) => Effect.Effect<void>
  readonly listPendingPairRequests: () => Effect.Effect<
    ReadonlyArray<GatewayComputerPairRequestRecord>
  >
  readonly upsertPairedComputer: (
    record: GatewayPairedComputer,
  ) => Effect.Effect<GatewayPairedComputer>
  readonly getPairedComputerByPairId: (
    pairId: string,
  ) => Effect.Effect<GatewayPairedComputer | null>
  readonly getPairedComputerByPeer: (input: {
    readonly personId: string
    readonly peerComputerId: string
  }) => Effect.Effect<GatewayPairedComputer | null>
  readonly listPairedComputers: (input: {
    readonly personId?: string
  }) => Effect.Effect<ReadonlyArray<GatewayPairedComputer>>
  readonly listActivePairedComputers: (input?: {
    readonly personId?: string
  }) => Effect.Effect<ReadonlyArray<GatewayPairedComputer>>
  readonly updatePairedComputerPointer: (input: {
    readonly personId: string
    readonly peerComputerId: string
    readonly pointer: GatewayPointerDocument
    readonly updatedAt: string
  }) => Effect.Effect<GatewayPairedComputer | null>
  readonly updatePairedComputerAddresses: (input: {
    readonly pairId: string
    readonly addresses: SignedComputerAddresses
    readonly updatedAt: string
  }) => Effect.Effect<GatewayPairedComputer | null>
}

export class OuterComputerPairingRepository extends EffectContext.Service<
  OuterComputerPairingRepository,
  OuterComputerPairingRepositoryApi
>()("@outer/distro/OuterComputerPairingRepository") {}

const activePairings = tableReadFamily<ReadonlyArray<GatewayPairedComputer>>()
const pairingsById = tableReadFamily<GatewayPairedComputer | null>()

export const outerComputerPairingRepositoryLayer = Layer.effect(
  OuterComputerPairingRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const { db } = database
    const activeForPeer = (input: {
      readonly personId: string
      readonly peerComputerId: string
    }) =>
      db
        .select()
        .from(outerPairedComputers)
        .where(
          and(
            eq(outerPairedComputers.peerComputerId, input.peerComputerId),
            eq(outerPairedComputers.personId, input.personId),
            eq(outerPairedComputers.status, "active"),
          ),
        )
        .limit(1)
        .get()
    return OuterComputerPairingRepository.of({
      upsertPairRequest: (record) =>
        Effect.gen(function* () {
          const decoded = decodePairRequest(record)
          const row = pairRequestRow(decoded)
          yield* db
            .insert(outerComputerPairRequests)
            .values(row)
            .onConflictDoUpdate({
              target: outerComputerPairRequests.id,
              set: row,
            })
            .run()
          return decoded
        }).pipe(Effect.orDie),
      getPairRequest: (pairId) =>
        db
          .select()
          .from(outerComputerPairRequests)
          .where(eq(outerComputerPairRequests.id, pairId))
          .limit(1)
          .get()
          .pipe(
            Effect.map((row) => (row ? toPairRequest(row) : null)),
            Effect.orDie,
          ),
      deletePairRequestsExpiredBefore: (at) =>
        db
          .delete(outerComputerPairRequests)
          .where(lt(outerComputerPairRequests.expiresAt, at))
          .run()
          .pipe(Effect.asVoid, Effect.orDie),
      listPendingPairRequests: () =>
        db
          .select()
          .from(outerComputerPairRequests)
          .where(eq(outerComputerPairRequests.status, "pending"))
          .orderBy(asc(outerComputerPairRequests.createdAt))
          .all()
          .pipe(
            Effect.map((rows) => rows.map(toPairRequest)),
            Effect.orDie,
          ),
      upsertPairedComputer: (record) =>
        Effect.gen(function* () {
          const decoded = decodePairedComputer({
            ...record,
            personId: record.personId,
          })
          const row = pairedComputerRow(decoded)
          yield* db
            .insert(outerPairedComputers)
            .values(row)
            .onConflictDoUpdate({
              target: outerPairedComputers.pairId,
              set: row,
            })
            .run()
          yield* publishRecordsChanges(database, [{ scope: "computers" }])
          return decoded
        }).pipe(Effect.orDie),
      getPairedComputerByPairId: (pairId) =>
        pairingsById(database)
          .read(
            pairId,
            "",
            db
              .select()
              .from(outerPairedComputers)
              .where(eq(outerPairedComputers.pairId, pairId))
              .limit(1)
              .get()
              .pipe(Effect.map((row) => (row ? toPairedComputer(row) : null))),
          )
          .pipe(Effect.orDie),
      getPairedComputerByPeer: (input) =>
        activeForPeer(input).pipe(
          Effect.map((row) => (row ? toPairedComputer(row) : null)),
          Effect.orDie,
        ),
      listPairedComputers: (input) =>
        db
          .select()
          .from(outerPairedComputers)
          .where(
            input.personId === undefined
              ? undefined
              : eq(outerPairedComputers.personId, input.personId),
          )
          .orderBy(asc(outerPairedComputers.createdAt))
          .all()
          .pipe(
            Effect.map((rows) => rows.map(toPairedComputer)),
            Effect.orDie,
          ),
      listActivePairedComputers: (input) =>
        activePairings(database)
          .read(
            input?.personId ?? "",
            "",
            db
              .select()
              .from(outerPairedComputers)
              .where(
                input?.personId
                  ? and(
                      eq(outerPairedComputers.status, "active"),
                      eq(outerPairedComputers.personId, input.personId),
                    )
                  : eq(outerPairedComputers.status, "active"),
              )
              .orderBy(
                asc(outerPairedComputers.personId),
                asc(outerPairedComputers.peerComputerId),
              )
              .all()
              .pipe(Effect.map((rows) => rows.map(toPairedComputer))),
          )
          .pipe(Effect.orDie),
      updatePairedComputerPointer: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const row = yield* activeForPeer(input)
            if (!row) return null
            const prior = toPairedComputer(row)
            if (
              prior.peerPointer !== null &&
              prior.peerPointer !== undefined &&
              prior.peerPointer.epoch > input.pointer.epoch
            )
              return prior
            const updated = decodePairedComputer({
              ...prior,
              peerPointer: input.pointer,
              updatedAt: input.updatedAt,
            })
            yield* db
              .update(outerPairedComputers)
              .set({
                peerPointerJson: JSON.stringify(input.pointer),
                updatedAt: updated.updatedAt,
              })
              .where(eq(outerPairedComputers.pairId, updated.pairId))
              .run()
            yield* publishRecordsChanges(database, [{ scope: "computers" }])
            return updated
          }),
          database,
        ).pipe(Effect.orDie),
      updatePairedComputerAddresses: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const row = yield* db
              .select()
              .from(outerPairedComputers)
              .where(
                and(
                  eq(outerPairedComputers.pairId, input.pairId),
                  eq(outerPairedComputers.status, "active"),
                ),
              )
              .limit(1)
              .get()
            if (!row) return null
            const prior = toPairedComputer(row)
            const held = prior.peerAddresses?.payload
            const incoming = input.addresses.payload
            if (
              held !== undefined &&
              (held.generation > incoming.generation ||
                (held.generation === incoming.generation &&
                  held.issuedAt > incoming.issuedAt))
            )
              return prior
            const updated = decodePairedComputer({
              ...prior,
              peerAddresses: input.addresses,
              updatedAt: input.updatedAt,
            })
            yield* db
              .update(outerPairedComputers)
              .set({
                peerAddressesJson: JSON.stringify(input.addresses),
                updatedAt: updated.updatedAt,
              })
              .where(eq(outerPairedComputers.pairId, updated.pairId))
              .run()
            yield* publishRecordsChanges(database, [{ scope: "computers" }])
            return updated
          }),
          database,
        ).pipe(Effect.orDie),
    })
  }),
)
