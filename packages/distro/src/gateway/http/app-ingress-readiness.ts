import { UserRuntimeService } from "@outer/gate"
import { Effect } from "effect"

export const APP_INGRESS_RUNTIME_NOT_READY_MESSAGE = "User runtime is not ready"

export function appIngressRuntimeReadiness(
  personId: string | null | undefined,
) {
  return Effect.gen(function* () {
    const userRuntime = yield* UserRuntimeService
    const runtime = personId ? yield* userRuntime.get(personId) : null
    return {
      ready: runtime?.ready === true && runtime.lifecycleState === "ready",
      runtime: {
        personId: personId ?? null,
        runtimeInstanceId: runtime?.runtimeInstanceId ?? null,
        ready: runtime?.ready ?? false,
        lifecycleState: runtime?.lifecycleState ?? "stopped",
        heartbeatAt: runtime?.heartbeatAt ?? null,
        startedAt: runtime?.startedAt ?? null,
        stoppedAt: runtime?.stoppedAt ?? null,
        updatedAt: runtime?.updatedAt ?? null,
        refreshReason: runtime?.refreshReason ?? null,
        stopReason: runtime?.stopReason ?? null,
        socketConnectionId: runtime?.socketConnectionId ?? null,
        socketClientKind: runtime?.socketClientKind ?? null,
        socketConnectedAt: runtime?.socketConnectedAt ?? null,
        socketDisconnectedAt: runtime?.socketDisconnectedAt ?? null,
        restartCount: runtime?.restartCount ?? 0,
        restartAfterAt: runtime?.restartAfterAt ?? null,
        lastError: runtime?.lastError ?? null,
      },
    }
  })
}

export function requireAppIngressRuntimeReady(
  personId: string | null | undefined,
) {
  return Effect.gen(function* () {
    const readiness = yield* appIngressRuntimeReadiness(personId)
    if (readiness.ready) return readiness
    return yield* Effect.fail(new Error(APP_INGRESS_RUNTIME_NOT_READY_MESSAGE))
  })
}
