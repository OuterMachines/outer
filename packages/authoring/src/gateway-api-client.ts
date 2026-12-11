import {
  type GatewayJsonObject,
  GatewayJsonObjectSchema,
  type GatewayJsonValue,
  GatewayJsonValueSchema,
} from "@outer/gate/contracts/common"
import {
  type GatewayApiOperationContract,
  type GatewayApiOperationId,
  GatewayApiPathParameterError,
  decodeGatewayApiResponseData,
  gatewayApiOperation,
  renderGatewayApiOperationPath,
} from "@outer/gate/contracts/gateway-api-operations"
import type { SignedManagedWorkloadCredential } from "@outer/gate/contracts/fleet-authority"
import {
  decodeManagedWorkloadCredentialToken,
  FLEET_SESSION_EXCHANGE_OPERATION,
  FleetManagedSessionExchangeRequestSchema,
  FleetSessionExchangeResponseSchema,
  MANAGED_WORKLOAD_CREDENTIAL_TOKEN_PREFIX,
  FLEET_SESSION_EXCHANGE_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-session-exchange"
import { Effect, Ref, Schema, Semaphore } from "effect"

export const PLUGIN_GATEWAY_API_ENVIRONMENT = {
  gatewayUrl: "OUTER_GATEWAY_URL",
  token: "OUTER_APP_TOKEN",
  connectionId: "OUTER_APP_CONNECTION_ID",
} as const

export const PluginGatewayApiPrincipalSchema = Schema.Struct({
  gatewayUrl: Schema.String.check(Schema.isMinLength(1)),
  token: Schema.String.check(Schema.isMinLength(1)),
  connectionId: Schema.NullOr(Schema.String),
})
export type PluginGatewayApiPrincipal = Schema.Schema.Type<
  typeof PluginGatewayApiPrincipalSchema
>

export class PluginGatewayApiError extends Schema.TaggedError<PluginGatewayApiError>()(
  "PluginGatewayApiError",
  {
    operationId: Schema.NullOr(Schema.String),
    reason: Schema.Literals([
      "missing_principal",
      "invalid_input",
      "transport",
      "refused",
      "invalid_response",
      "session",
    ]),
    status: Schema.NullOr(Schema.Number),
    message: Schema.String,
  },
) {}

export const PluginGatewayApiRequestSchema = Schema.Struct({
  path: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  query: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  body: Schema.optional(GatewayJsonValueSchema),
})
export type PluginGatewayApiRequest = Schema.Schema.Type<
  typeof PluginGatewayApiRequestSchema
>

export type PluginGatewayApiResult = {
  readonly operationId: GatewayApiOperationId
  readonly status: number
  readonly data: GatewayJsonValue
}

export interface PluginGatewayApiClient {
  readonly principal: {
    readonly gatewayUrl: string
    readonly connectionId: string | null
  }
  readonly invoke: (
    operationId: GatewayApiOperationId,
    request?: PluginGatewayApiRequest,
  ) => Effect.Effect<PluginGatewayApiResult, PluginGatewayApiError>
}

export type PluginGatewayApiFetch = (
  url: URL,
  init: RequestInit,
) => Promise<Response>

const RefusalEnvelopeSchema = Schema.Struct({
  ok: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  data: Schema.optional(
    Schema.Struct({ message: Schema.optional(Schema.String) }),
  ),
})

const decodeJsonText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(GatewayJsonValueSchema),
)
const decodeRefusal = Schema.decodeUnknownOption(RefusalEnvelopeSchema)
const decodeRequest = Schema.decodeUnknownEffect(PluginGatewayApiRequestSchema)
const decodePrincipal = Schema.decodeUnknownEffect(
  PluginGatewayApiPrincipalSchema,
)
const decodeJsonValue = Schema.decodeUnknownEffect(GatewayJsonValueSchema)
const encodeManagedExchange = Schema.encodeEffect(
  FleetManagedSessionExchangeRequestSchema,
)
const decodeExchangeResponse = Schema.decodeUnknownEffect(
  FleetSessionExchangeResponseSchema,
)

const SESSION_RENEWAL_MARGIN_MS = 30_000

type ManagedSession = {
  readonly token: string
  readonly expiresAt: number
}

export function pluginGatewayApiPrincipalFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Effect.Effect<PluginGatewayApiPrincipal, PluginGatewayApiError> {
  return decodePrincipal({
    gatewayUrl: environment[PLUGIN_GATEWAY_API_ENVIRONMENT.gatewayUrl]?.trim(),
    token: environment[PLUGIN_GATEWAY_API_ENVIRONMENT.token]?.trim(),
    connectionId:
      environment[PLUGIN_GATEWAY_API_ENVIRONMENT.connectionId]?.trim() || null,
  }).pipe(
    Effect.mapError(
      () =>
        new PluginGatewayApiError({
          operationId: null,
          reason: "missing_principal",
          status: null,
          message: `The plugin runtime was not launched with ${PLUGIN_GATEWAY_API_ENVIRONMENT.gatewayUrl} and ${PLUGIN_GATEWAY_API_ENVIRONMENT.token}.`,
        }),
    ),
  )
}

function requestUrl(
  principal: PluginGatewayApiPrincipal,
  operation: GatewayApiOperationContract,
  request: PluginGatewayApiRequest,
): Effect.Effect<URL, PluginGatewayApiError> {
  return Effect.try({
    try: () => {
      const url = new URL(
        renderGatewayApiOperationPath(operation, request.path ?? {}),
        principal.gatewayUrl,
      )
      for (const [name, value] of Object.entries(request.query ?? {})) {
        url.searchParams.set(name, value)
      }
      return url
    },
    catch: (cause) =>
      new PluginGatewayApiError({
        operationId: operation.operationId,
        reason: "invalid_input",
        status: null,
        message:
          cause instanceof GatewayApiPathParameterError
            ? `Operation ${operation.operationId} requires the path parameter ${cause.parameter}.`
            : cause instanceof Error && cause.message.trim()
              ? cause.message
              : `Operation ${operation.operationId} could not render its path.`,
      }),
  })
}

function responseBody(
  operation: GatewayApiOperationContract,
  response: Response,
): Effect.Effect<GatewayJsonValue, PluginGatewayApiError> {
  const invalid = () =>
    new PluginGatewayApiError({
      operationId: operation.operationId,
      reason: "invalid_response",
      status: response.status,
      message: `Operation ${operation.operationId} answered with a non-JSON body.`,
    })
  return Effect.tryPromise({
    try: () => response.text(),
    catch: invalid,
  }).pipe(
    Effect.flatMap((text) =>
      text.length === 0
        ? Effect.succeed(null)
        : decodeJsonText(text).pipe(Effect.mapError(invalid)),
    ),
  )
}

function refusalMessage(body: GatewayJsonValue, status: number): string {
  const envelope = decodeRefusal(body)
  if (envelope._tag === "Some") {
    const message =
      envelope.value.error ??
      envelope.value.message ??
      envelope.value.data?.message
    if (message !== undefined && message.trim()) return message
  }
  return `The Gateway refused the call with status ${status}.`
}

type SendInput = {
  readonly operation: GatewayApiOperationContract
  readonly request: PluginGatewayApiRequest
  readonly bearer: string | null
}

function requestInit(input: SendInput): RequestInit {
  const headers = new Headers({ accept: "application/json" })
  if (input.bearer !== null) {
    headers.set("authorization", `Bearer ${input.bearer}`)
  }
  if (input.request.body === undefined) {
    return { method: input.operation.method, headers }
  }
  headers.set("content-type", "application/json")
  return {
    method: input.operation.method,
    headers,
    body: JSON.stringify(input.request.body),
  }
}

function sendOperation(
  principal: PluginGatewayApiPrincipal,
  transport: PluginGatewayApiFetch,
  input: SendInput,
): Effect.Effect<PluginGatewayApiResult, PluginGatewayApiError> {
  const { operation, request } = input
  return Effect.gen(function* () {
    if (request.body !== undefined && operation.request.kind === "none") {
      return yield* new PluginGatewayApiError({
        operationId: operation.operationId,
        reason: "invalid_input",
        status: null,
        message: `Operation ${operation.operationId} takes no request body.`,
      })
    }
    const url = yield* requestUrl(principal, operation, request)
    const response = yield* Effect.tryPromise({
      try: (signal) => transport(url, { ...requestInit(input), signal }),
      catch: (cause) =>
        new PluginGatewayApiError({
          operationId: operation.operationId,
          reason: "transport",
          status: null,
          message:
            cause instanceof Error
              ? cause.message
              : `Operation ${operation.operationId} could not reach the Gateway.`,
        }),
    })
    const body = yield* responseBody(operation, response)
    if (!response.ok) {
      return yield* new PluginGatewayApiError({
        operationId: operation.operationId,
        reason: "refused",
        status: response.status,
        message: refusalMessage(body, response.status),
      })
    }
    const data = yield* decodeGatewayApiResponseData(operation, body).pipe(
      Effect.mapError(
        (contract) =>
          new PluginGatewayApiError({
            operationId: operation.operationId,
            reason: "invalid_response",
            status: response.status,
            message: contract.message,
          }),
      ),
    )
    return { operationId: operation.operationId, status: response.status, data }
  })
}

function exchangeManagedSession(
  principal: PluginGatewayApiPrincipal,
  transport: PluginGatewayApiFetch,
  credential: SignedManagedWorkloadCredential,
): Effect.Effect<ManagedSession, PluginGatewayApiError> {
  const sessionError = (message: string, status: number | null = null) =>
    new PluginGatewayApiError({
      operationId: FLEET_SESSION_EXCHANGE_OPERATION,
      reason: "session",
      status,
      message,
    })
  return Effect.gen(function* () {
    const requiredScope = credential.payload.scopes[0]
    if (requiredScope === undefined) {
      return yield* sessionError(
        "The managed workload credential carries no approved app scope.",
      )
    }
    const encoded = yield* encodeManagedExchange({
      schemaVersion: FLEET_SESSION_EXCHANGE_SCHEMA_VERSION,
      principalKind: "managed_workload",
      credential,
      transportClass: "http",
      requiredScope,
      targetSpace: null,
    }).pipe(
      Effect.flatMap(decodeJsonValue),
      Effect.mapError(() =>
        sessionError("The managed workload credential could not be encoded."),
      ),
    )
    const result = yield* sendOperation(principal, transport, {
      operation: gatewayApiOperation(FLEET_SESSION_EXCHANGE_OPERATION),
      request: { body: encoded },
      bearer: null,
    })
    const exchange = yield* decodeExchangeResponse(result.data).pipe(
      Effect.mapError(() =>
        sessionError(
          "The Gateway answered the session exchange outside its contract.",
          result.status,
        ),
      ),
    )
    const session = exchange.signedSession.payload
    if (
      session.principalKind !== "managed_workload" ||
      session.credentialPayloadDigest !== credential.payloadDigest ||
      session.issuerComputer.computerId !==
        credential.payload.issuerComputer.computerId ||
      session.transportClass !== "http"
    ) {
      return yield* sessionError(
        "The managed workload session substituted its credential, issuer or transport authority.",
        result.status,
      )
    }
    return { token: exchange.token, expiresAt: Date.parse(session.expiresAt) }
  })
}

export function makePluginGatewayApiClient(
  principal: PluginGatewayApiPrincipal,
  options: { readonly fetch?: PluginGatewayApiFetch } = {},
): PluginGatewayApiClient {
  const transport: PluginGatewayApiFetch =
    options.fetch ?? ((url, init) => fetch(url, init))
  const managed = principal.token.startsWith(
    MANAGED_WORKLOAD_CREDENTIAL_TOKEN_PREFIX,
  )
  const state = Effect.runSync(
    Effect.all({
      session: Ref.make<ManagedSession | null>(null),
      fence: Semaphore.make(1),
    }),
  )
  const bearer: Effect.Effect<string, PluginGatewayApiError> = managed
    ? Effect.gen(function* () {
        const current = yield* Ref.get(state.session)
        if (
          current !== null &&
          current.expiresAt > Date.now() + SESSION_RENEWAL_MARGIN_MS
        ) {
          return current.token
        }
        const credential = yield* decodeManagedWorkloadCredentialToken(
          principal.token,
        ).pipe(
          Effect.mapError(
            () =>
              new PluginGatewayApiError({
                operationId: null,
                reason: "missing_principal",
                status: null,
                message:
                  "The delivered managed workload credential could not be decoded.",
              }),
          ),
        )
        const session = yield* exchangeManagedSession(
          principal,
          transport,
          credential,
        )
        yield* Ref.set(state.session, session)
        return session.token
      }).pipe((effect) => state.fence.withPermit(effect))
    : Effect.succeed(principal.token)
  return {
    principal: {
      gatewayUrl: principal.gatewayUrl,
      connectionId: principal.connectionId,
    },
    invoke: (operationId, request = {}) =>
      Effect.gen(function* () {
        const operation = gatewayApiOperation(operationId)
        const input = yield* decodeRequest(request).pipe(
          Effect.mapError(
            (cause) =>
              new PluginGatewayApiError({
                operationId,
                reason: "invalid_input",
                status: null,
                message: cause.message,
              }),
          ),
        )
        return yield* sendOperation(principal, transport, {
          operation,
          request: input,
          bearer: yield* bearer,
        })
      }),
  }
}

export function pluginGatewayApiClientFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  options: { readonly fetch?: PluginGatewayApiFetch } = {},
): Effect.Effect<PluginGatewayApiClient, PluginGatewayApiError> {
  return Effect.map(
    pluginGatewayApiPrincipalFromEnvironment(environment),
    (principal) => makePluginGatewayApiClient(principal, options),
  )
}

export function pluginGatewayApiObjectData(
  result: PluginGatewayApiResult,
): Effect.Effect<GatewayJsonObject, PluginGatewayApiError> {
  return Schema.decodeUnknownEffect(GatewayJsonObjectSchema)(result.data).pipe(
    Effect.mapError(
      () =>
        new PluginGatewayApiError({
          operationId: result.operationId,
          reason: "invalid_response",
          status: result.status,
          message: `Operation ${result.operationId} did not answer with an object.`,
        }),
    ),
  )
}
