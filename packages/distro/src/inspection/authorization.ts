import {
  TASK_INSPECTION_CREDENTIAL_PREFIX,
  taskInspectionOperation,
} from "@outer/gate/contracts/task-inspection"
import { Cause, Effect, Result, Schema } from "effect"
import { FleetSessionVerificationService } from "#outer/fleet/session-verification-service"
import { readOnlyOwnerBearerToken } from "#outer/users/services/users-auth-service"
import { inspectionTime } from "#outer/inspection/queries"
import * as Base64Url from "effect/encoding/Base64Url"

export function inspectionAuthority(input: {
  readonly token: string
  readonly pathname: string
  readonly taskId: string
  readonly attemptId?: string
  readonly headers: Readonly<Record<string, string | undefined>>
}) {
  return Effect.gen(function* () {
    if (!input.token.startsWith(TASK_INSPECTION_CREDENTIAL_PREFIX)) {
      const owner = yield* readOnlyOwnerBearerToken(input.token)
      return owner === null
        ? null
        : { personId: owner.personId, principal: "owner" as const }
    }
    if (input.token.length > 65_536) return null
    const encoded = Base64Url.decodeString(
      input.token.slice(TASK_INSPECTION_CREDENTIAL_PREFIX.length),
    )
    if (Result.isFailure(encoded)) return null
    const credential = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Json),
    )(encoded.success)
    const sessions = yield* FleetSessionVerificationService
    const authorization = yield* sessions.authorizeManagedWorkload({
      credential,
      requiredScope: "task.observe",
      targetSpace: null,
      transportClass: "http",
      now: yield* inspectionTime,
    })
    if (authorization.kind !== "authorized") return null
    const grant = authorization.credential.payload.apiGrant
    const operation = taskInspectionOperation(input.pathname)
    if (
      !grant ||
      !operation ||
      grant.taskId !== input.taskId ||
      (input.attemptId !== undefined && input.attemptId !== grant.attemptId) ||
      input.headers["x-outer-api-grant"] !== grant.digest ||
      input.headers["x-outer-api-attempt"] !== grant.attemptId ||
      input.headers["x-outer-api-operation"] !== operation
    )
      return null
    return {
      personId: authorization.personId,
      principal: "workload" as const,
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(null),
    ),
  )
}
