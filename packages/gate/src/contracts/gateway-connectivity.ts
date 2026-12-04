import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { decodeUnknownSyncWithVersionGuard } from "@outer/gate/contracts/schema-version"
import { Data, Schema } from "effect"

export const GATEWAY_CONNECTIVITY_SCHEMA_VERSION =
  "gateway-connectivity.v1" as const

const NonEmptyString = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(1024),
)
const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveGeneration = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
export function isLoopbackHttpEndpoint(endpoint: URL) {
  return (
    endpoint.protocol === "http:" &&
    ["127.0.0.1", "[::1]"].includes(endpoint.hostname)
  )
}

const SecureEndpoint = Schema.String.check(
  Schema.makeFilter((value) => {
    try {
      const endpoint = new URL(value)
      return (["https:", "wss:"].includes(endpoint.protocol) ||
        isLoopbackHttpEndpoint(endpoint)) &&
        endpoint.username === "" &&
        endpoint.password === "" &&
        endpoint.search === "" &&
        endpoint.hash === ""
        ? undefined
        : "Gateway endpoints require HTTPS/WSS, or HTTP on a loopback address, and cannot embed identity, credentials, query state, or fragments."
    } catch {
      return "Gateway endpoint is not a valid secure URL."
    }
  }),
)
const GatewayConnectivityCandidateIdSchema = NonEmptyString
const GatewayConnectivitySourceRefSchema = NonEmptyString

export const GatewayEndpointCandidateSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_CONNECTIVITY_SCHEMA_VERSION),
  candidateId: GatewayConnectivityCandidateIdSchema,
  sourceKind: Schema.Literals(["direct", "provider"]),
  sourceRef: GatewayConnectivitySourceRefSchema,
  gatewayContext: ContextIdentityRefSchema,
  locationGeneration: PositiveGeneration,
  endpoint: SecureEndpoint,
  displayLabel: NonEmptyString,
  priority: NonNegativeInteger,
  advertisedAt: NonEmptyString,
  expiresAt: Schema.NullOr(NonEmptyString),
})
export type GatewayEndpointCandidate = Schema.Codec.Encoded<
  typeof GatewayEndpointCandidateSchema
>

export const GatewayEndpointProbeResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_CONNECTIVITY_SCHEMA_VERSION),
  candidateId: GatewayConnectivityCandidateIdSchema,
  reachable: Schema.Boolean,
  observedGatewayContext: Schema.NullOr(ContextIdentityRefSchema),
  observedLocationGeneration: Schema.NullOr(PositiveGeneration),
  latencyMs: Schema.NullOr(NonNegativeInteger),
  checkedAt: NonEmptyString,
  failureCode: Schema.NullOr(
    Schema.Literals([
      "unreachable",
      "identity_mismatch",
      "location_generation_stale",
      "transport_refused",
    ]),
  ),
}).check(
  Schema.makeFilter((probe) =>
    probe.reachable
      ? probe.observedGatewayContext !== null &&
        probe.observedLocationGeneration !== null &&
        probe.latencyMs !== null &&
        probe.failureCode === null
        ? undefined
        : "A reachable gateway probe requires exact observed identity, generation, and latency."
      : probe.observedGatewayContext === null &&
          probe.observedLocationGeneration === null &&
          probe.latencyMs === null &&
          probe.failureCode !== null
        ? undefined
        : "An unreachable gateway probe carries only its typed failure.",
  ),
)
export type GatewayEndpointProbeResult = Schema.Codec.Encoded<
  typeof GatewayEndpointProbeResultSchema
>
const GatewayConnectivityRouteRefSchema = NonEmptyString

export const GatewayConnectionSelectionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_CONNECTIVITY_SCHEMA_VERSION),
  candidate: GatewayEndpointCandidateSchema,
  authenticatedGatewayContext: ContextIdentityRefSchema,
  authenticatedLocationGeneration: PositiveGeneration,
  routeRef: GatewayConnectivityRouteRefSchema,
  selectedAt: NonEmptyString,
})
export type GatewayConnectionSelection = Schema.Codec.Encoded<
  typeof GatewayConnectionSelectionSchema
>

export const GatewayConnectivityFailureCodeSchema = Schema.Literals([
  "gateway_endpoint_invalid",
  "gateway_endpoint_provider_failed",
  "gateway_endpoint_unreachable",
  "gateway_identity_mismatch",
  "gateway_location_generation_stale",
  "gateway_authenticated_transport_refused",
])
export type GatewayConnectivityFailureCode = Schema.Schema.Type<
  typeof GatewayConnectivityFailureCodeSchema
>

export class GatewayConnectivityError extends Data.TaggedError(
  "GatewayConnectivityError",
)<{
  readonly code: GatewayConnectivityFailureCode
  readonly message: string
  readonly retryable: boolean
  readonly candidateId?: string
  readonly cause?: GatewayUnknownValue
}> {}

const forbiddenKeys = new Set([
  "credential",
  "secret",
  "token",
  "grant",
  "share",
  "rootRef",
  "taskRef",
  "evidenceRefs",
])

function containsForbiddenMaterial(value: GatewayUnknownValue): boolean {
  if (Array.isArray(value)) return value.some(containsForbiddenMaterial)
  if (!value || typeof value !== "object") return false
  return Object.entries(value).some(
    ([key, nested]) =>
      forbiddenKeys.has(key) || containsForbiddenMaterial(nested),
  )
}

function decoder<S extends Schema.Decoder<GatewayUnknownValue>>(input: {
  readonly schema: S
  readonly schemaName: string
}) {
  const decode = decodeUnknownSyncWithVersionGuard({
    ...input,
    supportedVersion: GATEWAY_CONNECTIVITY_SCHEMA_VERSION,
  })
  return (value: GatewayUnknownValue) => {
    if (containsForbiddenMaterial(value)) {
      throw new GatewayConnectivityError({
        code: "gateway_endpoint_invalid",
        message:
          "Gateway reachability contracts cannot carry credentials, product authority, or Evidence.",
        retryable: false,
      })
    }
    return decode(value)
  }
}

export const decodeGatewayEndpointProbeResult = decoder({
  schema: GatewayEndpointProbeResultSchema,
  schemaName: "GatewayEndpointProbeResult",
})
export const decodeGatewayConnectionSelection = decoder({
  schema: GatewayConnectionSelectionSchema,
  schemaName: "GatewayConnectionSelection",
})
