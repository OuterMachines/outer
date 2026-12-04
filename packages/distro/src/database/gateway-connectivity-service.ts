import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  decodeGatewayConnectionSelection,
  GATEWAY_CONNECTIVITY_SCHEMA_VERSION,
  GatewayEndpointCandidateSchema,
  GatewayEndpointProbeResultSchema,
  type GatewayConnectionSelection,
  GatewayConnectivityError,
  type GatewayEndpointCandidate,
  type GatewayEndpointProbeResult,
} from "@outer/gate/contracts/gateway-connectivity"
import { Effect, Context as EffectContext, Schema } from "effect"

type GatewayEndpointProvider = {
  readonly listCandidates: (input: {
    readonly gatewayContext: ContextIdentityRef
    readonly minimumLocationGeneration: number
    readonly now: string
  }) => Effect.Effect<ReadonlyArray<GatewayEndpointCandidate>, Error>
}

export type GatewayEndpointProbe = {
  readonly probe: (
    candidate: GatewayEndpointCandidate,
  ) => Effect.Effect<GatewayEndpointProbeResult, Error>
}

export type GatewayAuthenticatedTransport = {
  readonly open: (candidate: GatewayEndpointCandidate) => Effect.Effect<
    {
      readonly authenticatedGatewayContext: ContextIdentityRef
      readonly authenticatedLocationGeneration: number
      readonly routeRef: string
    },
    Error
  >
}

type SelectInput = {
  readonly gatewayContext: ContextIdentityRef
  readonly minimumLocationGeneration: number
  readonly directCandidates?: ReadonlyArray<unknown>
  readonly now: string
}

type GatewayConnectivityServiceApi = {
  readonly select: (
    input: SelectInput,
  ) => Effect.Effect<GatewayConnectionSelection, GatewayConnectivityError>
}

export class GatewayConnectivityService extends EffectContext.Service<
  GatewayConnectivityService,
  GatewayConnectivityServiceApi
>()("@outer/distro/GatewayConnectivityService") {}

function connectivityError(input: {
  readonly code: ConstructorParameters<
    typeof GatewayConnectivityError
  >[0]["code"]
  readonly message: string
  readonly retryable: boolean
  readonly candidateId?: string
  readonly cause?: unknown
}) {
  return new GatewayConnectivityError(input)
}

function isConnectivityError(
  value: unknown,
): value is GatewayConnectivityError {
  return Schema.is(Schema.instanceOf(GatewayConnectivityError))(value)
}

function boundary<A, E>(
  operation: string,
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, GatewayConnectivityError> {
  return effect.pipe(
    Effect.catch((cause) =>
      isConnectivityError(cause)
        ? Effect.fail(cause)
        : Effect.fail(
            connectivityError({
              code: "gateway_authenticated_transport_refused",
              message: `Gateway connectivity ${operation} failed.`,
              retryable: false,
              cause,
            }),
          ),
    ),
  )
}

function decodeCandidate(value: unknown) {
  return Schema.decodeUnknownEffect(GatewayEndpointCandidateSchema)(value).pipe(
    Effect.mapError((cause) =>
      isConnectivityError(cause)
        ? cause
        : connectivityError({
            code: "gateway_endpoint_invalid",
            message: "Gateway endpoint candidate failed strict decoding.",
            retryable: false,
            cause,
          }),
    ),
  )
}

function decodeProbe(value: unknown, candidateId: string) {
  return Schema.decodeUnknownEffect(GatewayEndpointProbeResultSchema)(
    value,
  ).pipe(
    Effect.mapError((cause) =>
      connectivityError({
        code: "gateway_endpoint_unreachable",
        message: "Gateway endpoint probe returned an invalid result.",
        retryable: true,
        candidateId,
        cause,
      }),
    ),
  )
}

function identityEquals(left: ContextIdentityRef, right: ContextIdentityRef) {
  return left.contextIdentityId === right.contextIdentityId
}

function candidateOrder(candidate: GatewayEndpointCandidate) {
  switch (candidate.sourceKind) {
    case "direct":
      return 0
    case "provider":
      return 1
  }
  throw new Error("Unknown Gateway endpoint source kind.")
}

export function makeGatewayConnectivityService(input: {
  readonly providers: ReadonlyArray<GatewayEndpointProvider>
  readonly probe: GatewayEndpointProbe
  readonly transport: GatewayAuthenticatedTransport
}): GatewayConnectivityServiceApi {
  const { providers, probe, transport } = input

  const providerCandidates = (selectInput: SelectInput) =>
    Effect.gen(function* () {
      let failed = false
      const candidates: GatewayEndpointCandidate[] = []
      for (const provider of providers) {
        const supplied = yield* provider
          .listCandidates({
            gatewayContext: selectInput.gatewayContext,
            minimumLocationGeneration: selectInput.minimumLocationGeneration,
            now: selectInput.now,
          })
          .pipe(
            Effect.match({
              onFailure: () => {
                failed = true
                return []
              },
              onSuccess: (value) => value,
            }),
          )
        for (const value of supplied) {
          const candidate = yield* decodeCandidate(value).pipe(
            Effect.mapError((cause) => {
              failed = true
              return cause
            }),
            Effect.option,
          )
          if (candidate._tag === "Some") {
            if (candidate.value.sourceKind !== "provider") {
              failed = true
            } else {
              candidates.push(candidate.value)
            }
          }
        }
      }
      return { candidates, failed }
    })

  const select = (selectInput: SelectInput) =>
    Effect.gen(function* () {
      if (
        !Number.isInteger(selectInput.minimumLocationGeneration) ||
        selectInput.minimumLocationGeneration < 1 ||
        !Number.isFinite(Date.parse(selectInput.now))
      ) {
        return yield* Effect.fail(
          connectivityError({
            code: "gateway_endpoint_invalid",
            message:
              "Gateway selection identity, generation, or time is invalid.",
            retryable: false,
          }),
        )
      }
      const direct: GatewayEndpointCandidate[] = []
      for (const value of selectInput.directCandidates ?? []) {
        const candidate = yield* decodeCandidate(value)
        if (candidate.sourceKind !== "direct") {
          return yield* Effect.fail(
            connectivityError({
              code: "gateway_endpoint_invalid",
              message:
                "Caller-supplied direct candidates must declare the direct source kind.",
              retryable: false,
              candidateId: candidate.candidateId,
            }),
          )
        }
        direct.push(candidate)
      }
      let providerResult: {
        readonly candidates: ReadonlyArray<GatewayEndpointCandidate>
        readonly failed: boolean
      } | null = null
      let lastFailure: GatewayConnectivityError | null = null
      for (const sourceTier of ["local", "provider"] as const) {
        if (sourceTier === "provider") {
          providerResult = yield* providerCandidates(selectInput)
        }
        const candidates = (
          sourceTier === "local"
            ? [...direct]
            : [...(providerResult?.candidates ?? [])]
        ).sort(
          (left, right) =>
            candidateOrder(left) - candidateOrder(right) ||
            left.priority - right.priority ||
            left.candidateId.localeCompare(right.candidateId),
        )
        for (const candidate of candidates) {
          if (
            !identityEquals(
              candidate.gatewayContext,
              selectInput.gatewayContext,
            )
          ) {
            lastFailure = connectivityError({
              code: "gateway_identity_mismatch",
              message: "Gateway endpoint advertises another gateway identity.",
              retryable: false,
              candidateId: candidate.candidateId,
            })
            continue
          }
          if (
            candidate.locationGeneration < selectInput.minimumLocationGeneration
          ) {
            lastFailure = connectivityError({
              code: "gateway_location_generation_stale",
              message:
                "Gateway endpoint advertises a stale location generation.",
              retryable: false,
              candidateId: candidate.candidateId,
            })
            continue
          }
          if (
            candidate.expiresAt !== null &&
            Date.parse(candidate.expiresAt) <= Date.parse(selectInput.now)
          ) {
            lastFailure = connectivityError({
              code: "gateway_endpoint_unreachable",
              message: "Gateway endpoint advertisement has expired.",
              retryable: true,
              candidateId: candidate.candidateId,
            })
            continue
          }
          const probed = yield* probe.probe(candidate).pipe(
            Effect.flatMap((value) =>
              decodeProbe(value, candidate.candidateId),
            ),
            Effect.mapError((cause) =>
              isConnectivityError(cause)
                ? cause
                : connectivityError({
                    code: "gateway_endpoint_unreachable",
                    message: "Gateway endpoint probe failed.",
                    retryable: true,
                    candidateId: candidate.candidateId,
                    cause,
                  }),
            ),
            Effect.match({
              onFailure: (failure) => ({ failure }) as const,
              onSuccess: (value) => ({ value }) as const,
            }),
          )
          if ("failure" in probed) {
            lastFailure = probed.failure
            continue
          }
          const result: GatewayEndpointProbeResult = probed.value
          if (!result.reachable) {
            lastFailure = connectivityError({
              code:
                result.failureCode === "identity_mismatch"
                  ? "gateway_identity_mismatch"
                  : result.failureCode === "location_generation_stale"
                    ? "gateway_location_generation_stale"
                    : "gateway_endpoint_unreachable",
              message: "Gateway endpoint probe did not establish reachability.",
              retryable: result.failureCode === "unreachable",
              candidateId: candidate.candidateId,
            })
            continue
          }
          if (
            !identityEquals(
              result.observedGatewayContext!,
              selectInput.gatewayContext,
            )
          ) {
            lastFailure = connectivityError({
              code: "gateway_identity_mismatch",
              message:
                "Gateway endpoint probe observed another gateway identity.",
              retryable: false,
              candidateId: candidate.candidateId,
            })
            continue
          }
          if (
            result.observedLocationGeneration! <
            selectInput.minimumLocationGeneration
          ) {
            lastFailure = connectivityError({
              code: "gateway_location_generation_stale",
              message:
                "Gateway endpoint probe observed a stale location generation.",
              retryable: false,
              candidateId: candidate.candidateId,
            })
            continue
          }
          const opened = yield* transport.open(candidate).pipe(
            Effect.match({
              onFailure: (cause) => ({ cause }) as const,
              onSuccess: (value) => ({ value }) as const,
            }),
          )
          if ("cause" in opened) {
            lastFailure = connectivityError({
              code: "gateway_authenticated_transport_refused",
              message: "Gateway authenticated transport refused the endpoint.",
              retryable: true,
              candidateId: candidate.candidateId,
              cause: opened.cause,
            })
            continue
          }
          if (
            !identityEquals(
              opened.value.authenticatedGatewayContext,
              selectInput.gatewayContext,
            )
          ) {
            lastFailure = connectivityError({
              code: "gateway_identity_mismatch",
              message:
                "Authenticated gateway transport established another identity.",
              retryable: false,
              candidateId: candidate.candidateId,
            })
            continue
          }
          if (
            opened.value.authenticatedLocationGeneration <
            selectInput.minimumLocationGeneration
          ) {
            lastFailure = connectivityError({
              code: "gateway_location_generation_stale",
              message:
                "Authenticated gateway transport established a stale location.",
              retryable: false,
              candidateId: candidate.candidateId,
            })
            continue
          }
          return yield* Effect.try({
            try: () =>
              decodeGatewayConnectionSelection({
                schemaVersion: GATEWAY_CONNECTIVITY_SCHEMA_VERSION,
                candidate,
                authenticatedGatewayContext:
                  opened.value.authenticatedGatewayContext,
                authenticatedLocationGeneration:
                  opened.value.authenticatedLocationGeneration,
                routeRef: opened.value.routeRef,
                selectedAt: selectInput.now,
              }),
            catch: (cause) =>
              connectivityError({
                code: "gateway_authenticated_transport_refused",
                message:
                  "Authenticated gateway route failed strict selection decoding.",
                retryable: false,
                candidateId: candidate.candidateId,
                cause,
              }),
          })
        }
      }
      if (lastFailure) return yield* Effect.fail(lastFailure)
      return yield* Effect.fail(
        connectivityError({
          code: providerResult?.failed
            ? "gateway_endpoint_provider_failed"
            : "gateway_endpoint_unreachable",
          message: "No secure authenticated gateway route is available.",
          retryable: true,
        }),
      )
    })

  return {
    select: (selectInput) => boundary("selection", select(selectInput)),
  }
}
