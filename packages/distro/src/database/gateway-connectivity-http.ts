import { createHash, createPrivateKey, sign } from "node:crypto"
import {
  decodeGatewayEndpointProbeResult,
  GATEWAY_CONNECTIVITY_SCHEMA_VERSION,
  type GatewayEndpointCandidate,
} from "@outer/gate/contracts/gateway-connectivity"
import {
  decodeGatewayConnectivityHandshakeAttestation,
  decodeGatewayConnectivityHandshakeChallenge,
  GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION,
  type GatewayConnectivityHandshakeChallenge,
  type GatewayConnectivityHandshakeProof,
  gatewayConnectivityHandshakeSigningPayload,
  verifyGatewayConnectivityHandshake,
} from "@outer/gate/contracts/gateway-connectivity-handshake"
import type {
  GatewayRegistryCryptographicVerifier,
  GatewayRegistryDetachedSignature,
} from "@outer/gate/contracts/gateway-identity-registry"
import { Data, Effect, Schema } from "effect"
import type { ContextIdentityPersistenceRepositoryApi } from "#outer/database/context-identity-repository"
import type {
  GatewayAuthenticatedTransport,
  GatewayEndpointProbe,
} from "#outer/database/gateway-connectivity-service"
import type { ComputerKeyApi } from "#outer/computers/computer-key"

const GATEWAY_CONNECTIVITY_HANDSHAKE_PATH =
  "/gateway/v1/connectivity/handshake" as const

type Fetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>

function sha256(value: string) {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`
}

export class GatewayContextRefused extends Data.TaggedError(
  "GatewayContextRefused",
)<{
  readonly code: "context_not_here" | "challenge_expired"
  readonly message: string
}> {}

function transportError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause))
}

function httpRoute(endpoint: string, pathname: string) {
  const url = new URL(endpoint)
  if (url.protocol === "wss:") url.protocol = "https:"
  const prefix = url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "")
  url.pathname = `${prefix}${pathname}`
  url.search = ""
  url.hash = ""
  return url
}

function postJson(input: {
  readonly fetch: Fetch
  readonly endpoint: string
  readonly pathname: string
  readonly body: unknown
}) {
  return Effect.tryPromise({
    try: (signal) =>
      input.fetch(httpRoute(input.endpoint, input.pathname), {
        method: "POST",
        redirect: "error",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(input.body),
        signal,
      }),
    catch: (cause) => cause,
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.flatMap((response) =>
      response.ok
        ? Effect.tryPromise({
            try: () => response.text(),
            catch: (cause) => cause,
          }).pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json)),
            ),
          )
        : Effect.tryPromise({
            try: () => response.text(),
            catch: (cause) => cause,
          }).pipe(
            Effect.flatMap(() =>
              Effect.fail(
                new Error(
                  `Gateway HTTP transport returned ${response.status}.`,
                ),
              ),
            ),
          ),
    ),
  )
}

function challenge(candidate: GatewayEndpointCandidate) {
  const requestedAt = new Date()
  const expiresAt = new Date(requestedAt.getTime() + 30_000)
  return decodeGatewayConnectivityHandshakeChallenge({
    schemaVersion: GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION,
    challengeId: `gateway-handshake:${crypto.randomUUID()}`,
    nonce: `gateway-handshake-nonce:${crypto.randomUUID()}`,
    gatewayContext: candidate.gatewayContext,
    minimumLocationGeneration: candidate.locationGeneration,
    requestedAt: requestedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  })
}

function executeHandshake(input: {
  readonly candidate: GatewayEndpointCandidate
  readonly fetch: Fetch
  readonly verifier: GatewayRegistryCryptographicVerifier
}) {
  return Effect.gen(function* () {
    const request = challenge(input.candidate)
    const response = yield* postJson({
      fetch: input.fetch,
      endpoint: input.candidate.endpoint,
      pathname: GATEWAY_CONNECTIVITY_HANDSHAKE_PATH,
      body: request,
    })
    const envelope = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        ok: Schema.Literal(true),
        data: Schema.Unknown,
      }),
    )(response)
    const attestation = yield* Effect.try({
      try: () => decodeGatewayConnectivityHandshakeAttestation(envelope.data),
      catch: (cause) => cause,
    })
    const identity = yield* verifyGatewayConnectivityHandshake({
      attestation,
      challenge: request,
      now: new Date().toISOString(),
      verifier: input.verifier,
    })
    return {
      identity,
      generation: attestation.proof.authoritativeLocationGeneration,
      routeRef: `https-handshake:${sha256(
        `${input.candidate.candidateId}:${request.challengeId}`,
      )}`,
    }
  })
}

type GatewayConnectivityHttpAdapters = {
  readonly probe: GatewayEndpointProbe
  readonly transport: GatewayAuthenticatedTransport
}

export function makeGatewayConnectivityHttpAdapters(input: {
  readonly verifier: GatewayRegistryCryptographicVerifier
  readonly fetch?: Fetch
}): GatewayConnectivityHttpAdapters {
  const fetcher = input.fetch ?? globalThis.fetch
  const handshake = (candidate: GatewayEndpointCandidate) =>
    executeHandshake({ candidate, fetch: fetcher, verifier: input.verifier })

  return {
    probe: {
      probe: (candidate) => {
        const startedAt = Date.now()
        return handshake(candidate).pipe(
          Effect.map((result) =>
            decodeGatewayEndpointProbeResult({
              schemaVersion: GATEWAY_CONNECTIVITY_SCHEMA_VERSION,
              candidateId: candidate.candidateId,
              reachable: true,
              observedGatewayContext: {
                kind: "context_identity",
                contextIdentityId: result.identity.contextIdentityId,
              },
              observedLocationGeneration: result.generation,
              latencyMs: Math.max(0, Date.now() - startedAt),
              checkedAt: new Date().toISOString(),
              failureCode: null,
            }),
          ),
          Effect.catch((cause) => {
            const code =
              typeof cause === "object" && cause !== null && "code" in cause
                ? String(cause.code)
                : ""
            return Effect.succeed(
              decodeGatewayEndpointProbeResult({
                schemaVersion: GATEWAY_CONNECTIVITY_SCHEMA_VERSION,
                candidateId: candidate.candidateId,
                reachable: false,
                observedGatewayContext: null,
                observedLocationGeneration: null,
                latencyMs: null,
                checkedAt: new Date().toISOString(),
                failureCode: code.includes("identity")
                  ? "identity_mismatch"
                  : code.includes("generation")
                    ? "location_generation_stale"
                    : "unreachable",
              }),
            )
          }),
        )
      },
    },
    transport: {
      open: (candidate) =>
        handshake(candidate).pipe(
          Effect.map((result) => ({
            authenticatedGatewayContext: {
              kind: "context_identity" as const,
              contextIdentityId: result.identity.contextIdentityId,
            },
            authenticatedLocationGeneration: result.generation,
            routeRef: result.routeRef,
          })),
          Effect.mapError(transportError),
        ),
    },
  }
}

export function makeGatewayConnectivityHandshakeAttestation(input: {
  readonly challenge: GatewayConnectivityHandshakeChallenge
  readonly identities: ContextIdentityPersistenceRepositoryApi
  readonly keys: Pick<ComputerKeyApi, "current" | "signingKeyPair">
  readonly now: string
}) {
  return Effect.gen(function* () {
    const { challenge } = input
    if (Date.parse(challenge.expiresAt) <= Date.parse(input.now)) {
      return yield* new GatewayContextRefused({
        code: "challenge_expired",
        message: "The handshake challenge has expired.",
      })
    }
    const identity = yield* input.identities.getIdentity(
      challenge.gatewayContext,
    )
    const bindings = identity
      ? yield* input.identities.listLocationBindings(challenge.gatewayContext)
      : []
    const binding = bindings
      .filter(
        (candidate) =>
          candidate.status === "authoritative" &&
          candidate.location.kind === "local",
      )
      .sort((left, right) => right.generation - left.generation)[0]
    if (
      !identity ||
      !binding ||
      binding.generation < challenge.minimumLocationGeneration
    ) {
      return yield* new GatewayContextRefused({
        code: "context_not_here",
        message:
          "This computer does not hold that Gateway context at the location generation asked for.",
      })
    }
    const current = yield* input.keys.current()
    const privateKey = yield* input.keys.signingKeyPair()
    const proof: GatewayConnectivityHandshakeProof = {
      schemaVersion: GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION,
      challenge,
      gatewayIdentity: identity,
      authoritativeLocationGeneration: binding.generation,
      signedAt: input.now,
    }
    const payload = gatewayConnectivityHandshakeSigningPayload(proof)
    const signature: GatewayRegistryDetachedSignature = {
      algorithm: "Ed25519",
      keyId: current.computerKey.keyId,
      signedPayloadSha256: sha256(payload),
      signatureMultibase: `u${sign(
        null,
        Buffer.from(payload),
        createPrivateKey({
          key: Buffer.from(privateKey.privateKeyPkcs8Base64Url, "base64url"),
          type: "pkcs8",
          format: "der",
        }),
      ).toString("base64url")}`,
    }
    return {
      schemaVersion: GATEWAY_CONNECTIVITY_HANDSHAKE_SCHEMA_VERSION,
      proof,
      signature,
    }
  })
}
