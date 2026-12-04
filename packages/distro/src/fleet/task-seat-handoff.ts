import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Context, Effect, Layer } from "effect"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { HeldTaskSeats, heldTaskSeat } from "#outer/fleet/held-task-seats"
import { pairedComputersHeard } from "#outer/fleet/paired-computers-heard"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  makeSeatedObjectAuthority,
  type SeatedObjectAuthorityError,
  type SeatedObjectDecision,
} from "#outer/fleet/seated-object-authority"
import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import { journalSpaceScope } from "#outer/journal/entry"
import * as Crypto from "@outer/utils/crypto"

type TaskSeatHandoffInput = {
  readonly taskId: string
  readonly spaceId: string
  readonly ownerPrincipal: OwnerPrincipalRef
}

type TaskSeatOperation<Input> = (
  input: Input,
) => Effect.Effect<
  SeatedObjectDecision,
  SeatedObjectAuthorityError,
  Crypto.Crypto
>

export class TaskSeatHandoff extends Context.Service<
  TaskSeatHandoff,
  {
    readonly park: TaskSeatOperation<
      TaskSeatHandoffInput & { readonly successor: string }
    >
    readonly take: TaskSeatOperation<TaskSeatHandoffInput>
    readonly takeOver: TaskSeatOperation<TaskSeatHandoffInput>
    readonly keep: TaskSeatOperation<
      TaskSeatHandoffInput & {
        readonly renewal?: { readonly renewWithinMs: number }
      }
    >
    readonly unrecordedFork: (
      input: TaskSeatHandoffInput,
    ) => Effect.Effect<boolean, SeatedObjectAuthorityError, Crypto.Crypto>
  }
>()("@outer/distro/TaskSeatHandoff") {}

const TASK_SEAT_TAKEN_RENEWAL_MS = 86_400_000

export const taskSeatHandoffLayer = Layer.effect(
  TaskSeatHandoff,
  Effect.gen(function* () {
    const facts = yield* FleetFactRepository
    const held = yield* HeldTaskSeats
    const database = yield* SqliteGatewayDatabase
    const pairings = yield* OuterComputerPairingRepository
    const seats = yield* makeSeatedObjectAuthority({
      family: "task",
      label: "Task",
      genesisKey: "taskId",
      maximumUnattendedRenewalMs: TASK_SEAT_TAKEN_RENEWAL_MS,
      pairedComputersHeard: pairedComputersHeard(pairings, database),
      resolveSpace: (request) =>
        Effect.succeed(
          request.spaceId === null ? undefined : { spaceId: request.spaceId },
        ),
      resolveSeat: (input) =>
        resolveCurrentTaskFleetSeatDecision(facts, {
          taskId: input.objectId,
          scope: journalSpaceScope(input.spaceId),
          at: input.at,
          ...(input.inspectLifecycle ? { inspectLifecycle: true } : {}),
        }),
    })
    const request = (input: TaskSeatHandoffInput) => ({
      objectId: input.taskId,
      spaceId: input.spaceId,
      ownerPrincipal: input.ownerPrincipal,
      at: new Date(0).toISOString(),
    })
    const hold =
      (input: TaskSeatHandoffInput) => (taken: SeatedObjectDecision) =>
        Effect.sync(() => {
          held.set(
            input.taskId,
            heldTaskSeat(journalSpaceScope(input.spaceId), taken.seat),
          )
        })
    return TaskSeatHandoff.of({
      park: (input) =>
        seats.handOff({ ...request(input), target: input.successor }),
      take: (input) => seats.take(request(input)).pipe(Effect.tap(hold(input))),
      takeOver: (input) =>
        seats.takeOver(request(input)).pipe(Effect.tap(hold(input))),
      keep: (input) =>
        seats
          .keep({
            ...request(input),
            ...(input.renewal === undefined ? {} : { renewal: input.renewal }),
          })
          .pipe(Effect.tap(hold(input))),
      unrecordedFork: (input) => seats.unrecordedFork(request(input)),
    })
  }),
)
