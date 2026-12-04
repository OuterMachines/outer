import type { RuntimePackSupplyTarget } from "@outer/gate/contracts/runtime-pack-supply-target"
import type { RuntimePackGrantOwner } from "@outer/gate"
import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import { Context, Data, Effect, Layer } from "effect"
import { RuntimePackPreparationAuthority } from "#outer/runtime-packs/preparation-authority"
import { TaskPlaceRepository } from "#outer/place/repository"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { taskOfPlaceSlot } from "#outer/place/place-slot"

type RuntimePackAttemptPlaceInput = {
  readonly supplyTarget?: RuntimePackSupplyTarget
  readonly owner: RuntimePackGrantOwner
  readonly selectedComputerId: string
  readonly taskPlaceBinding?: TaskPlaceBinding
}

export class RuntimePackAttemptPlaceError extends Data.TaggedError(
  "RuntimePackAttemptPlaceError",
)<{ readonly message: string; readonly cause?: unknown }> {}

function refused(message: string) {
  return Effect.fail(new RuntimePackAttemptPlaceError({ message }))
}

export class RuntimePackAttemptPlaceAuthority extends Context.Service<
  RuntimePackAttemptPlaceAuthority,
  {
    readonly validate: (
      input: RuntimePackAttemptPlaceInput,
    ) => Effect.Effect<void, RuntimePackAttemptPlaceError>
  }
>()("@outer/distro/RuntimePackAttemptPlaceAuthority") {}

export const runtimePackAttemptPlaceAuthorityLayer = Layer.effect(
  RuntimePackAttemptPlaceAuthority,
  Effect.gen(function* () {
    const places = yield* TaskPlaceRepository
    const preparations = yield* RuntimePackPreparationAuthority
    return RuntimePackAttemptPlaceAuthority.of({
      validate: (input) =>
        Effect.gen(function* () {
          if (input.supplyTarget?.kind === "place_guest")
            return yield* refused(
              "Environment-guest runtime packs are installed by VM setup and never redeemed through host authority.",
            )
          if (
            input.owner.operationKind !== "attempt" &&
            input.owner.operationKind !== "processor-session"
          )
            return yield* Effect.void
          const binding = input.taskPlaceBinding
          const bindingTaskId =
            binding === undefined
              ? undefined
              : (taskOfPlaceSlot(binding.taskId)?.taskId ?? binding.taskId)
          if (
            input.owner.operationKind === "processor-session" &&
            (yield* preparations.permits(input))
          ) {
            if (binding === undefined) return yield* Effect.void
            const instance = yield* places.get(binding.placeId)
            if (
              instance !== null &&
              bindingTaskId === input.owner.taskId &&
              (instance.state === "ready" || instance.state === "active") &&
              canonicalJson(instance.binding) === canonicalJson(binding)
            )
              return yield* Effect.void
          }
          if (
            !binding ||
            bindingTaskId !== input.owner.taskId ||
            (input.owner.operationKind === "attempt" && !input.owner.attemptId)
          )
            return yield* refused(
              "Attempt runtime-pack redemption requires its exact Task place binding.",
            )
          return yield* refused(
            "Attempt runtime-pack redemption does not match the committed active source place.",
          )
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackAttemptPlaceError
              ? cause
              : new RuntimePackAttemptPlaceError({
                  message:
                    "Attempt runtime-pack place authority could not be verified.",
                  cause,
                }),
          ),
        ),
    })
  }),
)
