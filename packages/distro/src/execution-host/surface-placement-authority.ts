import {
  EXECUTION_SURFACE_RESERVATION_SCHEMA_VERSION,
  decodeExecutionSurfaceReservationRequest,
  decodeExecutionSurfaceReservationResult,
  type ExecutionSurfaceAttemptBinding,
  type ExecutionSurfaceOffer,
  type ExecutionSurfaceOfferRef,
  type ExecutionSurfaceReservationRefusalCode,
  type ExecutionSurfaceReservationRequest,
  type ExecutionSurfaceReservationResult,
} from "@outer/gate/contracts"
import { Data, Effect, Context as EffectContext, Layer } from "effect"
import {
  executionSurfacePlacementContentAddress,
  EXECUTION_SURFACE_ATTEMPT_BINDING_SCHEMA_VERSION,
  EXECUTION_SURFACE_SELECTED_OFFER_SCHEMA_VERSION,
} from "#outer/execution-host/capability-placement"
import {
  SurfacePlacementRepository,
  type SurfacePlacementRepositoryError,
} from "#outer/execution-host/surface-placement-repository"
import * as Crypto from "@outer/utils/crypto"

const RESERVATION_REQUEST_NAMESPACE =
  "outer.execution-surface-reservation-request.v1"
const RESERVATION_RECEIPT_NAMESPACE =
  "outer.execution-surface-reservation-receipt.v1"
const RESERVATION_REFUSAL_NAMESPACE =
  "outer.execution-surface-reservation-refusal.v1"

export class SurfacePlacementAuthorityError extends Data.TaggedError(
  "SurfacePlacementAuthorityError",
)<{
  readonly code: "invalid_input" | "persistence" | "publication"
  readonly message: string
  readonly cause?: unknown
}> {}

export type SurfacePlacementAuthorityApi = {
  readonly observeOffer: (input: {
    readonly offer: ExecutionSurfaceOffer
    readonly targetComputerId: string
    readonly now: string
  }) => Effect.Effect<void, SurfacePlacementAuthorityError>
  readonly reserve: (input: {
    readonly request: ExecutionSurfaceReservationRequest
    readonly targetComputerId: string
    readonly currentTaskSeat: ExecutionSurfaceAttemptBinding["taskSeat"]
    readonly now: string
  }) => Effect.Effect<
    ExecutionSurfaceReservationResult,
    SurfacePlacementAuthorityError
  >
}

export class SurfacePlacementAuthority extends EffectContext.Service<
  SurfacePlacementAuthority,
  SurfacePlacementAuthorityApi
>()("@outer/distro/SurfacePlacementAuthority") {}

function authorityError(
  code: SurfacePlacementAuthorityError["code"],
  message: string,
  cause?: unknown,
) {
  return new SurfacePlacementAuthorityError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function offerRef(offer: ExecutionSurfaceOffer): ExecutionSurfaceOfferRef {
  return {
    ...(offer.profile.runtimePackGuestSupply
      ? { runtimePackGuestSupply: offer.profile.runtimePackGuestSupply }
      : {}),
    confinementClass: offer.profile.confinementClass,
    offerId: offer.offerId,
    generation: offer.generation,
    payloadSha256: offer.payloadSha256,
    targetComputer: offer.targetComputer,
    runtimePackSupplyBoundary:
      offer.profile.runtimePackSupplyBoundary ??
      (offer.profile.confinementClass === "vm_confined" ||
      offer.profile.confinementClass === "container_confined"
        ? "managed_workload"
        : "full_computer"),
    providerId: offer.profile.providerId,
    providerFingerprint: offer.profile.providerFingerprint,
    declaredProviderFingerprint: offer.profile.declaredProviderFingerprint,
    profileId: offer.profile.profileId,
    profileFingerprint: offer.profile.profileFingerprint,
    capacityObservationContentAddress: offer.capacity.observationContentAddress,
    lawFrontierDigest: offer.lawFrontierDigest,
    issuedAt: offer.issuedAt,
    expiresAt: offer.expiresAt,
  }
}

function reservationRefusal(input: {
  readonly request: ExecutionSurfaceReservationRequest
  readonly code: ExecutionSurfaceReservationRefusalCode
  readonly message: string
  readonly observedAt: string
}) {
  const body = {
    schemaVersion: EXECUTION_SURFACE_RESERVATION_SCHEMA_VERSION,
    reservationId: input.request.reservationId,
    idempotencyKey: input.request.idempotencyKey,
    requestContentAddress: input.request.requestContentAddress,
    observedAt: input.observedAt,
    kind: "refused" as const,
    code: input.code,
    message: input.message,
  }
  return executionSurfacePlacementContentAddress(
    RESERVATION_REFUSAL_NAMESPACE,
    body,
  ).pipe(
    Effect.map((refusalContentAddress) => {
      const refusal = decodeExecutionSurfaceReservationResult({
        ...body,
        refusalContentAddress,
      })
      if (refusal.kind !== "refused") {
        throw new Error("Reservation refusal construction returned a receipt.")
      }
      return refusal
    }),
  )
}

function repositoryRefusalCode(
  error: SurfacePlacementRepositoryError,
): ExecutionSurfaceReservationRefusalCode | null {
  switch (error.code) {
    case "stale_offer":
    case "offer_expired":
    case "capacity_overcommitted":
    case "reservation_expired":
    case "idempotency_conflict":
      return error.code
    case "conflict":
      return "proposal_mismatch"
    default:
      return null
  }
}

function sameTaskSeat(
  left: ExecutionSurfaceAttemptBinding["taskSeat"],
  right: ExecutionSurfaceAttemptBinding["taskSeat"],
) {
  return (
    left.seatId === right.seatId &&
    left.object.family === right.object.family &&
    left.object.objectId === right.object.objectId &&
    left.holderComputer.computerId === right.holderComputer.computerId &&
    left.epoch === right.epoch &&
    JSON.stringify(left.lawFrontier) === JSON.stringify(right.lawFrontier)
  )
}

export function makeExecutionSurfaceReservationRequest(
  input: Omit<
    ExecutionSurfaceReservationRequest,
    "schemaVersion" | "requestContentAddress"
  >,
) {
  const body = {
    schemaVersion: EXECUTION_SURFACE_RESERVATION_SCHEMA_VERSION,
    ...input,
  }
  return executionSurfacePlacementContentAddress(
    RESERVATION_REQUEST_NAMESPACE,
    body,
  ).pipe(
    Effect.map((requestContentAddress) =>
      decodeExecutionSurfaceReservationRequest({
        ...body,
        requestContentAddress,
      }),
    ),
  )
}

export const surfacePlacementAuthorityLayer = Layer.effect(
  SurfacePlacementAuthority,
  Effect.gen(function* () {
    const repository = yield* SurfacePlacementRepository
    const crypto = yield* Crypto.Crypto
    const withCrypto = <A, E>(effect: Effect.Effect<A, E, Crypto.Crypto>) =>
      effect.pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError((cause) =>
          cause instanceof SurfacePlacementAuthorityError
            ? cause
            : authorityError(
                "invalid_input",
                "Execution-surface content identity could not be computed.",
                cause,
              ),
        ),
      )

    return SurfacePlacementAuthority.of({
      observeOffer: ({ offer, targetComputerId, now }) =>
        Effect.gen(function* () {
          if (
            offer.targetComputer.computerId !== targetComputerId ||
            offer.capacity.observedAt > offer.issuedAt ||
            offer.issuedAt > now ||
            offer.expiresAt <= now ||
            (offer.ownerPresence.kind === "present" &&
              offer.ownerPresence.expiresAt <= now)
          ) {
            return yield* Effect.fail(
              authorityError(
                "invalid_input",
                "Only a current target-owned offer may establish the local offer fence.",
              ),
            )
          }
          return yield* repository
            .recordOffer(offer, now)
            .pipe(
              Effect.mapError((cause) =>
                authorityError(
                  "persistence",
                  "The verified offer could not establish its target-local fence.",
                  cause,
                ),
              ),
            )
        }),
      reserve: ({
        request: requestInput,
        targetComputerId,
        currentTaskSeat,
        now,
      }) =>
        withCrypto(
          Effect.gen(function* () {
            const request = yield* Effect.try({
              try: () => decodeExecutionSurfaceReservationRequest(requestInput),
              catch: (cause) =>
                authorityError(
                  "invalid_input",
                  "Execution-surface reservation input is malformed.",
                  cause,
                ),
            })
            const {
              requestContentAddress: _requestContentAddress,
              ...requestBody
            } = request
            const {
              bindingContentAddress: _bindingContentAddress,
              ...bindingBody
            } = request.binding
            const requestContentAddress =
              yield* executionSurfacePlacementContentAddress(
                RESERVATION_REQUEST_NAMESPACE,
                requestBody,
              )
            const bindingContentAddress =
              yield* executionSurfacePlacementContentAddress(
                EXECUTION_SURFACE_ATTEMPT_BINDING_SCHEMA_VERSION,
                bindingBody,
              )
            if (
              request.requestContentAddress !== requestContentAddress ||
              request.binding.bindingContentAddress !== bindingContentAddress
            ) {
              return yield* reservationRefusal({
                request,
                code: "invalid_request",
                message: "The reservation request content address is invalid.",
                observedAt: now,
              })
            }
            const { contentAddress: _proposalContentAddress, ...proposalBody } =
              request.proposal
            const proposalContentAddress =
              yield* executionSurfacePlacementContentAddress(
                EXECUTION_SURFACE_SELECTED_OFFER_SCHEMA_VERSION,
                proposalBody,
              )
            if (
              request.proposal.contentAddress !== proposalContentAddress ||
              request.offer.targetComputer.computerId !== targetComputerId ||
              request.offer.targetComputer.computerId !==
                request.proposal.selectedOffer.targetComputer.computerId
            ) {
              return yield* reservationRefusal({
                request,
                code: "proposal_mismatch",
                message: "The selected proposal identity is invalid.",
                observedAt: now,
              })
            }
            if (
              request.offer.issuedAt > now ||
              request.offer.capacity.observedAt > now
            ) {
              return yield* reservationRefusal({
                request,
                code: "stale_offer",
                message:
                  "The offer issue or capacity observation is in the future.",
                observedAt: now,
              })
            }
            if (request.offer.expiresAt <= now || request.expiresAt <= now) {
              return yield* reservationRefusal({
                request,
                code:
                  request.offer.expiresAt <= now
                    ? "offer_expired"
                    : "reservation_expired",
                message: "The offer or requested reservation is expired.",
                observedAt: now,
              })
            }
            if (
              request.offer.ownerPresence.kind === "present" &&
              request.offer.ownerPresence.expiresAt <= now
            ) {
              return yield* reservationRefusal({
                request,
                code: "presence_expired",
                message: "The offer's owner-presence lease is expired.",
                observedAt: now,
              })
            }
            if (!sameTaskSeat(request.binding.taskSeat, currentTaskSeat)) {
              const code =
                request.binding.taskSeat.epoch !== currentTaskSeat.epoch
                  ? "seat_epoch_drift"
                  : "law_frontier_drift"
              return yield* reservationRefusal({
                request,
                code,
                message:
                  "The Task's claim at its lead or the Space's law frontier moved since this reservation was made.",
                observedAt: now,
              })
            }
            if (
              request.offer.lawFrontierDigest !==
              currentTaskSeat.lawFrontier.lawFrontierDigest
            ) {
              return yield* reservationRefusal({
                request,
                code: "law_frontier_drift",
                message: "The offer was issued under a different law frontier.",
                observedAt: now,
              })
            }
            const receiptBody = {
              schemaVersion: EXECUTION_SURFACE_RESERVATION_SCHEMA_VERSION,
              reservationId: request.reservationId,
              idempotencyKey: request.idempotencyKey,
              requestContentAddress: request.requestContentAddress,
              observedAt: now,
              kind: "reserved" as const,
              proposalContentAddress: request.proposal.contentAddress,
              bindingContentAddress: request.binding.bindingContentAddress,
              runtimePackRequirementPlan:
                request.binding.runtimePackRequirementPlan,
              offer: offerRef(request.offer),
              operationRef: request.binding.operationRef,
              taskSeat: request.binding.taskSeat,
              resources: request.resources,
              issuedAt: now,
              expiresAt: request.expiresAt,
            }
            const receiptContentAddress =
              yield* executionSurfacePlacementContentAddress(
                RESERVATION_RECEIPT_NAMESPACE,
                receiptBody,
              )
            const receipt = decodeExecutionSurfaceReservationResult({
              ...receiptBody,
              receiptContentAddress,
            })
            if (receipt.kind !== "reserved") {
              return yield* Effect.fail(
                authorityError(
                  "invalid_input",
                  "Execution-surface reservation receipt construction failed.",
                ),
              )
            }
            const stored = yield* repository.reserve(request, receipt).pipe(
              Effect.catch((error) => {
                const code = repositoryRefusalCode(error)
                return code
                  ? reservationRefusal({
                      request,
                      code,
                      message: error.message,
                      observedAt: now,
                    }).pipe(
                      Effect.map((refusal) => ({
                        kind: "refused" as const,
                        refusal,
                      })),
                      Effect.mapError((cause) =>
                        authorityError(
                          "invalid_input",
                          "The reservation refusal content identity could not be computed.",
                          cause,
                        ),
                      ),
                    )
                  : Effect.fail(
                      authorityError(
                        "persistence",
                        "Execution-surface reservation persistence failed.",
                        error,
                      ),
                    )
              }),
            )
            return stored.kind === "refused" ? stored.refusal : stored.receipt
          }),
        ),
    })
  }),
)
