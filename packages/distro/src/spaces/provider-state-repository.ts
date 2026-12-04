import { personRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, ne, notInArray } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Schema } from "effect"
import { outerRuntimeProviderAvailability } from "#outer/database/space-ownership-schema"
import { ownedSpaceIds, requireOwnedSpace } from "#outer/spaces/repository"

const OuterRuntimeProviderAvailabilityRecordSchema = Schema.Struct({
  cacheKey: Schema.String,
  spaceId: Schema.String,
  personId: Schema.String,
  kind: Schema.String,
  providerId: Schema.String,
  available: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
})

type OuterRuntimeProviderAvailabilityRecord = Schema.Schema.Type<
  typeof OuterRuntimeProviderAvailabilityRecordSchema
>

type OuterRuntimeProviderAvailabilityRepositoryApi = {
  readonly getProviderAvailability: (input: {
    readonly cacheKey: string
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<OuterRuntimeProviderAvailabilityRecord | null>
  readonly upsertProviderAvailability: (input: {
    readonly cacheKey: string
    readonly personId: string
    readonly spaceId: string
    readonly kind: string
    readonly providerId: string
    readonly available: boolean
    readonly reason?: string | null
  }) => Effect.Effect<OuterRuntimeProviderAvailabilityRecord>
  readonly clearProviderAvailabilityForPerson: (input: {
    readonly personId: string
    readonly spaceId?: string | null
    readonly keepingKinds?: ReadonlyArray<string>
  }) => Effect.Effect<number>
}

export class OuterRuntimeProviderAvailabilityRepository extends EffectContext.Service<
  OuterRuntimeProviderAvailabilityRepository,
  OuterRuntimeProviderAvailabilityRepositoryApi
>()("@outer/distro/OuterRuntimeProviderAvailabilityRepository") {}

const decodeProviderAvailabilityRecord = Schema.decodeUnknownSync(
  OuterRuntimeProviderAvailabilityRecordSchema,
)

function nowIso(): string {
  return new Date().toISOString()
}

function providerAvailabilityStorageKey(spaceId: string, cacheKey: string) {
  return `${spaceId}:${cacheKey}`
}

function toProviderAvailabilityRecord(
  row: typeof outerRuntimeProviderAvailability.$inferSelect,
): OuterRuntimeProviderAvailabilityRecord {
  return decodeProviderAvailabilityRecord({
    cacheKey: row.cacheKey.slice(row.spaceId.length + 1),
    spaceId: row.spaceId,
    personId: row.personId,
    kind: row.kind,
    providerId: row.providerId,
    available: row.available === 1,
    reason: row.reason,
    updatedAt: row.updatedAt,
  })
}

export const outerRuntimeProviderAvailabilityRepositoryLayer = Layer.effect(
  OuterRuntimeProviderAvailabilityRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db

    return OuterRuntimeProviderAvailabilityRepository.of({
      getProviderAvailability: (input) =>
        Effect.gen(function* () {
          const spaceId = yield* requireOwnedSpace(
            db,
            personRef(input.personId),
            input.spaceId,
          )
          const row = yield* db
            .select()
            .from(outerRuntimeProviderAvailability)
            .where(
              and(
                eq(
                  outerRuntimeProviderAvailability.cacheKey,
                  providerAvailabilityStorageKey(spaceId, input.cacheKey),
                ),
                eq(outerRuntimeProviderAvailability.spaceId, spaceId),
              ),
            )
            .limit(1)
            .get()
          return row ? toProviderAvailabilityRecord(row) : null
        }).pipe(Effect.orDie),
      upsertProviderAvailability: (input) =>
        Effect.gen(function* () {
          const updatedAt = nowIso()
          const spaceId = yield* requireOwnedSpace(
            db,
            personRef(input.personId),
            input.spaceId,
          )
          const record = decodeProviderAvailabilityRecord({
            cacheKey: input.cacheKey,
            spaceId,
            personId: input.personId,
            kind: input.kind,
            providerId: input.providerId,
            available: input.available,
            reason: input.reason ?? null,
            updatedAt,
          })
          const storageKey = providerAvailabilityStorageKey(
            record.spaceId,
            record.cacheKey,
          )
          yield* db
            .delete(outerRuntimeProviderAvailability)
            .where(
              and(
                eq(outerRuntimeProviderAvailability.spaceId, record.spaceId),
                eq(outerRuntimeProviderAvailability.personId, record.personId),
                eq(outerRuntimeProviderAvailability.kind, record.kind),
                eq(
                  outerRuntimeProviderAvailability.providerId,
                  record.providerId,
                ),
                ne(outerRuntimeProviderAvailability.cacheKey, storageKey),
              ),
            )
            .run()
          yield* db
            .insert(outerRuntimeProviderAvailability)
            .values({
              cacheKey: storageKey,
              spaceId: record.spaceId,
              personId: record.personId,
              kind: record.kind,
              providerId: record.providerId,
              available: record.available ? 1 : 0,
              reason: record.reason,
              updatedAt: record.updatedAt,
            })
            .onConflictDoUpdate({
              target: outerRuntimeProviderAvailability.cacheKey,
              set: {
                spaceId: record.spaceId,
                personId: record.personId,
                kind: record.kind,
                providerId: record.providerId,
                available: record.available ? 1 : 0,
                reason: record.reason,
                updatedAt: record.updatedAt,
              },
            })
            .run()
          return record
        }).pipe(Effect.orDie),
      clearProviderAvailabilityForPerson: (input) =>
        Effect.gen(function* () {
          const actingPrincipal = personRef(input.personId)
          const spaceIds = input.spaceId
            ? [yield* requireOwnedSpace(db, actingPrincipal, input.spaceId)]
            : yield* ownedSpaceIds(db, actingPrincipal)
          if (spaceIds.length === 0) return 0
          const keeping = input.keepingKinds ?? []
          const deleted = yield* db
            .delete(outerRuntimeProviderAvailability)
            .where(
              and(
                inArray(outerRuntimeProviderAvailability.spaceId, spaceIds),
                keeping.length === 0
                  ? undefined
                  : notInArray(outerRuntimeProviderAvailability.kind, [
                      ...keeping,
                    ]),
              ),
            )
            .returning({ cacheKey: outerRuntimeProviderAvailability.cacheKey })
          return deleted.length
        }).pipe(Effect.orDie),
    })
  }),
)
