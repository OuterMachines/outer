import {
  ApiClientError,
  ApiCorrelationIdSchema,
  apiInventory,
  apiInventoryDigest,
  apiOperationUrl,
  olderGatewayLacksMessage,
  olderGatewayLacksOperation,
  olderGatewayMessage,
  olderGatewayRevision,
  otherBuildMessage,
  prepareApiOperation,
  requestAtRevision,
  responseFromRevision,
} from "@outer/api-client"
import { decodeGatewayApiResponseData } from "@outer/gate/contracts/gateway-api-operations"
import {
  anotherBuildOfThisRevision,
  CONTRACT_REVISION,
  CONTRACT_REVISION_HEADER,
  CONTRACT_REVISION_REFUSED_STATUS,
} from "@outer/gate/contracts/contract-revision"
import { Effect, Option, Schema } from "effect"
import type { ApiInvocationSchema } from "#environment-driver/contracts"
import { requestJson } from "#environment-driver/transport"
import { selectJson } from "#environment-driver/selection"
import { API_CLIENT_PROTOCOL_VERSION } from "@outer/api-client/contracts"
import * as Crypto from "@outer/utils/crypto"

export function invokeOwnedGatewayOperation(
  selection: typeof ApiInvocationSchema.Type,
  owner: { readonly origin: string; readonly token: string },
) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const correlationId = yield* Schema.decodeUnknownEffect(
      ApiCorrelationIdSchema,
    )(selection.correlationId ?? `api_${yield* crypto.randomUUIDv4}`)
    const operation = yield* prepareApiOperation(
      selection.operationId,
      selection.input ?? {},
    )
    const route = {
      method: operation.contract.method,
      pathname: operation.pathname,
    }
    const send = (revision: number) =>
      Effect.gen(function* () {
        const body = Object.hasOwn(operation.input, "body")
          ? {
              body:
                revision === CONTRACT_REVISION
                  ? operation.input.body
                  : yield* Schema.decodeUnknownEffect(Schema.Json)(
                      requestAtRevision({
                        ...route,
                        body: operation.input.body,
                        revision,
                      }),
                    ),
            }
          : {}
        return yield* requestJson({
          url: apiOperationUrl(
            owner.origin,
            operation.pathname,
            operation.input,
          ),
          method: operation.contract.method,
          headers: {
            ...operation.input.headers,
            authorization: `Bearer ${owner.token}`,
            "x-request-id": correlationId,
            [CONTRACT_REVISION_HEADER]: String(revision),
          },
          ...body,
          timeoutMs: selection.timeoutMs ?? 30_000,
        })
      })
    const asked = yield* send(selection.contractRevision ?? CONTRACT_REVISION)
    const older =
      selection.contractRevision === undefined
        ? olderGatewayRevision(asked)
        : Option.none<number>()
    const spoken = Option.getOrElse(
      older,
      () => selection.contractRevision ?? CONTRACT_REVISION,
    )
    const response = Option.isSome(older) ? yield* send(spoken) : asked
    if (response.correlationId !== correlationId)
      return yield* new ApiClientError({
        code: "correlation_mismatch",
        message: "The owned Gateway did not echo the request identity.",
        status: response.status,
        correlationId,
      })
    if (
      Option.isSome(older) &&
      olderGatewayLacksOperation({ response, gatewayRevision: spoken })
    )
      return yield* new ApiClientError({
        code: "operation_refused",
        message: "The owned Gateway runs an older contract revision.",
        operationId: selection.operationId,
        status: CONTRACT_REVISION_REFUSED_STATUS,
        correlationId,
        refusalCode: "update_gateway",
        refusalMessage: olderGatewayLacksMessage({
          operationId: selection.operationId,
          gatewayRevision: spoken,
        }),
      })
    if (response.status < 200 || response.status >= 300) {
      const code =
        (yield* selectJson(response.body, "/code")) ??
        (yield* selectJson(response.body, "/data/code"))
      const message =
        (yield* selectJson(response.body, "/data/message")) ??
        (yield* selectJson(response.body, "/message"))
      return yield* new ApiClientError({
        code:
          response.status === 401 || response.status === 403
            ? "authentication_refused"
            : "operation_refused",
        message: "The owned Gateway refused the operation.",
        operationId: selection.operationId,
        status: response.status,
        correlationId,
        refusalCode: typeof code === "string" ? code : undefined,
        refusalMessage: typeof message === "string" ? message : undefined,
      })
    }
    return {
      schemaVersion: API_CLIENT_PROTOCOL_VERSION,
      ok: true,
      operationId: selection.operationId,
      correlationId,
      inventoryDigest: yield* apiInventoryDigest(apiInventory),
      status: response.status,
      data: yield* decodeGatewayApiResponseData(
        operation.contract,
        spoken === CONTRACT_REVISION
          ? response.body
          : yield* Schema.decodeUnknownEffect(Schema.Json)(
              responseFromRevision({
                ...route,
                body: response.body,
                revision: spoken,
              }),
            ),
      ).pipe(
        Effect.mapError((cause) =>
          spoken < CONTRACT_REVISION
            ? new ApiClientError({
                code: "operation_refused",
                message: "The owned Gateway runs an older contract revision.",
                operationId: selection.operationId,
                status: CONTRACT_REVISION_REFUSED_STATUS,
                correlationId,
                refusalCode: "update_gateway",
                refusalMessage: olderGatewayMessage({
                  operationId: selection.operationId,
                  gatewayRevision: spoken,
                }),
              })
            : spoken === CONTRACT_REVISION &&
                anotherBuildOfThisRevision(response.contractDigest)
              ? new ApiClientError({
                  code: "operation_refused",
                  message:
                    "The owned Gateway runs another build of this contract revision.",
                  operationId: selection.operationId,
                  status: CONTRACT_REVISION_REFUSED_STATUS,
                  correlationId,
                  refusalCode: "contract_build_differs",
                  refusalMessage: otherBuildMessage({
                    operationId: selection.operationId,
                    gatewayDigest: response.contractDigest,
                  }),
                })
              : cause,
        ),
      ),
    }
  })
}
