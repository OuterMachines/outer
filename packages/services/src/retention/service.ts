import type {
  RetentionParticipantDescriptor,
  RetentionParticipantEraseRequest,
  RetentionParticipantInventory,
  RetentionParticipantInventoryRequest,
  RetentionParticipantReceipt,
} from "@outer/gate/contracts/retention"
import {
  RetentionParticipantDescriptorSchema,
  RetentionParticipantEraseRequestSchema,
  RetentionParticipantInventoryRequestSchema,
  RetentionParticipantInventorySchema,
  RetentionParticipantReceiptSchema,
} from "@outer/gate/contracts/retention"
import { Effect, Layer, Schema } from "effect"
import * as EffectContext from "effect/Context"

const RetentionParticipantNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)
const decodeParticipantId = Schema.decodeUnknownEffect(
  RetentionParticipantNonEmptyStringSchema,
)
const decodeDescriptor = Schema.decodeUnknownEffect(
  RetentionParticipantDescriptorSchema,
)
const decodeInventoryRequest = Schema.decodeUnknownEffect(
  RetentionParticipantInventoryRequestSchema,
)
const decodeInventory = Schema.decodeUnknownEffect(
  RetentionParticipantInventorySchema,
)
const decodeEraseRequest = Schema.decodeUnknownEffect(
  RetentionParticipantEraseRequestSchema,
)
const decodeReceipt = Schema.decodeUnknownEffect(
  RetentionParticipantReceiptSchema,
)

export class RetentionParticipantError extends Schema.TaggedError<RetentionParticipantError>()(
  "RetentionParticipantError",
  {
    participantId: RetentionParticipantNonEmptyStringSchema,
    operation: Schema.Literals(["descriptors", "inventory", "erase"]),
    code: RetentionParticipantNonEmptyStringSchema,
    message: RetentionParticipantNonEmptyStringSchema,
    retryable: Schema.Boolean,
    details: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  },
) {}

export type RetentionParticipantRegistryServiceApi = {
  readonly descriptors: () => Effect.Effect<
    ReadonlyArray<RetentionParticipantDescriptor>,
    RetentionParticipantError
  >
  readonly inventory: (
    participantId: string,
    request: RetentionParticipantInventoryRequest,
  ) => Effect.Effect<RetentionParticipantInventory, RetentionParticipantError>
  readonly erase: (
    participantId: string,
    request: RetentionParticipantEraseRequest,
  ) => Effect.Effect<RetentionParticipantReceipt, RetentionParticipantError>
}

export type RetentionParticipant = {
  readonly descriptor: RetentionParticipantDescriptor
  readonly inventory: (
    request: RetentionParticipantInventoryRequest,
  ) => Effect.Effect<RetentionParticipantInventory, RetentionParticipantError>
  readonly erase: (
    request: RetentionParticipantEraseRequest,
  ) => Effect.Effect<RetentionParticipantReceipt, RetentionParticipantError>
}

/**
 * Generic retention participant dispatch. Core callers see opaque participant
 * identifiers and schema-backed inventory/receipt values only; plugin-specific
 * behavior remains behind the providing runtime layer.
 */
export class RetentionParticipantRegistryService extends EffectContext.Service<
  RetentionParticipantRegistryService,
  RetentionParticipantRegistryServiceApi
>()("@outer/services/RetentionParticipantRegistryService") {}

/** Build an immutable registry. Duplicate participant ids fail layer creation. */
export function makeRetentionParticipantRegistryLayer(
  participants: ReadonlyArray<RetentionParticipant>,
) {
  return Layer.effect(
    RetentionParticipantRegistryService,
    Effect.gen(function* () {
      const byId = new Map<string, RetentionParticipant>()
      for (const participant of participants) {
        const rawParticipantId = participant.descriptor.participantId
        const errorParticipantId =
          rawParticipantId.trim() || "invalid-participant"
        const descriptor = yield* decodeDescriptor(participant.descriptor, {
          onExcessProperty: "error",
        }).pipe(
          Effect.mapError(
            (cause) =>
              new RetentionParticipantError({
                participantId: errorParticipantId,
                operation: "descriptors",
                code: "participant_descriptor_invalid",
                message: "Retention participant descriptor is invalid.",
                retryable: false,
                details: { cause: String(cause) },
              }),
          ),
        )
        const participantId = descriptor.participantId
        if (byId.has(participantId)) {
          return yield* Effect.fail(
            new RetentionParticipantError({
              participantId,
              operation: "descriptors",
              code: "duplicate_participant",
              message: `Retention participant "${participantId}" is registered more than once.`,
              retryable: false,
            }),
          )
        }
        byId.set(participantId, { ...participant, descriptor })
      }

      const requireParticipant = (
        participantId: string,
        operation: "inventory" | "erase",
      ): Effect.Effect<RetentionParticipant, RetentionParticipantError> => {
        const participant = byId.get(participantId)
        return participant
          ? Effect.succeed(participant)
          : Effect.fail(
              new RetentionParticipantError({
                participantId,
                operation,
                code: "participant_missing",
                message: `Required retention participant "${participantId}" is not registered.`,
                retryable: true,
              }),
            )
      }

      return RetentionParticipantRegistryService.of({
        descriptors: () =>
          Effect.succeed(
            [...byId.values()]
              .map((participant) => participant.descriptor)
              .sort((left, right) =>
                left.participantId.localeCompare(right.participantId),
              ),
          ),
        inventory: (rawParticipantId, rawRequest) =>
          Effect.gen(function* () {
            const participantId = yield* decodeParticipantId(rawParticipantId, {
              onExcessProperty: "error",
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new RetentionParticipantError({
                    participantId:
                      rawParticipantId.trim() || "invalid-participant",
                    operation: "inventory",
                    code: "participant_id_invalid",
                    message: "Retention participant id is invalid.",
                    retryable: false,
                    details: { cause: String(cause) },
                  }),
              ),
            )
            const request = yield* decodeInventoryRequest(rawRequest, {
              onExcessProperty: "error",
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new RetentionParticipantError({
                    participantId,
                    operation: "inventory",
                    code: "participant_inventory_request_invalid",
                    message: "Retention inventory request is invalid.",
                    retryable: false,
                    details: { cause: String(cause) },
                  }),
              ),
            )
            const participant = yield* requireParticipant(
              participantId,
              "inventory",
            )
            const inventory = yield* participant.inventory(request)
            const decoded = yield* decodeInventory(inventory, {
              onExcessProperty: "error",
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new RetentionParticipantError({
                    participantId,
                    operation: "inventory",
                    code: "participant_inventory_invalid",
                    message: "Retention participant inventory is invalid.",
                    retryable: false,
                    details: { cause: String(cause) },
                  }),
              ),
            )
            if (decoded.participant.participantId !== participantId) {
              return yield* Effect.fail(
                new RetentionParticipantError({
                  participantId,
                  operation: "inventory",
                  code: "participant_identity_mismatch",
                  message:
                    "Retention participant inventory was issued for a different participant.",
                  retryable: false,
                }),
              )
            }
            return decoded
          }),
        erase: (rawParticipantId, rawRequest) =>
          Effect.gen(function* () {
            const participantId = yield* decodeParticipantId(rawParticipantId, {
              onExcessProperty: "error",
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new RetentionParticipantError({
                    participantId:
                      rawParticipantId.trim() || "invalid-participant",
                    operation: "erase",
                    code: "participant_id_invalid",
                    message: "Retention participant id is invalid.",
                    retryable: false,
                    details: { cause: String(cause) },
                  }),
              ),
            )
            const request = yield* decodeEraseRequest(rawRequest, {
              onExcessProperty: "error",
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new RetentionParticipantError({
                    participantId,
                    operation: "erase",
                    code: "participant_erase_request_invalid",
                    message: "Retention erase request is invalid.",
                    retryable: false,
                    details: { cause: String(cause) },
                  }),
              ),
            )
            const participant = yield* requireParticipant(
              participantId,
              "erase",
            )
            const receipt = yield* participant.erase(request)
            const decoded = yield* decodeReceipt(receipt, {
              onExcessProperty: "error",
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new RetentionParticipantError({
                    participantId,
                    operation: "erase",
                    code: "participant_receipt_invalid",
                    message: "Retention participant receipt is invalid.",
                    retryable: false,
                    details: { cause: String(cause) },
                  }),
              ),
            )
            if (decoded.participantId !== participantId) {
              return yield* Effect.fail(
                new RetentionParticipantError({
                  participantId,
                  operation: "erase",
                  code: "participant_identity_mismatch",
                  message:
                    "Retention participant receipt was issued for a different participant.",
                  retryable: false,
                }),
              )
            }
            return decoded
          }),
      })
    }),
  )
}
