import { apiPermissionUngrantableClass } from "@outer/gate/contracts/api-permission"
import {
  attemptApiDigest,
  type AttemptApiReceiptContext,
} from "@outer/gate/contracts/attempt-api-grant"
import { GATEWAY_API_OPERATION_INVENTORY } from "@outer/gate/contracts/gateway-api-operation-inventory"
import { ByteSize, Clock, Effect, Option, Schema } from "effect"
import { HttpServerRequest, type HttpServerResponse } from "effect/http"
import type { GatewayRouteContext } from "#outer/gateway/http/routes/context"
import { currentAttemptApiGrant } from "#outer/task/invocation/attempt-api-current"
import { attemptApiRefused } from "#outer/task/invocation/attempt-api-grant"
import { decodeWellFormedJson } from "#outer/shared/well-formed-json"

function matchesRoute(template: string, pathname: string) {
  const expected = template.split("/")
  const actual = pathname.split("/")
  if (expected.length !== actual.length) return false
  return expected.every((part, index) => {
    const value = actual[index] ?? ""
    return part.startsWith("{") && part.endsWith("}")
      ? value.length > 0 && !/%2f|%5c|%2e|\\/iu.test(value)
      : part === value
  })
}

export function authorizeAttemptApiRequest(context: GatewayRouteContext) {
  return Effect.gen(function* () {
    const grant = context.auth?.apiGrant
    if (!grant) return undefined
    const headers = context.request.headers
    const operation = GATEWAY_API_OPERATION_INVENTORY.find(
      (candidate) => candidate.operationId === headers["x-outer-api-operation"],
    )
    if (
      !operation ||
      apiPermissionUngrantableClass(operation.operationId) !== undefined ||
      operation.method !== context.request.method ||
      !matchesRoute(operation.path, context.pathname) ||
      headers["x-outer-api-grant"] !== grant.digest ||
      headers["x-outer-api-attempt"] !== grant.attemptId ||
      context.auth?.personId !== grant.principal.contextIdentityId ||
      context.auth.fleetSession?.issuerComputerId !==
        grant.audience.computer.computerId
    )
      return yield* attemptApiRefused("operation_refused")
    const correlationId = headers["x-request-id"]
    if (
      !correlationId ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(correlationId)
    )
      return yield* attemptApiRefused("operation_refused")
    const now = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* currentAttemptApiGrant({ grant, now })
    const text =
      context.request.method === "GET"
        ? ""
        : yield* context.request.text.pipe(
            Effect.provideService(
              HttpServerRequest.MaxBodySize,
              ByteSize.bytes(1_048_576),
            ),
          )
    if (new TextEncoder().encode(text).byteLength > 1_048_576)
      return yield* attemptApiRefused("operation_refused")
    const body =
      text.length === 0
        ? null
        : yield* Option.match(decodeWellFormedJson(text), {
            onNone: () => attemptApiRefused("operation_refused"),
            onSome: ({ value }) =>
              Schema.decodeUnknownEffect(Schema.Json)(value),
          })
    const path = Object.fromEntries(
      operation.path
        .split("/")
        .flatMap((part, index) =>
          part.startsWith("{")
            ? [
                [
                  part.slice(1, -1),
                  decodeURIComponent(context.pathname.split("/")[index] ?? ""),
                ],
              ]
            : [],
        ),
    )
    const queryEntries = [...context.url.searchParams]
    if (new Set(queryEntries.map(([key]) => key)).size !== queryEntries.length)
      return yield* attemptApiRefused("operation_refused")
    const query = Object.fromEntries(queryEntries)
    const receiptContext: AttemptApiReceiptContext = {
      grantId: grant.grantId,
      grantDigest: grant.digest,
      principal: grant.principal,
      rootId: grant.rootId,
      taskId: grant.taskId,
      attemptId: grant.attemptId,
      operationId: operation.operationId,
      inputDigest: yield* attemptApiDigest({
        operationId: operation.operationId,
        path,
        query,
        body,
      }),
      interactionId: `api:${correlationId}`,
      correlationId,
    }
    yield* Effect.logInfo("attempt_api.request_admitted", receiptContext)
    return receiptContext
  })
}

export function recordAttemptApiResponse(input: {
  readonly context: AttemptApiReceiptContext
  readonly response: HttpServerResponse.HttpServerResponse
}) {
  return Effect.gen(function* () {
    const body = input.response.body
    const effectDigest =
      body._tag === "Uint8Array"
        ? yield* attemptApiDigest(Array.from(body.body))
        : null
    yield* Effect.logInfo("attempt_api.request_responded", {
      ...input.context,
      status: input.response.status,
      effectDigest,
    })
  })
}
