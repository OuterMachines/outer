import {
  EXECUTION_SURFACE_OFFER_SCHEMA_VERSION,
  ExecutionSurfaceOfferUnsignedSchema,
  decodeExecutionSurfaceOffer,
  type ExecutionSurfaceOffer,
  type ExecutionSurfaceOfferUnsigned,
} from "@outer/gate/contracts"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import { executionSurfacePlacementContentAddress } from "#outer/execution-host/capability-placement"
import * as Crypto from "@outer/utils/crypto"

const OFFER_PAYLOAD_NAMESPACE = "outer.execution-surface-offer-payload.v1"

const decodeOfferPayload = Schema.decodeUnknownSync(
  ExecutionSurfaceOfferUnsignedSchema,
  { onExcessProperty: "error" },
)

export type ExecutionSurfaceOfferObservation = Omit<
  ExecutionSurfaceOfferUnsigned,
  "schemaVersion" | "targetComputer"
>

export class ExecutionSurfaceOfferProducerError extends Data.TaggedError(
  "ExecutionSurfaceOfferProducerError",
)<{
  readonly code: "invalid_observation" | "addressing_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

type ExecutionSurfaceOfferProducerApi = {
  readonly seal: (input: {
    readonly observation: ExecutionSurfaceOfferObservation
    readonly targetComputerId: string
  }) => Effect.Effect<ExecutionSurfaceOffer, ExecutionSurfaceOfferProducerError>
}

export class ExecutionSurfaceOfferProducer extends EffectContext.Service<
  ExecutionSurfaceOfferProducer,
  ExecutionSurfaceOfferProducerApi
>()("@outer/distro/ExecutionSurfaceOfferProducer") {}

function producerError(
  code: ExecutionSurfaceOfferProducerError["code"],
  message: string,
  cause?: unknown,
) {
  return new ExecutionSurfaceOfferProducerError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

export const executionSurfaceOfferProducerLayer = Layer.effect(
  ExecutionSurfaceOfferProducer,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    return ExecutionSurfaceOfferProducer.of({
      seal: (input) =>
        Effect.gen(function* () {
          const payload = yield* Effect.try({
            try: () =>
              decodeOfferPayload({
                schemaVersion: EXECUTION_SURFACE_OFFER_SCHEMA_VERSION,
                ...input.observation,
                targetComputer: { computerId: input.targetComputerId },
              }),
            catch: (cause) =>
              producerError(
                "invalid_observation",
                "The normalized execution-surface observation is invalid.",
                cause,
              ),
          })
          const payloadSha256 = yield* executionSurfacePlacementContentAddress(
            OFFER_PAYLOAD_NAMESPACE,
            payload,
          ).pipe(
            Effect.mapError((cause) =>
              producerError(
                "addressing_failed",
                "The execution-surface offer payload could not be addressed.",
                cause,
              ),
            ),
          )
          return yield* Effect.try({
            try: () =>
              decodeExecutionSurfaceOffer({ ...payload, payloadSha256 }),
            catch: (cause) =>
              producerError(
                "invalid_observation",
                "The execution-surface offer is invalid.",
                cause,
              ),
          })
        }).pipe(Effect.provideService(Crypto.Crypto, crypto)),
    })
  }),
)
