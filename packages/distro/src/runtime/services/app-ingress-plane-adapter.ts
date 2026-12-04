import {
  decodeProviderTriggerCandidate,
  PROVIDER_TRIGGER_CANDIDATE_SCHEMA_VERSION,
  ProviderCandidatePayloadSchema,
  type ProviderTriggerCandidate,
  type TriggerSource,
  TriggerSourceSchema,
} from "@outer/services/trigger"
import { Effect, Schema } from "effect"
import {
  type AuthenticatedIngressArrivalContext,
  AuthenticatedIngressArrivalContextSchema,
} from "#outer/ingress/arrival-repository"

export const AUTHENTICATED_APP_INGRESS_FRAME_SCHEMA_VERSION =
  "authenticated-app-ingress-frame.v1" as const

const ReferenceSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
const TimestampSchema = Schema.String.check(
  Schema.makeFilter((value) => {
    const epochMs = Date.parse(value)
    return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value
      ? undefined
      : "Expected a canonical UTC ISO timestamp."
  }),
)

/**
 * Source-authenticated app fact frame. Queue status, mutable target selection,
 * rendered prompts, Space slugs, thread IDs, and run IDs are intentionally not
 * part of this boundary.
 */
export const AuthenticatedAppIngressFrameSchema = Schema.Struct({
  schemaVersion: Schema.Literal(AUTHENTICATED_APP_INGRESS_FRAME_SCHEMA_VERSION),
  authenticated: Schema.Literal(true),
  connectionRef: ReferenceSchema,
  appId: Schema.NullOr(ReferenceSchema),
  eventType: ReferenceSchema,
  identity: Schema.Struct({
    externalEventId: ReferenceSchema,
    revisionId: Schema.optional(ReferenceSchema),
  }),
  occurredAt: TimestampSchema,
  payload: ProviderCandidatePayloadSchema,
  providerProofRef: Schema.optional(ReferenceSchema),
})
export type AuthenticatedAppIngressFrame = Schema.Schema.Type<
  typeof AuthenticatedAppIngressFrameSchema
>

export class AuthenticatedAppIngressPlaneError extends Schema.TaggedError<AuthenticatedAppIngressPlaneError>()(
  "AuthenticatedAppIngressPlaneError",
  {
    code: Schema.Literals([
      "schema_refused",
      "authentication_mismatch",
      "source_mismatch",
      "artifact_mismatch",
      "payload_refused",
      "arrival_admission_failed",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

const strictDecodeOptions = { onExcessProperty: "error" as const }
const decodeFrame = Schema.decodeUnknownSync(AuthenticatedAppIngressFrameSchema)
const decodeSource = Schema.decodeUnknownSync(TriggerSourceSchema)
const decodeArrivalContext = Schema.decodeUnknownSync(
  AuthenticatedIngressArrivalContextSchema,
)
export function adaptAuthenticatedAppIngress(input: {
  readonly expectedAppId: string | null
  readonly source: TriggerSource
  readonly arrivalContext: AuthenticatedIngressArrivalContext
  readonly frame: AuthenticatedAppIngressFrame
}): Effect.Effect<
  {
    readonly candidate: ProviderTriggerCandidate
    readonly source: TriggerSource
    readonly arrivalContext: AuthenticatedIngressArrivalContext
  },
  AuthenticatedAppIngressPlaneError
> {
  return Effect.gen(function* () {
    const decoded = yield* Effect.try({
      try: () => ({
        frame: decodeFrame(input.frame, strictDecodeOptions),
        source: decodeSource(input.source, strictDecodeOptions),
        arrivalContext: decodeArrivalContext(
          input.arrivalContext,
          strictDecodeOptions,
        ),
      }),
      catch: (cause) =>
        planeError(
          "schema_refused",
          "Authenticated app ingress input failed strict host decoding.",
          cause,
        ),
    })
    if (
      decoded.arrivalContext.connectionRef !== decoded.frame.connectionRef ||
      decoded.frame.appId !== input.expectedAppId
    ) {
      return yield* planeError(
        "authentication_mismatch",
        "App frame does not belong to the authenticated connection and app.",
      )
    }
    if (
      decoded.source.bundle !== decoded.arrivalContext.source.bundle ||
      decoded.source.event !== decoded.arrivalContext.source.event ||
      decoded.source.event !== decoded.frame.eventType
    ) {
      return yield* planeError(
        "source_mismatch",
        "App frame, prepared source, and authenticated source context must match exactly.",
      )
    }
    const artifactFingerprint =
      decoded.arrivalContext.artifact.artifactFingerprint
    if (!artifactFingerprint) {
      return yield* planeError(
        "artifact_mismatch",
        "Authenticated app ingress requires a content-addressed artifact fingerprint.",
      )
    }
    const candidate = yield* Effect.try({
      try: () =>
        decodeProviderTriggerCandidate({
          schemaVersion: PROVIDER_TRIGGER_CANDIDATE_SCHEMA_VERSION,
          source: {
            bundle: decoded.source.bundle,
            event: decoded.source.event,
            surfaceFingerprint:
              decoded.arrivalContext.source.surfaceFingerprint,
          },
          artifactFingerprint,
          runtimeGeneration:
            decoded.arrivalContext.configuration.runtimeGeneration,
          identity: decoded.frame.identity,
          occurredAt: decoded.frame.occurredAt,
          payload: decoded.frame.payload,
          ...(decoded.frame.providerProofRef
            ? { providerProofRef: decoded.frame.providerProofRef }
            : {}),
        }),
      catch: (cause) =>
        planeError(
          "schema_refused",
          "Authenticated app frame could not become a typed provider candidate.",
          cause,
        ),
    })
    return {
      candidate,
      source: decoded.source,
      arrivalContext: decoded.arrivalContext,
    }
  })
}

function planeError(
  code: AuthenticatedAppIngressPlaneError["code"],
  message: string,
  cause?: unknown,
) {
  return new AuthenticatedAppIngressPlaneError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}
