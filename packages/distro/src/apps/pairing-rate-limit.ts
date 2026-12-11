import { Option, Schema } from "effect"
import { HttpServerResponse } from "effect/http"
import { headersFor } from "../gateway/http/responses.js"
import type { GatewayRouteContext } from "../gateway/http/routes/context.js"

const DEFAULT_MAX_OUTSTANDING_PAIR_REQUESTS = 20
const DEFAULT_PAIR_POLL_WINDOW_MS = 60_000
const DEFAULT_PAIR_POLL_MAX_ATTEMPTS = 20

const PAIRING_CAP_TRIP_SIGNAL_THRESHOLD = 3

type PairingRateLimitConfig = {
  readonly label: string
  readonly errorTag: string
  readonly maxOutstandingEnv: string
  readonly pollWindowMsEnv: string
  readonly pollMaxAttemptsEnv: string
}

type PairingRateLimitState = {
  readonly outstandingPairRequests: Map<string, number>
  readonly pairPollAttempts: Map<
    string,
    { readonly resetAtMs: number; readonly count: number }
  >
  readonly pairingCapTrips: Map<string, number>
}

export const COMPUTER_PAIRING_RATE_LIMIT_CONFIG: PairingRateLimitConfig = {
  label: "computer",
  errorTag: "ComputerPairingRateLimitError",
  maxOutstandingEnv: "OUTER_GATEWAY_COMPUTER_PAIRING_MAX_OUTSTANDING_REQUESTS",
  pollWindowMsEnv: "OUTER_GATEWAY_COMPUTER_PAIRING_POLL_WINDOW_MS",
  pollMaxAttemptsEnv: "OUTER_GATEWAY_COMPUTER_PAIRING_POLL_MAX_ATTEMPTS",
}

export function createPairingRateLimitState(): PairingRateLimitState {
  return {
    outstandingPairRequests: new Map(),
    pairPollAttempts: new Map(),
    pairingCapTrips: new Map(),
  }
}

function record(value: unknown): Schema.JsonObject {
  const decoded = Schema.decodeUnknownOption(Schema.JsonObject)(value)
  return Option.getOrElse(decoded, () => ({}))
}

function positiveIntegerFromEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]?.trim())
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

function maxOutstandingPairRequests(config: PairingRateLimitConfig): number {
  return positiveIntegerFromEnv(
    config.maxOutstandingEnv,
    DEFAULT_MAX_OUTSTANDING_PAIR_REQUESTS,
  )
}

function pairPollWindowMs(config: PairingRateLimitConfig): number {
  return positiveIntegerFromEnv(
    config.pollWindowMsEnv,
    DEFAULT_PAIR_POLL_WINDOW_MS,
  )
}

function pairPollMaxAttempts(config: PairingRateLimitConfig): number {
  return positiveIntegerFromEnv(
    config.pollMaxAttemptsEnv,
    DEFAULT_PAIR_POLL_MAX_ATTEMPTS,
  )
}

function recordString(value: Schema.JsonObject, key: string): string {
  const field = value[key]
  return Schema.is(Schema.String)(field) ? field.trim() : ""
}

function retryAfterSeconds(resetAtMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((resetAtMs - nowMs) / 1_000))
}

function recordPairingCapTrip(input: {
  readonly state: PairingRateLimitState
  readonly config: PairingRateLimitConfig
  readonly kind: "outstanding_pair_requests" | "pair_poll_attempts"
  readonly pairingId?: string
  readonly count?: number
}): void {
  const nextCount = (input.state.pairingCapTrips.get(input.kind) ?? 0) + 1
  input.state.pairingCapTrips.set(input.kind, nextCount)
  if (nextCount !== PAIRING_CAP_TRIP_SIGNAL_THRESHOLD) return
  console.warn(
    `[gateway] ${input.config.label} pairing abuse cap tripped repeatedly`,
    input,
  )
}

function pairingRateLimitResponse(
  context: Pick<GatewayRouteContext, "options" | "request">,
  config: PairingRateLimitConfig,
  input: {
    readonly message: string
    readonly retryAfterSeconds?: number
    readonly details?: Schema.JsonObject
  },
) {
  return HttpServerResponse.jsonUnsafe(
    {
      _tag: config.errorTag,
      name: config.errorTag,
      data: {
        message: input.message,
        ...(input.details ? { details: input.details } : {}),
      },
    },
    {
      status: 429,
      headers: {
        ...headersFor(context.request, context.options),
        ...(input.retryAfterSeconds
          ? { "retry-after": String(input.retryAfterSeconds) }
          : {}),
      },
    },
  )
}

function pruneOutstandingPairRequests(
  state: PairingRateLimitState,
  nowMs: number,
): void {
  for (const [pairingId, expiresAtMs] of state.outstandingPairRequests) {
    if (expiresAtMs <= nowMs) {
      state.outstandingPairRequests.delete(pairingId)
    }
  }
}

export function outstandingPairRequestLimitResponse(input: {
  readonly context: Pick<GatewayRouteContext, "options" | "request">
  readonly state: PairingRateLimitState
  readonly config: PairingRateLimitConfig
  readonly nowMs: number
}) {
  pruneOutstandingPairRequests(input.state, input.nowMs)
  const limit = maxOutstandingPairRequests(input.config)
  if (input.state.outstandingPairRequests.size < limit) return null
  recordPairingCapTrip({
    state: input.state,
    config: input.config,
    kind: "outstanding_pair_requests",
    count: input.state.outstandingPairRequests.size,
  })
  return pairingRateLimitResponse(input.context, input.config, {
    message: `Too many ${input.config.label} pairing requests are awaiting approval.`,
    details: {
      limit,
      outstanding: input.state.outstandingPairRequests.size,
    },
  })
}

export function trackPairRequest(input: {
  readonly state: PairingRateLimitState
  readonly result: unknown
  readonly nowMs: number
}): void {
  const result = record(input.result)
  const request = record(result.request ?? result.pairing)
  const pairingId = recordString(request, "id")
  if (!pairingId) return

  const status = recordString(request, "status")
  if (status && status !== "pending") {
    input.state.outstandingPairRequests.delete(pairingId)
    return
  }

  const expiresAt = Date.parse(recordString(request, "expiresAt"))
  input.state.outstandingPairRequests.set(
    pairingId,
    Number.isFinite(expiresAt)
      ? expiresAt
      : input.nowMs + DEFAULT_PAIR_POLL_WINDOW_MS,
  )
}

const MAX_PAIR_POLL_TRACKED_ENTRIES = 4_096

function prunePairPollAttempts(
  attempts: Map<string, { readonly resetAtMs: number; readonly count: number }>,
  nowMs: number,
) {
  for (const [key, entry] of attempts) {
    if (entry.resetAtMs <= nowMs) {
      attempts.delete(key)
    }
  }
}

export function pairPollLimitResponse(input: {
  readonly context: Pick<GatewayRouteContext, "options" | "request">
  readonly state: PairingRateLimitState
  readonly config: PairingRateLimitConfig
  readonly pairingId: string
  readonly nowMs: number
}) {
  if (input.state.pairPollAttempts.size >= MAX_PAIR_POLL_TRACKED_ENTRIES) {
    prunePairPollAttempts(input.state.pairPollAttempts, input.nowMs)
  }
  const current = input.state.pairPollAttempts.get(input.pairingId)
  const windowMs = pairPollWindowMs(input.config)
  const maxAttempts = pairPollMaxAttempts(input.config)
  if (!current || current.resetAtMs <= input.nowMs) {
    if (
      !current &&
      input.state.pairPollAttempts.size >= MAX_PAIR_POLL_TRACKED_ENTRIES
    ) {
      return pairingRateLimitResponse(input.context, input.config, {
        message: `Too many ${input.config.label} pairing poll attempts.`,
        retryAfterSeconds: Math.max(1, Math.ceil(windowMs / 1000)),
      })
    }
    input.state.pairPollAttempts.delete(input.pairingId)
    input.state.pairPollAttempts.set(input.pairingId, {
      resetAtMs: input.nowMs + windowMs,
      count: 1,
    })
    return null
  }

  if (current.count >= maxAttempts) {
    recordPairingCapTrip({
      state: input.state,
      config: input.config,
      kind: "pair_poll_attempts",
      pairingId: input.pairingId,
      count: current.count,
    })
    return pairingRateLimitResponse(input.context, input.config, {
      message: `Too many ${input.config.label} pairing poll attempts.`,
      retryAfterSeconds: retryAfterSeconds(current.resetAtMs, input.nowMs),
      details: {
        pairingId: input.pairingId,
        limit: maxAttempts,
      },
    })
  }

  input.state.pairPollAttempts.set(input.pairingId, {
    resetAtMs: current.resetAtMs,
    count: current.count + 1,
  })
  return null
}
