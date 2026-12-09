import { Schema } from "effect"
import {
  type RuntimeUserRuntimeRecord,
  RuntimeUserRuntimeRecordSchema,
} from "../../gateway/http/types.js"
import { nowIso } from "../../shared/time.js"

const decodeUserRuntime = Schema.decodeUnknownSync(
  RuntimeUserRuntimeRecordSchema,
)

export function runtimeCanReceiveHeartbeat(
  record: RuntimeUserRuntimeRecord,
): boolean {
  return (
    record.lifecycleState === "starting" ||
    record.lifecycleState === "refreshing" ||
    record.lifecycleState === "ready"
  )
}

export function runtimeCanAcceptReadyReport(input: {
  readonly record: RuntimeUserRuntimeRecord
  readonly runtimeInstanceId: string
}): boolean {
  return (
    runtimeCanReceiveHeartbeat(input.record) &&
    input.record.runtimeInstanceId === input.runtimeInstanceId
  )
}

export function startingRuntimeRecord(input: {
  readonly record: RuntimeUserRuntimeRecord
  readonly runtimeInstanceId: string
  readonly reason: string | null
  readonly restartCount: number
  readonly now?: string
}): RuntimeUserRuntimeRecord {
  const now = input.now ?? nowIso()
  return decodeUserRuntime({
    ...input.record,
    runtimeInstanceId: input.runtimeInstanceId,
    ready: false,
    lifecycleState: "starting",
    startedAt: now,
    stoppedAt: null,
    heartbeatAt: null,
    updatedAt: now,
    refreshReason: input.reason,
    stopReason: null,
    socketConnectionId: null,
    socketClientKind: null,
    socketConnectedAt: null,
    socketDisconnectedAt: null,
    restartCount: input.restartCount,
    restartAfterAt: null,
    lastError: null,
  })
}

export function readyRuntimeRecord(input: {
  readonly record: RuntimeUserRuntimeRecord
  readonly runtimeInstanceId: string
  readonly socketConnectionId?: string
  readonly socketClientKind?: string | null
  readonly now?: string
}): RuntimeUserRuntimeRecord {
  const now = input.now ?? nowIso()
  return decodeUserRuntime({
    ...input.record,
    runtimeInstanceId: input.runtimeInstanceId,
    ready: true,
    lifecycleState: "ready",
    heartbeatAt: now,
    updatedAt: now,
    socketConnectionId:
      input.socketConnectionId ?? input.record.socketConnectionId ?? null,
    socketClientKind:
      input.socketClientKind ?? input.record.socketClientKind ?? null,
    socketConnectedAt: input.socketConnectionId
      ? now
      : (input.record.socketConnectedAt ?? null),
    socketDisconnectedAt: input.socketConnectionId
      ? null
      : (input.record.socketDisconnectedAt ?? null),
    restartAfterAt: null,
    lastError: null,
  })
}
