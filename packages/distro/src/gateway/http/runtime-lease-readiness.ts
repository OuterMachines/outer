import { type UserRuntimeStateSnapshot, UserRuntimeService } from "@outer/gate"
import { Effect } from "effect"
import { awaitLocalRuntimeStartup } from "#outer/runtime/services/user-runtime-service"

export const RUNTIME_LEASE_NOT_READY_MESSAGE = "User runtime is not ready"

export function startRuntimeForLease(personId: string) {
  return UserRuntimeService.pipe(
    Effect.flatMap((userRuntime) =>
      userRuntime.start({
        personId,
        reason: "runtime_lease",
        reuseExistingInstanceId: true,
      }),
    ),
  )
}

export function startRuntimeOnceStarted(personId: string) {
  return startRuntimeForLease(personId).pipe(
    Effect.flatMap((runtime) =>
      runtimeCanAcceptLease(runtime)
        ? Effect.succeed(runtime)
        : awaitLocalRuntimeStartup(personId).pipe(
            Effect.andThen(startRuntimeForLease(personId)),
          ),
    ),
  )
}

export function runtimeCanAcceptLease(
  runtime: UserRuntimeStateSnapshot,
): boolean {
  return (
    Boolean(runtime.runtimeInstanceId) &&
    runtime.ready &&
    runtime.lifecycleState !== "stopped" &&
    runtime.lifecycleState !== "error"
  )
}

export function runtimeLeaseDetails(runtime: UserRuntimeStateSnapshot) {
  return {
    runtime: {
      personId: runtime.personId,
      runtimeInstanceId: runtime.runtimeInstanceId,
      ready: runtime.ready,
      lifecycleState: runtime.lifecycleState,
      heartbeatAt: runtime.heartbeatAt,
      startedAt: runtime.startedAt,
      stoppedAt: runtime.stoppedAt ?? null,
      updatedAt: runtime.updatedAt,
      refreshReason: runtime.refreshReason,
      stopReason: runtime.stopReason ?? null,
      socketConnectionId: runtime.socketConnectionId ?? null,
      socketClientKind: runtime.socketClientKind ?? null,
      socketConnectedAt: runtime.socketConnectedAt ?? null,
      socketDisconnectedAt: runtime.socketDisconnectedAt ?? null,
      restartCount: runtime.restartCount ?? 0,
      restartAfterAt: runtime.restartAfterAt ?? null,
      lastError: runtime.lastError,
    },
  }
}
