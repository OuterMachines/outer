import { Schema } from "effect"
import {
  type RuntimeUserRuntimeRecord,
  RuntimeUserRuntimeRecordSchema,
} from "../../gateway/http/types.js"
import { nowIso } from "../../shared/time.js"

const DEFAULT_HEARTBEAT_STALE_MS = 45_000
const DEFAULT_TRANSITION_STALE_MS = 120_000
const DEFAULT_BASE_BACKOFF_MS = 2_000
const DEFAULT_MAX_BACKOFF_MS = 300_000
const DEFAULT_MAX_CRASHES_PER_WINDOW = 8
const DEFAULT_CRASH_WINDOW_MS = 15 * 60 * 1000
const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000
const DEFAULT_STABLE_RESET_MS = 15 * 60 * 1000

const CrashTimestampsSchema = Schema.Array(Schema.Number)

const decodeUserRuntime = Schema.decodeUnknownSync(
  RuntimeUserRuntimeRecordSchema,
)
const decodeCrashTimestampsJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(CrashTimestampsSchema),
)

function configuredHeartbeatStaleMs(): number {
  const raw = process.env.OUTER_USER_RUNTIME_HEARTBEAT_STALE_MS?.trim()
  const value = raw ? Number(raw) : NaN
  return Number.isFinite(value) && value > 0
    ? value
    : DEFAULT_HEARTBEAT_STALE_MS
}

function configuredTransitionStaleMs(): number {
  const raw = process.env.OUTER_USER_RUNTIME_TRANSITION_STALE_MS?.trim()
  const value = raw ? Number(raw) : NaN
  return Number.isFinite(value) && value > 0
    ? value
    : DEFAULT_TRANSITION_STALE_MS
}

function configuredPositiveNumber(envName: string, fallback: number): number {
  const raw = process.env[envName]?.trim()
  const value = raw ? Number(raw) : NaN
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

function isoFromMs(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString()
}

function parseRuntimeCrashTimestamps(
  record: RuntimeUserRuntimeRecord,
): ReadonlyArray<number> {
  if (!record.crashTimestampsJson) return []
  try {
    return decodeCrashTimestampsJson(record.crashTimestampsJson).filter(
      (timestamp) => Number.isFinite(timestamp),
    )
  } catch {
    return []
  }
}

export function isRuntimeRestartBackoffActive(
  record: RuntimeUserRuntimeRecord,
  nowMs = Date.now(),
): boolean {
  if (!record.restartAfterAt) return false
  const restartAtMs = Date.parse(record.restartAfterAt)
  return Number.isFinite(restartAtMs) && nowMs < restartAtMs
}

type RuntimeRestartPlan = {
  readonly restartCount: number
  readonly crashTimestamps: ReadonlyArray<number>
  readonly restartAfterAt: string | null
  readonly delayMs: number
  readonly kind: "cooldown" | "restart"
}

function computeRuntimeRestartPlan(input: {
  readonly record: RuntimeUserRuntimeRecord
  readonly nowMs?: number
  readonly random?: () => number
}): RuntimeRestartPlan {
  const nowMs = input.nowMs ?? Date.now()
  const startedAtMs = Date.parse(input.record.startedAt ?? "")
  const stableResetMs = configuredPositiveNumber(
    "OUTER_USER_RUNTIME_STABLE_RESET_MS",
    DEFAULT_STABLE_RESET_MS,
  )
  const resetCounters =
    Number.isFinite(startedAtMs) && nowMs - startedAtMs >= stableResetMs
  const restartCount = resetCounters
    ? 1
    : Math.max(1, input.record.restartCount)
  const crashWindowMs = configuredPositiveNumber(
    "OUTER_USER_RUNTIME_CRASH_WINDOW_MS",
    DEFAULT_CRASH_WINDOW_MS,
  )
  const cutoff = nowMs - crashWindowMs
  const crashTimestamps = parseRuntimeCrashTimestamps(input.record)
    .filter((timestamp) => timestamp >= cutoff)
    .concat(nowMs)
  const maxCrashesPerWindow = configuredPositiveNumber(
    "OUTER_USER_RUNTIME_MAX_CRASHES_PER_WINDOW",
    DEFAULT_MAX_CRASHES_PER_WINDOW,
  )

  if (crashTimestamps.length > maxCrashesPerWindow) {
    const cooldownMs = configuredPositiveNumber(
      "OUTER_USER_RUNTIME_COOLDOWN_MS",
      DEFAULT_COOLDOWN_MS,
    )
    const restartAtMs = nowMs + cooldownMs
    return {
      restartCount,
      crashTimestamps,
      restartAfterAt: isoFromMs(restartAtMs),
      delayMs: Math.max(0, restartAtMs - nowMs),
      kind: "cooldown",
    }
  }

  const baseBackoffMs = configuredPositiveNumber(
    "OUTER_USER_RUNTIME_BASE_BACKOFF_MS",
    DEFAULT_BASE_BACKOFF_MS,
  )
  const maxBackoffMs = configuredPositiveNumber(
    "OUTER_USER_RUNTIME_MAX_BACKOFF_MS",
    DEFAULT_MAX_BACKOFF_MS,
  )
  const safeAttempt = Math.max(1, restartCount)
  const cap = Math.min(maxBackoffMs, baseBackoffMs * 2 ** (safeAttempt - 1))
  const jitter = Math.max(0, Math.min(1, (input.random ?? Math.random)()))
  const delayMs = Math.floor(jitter * cap)
  return {
    restartCount,
    crashTimestamps,
    restartAfterAt: isoFromMs(nowMs + delayMs),
    delayMs,
    kind: "restart",
  }
}

export function isRuntimeHeartbeatStale(
  record: RuntimeUserRuntimeRecord,
  nowMs = Date.now(),
): boolean {
  if (!record.ready) return false
  if (record.socketClientKind !== "runtime") return false
  const heartbeatMs = Date.parse(record.heartbeatAt ?? record.updatedAt)
  if (!Number.isFinite(heartbeatMs)) return false
  return nowMs - heartbeatMs > configuredHeartbeatStaleMs()
}

export function isRuntimeTransitionStale(
  record: RuntimeUserRuntimeRecord,
  nowMs = Date.now(),
): boolean {
  if (record.ready) return false
  if (
    record.lifecycleState !== "starting" &&
    record.lifecycleState !== "refreshing"
  ) {
    return false
  }
  const updatedMs = Date.parse(
    record.heartbeatAt ?? record.updatedAt ?? record.startedAt ?? "",
  )
  if (!Number.isFinite(updatedMs)) return false
  return nowMs - updatedMs > configuredTransitionStaleMs()
}

export function staleRuntimeRecord(
  record: RuntimeUserRuntimeRecord,
): RuntimeUserRuntimeRecord {
  const now = nowIso()
  const restartPlan = computeRuntimeRestartPlan({ record })
  return decodeUserRuntime({
    ...record,
    ready: false,
    lifecycleState: "error",
    stoppedAt: now,
    updatedAt: now,
    stopReason: "stale_heartbeat",
    socketConnectionId: null,
    socketClientKind: null,
    socketDisconnectedAt: now,
    restartCount: restartPlan.restartCount,
    restartAfterAt: restartPlan.restartAfterAt,
    crashTimestampsJson: JSON.stringify(restartPlan.crashTimestamps),
    lastError:
      restartPlan.kind === "cooldown"
        ? "Runtime heartbeat stale; restart cooldown active"
        : "Runtime heartbeat stale",
  })
}

export function failedRuntimeRecord(input: {
  readonly record: RuntimeUserRuntimeRecord
  readonly stopReason: string
  readonly error: string
}): RuntimeUserRuntimeRecord {
  const now = nowIso()
  const restartPlan = computeRuntimeRestartPlan({ record: input.record })
  return decodeUserRuntime({
    ...input.record,
    ready: false,
    lifecycleState: "error",
    stoppedAt: now,
    updatedAt: now,
    stopReason: input.stopReason,
    socketConnectionId: null,
    socketClientKind: null,
    socketDisconnectedAt: now,
    restartCount: restartPlan.restartCount,
    restartAfterAt: restartPlan.restartAfterAt,
    crashTimestampsJson: JSON.stringify(restartPlan.crashTimestamps),
    lastError:
      restartPlan.kind === "cooldown"
        ? `${input.error}; restart cooldown active`
        : input.error,
  })
}
