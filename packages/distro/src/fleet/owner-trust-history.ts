import {
  FleetEd25519Verifier,
  type FleetHeldStreamRef,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import { fleetOwnerVerifiedAdmissionAuthority } from "@outer/gate/contracts/fleet-owner-public-authority"
import type { FleetReplicaBootstrapFact } from "@outer/gate/contracts/fleet-replica-bootstrap"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { Clock, Data, Effect } from "effect"
import { isStorageFailure } from "#outer/database/storage-failure"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { FleetOwnerPublicAuthority } from "#outer/fleet/owner-public-authority"
import { latestPeerTime } from "#outer/fleet/peer-clock"

export class FleetOwnerTrustHistoryError extends Data.TaggedError(
  "FleetOwnerTrustHistoryError",
)<{
  readonly message: string
  readonly unavailable: boolean
  readonly cause?: unknown
}> {}

const trustFailure = (message: string, cause?: unknown) =>
  new FleetOwnerTrustHistoryError({
    message,
    unavailable: cause !== undefined && isStorageFailure(cause),
    ...(cause === undefined ? {} : { cause }),
  })

export const makeFleetOwnerTrustHistory = Effect.gen(function* () {
  const facts = yield* FleetFactRepository
  const ownerAuthority = yield* FleetOwnerPublicAuthority
  const verifier = yield* FleetEd25519Verifier
  const admit = (input: {
    readonly owner: FleetOwnerRef
    readonly spaceId: string
    readonly trust: ReadonlyArray<FleetReplicaBootstrapFact>
  }) =>
    Effect.gen(function* () {
      if (input.trust.length === 0) return 0
      const receivedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
      const authority = yield* ownerAuthority
        .resolve({ owner: input.owner, spaceId: input.spaceId, at: receivedAt })
        .pipe(
          Effect.mapError((cause) =>
            trustFailure(
              "The owner's public authority could not be resolved to judge certificate history.",
              cause,
            ),
          ),
        )
      const admissions = yield* Effect.forEach(input.trust, (entry) =>
        Effect.gen(function* () {
          const { envelope, certifiedAuthor, admittedAt } = entry
          const scope = envelope.payload.scope
          if (
            envelope.payload.recordFamily !== "fleet_trust" ||
            !ownerPrincipalRefsEqual(
              envelope.payload.author.owner,
              input.owner,
            ) ||
            !(scope.kind === "context"
              ? ownerPrincipalRefsEqual(scope.context, input.owner)
              : scope.kind === "collective" &&
                ownerPrincipalRefsEqual(scope.collective, input.owner)) ||
            admittedAt > latestPeerTime(receivedAt) ||
            admittedAt < envelope.payload.authoredAt
          )
            return yield* Effect.fail(
              trustFailure(
                "A peer may send only its owner's public certificate history, each at its original admission time.",
              ),
            )
          const historical = yield* fleetOwnerVerifiedAdmissionAuthority({
            authority,
            certifyingKeyId: certifiedAuthor.certifyingKeyId,
            computer: certifiedAuthor.author.computer,
            admittedAt,
          }).pipe(
            Effect.provideService(FleetEd25519Verifier, verifier),
            Effect.mapError((cause) =>
              trustFailure(
                "A transferred fact names a certificate its owner ROOT history did not certify at the fact's original admission time.",
                cause,
              ),
            ),
          )
          return {
            ...entry,
            ...historical,
            expectedContext: input.owner,
            expectedComputer: certifiedAuthor.author.computer,
            expectedScope: scope,
          }
        }),
      )
      const admitted = yield* facts
        .admitPeerBatch(admissions)
        .pipe(
          Effect.mapError((cause) =>
            trustFailure(
              `The peer's certificate history was not admitted: ${cause.message}`,
              cause,
            ),
          ),
        )
      if (admitted.status === "quarantined")
        return yield* Effect.fail(
          trustFailure(
            "The peer's certificate history equivocates and is quarantined.",
          ),
        )
      return admitted.receipts.filter(
        (receipt) => receipt.status === "admitted",
      ).length
    })
  const held = (
    owner: FleetOwnerRef,
    streams: ReadonlyArray<FleetHeldStreamRef>,
  ) =>
    facts
      .readHeldStreams({ owner, streams })
      .pipe(
        Effect.mapError((cause) =>
          trustFailure(
            "This computer's held certificate history could not be read.",
            cause,
          ),
        ),
      )
  return { admit, held }
})
