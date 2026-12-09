import { taskInspectionOperation } from "@outer/gate/contracts/task-inspection"
import {
  anotherBuildOfThisRevision,
  CONTRACT_REVISION,
  CONTRACT_REVISION_HEADER,
  CONTRACT_REVISION_REFUSED_STATUS,
} from "@outer/gate/contracts/contract-revision"
import {
  olderGatewayLacksMessage,
  olderGatewayLacksOperation,
  olderGatewayMessage,
  olderGatewayRevision,
  otherBuildMessage,
  requestAtRevision,
  responseFromRevision,
} from "#api-client/contract-downgrade"
import { decodeGatewayApiResponseData } from "@outer/gate/contracts/gateway-api-operations"
import { Effect, Option, Schema } from "effect"
import {
  apiCredentialHeaders,
  verifyApiGateway,
} from "#api-client/authentication"
import {
  API_CLIENT_PROTOCOL_VERSION,
  ApiCorrelationIdSchema,
  type ApiConnection,
  type ApiCredential,
} from "#api-client/contracts"
import { ApiClientError, apiClientError } from "#api-client/errors"
import { apiOperationUrl, validateApiInput } from "#api-client/input"
import {
  apiInventory,
  apiInventoryDigest,
  apiOperation,
} from "#api-client/inventory"
import {
  ApiBrokerTransport,
  apiHttpRequest,
  apiRequestDeadline,
} from "#api-client/transport"
import * as Crypto from "@outer/utils/crypto"

export {
  apiInventory,
  apiInventoryDigest,
  describeApiOperation,
} from "#api-client/inventory"
export { ApiClientError, apiClientExitCode } from "#api-client/errors"
export {
  API_CLIENT_MAX_RESPONSE_BYTES,
  ApiConnectionSchema,
  ApiCredentialSchema,
  ApiInputSchema,
  ApiCorrelationIdSchema,
} from "#api-client/contracts"
export { apiOperationUrl } from "#api-client/input"
export {
  olderGatewayLacksMessage,
  olderGatewayLacksOperation,
  olderGatewayMessage,
  olderGatewayRevision,
  otherBuildMessage,
  requestAtRevision,
  responseFromRevision,
} from "#api-client/contract-downgrade"
export { verifyApiGateway } from "#api-client/authentication"

export function prepareApiOperation(operationId: string, input: Schema.Json) {
  return Effect.gen(function* () {
    const operation = yield* apiOperation(operationId)
    const prepared = yield* validateApiInput(operation, input)
    return { contract: operation.contract, ...prepared }
  })
}

const RefusalCode = Schema.decodeUnknownOption(
  Schema.Struct({
    code: Schema.optional(Schema.String),
    error: Schema.optional(
      Schema.Union([
        Schema.String,
        Schema.Struct({ code: Schema.optional(Schema.String) }),
      ]),
    ),
    data: Schema.optional(
      Schema.Struct({ code: Schema.optional(Schema.String) }),
    ),
  }),
)

const RefusalMessage = Schema.decodeUnknownOption(
  Schema.Struct({
    data: Schema.Struct({
      message: Schema.String.check(Schema.isMaxLength(2048)),
    }),
  }),
)

function refusalCode(body: Schema.Json) {
  const decoded = RefusalCode(body)
  if (decoded._tag === "None") return undefined
  const error = decoded.value.error
  const code =
    decoded.value.code ??
    decoded.value.data?.code ??
    (Schema.is(Schema.String)(error) ? undefined : error?.code)
  return code !== undefined && /^[a-z][a-z0-9_]{0,95}$/.test(code)
    ? code
    : undefined
}

export const API_CHANGE_DEADLINE_MS = 30 * 60 * 1_000

export function invokeApiOperation(input: {
  readonly operationId: string
  readonly input: Schema.Json
  readonly connection: ApiConnection
  readonly credential: ApiCredential
  readonly correlationId?: string
  readonly timeoutMs?: number
  readonly contractRevision?: number
}) {
  return Effect.gen(function* () {
    if (input.credential.kind === "managed_workload_handle") {
      const broker = yield* Effect.serviceOption(ApiBrokerTransport)
      if (
        Option.isNone(broker) ||
        broker.value.endpoint !== input.connection.gatewayUrl ||
        broker.value.attemptId !== input.credential.attemptId ||
        broker.value.grantDigest !== input.credential.grantDigest
      )
        return yield* apiClientError(
          "credential_unavailable",
          "The exact protected Attempt route is unavailable.",
        )
    }
    const crypto = yield* Crypto.Crypto
    const correlationId = yield* Schema.decodeUnknownEffect(
      ApiCorrelationIdSchema,
    )(input.correlationId ?? `api_${yield* crypto.randomUUIDv4}`).pipe(
      Effect.mapError(() =>
        apiClientError(
          "invalid_arguments",
          "The correlation identity is invalid.",
        ),
      ),
    )
    const deadlineMs =
      input.timeoutMs ??
      (apiInventory.operations.find(
        (operation) => operation.operationId === input.operationId,
      )?.method === "GET"
        ? 30_000
        : API_CHANGE_DEADLINE_MS)
    return yield* Effect.gen(function* () {
      const operation = yield* apiOperation(input.operationId)
      const prepared = yield* validateApiInput(operation, input.input)
      if (operation.contract.response.kind === "none")
        return yield* apiClientError(
          "operation_unavailable",
          "This operation does not have a JSON response contract.",
        )
      if (taskInspectionOperation(prepared.pathname) === undefined)
        yield* verifyApiGateway(input.connection, `${correlationId}:identity`)
      else if (
        input.credential.kind !== "computer_local_owner_session" &&
        input.credential.kind !== "managed_workload_handle"
      )
        return yield* apiClientError(
          "credential_unavailable",
          "Inspection requires an existing owner credential or protected Attempt handle.",
        )
      const digest = yield* apiInventoryDigest(apiInventory)
      const headers = yield* apiCredentialHeaders({
        connection: input.connection,
        credential: input.credential,
        operation: operation.contract,
        pathname: prepared.pathname,
        request: prepared.input,
        correlationId,
      })
      const route = {
        method: operation.contract.method,
        pathname: prepared.pathname,
      }
      const send = (revision: number) =>
        apiHttpRequest({
          method: operation.contract.method,
          url: apiOperationUrl(
            input.connection.gatewayUrl,
            prepared.pathname,
            prepared.input,
          ),
          correlationId,
          headers: {
            ...prepared.input.headers,
            ...headers,
            [CONTRACT_REVISION_HEADER]: String(revision),
          },
          body: Object.hasOwn(prepared.input, "body")
            ? JSON.stringify(
                revision === CONTRACT_REVISION
                  ? prepared.input.body
                  : requestAtRevision({
                      ...route,
                      body: prepared.input.body,
                      revision,
                    }),
              )
            : undefined,
        })
      const asked = yield* send(input.contractRevision ?? CONTRACT_REVISION)
      const older =
        input.contractRevision === undefined
          ? olderGatewayRevision(asked)
          : Option.none<number>()
      const spoken = Option.getOrElse(
        older,
        () => input.contractRevision ?? CONTRACT_REVISION,
      )
      const response = Option.isSome(older) ? yield* send(spoken) : asked
      if (
        Option.isSome(older) &&
        olderGatewayLacksOperation({ response, gatewayRevision: spoken })
      )
        return yield* new ApiClientError({
          code: "operation_refused",
          message: "The Gateway runs an older contract revision.",
          status: CONTRACT_REVISION_REFUSED_STATUS,
          refusalCode: "update_gateway",
          refusalMessage: olderGatewayLacksMessage({
            operationId: operation.contract.operationId,
            gatewayRevision: spoken,
          }),
        })
      if (response.status < 200 || response.status >= 300)
        return yield* new ApiClientError({
          code:
            response.status === 401 || response.status === 403
              ? "authentication_refused"
              : "operation_refused",
          message: "The Gateway refused the operation.",
          status: response.status,
          refusalCode: refusalCode(response.body),
          refusalMessage: Option.getOrUndefined(RefusalMessage(response.body))
            ?.data.message,
        })
      const answered =
        spoken === CONTRACT_REVISION
          ? response.body
          : yield* Schema.decodeUnknownEffect(Schema.Json)(
              responseFromRevision({
                ...route,
                body: response.body,
                revision: spoken,
              }),
            ).pipe(
              Effect.mapError(() =>
                apiClientError(
                  "invalid_output",
                  "The response does not satisfy the canonical operation contract.",
                ),
              ),
            )
      const data = yield* decodeGatewayApiResponseData(
        operation.contract,
        answered,
      ).pipe(
        Effect.mapError(() =>
          spoken < CONTRACT_REVISION && input.contractRevision === undefined
            ? new ApiClientError({
                code: "operation_refused",
                message: "The Gateway runs an older contract revision.",
                status: CONTRACT_REVISION_REFUSED_STATUS,
                refusalCode: "update_gateway",
                refusalMessage: olderGatewayMessage({
                  operationId: operation.contract.operationId,
                  gatewayRevision: spoken,
                }),
              })
            : spoken === CONTRACT_REVISION &&
                anotherBuildOfThisRevision(response.contractDigest)
              ? new ApiClientError({
                  code: "operation_refused",
                  message:
                    "The Gateway runs another build of this contract revision.",
                  status: CONTRACT_REVISION_REFUSED_STATUS,
                  refusalCode: "contract_build_differs",
                  refusalMessage: otherBuildMessage({
                    operationId: operation.contract.operationId,
                    gatewayDigest: response.contractDigest,
                  }),
                })
              : apiClientError(
                  "invalid_output",
                  "The response does not satisfy the canonical operation contract.",
                ),
        ),
      )
      return {
        schemaVersion: API_CLIENT_PROTOCOL_VERSION,
        ok: true,
        operationId: operation.contract.operationId,
        correlationId,
        inventoryDigest: digest,
        status: response.status,
        data,
      }
    }).pipe(
      apiRequestDeadline(deadlineMs, input.operationId),
      Effect.mapError((failure) => {
        const error =
          failure instanceof ApiClientError
            ? failure
            : apiClientError(
                "transport_unavailable",
                "The API operation could not complete.",
              )
        return new ApiClientError({
          code: error.code,
          message: error.message,
          status: error.status,
          refusalCode: error.refusalCode,
          refusalMessage: error.refusalMessage,
          operationId: input.operationId.slice(0, 160),
          correlationId,
        })
      }),
    )
  }).pipe(
    Effect.mapError((error) =>
      error instanceof ApiClientError
        ? error
        : apiClientError(
            "transport_unavailable",
            "The API client could not initialize its request identity.",
          ),
    ),
  )
}
