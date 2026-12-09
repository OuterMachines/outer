import {
  type UserRuntimeStateSnapshot,
  UserRuntimeStateSnapshotSchema,
} from "@outer/gate"
import { Effect, Schema } from "effect"
import type { RuntimeUserRuntimeRecord } from "../../gateway/http/types.js"
import { RuntimeUserRuntimeRecordSchema } from "../../gateway/http/types.js"
import { nowIso } from "../../shared/time.js"

export function requireRuntimePersonId(personId: string, operation: string) {
  const normalized = personId
  return normalized
    ? Effect.succeed(normalized)
    : Effect.fail(new Error(`${operation} requires a user id.`))
}

export function newRuntimeInstanceId(): string {
  return `runtime:${crypto.randomUUID()}`
}

export const decodeUserRuntime = Schema.decodeUnknownSync(
  RuntimeUserRuntimeRecordSchema,
)

export function toRuntimeSnapshot(
  record: RuntimeUserRuntimeRecord,
): UserRuntimeStateSnapshot {
  return Schema.decodeUnknownSync(UserRuntimeStateSnapshotSchema)({
    personId: record.personId,
    runtimeInstanceId: record.runtimeInstanceId,
    ready: record.ready,
    lifecycleState: record.lifecycleState,
    heartbeatAt: record.heartbeatAt,
    startedAt: record.startedAt,
    stoppedAt: record.stoppedAt ?? null,
    updatedAt: record.updatedAt,
    refreshReason: record.refreshReason,
    stopReason: record.stopReason ?? null,
    socketConnectionId: record.socketConnectionId ?? null,
    socketClientKind: record.socketClientKind ?? null,
    socketConnectedAt: record.socketConnectedAt ?? null,
    socketDisconnectedAt: record.socketDisconnectedAt ?? null,
    restartCount: record.restartCount,
    restartAfterAt: record.restartAfterAt ?? null,
    lastError: record.lastError,
  })
}

export function newRuntimeRecord(input: {
  readonly personId: string
}): RuntimeUserRuntimeRecord {
  const now = nowIso()
  return decodeUserRuntime({
    personId: input.personId,
    runtimeInstanceId: newRuntimeInstanceId(),
    ready: false,
    lifecycleState: "starting" as const,
    startedAt: now,
    stoppedAt: null,
    heartbeatAt: null,
    updatedAt: now,
    refreshReason: null,
    stopReason: null,
    socketConnectionId: null,
    socketClientKind: null,
    socketConnectedAt: null,
    socketDisconnectedAt: null,
    restartCount: 0,
    restartAfterAt: null,
    crashTimestampsJson: "[]",
    lastError: null,
  })
}

function stoppedRuntimeRecord(input: {
  readonly record: RuntimeUserRuntimeRecord
  readonly reason: string
}): RuntimeUserRuntimeRecord {
  const now = nowIso()
  return decodeUserRuntime({
    ...input.record,
    ready: false,
    lifecycleState: "stopped",
    stoppedAt: now,
    updatedAt: now,
    stopReason: input.reason,
    socketConnectionId: null,
    socketClientKind: null,
    socketDisconnectedAt: now,
    restartAfterAt: null,
  })
}

export function inactiveRuntimeRecord(input: {
  readonly personId: string
  readonly existing?: RuntimeUserRuntimeRecord | null
  readonly reason?: string
}): RuntimeUserRuntimeRecord {
  return stoppedRuntimeRecord({
    record: input.existing ?? newRuntimeRecord({ personId: input.personId }),
    reason: input.reason ?? "user_inactive",
  })
}

export function runtimeStoppedByInactiveUser(
  record: RuntimeUserRuntimeRecord,
): boolean {
  return (
    record.lifecycleState === "stopped" &&
    (record.stopReason === "user_inactive" ||
      record.stopReason === "user_removed")
  )
}

export function shouldClearQueuedRuntimeRefreshes(reason: string): boolean {
  return reason !== "gateway_recovered" && reason !== "gateway_stop"
}
