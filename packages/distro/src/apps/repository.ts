import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  type FleetDevicePublicKey,
  type FleetPairingTrustPresentation,
  type SignedFleetAppGrant,
  type SignedFleetRoster,
  decodeFleetDevicePublicKey,
  decodeFleetPairingTrustPresentation,
  decodeSignedFleetAppGrant,
  decodeSignedFleetRoster,
  fleetDevicePublicKeysEqual,
} from "@outer/gate"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, sql } from "drizzle-orm"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Predicate,
  Schema,
} from "effect"
import {
  outerAppConnections,
  outerAppEventTypes,
  outerAppPairRequests,
} from "../database/identity-auth-schema.js"
import {
  type GatewayAppConnectionRecord,
  GatewayAppConnectionRecordSchema,
  type GatewayAppConnectionWrite,
  type GatewayAppEventTypeRecord,
  GatewayAppEventTypeRecordSchema,
  type GatewayAppPairRequestRecord,
  GatewayAppPairRequestRecordSchema,
  type GatewayAppPairRequestWrite,
} from "../gateway/http/types.js"
import { hashAuthToken } from "../users/services/auth-tokens.js"
import { outerFleetDevicePairings } from "../database/fleet-device-pairing-schema.js"
import { outerUserSpaces } from "../database/space-ownership-schema.js"

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/

export type FleetDevicePairingRecord = {
  readonly pairingId: string
  readonly appId: string
  readonly devicePublicKey: FleetDevicePublicKey
  readonly contextIdentityId: string | null
  readonly issuerComputerId: string | null
  readonly connectionId: string | null
  readonly trustPresentation: FleetPairingTrustPresentation | null
  readonly signedGrant: SignedFleetAppGrant | null
  readonly signedRoster: SignedFleetRoster | null
  readonly deliveryId: string | null
  readonly deliveryDigest: string | null
  readonly grantGeneration: number
  readonly revocationRevision: number
  readonly status: "requested" | "approved" | "revoked" | "disposed"
  readonly createdAt: string
  readonly updatedAt: string
  readonly issuedAt: string | null
  readonly expiresAt: string | null
  readonly revokedAt: string | null
  readonly disposedAt: string | null
}

const decodePairRequest = Schema.decodeUnknownEffect(
  GatewayAppPairRequestRecordSchema,
)
const decodeConnection = Schema.decodeUnknownEffect(
  GatewayAppConnectionRecordSchema,
)
const decodeEventType = Schema.decodeUnknownEffect(
  GatewayAppEventTypeRecordSchema,
)
const decodeJsonRecord = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
)
const isUnknownRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown))
const decodeJsonStringArray = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)
const FleetDevicePairingStatusSchema = Schema.Literals([
  "requested",
  "approved",
  "revoked",
  "disposed",
])
const decodeFleetDevicePairingStatus = Schema.decodeUnknownEffect(
  FleetDevicePairingStatusSchema,
)

const OUTER_APP_TABLE_NAMES = [
  "outer_app_connections",
  "outer_app_event_types",
  "outer_app_pair_requests",
] as const

export type OuterAppsRepositoryApi = {
  readonly listConnections: (input: {
    readonly personId: string
  }) => Effect.Effect<ReadonlyArray<GatewayAppConnectionRecord>>
  readonly getConnection: (input: {
    readonly personId: string
    readonly connectionId: string
  }) => Effect.Effect<GatewayAppConnectionRecord | null>
  readonly getConnectionForGateway: (
    connectionId: string,
  ) => Effect.Effect<GatewayAppConnectionRecord | null>
  readonly getActiveConnectionByToken: (
    token: string,
  ) => Effect.Effect<GatewayAppConnectionRecord | null>
  readonly upsertConnection: (
    connection: GatewayAppConnectionWrite,
  ) => Effect.Effect<GatewayAppConnectionRecord>
  readonly deleteConnection: (input: {
    readonly personId: string
    readonly connectionId: string
  }) => Effect.Effect<number>
  readonly getPairRequestForExchange: (
    pairingId: string,
  ) => Effect.Effect<GatewayAppPairRequestRecord | null>
  readonly upsertPairRequest: (
    request: GatewayAppPairRequestWrite,
  ) => Effect.Effect<GatewayAppPairRequestRecord>
  readonly getFleetDevicePairing: (
    pairingId: string,
  ) => Effect.Effect<FleetDevicePairingRecord | null>
  readonly listFleetDevicePairingsForContext: (
    contextIdentityId: string,
  ) => Effect.Effect<ReadonlyArray<FleetDevicePairingRecord>>
  readonly fleetDeviceKeyRevoked: (
    publicKeyMultibase: string,
  ) => Effect.Effect<boolean>
  readonly requestedFleetDevicePairingIds: (
    publicKeyMultibase: string,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly createFleetDevicePairing: (input: {
    readonly request: GatewayAppPairRequestWrite
    readonly devicePublicKey: FleetDevicePublicKey
  }) => Effect.Effect<FleetDevicePairingRecord>
  readonly nextFleetGrantGeneration: (input: {
    readonly contextIdentityId: string
    readonly appId: string
    readonly deviceId: string
  }) => Effect.Effect<number>
  readonly approveFleetDevicePairing: (input: {
    readonly request: GatewayAppPairRequestWrite
    readonly connection: GatewayAppConnectionWrite
    readonly trustPresentation: FleetPairingTrustPresentation
    readonly signedGrant: SignedFleetAppGrant
    readonly signedRoster: SignedFleetRoster
    readonly deliveryId: string
    readonly deliveryDigest: string
    readonly issuedAt: string
    readonly expiresAt: string
  }) => Effect.Effect<{
    readonly request: GatewayAppPairRequestRecord
    readonly connection: GatewayAppConnectionRecord
    readonly pairing: FleetDevicePairingRecord
  }>
  readonly revokeFleetDevicePairing: (input: {
    readonly connectionId: string
    readonly revokedAt: string
  }) => Effect.Effect<FleetDevicePairingRecord | null>
  readonly disposeFleetDevicePairing: (input: {
    readonly pairingId: string
    readonly disposedAt: string
  }) => Effect.Effect<FleetDevicePairingRecord | null>
  readonly listEventTypes: (input: {
    readonly personId: string
  }) => Effect.Effect<ReadonlyArray<GatewayAppEventTypeRecord>>
  readonly upsertEventType: (
    eventType: GatewayAppEventTypeRecord,
  ) => Effect.Effect<GatewayAppEventTypeRecord>
}

export class OuterAppsRepository extends EffectContext.Service<
  OuterAppsRepository,
  OuterAppsRepositoryApi
>()("@outer/distro/OuterAppsRepository") {}

function parseJsonRecord(value: string) {
  return decodeJsonRecord(value)
}

function parseJsonStringArray(value: string) {
  return decodeJsonStringArray(value)
}

function stringFromRecord(record: GatewayRecord, key: string): string | null {
  const value = record[key]
  return Predicate.isString(value) && value.trim() ? value.trim() : null
}

function objectFromRecord(
  record: GatewayRecord,
  key: string,
): GatewayRecord | null {
  const value = record[key]
  return isUnknownRecord(value) ? value : null
}

function appConnectionTokenHash(token: string): Effect.Effect<string> {
  return SHA256_HEX_PATTERN.test(token)
    ? Effect.succeed(token)
    : hashAuthToken(token)
}

function storedTokenMatches(input: {
  readonly storedHash: string
  readonly presentedHash: string
}): boolean {
  let difference = input.storedHash.length ^ input.presentedHash.length
  const length = Math.max(input.storedHash.length, input.presentedHash.length)
  for (let index = 0; index < length; index += 1) {
    difference |=
      (input.storedHash.charCodeAt(index) || 0) ^
      (input.presentedHash.charCodeAt(index) || 0)
  }
  return difference === 0
}

function toEventTypeRecord(row: typeof outerAppEventTypes.$inferSelect) {
  return Effect.gen(function* () {
    const parsed = yield* parseJsonRecord(row.eventTypeJson)
    const type =
      stringFromRecord(parsed, "type") ??
      stringFromRecord(parsed, "id") ??
      row.id
    const createdAt = stringFromRecord(parsed, "createdAt") ?? row.createdAt
    const personId = stringFromRecord(parsed, "personId")
    if (!personId) {
      return yield* Effect.fail(
        new Error(`App event type "${row.id}" is missing a person id.`),
      )
    }
    return yield* decodeEventType({
      id: stringFromRecord(parsed, "id") ?? type,
      personId: personId,
      connectionId: stringFromRecord(parsed, "connectionId"),
      appId: stringFromRecord(parsed, "appId"),
      type,
      displayName:
        stringFromRecord(parsed, "displayName") ??
        stringFromRecord(parsed, "name"),
      description: stringFromRecord(parsed, "description"),
      schema: objectFromRecord(parsed, "schema"),
      createdAt,
      updatedAt: stringFromRecord(parsed, "updatedAt") ?? createdAt,
    })
  })
}

type AppsDatabase = SqliteGatewayDatabaseService["db"]

function approvedSpacesNow(
  db: AppsDatabase,
  input: {
    readonly spaceIds: ReadonlyArray<string>
    readonly spacesToMake: ReadonlyArray<string>
  },
) {
  return Effect.gen(function* () {
    const approved =
      input.spaceIds.length === 0
        ? []
        : yield* db
            .select({ slug: outerUserSpaces.slug })
            .from(outerUserSpaces)
            .where(inArray(outerUserSpaces.id, [...input.spaceIds]))
            .all()
    return {
      spaceIds: [...new Set(input.spaceIds)],
      spaceSlugs: [
        ...new Set([
          ...approved.map((space) => space.slug),
          ...input.spacesToMake,
        ]),
      ].sort(),
    }
  })
}

export function recordSpaceMadeByApp(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly connectionId: string
    readonly name: string
    readonly spaceId: string
  },
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const db = database.db
      const row = yield* db
        .select({
          spaceIdsJson: outerAppConnections.spaceIdsJson,
          spacesToMakeJson: outerAppConnections.spacesToMakeJson,
        })
        .from(outerAppConnections)
        .where(eq(outerAppConnections.id, input.connectionId))
        .get()
      if (row === undefined) return
      const toMake = yield* parseJsonStringArray(row.spacesToMakeJson)
      if (!toMake.includes(input.name)) return
      const spaceIds = yield* parseJsonStringArray(row.spaceIdsJson)
      yield* db
        .update(outerAppConnections)
        .set({
          spaceIdsJson: JSON.stringify([
            ...new Set([...spaceIds, input.spaceId]),
          ]),
          spacesToMakeJson: JSON.stringify(
            toMake.filter((name) => name !== input.name),
          ),
          credentialAuthorityGeneration: sql`${outerAppConnections.credentialAuthorityGeneration} + 1`,
        })
        .where(eq(outerAppConnections.id, input.connectionId))
        .run()
    }),
    database,
  )
}

export function forgetSpaceNameToMake(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly personId: string
    readonly name: string
    readonly madeByConnectionId?: string | undefined
  },
) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const db = database.db
      const rows = yield* db
        .select({
          id: outerAppConnections.id,
          spacesToMakeJson: outerAppConnections.spacesToMakeJson,
        })
        .from(outerAppConnections)
        .where(eq(outerAppConnections.personId, input.personId))
        .all()
      for (const row of rows) {
        if (row.id === input.madeByConnectionId) continue
        const toMake = yield* parseJsonStringArray(row.spacesToMakeJson)
        if (!toMake.includes(input.name)) continue
        yield* db
          .update(outerAppConnections)
          .set({
            spacesToMakeJson: JSON.stringify(
              toMake.filter((name) => name !== input.name),
            ),
            credentialAuthorityGeneration: sql`${outerAppConnections.credentialAuthorityGeneration} + 1`,
          })
          .where(eq(outerAppConnections.id, row.id))
          .run()
      }
    }),
    database,
  )
}

function toPairRequest(
  db: AppsDatabase,
  row: typeof outerAppPairRequests.$inferSelect,
) {
  return Effect.gen(function* () {
    const approvedSpaceIds = yield* parseJsonStringArray(
      row.approvedSpaceIdsJson,
    )
    const approvedSpacesToMake = yield* parseJsonStringArray(
      row.approvedSpacesToMakeJson,
    )
    return yield* decodePairRequest({
      id: row.id,
      personId: row.personId,
      tenantId: row.tenantId,
      appId: row.appId,
      appName: row.appName,
      appVersion: row.appVersion,
      deviceName: row.deviceName,
      requestedScopes: yield* parseJsonStringArray(row.requestedScopesJson),
      requestedSpaceSlugs: yield* parseJsonStringArray(row.requestedSpacesJson),
      approvedScopes: yield* parseJsonStringArray(row.approvedScopesJson),
      approvedSpaceIds,
      approvedSpacesToMake,
      approvedSpaceSlugs: (yield* approvedSpacesNow(db, {
        spaceIds: approvedSpaceIds,
        spacesToMake: approvedSpacesToMake,
      })).spaceSlugs,
      status: row.status,
      connectionId: row.connectionId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      expiresAt: row.expiresAt,
      resolvedAt: row.resolvedAt,
    })
  })
}

function toFleetDevicePairing(
  row: typeof outerFleetDevicePairings.$inferSelect,
): Effect.Effect<FleetDevicePairingRecord, Error> {
  return Effect.gen(function* () {
    const devicePublicKey = yield* decodeFleetDevicePublicKey(
      JSON.parse(row.devicePublicKeyJson),
    )
    if (
      devicePublicKey.deviceId !== row.deviceId ||
      devicePublicKey.keyId !== row.deviceKeyId
    ) {
      return yield* Effect.fail(
        new Error(
          "Stored fleet device pairing columns do not match the public key.",
        ),
      )
    }
    const trustPresentation = row.trustPresentationJson
      ? decodeFleetPairingTrustPresentation(
          JSON.parse(row.trustPresentationJson),
        )
      : null
    const signedGrant = row.signedGrantJson
      ? yield* decodeSignedFleetAppGrant(JSON.parse(row.signedGrantJson))
      : null
    const signedRoster = row.signedRosterJson
      ? yield* decodeSignedFleetRoster(JSON.parse(row.signedRosterJson))
      : null
    if (
      (trustPresentation?.context.contextIdentityId ?? null) !==
        row.contextIdentityId ||
      (trustPresentation?.issuerComputer.computerId ?? null) !==
        row.issuerComputerId ||
      (signedGrant?.payload.appId ?? row.appId) !== row.appId ||
      (signedGrant?.payload.appConnectionId ?? null) !== row.connectionId ||
      (signedGrant?.payload.grantGeneration ?? row.grantGeneration) !==
        row.grantGeneration ||
      (signedGrant?.payload.revocationRevision ?? row.revocationRevision) >
        row.revocationRevision ||
      (signedRoster?.payload.context.contextIdentityId ?? null) !==
        row.contextIdentityId
    ) {
      return yield* Effect.fail(
        new Error(
          "Stored fleet device pairing columns do not match the signed authority.",
        ),
      )
    }
    return {
      pairingId: row.pairingId,
      appId: row.appId,
      devicePublicKey,
      contextIdentityId: row.contextIdentityId,
      issuerComputerId: row.issuerComputerId,
      connectionId: row.connectionId,
      trustPresentation,
      signedGrant,
      signedRoster,
      deliveryId: row.deliveryId,
      deliveryDigest: row.deliveryDigest,
      grantGeneration: row.grantGeneration,
      revocationRevision: row.revocationRevision,
      status: yield* decodeFleetDevicePairingStatus(row.status),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      issuedAt: row.issuedAt,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      disposedAt: row.disposedAt,
    }
  })
}

function toConnection(
  db: AppsDatabase,
  row: typeof outerAppConnections.$inferSelect,
) {
  return Effect.gen(function* () {
    const spaceIds = yield* parseJsonStringArray(row.spaceIdsJson)
    const spacesToMake = yield* parseJsonStringArray(row.spacesToMakeJson)
    return yield* decodeConnection({
      id: row.id,
      credentialAuthorityGeneration: row.credentialAuthorityGeneration,
      personId: row.personId,
      tenantId: row.tenantId,
      appId: row.appId,
      name: row.name,
      appVersion: row.appVersion,
      deviceName: row.deviceName,
      scopes: yield* parseJsonStringArray(row.scopesJson),
      spaceIds,
      spacesToMake,
      reach:
        spaceIds.length === 0 && spacesToMake.length === 0
          ? null
          : yield* approvedSpacesNow(db, {
              spaceIds,
              spacesToMake,
            }),
      status: row.status,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      revokedAt: row.revokedAt,
      lastUsedAt: row.lastUsedAt,
      token: row.token,
      pairedDevice: row.pairedDevice,
    })
  })
}

function assertOuterAppTables(db: SqliteGatewayDatabaseService["db"]) {
  return Effect.gen(function* () {
    const rows = yield* db.all<{ name: string }>(
      sql`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
          AND name IN (
            ${"outer_app_connections"},
            ${"outer_app_event_types"},
            ${"outer_app_pair_requests"}
          )
      `,
    )
    const existing = new Set(rows.map((row) => row.name))
    const missing = OUTER_APP_TABLE_NAMES.filter(
      (tableName) => !existing.has(tableName),
    )
    if (missing.length > 0) {
      return yield* Effect.fail(
        new Error(
          `Outer app repository tables are missing (${missing.join(", ")}); declare the current product schema before using OuterAppsRepository.`,
        ),
      )
    }
    return yield* Effect.void
  })
}

export const outerAppsRepositoryLayer = Layer.effect(
  OuterAppsRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    let appTablesAsserted = false
    const ensureOuterAppTables = Effect.suspend(() =>
      appTablesAsserted
        ? Effect.void
        : assertOuterAppTables(db).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                appTablesAsserted = true
              }),
            ),
          ),
    )
    const withOuterAppTables = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      ensureOuterAppTables.pipe(Effect.andThen(effect))
    const persistConnection = (connection: GatewayAppConnectionWrite) =>
      Effect.gen(function* () {
        const tokenHash = yield* appConnectionTokenHash(connection.token)
        const decoded = yield* decodeConnection({
          ...connection,
          reach: null,
          token: tokenHash,
        })
        const rows = yield* db
          .insert(outerAppConnections)
          .values({
            id: decoded.id,
            personId: decoded.personId,
            tenantId: decoded.tenantId,
            appId: decoded.appId,
            name: decoded.name,
            appVersion: decoded.appVersion,
            deviceName: decoded.deviceName,
            scopesJson: JSON.stringify(decoded.scopes),
            spaceIdsJson: JSON.stringify(decoded.spaceIds),
            spacesToMakeJson: JSON.stringify(decoded.spacesToMake),
            status: decoded.status,
            createdAt: decoded.createdAt,
            updatedAt: decoded.updatedAt,
            revokedAt: decoded.revokedAt,
            lastUsedAt: decoded.lastUsedAt,
            token: decoded.token,
            pairedDevice: decoded.pairedDevice,
          })
          .onConflictDoUpdate({
            target: outerAppConnections.id,
            set: {
              credentialAuthorityGeneration: sql<number>`case when
                ${outerAppConnections.personId} != ${decoded.personId}
                or ${outerAppConnections.tenantId} is not ${decoded.tenantId}
                or ${outerAppConnections.appId} != ${decoded.appId}
                or ${outerAppConnections.scopesJson} != ${JSON.stringify(decoded.scopes)}
                or ${outerAppConnections.spaceIdsJson} != ${JSON.stringify(decoded.spaceIds)}
                or ${outerAppConnections.spacesToMakeJson} != ${JSON.stringify(decoded.spacesToMake)}
                or ${outerAppConnections.status} != ${decoded.status}
                or ${outerAppConnections.token} != ${decoded.token}
                or ${outerAppConnections.pairedDevice} != ${decoded.pairedDevice}
                then ${outerAppConnections.credentialAuthorityGeneration} + 1
                else ${outerAppConnections.credentialAuthorityGeneration} end`,
              personId: decoded.personId,
              tenantId: decoded.tenantId,
              appId: decoded.appId,
              name: decoded.name,
              appVersion: decoded.appVersion,
              deviceName: decoded.deviceName,
              scopesJson: JSON.stringify(decoded.scopes),
              spaceIdsJson: JSON.stringify(decoded.spaceIds),
              spacesToMakeJson: JSON.stringify(decoded.spacesToMake),
              status: decoded.status,
              updatedAt: decoded.updatedAt,
              revokedAt: decoded.revokedAt,
              lastUsedAt: decoded.lastUsedAt,
              token: decoded.token,
              pairedDevice: decoded.pairedDevice,
            },
          })
          .returning()
        const saved = rows[0]
        if (!saved)
          return yield* Effect.die(
            "App connection persistence returned no authority row",
          )
        return yield* toConnection(db, saved)
      })
    const persistPairRequest = (request: GatewayAppPairRequestWrite) =>
      Effect.gen(function* () {
        const decoded = yield* decodePairRequest({
          ...request,
          approvedSpaceSlugs: [],
        })
        yield* db
          .insert(outerAppPairRequests)
          .values({
            id: decoded.id,
            personId: decoded.personId,
            tenantId: decoded.tenantId,
            appId: decoded.appId,
            appName: decoded.appName,
            appVersion: decoded.appVersion,
            deviceName: decoded.deviceName,
            requestedScopesJson: JSON.stringify(decoded.requestedScopes),
            requestedSpacesJson: JSON.stringify(decoded.requestedSpaceSlugs),
            approvedScopesJson: JSON.stringify(decoded.approvedScopes),
            approvedSpaceIdsJson: JSON.stringify(decoded.approvedSpaceIds),
            approvedSpacesToMakeJson: JSON.stringify(
              decoded.approvedSpacesToMake,
            ),
            status: decoded.status,
            connectionId: decoded.connectionId,
            createdAt: decoded.createdAt,
            updatedAt: decoded.updatedAt,
            expiresAt: decoded.expiresAt,
            resolvedAt: decoded.resolvedAt,
          })
          .onConflictDoUpdate({
            target: outerAppPairRequests.id,
            set: {
              personId: decoded.personId,
              tenantId: decoded.tenantId,
              appId: decoded.appId,
              appName: decoded.appName,
              appVersion: decoded.appVersion,
              deviceName: decoded.deviceName,
              requestedScopesJson: JSON.stringify(decoded.requestedScopes),
              requestedSpacesJson: JSON.stringify(decoded.requestedSpaceSlugs),
              approvedScopesJson: JSON.stringify(decoded.approvedScopes),
              approvedSpaceIdsJson: JSON.stringify(decoded.approvedSpaceIds),
              approvedSpacesToMakeJson: JSON.stringify(
                decoded.approvedSpacesToMake,
              ),
              status: decoded.status,
              connectionId: decoded.connectionId,
              updatedAt: decoded.updatedAt,
              resolvedAt: decoded.resolvedAt,
            },
          })
          .run()
        return {
          ...decoded,
          approvedSpaceSlugs: (yield* approvedSpacesNow(db, {
            spaceIds: decoded.approvedSpaceIds,
            spacesToMake: decoded.approvedSpacesToMake,
          })).spaceSlugs,
        }
      })

    return OuterAppsRepository.of({
      listConnections: (input) =>
        Effect.gen(function* () {
          const rows = yield* db.select().from(outerAppConnections).all()
          const connections = yield* Effect.forEach(rows, (row) =>
            toConnection(db, row),
          )
          return connections
            .filter((connection) => connection.personId === input.personId)
            .sort((left, right) =>
              right.updatedAt.localeCompare(left.updatedAt),
            )
        }).pipe(withOuterAppTables, Effect.orDie),
      getConnection: (input) =>
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerAppConnections)
            .where(eq(outerAppConnections.id, input.connectionId))
            .limit(1)
            .get()
          const connection = row ? yield* toConnection(db, row) : null
          return connection?.personId === input.personId ? connection : null
        }).pipe(withOuterAppTables, Effect.orDie),
      getConnectionForGateway: (connectionId) =>
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerAppConnections)
            .where(eq(outerAppConnections.id, connectionId))
            .limit(1)
            .get()
          return row ? yield* toConnection(db, row) : null
        }).pipe(withOuterAppTables, Effect.orDie),
      getActiveConnectionByToken: (token) =>
        Effect.gen(function* () {
          const tokenHash = yield* hashAuthToken(token)
          const row = yield* db
            .select()
            .from(outerAppConnections)
            .where(eq(outerAppConnections.token, tokenHash))
            .limit(1)
            .get()
          const connection = row ? yield* toConnection(db, row) : null
          return connection?.status === "active" &&
            storedTokenMatches({
              storedHash: connection.token,
              presentedHash: tokenHash,
            })
            ? connection
            : null
        }).pipe(withOuterAppTables, Effect.orDie),
      upsertConnection: (connection) =>
        persistConnection(connection).pipe(withOuterAppTables, Effect.orDie),
      deleteConnection: (input) =>
        Effect.gen(function* () {
          const personId = input.personId
          const deleted = yield* db
            .delete(outerAppConnections)
            .where(
              and(
                eq(outerAppConnections.id, input.connectionId),
                eq(outerAppConnections.personId, personId),
              ),
            )
            .returning({ id: outerAppConnections.id })
          return deleted.length
        }).pipe(withOuterAppTables, Effect.orDie),
      getPairRequestForExchange: (pairingId) =>
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerAppPairRequests)
            .where(eq(outerAppPairRequests.id, pairingId))
            .limit(1)
            .get()
          return row ? yield* toPairRequest(db, row) : null
        }).pipe(withOuterAppTables, Effect.orDie),
      upsertPairRequest: (request) =>
        persistPairRequest(request).pipe(withOuterAppTables, Effect.orDie),
      getFleetDevicePairing: (pairingId) =>
        db
          .select()
          .from(outerFleetDevicePairings)
          .where(eq(outerFleetDevicePairings.pairingId, pairingId))
          .limit(1)
          .get()
          .pipe(
            Effect.flatMap((row) =>
              row ? toFleetDevicePairing(row) : Effect.succeed(null),
            ),
            Effect.orDie,
          ),
      listFleetDevicePairingsForContext: (contextIdentityId) =>
        db
          .select()
          .from(outerFleetDevicePairings)
          .where(
            eq(outerFleetDevicePairings.contextIdentityId, contextIdentityId),
          )
          .all()
          .pipe(
            Effect.flatMap((rows) =>
              Effect.all(rows.map(toFleetDevicePairing)).pipe(
                Effect.map((pairings) =>
                  pairings.sort((left, right) =>
                    left.pairingId.localeCompare(right.pairingId),
                  ),
                ),
              ),
            ),
            Effect.orDie,
          ),
      fleetDeviceKeyRevoked: (publicKeyMultibase) =>
        db
          .select({ pairingId: outerFleetDevicePairings.pairingId })
          .from(outerFleetDevicePairings)
          .where(
            and(
              eq(outerFleetDevicePairings.status, "revoked"),
              eq(
                sql<string>`json_extract(${outerFleetDevicePairings.devicePublicKeyJson}, '$.publicKeyMultibase')`,
                publicKeyMultibase,
              ),
            ),
          )
          .limit(1)
          .get()
          .pipe(
            Effect.map((row) => row !== undefined),
            Effect.orDie,
          ),
      requestedFleetDevicePairingIds: (publicKeyMultibase) =>
        db
          .select({ pairingId: outerFleetDevicePairings.pairingId })
          .from(outerFleetDevicePairings)
          .where(
            and(
              eq(outerFleetDevicePairings.status, "requested"),
              eq(
                sql<string>`json_extract(${outerFleetDevicePairings.devicePublicKeyJson}, '$.publicKeyMultibase')`,
                publicKeyMultibase,
              ),
            ),
          )
          .all()
          .pipe(
            Effect.map((rows) => rows.map(({ pairingId }) => pairingId)),
            Effect.orDie,
          ),
      createFleetDevicePairing: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const request = yield* persistPairRequest(input.request)
            yield* db
              .insert(outerFleetDevicePairings)
              .values({
                pairingId: request.id,
                schemaVersion: "fleet-device-pairing-record.v1",
                appId: request.appId,
                deviceId: input.devicePublicKey.deviceId,
                deviceKeyId: input.devicePublicKey.keyId,
                devicePublicKeyJson: JSON.stringify(input.devicePublicKey),
                contextIdentityId: null,
                issuerComputerId: null,
                connectionId: null,
                trustPresentationJson: null,
                signedGrantJson: null,
                signedRosterJson: null,
                deliveryId: null,
                deliveryDigest: null,
                grantGeneration: 0,
                revocationRevision: 0,
                status: "requested",
                createdAt: request.createdAt,
                updatedAt: request.updatedAt,
                issuedAt: null,
                expiresAt: null,
                revokedAt: null,
                disposedAt: null,
              })
              .run()
            const row = yield* db
              .select()
              .from(outerFleetDevicePairings)
              .where(eq(outerFleetDevicePairings.pairingId, request.id))
              .get()
            if (!row) {
              return yield* Effect.fail(
                new Error("Fleet device pairing was not created."),
              )
            }
            return yield* toFleetDevicePairing(row)
          }),
          sqlite,
        ).pipe(withOuterAppTables, Effect.orDie),
      nextFleetGrantGeneration: (input) =>
        db
          .select({ grantGeneration: outerFleetDevicePairings.grantGeneration })
          .from(outerFleetDevicePairings)
          .where(
            and(
              eq(
                outerFleetDevicePairings.contextIdentityId,
                input.contextIdentityId,
              ),
              eq(outerFleetDevicePairings.appId, input.appId),
              eq(outerFleetDevicePairings.deviceId, input.deviceId),
            ),
          )
          .all()
          .pipe(
            Effect.map(
              (rows) =>
                Math.max(
                  0,
                  ...rows.map(({ grantGeneration }) => grantGeneration),
                ) + 1,
            ),
            Effect.orDie,
          ),
      approveFleetDevicePairing: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const currentRow = yield* db
              .select()
              .from(outerFleetDevicePairings)
              .where(eq(outerFleetDevicePairings.pairingId, input.request.id))
              .get()
            if (!currentRow) {
              return yield* Effect.fail(
                new Error("Fleet device pairing request is unavailable."),
              )
            }
            const current = yield* toFleetDevicePairing(currentRow)
            if (
              current.status !== "requested" ||
              current.appId !== input.request.appId ||
              !fleetDevicePublicKeysEqual(
                current.devicePublicKey,
                input.signedGrant.payload.devicePublicKey,
              )
            ) {
              return yield* Effect.fail(
                new Error(
                  "Fleet device pairing approval no longer matches the requested device key.",
                ),
              )
            }
            const connection = yield* persistConnection(input.connection)
            const request = yield* persistPairRequest(input.request)
            yield* db
              .update(outerFleetDevicePairings)
              .set({
                contextIdentityId:
                  input.trustPresentation.context.contextIdentityId,
                issuerComputerId:
                  input.trustPresentation.issuerComputer.computerId,
                connectionId: connection.id,
                trustPresentationJson: JSON.stringify(input.trustPresentation),
                signedGrantJson: JSON.stringify(input.signedGrant),
                signedRosterJson: JSON.stringify(input.signedRoster),
                deliveryId: input.deliveryId,
                deliveryDigest: input.deliveryDigest,
                grantGeneration: input.signedGrant.payload.grantGeneration,
                revocationRevision:
                  input.signedGrant.payload.revocationRevision,
                status: "approved",
                updatedAt: input.issuedAt,
                issuedAt: input.issuedAt,
                expiresAt: input.expiresAt,
              })
              .where(eq(outerFleetDevicePairings.pairingId, input.request.id))
              .run()
            const approvedRow = yield* db
              .select()
              .from(outerFleetDevicePairings)
              .where(eq(outerFleetDevicePairings.pairingId, input.request.id))
              .get()
            if (!approvedRow) {
              return yield* Effect.fail(
                new Error("Fleet device pairing approval was not stored."),
              )
            }
            return {
              request,
              connection,
              pairing: yield* toFleetDevicePairing(approvedRow),
            }
          }),
          sqlite,
        ).pipe(withOuterAppTables, Effect.orDie),
      revokeFleetDevicePairing: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const row = yield* db
              .select()
              .from(outerFleetDevicePairings)
              .where(
                eq(outerFleetDevicePairings.connectionId, input.connectionId),
              )
              .get()
            if (!row) return null
            const current = yield* toFleetDevicePairing(row)
            if (["revoked", "disposed"].includes(current.status)) {
              return current
            }
            yield* db
              .update(outerFleetDevicePairings)
              .set({
                status: "revoked",
                revocationRevision: current.revocationRevision + 1,
                revokedAt: input.revokedAt,
                disposedAt: input.revokedAt,
                updatedAt: input.revokedAt,
              })
              .where(eq(outerFleetDevicePairings.pairingId, current.pairingId))
              .run()
            const revoked = yield* db
              .select()
              .from(outerFleetDevicePairings)
              .where(eq(outerFleetDevicePairings.pairingId, current.pairingId))
              .get()
            return revoked ? yield* toFleetDevicePairing(revoked) : null
          }),
          sqlite,
        ).pipe(Effect.orDie),
      disposeFleetDevicePairing: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const row = yield* db
              .select()
              .from(outerFleetDevicePairings)
              .where(eq(outerFleetDevicePairings.pairingId, input.pairingId))
              .get()
            if (!row) return null
            const current = yield* toFleetDevicePairing(row)
            if (current.status === "disposed") return current
            if (current.status !== "requested") return null
            yield* db
              .update(outerFleetDevicePairings)
              .set({
                status: "disposed",
                disposedAt: input.disposedAt,
                updatedAt: input.disposedAt,
              })
              .where(eq(outerFleetDevicePairings.pairingId, input.pairingId))
              .run()
            const disposed = yield* db
              .select()
              .from(outerFleetDevicePairings)
              .where(eq(outerFleetDevicePairings.pairingId, input.pairingId))
              .get()
            return disposed ? yield* toFleetDevicePairing(disposed) : null
          }),
          sqlite,
        ).pipe(Effect.orDie),
      listEventTypes: (input) =>
        Effect.gen(function* () {
          const rows = yield* db.select().from(outerAppEventTypes).all()
          const eventTypes = yield* Effect.forEach(rows, toEventTypeRecord)
          return eventTypes
            .filter((eventType) => eventType.personId === input.personId)
            .sort((left, right) => {
              return left.createdAt.localeCompare(right.createdAt)
            })
        }).pipe(withOuterAppTables, Effect.orDie),
      upsertEventType: (eventType) =>
        Effect.gen(function* () {
          const decoded = yield* decodeEventType({
            ...eventType,
            personId: eventType.personId,
          })
          const storageId = `${decoded.personId}\u0000${decoded.id}`
          yield* db
            .insert(outerAppEventTypes)
            .values({
              id: storageId,
              eventTypeJson: JSON.stringify(decoded),
              createdAt: decoded.createdAt,
            })
            .onConflictDoUpdate({
              target: outerAppEventTypes.id,
              set: {
                eventTypeJson: JSON.stringify(decoded),
              },
            })
            .run()
          return decoded
        }).pipe(withOuterAppTables, Effect.orDie),
    })
  }),
)
