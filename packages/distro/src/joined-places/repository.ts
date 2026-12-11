import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, isNull, lt, or } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerJoinedPlaceSessions,
  outerJoinedPlaces,
  outerPlaceJoinListeners,
  outerPlaceJoinTokens,
  outerPlaceSessionEpochs,
} from "#outer/database/joined-place-schema"

export type JoinTokenRecord = typeof outerPlaceJoinTokens.$inferSelect
export type JoinedPlaceRecord = typeof outerJoinedPlaces.$inferSelect
type JoinListenerRecord = typeof outerPlaceJoinListeners.$inferSelect
type JoinedPlaceState = JoinedPlaceRecord["state"]

export const insertJoinToken = (
  database: SqliteGatewayDatabaseService,
  record: JoinTokenRecord,
) => database.db.insert(outerPlaceJoinTokens).values(record).run()

export const joinTokenById = (
  database: SqliteGatewayDatabaseService,
  tokenId: string,
) =>
  database.db
    .select()
    .from(outerPlaceJoinTokens)
    .where(eq(outerPlaceJoinTokens.tokenId, tokenId))
    .get()

export const joinTokenBySecretHash = (
  database: SqliteGatewayDatabaseService,
  secretHash: string,
) =>
  database.db
    .select()
    .from(outerPlaceJoinTokens)
    .where(eq(outerPlaceJoinTokens.secretHash, secretHash))
    .get()

export const joinTokensOfSpace = (
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) =>
  database.db
    .select()
    .from(outerPlaceJoinTokens)
    .where(eq(outerPlaceJoinTokens.spaceId, spaceId))
    .orderBy(desc(outerPlaceJoinTokens.madeAtMillis))
    .all()

export const unrevokedJoinTokens = (database: SqliteGatewayDatabaseService) =>
  database.db
    .select()
    .from(outerPlaceJoinTokens)
    .where(isNull(outerPlaceJoinTokens.revokedAtMillis))
    .all()

export const spendJoinTokenUse = (
  database: SqliteGatewayDatabaseService,
  token: JoinTokenRecord,
) =>
  database.db
    .update(outerPlaceJoinTokens)
    .set({ usesSpent: token.usesSpent + 1 })
    .where(
      and(
        eq(outerPlaceJoinTokens.tokenId, token.tokenId),
        eq(outerPlaceJoinTokens.usesSpent, token.usesSpent),
        isNull(outerPlaceJoinTokens.revokedAtMillis),
        ...(token.usesAllowed === null
          ? []
          : [lt(outerPlaceJoinTokens.usesSpent, token.usesAllowed)]),
      ),
    )
    .returning()
    .all()
    .pipe(Effect.map((rows) => rows.length === 1))

export const revokeJoinToken = (
  database: SqliteGatewayDatabaseService,
  tokenId: string,
  atMillis: number,
) =>
  database.db
    .update(outerPlaceJoinTokens)
    .set({ revokedAtMillis: atMillis })
    .where(
      and(
        eq(outerPlaceJoinTokens.tokenId, tokenId),
        isNull(outerPlaceJoinTokens.revokedAtMillis),
      ),
    )
    .run()

export const insertJoinedPlace = (
  database: SqliteGatewayDatabaseService,
  record: JoinedPlaceRecord,
) => database.db.insert(outerJoinedPlaces).values(record).run()

export const joinedPlaceByInstance = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
) =>
  database.db
    .select()
    .from(outerJoinedPlaces)
    .where(eq(outerJoinedPlaces.instanceId, instanceId))
    .get()

export const joinedPlaceByPlaceId = (
  database: SqliteGatewayDatabaseService,
  placeId: string,
) =>
  database.db
    .select()
    .from(outerJoinedPlaces)
    .where(eq(outerJoinedPlaces.placeId, placeId))
    .get()

export const joinedPlacesOfSpace = (
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) =>
  database.db
    .select()
    .from(outerJoinedPlaces)
    .where(eq(outerJoinedPlaces.spaceId, spaceId))
    .orderBy(desc(outerJoinedPlaces.joinedAtMillis))
    .all()

export const joinedPlacesOfToken = (
  database: SqliteGatewayDatabaseService,
  tokenId: string,
) =>
  database.db
    .select()
    .from(outerJoinedPlaces)
    .where(eq(outerJoinedPlaces.tokenId, tokenId))
    .all()

export const liveJoinedPlaces = (database: SqliteGatewayDatabaseService) =>
  database.db
    .select()
    .from(outerJoinedPlaces)
    .where(inArray(outerJoinedPlaces.state, ["running", "away"]))
    .all()

export const setJoinedPlaceState = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly instanceId: string
    readonly state: JoinedPlaceState
    readonly atMillis: number
    readonly goneReason?: string
  },
) =>
  database.db
    .update(outerJoinedPlaces)
    .set(
      input.state === "gone"
        ? {
            state: "gone",
            seenAtMillis: input.atMillis,
            goneAtMillis: input.atMillis,
            goneReason: input.goneReason ?? null,
          }
        : { state: input.state, seenAtMillis: input.atMillis },
    )
    .where(
      and(
        eq(outerJoinedPlaces.instanceId, input.instanceId),
        inArray(outerJoinedPlaces.state, ["running", "away"]),
      ),
    )
    .returning()
    .all()
    .pipe(Effect.map((rows) => rows[0]))

export const setJoinedPlaceFence = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
  fenceJson: string,
) =>
  database.db
    .update(outerJoinedPlaces)
    .set({ fenceJson })
    .where(eq(outerJoinedPlaces.instanceId, instanceId))
    .run()

export const joinListenerOfHost = (
  database: SqliteGatewayDatabaseService,
  host: string,
) =>
  database.db
    .select()
    .from(outerPlaceJoinListeners)
    .where(eq(outerPlaceJoinListeners.host, host))
    .get()

export const joinListeners = (database: SqliteGatewayDatabaseService) =>
  database.db
    .select()
    .from(outerPlaceJoinListeners)
    .orderBy(outerPlaceJoinListeners.host)
    .all()

export const saveJoinListener = (
  database: SqliteGatewayDatabaseService,
  record: JoinListenerRecord,
) =>
  database.db
    .insert(outerPlaceJoinListeners)
    .values(record)
    .onConflictDoUpdate({
      target: outerPlaceJoinListeners.host,
      set: {
        port: record.port,
        defaultPort: record.defaultPort,
        chosenAtMillis: record.chosenAtMillis,
      },
    })
    .run()

export const nextPlaceSessionEpoch = (
  database: SqliteGatewayDatabaseService,
  scope: string,
) =>
  Effect.gen(function* () {
    const current = yield* database.db
      .select()
      .from(outerPlaceSessionEpochs)
      .where(eq(outerPlaceSessionEpochs.scope, scope))
      .get()
    const epoch = (current?.epoch ?? 0) + 1
    yield* database.db
      .insert(outerPlaceSessionEpochs)
      .values({ scope, epoch })
      .onConflictDoUpdate({
        target: outerPlaceSessionEpochs.scope,
        set: { epoch },
      })
      .run()
    return epoch
  })

export const joinTokensOfSpacesOrPerson = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly spaceIds: ReadonlyArray<string>
    readonly personId: string | undefined
  },
) =>
  database.db
    .select()
    .from(outerPlaceJoinTokens)
    .where(
      input.personId === undefined
        ? inArray(outerPlaceJoinTokens.spaceId, [...input.spaceIds])
        : or(
            inArray(outerPlaceJoinTokens.spaceId, [...input.spaceIds]),
            eq(outerPlaceJoinTokens.personId, input.personId),
          ),
    )
    .all()

type JoinedPlaceSessionRecord = typeof outerJoinedPlaceSessions.$inferSelect

export const insertJoinedPlaceSession = (
  database: SqliteGatewayDatabaseService,
  record: JoinedPlaceSessionRecord,
) =>
  database.db
    .insert(outerJoinedPlaceSessions)
    .values(record)
    .onConflictDoNothing()
    .run()

export const joinedPlaceSessionsOf = (
  database: SqliteGatewayDatabaseService,
  instanceId: string,
) =>
  database.db
    .select()
    .from(outerJoinedPlaceSessions)
    .where(eq(outerJoinedPlaceSessions.instanceId, instanceId))
    .all()

export const setJoinedPlaceSessionTargets = (
  database: SqliteGatewayDatabaseService,
  input: { readonly processId: string; readonly targetsJson: string },
) =>
  database.db
    .update(outerJoinedPlaceSessions)
    .set({ targetsJson: input.targetsJson })
    .where(eq(outerJoinedPlaceSessions.processId, input.processId))
    .run()

export const forgetJoinedPlaceSession = (
  database: SqliteGatewayDatabaseService,
  processId: string,
) =>
  database.db
    .delete(outerJoinedPlaceSessions)
    .where(eq(outerJoinedPlaceSessions.processId, processId))
    .run()

export const forgetJoinedPlaceSessionsOf = (
  database: SqliteGatewayDatabaseService,
  instanceIds: ReadonlyArray<string>,
) =>
  database.db
    .delete(outerJoinedPlaceSessions)
    .where(inArray(outerJoinedPlaceSessions.instanceId, [...instanceIds]))
    .run()

export const forgetJoinTokens = (
  database: SqliteGatewayDatabaseService,
  tokenIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    if (tokenIds.length === 0) return
    const places = yield* database.db
      .select({ instanceId: outerJoinedPlaces.instanceId })
      .from(outerJoinedPlaces)
      .where(inArray(outerJoinedPlaces.tokenId, [...tokenIds]))
      .all()
    yield* forgetJoinedPlaceSessionsOf(
      database,
      places.map((place) => place.instanceId),
    )
    yield* database.db
      .delete(outerJoinedPlaces)
      .where(inArray(outerJoinedPlaces.tokenId, [...tokenIds]))
      .run()
    yield* database.db
      .delete(outerPlaceJoinTokens)
      .where(inArray(outerPlaceJoinTokens.tokenId, [...tokenIds]))
      .run()
  })
