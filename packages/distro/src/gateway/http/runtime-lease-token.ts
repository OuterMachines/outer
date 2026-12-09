import type {
  GatewayAuthContext,
  UserRuntimeServiceApi,
  UserRuntimeStateSnapshot,
} from "@outer/gate"
import { Cause, Effect, Option } from "effect"
import { runtimeCanAcceptLease } from "#outer/gateway/http/runtime-lease-readiness"
import { currentRuntimeToken } from "#outer/users/services/users-auth-service"
import { RuntimeTokenInstanceInactive } from "#outer/users/runtime-token-lease"

const MAX_RUNTIME_LEASE_TOKEN_ATTEMPTS = 5

export function issueRuntimeLeaseToken(input: {
  readonly userRuntime: UserRuntimeServiceApi
  readonly runtime: UserRuntimeStateSnapshot
  readonly name: string
  readonly leasedBy: GatewayAuthContext | null
}) {
  return Effect.gen(function* () {
    let runtime = input.runtime

    for (
      let attempt = 0;
      attempt < MAX_RUNTIME_LEASE_TOKEN_ATTEMPTS;
      attempt += 1
    ) {
      const runtimeInstanceId = runtime.runtimeInstanceId
      if (!runtimeCanAcceptLease(runtime) || !runtimeInstanceId) {
        return { _tag: "notReady" as const, runtime }
      }

      const tokenExit = yield* Effect.exit(
        currentRuntimeToken({
          personId: runtime.personId,
          name: input.name,
          runtimeInstanceId,
          leasedBy: input.leasedBy,
        }),
      )
      if (tokenExit._tag === "Success") {
        return {
          _tag: "ready" as const,
          authPersonId: tokenExit.value.personId,
          token: tokenExit.value.token,
          runtimeInstanceId,
        }
      }

      if (
        !Option.exists(
          Cause.findErrorOption(tokenExit.cause),
          (error) => error instanceof RuntimeTokenInstanceInactive,
        )
      ) {
        return yield* Effect.failCause(tokenExit.cause)
      }
      const latest = yield* input.userRuntime.get(runtime.personId)
      if (!latest) {
        return { _tag: "notReady" as const, runtime }
      }
      runtime = latest
    }

    return { _tag: "notReady" as const, runtime }
  })
}
