import { CollectiveMembershipAuthority } from "#outer/collectives/collective-membership-authority"
import {
  COLLECTIVE_TASK_PROVISION_SCHEMA_VERSION,
  CollectiveTaskProvisionSchema,
  collectiveDigest,
  verifyCollectiveTaskProvision,
  type CollectiveTaskProvision,
} from "@outer/gate/contracts/collective-authority"
import type { CollectiveContextRef } from "@outer/gate/contracts/collective-context"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import type { SettlementConsequenceClass } from "@outer/settlement"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Context, Data, Effect, Layer, Schema } from "effect"
import { CollectiveSeatAuthority } from "#outer/collectives/collective-seat-authority"
import { resolveSpaceLawAuthority } from "#outer/spaces/space-law-authority"
import { SpaceRepository } from "#outer/spaces/space-repository"
import * as Crypto from "@outer/utils/crypto"

export class CollectiveTaskProvisionError extends Data.TaggedError(
  "CollectiveTaskProvisionError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}
type CollectiveTaskProvisionInput = {
  readonly owner: CollectiveContextRef
  readonly actor: ContextIdentityRef
  readonly taskId: string
  readonly admissionFingerprint: string
  readonly consequenceClass: SettlementConsequenceClass
}
type CollectiveTaskProvisionApi = {
  readonly issue: (
    input: CollectiveTaskProvisionInput,
  ) => Effect.Effect<CollectiveTaskProvision, CollectiveTaskProvisionError>
  readonly verify: (input: {
    readonly witness: CollectiveTaskProvision
    readonly admissionFingerprint: string
    readonly taskId: string
    readonly owner: CollectiveContextRef
    readonly actor: ContextIdentityRef
  }) => Effect.Effect<void, CollectiveTaskProvisionError>
}
export class CollectiveTaskProvisionService extends Context.Service<
  CollectiveTaskProvisionService,
  CollectiveTaskProvisionApi
>()("@outer/distro/CollectiveTaskProvisionService") {}

export const collectiveTaskProvisionLayer = Layer.effect(
  CollectiveTaskProvisionService,
  Effect.gen(function* () {
    const seats = yield* CollectiveSeatAuthority
    const membershipAuthority = yield* CollectiveMembershipAuthority
    const spaceRepository = yield* SpaceRepository
    const database = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const verifier = yield* FleetEd25519Verifier
    const digest = (value: GatewayUnknownValue) =>
      collectiveDigest(value).pipe(
        Effect.provideService(FleetEd25519Verifier, verifier),
      )
    const failure = (message: string) =>
      new CollectiveTaskProvisionError({ message })
    const currentMember = (
      owner: CollectiveContextRef,
      actor: ContextIdentityRef,
    ) => membershipAuthority.current({ owner, actor })
    const taskLaw = (taskId: string) =>
      resolveSpaceLawAuthority({ taskId }).pipe(
        Effect.provideService(SpaceRepository, spaceRepository),
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(Crypto.Crypto, crypto),
      )
    const boundary = <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(
        Effect.mapError((cause) =>
          cause instanceof CollectiveTaskProvisionError
            ? cause
            : new CollectiveTaskProvisionError({
                message:
                  "Collective Task provision was refused by its actual authority owner.",
                cause,
              }),
        ),
      )
    return CollectiveTaskProvisionService.of({
      issue: (input) =>
        boundary(
          Effect.gen(function* () {
            const at = new Date(yield* Clock.currentTimeMillis).toISOString()
            const { member } = yield* currentMember(input.owner, input.actor)
            const law = yield* taskLaw(input.taskId)
            const spaceId = law.spaceId
            yield* seats.resolve({ owner: input.owner, spaceId, at })
            const declaration = {
              schemaVersion: COLLECTIVE_TASK_PROVISION_SCHEMA_VERSION,
              owner: input.owner,
              actor: input.actor,
              taskId: input.taskId,
              spaceId,
              admissionFingerprint: input.admissionFingerprint,
              membership: member,
              membershipDigest: yield* digest(member),
              consequenceClass: input.consequenceClass,
              lawFrontier: law.lawFrontier,
              recoveryAuthority: law.recoveryAuthority,
              issuedAt: at,
            }
            const body = { declaration }
            return yield* Schema.decodeUnknownEffect(
              CollectiveTaskProvisionSchema,
            )(
              { ...body, witnessDigest: yield* digest(body) },
              { onExcessProperty: "error" },
            )
          }),
        ),
      verify: (input) =>
        boundary(
          Effect.gen(function* () {
            const at = new Date(yield* Clock.currentTimeMillis).toISOString()
            const { member } = yield* currentMember(input.owner, input.actor)
            const declaration = input.witness.declaration
            const law = yield* taskLaw(input.taskId)
            if (
              (yield* digest(law.lawFrontier)) !==
              (yield* digest(declaration.lawFrontier))
            )
              return yield* Effect.fail(
                failure(
                  "Collective Task provision no longer names the current admitted space law.",
                ),
              )
            yield* seats.resolve({
              owner: input.owner,
              spaceId: declaration.spaceId,
              at,
            })
            if (
              declaration.owner.collectiveContextId !==
                input.owner.collectiveContextId ||
              declaration.actor.contextIdentityId !==
                input.actor.contextIdentityId ||
              declaration.taskId !== input.taskId ||
              declaration.admissionFingerprint !== input.admissionFingerprint ||
              declaration.membershipDigest !== (yield* digest(member)) ||
              !(yield* verifyCollectiveTaskProvision({
                witness: input.witness,
                collectiveContextId: input.owner.collectiveContextId,
                at,
              }).pipe(Effect.provideService(FleetEd25519Verifier, verifier)))
            )
              return yield* Effect.fail(
                failure(
                  "Collective Task provision no longer matches its immutable Task, actor or membership.",
                ),
              )
            return yield* Effect.void
          }),
        ),
    })
  }),
)
