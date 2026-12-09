import { personRef } from "@outer/gate/contracts/context-identity"
import type { TaskPlaceRequest } from "@outer/gate/contracts/place"
import {
  agentWithoutPlace,
  TaskPlaceAuthority,
} from "#outer/execution-host/task-place"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { CollectiveSpaceComposition } from "#outer/collectives/collective-space-composition"
import { CollectiveSpaceManagementError } from "#outer/collectives/collective-space-service"
import { CollectiveMembershipAuthority } from "#outer/collectives/collective-membership-authority"
import { AdmitSubmissionCommandService } from "#outer/roots/admit-submission-command"
import {
  AdmitSubmissionCommandSchema,
  type AdmitSubmissionCommand,
  type AdmitSubmissionResult,
} from "@outer/gate/contracts/admit-submission"
import type { CollectiveContextRef } from "@outer/gate/contracts/collective-context"
import { taskPlacePin } from "@outer/gate/contracts/space-places"
import { WorkspaceAuthorityService } from "@outer/services/workspace"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import { CollectiveSeatAuthority } from "#outer/collectives/collective-seat-authority-contract"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import * as Crypto from "@outer/utils/crypto"

export class CollectiveAuthoredSubmissionAdmission extends Context.Service<
  CollectiveAuthoredSubmissionAdmission,
  {
    readonly accept: (input: {
      readonly personId: string
      readonly owner: CollectiveContextRef
      readonly command: AdmitSubmissionCommand
      readonly place?: TaskPlaceRequest
    }) => Effect.Effect<AdmitSubmissionResult, CollectiveSpaceManagementError>
  }
>()("@outer/distro/CollectiveAuthoredSubmissionAdmission") {}

export const collectiveAuthoredSubmissionAdmissionLayer = Layer.effect(
  CollectiveAuthoredSubmissionAdmission,
  Effect.gen(function* () {
    const composition = yield* CollectiveSpaceComposition
    const managedPolicy = yield* ManagedPolicy
    const seats = yield* CollectiveSeatAuthority
    const localComputer = yield* LocalComputerIdentity
    const memberships = yield* CollectiveMembershipAuthority
    const admission = yield* AdmitSubmissionCommandService
    const taskPlaces = yield* TaskPlaceAuthority
    const workspace = yield* WorkspaceAuthorityService
    const crypto = yield* Crypto.Crypto
    const fail = (message: string) =>
      Effect.fail(new CollectiveSpaceManagementError({ message }))
    const wrap = <A, E>(
      effect: Effect.Effect<A, E, WorkspaceAuthorityService | Crypto.Crypto>,
    ) =>
      effect.pipe(
        Effect.provideService(WorkspaceAuthorityService, workspace),
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError((cause) =>
          cause instanceof CollectiveSpaceManagementError
            ? cause
            : new CollectiveSpaceManagementError({
                message: "Collective Task placement admission failed.",
                cause,
              }),
        ),
      )
    return CollectiveAuthoredSubmissionAdmission.of({
      accept: (input) =>
        wrap(
          Effect.gen(function* () {
            const command = yield* Schema.decodeUnknownEffect(
              AdmitSubmissionCommandSchema,
            )(input.command, { onExcessProperty: "error" })
            if (
              command.identity.personId !== input.personId ||
              command.origin.kind !== "user" ||
              command.origin.personId !== input.personId ||
              command.origin.spaceId !== command.identity.spaceId ||
              command.sender.kind !== "person" ||
              command.sender.personId !== input.personId ||
              command.task.place !== undefined
            )
              return yield* fail(
                "Collective Task admission requires the exact authenticated user intent and a host-checked place.",
              )
            const { blocked } = yield* managedPolicy.forSpaceOwner(input.owner)
            if (blocked !== null) return yield* fail(blocked)
            const here = (yield* localComputer.current()).computerId
            if (
              !(yield* seats.mayHold({
                owner: input.owner,
                computerId: here,
                at: new Date(yield* Clock.currentTimeMillis).toISOString(),
              }))
            )
              return yield* fail(
                "A Task in a collective's Space starts on a computer the collective owns, and this computer is not one of them. Send it to the Space as a message, or start it from one of those computers.",
              )
            const membership = yield* memberships.current({
              owner: input.owner,
              actor: personRef(input.personId),
            })
            const owned = yield* composition.resolveForOwner({
              personId: input.personId,
              owner: input.owner,
              spaceId: command.identity.spaceId,
            })
            const place = yield* taskPlaces
              .pin({
                spaceId: owned.ownerScope.spaceId,
                author: personRef(input.personId),
                ...(input.place === undefined
                  ? {}
                  : { requested: input.place }),
              })
              .pipe(
                agentWithoutPlace("agent"),
                Effect.catchTag("TaskPlaceRefusedError", (cause) =>
                  fail(
                    `The collective Task's place was refused: ${cause.refusal.reason}: ${cause.message}`,
                  ),
                ),
              )
            const pinned = taskPlacePin({ choice: place })
            return yield* admission.acceptWithAuthority({
              command:
                pinned === undefined
                  ? command
                  : {
                      ...command,
                      task: { ...command.task, place: pinned },
                    },
              authority: {
                ownerPrincipal: input.owner,
                actingPrincipal: personRef(input.personId),
                source: "collective_authority",
                authorityRef: membership.member.membershipId,
              },
            })
          }),
        ),
    })
  }),
)
