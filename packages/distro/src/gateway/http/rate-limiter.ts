import type { GatewayAuthContext } from "@outer/gate"
import { Clock, Context, Effect, Layer, Ref, Schema } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  isLoopbackRequest,
  requestClientAddress,
} from "#outer/gateway/http/fields"
import { headersFor } from "#outer/gateway/http/responses"
import type { GatewayHttpServerOptions } from "#outer/gateway/http/types"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const PositiveInteger = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

export const RateLimitPolicySchema = Schema.Struct({
  windowMs: PositiveInteger,
  maxRequests: PositiveInteger,
  maxEntriesPerBucket: Schema.optional(PositiveInteger),
})
export type RateLimitPolicy = Schema.Schema.Type<typeof RateLimitPolicySchema>

type RateLimitCheckInput = {
  readonly bucket: string
  readonly clientKey: string
  readonly policy: RateLimitPolicy
}

type RateLimitDecision = {
  readonly allowed: boolean
  readonly bucket: string
  readonly clientKey: string
  readonly limit: number
  readonly remaining: number
  readonly resetAtMs: number
  readonly retryAfterSeconds: number
}

type RateLimiterServiceApi = {
  /**
   * Inspect a bucket without consuming capacity. Security-sensitive routes use
   * this to reject clients that already exhausted a failure budget before
   * performing hash verification or projection work.
   */
  readonly inspect: (
    input: RateLimitCheckInput,
  ) => Effect.Effect<RateLimitDecision>
  readonly check: (
    input: RateLimitCheckInput,
  ) => Effect.Effect<RateLimitDecision>
  readonly sweepStale: () => Effect.Effect<number>
  readonly size: () => Effect.Effect<number>
}

export class RateLimiterService extends Context.Service<
  RateLimiterService,
  RateLimiterServiceApi
>()("@outer/distro/RateLimiterService") {}

type BucketEntry = {
  readonly resetAtMs: number
  readonly count: number
}

type RateLimiterState = ReadonlyMap<string, ReadonlyMap<string, BucketEntry>>

const DEFAULT_MAX_ENTRIES_PER_BUCKET = 10_000

function retryAfterSeconds(resetAtMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((resetAtMs - nowMs) / 1_000))
}

function validateKey(value: string): Effect.Effect<string> {
  return Schema.decodeUnknownEffect(NonEmptyTrimmedString)(value).pipe(
    Effect.orDie,
  )
}

function validatePolicy(
  policy: RateLimitPolicy,
): Effect.Effect<RateLimitPolicy> {
  return Schema.decodeUnknownEffect(RateLimitPolicySchema)(policy).pipe(
    Effect.orDie,
  )
}

function sweepBucket(input: {
  readonly entries: ReadonlyMap<string, BucketEntry>
  readonly nowMs: number
  readonly maxEntriesPerBucket: number
}) {
  let evicted = 0
  const activeEntries: Array<[string, BucketEntry]> = []
  for (const [key, entry] of input.entries.entries()) {
    if (entry.resetAtMs > input.nowMs) {
      activeEntries.push([key, entry])
    } else {
      evicted += 1
    }
  }
  if (activeEntries.length > input.maxEntriesPerBucket) {
    activeEntries.sort(
      ([, left], [, right]) => left.resetAtMs - right.resetAtMs,
    )
    const dropCount = activeEntries.length - input.maxEntriesPerBucket
    evicted += dropCount
    return {
      entries: new Map(activeEntries.slice(dropCount)),
      evicted,
    }
  }
  return { entries: new Map(activeEntries), evicted }
}

function sweepState(input: {
  readonly state: RateLimiterState
  readonly nowMs: number
  readonly maxEntriesPerBucket: number
}) {
  let evicted = 0
  const next = new Map<string, ReadonlyMap<string, BucketEntry>>()

  for (const [bucket, entries] of input.state.entries()) {
    const swept = sweepBucket({
      entries,
      nowMs: input.nowMs,
      maxEntriesPerBucket: input.maxEntriesPerBucket,
    })
    evicted += swept.evicted
    if (swept.entries.size > 0) {
      next.set(bucket, swept.entries)
    }
  }

  return { state: next, evicted }
}

function countEntries(state: RateLimiterState): number {
  let count = 0
  for (const entries of state.values()) {
    count += entries.size
  }
  return count
}

function createDecision(input: {
  readonly allowed: boolean
  readonly bucket: string
  readonly clientKey: string
  readonly limit: number
  readonly count: number
  readonly resetAtMs: number
  readonly nowMs: number
}): RateLimitDecision {
  return {
    allowed: input.allowed,
    bucket: input.bucket,
    clientKey: input.clientKey,
    limit: input.limit,
    remaining: input.allowed ? Math.max(0, input.limit - input.count) : 0,
    resetAtMs: input.resetAtMs,
    retryAfterSeconds: input.allowed
      ? 0
      : retryAfterSeconds(input.resetAtMs, input.nowMs),
  }
}

function createRateLimiterService(
  stateRef: Ref.Ref<RateLimiterState>,
): RateLimiterServiceApi {
  return {
    inspect: (input) =>
      Effect.gen(function* () {
        const bucket = yield* validateKey(input.bucket)
        const clientKey = yield* validateKey(input.clientKey)
        const policy = yield* validatePolicy(input.policy)
        const nowMs = yield* Clock.currentTimeMillis
        return yield* Ref.modify(stateRef, (state) => {
          const existingBucket = state.get(bucket)
          const raw = existingBucket?.get(clientKey)
          const current = raw && raw.resetAtMs > nowMs ? raw : undefined
          const count = current?.count ?? 0
          if (raw && !current && existingBucket) {
            const nextEntries = new Map(existingBucket)
            nextEntries.delete(clientKey)
            const nextState = new Map(state)
            if (nextEntries.size > 0) nextState.set(bucket, nextEntries)
            else nextState.delete(bucket)
            return [
              createDecision({
                allowed: count < policy.maxRequests,
                bucket,
                clientKey,
                limit: policy.maxRequests,
                count,
                resetAtMs: nowMs + policy.windowMs,
                nowMs,
              }),
              nextState,
            ]
          }
          return [
            createDecision({
              allowed: count < policy.maxRequests,
              bucket,
              clientKey,
              limit: policy.maxRequests,
              count,
              resetAtMs: current?.resetAtMs ?? nowMs + policy.windowMs,
              nowMs,
            }),
            state,
          ]
        })
      }),
    check: (input) =>
      Effect.gen(function* () {
        const bucket = yield* validateKey(input.bucket)
        const clientKey = yield* validateKey(input.clientKey)
        const policy = yield* validatePolicy(input.policy)
        const nowMs = yield* Clock.currentTimeMillis
        const maxEntries =
          policy.maxEntriesPerBucket ?? DEFAULT_MAX_ENTRIES_PER_BUCKET
        return yield* Ref.modify(stateRef, (state) => {
          const buckets = new Map(state)
          const existingBucket = buckets.get(bucket)
          const entries =
            existingBucket === undefined
              ? new Map<string, BucketEntry>()
              : existingBucket.size >= maxEntries
                ? sweepBucket({
                    entries: existingBucket,
                    nowMs,
                    maxEntriesPerBucket: Math.max(1, maxEntries - 1),
                  }).entries
                : new Map(existingBucket)
          const raw = entries.get(clientKey)
          const current = raw && raw.resetAtMs > nowMs ? raw : undefined

          if (!current) {
            const resetAtMs = nowMs + policy.windowMs
            entries.set(clientKey, { resetAtMs, count: 1 })
            buckets.set(bucket, entries)
            return [
              createDecision({
                allowed: true,
                bucket,
                clientKey,
                limit: policy.maxRequests,
                count: 1,
                resetAtMs,
                nowMs,
              }),
              buckets,
            ]
          }

          if (current.count >= policy.maxRequests) {
            entries.set(clientKey, current)
            buckets.set(bucket, entries)
            return [
              createDecision({
                allowed: false,
                bucket,
                clientKey,
                limit: policy.maxRequests,
                count: current.count,
                resetAtMs: current.resetAtMs,
                nowMs,
              }),
              buckets,
            ]
          }

          const nextCount = current.count + 1
          entries.set(clientKey, {
            resetAtMs: current.resetAtMs,
            count: nextCount,
          })
          buckets.set(bucket, entries)
          return [
            createDecision({
              allowed: true,
              bucket,
              clientKey,
              limit: policy.maxRequests,
              count: nextCount,
              resetAtMs: current.resetAtMs,
              nowMs,
            }),
            buckets,
          ]
        })
      }),
    sweepStale: () =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        return yield* Ref.modify(stateRef, (state) => {
          const swept = sweepState({
            state,
            nowMs,
            maxEntriesPerBucket: DEFAULT_MAX_ENTRIES_PER_BUCKET,
          })
          return [swept.evicted, swept.state]
        })
      }),
    size: () => Ref.get(stateRef).pipe(Effect.map(countEntries)),
  }
}

export const RateLimiterServiceLive = Layer.effect(
  RateLimiterService,
  Ref.make<RateLimiterState>(new Map()).pipe(
    Effect.map((stateRef) =>
      RateLimiterService.of(createRateLimiterService(stateRef)),
    ),
  ),
)

function rateLimitIpClientKey(
  request: HttpServerRequest.HttpServerRequest,
): string {
  return `ip:${requestClientAddress(request) ?? "unknown"}`
}

function rateLimitPrincipalClientKey(auth: GatewayAuthContext): string {
  return auth.tokenId
    ? `principal:${auth.personId}:${auth.tokenId}`
    : `principal:${auth.personId}`
}

export function rateLimitClientKeys(input: {
  readonly request: HttpServerRequest.HttpServerRequest
  readonly auth: GatewayAuthContext | null
}): ReadonlyArray<string> {
  if (input.auth === null) return [rateLimitIpClientKey(input.request)]
  return isLoopbackRequest(input.request)
    ? [rateLimitPrincipalClientKey(input.auth)]
    : [
        rateLimitIpClientKey(input.request),
        rateLimitPrincipalClientKey(input.auth),
      ]
}

export function rateLimitExceededResponse(input: {
  readonly request: HttpServerRequest.HttpServerRequest
  readonly options: GatewayHttpServerOptions
  readonly decision: RateLimitDecision
  readonly message?: string
}) {
  return HttpServerResponse.jsonUnsafe(
    {
      _tag: "OuterRateLimitError",
      name: "OuterRateLimitError",
      data: {
        message: input.message ?? "Rate limit exceeded",
        bucket: input.decision.bucket,
        retryAfterSeconds: input.decision.retryAfterSeconds,
      },
    },
    {
      status: 429,
      headers: {
        ...headersFor(input.request, input.options),
        "retry-after": String(input.decision.retryAfterSeconds),
      },
    },
  )
}
