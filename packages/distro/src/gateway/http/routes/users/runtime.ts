import * as EffectLogger from "#outer/effect/logger"
import {
  RuntimeCommandService,
  UserRuntimeService,
  UsersAuthService,
} from "@outer/gate"
import { Effect, Schema } from "effect"
import { GATEWAY_RUNTIME_NOT_READY_CODE } from "@outer/gate/contracts/gateway-error"
import { createRuntimeLease } from "#outer/gateway/http/lease"
import { notReady, ok, readJsonBody } from "#outer/gateway/http/responses"
import {
  RUNTIME_LEASE_NOT_READY_MESSAGE,
  runtimeLeaseDetails,
  startRuntimeOnceStarted,
} from "#outer/gateway/http/runtime-lease-readiness"
import { issueRuntimeLeaseToken } from "#outer/gateway/http/runtime-lease-token"
import { RuntimeLeaseRequestSchema } from "#outer/gateway/http/schemas"
import type {
  GatewayOperationHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"

const log = EffectLogger.create({ service: "gateway" })

function readRuntimeReady(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const runtime = yield* RuntimeCommandService
    const status = yield* runtime.status()
    if (!status.ready) {
      return notReady(request, options, {
        message: "User runtime is not ready",
        details: { runtime: status },
      })
    }
    return ok(request, options, { runtime: status })
  })
}

function leaseRuntime(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const body = yield* readJsonBody(request)
    const rawLease = yield* Schema.decodeUnknownEffect(
      RuntimeLeaseRequestSchema,
    )(body).pipe(Effect.catch(() => Effect.succeed({ clientKind: "web" })))
    const lease =
      rawLease.clientKind?.trim().toLowerCase() === "runtime"
        ? { ...rawLease, clientKind: "web" }
        : rawLease
    const auth = yield* UsersAuthService
    const userRuntime = yield* UserRuntimeService
    const personId = input.auth?.personId ?? (yield* auth.currentPersonId())
    const runtimeSnapshot = yield* startRuntimeOnceStarted(personId)
    const runtimeLease = yield* issueRuntimeLeaseToken({
      userRuntime,
      runtime: runtimeSnapshot,
      name: "Web Runtime Lease",
      leasedBy: input.auth,
    })
    if (runtimeLease._tag === "notReady") {
      yield* log.warn(
        "A window asked for its runtime, but the person's runtime is not running",
        {
          personId,
          lifecycleState: runtimeLease.runtime.lifecycleState,
          stopReason: runtimeLease.runtime.stopReason ?? null,
          restartAfterAt: runtimeLease.runtime.restartAfterAt ?? null,
          lastError: runtimeLease.runtime.lastError,
        },
      )
      return notReady(request, options, {
        code: GATEWAY_RUNTIME_NOT_READY_CODE,
        message: RUNTIME_LEASE_NOT_READY_MESSAGE,
        details: runtimeLeaseDetails(runtimeLease.runtime),
      })
    }
    return createRuntimeLease(
      request,
      options,
      lease,
      runtimeLease.authPersonId,
      runtimeLease.token,
      runtimeLease.runtimeInstanceId,
    )
  })
}

export const userRuntimeOperations = {
  "users.me.runtime.ready": readRuntimeReady,
  "users.me.runtime.lease": leaseRuntime,
} satisfies GatewayOperationHandlers
