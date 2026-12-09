import { ObjectStoreService } from "@outer/services/object-store"
import {
  type NormalizedTriggerPayload,
  normalizeTriggerCandidatePayload,
  type TriggerPayloadRefusalError,
  type TriggerSource,
} from "@outer/services/trigger"
import { Effect, Context as EffectContext, Layer, Option, Schema } from "effect"
import type { PlatformError } from "effect/PlatformError"
import {
  type AuthenticatedIngressArrivalContext,
  normalizeAuthenticatedProviderArrival,
} from "#outer/ingress/arrival-repository"
import { admitSourceArrival } from "#outer/ingress/source-intake"
import { staticPreparedTriggerSourceCatalog } from "#outer/spaces/services/trigger-sources"
import {
  type AuthenticatedAppIngressFrame,
  adaptAuthenticatedAppIngress,
} from "#outer/runtime/services/app-ingress-plane-adapter"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import * as Crypto from "@outer/utils/crypto"

export const AppIngressUpstreamBoundarySchema = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("request"),
    guarantee: Schema.Literal("ack_after_arrival_commit"),
  }),
  Schema.Struct({
    mode: Schema.Literal("resumable_stream"),
    guarantee: Schema.Literal("resume_after_arrival_commit"),
  }),
  Schema.Struct({
    mode: Schema.Literal("non_replayable"),
    guarantee: Schema.Literal("best_effort_pre_arrival"),
  }),
])
export type AppIngressUpstreamBoundary = Schema.Schema.Type<
  typeof AppIngressUpstreamBoundarySchema
>

export type AuthenticatedAppIngressBinding = {
  readonly expectedAppId: string | null
  readonly source: TriggerSource
  readonly arrivalContext: AuthenticatedIngressArrivalContext
  readonly upstream: AppIngressUpstreamBoundary
}

type AuthenticatedAppIngressBindingResolverApi = {
  readonly resolveBinding: (input: {
    readonly connectionRef: string
    readonly appId: string | null
    readonly eventType: string
  }) => Effect.Effect<AuthenticatedAppIngressBinding | null, Error>
}

export class AuthenticatedAppIngressBindingResolver extends EffectContext.Service<
  AuthenticatedAppIngressBindingResolver,
  AuthenticatedAppIngressBindingResolverApi
>()("@outer/distro/AuthenticatedAppIngressBindingResolver") {}

type AppIngressUpstreamAcknowledgerApi = {
  readonly advance: (input: {
    readonly arrivalId: string
    readonly boundary: Exclude<
      AppIngressUpstreamBoundary,
      { readonly guarantee: "best_effort_pre_arrival" }
    >
  }) => Effect.Effect<void, Error>
}

export class AppIngressUpstreamAcknowledger extends EffectContext.Service<
  AppIngressUpstreamAcknowledger,
  AppIngressUpstreamAcknowledgerApi
>()("@outer/distro/AppIngressUpstreamAcknowledger") {}

/**
 * HTTP/socket request success is emitted only after submit returns. Stream
 * adapters replace this with their durable resume-position writer.
 */
export const requestAppIngressUpstreamAcknowledgerLayer = Layer.succeed(
  AppIngressUpstreamAcknowledger,
  AppIngressUpstreamAcknowledger.of({
    advance: () => Effect.void,
  }),
)

export class AppIngressLiveAdmissionError extends Schema.TaggedError<AppIngressLiveAdmissionError>()(
  "AppIngressLiveAdmissionError",
  {
    code: Schema.Literals([
      "binding_missing",
      "source_unavailable",
      "payload_refused",
      "arrival_commit_failed",
      "identity_conflict",
      "upstream_advance_failed",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

type AppIngressLiveAdmissionResult = {
  readonly arrivalId: string
  readonly admission: "inserted" | "duplicate"
  readonly upstream: AppIngressUpstreamBoundary
  readonly upstreamAdvanced: boolean
  readonly deliveryDeferred: boolean
}

type AppIngressLiveAdmissionRequirements = Effect.Services<
  ReturnType<typeof admitSourceArrival>
>

type AppIngressLiveAdmissionServiceApi = {
  readonly submit: (input: {
    readonly frame: AuthenticatedAppIngressFrame
    readonly workerRef: string
    readonly leaseDurationMs: number
  }) => Effect.Effect<
    AppIngressLiveAdmissionResult,
    AppIngressLiveAdmissionError,
    AppIngressLiveAdmissionRequirements
  >
}

export class AppIngressLiveAdmissionService extends EffectContext.Service<
  AppIngressLiveAdmissionService,
  AppIngressLiveAdmissionServiceApi
>()("@outer/distro/AppIngressLiveAdmissionService") {}

function makeAppIngressLiveAdmissionService(input: {
  readonly bindings: AuthenticatedAppIngressBindingResolverApi | null
  readonly upstream: AppIngressUpstreamAcknowledgerApi
  readonly normalizePayload: (
    request: Parameters<typeof normalizeTriggerCandidatePayload>[0],
  ) => Effect.Effect<
    NormalizedTriggerPayload,
    TriggerPayloadRefusalError | PlatformError
  >
}): AppIngressLiveAdmissionServiceApi {
  return {
    submit: (request) =>
      Effect.gen(function* () {
        if (input.bindings === null)
          return yield* appLiveFailure(
            "binding_missing",
            "No authenticated app ingress binding is active on this computer.",
          )
        const binding = yield* input.bindings
          .resolveBinding({
            connectionRef: request.frame.connectionRef,
            appId: request.frame.appId,
            eventType: request.frame.eventType,
          })
          .pipe(
            Effect.mapError((cause) =>
              appLiveError(
                "binding_missing",
                "Authenticated app ingress binding lookup failed.",
                cause,
              ),
            ),
          )
        if (!binding) {
          return yield* appLiveFailure(
            "binding_missing",
            "No exact authenticated app ingress binding is active.",
          )
        }
        const catalog = yield* staticPreparedTriggerSourceCatalog().pipe(
          Effect.mapError((cause) =>
            appLiveError(
              "source_unavailable",
              "Prepared app sources are unreadable.",
              cause,
            ),
          ),
        )
        const source = catalog.sources.find(
          (entry) =>
            entry.availability !== "installable" &&
            entry.source.bundle === binding.arrivalContext.source.bundle &&
            entry.source.event === binding.arrivalContext.source.event &&
            entry.surfaceFingerprint ===
              binding.arrivalContext.source.surfaceFingerprint &&
            entry.payloadSchemaFingerprint ===
              binding.arrivalContext.source.payloadSchemaFingerprint,
        )?.source
        if (
          source === undefined ||
          canonicalJson(source) !== canonicalJson(binding.source)
        ) {
          return yield* appLiveFailure(
            "source_unavailable",
            "The app binding's exact prepared source is unavailable.",
          )
        }
        const adapted = yield* adaptAuthenticatedAppIngress({
          expectedAppId: binding.expectedAppId,
          source,
          arrivalContext: binding.arrivalContext,
          frame: request.frame,
        }).pipe(
          Effect.mapError((cause) =>
            appLiveError(
              "payload_refused",
              "Authenticated app frame was refused.",
              cause,
            ),
          ),
        )
        if (adapted.candidate.payload.kind !== "inline_json") {
          return yield* appLiveFailure(
            "payload_refused",
            "App live ingress does not accept unstaged upload references.",
          )
        }
        const decodedPayload = adapted.candidate.payload.value
        const normalized = yield* input
          .normalizePayload({
            candidate: adapted.candidate,
            source: adapted.source,
            readUpload: () =>
              Effect.fail(
                new Error(
                  "App staged payloads require a source-owned staging reader.",
                ),
              ),
          })
          .pipe(
            Effect.mapError((cause) =>
              appLiveError(
                "payload_refused",
                "App payload normalization failed.",
                cause,
              ),
            ),
          )
        const arrivalInput = yield* normalizeAuthenticatedProviderArrival({
          context: adapted.arrivalContext,
          candidate: adapted.candidate,
          source: adapted.source,
          decodedPayload,
          payload: normalized,
        }).pipe(
          Effect.mapError((cause) =>
            appLiveError(
              "payload_refused",
              "App frame could not become a host-stamped arrival.",
              cause,
            ),
          ),
        )
        const arrival = yield* admitSourceArrival(arrivalInput).pipe(
          Effect.mapError((cause) =>
            appLiveError(
              "arrival_commit_failed",
              "App arrival did not commit.",
              cause,
            ),
          ),
        )
        if (arrival.status === "identity_conflict") {
          return yield* appLiveFailure(
            "identity_conflict",
            "App replay identity conflicts with an immutable arrival.",
          )
        }
        let upstreamAdvanced = false
        if (binding.upstream.guarantee !== "best_effort_pre_arrival") {
          yield* input.upstream
            .advance({
              arrivalId: arrival.arrival.arrivalId,
              boundary: binding.upstream,
            })
            .pipe(
              Effect.mapError((cause) =>
                appLiveError(
                  "upstream_advance_failed",
                  "App arrival committed but its upstream acknowledgement failed.",
                  cause,
                ),
              ),
            )
          upstreamAdvanced = true
        }
        return {
          arrivalId: arrival.arrival.arrivalId,
          admission: arrival.status,
          upstream: binding.upstream,
          upstreamAdvanced,
          deliveryDeferred: !arrival.delivered,
        }
      }),
  }
}

export const appIngressLiveAdmissionServiceLayer = Layer.effect(
  AppIngressLiveAdmissionService,
  Effect.gen(function* () {
    const bindings = yield* Effect.serviceOption(
      AuthenticatedAppIngressBindingResolver,
    )
    const upstream = yield* AppIngressUpstreamAcknowledger
    const objects = yield* ObjectStoreService
    const digestCrypto = yield* Crypto.Crypto
    return AppIngressLiveAdmissionService.of(
      makeAppIngressLiveAdmissionService({
        bindings: Option.getOrNull(bindings),
        upstream,
        normalizePayload: (normalizationInput) =>
          normalizeTriggerCandidatePayload(normalizationInput).pipe(
            Effect.provideService(ObjectStoreService, objects),
            Effect.provideService(Crypto.Crypto, digestCrypto),
          ),
      }),
    )
  }),
)

function appLiveFailure(
  code: AppIngressLiveAdmissionError["code"],
  message: string,
  cause?: unknown,
) {
  return Effect.fail(appLiveError(code, message, cause))
}

function appLiveError(
  code: AppIngressLiveAdmissionError["code"],
  message: string,
  cause?: unknown,
) {
  return new AppIngressLiveAdmissionError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}
