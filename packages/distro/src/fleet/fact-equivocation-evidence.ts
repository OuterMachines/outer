import {
  FleetFactEnvelopeSchema,
  FleetEd25519Verifier,
  canonicalFleetFactJsonBytes,
  fleetOwnerRefId,
} from "@outer/gate/contracts/fleet-fact"
import { Data, Effect, Schema } from "effect"
import type { outerFleetFactEquivocations } from "#outer/database/fleet-fact-schema"

export const FLEET_VALIDATED_EQUIVOCATION_SCHEMA_VERSION =
  "fleet-validated-equivocation.v1" as const

type RetainedFleetEquivocation = typeof outerFleetFactEquivocations.$inferSelect

export class FleetEquivocationEvidenceError extends Data.TaggedError(
  "FleetEquivocationEvidenceError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const decodeRetainedFleetEquivocation = (
  row: RetainedFleetEquivocation,
) =>
  Effect.gen(function* () {
    const decode = Schema.decodeUnknownEffect(
      Schema.fromJsonString(FleetFactEnvelopeSchema),
      { onExcessProperty: "error" },
    )
    const first = yield* decode(row.firstEnvelopeJson)
    const second = yield* decode(row.secondEnvelopeJson)
    const claims = [first, second] as const
    const digest = yield* (yield* FleetEd25519Verifier).sha256(
      yield* canonicalFleetFactJsonBytes({
        schemaVersion: FLEET_VALIDATED_EQUIVOCATION_SCHEMA_VERSION,
        claims,
      }),
    )
    if (
      digest !== row.evidenceId ||
      first.factId !== row.firstFactId ||
      second.factId !== row.secondFactId ||
      first.factId.localeCompare(second.factId) >= 0 ||
      claims.some(
        ({ payload }) =>
          fleetOwnerRefId(payload.author.owner) !== row.contextIdentityId ||
          payload.author.principalId !== row.authorPrincipalId ||
          payload.author.computer.computerId !== row.authorComputerId ||
          payload.stream.streamId !== row.streamId ||
          payload.stream.sequence !== row.fromSequence,
      )
    )
      return yield* Effect.fail(
        new FleetEquivocationEvidenceError({
          message:
            "Retained equivocation must preserve both exact validated claim bytes and their indexed author position.",
        }),
      )
    return { ...row, claims }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof FleetEquivocationEvidenceError
        ? cause
        : new FleetEquivocationEvidenceError({
            message: "Retained equivocation evidence could not be verified.",
            cause,
          }),
    ),
  )

export type ValidatedFleetEquivocation = Effect.Success<
  ReturnType<typeof decodeRetainedFleetEquivocation>
>
