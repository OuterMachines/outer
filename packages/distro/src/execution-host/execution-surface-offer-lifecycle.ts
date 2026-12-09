import type { ExecutionSurfaceOffer } from "@outer/gate/contracts"
import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import {
  Cause,
  Clock,
  Data,
  Duration,
  Effect,
  Context as EffectContext,
  Layer,
} from "effect"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { ExecutionSurfaceOfferProducer } from "#outer/execution-host/execution-surface-offer-producer"
import { LocalExecutionSurfaceObservation } from "#outer/execution-host/local-execution-surface-observation"
import {
  SurfacePlacementRepository,
  type LocalExecutionSurfaceWithdrawalReason,
} from "#outer/execution-host/surface-placement-repository"

export type ExecutionSurfaceOfferLifecycleApi = {
  readonly refresh: (input: {
    readonly lawFrontierDigest: string
    readonly observedAt: string
  }) => Effect.Effect<
    ReadonlyArray<ExecutionSurfaceOffer>,
    ExecutionSurfaceOfferLifecycleError
  >
}

export class ExecutionSurfaceOfferLifecycle extends EffectContext.Service<
  ExecutionSurfaceOfferLifecycle,
  ExecutionSurfaceOfferLifecycleApi
>()("@outer/distro/ExecutionSurfaceOfferLifecycle") {}

export class ExecutionSurfaceOfferLifecycleError extends Data.TaggedError(
  "ExecutionSurfaceOfferLifecycleError",
)<{
  readonly code:
    | "authority_unavailable"
    | "generation_conflict"
    | "observation_unavailable"
    | "publication_failed"
    | "withdrawal_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

function lifecycleError(
  code: ExecutionSurfaceOfferLifecycleError["code"],
  message: string,
  cause?: unknown,
) {
  return new ExecutionSurfaceOfferLifecycleError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

const LAPSE_MARGIN_MS = 1_000

function currentInstant() {
  return Clock.currentTimeMillis.pipe(
    Effect.map((epoch) => new Date(epoch).toISOString()),
  )
}

export const executionSurfaceOfferLifecycleLayer = Layer.effect(
  ExecutionSurfaceOfferLifecycle,
  Effect.gen(function* () {
    const distribution = yield* ProductDistributionService
    const observer = yield* LocalExecutionSurfaceObservation
    const producer = yield* ExecutionSurfaceOfferProducer
    const repository = yield* SurfacePlacementRepository
    const authority =
      distribution.executionHostPolicy.rules.surfaceOfferAuthority
    if (!authority) {
      return ExecutionSurfaceOfferLifecycle.of({
        refresh: () =>
          Effect.fail(
            lifecycleError(
              "authority_unavailable",
              "The Product has no ratified local execution-surface offer authority.",
            ),
          ),
      })
    }
    const runtimeId = `gateway-runtime:${crypto.randomUUID()}`
    const startedAt = yield* currentInstant()
    const gateway = yield* repository.claimLocalOfferGateway({
      authorityId: authority.authorityId,
      runtimeId,
      startedAt,
    })
    const publishedOn = new Map<
      string,
      { readonly offerIds: ReadonlySet<string>; readonly publishedAt: number }
    >()
    const latestRefresh = new Map<
      string,
      {
        readonly startedAt: number
        readonly observationExpiresAt: number
        readonly published: ReadonlyArray<ExecutionSurfaceOffer>
      }
    >()
    const refreshPermit = yield* makePermitsInTurn(1)
    const background = yield* Effect.scope
    let forgetAt: number | null = null
    let forgetting = false

    const forgetLapsed = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      for (const [lawFrontierDigest, { publishedAt }] of publishedOn)
        if (now - publishedAt > authority.timing.offerLifetimeMs) {
          publishedOn.delete(lawFrontierDigest)
          latestRefresh.delete(lawFrontierDigest)
        }
      yield* repository.forgetLapsedLocalOffers({
        authorityId: authority.authorityId,
        gatewayGeneration: gateway.gatewayGeneration,
        at: new Date(now).toISOString(),
      })
    }).pipe(
      refreshPermit.withPermits(1),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logInfo(
              "Lapsed local offers could not be forgotten; the next refresh or release tries again.",
              { cause: Cause.pretty(cause) },
            ),
      ),
    )

    const forgetWhenLapsed = Effect.gen(function* () {
      while (forgetAt !== null) {
        const now = yield* Clock.currentTimeMillis
        const due = forgetAt
        if (due > now) yield* Effect.sleep(Duration.millis(due - now))
        else {
          forgetAt = null
          yield* forgetLapsed
        }
      }
      forgetting = false
    })

    const forgetOnceLapsed = (at: number) =>
      Effect.suspend(() => {
        forgetAt = Math.max(forgetAt ?? 0, at)
        if (forgetting) return Effect.void
        forgetting = true
        return forgetWhenLapsed.pipe(Effect.forkIn(background), Effect.asVoid)
      })

    const withdraw = (
      reason: LocalExecutionSurfaceWithdrawalReason,
      withdrawnAt: string,
    ) =>
      repository
        .withdrawLocalOffers({
          authorityId: authority.authorityId,
          gatewayGeneration: gateway.gatewayGeneration,
          offerIds: null,
          reason,
          withdrawnAt,
        })
        .pipe(
          Effect.mapError((cause) =>
            lifecycleError(
              "withdrawal_failed",
              "The local execution-surface offer could not be durably fenced before withdrawal.",
              cause,
            ),
          ),
        )

    const fencedOnFailure =
      (at: string) =>
      <A, E>(published: Effect.Effect<A, E>) =>
        published.pipe(
          Effect.catch((cause) =>
            Effect.sync(() => latestRefresh.clear()).pipe(
              Effect.andThen(withdraw("observation_stale", at)),
              Effect.andThen(
                Effect.fail(
                  cause instanceof ExecutionSurfaceOfferLifecycleError
                    ? cause
                    : lifecycleError(
                        "observation_unavailable",
                        "A local-offer source observation failed; every current local offer was fenced.",
                        cause,
                      ),
                ),
              ),
            ),
          ),
        )

    const refresh: ExecutionSurfaceOfferLifecycleApi["refresh"] = (input) =>
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis
        const shared = latestRefresh.get(input.lawFrontierDigest)
        if (
          shared !== undefined &&
          shared.startedAt >= Date.parse(input.observedAt) &&
          shared.observationExpiresAt > startedAt
        ) {
          yield* Effect.annotateCurrentSpan({
            offers: shared.published.length,
            shared: true,
          })
          return shared.published
        }
        const observed = yield* observer
          .observe({
            gatewayGeneration: gateway.gatewayGeneration,
            observedAt: input.observedAt,
          })
          .pipe(fencedOnFailure(input.observedAt))
        const surfaces = yield* observed
          .under(input.lawFrontierDigest)
          .pipe(fencedOnFailure(input.observedAt))
        const now = yield* Clock.currentTimeMillis
        const lapsed = [
          ...(publishedOn.get(input.lawFrontierDigest)?.offerIds ?? []),
        ]
        for (const [
          lawFrontierDigest,
          { offerIds, publishedAt },
        ] of publishedOn)
          if (now - publishedAt > authority.timing.offerLifetimeMs) {
            if (lawFrontierDigest !== input.lawFrontierDigest)
              lapsed.push(...offerIds)
            publishedOn.delete(lawFrontierDigest)
          }
        const nextIds = new Set(surfaces.map(({ offerId }) => offerId))
        const published = yield* repository
          .publishLocalOffers({
            authorityId: authority.authorityId,
            gatewayGeneration: gateway.gatewayGeneration,
            surfaces,
            seal: (surface, generation) =>
              producer.seal({
                observation: {
                  ...surface.observation,
                  offerId: surface.offerId,
                  generation,
                },
                targetComputerId: surface.targetComputerId,
              }),
            retiredOfferIds: lapsed.filter((offerId) => !nextIds.has(offerId)),
            recordedAt: new Date(
              Math.max(Date.parse(observed.observedAt), now),
            ).toISOString(),
          })
          .pipe(
            Effect.mapError((cause) =>
              lifecycleError(
                cause.code === "stale_offer" || cause.code === "conflict"
                  ? "generation_conflict"
                  : "publication_failed",
                "The local execution-surface offers could not be durably published.",
                cause,
              ),
            ),
            fencedOnFailure(input.observedAt),
          )
        publishedOn.set(input.lawFrontierDigest, {
          offerIds: nextIds,
          publishedAt: now,
        })
        for (const [lawFrontierDigest, kept] of latestRefresh)
          if (kept.observationExpiresAt <= now)
            latestRefresh.delete(lawFrontierDigest)
        latestRefresh.set(input.lawFrontierDigest, {
          startedAt,
          observationExpiresAt: Date.parse(observed.observationExpiresAt),
          published,
        })
        yield* forgetOnceLapsed(
          Math.max(
            now + authority.timing.offerLifetimeMs,
            Date.parse(observed.observationExpiresAt),
            ...published.map((offer) => Date.parse(offer.expiresAt)),
          ) + LAPSE_MARGIN_MS,
        )
        yield* Effect.annotateCurrentSpan({ offers: published.length })
        return published
      }).pipe(
        Effect.withSpan("execution-surface.offers.refresh"),
        refreshPermit.withPermits(1),
      )

    yield* forgetOnceLapsed(
      Date.parse(startedAt) +
        authority.timing.offerLifetimeMs +
        LAPSE_MARGIN_MS,
    )
    yield* Effect.addFinalizer(() =>
      currentInstant().pipe(
        Effect.flatMap((withdrawnAt) => withdraw("shutdown", withdrawnAt)),
        Effect.ignore,
      ),
    )
    return ExecutionSurfaceOfferLifecycle.of({ refresh })
  }),
)
