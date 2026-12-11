import { ApiBrokerTransport } from "#api-client/transport"
import {
  FLEET_SESSION_EXCHANGE_PATH,
  FleetSessionExchangeResponseSchema,
  FLEET_SESSION_EXCHANGE_SCHEMA_VERSION,
} from "@outer/gate/contracts/fleet-session-exchange"
import {
  GatewayConnectivityHandshakeAttestationSchema,
  verifyGatewayConnectivityHandshake,
  GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION,
} from "@outer/gate/contracts/gateway-connectivity-handshake"
import { type GatewayApiOperationContract } from "@outer/gate/contracts/gateway-api-operations"
import { gatewayRegistryCryptographicVerifier } from "@outer/gate/gateway-registry-crypto"
import { Clock, Effect, Schema, Option } from "effect"
import {
  type ApiConnection,
  type ApiCredential,
  type ApiInput,
} from "#api-client/contracts"
import { canonicalGatewayOrigin } from "#api-client/configuration"
import { ApiClientError, apiClientError } from "#api-client/errors"
import {
  apiHttpRequest,
  apiNow,
  apiRequestDeadline,
} from "#api-client/transport"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

function sha256(bytes: Uint8Array) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    return `sha256:${Hex.encode(yield* crypto.digest("SHA-256", bytes))}`
  })
}

export function verifyApiGateway(
  connection: ApiConnection,
  correlationId: string,
) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const now = yield* Clock.currentTimeMillis
    const challenge = {
      schemaVersion: GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION,
      challengeId: correlationId,
      nonce: yield* crypto.randomUUIDv4,
      gatewayContext: connection.gatewayContext,
      minimumLocationGeneration: connection.minimumLocationGeneration,
      requestedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 30_000).toISOString(),
    }
    const response = yield* apiHttpRequest({
      method: "POST",
      url: `${connection.gatewayUrl}/gateway/v1/connectivity/handshake`,
      correlationId,
      body: JSON.stringify(challenge),
    }).pipe(apiRequestDeadline(30_000, "Gateway identity handshake"))
    if (response.status !== 200)
      return yield* new ApiClientError({
        code:
          response.status === 429
            ? "transport_unavailable"
            : "gateway_mismatch",
        status: response.status,
        message: `The selected Gateway answered its identity check with HTTP ${response.status}.`,
      })
    const envelope = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        ok: Schema.Literal(true),
        data: GatewayConnectivityHandshakeAttestationSchema,
      }),
    )(response.body)
    yield* verifyGatewayConnectivityHandshake({
      challenge,
      attestation: envelope.data,
      now: yield* apiNow,
      verifier: gatewayRegistryCryptographicVerifier,
    })
    return yield* Effect.void
  }).pipe(
    Effect.mapError((error) =>
      error instanceof ApiClientError
        ? error
        : apiClientError(
            "gateway_mismatch",
            "The selected Gateway could not prove the configured identity and location.",
          ),
    ),
  )
}

function authorizeFleetRequest(input: {
  readonly connection: ApiConnection
  readonly credential: Extract<ApiCredential, { kind: "fleet_device" }>
}) {
  return Effect.gen(function* () {
    const { credential, connection } = input
    const session = credential.session.payload
    const now = yield* Clock.currentTimeMillis
    const tokenDigest = yield* sha256(
      new TextEncoder().encode(credential.token),
    )
    if (
      session.issuerComputer.computerId !==
        connection.entryComputer.computerId ||
      session.transportClass !== "http" ||
      session.tokenDigest !== tokenDigest ||
      Date.parse(session.expiresAt) <= now ||
      Date.parse(session.issuedAt) > now ||
      session.context.contextIdentityId !==
        connection.gatewayContext.contextIdentityId
    )
      return yield* apiClientError(
        "authentication_refused",
        "The computer-local session does not authorize requests at this Gateway.",
      )
    return { authorization: `Bearer ${credential.token}` }
  })
}

export function apiCredentialHeaders(input: {
  readonly connection: ApiConnection
  readonly credential: ApiCredential
  readonly operation: GatewayApiOperationContract
  readonly pathname: string
  readonly request: ApiInput
  readonly correlationId: string
}) {
  return Effect.gen(function* () {
    const { connection, credential, operation } = input
    const audience = yield* canonicalGatewayOrigin(credential.gatewayUrl)
    if (
      audience.origin !== connection.gatewayUrl ||
      credential.gatewayContext.contextIdentityId !==
        connection.gatewayContext.contextIdentityId ||
      credential.entryComputer.computerId !==
        connection.entryComputer.computerId
    )
      return yield* apiClientError(
        "gateway_mismatch",
        "The credential handoff belongs to another Gateway.",
      )
    const now = yield* Clock.currentTimeMillis
    if (credential.kind === "managed_workload_handle") {
      const broker = yield* Effect.serviceOption(ApiBrokerTransport)
      if (
        !connection.broker ||
        Option.isNone(broker) ||
        broker.value.attemptId !== credential.attemptId ||
        broker.value.grantDigest !== credential.grantDigest ||
        connection.broker.attemptId !== credential.attemptId ||
        connection.broker.grantDigest !== credential.grantDigest ||
        Date.parse(credential.expiresAt) <= now
      )
        return yield* apiClientError(
          "authentication_refused",
          "The protected Attempt handle does not authorize this operation.",
        )
      const headers = {
        authorization: `Bearer outer-attempt-api:${credential.grantDigest}`,
        "x-outer-api-attempt": credential.attemptId,
        "x-outer-api-grant": credential.grantDigest,
        "x-outer-api-operation": operation.operationId,
      }
      return headers
    }
    if (connection.broker)
      return yield* apiClientError(
        "authentication_refused",
        "An Attempt route requires its protected managed handle.",
      )
    if (credential.kind === "computer_local_owner_session") {
      if (
        credential.expiresAt !== null &&
        Date.parse(credential.expiresAt) <= now
      )
        return yield* apiClientError(
          "authentication_refused",
          "The owner session is expired.",
        )
      return { authorization: `Bearer ${credential.token}` }
    }
    if (credential.kind === "fleet_device")
      return yield* authorizeFleetRequest({ connection, credential })
    if (
      !credential.operationIds.includes(operation.operationId) ||
      credential.credential.payload.issuerComputer.computerId !==
        connection.entryComputer.computerId ||
      Date.parse(credential.credential.payload.expiresAt) <= now ||
      Date.parse(credential.credential.payload.issuedAt) > now
    )
      return yield* apiClientError(
        "authentication_refused",
        "The managed-workload handoff does not authorize this operation at this issuer.",
      )
    const requiredScope = credential.credential.payload.scopes[0]
    if (requiredScope === undefined)
      return yield* apiClientError(
        "authentication_refused",
        "The managed workload has no approved scope.",
      )
    const response = yield* apiHttpRequest({
      method: "POST",
      url: `${connection.gatewayUrl}${FLEET_SESSION_EXCHANGE_PATH}`,
      correlationId: `${input.correlationId}:session`,
      body: JSON.stringify({
        schemaVersion: FLEET_SESSION_EXCHANGE_SCHEMA_VERSION,
        principalKind: "managed_workload",
        credential: credential.credential,
        transportClass: "http",
        requiredScope,
        targetSpace: null,
      }),
    })
    const result = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        ok: Schema.Literal(true),
        data: FleetSessionExchangeResponseSchema,
      }),
    )(response.body)
    const session = result.data.signedSession.payload
    if (
      response.status !== 200 ||
      session.principalKind !== "managed_workload" ||
      session.issuerComputer.computerId !==
        connection.entryComputer.computerId ||
      session.credentialPayloadDigest !== credential.credential.payloadDigest ||
      session.transportClass !== "http" ||
      session.tokenDigest !==
        (yield* sha256(new TextEncoder().encode(result.data.token))) ||
      Date.parse(session.expiresAt) <= (yield* Clock.currentTimeMillis)
    )
      return yield* apiClientError(
        "authentication_refused",
        "The managed-workload session exchange changed its issuer or credential.",
      )
    return { authorization: `Bearer ${result.data.token}` }
  }).pipe(
    Effect.mapError((error) =>
      error instanceof ApiClientError
        ? error
        : apiClientError(
            "authentication_refused",
            "The existing principal could not authorize the requested operation.",
          ),
    ),
  )
}
