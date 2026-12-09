import {
  GatewayContentAddressSchema,
  GatewayJsonObjectSchema,
} from "@outer/gate/contracts/common"
import {
  PresentationProjectionFrontierSchema,
  PresentationScopeSchema,
  PresentationSurfaceRefSchema,
} from "@outer/gate/contracts/plugin-presentation"
import type { PlatformError } from "effect/PlatformError"
import { Effect, Schema } from "effect"
import {
  canonicalPresentationJson,
  presentationContentAddress,
} from "#services/presentation/canonical"
import * as Crypto from "@outer/utils/crypto"

export const PRESENTATION_CELL_POLICY_SCHEMA_VERSION =
  "presentation-cell-policy.v1" as const
export const PRESENTATION_CELL_PRINCIPAL_SCHEMA_VERSION =
  "presentation-cell-principal.v1" as const
export const PRESENTATION_CELL_LEASE_SCHEMA_VERSION =
  "presentation-cell-lease.v1" as const
export const PRESENTATION_CELL_CHANNEL_SCHEMA_VERSION =
  "presentation-cell-channel.v1" as const
export const PRESENTATION_CELL_PROTOCOL_REF = Object.freeze({
  id: "outer.presentation-cell",
  version: 1,
} as const)
export const PRESENTATION_CELL_SECURITY_PROFILE =
  "opaque-srcdoc-messageport-v1" as const

const strictDecodeOptions = { onExcessProperty: "error" } as const
const PresentationCellBoundaryValueSchema = Schema.Unknown
type PresentationCellBoundaryValue = Schema.Schema.Type<
  typeof PresentationCellBoundaryValueSchema
>
const textEncoder = new TextEncoder()
const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0))
const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const IdentifierSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(160),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
)
const IsoTimestampSchema = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
  Schema.makeFilter((value) =>
    Number.isFinite(Date.parse(value))
      ? undefined
      : "Expected a UTC timestamp.",
  ),
)
const Base64Schema = Schema.String.check(
  Schema.isMinLength(4),
  Schema.isPattern(
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u,
  ),
)

export const PresentationCellHostEnforcedCeilingsSchema = Schema.Struct({
  maximumBundleBytes: PositiveIntegerSchema.check(
    Schema.isLessThanOrEqualTo(8_388_608),
  ),
  maximumMessageBytes: PositiveIntegerSchema.check(
    Schema.isLessThanOrEqualTo(262_144),
  ),
  maximumMessagesPerSecond: PositiveIntegerSchema.check(
    Schema.isLessThanOrEqualTo(120),
  ),
  maximumBufferedMessages: PositiveIntegerSchema.check(
    Schema.isLessThanOrEqualTo(256),
  ),
  heartbeatIntervalMs: PositiveIntegerSchema.check(
    Schema.isGreaterThanOrEqualTo(1_000),
    Schema.isLessThanOrEqualTo(30_000),
  ),
  heartbeatTimeoutMs: PositiveIntegerSchema.check(
    Schema.isGreaterThanOrEqualTo(2_000),
    Schema.isLessThanOrEqualTo(120_000),
  ),
  maximumResizeEventsPerSecond: PositiveIntegerSchema.check(
    Schema.isLessThanOrEqualTo(30),
  ),
  maximumFrameWidth: PositiveIntegerSchema.check(
    Schema.isLessThanOrEqualTo(1_920),
  ),
  maximumFrameHeight: PositiveIntegerSchema.check(
    Schema.isLessThanOrEqualTo(1_200),
  ),
  maximumLifetimeMs: PositiveIntegerSchema.check(
    Schema.isLessThanOrEqualTo(3_600_000),
  ),
}).check(
  Schema.makeFilter((ceilings) =>
    ceilings.heartbeatTimeoutMs >= ceilings.heartbeatIntervalMs * 2
      ? undefined
      : "Heartbeat timeout must allow at least two heartbeat intervals.",
  ),
)
export type PresentationCellHostEnforcedCeilings = Schema.Schema.Type<
  typeof PresentationCellHostEnforcedCeilingsSchema
>

export const PresentationCellPolicySourceKindSchema = Schema.Literals([
  "artifact_requirements",
  "product_policy",
  "surface_policy",
  "client_capability",
  "platform_capability",
])
export type PresentationCellPolicySourceKind = Schema.Schema.Type<
  typeof PresentationCellPolicySourceKindSchema
>

const POLICY_SOURCE_ORDER: ReadonlyArray<PresentationCellPolicySourceKind> = [
  "artifact_requirements",
  "product_policy",
  "surface_policy",
  "client_capability",
  "platform_capability",
]

export const PresentationCellPolicySourceSchema = Schema.Struct({
  kind: PresentationCellPolicySourceKindSchema,
  sourceFingerprint: GatewayContentAddressSchema,
  securityProfile: Schema.Literal(PRESENTATION_CELL_SECURITY_PROFILE),
  isolatedFrameSupported: Schema.Boolean,
  ceilings: PresentationCellHostEnforcedCeilingsSchema,
})
export type PresentationCellPolicySource = Schema.Schema.Type<
  typeof PresentationCellPolicySourceSchema
>

const ClosedPolicySourcesSchema = Schema.Array(
  PresentationCellPolicySourceSchema,
).check(
  Schema.isMinLength(5),
  Schema.isMaxLength(5),
  Schema.makeFilter((sources) => {
    const kinds = sources.map((source) => source.kind)
    return new Set(kinds).size === 5 &&
      kinds.every((kind, index) => kind === POLICY_SOURCE_ORDER[index])
      ? undefined
      : "Effective presentation policy requires exactly one canonically ordered source of every kind."
  }),
)

export const PresentationCellEffectivePolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_CELL_POLICY_SCHEMA_VERSION),
  policyFingerprint: GatewayContentAddressSchema,
  securityProfile: Schema.Literal(PRESENTATION_CELL_SECURITY_PROFILE),
  sandboxFlags: Schema.Array(Schema.Literal("allow-scripts")).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(1),
  ),
  originPolicy: Schema.Literal("opaque"),
  networkPolicy: Schema.Literal("deny"),
  persistencePolicy: Schema.Literal("ephemeral_memory_only"),
  credentialPolicy: Schema.Literal("deny"),
  hostBridgePolicy: Schema.Literal("message_port_only"),
  globalMessagePolicy: Schema.Literal("bootstrap_once_then_ignore"),
  cspFingerprint: GatewayContentAddressSchema,
  permissionsPolicyFingerprint: GatewayContentAddressSchema,
  sources: ClosedPolicySourcesSchema,
  hostEnforced: PresentationCellHostEnforcedCeilingsSchema,
  wrapperSelfChecks: Schema.Struct({
    maximumBundleBytes: PositiveIntegerSchema,
    maximumInboundMessageBytes: PositiveIntegerSchema,
    maximumOutboundMessageBytes: PositiveIntegerSchema,
  }),
  frameSelfReport: Schema.Struct({
    authority: Schema.Literal("advisory_only"),
    metrics: Schema.Array(
      Schema.Literals([
        "content_dimensions",
        "requested_height",
        "heartbeat",
        "runtime_error",
      ]),
    ).check(Schema.isMinLength(4), Schema.isMaxLength(4)),
  }),
}).check(
  Schema.makeFilter((policy) =>
    policy.wrapperSelfChecks.maximumBundleBytes <=
      policy.hostEnforced.maximumBundleBytes &&
    policy.wrapperSelfChecks.maximumInboundMessageBytes <=
      policy.hostEnforced.maximumMessageBytes &&
    policy.wrapperSelfChecks.maximumOutboundMessageBytes <=
      policy.hostEnforced.maximumMessageBytes
      ? undefined
      : "Wrapper self-checks cannot exceed host-enforced ceilings.",
  ),
)
export type PresentationCellEffectivePolicy = Schema.Schema.Type<
  typeof PresentationCellEffectivePolicySchema
>

export const PresentationCellPrincipalMembersSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_CELL_PRINCIPAL_SCHEMA_VERSION),
  pluginArtifactFingerprint: GatewayContentAddressSchema,
  contributionFingerprint: GatewayContentAddressSchema,
  webBundleFingerprint: GatewayContentAddressSchema,
  projectionSchemaFingerprint: GatewayContentAddressSchema,
  actionManifestFingerprint: GatewayContentAddressSchema,
  declaredResourceProfileFingerprint: GatewayContentAddressSchema,
  hostWrapperRuntimeFingerprint: GatewayContentAddressSchema,
  shellAdapterFingerprint: GatewayContentAddressSchema,
  platformSecurityAdapterFingerprint: GatewayContentAddressSchema,
  securityProfileFingerprint: GatewayContentAddressSchema,
  effectivePolicyFingerprint: GatewayContentAddressSchema,
  presentationProtocolFingerprint: GatewayContentAddressSchema,
  runtimeRevisionFingerprint: GatewayContentAddressSchema,
})
export type PresentationCellPrincipalMembers = Schema.Schema.Type<
  typeof PresentationCellPrincipalMembersSchema
>

export const PresentationCellPrincipalSchema = Schema.Struct({
  ...PresentationCellPrincipalMembersSchema.fields,
  principalFingerprint: GatewayContentAddressSchema,
})
export type PresentationCellPrincipal = Schema.Schema.Type<
  typeof PresentationCellPrincipalSchema
>

export const PresentationCellLeaseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_CELL_LEASE_SCHEMA_VERSION),
  leaseId: IdentifierSchema,
  leaseEpoch: PositiveIntegerSchema,
  principalFingerprint: GatewayContentAddressSchema,
  activationFingerprint: GatewayContentAddressSchema,
  viewerIdentityFingerprint: GatewayContentAddressSchema,
  clientId: IdentifierSchema,
  pageId: IdentifierSchema,
  surfaceInstanceId: IdentifierSchema,
  surface: PresentationSurfaceRefSchema,
  scope: PresentationScopeSchema,
  visibilityAndSpaceFingerprint: GatewayContentAddressSchema,
  effectivePolicyFingerprint: GatewayContentAddressSchema,
  projectionFrontier: PresentationProjectionFrontierSchema,
  nextActionSequence: NonNegativeIntegerSchema,
  issuedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
  heartbeatAndResourceCeilings: PresentationCellHostEnforcedCeilingsSchema,
}).check(
  Schema.makeFilter((lease) =>
    Date.parse(lease.expiresAt) > Date.parse(lease.issuedAt)
      ? undefined
      : "Presentation leases must expire after issuance.",
  ),
)
export type PresentationCellLease = Schema.Schema.Type<
  typeof PresentationCellLeaseSchema
>

export const PresentationCellTeardownReasonSchema = Schema.Literals([
  "host_revoked",
  "lease_expired",
  "principal_superseded",
  "policy_changed",
  "heartbeat_timeout",
  "lifetime_exceeded",
  "page_closed",
  "viewer_changed",
  "unsupported_transition",
  "protocol_error",
])

const HostToCellPayloadSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("bundle"),
    bundleFingerprint: GatewayContentAddressSchema,
    bytesBase64: Base64Schema,
  }),
  Schema.Struct({
    kind: Schema.Literal("projection"),
    projectionSchemaFingerprint: GatewayContentAddressSchema,
    frontier: PresentationProjectionFrontierSchema,
    payload: GatewayJsonObjectSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("heartbeat_ack") }),
  Schema.Struct({ kind: Schema.Literal("suspend") }),
  Schema.Struct({ kind: Schema.Literal("resume") }),
  Schema.Struct({
    kind: Schema.Literal("teardown"),
    reason: PresentationCellTeardownReasonSchema,
  }),
])

const CellToHostPayloadSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("ready") }),
  Schema.Struct({ kind: Schema.Literal("heartbeat") }),
  Schema.Struct({
    kind: Schema.Literal("resize"),
    width: PositiveIntegerSchema,
    height: PositiveIntegerSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("runtime_error"),
    errorClass: IdentifierSchema,
    message: Schema.String.check(Schema.isMaxLength(4_096)),
  }),
])

const ChannelHeaderFields = {
  schemaVersion: Schema.Literal(PRESENTATION_CELL_CHANNEL_SCHEMA_VERSION),
  leaseId: IdentifierSchema,
  leaseEpoch: PositiveIntegerSchema,
  principalFingerprint: GatewayContentAddressSchema,
  sequence: NonNegativeIntegerSchema,
}

export const PresentationCellChannelFrameSchema = Schema.Union([
  Schema.Struct({
    ...ChannelHeaderFields,
    direction: Schema.Literal("host_to_cell"),
    payload: HostToCellPayloadSchema,
  }),
  Schema.Struct({
    ...ChannelHeaderFields,
    direction: Schema.Literal("cell_to_host"),
    payload: CellToHostPayloadSchema,
  }),
])
export type PresentationCellChannelFrame = Schema.Schema.Type<
  typeof PresentationCellChannelFrameSchema
>

export const PresentationCellRefusalCodeSchema = Schema.Literals([
  "unsupported_profile",
  "invalid_policy",
  "invalid_lease",
  "invalid_frame",
  "principal_fingerprint_mismatch",
  "policy_mismatch",
  "activation_mismatch",
  "principal_superseded",
  "viewer_mismatch",
  "client_mismatch",
  "page_mismatch",
  "surface_mismatch",
  "scope_mismatch",
  "epoch_mismatch",
  "not_yet_valid",
  "expired",
  "revoked",
  "sequence_mismatch",
  "payload_too_large",
  "rate_limited",
  "resize_rate_limited",
  "buffer_full",
  "heartbeat_expired",
  "lifetime_exceeded",
  "frame_size_exceeded",
])
export type PresentationCellRefusalCode = Schema.Schema.Type<
  typeof PresentationCellRefusalCodeSchema
>

export const PresentationCellRefusalSchema = Schema.Struct({
  kind: Schema.Literal("presentation_cell_refusal"),
  code: PresentationCellRefusalCodeSchema,
  stage: Schema.Literals([
    "policy",
    "principal",
    "lease",
    "bootstrap",
    "channel",
    "action",
  ]),
  leaseId: Schema.NullOr(IdentifierSchema),
  message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(320)),
})
export type PresentationCellRefusal = Schema.Schema.Type<
  typeof PresentationCellRefusalSchema
>

export type PresentationCellAdmission<A> =
  | { readonly kind: "admitted"; readonly value: A }
  | { readonly kind: "refused"; readonly refusal: PresentationCellRefusal }

const decodePolicySourceStrict = Schema.decodeUnknownSync(
  PresentationCellPolicySourceSchema,
)
const decodeEffectivePolicyStrict = Schema.decodeUnknownSync(
  PresentationCellEffectivePolicySchema,
)
const decodePrincipalMembersStrict = Schema.decodeUnknownSync(
  PresentationCellPrincipalMembersSchema,
)
const decodePrincipalStrict = Schema.decodeUnknownSync(
  PresentationCellPrincipalSchema,
)
const decodeLeaseStrict = Schema.decodeUnknownSync(PresentationCellLeaseSchema)
const decodeChannelFrameStrict = Schema.decodeUnknownSync(
  PresentationCellChannelFrameSchema,
)

export function decodePresentationCellEffectivePolicy(
  input: PresentationCellBoundaryValue,
): PresentationCellEffectivePolicy {
  return decodeEffectivePolicyStrict(input, strictDecodeOptions)
}

export function admitPresentationCellEffectivePolicy(
  input: PresentationCellBoundaryValue,
): Effect.Effect<
  PresentationCellAdmission<PresentationCellEffectivePolicy>,
  PlatformError,
  Crypto.Crypto
> {
  return Effect.gen(function* () {
    const policy = yield* Effect.try({
      try: () => decodePresentationCellEffectivePolicy(input),
      catch: () => undefined,
    }).pipe(Effect.option)
    if (policy._tag === "None") {
      return refused(
        "policy",
        "invalid_policy",
        null,
        "Effective presentation policy failed strict decoding.",
      )
    }
    const { policyFingerprint, ...members } = policy.value
    const expected = yield* presentationContentAddress(members)
    return expected === policyFingerprint
      ? { kind: "admitted", value: policy.value }
      : refused(
          "policy",
          "invalid_policy",
          null,
          "Effective presentation policy fingerprint does not match its exact members.",
        )
  })
}

export function decodePresentationCellPrincipal(
  input: PresentationCellBoundaryValue,
): PresentationCellPrincipal {
  return decodePrincipalStrict(input, strictDecodeOptions)
}

export function decodePresentationCellLease(
  input: PresentationCellBoundaryValue,
): PresentationCellLease {
  return decodeLeaseStrict(input, strictDecodeOptions)
}

export function decodePresentationCellChannelFrame(
  input: PresentationCellBoundaryValue,
): PresentationCellChannelFrame {
  return decodeChannelFrameStrict(input, strictDecodeOptions)
}

export function derivePresentationCellEffectivePolicy(input: {
  readonly sources: ReadonlyArray<PresentationCellPolicySource>
  readonly cspFingerprint: string
  readonly permissionsPolicyFingerprint: string
}): Effect.Effect<
  PresentationCellAdmission<PresentationCellEffectivePolicy>,
  PlatformError,
  Crypto.Crypto
> {
  return Effect.gen(function* () {
    const policyFingerprints = yield* Effect.try({
      try: () => ({
        cspFingerprint: Schema.decodeUnknownSync(GatewayContentAddressSchema)(
          input.cspFingerprint,
        ),
        permissionsPolicyFingerprint: Schema.decodeUnknownSync(
          GatewayContentAddressSchema,
        )(input.permissionsPolicyFingerprint),
      }),
      catch: () => undefined,
    }).pipe(Effect.option)
    if (policyFingerprints._tag === "None") {
      return refused(
        "policy",
        "invalid_policy",
        null,
        "Host CSP and Permissions Policy fingerprints must be exact content addresses.",
      )
    }
    const sources = yield* Effect.try({
      try: () =>
        input.sources.map((source) =>
          decodePolicySourceStrict(source, strictDecodeOptions),
        ),
      catch: () => undefined,
    }).pipe(Effect.option)
    if (sources._tag === "None" || sources.value.length !== 5) {
      return refused(
        "policy",
        "unsupported_profile",
        null,
        "Effective policy requires five strict policy sources.",
      )
    }
    const kinds = new Set(sources.value.map((source) => source.kind))
    if (
      kinds.size !== 5 ||
      sources.value.some((source) => !source.isolatedFrameSupported)
    ) {
      return refused(
        "policy",
        "unsupported_profile",
        null,
        "A required policy source cannot satisfy the isolated-frame profile.",
      )
    }
    const orderedSources = [...sources.value].sort(
      (left, right) =>
        POLICY_SOURCE_ORDER.indexOf(left.kind) -
        POLICY_SOURCE_ORDER.indexOf(right.kind),
    )
    const hostEnforced = intersectCeilings(
      orderedSources.map((source) => source.ceilings),
    )
    const members = {
      schemaVersion: PRESENTATION_CELL_POLICY_SCHEMA_VERSION,
      securityProfile: PRESENTATION_CELL_SECURITY_PROFILE,
      sandboxFlags: ["allow-scripts"],
      originPolicy: "opaque",
      networkPolicy: "deny",
      persistencePolicy: "ephemeral_memory_only",
      credentialPolicy: "deny",
      hostBridgePolicy: "message_port_only",
      globalMessagePolicy: "bootstrap_once_then_ignore",
      cspFingerprint: policyFingerprints.value.cspFingerprint,
      permissionsPolicyFingerprint:
        policyFingerprints.value.permissionsPolicyFingerprint,
      sources: orderedSources,
      hostEnforced,
      wrapperSelfChecks: {
        maximumBundleBytes: hostEnforced.maximumBundleBytes,
        maximumInboundMessageBytes: hostEnforced.maximumMessageBytes,
        maximumOutboundMessageBytes: hostEnforced.maximumMessageBytes,
      },
      frameSelfReport: {
        authority: "advisory_only",
        metrics: [
          "content_dimensions",
          "requested_height",
          "heartbeat",
          "runtime_error",
        ],
      },
    } as const
    const policyFingerprint = yield* presentationContentAddress(members)
    return {
      kind: "admitted",
      value: decodePresentationCellEffectivePolicy({
        ...members,
        policyFingerprint,
      }),
    }
  })
}

export function createPresentationCellPrincipal(
  input: PresentationCellPrincipalMembers,
): Effect.Effect<PresentationCellPrincipal, PlatformError, Crypto.Crypto> {
  return Effect.gen(function* () {
    const members = decodePrincipalMembersStrict(input, strictDecodeOptions)
    const principalFingerprint = yield* presentationContentAddress(members)
    return decodePresentationCellPrincipal({ ...members, principalFingerprint })
  })
}

export function admitPresentationCellPrincipal(
  input: PresentationCellBoundaryValue,
): Effect.Effect<
  PresentationCellAdmission<PresentationCellPrincipal>,
  PlatformError,
  Crypto.Crypto
> {
  return Effect.gen(function* () {
    const principal = yield* Effect.try({
      try: () => decodePresentationCellPrincipal(input),
      catch: () => undefined,
    }).pipe(Effect.option)
    if (principal._tag === "None") {
      return refused(
        "principal",
        "principal_fingerprint_mismatch",
        null,
        "Presentation principal failed strict decoding.",
      )
    }
    const { principalFingerprint, ...members } = principal.value
    const expected = yield* presentationContentAddress(members)
    return expected === principalFingerprint
      ? { kind: "admitted", value: principal.value }
      : refused(
          "principal",
          "principal_fingerprint_mismatch",
          null,
          "Presentation principal fingerprint does not match its exact members.",
        )
  })
}

export function admitPresentationCellLeaseUse(input: {
  readonly lease: unknown
  readonly purpose: "bootstrap" | "channel" | "action"
  readonly expected: {
    readonly leaseEpoch: number
    readonly principalFingerprint: string
    readonly activationFingerprint: string
    readonly viewerIdentityFingerprint: string
    readonly clientId: string
    readonly pageId: string
    readonly surfaceInstanceId: string
    readonly surface: unknown
    readonly scope: unknown
    readonly effectivePolicyFingerprint: string
  }
  readonly now: string
  readonly revoked: boolean
}): PresentationCellAdmission<PresentationCellLease> {
  let lease: PresentationCellLease
  try {
    lease = decodePresentationCellLease(input.lease)
  } catch {
    return refused(
      input.purpose,
      "invalid_lease",
      null,
      "Presentation lease failed strict decoding.",
    )
  }
  const stage = input.purpose
  if (input.revoked) {
    return refused(stage, "revoked", lease.leaseId, "Lease is revoked.")
  }
  if (lease.leaseEpoch !== input.expected.leaseEpoch) {
    return refused(
      stage,
      "epoch_mismatch",
      lease.leaseId,
      "Lease epoch is stale.",
    )
  }
  if (lease.principalFingerprint !== input.expected.principalFingerprint) {
    return refused(
      stage,
      "principal_superseded",
      lease.leaseId,
      "Lease principal is no longer current.",
    )
  }
  if (lease.activationFingerprint !== input.expected.activationFingerprint) {
    return refused(
      stage,
      "activation_mismatch",
      lease.leaseId,
      "Lease activation is no longer current.",
    )
  }
  if (
    lease.viewerIdentityFingerprint !== input.expected.viewerIdentityFingerprint
  ) {
    return refused(
      stage,
      "viewer_mismatch",
      lease.leaseId,
      "Lease belongs to another viewer.",
    )
  }
  if (lease.clientId !== input.expected.clientId) {
    return refused(
      stage,
      "client_mismatch",
      lease.leaseId,
      "Lease belongs to another client.",
    )
  }
  if (lease.pageId !== input.expected.pageId) {
    return refused(
      stage,
      "page_mismatch",
      lease.leaseId,
      "Lease belongs to another page.",
    )
  }
  if (lease.surfaceInstanceId !== input.expected.surfaceInstanceId) {
    return refused(
      stage,
      "surface_mismatch",
      lease.leaseId,
      "Lease belongs to another surface instance.",
    )
  }
  if (
    canonicalPresentationJson(lease.surface) !==
    canonicalPresentationJson(input.expected.surface)
  ) {
    return refused(
      stage,
      "surface_mismatch",
      lease.leaseId,
      "Lease surface does not match.",
    )
  }
  if (
    canonicalPresentationJson(lease.scope) !==
    canonicalPresentationJson(input.expected.scope)
  ) {
    return refused(
      stage,
      "scope_mismatch",
      lease.leaseId,
      "Lease scope does not match.",
    )
  }
  if (
    lease.effectivePolicyFingerprint !==
    input.expected.effectivePolicyFingerprint
  ) {
    return refused(
      stage,
      "policy_mismatch",
      lease.leaseId,
      "Lease policy is stale.",
    )
  }
  const now = Date.parse(input.now)
  if (!Number.isFinite(now) || now < Date.parse(lease.issuedAt)) {
    return refused(
      stage,
      "not_yet_valid",
      lease.leaseId,
      "Lease is not yet valid.",
    )
  }
  if (now >= Date.parse(lease.expiresAt)) {
    return refused(stage, "expired", lease.leaseId, "Lease is expired.")
  }
  return { kind: "admitted", value: lease }
}

export function admitPresentationCellChannelFrame(input: {
  readonly frame: unknown
  readonly lease: PresentationCellLease
  readonly expectedSequence: number
  readonly observedMessagesInCurrentSecond: number
  readonly observedResizeEventsInCurrentSecond: number
  readonly bufferedMessages: number
  readonly lastHeartbeatAt: string
  readonly cellCreatedAt: string
  readonly now: string
}): PresentationCellAdmission<PresentationCellChannelFrame> {
  let frame: PresentationCellChannelFrame
  try {
    frame = decodePresentationCellChannelFrame(input.frame)
  } catch {
    return refused(
      "channel",
      "invalid_frame",
      input.lease.leaseId,
      "Channel frame failed strict decoding.",
    )
  }
  const ceilings = input.lease.heartbeatAndResourceCeilings
  const now = Date.parse(input.now)
  const lastHeartbeatAt = Date.parse(input.lastHeartbeatAt)
  const cellCreatedAt = Date.parse(input.cellCreatedAt)
  if (
    !Number.isSafeInteger(input.expectedSequence) ||
    input.expectedSequence < 0 ||
    !Number.isSafeInteger(input.observedMessagesInCurrentSecond) ||
    input.observedMessagesInCurrentSecond < 0 ||
    !Number.isSafeInteger(input.observedResizeEventsInCurrentSecond) ||
    input.observedResizeEventsInCurrentSecond < 0 ||
    !Number.isSafeInteger(input.bufferedMessages) ||
    input.bufferedMessages < 0 ||
    !Number.isFinite(now) ||
    !Number.isFinite(lastHeartbeatAt) ||
    !Number.isFinite(cellCreatedAt)
  ) {
    return refused(
      "channel",
      "invalid_frame",
      input.lease.leaseId,
      "Host channel observations are outside the contract.",
    )
  }
  if (
    frame.leaseId !== input.lease.leaseId ||
    frame.leaseEpoch !== input.lease.leaseEpoch ||
    frame.principalFingerprint !== input.lease.principalFingerprint
  ) {
    return refused(
      "channel",
      "epoch_mismatch",
      input.lease.leaseId,
      "Channel frame does not bind the exact lease principal and epoch.",
    )
  }
  if (frame.sequence !== input.expectedSequence) {
    return refused(
      "channel",
      "sequence_mismatch",
      input.lease.leaseId,
      "Channel frame sequence is not the next frontier.",
    )
  }
  const payloadBytes = textEncoder.encode(
    canonicalPresentationJson(frame),
  ).byteLength
  if (payloadBytes > ceilings.maximumMessageBytes) {
    return refused(
      "channel",
      "payload_too_large",
      input.lease.leaseId,
      "Channel frame exceeds the host-enforced payload ceiling.",
    )
  }
  if (
    frame.payload.kind === "bundle" &&
    decodedBase64Bytes(frame.payload.bytesBase64) > ceilings.maximumBundleBytes
  ) {
    return refused(
      "bootstrap",
      "payload_too_large",
      input.lease.leaseId,
      "Bundle exceeds the host-enforced bundle ceiling.",
    )
  }
  if (
    input.observedMessagesInCurrentSecond >= ceilings.maximumMessagesPerSecond
  ) {
    return refused(
      "channel",
      "rate_limited",
      input.lease.leaseId,
      "Channel message rate ceiling is exhausted.",
    )
  }
  if (input.bufferedMessages >= ceilings.maximumBufferedMessages) {
    return refused(
      "channel",
      "buffer_full",
      input.lease.leaseId,
      "Channel buffer ceiling is exhausted.",
    )
  }
  if (now - lastHeartbeatAt > ceilings.heartbeatTimeoutMs) {
    return refused(
      "channel",
      "heartbeat_expired",
      input.lease.leaseId,
      "Cell heartbeat expired.",
    )
  }
  if (now - cellCreatedAt > ceilings.maximumLifetimeMs) {
    return refused(
      "channel",
      "lifetime_exceeded",
      input.lease.leaseId,
      "Cell lifetime ceiling is exhausted.",
    )
  }
  if (
    frame.direction === "cell_to_host" &&
    frame.payload.kind === "resize" &&
    (frame.payload.width > ceilings.maximumFrameWidth ||
      frame.payload.height > ceilings.maximumFrameHeight)
  ) {
    return refused(
      "channel",
      "frame_size_exceeded",
      input.lease.leaseId,
      "Requested frame size exceeds host-enforced layout ceilings.",
    )
  }
  if (
    frame.direction === "cell_to_host" &&
    frame.payload.kind === "resize" &&
    input.observedResizeEventsInCurrentSecond >=
      ceilings.maximumResizeEventsPerSecond
  ) {
    return refused(
      "channel",
      "resize_rate_limited",
      input.lease.leaseId,
      "Host-observed resize rate ceiling is exhausted.",
    )
  }
  return { kind: "admitted", value: frame }
}

function intersectCeilings(
  values: ReadonlyArray<PresentationCellHostEnforcedCeilings>,
): PresentationCellHostEnforcedCeilings {
  const minimum = (key: keyof PresentationCellHostEnforcedCeilings) =>
    Math.min(...values.map((value) => value[key]))
  return Schema.decodeUnknownSync(PresentationCellHostEnforcedCeilingsSchema)({
    maximumBundleBytes: minimum("maximumBundleBytes"),
    maximumMessageBytes: minimum("maximumMessageBytes"),
    maximumMessagesPerSecond: minimum("maximumMessagesPerSecond"),
    maximumBufferedMessages: minimum("maximumBufferedMessages"),
    heartbeatIntervalMs: minimum("heartbeatIntervalMs"),
    heartbeatTimeoutMs: minimum("heartbeatTimeoutMs"),
    maximumResizeEventsPerSecond: minimum("maximumResizeEventsPerSecond"),
    maximumFrameWidth: minimum("maximumFrameWidth"),
    maximumFrameHeight: minimum("maximumFrameHeight"),
    maximumLifetimeMs: minimum("maximumLifetimeMs"),
  })
}

function refused(
  stage: PresentationCellRefusal["stage"],
  code: PresentationCellRefusalCode,
  leaseId: string | null,
  message: string,
): PresentationCellAdmission<never> {
  return {
    kind: "refused",
    refusal: Schema.decodeUnknownSync(PresentationCellRefusalSchema)({
      kind: "presentation_cell_refusal",
      code,
      stage,
      leaseId,
      message,
    }),
  }
}

function decodedBase64Bytes(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0
  return (value.length / 4) * 3 - padding
}
