import { compareCanonicalText } from "@outer/utils/canonical-json"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import type { PlatformError } from "effect/PlatformError"
import {
  type GatewayRecord,
  type GatewayUnknownValue,
  GatewayContentAddressSchema,
  GatewayJsonObjectSchema,
} from "@outer/gate/contracts/common"
import {
  PresentationProjectionFrontierSchema,
  PresentationScopeSchema,
  PresentationSurfaceRefSchema,
} from "@outer/gate/contracts/plugin-presentation"
import { Effect, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export const PRESENTATION_ACTION_MANIFEST_SCHEMA_VERSION =
  "presentation-action-manifest.v1" as const
export const PRESENTATION_ACTION_ENVELOPE_SCHEMA_VERSION =
  "presentation-action-envelope.v1" as const
export const PRESENTATION_ACTION_FENCE_SCHEMA_VERSION =
  "presentation-action-fence.v1" as const

const strictDecodeOptions = { onExcessProperty: "error" } as const
const textEncoder = new TextEncoder()
const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0))
const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const IdentifierSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(192),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
)
const TimestampSchema = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
  Schema.makeFilter((value) =>
    Number.isFinite(Date.parse(value))
      ? undefined
      : "Expected a UTC timestamp.",
  ),
)

export const PresentationActionSemanticOwnerSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("intent"),
    intentKind: IdentifierSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("interaction"),
    interactionKind: IdentifierSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder_action"),
    folderKind: IdentifierSchema,
    actionName: IdentifierSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("callable"),
    capabilityId: IdentifierSchema,
    capabilityFingerprint: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin_lifecycle"),
    operation: Schema.Literals([
      "install",
      "enable",
      "disable",
      "grant",
      "promote",
    ]),
    targetArtifactFingerprint: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("client_navigation"),
    routeId: IdentifierSchema,
  }),
])
export type PresentationActionSemanticOwner = Schema.Schema.Type<
  typeof PresentationActionSemanticOwnerSchema
>

export const PresentationActionDeclarationSchema = Schema.Struct({
  actionId: IdentifierSchema,
  inputSchemaFingerprint: GatewayContentAddressSchema,
  semanticOwner: PresentationActionSemanticOwnerSchema,
})
export type PresentationActionDeclaration = Schema.Schema.Type<
  typeof PresentationActionDeclarationSchema
>

const CanonicalActionDeclarationsSchema = Schema.Array(
  PresentationActionDeclarationSchema,
).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
  Schema.makeFilter((declarations) => {
    const actionIds = declarations.map((declaration) => declaration.actionId)
    if (new Set(actionIds).size !== actionIds.length) {
      return "Presentation action IDs must be unique."
    }
    return actionIds.every(
      (actionId, index) =>
        index === 0 ||
        compareCanonicalText(actionIds[index - 1]!, actionId) < 0,
    )
      ? undefined
      : "Presentation actions must be canonically ordered by action ID."
  }),
)

export const PresentationActionManifestMembersSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_ACTION_MANIFEST_SCHEMA_VERSION),
  artifactFingerprint: GatewayContentAddressSchema,
  contributionFingerprint: GatewayContentAddressSchema,
  declarations: CanonicalActionDeclarationsSchema,
})
export type PresentationActionManifestMembers = Schema.Schema.Type<
  typeof PresentationActionManifestMembersSchema
>

export const PresentationActionManifestSchema = Schema.Struct({
  ...PresentationActionManifestMembersSchema.fields,
  manifestFingerprint: GatewayContentAddressSchema,
})
export type PresentationActionManifest = Schema.Schema.Type<
  typeof PresentationActionManifestSchema
>

export const PresentationActionEnvelopeSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_ACTION_ENVELOPE_SCHEMA_VERSION),
  principalFingerprint: GatewayContentAddressSchema,
  leaseId: IdentifierSchema,
  leaseEpoch: PositiveIntegerSchema,
  surfaceInstanceId: IdentifierSchema,
  surface: PresentationSurfaceRefSchema,
  scope: PresentationScopeSchema,
  viewerIdentityFingerprint: GatewayContentAddressSchema,
  actionManifestFingerprint: GatewayContentAddressSchema,
  actionId: IdentifierSchema,
  inputSchemaFingerprint: GatewayContentAddressSchema,
  inputDigest: GatewayContentAddressSchema,
  idempotencyKey: IdentifierSchema,
  sequence: NonNegativeIntegerSchema,
  projectionFrontier: PresentationProjectionFrontierSchema,
  proposedAt: TimestampSchema,
  input: GatewayJsonObjectSchema,
}).check(
  Schema.makeFilter((envelope) =>
    textEncoder.encode(canonicalJson(envelope.input)).byteLength <= 65_536
      ? undefined
      : "Presentation action input cannot exceed 65536 canonical bytes.",
  ),
  Schema.makeFilter((envelope) =>
    textEncoder.encode(canonicalJson(envelope)).byteLength <= 131_072
      ? undefined
      : "Presentation action envelopes cannot exceed 131072 canonical bytes.",
  ),
)
export type PresentationActionEnvelope = Schema.Schema.Type<
  typeof PresentationActionEnvelopeSchema
>

export const PresentationActionRefusalCodeSchema = Schema.Literals([
  "invalid_manifest",
  "invalid_envelope",
  "principal_mismatch",
  "lease_mismatch",
  "epoch_mismatch",
  "surface_mismatch",
  "scope_mismatch",
  "viewer_mismatch",
  "manifest_mismatch",
  "undeclared_action",
  "wrong_input_schema",
  "invalid_input",
  "input_digest_mismatch",
  "stale_frontier",
  "sequence_mismatch",
  "rate_limited",
  "revoked",
  "post_revocation",
  "idempotency_conflict",
  "fence_capacity_exhausted",
])
export type PresentationActionRefusalCode = Schema.Schema.Type<
  typeof PresentationActionRefusalCodeSchema
>

export const PresentationActionRefusalSchema = Schema.Struct({
  kind: Schema.Literal("presentation_action_refusal"),
  code: PresentationActionRefusalCodeSchema,
  consumer: Schema.Literal("presentation_action_ingress"),
  leaseId: Schema.NullOr(IdentifierSchema),
  actionId: Schema.NullOr(IdentifierSchema),
  message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(320)),
})
export type PresentationActionRefusal = Schema.Schema.Type<
  typeof PresentationActionRefusalSchema
>

export type PresentationActionAdmission =
  | {
      readonly kind: "admitted"
      readonly envelope: PresentationActionEnvelope
      readonly envelopeFingerprint: `sha256:${string}`
      readonly declaration: PresentationActionDeclaration
      readonly decodedInput: GatewayRecord
    }
  | { readonly kind: "refused"; readonly refusal: PresentationActionRefusal }

export const PresentationActionFenceRecordSchema = Schema.Struct({
  idempotencyKey: IdentifierSchema,
  envelopeFingerprint: GatewayContentAddressSchema,
  sequence: NonNegativeIntegerSchema,
  startedAt: TimestampSchema,
})
export type PresentationActionFenceRecord = Schema.Schema.Type<
  typeof PresentationActionFenceRecordSchema
>

export const PresentationActionFenceStateSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_ACTION_FENCE_SCHEMA_VERSION),
  leaseId: IdentifierSchema,
  leaseEpoch: PositiveIntegerSchema,
  principalFingerprint: GatewayContentAddressSchema,
  nextSequence: NonNegativeIntegerSchema,
  status: Schema.Literals(["open", "revoked"]),
  revokedAt: Schema.NullOr(TimestampSchema),
  revocationReason: Schema.NullOr(IdentifierSchema),
  started: Schema.Array(PresentationActionFenceRecordSchema).check(
    Schema.isMaxLength(1_024),
    Schema.makeFilter((records) => {
      const keys = records.map((record) => record.idempotencyKey)
      return new Set(keys).size === keys.length
        ? undefined
        : "Presentation action fence idempotency keys must be unique."
    }),
  ),
}).check(
  Schema.makeFilter((state) =>
    (state.status === "open" &&
      state.revokedAt === null &&
      state.revocationReason === null) ||
    (state.status === "revoked" &&
      state.revokedAt !== null &&
      state.revocationReason !== null)
      ? undefined
      : "Presentation action fence revocation fields must match its status.",
  ),
)
export type PresentationActionFenceState = Schema.Schema.Type<
  typeof PresentationActionFenceStateSchema
>

const ActionFenceEventIdentityFields = {
  leaseId: IdentifierSchema,
  leaseEpoch: PositiveIntegerSchema,
  principalFingerprint: GatewayContentAddressSchema,
}

export const PresentationActionFenceEventSchema = Schema.Union([
  Schema.Struct({
    ...ActionFenceEventIdentityFields,
    kind: Schema.Literal("action"),
    envelopeFingerprint: GatewayContentAddressSchema,
    idempotencyKey: IdentifierSchema,
    sequence: NonNegativeIntegerSchema,
    observedAt: TimestampSchema,
  }),
  Schema.Struct({
    ...ActionFenceEventIdentityFields,
    kind: Schema.Literal("revoke"),
    reason: IdentifierSchema,
    observedAt: TimestampSchema,
  }),
  Schema.Struct({
    ...ActionFenceEventIdentityFields,
    kind: Schema.Literal("teardown"),
    reason: IdentifierSchema,
    observedAt: TimestampSchema,
  }),
])
export type PresentationActionFenceEvent = Schema.Schema.Type<
  typeof PresentationActionFenceEventSchema
>

export type PresentationActionFenceResult =
  | {
      readonly kind: "action_started"
      readonly state: PresentationActionFenceState
      readonly transfer: PresentationActionFenceRecord
    }
  | {
      readonly kind: "action_replayed"
      readonly state: PresentationActionFenceState
      readonly transfer: PresentationActionFenceRecord
    }
  | {
      readonly kind: "revoked"
      readonly state: PresentationActionFenceState
      readonly inFlight: ReadonlyArray<PresentationActionFenceRecord>
    }
  | {
      readonly kind: "teardown_observed"
      readonly state: PresentationActionFenceState
    }
  | {
      readonly kind: "refused"
      readonly state: PresentationActionFenceState
      readonly refusal: PresentationActionRefusal
    }

const decodeManifestMembersStrict = Schema.decodeUnknownSync(
  PresentationActionManifestMembersSchema,
)
const decodeManifestStrict = Schema.decodeUnknownSync(
  PresentationActionManifestSchema,
)
const decodeEnvelopeStrict = Schema.decodeUnknownSync(
  PresentationActionEnvelopeSchema,
)
const decodeFenceStateStrict = Schema.decodeUnknownSync(
  PresentationActionFenceStateSchema,
)
const decodeFenceEventStrict = Schema.decodeUnknownSync(
  PresentationActionFenceEventSchema,
)

export function decodePresentationActionManifest(
  input: GatewayUnknownValue,
): PresentationActionManifest {
  return decodeManifestStrict(input, strictDecodeOptions)
}

export function decodePresentationActionEnvelope(
  input: GatewayUnknownValue,
): PresentationActionEnvelope {
  return decodeEnvelopeStrict(input, strictDecodeOptions)
}

export function decodePresentationActionFenceState(
  input: GatewayUnknownValue,
): PresentationActionFenceState {
  return decodeFenceStateStrict(input, strictDecodeOptions)
}

export function createPresentationActionManifest(input: {
  readonly artifactFingerprint: string
  readonly contributionFingerprint: string
  readonly declarations: ReadonlyArray<PresentationActionDeclaration>
}): Effect.Effect<PresentationActionManifest, PlatformError, Crypto.Crypto> {
  return Effect.gen(function* () {
    const members = decodeManifestMembersStrict(
      {
        schemaVersion: PRESENTATION_ACTION_MANIFEST_SCHEMA_VERSION,
        artifactFingerprint: input.artifactFingerprint,
        contributionFingerprint: input.contributionFingerprint,
        declarations: [...input.declarations].sort((left, right) =>
          compareCanonicalText(left.actionId, right.actionId),
        ),
      },
      strictDecodeOptions,
    )
    const manifestFingerprint = yield* contentAddress(members)
    return decodePresentationActionManifest({ ...members, manifestFingerprint })
  })
}

export function admitPresentationActionManifest(
  input: GatewayUnknownValue,
): Effect.Effect<
  | { readonly kind: "admitted"; readonly manifest: PresentationActionManifest }
  | { readonly kind: "refused"; readonly refusal: PresentationActionRefusal },
  PlatformError,
  Crypto.Crypto
> {
  return Effect.gen(function* () {
    let manifest: PresentationActionManifest
    try {
      manifest = decodePresentationActionManifest(input)
    } catch {
      return actionRefusal(
        "invalid_manifest",
        null,
        null,
        "Presentation action manifest failed strict decoding.",
      )
    }
    const { manifestFingerprint, ...members } = manifest
    const expected = yield* contentAddress(members)
    return expected === manifestFingerprint
      ? { kind: "admitted", manifest }
      : actionRefusal(
          "invalid_manifest",
          null,
          null,
          "Presentation action manifest fingerprint does not match its exact members.",
        )
  })
}

export function createPresentationActionEnvelope(
  input: Omit<PresentationActionEnvelope, "schemaVersion" | "inputDigest">,
): Effect.Effect<PresentationActionEnvelope, PlatformError, Crypto.Crypto> {
  return Effect.gen(function* () {
    const inputDigest = yield* contentAddress(input.input)
    return decodePresentationActionEnvelope({
      ...input,
      schemaVersion: PRESENTATION_ACTION_ENVELOPE_SCHEMA_VERSION,
      inputDigest,
    })
  })
}

export function presentationActionEnvelopeFingerprint(
  input: GatewayUnknownValue,
): Effect.Effect<`sha256:${string}`, PlatformError, Crypto.Crypto> {
  return contentAddress(decodePresentationActionEnvelope(input))
}

export function admitPresentationActionEnvelope(input: {
  readonly envelope: GatewayUnknownValue
  readonly manifest: GatewayUnknownValue
  readonly expected: {
    readonly principalFingerprint: string
    readonly leaseId: string
    readonly leaseEpoch: number
    readonly surfaceInstanceId: string
    readonly surface: GatewayUnknownValue
    readonly scope: GatewayUnknownValue
    readonly viewerIdentityFingerprint: string
    readonly actionManifestFingerprint: string
    readonly projectionFrontier: GatewayUnknownValue
    readonly nextSequence: number
    readonly revoked: boolean
  }
  readonly observedActionsInCurrentSecond: number
  readonly maximumActionsPerSecond: number
  readonly decodeInput: (
    declaration: PresentationActionDeclaration,
    value: GatewayRecord,
  ) => GatewayRecord
}): Effect.Effect<PresentationActionAdmission, PlatformError, Crypto.Crypto> {
  return Effect.gen(function* () {
    let envelope: PresentationActionEnvelope
    try {
      envelope = decodePresentationActionEnvelope(input.envelope)
    } catch {
      return actionRefusal(
        "invalid_envelope",
        null,
        null,
        "Presentation action envelope failed strict decoding.",
      )
    }
    const manifestAdmission = yield* admitPresentationActionManifest(
      input.manifest,
    )
    if (manifestAdmission.kind === "refused") return manifestAdmission
    const manifest = manifestAdmission.manifest
    if (input.expected.revoked) {
      return actionRefusal(
        "revoked",
        envelope.leaseId,
        envelope.actionId,
        "Presentation lease is revoked.",
      )
    }
    const exactChecks: ReadonlyArray<{
      readonly matches: boolean
      readonly code: PresentationActionRefusalCode
      readonly message: string
    }> = [
      {
        matches:
          envelope.principalFingerprint === input.expected.principalFingerprint,
        code: "principal_mismatch",
        message: "Action principal is not current.",
      },
      {
        matches: envelope.leaseId === input.expected.leaseId,
        code: "lease_mismatch",
        message: "Action belongs to another lease.",
      },
      {
        matches: envelope.leaseEpoch === input.expected.leaseEpoch,
        code: "epoch_mismatch",
        message: "Action lease epoch is stale.",
      },
      {
        matches:
          envelope.surfaceInstanceId === input.expected.surfaceInstanceId &&
          same(envelope.surface, input.expected.surface),
        code: "surface_mismatch",
        message: "Action belongs to another surface.",
      },
      {
        matches: same(envelope.scope, input.expected.scope),
        code: "scope_mismatch",
        message: "Action belongs to another scope.",
      },
      {
        matches:
          envelope.viewerIdentityFingerprint ===
          input.expected.viewerIdentityFingerprint,
        code: "viewer_mismatch",
        message: "Action belongs to another viewer.",
      },
      {
        matches:
          envelope.actionManifestFingerprint ===
            input.expected.actionManifestFingerprint &&
          envelope.actionManifestFingerprint === manifest.manifestFingerprint,
        code: "manifest_mismatch",
        message: "Action manifest is stale or substituted.",
      },
      {
        matches: same(
          envelope.projectionFrontier,
          input.expected.projectionFrontier,
        ),
        code: "stale_frontier",
        message: "Action projection frontier is stale.",
      },
      {
        matches: envelope.sequence === input.expected.nextSequence,
        code: "sequence_mismatch",
        message: "Action sequence is not the next frontier.",
      },
    ]
    const failed = exactChecks.find((check) => !check.matches)
    if (failed) {
      return actionRefusal(
        failed.code,
        envelope.leaseId,
        envelope.actionId,
        failed.message,
      )
    }
    if (
      !Number.isSafeInteger(input.observedActionsInCurrentSecond) ||
      input.observedActionsInCurrentSecond < 0 ||
      !Number.isSafeInteger(input.maximumActionsPerSecond) ||
      input.maximumActionsPerSecond < 1 ||
      input.observedActionsInCurrentSecond >= input.maximumActionsPerSecond
    ) {
      return actionRefusal(
        "rate_limited",
        envelope.leaseId,
        envelope.actionId,
        "Presentation action rate ceiling is exhausted.",
      )
    }
    const declaration = manifest.declarations.find(
      (candidate) => candidate.actionId === envelope.actionId,
    )
    if (!declaration) {
      return actionRefusal(
        "undeclared_action",
        envelope.leaseId,
        envelope.actionId,
        "Presentation action is not declared by the exact manifest.",
      )
    }
    if (
      declaration.inputSchemaFingerprint !== envelope.inputSchemaFingerprint
    ) {
      return actionRefusal(
        "wrong_input_schema",
        envelope.leaseId,
        envelope.actionId,
        "Presentation action substituted its input schema fingerprint.",
      )
    }
    let decodedInput: GatewayRecord
    try {
      decodedInput = input.decodeInput(declaration, envelope.input)
    } catch {
      return actionRefusal(
        "invalid_input",
        envelope.leaseId,
        envelope.actionId,
        "Presentation action input failed its admitted schema.",
      )
    }
    const expectedInputDigest = yield* contentAddress(decodedInput)
    if (expectedInputDigest !== envelope.inputDigest) {
      return actionRefusal(
        "input_digest_mismatch",
        envelope.leaseId,
        envelope.actionId,
        "Presentation action input digest does not match decoded input.",
      )
    }
    return {
      kind: "admitted",
      envelope,
      envelopeFingerprint: yield* contentAddress(envelope),
      declaration,
      decodedInput,
    }
  })
}

export function applyPresentationActionFenceEvent(input: {
  readonly state: GatewayUnknownValue
  readonly event: GatewayUnknownValue
}): PresentationActionFenceResult {
  const state = decodePresentationActionFenceState(input.state)
  let event: PresentationActionFenceEvent
  try {
    event = decodeFenceEventStrict(input.event, strictDecodeOptions)
  } catch {
    return {
      kind: "refused",
      state,
      refusal: refusalValue(
        "invalid_envelope",
        state.leaseId,
        null,
        "Presentation action fence event failed strict decoding.",
      ),
    }
  }
  if (event.leaseId !== state.leaseId) {
    return {
      kind: "refused",
      state,
      refusal: refusalValue(
        "lease_mismatch",
        state.leaseId,
        null,
        "Action fence event belongs to another lease.",
      ),
    }
  }
  if (event.leaseEpoch !== state.leaseEpoch) {
    return {
      kind: "refused",
      state,
      refusal: refusalValue(
        "epoch_mismatch",
        state.leaseId,
        null,
        "Action fence event belongs to another lease epoch.",
      ),
    }
  }
  if (event.principalFingerprint !== state.principalFingerprint) {
    return {
      kind: "refused",
      state,
      refusal: refusalValue(
        "principal_mismatch",
        state.leaseId,
        null,
        "Action fence event belongs to another principal.",
      ),
    }
  }
  if (event.kind === "teardown") {
    return { kind: "teardown_observed", state }
  }
  if (event.kind === "revoke") {
    if (state.status === "revoked") {
      return { kind: "revoked", state, inFlight: state.started }
    }
    const next = decodePresentationActionFenceState({
      ...state,
      status: "revoked",
      revokedAt: event.observedAt,
      revocationReason: event.reason,
    })
    return { kind: "revoked", state: next, inFlight: next.started }
  }
  const prior = state.started.find(
    (record) => record.idempotencyKey === event.idempotencyKey,
  )
  if (prior) {
    return prior.envelopeFingerprint === event.envelopeFingerprint
      ? { kind: "action_replayed", state, transfer: prior }
      : {
          kind: "refused",
          state,
          refusal: refusalValue(
            "idempotency_conflict",
            state.leaseId,
            null,
            "Idempotency key was reused for a different action envelope.",
          ),
        }
  }
  if (state.status === "revoked") {
    return {
      kind: "refused",
      state,
      refusal: refusalValue(
        "post_revocation",
        state.leaseId,
        null,
        "Revocation committed before action admission.",
      ),
    }
  }
  if (event.sequence !== state.nextSequence) {
    return {
      kind: "refused",
      state,
      refusal: refusalValue(
        "sequence_mismatch",
        state.leaseId,
        null,
        "Action fence sequence is not the next frontier.",
      ),
    }
  }
  if (state.started.length >= 1_024) {
    return {
      kind: "refused",
      state,
      refusal: refusalValue(
        "fence_capacity_exhausted",
        state.leaseId,
        null,
        "Action fence record ceiling is exhausted.",
      ),
    }
  }
  const transfer = Schema.decodeUnknownSync(
    PresentationActionFenceRecordSchema,
  )(
    {
      idempotencyKey: event.idempotencyKey,
      envelopeFingerprint: event.envelopeFingerprint,
      sequence: event.sequence,
      startedAt: event.observedAt,
    },
    strictDecodeOptions,
  )
  const next = decodePresentationActionFenceState({
    ...state,
    nextSequence: state.nextSequence + 1,
    started: [...state.started, transfer],
  })
  return { kind: "action_started", state: next, transfer }
}

function actionRefusal(
  code: PresentationActionRefusalCode,
  leaseId: string | null,
  actionId: string | null,
  message: string,
): { readonly kind: "refused"; readonly refusal: PresentationActionRefusal } {
  // oxlint-disable-next-line outer-anti-slop/no-known-value-widening -- This explicit type is the stable Gate ABI contract; preserving that owner-facing annotation is intentional.
  return {
    kind: "refused",
    refusal: refusalValue(code, leaseId, actionId, message),
  }
}

function refusalValue(
  code: PresentationActionRefusalCode,
  leaseId: string | null,
  actionId: string | null,
  message: string,
): PresentationActionRefusal {
  return Schema.decodeUnknownSync(PresentationActionRefusalSchema)(
    {
      kind: "presentation_action_refusal",
      code,
      consumer: "presentation_action_ingress",
      leaseId,
      actionId,
      message,
    },
    strictDecodeOptions,
  )
}

function same(left: GatewayUnknownValue, right: GatewayUnknownValue): boolean {
  return canonicalJson(left) === canonicalJson(right)
}

const canonicalJson = sharedCanonicalJson

function contentAddress(
  value: GatewayUnknownValue,
): Effect.Effect<`sha256:${string}`, PlatformError, Crypto.Crypto> {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest(
      "SHA-256",
      textEncoder.encode(canonicalJson(value)),
    )
    return `sha256:${Hex.encode(digest)}` as const
  })
}
