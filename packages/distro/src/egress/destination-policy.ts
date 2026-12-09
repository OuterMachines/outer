import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { lookup } from "node:dns/promises"
import { createHash, randomUUID } from "node:crypto"
import { isIP } from "node:net"
import {
  type ExecutionDestinationClass,
  type ExecutionDestinationDecision,
  ExecutionDestinationDecisionSchema,
  type ExecutionDestinationPolicy,
  ExecutionDestinationPolicySchema,
  type ExecutionInternalDestinationGrant,
  ExecutionInternalDestinationGrantSchema,
  type ExecutionNormalizedDestination,
  ExecutionNormalizedDestinationSchema,
  type ExecutionPeerValidation,
  ExecutionPeerValidationSchema,
  EXECUTION_EGRESS_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-egress"
import { Context, Data, Effect, Layer, Option, Schema } from "effect"

type ExecutionDestinationDnsResolver = (
  hostname: string,
) => Effect.Effect<
  ReadonlyArray<{ readonly address: string; readonly family: 4 | 6 }>,
  Error
>

export type CellEgressPublicDestination = {
  readonly address: string
  readonly port: number
  readonly resolvedFrom?: string
}

export type CellEgressPublicRoute = {
  readonly host: string
  readonly port: number
  readonly observedPeer: (remoteAddress: string | null) => string | null
  readonly refused?: string
}

export const directPublicRoute = (destination: {
  readonly address: string
  readonly port: number
}): CellEgressPublicRoute => ({
  host: destination.address,
  port: destination.port,
  observedPeer: (remoteAddress) => remoteAddress,
})

export class CellEgressPublicDialer extends Context.Service<
  CellEgressPublicDialer,
  {
    readonly route: (
      destination: CellEgressPublicDestination,
    ) => CellEgressPublicRoute
    readonly opensTunnel?: (destination: {
      readonly hostname: string
      readonly port: number
    }) => boolean
  }
>()("@outer/distro/CellEgressPublicDialer") {}

export class ExecutionDestinationDns extends Context.Service<
  ExecutionDestinationDns,
  { readonly resolve: ExecutionDestinationDnsResolver }
>()("@outer/distro/ExecutionDestinationDns") {}

export class ExecutionDestinationPolicyError extends Data.TaggedError(
  "ExecutionDestinationPolicyError",
)<{
  readonly code: "invalid_destination" | "resolution_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

type AuthorizeExecutionDestinationInput = {
  readonly egressAttemptId: string
  readonly attemptId: string
  readonly cellId: string
  readonly url: string
  readonly method: string
  readonly pathClass?: ExecutionNormalizedDestination["pathClass"]
  readonly previousRedirectHopId?: string | null
  readonly policy: ExecutionDestinationPolicy
  readonly internalGrant?: ExecutionInternalDestinationGrant | null
  readonly now?: string
}

type ExecutionDestinationPolicyServiceApi = {
  readonly authorize: (
    input: AuthorizeExecutionDestinationInput,
  ) => Effect.Effect<
    ExecutionDestinationDecision,
    ExecutionDestinationPolicyError
  >
  readonly validatePeer: (input: {
    readonly decision: ExecutionDestinationDecision
    readonly attemptId: string
    readonly cellId: string
    readonly connectedAddress: string | null
    readonly internalGrant?: ExecutionInternalDestinationGrant | null
    readonly validatedAt?: string
  }) => Effect.Effect<ExecutionPeerValidation>
}

export class ExecutionDestinationPolicyService extends Context.Service<
  ExecutionDestinationPolicyService,
  ExecutionDestinationPolicyServiceApi
>()("@outer/distro/ExecutionDestinationPolicyService") {}

const decodePolicy = Schema.decodeUnknownSync(
  ExecutionDestinationPolicySchema,
  {
    onExcessProperty: "error",
  },
)
const decodeGrant = Schema.decodeUnknownSync(
  ExecutionInternalDestinationGrantSchema,
  { onExcessProperty: "error" },
)
const decodeDestination = Schema.decodeUnknownSync(
  ExecutionNormalizedDestinationSchema,
  { onExcessProperty: "error" },
)
const decodeDecision = Schema.decodeUnknownSync(
  ExecutionDestinationDecisionSchema,
  { onExcessProperty: "error" },
)
const decodePeerValidation = Schema.decodeUnknownSync(
  ExecutionPeerValidationSchema,
  { onExcessProperty: "error" },
)

function invalidDestination(message: string, cause?: unknown) {
  return new ExecutionDestinationPolicyError({
    code: "invalid_destination",
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function canonicalIpv4(address: string): string | null {
  const parts = address.split(".")
  if (parts.length !== 4) return null
  const values = parts.map((part) => {
    if (!/^(?:0|[1-9][0-9]{0,2})$/u.test(part)) return null
    const value = Number(part)
    return value <= 255 ? value : null
  })
  return values.some((value) => value === null) ? null : values.join(".")
}

function ipv4Number(address: string): number | null {
  const canonical = canonicalIpv4(address)
  if (!canonical) return null
  return canonical
    .split(".")
    .reduce((value, part) => value * 256 + Number(part), 0)
}

function ipv4InRange(value: number, base: number, prefix: number) {
  const size = 2 ** (32 - prefix)
  return value >= base && value < base + size
}

function classifyIpv4(address: string): ExecutionDestinationClass {
  const value = ipv4Number(address)
  if (value === null) return "invalid_ambiguous"
  const at = (base: string, prefix: number) =>
    ipv4InRange(value, ipv4Number(base)!, prefix)
  if (
    address === "169.254.169.254" ||
    address === "169.254.170.2" ||
    address === "100.100.100.200" ||
    address === "168.63.129.16"
  ) {
    return "metadata_control_plane"
  }
  if (at("127.0.0.0", 8)) return "loopback"
  if (at("169.254.0.0", 16)) return "link_local"
  if (at("10.0.0.0", 8) || at("172.16.0.0", 12) || at("192.168.0.0", 16)) {
    return "private"
  }
  if (at("100.64.0.0", 10)) return "carrier_grade_nat"
  if (
    at("0.0.0.0", 8) ||
    at("192.0.0.0", 24) ||
    at("192.0.2.0", 24) ||
    at("198.18.0.0", 15) ||
    at("198.51.100.0", 24) ||
    at("203.0.113.0", 24) ||
    at("224.0.0.0", 4) ||
    at("240.0.0.0", 4)
  ) {
    return "multicast_reserved"
  }
  return "public"
}

function ipv6Value(address: string): bigint | null {
  const value = address.toLowerCase()
  if (value.includes("%") || value.split("::").length > 2) return null
  const [leftRaw, rightRaw] = value.split("::")
  const expand = (side: string | undefined) =>
    side
      ? side.split(":").flatMap((part) => {
          const ipv4 = canonicalIpv4(part)
          if (!ipv4) return [part]
          const number = ipv4Number(ipv4)!
          return [
            ((number >>> 16) & 0xffff).toString(16),
            (number & 0xffff).toString(16),
          ]
        })
      : []
  const left = expand(leftRaw)
  const right = expand(rightRaw)
  const missing = 8 - left.length - right.length
  if (value.includes("::") ? missing < 1 : missing !== 0) return null
  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => "0"),
    ...right,
  ]
  if (
    groups.length !== 8 ||
    groups.some((group) => !/^[a-f0-9]{1,4}$/u.test(group))
  ) {
    return null
  }
  return groups.reduce(
    (result, group) => (result << 16n) | BigInt(`0x${group}`),
    0n,
  )
}

function ipv6Prefix(value: bigint, prefix: number) {
  return value >> BigInt(128 - prefix)
}

function classifyEmbeddedIpv4(value: bigint): ExecutionDestinationClass {
  const ipv4 = Number(value & 0xffffffffn)
  return classifyIpv4(
    [24, 16, 8, 0].map((shift) => (ipv4 >>> shift) & 255).join("."),
  )
}

const localUseNat64Embeddings = [
  (value: bigint) => value,
  (value: bigint) => value >> 24n,
  (value: bigint) =>
    (((value >> 64n) & 0xffn) << 24n) | ((value >> 32n) & 0xffffffn),
  (value: bigint) =>
    (((value >> 64n) & 0xffffn) << 16n) | ((value >> 40n) & 0xffffn),
]

const destinationClassSeverity: ReadonlyArray<ExecutionDestinationClass> = [
  "public",
  "multicast_reserved",
  "carrier_grade_nat",
  "private",
  "link_local",
  "loopback",
  "metadata_control_plane",
  "invalid_ambiguous",
]

function mostDangerousClass(
  embeddings: ReadonlyArray<bigint>,
): ExecutionDestinationClass {
  return embeddings
    .map(classifyEmbeddedIpv4)
    .reduce((worst, candidate) =>
      destinationClassSeverity.indexOf(candidate) >
      destinationClassSeverity.indexOf(worst)
        ? candidate
        : worst,
    )
}

function classifyLocalUseNat64(value: bigint): ExecutionDestinationClass {
  return mostDangerousClass(
    localUseNat64Embeddings.map((embedded) => embedded(value)),
  )
}

function classifyTeredo(value: bigint): ExecutionDestinationClass {
  return mostDangerousClass([value >> 64n, ~value & 0xffffffffn])
}

const ipv6Ipv4CompatiblePrefix = 0n
const ipv6TeredoPrefix = 0x20010000n
const ipv6ProtocolAssignmentsPrefix = 0x100080n

function classifyIpv6(address: string): ExecutionDestinationClass {
  const value = ipv6Value(address)
  if (value === null) return "invalid_ambiguous"
  if (value === 1n) return "loopback"
  if (value === 0n) return "multicast_reserved"
  if (ipv6Prefix(value, 96) === ipv6Ipv4CompatiblePrefix)
    return classifyEmbeddedIpv4(value)
  if (ipv6Prefix(value, 96) === 0xffffn) return classifyEmbeddedIpv4(value)
  if (ipv6Prefix(value, 96) === 0x64ff9b0000000000000000n) {
    return classifyEmbeddedIpv4(value)
  }
  if (ipv6Prefix(value, 48) === 0x64ff9b0001n) {
    return classifyLocalUseNat64(value)
  }
  if (ipv6Prefix(value, 16) === 0x2002n) {
    return classifyEmbeddedIpv4(value >> 80n)
  }
  if (ipv6Prefix(value, 7) === 0x7en) return "private"
  if (ipv6Prefix(value, 10) === 0x3fan) return "link_local"
  if (ipv6Prefix(value, 8) === 0xffn) return "multicast_reserved"
  if (ipv6Prefix(value, 32) === 0x20010db8n) {
    return "multicast_reserved"
  }
  if (ipv6Prefix(value, 32) === ipv6TeredoPrefix) return classifyTeredo(value)
  if (ipv6Prefix(value, 23) === ipv6ProtocolAssignmentsPrefix)
    return "multicast_reserved"
  return "public"
}

function classifyExecutionNetworkAddress(
  address: string,
): ExecutionDestinationClass {
  const family = isIP(address)
  return family === 4
    ? classifyIpv4(address)
    : family === 6
      ? classifyIpv6(address)
      : "invalid_ambiguous"
}

function canonicalIpv6(address: string) {
  try {
    const hostname = new URL(`http://[${address}]/`).hostname
    return hostname.slice(1, -1).toLowerCase()
  } catch {
    return null
  }
}

function canonicalAddress(address: string, family: 4 | 6) {
  return family === 4 ? canonicalIpv4(address) : canonicalIpv6(address)
}

function rawHostname(input: string): string | null {
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/iu.exec(input)
  if (!match) return null
  const authority = match[1]!
  if (authority.includes("@")) return null
  if (authority.startsWith("[")) {
    const end = authority.indexOf("]")
    return end > 0 ? authority.slice(1, end) : null
  }
  const colon = authority.lastIndexOf(":")
  return colon > -1 ? authority.slice(0, colon) : authority
}

function normalizedAuthority(hostname: string, port: number) {
  return `${hostname.includes(":") ? `[${hostname}]` : hostname}:${port}`
}

type DestinationIdentityInput =
  | {
      readonly egressAttemptId: string
      readonly url: string
      readonly previous: string | null
    }
  | {
      readonly scheme: string
      readonly hostname: string
      readonly port: number
      readonly method: string
      readonly path: string
    }

function stableId(prefix: string, value: DestinationIdentityInput) {
  return `${prefix}:${createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex")}`
}

function internalGrantMatches(input: {
  readonly grant: ExecutionInternalDestinationGrant | null
  readonly destination: ExecutionNormalizedDestination
  readonly attemptId: string
  readonly cellId: string
  readonly now: string
}) {
  const grant = input.grant
  return Boolean(
    grant &&
    Date.parse(grant.expiresAt) > Date.parse(input.now) &&
    grant.attemptId === input.attemptId &&
    grant.cellId === input.cellId &&
    grant.hostname === input.destination.hostname &&
    grant.port === input.destination.port &&
    grant.scheme === input.destination.scheme &&
    grant.method === input.destination.method &&
    grant.normalizedPath === input.destination.normalizedPath,
  )
}

function makeExecutionDestinationPolicyService(
  resolveDns: ExecutionDestinationDnsResolver,
  managed?: Pick<Context.Service.Shape<typeof ManagedPolicy>, "egressDenial">,
): ExecutionDestinationPolicyServiceApi {
  return {
    authorize: (rawInput) =>
      Effect.gen(function* () {
        const policy = decodePolicy(rawInput.policy)
        const internalGrant = rawInput.internalGrant
          ? decodeGrant(rawInput.internalGrant)
          : null
        if (
          Array.from(rawInput.url).some(
            (character) =>
              /\s/u.test(character) ||
              character === "\\" ||
              character.charCodeAt(0) < 32 ||
              character.charCodeAt(0) === 127,
          )
        ) {
          return yield* Effect.fail(
            invalidDestination(
              "Destination URL contains ambiguous whitespace, control characters, or backslashes.",
            ),
          )
        }
        const rawHost = rawHostname(rawInput.url)
        if (!rawHost || rawHost.includes("%")) {
          return yield* Effect.fail(
            invalidDestination(
              "Destination authority is missing, credentialed, or ambiguous.",
            ),
          )
        }
        const parsed = yield* Effect.try({
          try: () => new URL(rawInput.url),
          catch: (cause) =>
            invalidDestination("Destination URL is invalid.", cause),
        })
        if (parsed.username || parsed.password || parsed.hash) {
          return yield* Effect.fail(
            invalidDestination(
              "Destination URL user-info and fragments are forbidden.",
            ),
          )
        }
        const scheme = parsed.protocol.slice(0, -1).toLowerCase()
        if (!["http", "https", "ws", "wss", "git", "ssh"].includes(scheme)) {
          return yield* Effect.fail(
            invalidDestination("Destination scheme is unsupported."),
          )
        }
        const urlHostname = parsed.hostname.replace(/^\[|\]$/gu, "")
        const hostname = urlHostname.replace(/\.$/u, "").toLowerCase()
        const rawIpFamily = isIP(rawHost)
        if (rawIpFamily === 0 && /^(?:0x[a-f0-9]+|[0-9.]+)$/iu.test(rawHost)) {
          return yield* Effect.fail(
            invalidDestination("Non-canonical numeric hosts are forbidden."),
          )
        }
        const directFamily = isIP(hostname)
        const resolved: Effect.Success<
          ReturnType<ExecutionDestinationDnsResolver>
        > =
          directFamily === 4 || directFamily === 6
            ? [
                {
                  address: hostname,
                  family: directFamily,
                },
              ]
            : yield* resolveDns(hostname).pipe(
                Effect.mapError(
                  (cause) =>
                    new ExecutionDestinationPolicyError({
                      code: "resolution_failed",
                      message: "Destination DNS resolution failed.",
                      cause,
                    }),
                ),
              )
        const resolvedAddresses = yield* Effect.forEach(resolved, (entry) =>
          Effect.gen(function* () {
            const address = canonicalAddress(entry.address, entry.family)
            if (!address) {
              return yield* Effect.fail(
                invalidDestination(
                  "Destination resolver returned an invalid network address.",
                ),
              )
            }
            return {
              address,
              family:
                entry.family === 4 ? ("ipv4" as const) : ("ipv6" as const),
              destinationClass: classifyExecutionNetworkAddress(address),
            }
          }),
        )
        const port = parsed.port
          ? Number(parsed.port)
          : scheme === "http" || scheme === "ws"
            ? 80
            : scheme === "https" || scheme === "wss"
              ? 443
              : scheme === "ssh"
                ? 22
                : 9418
        const method = rawInput.method.trim().toUpperCase()
        const redirectHopId = stableId("redirect-hop", {
          egressAttemptId: rawInput.egressAttemptId,
          url: parsed.toString(),
          previous: rawInput.previousRedirectHopId ?? null,
        })
        const destination = decodeDestination({
          schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
          destinationId: stableId("destination", {
            scheme,
            hostname,
            port,
            method,
            path: parsed.pathname,
          }),
          scheme,
          authority: normalizedAuthority(hostname, port),
          hostname,
          port,
          method,
          pathClass: rawInput.pathClass ?? "exact",
          normalizedPath: parsed.pathname || "/",
          redirectHopId,
          previousRedirectHopId: rawInput.previousRedirectHopId ?? null,
          resolvedAddresses,
        })
        const now = rawInput.now ?? new Date().toISOString()
        const classes = new Set(
          destination.resolvedAddresses.map(
            (address) => address.destinationClass,
          ),
        )
        const controlPlaneHostname = policy.controlPlaneHostnames.includes(
          destination.hostname,
        )
        const grantMatches = internalGrantMatches({
          grant: internalGrant,
          destination,
          attemptId: rawInput.attemptId,
          cellId: rawInput.cellId,
          now,
        })
        let decision: "allow" | "deny" = "deny"
        let reason: ExecutionDestinationDecision["reason"] =
          "invalid_destination"
        if (!policy.allowedSchemes.includes(destination.scheme)) {
          reason = "scheme_denied"
        } else if (!policy.allowedPorts.includes(destination.port)) {
          reason = "port_denied"
        } else if (
          classes.has("invalid_ambiguous") ||
          classes.has("multicast_reserved")
        ) {
          reason = "address_class_denied"
        } else if (classes.size > 1) {
          reason = "mixed_address_classes"
        } else if (
          classes.has("public") &&
          managed !== undefined &&
          (yield* managed.egressDenial({
            attemptId: rawInput.attemptId,
            host: hostname,
          })) !== undefined
        ) {
          reason = "hostname_denied"
        } else if (
          classes.has("public") &&
          !controlPlaneHostname &&
          policy.publicDestinations === "allow"
        ) {
          decision = "allow"
          reason = "public_destination_allowed"
        } else if (grantMatches) {
          decision = "allow"
          reason = "internal_destination_granted"
        } else {
          reason = internalGrant
            ? "internal_grant_mismatch"
            : "internal_grant_missing"
        }
        return decodeDecision({
          schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
          decisionId: `destination-decision:${randomUUID()}`,
          egressAttemptId: rawInput.egressAttemptId,
          policyId: policy.policyId,
          policyVersion: policy.version,
          destination,
          internalDestinationGrantId: grantMatches
            ? internalGrant?.grantId
            : null,
          decision,
          reason,
          decidedAt: now,
        })
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof ExecutionDestinationPolicyError
            ? cause
            : invalidDestination(
                "Destination normalization or classification failed.",
                cause,
              ),
        ),
      ),
    validatePeer: (input) =>
      Effect.sync(() => {
        const validatedAt = input.validatedAt ?? new Date().toISOString()
        const connectedAddress = input.connectedAddress
        const family = connectedAddress ? isIP(connectedAddress) : 0
        const canonical =
          connectedAddress && (family === 4 || family === 6)
            ? canonicalAddress(connectedAddress, family)
            : null
        const connectedPeerClass = canonical
          ? classifyExecutionNetworkAddress(canonical)
          : "invalid_ambiguous"
        const resolvedAddressMatch = Boolean(
          canonical &&
          input.decision.destination.resolvedAddresses.some(
            (address) => address.address === canonical,
          ),
        )
        const expectedClasses = new Set(
          input.decision.destination.resolvedAddresses.map(
            (address) => address.destinationClass,
          ),
        )
        const grantMatches = input.internalGrant
          ? internalGrantMatches({
              grant: input.internalGrant,
              destination: input.decision.destination,
              attemptId: input.attemptId,
              cellId: input.cellId,
              now: validatedAt,
            })
          : false
        const reason: ExecutionPeerValidation["reason"] = !canonical
          ? "connection_not_observed"
          : !resolvedAddressMatch
            ? "peer_not_resolved"
            : !expectedClasses.has(connectedPeerClass)
              ? "peer_class_changed"
              : connectedPeerClass !== "public" && !grantMatches
                ? "peer_internal_without_grant"
                : "peer_matches_decision"
        return decodePeerValidation({
          schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
          decisionId: input.decision.decisionId,
          connectedAddress: canonical ?? "unobserved",
          connectedPeerClass,
          resolvedAddressMatch,
          outcome: reason === "peer_matches_decision" ? "accepted" : "refused",
          reason,
          validatedAt,
        })
      }),
  }
}

export const computerDnsResolver: ExecutionDestinationDnsResolver = (
  hostname,
) =>
  Effect.tryPromise({
    try: () =>
      lookup(hostname, { all: true, verbatim: true }).then((addresses) =>
        addresses.flatMap(
          (
            address,
          ): ReadonlyArray<{
            readonly address: string
            readonly family: 4 | 6
          }> =>
            address.family === 4
              ? [{ address: address.address, family: 4 }]
              : address.family === 6
                ? [{ address: address.address, family: 6 }]
                : [],
        ),
      ),
    catch: (cause) => new Error("Destination DNS lookup failed.", { cause }),
  })

export const executionDestinationPolicyServiceLayer = Layer.effect(
  ExecutionDestinationPolicyService,
  Effect.gen(function* () {
    const dns = yield* Effect.serviceOption(ExecutionDestinationDns)
    const managed = yield* Effect.serviceOption(ManagedPolicy)
    return makeExecutionDestinationPolicyService(
      Option.isSome(dns) ? dns.value.resolve : computerDnsResolver,
      Option.getOrUndefined(managed),
    )
  }),
)
