import { declaredJobRoom } from "#outer/execution-host/declared-job-capacity"
import {
  decodeExecutionSurfaceOffer,
  decodeExecutionSurfaceReservationRequest,
  decodeExecutionSurfaceReservationResult,
  type ExecutionSurfaceOffer,
  type ExecutionSurfaceReservationReceipt,
  type ExecutionSurfaceReservationRequest,
} from "@outer/gate/contracts"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  notExists,
  or,
  sql,
} from "drizzle-orm"
import { Data, Effect, Context as EffectContext, Layer, Option } from "effect"
import {
  compareLeaseFences,
  leaseFenceAdmits,
  leaseHeldAt,
} from "@outer/fencing/lease"
import {
  outerExecutionSurfaceOfferFences,
  outerExecutionSurfaceGatewayGenerations,
  outerExecutionSurfaceOfferLifecycles,
  outerExecutionSurfaceReservations,
  outerExecutionSurfaceSeatResources,
} from "#outer/database/execution-host-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { executionSurfacePlacementContentAddress } from "#outer/execution-host/capability-placement"
import * as Crypto from "@outer/utils/crypto"

const offerFence = (generation: number) => ({ generation, epoch: 0 })

const LAPSED_OFFERS_FORGOTTEN_PER_RELEASE = 64

export class SurfacePlacementRepositoryError extends Data.TaggedError(
  "SurfacePlacementRepositoryError",
)<{
  readonly code:
    | "invalid_document"
    | "conflict"
    | "stale_offer"
    | "offer_expired"
    | "capacity_overcommitted"
    | "reservation_expired"
    | "idempotency_conflict"
    | "io"
  readonly message: string
  readonly cause?: unknown
}> {}

type ReservationWriteResult =
  | {
      readonly kind: "reserved"
      readonly receipt: ExecutionSurfaceReservationReceipt
    }
  | {
      readonly kind: "replayed"
      readonly receipt: ExecutionSurfaceReservationReceipt
    }

export type LocalExecutionSurfaceWithdrawalReason =
  | "gateway_replaced"
  | "observation_stale"
  | "presence_expired"
  | "capacity_unavailable"
  | "provider_unavailable"
  | "authority_unavailable"
  | "reservation_released"
  | "shutdown"

export type TaskSeatResources = {
  readonly taskId: string
  readonly resources: Pick<
    ExecutionSurfaceReservationRequest["resources"],
    "cpuMillis" | "memoryBytes" | "storageBytes" | "concurrentAttempts"
  >
}

export type LocalExecutionSurfaceOfferSurface = {
  readonly offerId: string
  readonly targetComputerId: string
  readonly observationExpiresAt: string
  readonly presenceExpiresAt: string
}

export type SurfacePlacementRepositoryApi = {
  readonly recordOffer: (
    offer: ExecutionSurfaceOffer,
    now: string,
  ) => Effect.Effect<void, SurfacePlacementRepositoryError>
  readonly claimLocalOfferGateway: (input: {
    readonly authorityId: string
    readonly runtimeId: string
    readonly startedAt: string
  }) => Effect.Effect<
    { readonly gatewayGeneration: number; readonly fencedOffers: number },
    SurfacePlacementRepositoryError
  >
  readonly publishLocalOffers: <
    S extends LocalExecutionSurfaceOfferSurface,
    SealError,
  >(input: {
    readonly authorityId: string
    readonly gatewayGeneration: number
    readonly surfaces: ReadonlyArray<S>
    readonly seal: (
      surface: S,
      generation: number,
    ) => Effect.Effect<ExecutionSurfaceOffer, SealError>
    readonly retiredOfferIds: ReadonlyArray<string>
    readonly recordedAt: string
  }) => Effect.Effect<
    ReadonlyArray<ExecutionSurfaceOffer>,
    SurfacePlacementRepositoryError
  >
  readonly withdrawLocalOffers: (input: {
    readonly authorityId: string
    readonly gatewayGeneration: number
    readonly offerIds: ReadonlyArray<string> | null
    readonly reason: LocalExecutionSurfaceWithdrawalReason
    readonly withdrawnAt: string
  }) => Effect.Effect<number, SurfacePlacementRepositoryError>
  readonly forgetLapsedLocalOffers: (input: {
    readonly authorityId: string
    readonly gatewayGeneration: number
    readonly at: string
  }) => Effect.Effect<number, SurfacePlacementRepositoryError>
  readonly listCurrentOffers: (input: {
    readonly lawFrontierDigest: string
    readonly observedAt: string
    readonly limit: number
  }) => Effect.Effect<
    ReadonlyArray<ExecutionSurfaceOffer>,
    SurfacePlacementRepositoryError
  >
  readonly reserve: (
    request: ExecutionSurfaceReservationRequest,
    receipt: ExecutionSurfaceReservationReceipt,
  ) => Effect.Effect<ReservationWriteResult, SurfacePlacementRepositoryError>
  readonly release: (input: {
    readonly reservationId: string
    readonly requestContentAddress: string
    readonly releasedAt: string
  }) => Effect.Effect<void, SurfacePlacementRepositoryError>
  readonly getReservation: (
    reservationId: string,
  ) => Effect.Effect<
    ExecutionSurfaceReservationReceipt | null,
    SurfacePlacementRepositoryError
  >
  readonly getReservationRequest?: (
    reservationId: string,
  ) => Effect.Effect<
    ExecutionSurfaceReservationRequest | null,
    SurfacePlacementRepositoryError
  >
  readonly getTaskSeatResources?: (
    seatId: string,
  ) => Effect.Effect<TaskSeatResources | null, SurfacePlacementRepositoryError>
}

export class SurfacePlacementRepository extends EffectContext.Service<
  SurfacePlacementRepository,
  SurfacePlacementRepositoryApi
>()("@outer/distro/SurfacePlacementRepository") {}

function repositoryError(
  code: SurfacePlacementRepositoryError["code"],
  message: string,
  cause?: unknown,
) {
  return new SurfacePlacementRepositoryError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function decodeJson<A>(
  json: string,
  decode: (input: unknown) => A,
  kind: string,
) {
  return Effect.try({
    try: () => decode(JSON.parse(json)),
    catch: (cause) =>
      repositoryError(
        "invalid_document",
        `Stored ${kind} is malformed.`,
        cause,
      ),
  })
}

function mapRepositoryError(message: string) {
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((cause) =>
        cause instanceof SurfacePlacementRepositoryError
          ? cause
          : repositoryError("io", message, cause),
      ),
    )
}

function localOfferWithdrawalContentAddress(input: {
  readonly offerId: string
  readonly priorGeneration: number
  readonly withdrawalGeneration: number
  readonly gatewayGeneration: number
  readonly reason: LocalExecutionSurfaceWithdrawalReason
  readonly withdrawnAt: string
}) {
  return executionSurfacePlacementContentAddress(
    "outer.execution-surface-offer-withdrawal.v1",
    input,
  )
}

const offeredInPlace = (placeId: string) =>
  sql`json_extract(${outerExecutionSurfaceOfferFences.offerJson}, '$.profile.place.placeId') = ${placeId}`

const reservedForTask = sql`json_extract(${outerExecutionSurfaceReservations.requestJson}, '$.binding.operationRef.taskId')`

export function activeAttemptSlots(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly host: {
    readonly computerId: string
    readonly placeId: string
  }
  readonly at: string
  readonly besidesTaskId?: string
}) {
  return input.database.db
    .select({
      slots: sql<number>`coalesce(sum(${outerExecutionSurfaceReservations.concurrentAttempts}), 0)`,
    })
    .from(outerExecutionSurfaceOfferFences)
    .innerJoin(
      outerExecutionSurfaceReservations,
      eq(
        outerExecutionSurfaceReservations.offerId,
        outerExecutionSurfaceOfferFences.offerId,
      ),
    )
    .where(
      and(
        eq(
          outerExecutionSurfaceOfferFences.targetComputerId,
          input.host.computerId,
        ),
        offeredInPlace(input.host.placeId),
        eq(outerExecutionSurfaceReservations.status, "active"),
        eq(
          outerExecutionSurfaceReservations.targetComputerId,
          input.host.computerId,
        ),
        gt(outerExecutionSurfaceReservations.expiresAt, input.at),
        input.besidesTaskId === undefined
          ? undefined
          : sql`${reservedForTask} IS NOT ${input.besidesTaskId}`,
      ),
    )
    .get()
    .pipe(Effect.map((row) => row?.slots ?? 0))
}

export function localRoomLeft(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly host: {
    readonly computerId: string
    readonly placeId: string
  }
  readonly at: string
}) {
  return Effect.gen(function* () {
    const offered = yield* input.database.db
      .select({
        offers: sql<number>`count(*)`,
        bounded: sql<number>`count(${outerExecutionSurfaceOfferFences.attempts})`,
        most: sql<
          number | null
        >`max(${outerExecutionSurfaceOfferFences.attempts})`,
      })
      .from(outerExecutionSurfaceOfferFences)
      .innerJoin(
        outerExecutionSurfaceOfferLifecycles,
        and(
          eq(
            outerExecutionSurfaceOfferLifecycles.offerId,
            outerExecutionSurfaceOfferFences.offerId,
          ),
          eq(
            outerExecutionSurfaceOfferLifecycles.currentOfferGeneration,
            outerExecutionSurfaceOfferFences.generation,
          ),
        ),
      )
      .where(
        and(
          eq(
            outerExecutionSurfaceOfferFences.targetComputerId,
            input.host.computerId,
          ),
          offeredInPlace(input.host.placeId),
          gt(outerExecutionSurfaceOfferFences.expiresAt, input.at),
          eq(outerExecutionSurfaceOfferLifecycles.status, "active"),
        ),
      )
      .get()
    if (
      offered === undefined ||
      offered.offers === 0 ||
      offered.bounded < offered.offers ||
      offered.most === null
    )
      return Option.none<number>()
    return Option.some(offered.most - (yield* activeAttemptSlots(input)))
  })
}

const keptReservationRows = tableReadFamily<
  ReadonlyArray<{
    readonly requestJson: string
    readonly receiptJson: string
    readonly confinementClass: string | null
  }>
>()

export const surfacePlacementRepositoryLayer = Layer.effect(
  SurfacePlacementRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const db = database.db
    const withdrawnOffer = (field: string) =>
      sql`json_extract(${sql.identifier("withdrawn_offers")}.${sql.identifier("value")}, ${`$.${field}`})`
    const withdrawOfferRows = (input: {
      readonly rows: ReadonlyArray<{
        readonly offerId: string
        readonly currentOfferGeneration: number
        readonly gatewayGeneration: number
      }>
      readonly reason: LocalExecutionSurfaceWithdrawalReason
      readonly withdrawnAt: string
    }) =>
      Effect.gen(function* () {
        if (input.rows.length === 0) return
        const withdrawals = yield* Effect.forEach(input.rows, (row) =>
          localOfferWithdrawalContentAddress({
            offerId: row.offerId,
            priorGeneration: row.currentOfferGeneration,
            withdrawalGeneration: row.currentOfferGeneration + 1,
            gatewayGeneration: row.gatewayGeneration,
            reason: input.reason,
            withdrawnAt: input.withdrawnAt,
          }).pipe(
            Effect.map((withdrawalContentAddress) => ({
              offerId: row.offerId,
              priorGeneration: row.currentOfferGeneration,
              gatewayGeneration: row.gatewayGeneration,
              withdrawalContentAddress,
            })),
          ),
        )
        yield* db
          .update(outerExecutionSurfaceOfferLifecycles)
          .set({
            gatewayGeneration: withdrawnOffer("gatewayGeneration"),
            currentOfferGeneration: sql`${withdrawnOffer("priorGeneration")} + 1`,
            status: "withdrawn",
            withdrawalContentAddress: withdrawnOffer(
              "withdrawalContentAddress",
            ),
            withdrawalReason: input.reason,
            withdrawnAt: input.withdrawnAt,
            updatedAt: input.withdrawnAt,
          })
          .from(
            sql`json_each(${JSON.stringify(withdrawals)}) AS ${sql.identifier("withdrawn_offers")}`,
          )
          .where(
            and(
              eq(
                outerExecutionSurfaceOfferLifecycles.offerId,
                withdrawnOffer("offerId"),
              ),
              eq(
                outerExecutionSurfaceOfferLifecycles.currentOfferGeneration,
                withdrawnOffer("priorGeneration"),
              ),
              eq(outerExecutionSurfaceOfferLifecycles.status, "active"),
            ),
          )
          .run()
      })
    const raiseOfferGenerationFloor = (
      authorityId: string | null,
      floor: number,
    ) =>
      db
        .update(outerExecutionSurfaceGatewayGenerations)
        .set({
          offerGenerationFloor: sql`max(${outerExecutionSurfaceGatewayGenerations.offerGenerationFloor}, ${floor})`,
        })
        .where(
          authorityId === null
            ? lt(
                outerExecutionSurfaceGatewayGenerations.offerGenerationFloor,
                floor,
              )
            : eq(
                outerExecutionSurfaceGatewayGenerations.authorityId,
                authorityId,
              ),
        )
        .run()
    const forgetLapsedWithdrawnOffers = (input: {
      readonly at: string
      readonly unpinned: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        const lapsed = db
          .select({ offerId: outerExecutionSurfaceOfferLifecycles.offerId })
          .from(outerExecutionSurfaceOfferLifecycles)
          .innerJoin(
            outerExecutionSurfaceOfferFences,
            eq(
              outerExecutionSurfaceOfferFences.offerId,
              outerExecutionSurfaceOfferLifecycles.offerId,
            ),
          )
          .where(
            and(
              eq(outerExecutionSurfaceOfferLifecycles.status, "withdrawn"),
              lte(
                outerExecutionSurfaceOfferLifecycles.observationExpiresAt,
                input.at,
              ),
              lte(
                outerExecutionSurfaceOfferLifecycles.presenceExpiresAt,
                input.at,
              ),
              lte(outerExecutionSurfaceOfferFences.expiresAt, input.at),
            ),
          )
          .limit(LAPSED_OFFERS_FORGOTTEN_PER_RELEASE)
        const forgotten = yield* db
          .delete(outerExecutionSurfaceOfferLifecycles)
          .where(inArray(outerExecutionSurfaceOfferLifecycles.offerId, lapsed))
          .returning({
            offerId: outerExecutionSurfaceOfferLifecycles.offerId,
            authorityId: outerExecutionSurfaceOfferLifecycles.authorityId,
            generation:
              outerExecutionSurfaceOfferLifecycles.currentOfferGeneration,
          })
          .all()
        const forgottenIds = new Set(forgotten.map(({ offerId }) => offerId))
        const candidates = [
          ...forgottenIds,
          ...input.unpinned.filter((offerId) => !forgottenIds.has(offerId)),
        ]
        if (candidates.length === 0) return 0
        const unreserved = yield* db
          .delete(outerExecutionSurfaceOfferFences)
          .where(
            and(
              inArray(outerExecutionSurfaceOfferFences.offerId, candidates),
              lte(outerExecutionSurfaceOfferFences.expiresAt, input.at),
              notExists(
                db
                  .select({
                    offerId: outerExecutionSurfaceReservations.offerId,
                  })
                  .from(outerExecutionSurfaceReservations)
                  .where(
                    eq(
                      outerExecutionSurfaceReservations.offerId,
                      outerExecutionSurfaceOfferFences.offerId,
                    ),
                  ),
              ),
              notExists(
                db
                  .select({
                    offerId: outerExecutionSurfaceOfferLifecycles.offerId,
                  })
                  .from(outerExecutionSurfaceOfferLifecycles)
                  .where(
                    eq(
                      outerExecutionSurfaceOfferLifecycles.offerId,
                      outerExecutionSurfaceOfferFences.offerId,
                    ),
                  ),
              ),
            ),
          )
          .returning({
            offerId: outerExecutionSurfaceOfferFences.offerId,
            generation: outerExecutionSurfaceOfferFences.generation,
          })
          .all()
        const fenceGeneration = new Map(
          unreserved.map(({ offerId, generation }) => [offerId, generation]),
        )
        const floors = new Map<string, number>()
        for (const { offerId, authorityId, generation } of forgotten)
          floors.set(
            authorityId,
            Math.max(
              floors.get(authorityId) ?? 0,
              generation,
              fenceGeneration.get(offerId) ?? 0,
            ),
          )
        yield* Effect.forEach(
          floors,
          ([authorityId, floor]) =>
            raiseOfferGenerationFloor(authorityId, floor),
          { discard: true },
        )
        const unpinnedFloor = Math.max(
          0,
          ...unreserved.flatMap(({ offerId, generation }) =>
            forgottenIds.has(offerId) ? [] : [generation],
          ),
        )
        if (unpinnedFloor > 0)
          yield* raiseOfferGenerationFloor(null, unpinnedFloor)
        return forgotten.length
      })
    const recordOffer: SurfacePlacementRepositoryApi["recordOffer"] = (
      input,
      now,
    ) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const offer = yield* Effect.try({
            try: () => decodeExecutionSurfaceOffer(input),
            catch: (cause) =>
              repositoryError(
                "invalid_document",
                "Execution-surface offer is malformed.",
                cause,
              ),
          })
          const rows = yield* db
            .select()
            .from(outerExecutionSurfaceOfferFences)
            .where(eq(outerExecutionSurfaceOfferFences.offerId, offer.offerId))
            .limit(1)
          const current = rows[0]
          if (
            current &&
            (current.targetComputerId !== offer.targetComputer.computerId ||
              compareLeaseFences(
                offerFence(offer.generation),
                offerFence(current.generation),
              ) < 0)
          ) {
            return yield* Effect.fail(
              repositoryError(
                "stale_offer",
                "An execution-surface offer cannot move targets or reduce its generation.",
              ),
            )
          }
          if (
            current &&
            leaseFenceAdmits(
              offerFence(offer.generation),
              offerFence(current.generation),
            ) &&
            offer.payloadSha256 !== current.payloadSha256
          ) {
            return yield* Effect.fail(
              repositoryError(
                "conflict",
                "An execution-surface offer generation is immutable.",
              ),
            )
          }
          if (
            current &&
            leaseFenceAdmits(
              offerFence(offer.generation),
              offerFence(current.generation),
            )
          ) {
            return yield* Effect.void
          }
          yield* db
            .insert(outerExecutionSurfaceOfferFences)
            .values({
              offerId: offer.offerId,
              targetComputerId: offer.targetComputer.computerId,
              generation: offer.generation,
              payloadSha256: offer.payloadSha256,
              capacityObservationContentAddress:
                offer.capacity.observationContentAddress,
              lawFrontierDigest: offer.lawFrontierDigest,
              attempts: offer.capacity.attempts,
              maximumAttemptDurationMs: offer.capacity.maximumAttemptDurationMs,
              offerJson: JSON.stringify(offer),
              issuedAt: offer.issuedAt,
              expiresAt: offer.expiresAt,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: outerExecutionSurfaceOfferFences.offerId,
              set: {
                generation: offer.generation,
                payloadSha256: offer.payloadSha256,
                capacityObservationContentAddress:
                  offer.capacity.observationContentAddress,
                lawFrontierDigest: offer.lawFrontierDigest,
                attempts: offer.capacity.attempts,
                maximumAttemptDurationMs:
                  offer.capacity.maximumAttemptDurationMs,
                offerJson: JSON.stringify(offer),
                issuedAt: offer.issuedAt,
                expiresAt: offer.expiresAt,
                updatedAt: now,
              },
            })
            .run()
          return yield* Effect.void
        }),
        database,
      ).pipe(
        mapRepositoryError(
          "Execution-surface offer fence could not be recorded.",
        ),
      )

    const claimLocalOfferGateway: SurfacePlacementRepositoryApi["claimLocalOfferGateway"] =
      (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            if (
              input.authorityId.length === 0 ||
              input.runtimeId.length === 0 ||
              !Number.isFinite(Date.parse(input.startedAt)) ||
              new Date(Date.parse(input.startedAt)).toISOString() !==
                input.startedAt
            ) {
              return yield* Effect.fail(
                repositoryError(
                  "invalid_document",
                  "Local offer gateway ownership requires exact authority, runtime, and time identities.",
                ),
              )
            }
            const rows = yield* db
              .select()
              .from(outerExecutionSurfaceGatewayGenerations)
              .where(
                eq(
                  outerExecutionSurfaceGatewayGenerations.authorityId,
                  input.authorityId,
                ),
              )
              .limit(1)
            const current = rows[0]
            if (current?.runtimeId === input.runtimeId) {
              return {
                gatewayGeneration: current.generation,
                fencedOffers: 0,
              }
            }
            const gatewayGeneration = (current?.generation ?? 0) + 1
            yield* db
              .insert(outerExecutionSurfaceGatewayGenerations)
              .values({
                authorityId: input.authorityId,
                runtimeId: input.runtimeId,
                generation: gatewayGeneration,
                startedAt: input.startedAt,
                updatedAt: input.startedAt,
              })
              .onConflictDoUpdate({
                target: outerExecutionSurfaceGatewayGenerations.authorityId,
                set: {
                  runtimeId: input.runtimeId,
                  generation: gatewayGeneration,
                  startedAt: input.startedAt,
                  updatedAt: input.startedAt,
                },
              })
              .run()
            const active = yield* db
              .select({
                offerId: outerExecutionSurfaceOfferLifecycles.offerId,
                currentOfferGeneration:
                  outerExecutionSurfaceOfferLifecycles.currentOfferGeneration,
              })
              .from(outerExecutionSurfaceOfferLifecycles)
              .where(
                and(
                  eq(
                    outerExecutionSurfaceOfferLifecycles.authorityId,
                    input.authorityId,
                  ),
                  eq(outerExecutionSurfaceOfferLifecycles.status, "active"),
                ),
              )
            yield* withdrawOfferRows({
              rows: active.map((offer) => ({ ...offer, gatewayGeneration })),
              reason: "gateway_replaced",
              withdrawnAt: input.startedAt,
            })
            return {
              gatewayGeneration,
              fencedOffers: active.length,
            }
          }),
          database,
        ).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          mapRepositoryError(
            "The local execution-surface gateway generation could not be claimed.",
          ),
        )

    const heldLocalOfferGateway = (input: {
      readonly authorityId: string
      readonly gatewayGeneration: number
      readonly lost: string
    }) =>
      db
        .select({
          generation: outerExecutionSurfaceGatewayGenerations.generation,
          offerGenerationFloor:
            outerExecutionSurfaceGatewayGenerations.offerGenerationFloor,
        })
        .from(outerExecutionSurfaceGatewayGenerations)
        .where(
          eq(
            outerExecutionSurfaceGatewayGenerations.authorityId,
            input.authorityId,
          ),
        )
        .limit(1)
        .pipe(
          Effect.flatMap((rows) =>
            rows[0] &&
            leaseFenceAdmits(
              offerFence(input.gatewayGeneration),
              offerFence(rows[0].generation),
            )
              ? Effect.succeed(rows[0].offerGenerationFloor)
              : Effect.fail(repositoryError("stale_offer", input.lost)),
          ),
        )

    const withdrawActiveLocalOffers = (input: {
      readonly authorityId: string
      readonly gatewayGeneration: number
      readonly offerIds: ReadonlyArray<string> | null
      readonly reason: LocalExecutionSurfaceWithdrawalReason
      readonly withdrawnAt: string
    }) =>
      Effect.gen(function* () {
        if (input.offerIds?.length === 0) return 0
        const active = yield* db
          .select({
            offerId: outerExecutionSurfaceOfferLifecycles.offerId,
            currentOfferGeneration:
              outerExecutionSurfaceOfferLifecycles.currentOfferGeneration,
          })
          .from(outerExecutionSurfaceOfferLifecycles)
          .where(
            and(
              eq(
                outerExecutionSurfaceOfferLifecycles.authorityId,
                input.authorityId,
              ),
              eq(
                outerExecutionSurfaceOfferLifecycles.gatewayGeneration,
                input.gatewayGeneration,
              ),
              eq(outerExecutionSurfaceOfferLifecycles.status, "active"),
              ...(input.offerIds === null
                ? []
                : [
                    inArray(
                      outerExecutionSurfaceOfferLifecycles.offerId,
                      input.offerIds,
                    ),
                  ]),
            ),
          )
        yield* withdrawOfferRows({
          rows: active.map((offer) => ({
            ...offer,
            gatewayGeneration: input.gatewayGeneration,
          })),
          reason: input.reason,
          withdrawnAt: input.withdrawnAt,
        })
        return active.length
      })

    const publishLocalOffers: SurfacePlacementRepositoryApi["publishLocalOffers"] =
      (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            if (
              !Number.isFinite(Date.parse(input.recordedAt)) ||
              new Date(Date.parse(input.recordedAt)).toISOString() !==
                input.recordedAt
            ) {
              return yield* Effect.fail(
                repositoryError(
                  "invalid_document",
                  "Local offer publication requires one canonical instant.",
                ),
              )
            }
            const offerGenerationFloor = yield* heldLocalOfferGateway({
              authorityId: input.authorityId,
              gatewayGeneration: input.gatewayGeneration,
              lost: "The local offer publisher no longer owns the current Gateway generation.",
            })
            const offerIds = input.surfaces.map(({ offerId }) => offerId)
            const lifecycles =
              offerIds.length === 0
                ? []
                : yield* db
                    .select()
                    .from(outerExecutionSurfaceOfferLifecycles)
                    .where(
                      inArray(
                        outerExecutionSurfaceOfferLifecycles.offerId,
                        offerIds,
                      ),
                    )
            const fences =
              offerIds.length === 0
                ? []
                : yield* db
                    .select({
                      offerId: outerExecutionSurfaceOfferFences.offerId,
                      targetComputerId:
                        outerExecutionSurfaceOfferFences.targetComputerId,
                      generation: outerExecutionSurfaceOfferFences.generation,
                    })
                    .from(outerExecutionSurfaceOfferFences)
                    .where(
                      inArray(
                        outerExecutionSurfaceOfferFences.offerId,
                        offerIds,
                      ),
                    )
            const lifecycleOf = new Map(
              lifecycles.map((row) => [row.offerId, row]),
            )
            const fenceOf = new Map(fences.map((row) => [row.offerId, row]))
            const sealed = yield* Effect.forEach(
              input.surfaces,
              (surface) =>
                Effect.gen(function* () {
                  const current = lifecycleOf.get(surface.offerId)
                  if (
                    current &&
                    (current.authorityId !== input.authorityId ||
                      current.targetComputerId !== surface.targetComputerId ||
                      current.gatewayGeneration > input.gatewayGeneration)
                  ) {
                    return yield* Effect.fail(
                      repositoryError(
                        "conflict",
                        "The stable local offer identity belongs to another authority, target, or Gateway generation.",
                      ),
                    )
                  }
                  const offer = yield* input
                    .seal(
                      surface,
                      (current?.currentOfferGeneration ??
                        Math.max(
                          fenceOf.get(surface.offerId)?.generation ?? 0,
                          offerGenerationFloor,
                        )) + 1,
                    )
                    .pipe(
                      Effect.mapError((cause) =>
                        repositoryError(
                          "invalid_document",
                          `Offer ${surface.offerId} could not be sealed.`,
                          cause,
                        ),
                      ),
                    )
                  if (
                    offer.offerId !== surface.offerId ||
                    offer.targetComputer.computerId !==
                      surface.targetComputerId ||
                    !Number.isFinite(
                      Date.parse(surface.observationExpiresAt),
                    ) ||
                    new Date(
                      Date.parse(surface.observationExpiresAt),
                    ).toISOString() !== surface.observationExpiresAt ||
                    surface.observationExpiresAt <= offer.capacity.observedAt ||
                    surface.observationExpiresAt > offer.expiresAt ||
                    surface.presenceExpiresAt !==
                      (offer.ownerPresence.kind === "present"
                        ? offer.ownerPresence.expiresAt
                        : "") ||
                    surface.presenceExpiresAt > offer.expiresAt
                  ) {
                    return yield* Effect.fail(
                      repositoryError(
                        "invalid_document",
                        "The local offer lifecycle does not bind its exact observation and presence horizons.",
                      ),
                    )
                  }
                  const fence = fenceOf.get(offer.offerId)
                  if (
                    fence &&
                    (fence.targetComputerId !==
                      offer.targetComputer.computerId ||
                      compareLeaseFences(
                        offerFence(offer.generation),
                        offerFence(fence.generation),
                      ) <= 0)
                  ) {
                    return yield* Effect.fail(
                      repositoryError(
                        "stale_offer",
                        "An execution-surface offer cannot move targets or publish a generation it does not advance.",
                      ),
                    )
                  }
                  return { offer, surface }
                }),
              { concurrency: 1 },
            )
            if (sealed.length > 0) {
              yield* db
                .insert(outerExecutionSurfaceOfferFences)
                .values(
                  sealed.map(({ offer }) => ({
                    offerId: offer.offerId,
                    targetComputerId: offer.targetComputer.computerId,
                    generation: offer.generation,
                    payloadSha256: offer.payloadSha256,
                    capacityObservationContentAddress:
                      offer.capacity.observationContentAddress,
                    lawFrontierDigest: offer.lawFrontierDigest,
                    attempts: offer.capacity.attempts,
                    maximumAttemptDurationMs:
                      offer.capacity.maximumAttemptDurationMs,
                    offerJson: JSON.stringify(offer),
                    issuedAt: offer.issuedAt,
                    expiresAt: offer.expiresAt,
                    updatedAt: input.recordedAt,
                  })),
                )
                .onConflictDoUpdate({
                  target: outerExecutionSurfaceOfferFences.offerId,
                  set: {
                    generation: sql`excluded.generation`,
                    payloadSha256: sql`excluded.payload_sha256`,
                    capacityObservationContentAddress: sql`excluded.capacity_observation_content_address`,
                    lawFrontierDigest: sql`excluded.law_frontier_digest`,
                    attempts: sql`excluded.attempts`,
                    maximumAttemptDurationMs: sql`excluded.maximum_attempt_duration_ms`,
                    offerJson: sql`excluded.offer_json`,
                    issuedAt: sql`excluded.issued_at`,
                    expiresAt: sql`excluded.expires_at`,
                    updatedAt: sql`excluded.updated_at`,
                  },
                })
                .run()
              yield* db
                .insert(outerExecutionSurfaceOfferLifecycles)
                .values(
                  sealed.map(({ offer, surface }) => ({
                    offerId: offer.offerId,
                    authorityId: input.authorityId,
                    targetComputerId: offer.targetComputer.computerId,
                    gatewayGeneration: input.gatewayGeneration,
                    currentOfferGeneration: offer.generation,
                    status: "active",
                    observationExpiresAt: surface.observationExpiresAt,
                    presenceExpiresAt: surface.presenceExpiresAt,
                    withdrawalContentAddress: null,
                    withdrawalReason: null,
                    withdrawnAt: null,
                    updatedAt: input.recordedAt,
                  })),
                )
                .onConflictDoUpdate({
                  target: outerExecutionSurfaceOfferLifecycles.offerId,
                  set: {
                    gatewayGeneration: sql`excluded.gateway_generation`,
                    currentOfferGeneration: sql`excluded.current_offer_generation`,
                    status: sql`excluded.status`,
                    observationExpiresAt: sql`excluded.observation_expires_at`,
                    presenceExpiresAt: sql`excluded.presence_expires_at`,
                    withdrawalContentAddress: null,
                    withdrawalReason: null,
                    withdrawnAt: null,
                    updatedAt: sql`excluded.updated_at`,
                  },
                })
                .run()
            }
            yield* withdrawActiveLocalOffers({
              authorityId: input.authorityId,
              gatewayGeneration: input.gatewayGeneration,
              offerIds: input.retiredOfferIds,
              reason: "provider_unavailable",
              withdrawnAt: input.recordedAt,
            })
            return sealed.map(({ offer }) => offer)
          }),
          database,
        ).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          mapRepositoryError(
            "The local execution-surface offers could not advance their durable lifecycle.",
          ),
        )

    const withdrawLocalOffers: SurfacePlacementRepositoryApi["withdrawLocalOffers"] =
      (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            yield* heldLocalOfferGateway({
              authorityId: input.authorityId,
              gatewayGeneration: input.gatewayGeneration,
              lost: "A stale Gateway generation cannot withdraw local offers.",
            })
            return yield* withdrawActiveLocalOffers(input)
          }),
          database,
        ).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          mapRepositoryError(
            "Local execution-surface offers could not be durably withdrawn.",
          ),
        )

    const forgetLapsedLocalOffers: SurfacePlacementRepositoryApi["forgetLapsedLocalOffers"] =
      (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            yield* heldLocalOfferGateway({
              authorityId: input.authorityId,
              gatewayGeneration: input.gatewayGeneration,
              lost: "A stale Gateway generation cannot forget lapsed local offers.",
            })
            const lapsed = yield* db
              .select({ offerId: outerExecutionSurfaceOfferLifecycles.offerId })
              .from(outerExecutionSurfaceOfferLifecycles)
              .innerJoin(
                outerExecutionSurfaceOfferFences,
                eq(
                  outerExecutionSurfaceOfferFences.offerId,
                  outerExecutionSurfaceOfferLifecycles.offerId,
                ),
              )
              .where(
                and(
                  eq(
                    outerExecutionSurfaceOfferLifecycles.authorityId,
                    input.authorityId,
                  ),
                  eq(
                    outerExecutionSurfaceOfferLifecycles.gatewayGeneration,
                    input.gatewayGeneration,
                  ),
                  eq(outerExecutionSurfaceOfferLifecycles.status, "active"),
                  lte(outerExecutionSurfaceOfferFences.expiresAt, input.at),
                ),
              )
              .all()
            yield* withdrawActiveLocalOffers({
              authorityId: input.authorityId,
              gatewayGeneration: input.gatewayGeneration,
              offerIds: lapsed.map(({ offerId }) => offerId),
              reason: "observation_stale",
              withdrawnAt: input.at,
            })
            let forgotten = 0
            for (;;) {
              const page = yield* forgetLapsedWithdrawnOffers({
                at: input.at,
                unpinned: [],
              })
              forgotten += page
              if (page < LAPSED_OFFERS_FORGOTTEN_PER_RELEASE) return forgotten
            }
          }),
          database,
        ).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          mapRepositoryError("Lapsed local offers could not be forgotten."),
        )

    const reserve: SurfacePlacementRepositoryApi["reserve"] = (
      request,
      receipt,
    ) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const replayRows = yield* db
            .select({
              requestContentAddress:
                outerExecutionSurfaceReservations.requestContentAddress,
              requestJson: outerExecutionSurfaceReservations.requestJson,
              receiptJson: outerExecutionSurfaceReservations.receiptJson,
            })
            .from(outerExecutionSurfaceReservations)
            .where(
              eq(
                outerExecutionSurfaceReservations.idempotencyKey,
                request.idempotencyKey,
              ),
            )
            .limit(1)
          const replay = replayRows[0]
          if (replay) {
            if (
              replay.requestContentAddress !== request.requestContentAddress
            ) {
              return yield* Effect.fail(
                repositoryError(
                  "idempotency_conflict",
                  "The reservation idempotency key belongs to different semantic input.",
                ),
              )
            }
            yield* decodeJson(
              replay.requestJson,
              decodeExecutionSurfaceReservationRequest,
              "execution-surface reservation request",
            )
            const result = yield* decodeJson(
              replay.receiptJson,
              decodeExecutionSurfaceReservationResult,
              "execution-surface reservation receipt",
            )
            if (result.kind !== "reserved") {
              return yield* Effect.fail(
                repositoryError(
                  "invalid_document",
                  "A stored successful reservation contains a refusal.",
                ),
              )
            }
            return { kind: "replayed" as const, receipt: result }
          }

          const offerRows = yield* db
            .select()
            .from(outerExecutionSurfaceOfferFences)
            .where(
              eq(
                outerExecutionSurfaceOfferFences.offerId,
                request.offer.offerId,
              ),
            )
            .limit(1)
          const offer = offerRows[0]
          if (
            !offer ||
            offer.targetComputerId !==
              request.offer.targetComputer.computerId ||
            !leaseFenceAdmits(
              offerFence(request.offer.generation),
              offerFence(offer.generation),
            ) ||
            offer.payloadSha256 !== request.offer.payloadSha256
          ) {
            return yield* Effect.fail(
              repositoryError(
                "stale_offer",
                "The signed offer is not the target's current immutable generation.",
              ),
            )
          }
          if (!leaseHeldAt(offer, receipt.issuedAt)) {
            return yield* Effect.fail(
              repositoryError(
                "offer_expired",
                "The target-local offer expired before reservation.",
              ),
            )
          }
          const lifecycleRows = yield* db
            .select()
            .from(outerExecutionSurfaceOfferLifecycles)
            .where(
              eq(
                outerExecutionSurfaceOfferLifecycles.offerId,
                request.offer.offerId,
              ),
            )
            .limit(1)
          const lifecycle = lifecycleRows[0]
          if (
            lifecycle &&
            (lifecycle.status !== "active" ||
              lifecycle.currentOfferGeneration !== request.offer.generation ||
              !leaseHeldAt(
                { expiresAt: lifecycle.observationExpiresAt },
                receipt.issuedAt,
              ) ||
              !leaseHeldAt(
                { expiresAt: lifecycle.presenceExpiresAt },
                receipt.issuedAt,
              ))
          ) {
            return yield* Effect.fail(
              repositoryError(
                "stale_offer",
                "The target-local observation or presence generation is no longer current.",
              ),
            )
          }
          if (
            receipt.offer.confinementClass === undefined &&
            (request.offer.profile.confinementClass === "vm_confined" ||
              receipt.offer.runtimePackSupplyBoundary === "place_guest" ||
              request.offer.profile.runtimePackSupplyBoundary === "place_guest")
          ) {
            return yield* Effect.fail(
              repositoryError(
                "invalid_document",
                "A VM or place-guest reservation receipt must carry the signed offer's confinement class.",
              ),
            )
          }
          if (
            receipt.offer.confinementClass !== undefined &&
            receipt.offer.confinementClass !==
              request.offer.profile.confinementClass
          ) {
            return yield* Effect.fail(
              repositoryError(
                "invalid_document",
                "The reservation receipt must carry the signed offer's confinement class.",
              ),
            )
          }
          if (receipt.expiresAt <= receipt.issuedAt) {
            return yield* Effect.fail(
              repositoryError(
                "reservation_expired",
                "The reservation expiry does not authorize a live interval.",
              ),
            )
          }

          yield* db
            .update(outerExecutionSurfaceReservations)
            .set({ status: "expired", updatedAt: receipt.issuedAt })
            .where(
              and(
                eq(outerExecutionSurfaceReservations.status, "active"),
                lte(
                  outerExecutionSurfaceReservations.expiresAt,
                  receipt.issuedAt,
                ),
              ),
            )
            .run()
          const operationRows = yield* db
            .select({
              requestContentAddress:
                outerExecutionSurfaceReservations.requestContentAddress,
            })
            .from(outerExecutionSurfaceReservations)
            .where(
              and(
                eq(
                  outerExecutionSurfaceReservations.operationHash,
                  request.binding.operationRef.operationHash,
                ),
                eq(outerExecutionSurfaceReservations.status, "active"),
              ),
            )
            .limit(1)
          if (operationRows[0]) {
            return yield* Effect.fail(
              repositoryError(
                "idempotency_conflict",
                "The exact Attempt operation already owns a live surface reservation.",
              ),
            )
          }
          const used = yield* activeAttemptSlots({
            database,
            host: {
              computerId: request.offer.targetComputer.computerId,
              placeId: request.offer.profile.place.placeId,
            },
            at: receipt.issuedAt,
          })
          const resources = request.resources
          const jobRoom = request.reservationId.startsWith("declared-job:")
            ? yield* declaredJobRoom(
                database,
                request.offer,
                resources,
                receipt.issuedAt,
              )
            : undefined
          if (
            jobRoom === 0 ||
            (offer.attempts !== null &&
              used + resources.concurrentAttempts > offer.attempts) ||
            resources.maximumDurationMs > offer.maximumAttemptDurationMs
          ) {
            return yield* Effect.fail(
              repositoryError(
                "capacity_overcommitted",
                "The host has no room for another Attempt in this place.",
              ),
            )
          }
          const reservation = {
            reservationId: receipt.reservationId,
            idempotencyKey: receipt.idempotencyKey,
            requestContentAddress: receipt.requestContentAddress,
            receiptContentAddress: receipt.receiptContentAddress,
            proposalContentAddress: receipt.proposalContentAddress,
            bindingContentAddress: receipt.bindingContentAddress,
            targetComputerId: receipt.offer.targetComputer.computerId,
            offerId: receipt.offer.offerId,
            offerGeneration: receipt.offer.generation,
            offerPayloadSha256: receipt.offer.payloadSha256,
            confinementClass: receipt.offer.confinementClass ?? null,
            operationHash: receipt.operationRef.operationHash,
            attemptId: receipt.operationRef.attemptId,
            taskSeatId: receipt.taskSeat.seatId,
            taskSeatEpoch: receipt.taskSeat.epoch,
            lawFrontierDigest: receipt.taskSeat.lawFrontier.lawFrontierDigest,
            cpuMillis: receipt.resources.cpuMillis,
            memoryBytes: receipt.resources.memoryBytes,
            storageBytes: receipt.resources.storageBytes,
            concurrentAttempts: receipt.resources.concurrentAttempts,
            maximumDurationMs: receipt.resources.maximumDurationMs,
            status: "active",
            requestJson: JSON.stringify(request),
            receiptJson: JSON.stringify(receipt),
            issuedAt: receipt.issuedAt,
            expiresAt: receipt.expiresAt,
            updatedAt: receipt.issuedAt,
          }
          yield* db
            .insert(outerExecutionSurfaceReservations)
            .values(reservation)
            .run()
          if (!request.reservationId.startsWith("declared-job:"))
            yield* db
              .insert(outerExecutionSurfaceSeatResources)
              .values({
                taskSeatId: receipt.taskSeat.seatId,
                taskId: receipt.operationRef.taskId,
                cpuMillis: receipt.resources.cpuMillis,
                memoryBytes: receipt.resources.memoryBytes,
                storageBytes: receipt.resources.storageBytes,
                concurrentAttempts: receipt.resources.concurrentAttempts,
                recordedAt: receipt.issuedAt,
              })
              .onConflictDoNothing()
              .run()
          return { kind: "reserved" as const, receipt }
        }),
        database,
      ).pipe(
        mapRepositoryError("Execution-surface capacity could not be reserved."),
      )

    const listCurrentOffers: SurfacePlacementRepositoryApi["listCurrentOffers"] =
      ({ lawFrontierDigest, observedAt, limit }) => {
        const observedAtEpoch = Date.parse(observedAt)
        if (
          lawFrontierDigest.length === 0 ||
          !Number.isFinite(observedAtEpoch) ||
          new Date(observedAtEpoch).toISOString() !== observedAt ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 256
        ) {
          return Effect.fail(
            repositoryError(
              "invalid_document",
              "Current execution-surface discovery requires one exact frontier, canonical instant, and bounded limit.",
            ),
          )
        }
        return db
          .select({ offerJson: outerExecutionSurfaceOfferFences.offerJson })
          .from(outerExecutionSurfaceOfferFences)
          .leftJoin(
            outerExecutionSurfaceOfferLifecycles,
            eq(
              outerExecutionSurfaceOfferLifecycles.offerId,
              outerExecutionSurfaceOfferFences.offerId,
            ),
          )
          .where(
            and(
              eq(
                outerExecutionSurfaceOfferFences.lawFrontierDigest,
                lawFrontierDigest,
              ),
              lte(outerExecutionSurfaceOfferFences.issuedAt, observedAt),
              gt(outerExecutionSurfaceOfferFences.expiresAt, observedAt),
              or(
                isNull(outerExecutionSurfaceOfferLifecycles.offerId),
                and(
                  eq(outerExecutionSurfaceOfferLifecycles.status, "active"),
                  eq(
                    outerExecutionSurfaceOfferLifecycles.currentOfferGeneration,
                    outerExecutionSurfaceOfferFences.generation,
                  ),
                  gt(
                    outerExecutionSurfaceOfferLifecycles.observationExpiresAt,
                    observedAt,
                  ),
                  gt(
                    outerExecutionSurfaceOfferLifecycles.presenceExpiresAt,
                    observedAt,
                  ),
                ),
              ),
            ),
          )
          .orderBy(
            asc(outerExecutionSurfaceOfferFences.offerId),
            asc(outerExecutionSurfaceOfferFences.generation),
          )
          .limit(limit + 1)
          .pipe(
            Effect.flatMap((rows) =>
              rows.length > limit
                ? Effect.fail(
                    repositoryError(
                      "conflict",
                      "Current execution-surface discovery exceeded its bounded candidate set.",
                    ),
                  )
                : Effect.forEach(rows, ({ offerJson }) =>
                    decodeJson(
                      offerJson,
                      decodeExecutionSurfaceOffer,
                      "execution-surface offer",
                    ),
                  ),
            ),
            mapRepositoryError(
              "Current execution-surface offers could not be discovered.",
            ),
          )
      }

    const reservationRows = (reservationId: string) =>
      keptReservationRows(database).read(
        reservationId,
        "",
        db
          .select({
            requestJson: outerExecutionSurfaceReservations.requestJson,
            receiptJson: outerExecutionSurfaceReservations.receiptJson,
            confinementClass:
              outerExecutionSurfaceReservations.confinementClass,
          })
          .from(outerExecutionSurfaceReservations)
          .where(
            eq(outerExecutionSurfaceReservations.reservationId, reservationId),
          )
          .limit(1),
      )

    const getReservation: SurfacePlacementRepositoryApi["getReservation"] = (
      reservationId,
    ) =>
      reservationRows(reservationId).pipe(
        Effect.flatMap((rows) => {
          const row = rows[0]
          return row
            ? decodeJson(
                row.receiptJson,
                decodeExecutionSurfaceReservationResult,
                "execution-surface reservation receipt",
              ).pipe(
                Effect.flatMap((result) =>
                  result.kind !== "reserved"
                    ? Effect.fail(
                        repositoryError(
                          "invalid_document",
                          "A reservation row cannot contain a refusal.",
                        ),
                      )
                    : (result.offer.confinementClass ?? null) !==
                        row.confinementClass
                      ? Effect.fail(
                          repositoryError(
                            "invalid_document",
                            "A reservation row's confinement class differs from its receipt.",
                          ),
                        )
                      : Effect.succeed(result),
                ),
              )
            : Effect.succeed(null)
        }),
        mapRepositoryError("Execution-surface reservation could not be read."),
      )

    const getReservationRequest: SurfacePlacementRepositoryApi["getReservationRequest"] =
      (reservationId) =>
        reservationRows(reservationId).pipe(
          Effect.flatMap((rows) =>
            rows[0]
              ? decodeJson(
                  rows[0].requestJson,
                  decodeExecutionSurfaceReservationRequest,
                  "execution-surface reservation request",
                )
              : Effect.succeed(null),
          ),
          mapRepositoryError(
            "Execution-surface reservation request could not be read.",
          ),
        )

    return SurfacePlacementRepository.of({
      recordOffer,
      claimLocalOfferGateway,
      publishLocalOffers,
      withdrawLocalOffers,
      forgetLapsedLocalOffers,
      listCurrentOffers,
      reserve,
      getReservation,
      getReservationRequest,
      getTaskSeatResources: (seatId) =>
        db
          .select({
            taskId: outerExecutionSurfaceSeatResources.taskId,
            cpuMillis: outerExecutionSurfaceSeatResources.cpuMillis,
            memoryBytes: outerExecutionSurfaceSeatResources.memoryBytes,
            storageBytes: outerExecutionSurfaceSeatResources.storageBytes,
            concurrentAttempts:
              outerExecutionSurfaceSeatResources.concurrentAttempts,
          })
          .from(outerExecutionSurfaceSeatResources)
          .where(eq(outerExecutionSurfaceSeatResources.taskSeatId, seatId))
          .limit(1)
          .pipe(
            Effect.map((rows) => {
              const row = rows[0]
              return row === undefined
                ? null
                : {
                    taskId: row.taskId,
                    resources: {
                      cpuMillis: row.cpuMillis,
                      memoryBytes: row.memoryBytes,
                      storageBytes: row.storageBytes,
                      concurrentAttempts: row.concurrentAttempts,
                    },
                  }
            }),
            mapRepositoryError(
              "Task seat resource baseline could not be read.",
            ),
          ),
      release: (input) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const rows = yield* db
              .select({
                requestContentAddress:
                  outerExecutionSurfaceReservations.requestContentAddress,
                status: outerExecutionSurfaceReservations.status,
                lawFrontierDigest:
                  outerExecutionSurfaceReservations.lawFrontierDigest,
                issuedAt: outerExecutionSurfaceReservations.issuedAt,
                offerId: outerExecutionSurfaceReservations.offerId,
                offerLifecycle: outerExecutionSurfaceOfferLifecycles.offerId,
              })
              .from(outerExecutionSurfaceReservations)
              .leftJoin(
                outerExecutionSurfaceOfferLifecycles,
                eq(
                  outerExecutionSurfaceOfferLifecycles.offerId,
                  outerExecutionSurfaceReservations.offerId,
                ),
              )
              .where(
                eq(
                  outerExecutionSurfaceReservations.reservationId,
                  input.reservationId,
                ),
              )
              .limit(1)
            const current = rows[0]
            if (!current) return yield* Effect.void
            if (current.requestContentAddress !== input.requestContentAddress) {
              return yield* Effect.fail(
                repositoryError(
                  "conflict",
                  "Execution-surface reservation release has a substituted request identity.",
                ),
              )
            }
            yield* db
              .delete(outerExecutionSurfaceReservations)
              .where(
                eq(
                  outerExecutionSurfaceReservations.reservationId,
                  input.reservationId,
                ),
              )
              .run()
            const unpinned =
              current.offerLifecycle === null ? [current.offerId] : []
            if (current.status !== "active")
              return yield* forgetLapsedWithdrawnOffers({
                at: input.releasedAt,
                unpinned,
              })
            const served = yield* db
              .select({
                offerId: outerExecutionSurfaceOfferLifecycles.offerId,
                currentOfferGeneration:
                  outerExecutionSurfaceOfferLifecycles.currentOfferGeneration,
                gatewayGeneration:
                  outerExecutionSurfaceOfferLifecycles.gatewayGeneration,
              })
              .from(outerExecutionSurfaceOfferLifecycles)
              .innerJoin(
                outerExecutionSurfaceOfferFences,
                eq(
                  outerExecutionSurfaceOfferFences.offerId,
                  outerExecutionSurfaceOfferLifecycles.offerId,
                ),
              )
              .innerJoin(
                outerExecutionSurfaceGatewayGenerations,
                and(
                  eq(
                    outerExecutionSurfaceGatewayGenerations.authorityId,
                    outerExecutionSurfaceOfferLifecycles.authorityId,
                  ),
                  eq(
                    outerExecutionSurfaceGatewayGenerations.generation,
                    outerExecutionSurfaceOfferLifecycles.gatewayGeneration,
                  ),
                ),
              )
              .where(
                and(
                  eq(outerExecutionSurfaceOfferLifecycles.status, "active"),
                  eq(
                    outerExecutionSurfaceOfferFences.lawFrontierDigest,
                    current.lawFrontierDigest,
                  ),
                  lte(
                    outerExecutionSurfaceOfferLifecycles.updatedAt,
                    current.issuedAt,
                  ),
                ),
              )
            yield* withdrawOfferRows({
              rows: served,
              reason: "reservation_released",
              withdrawnAt: input.releasedAt,
            })
            return yield* forgetLapsedWithdrawnOffers({
              at: input.releasedAt,
              unpinned,
            })
          }),
          database,
        ).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          mapRepositoryError(
            "Execution-surface reservation could not be released.",
          ),
        ),
    })
  }),
)
