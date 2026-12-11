import type { RuntimePackGrantOwner } from "@outer/gate/contracts/runtime-packs"
import type { PlacePreparationInput } from "@outer/services/place"
import { canonicalJson } from "@outer/utils/canonical-json"
import { taskOfPlaceSlot } from "#outer/place/place-slot"
import { Clock, Context, Effect, Layer, Scope } from "effect"

type PreparationGrant = {
  readonly owner: RuntimePackGrantOwner
  readonly preparation: PlacePreparationInput
  readonly selectedComputerId: string
}

export class RuntimePackPreparationAuthority extends Context.Service<
  RuntimePackPreparationAuthority,
  {
    readonly register: (
      input: PreparationGrant,
    ) => Effect.Effect<void, Error, Scope.Scope>
    readonly share: (
      input: PreparationGrant,
    ) => Effect.Effect<void, Error, Scope.Scope>
    readonly permits: (input: {
      readonly owner: RuntimePackGrantOwner
      readonly selectedComputerId: string
    }) => Effect.Effect<boolean>
  }
>()("@outer/distro/RuntimePackPreparationAuthority") {}

const notOwned = () =>
  Effect.fail(
    new Error("Task preparation does not own this runtime-pack scope."),
  )

export const runtimePackPreparationAuthorityLayer = Layer.effect(
  RuntimePackPreparationAuthority,
  Effect.sync(() => {
    const grants = new Map<string, ReadonlyArray<PreparationGrant>>()
    const preparesForOwner = (input: PreparationGrant) =>
      Effect.gen(function* () {
        return (
          input.owner.operationKind === "processor-session" &&
          input.owner.taskId ===
            (taskOfPlaceSlot(input.preparation.taskId)?.taskId ??
              input.preparation.taskId) &&
          input.owner.spaceId === input.preparation.spaceId &&
          input.selectedComputerId ===
            input.preparation.provider.locus.computer.computerId &&
          input.preparation.expiresAtEpochMs > (yield* Clock.currentTimeMillis)
        )
      })
    const holdWhileScoped = (input: PreparationGrant) =>
      Effect.gen(function* () {
        grants.set(input.owner.operationId, [
          ...(grants.get(input.owner.operationId) ?? []),
          input,
        ])
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            const left = (grants.get(input.owner.operationId) ?? []).filter(
              (grant) => grant !== input,
            )
            if (left.length === 0) grants.delete(input.owner.operationId)
            else grants.set(input.owner.operationId, left)
          }),
        )
      })
    return RuntimePackPreparationAuthority.of({
      register: (input) =>
        Effect.gen(function* () {
          if (
            !(yield* preparesForOwner(input)) ||
            grants.has(input.owner.operationId)
          )
            return yield* notOwned()
          return yield* holdWhileScoped(input)
        }),
      share: (input) =>
        Effect.gen(function* () {
          const held = grants.get(input.owner.operationId) ?? []
          if (
            !(yield* preparesForOwner(input)) ||
            !held.some(
              (grant) =>
                grant.selectedComputerId === input.selectedComputerId &&
                canonicalJson(grant.owner) === canonicalJson(input.owner),
            )
          )
            return yield* notOwned()
          return yield* holdWhileScoped(input)
        }),
      permits: (input) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          return (grants.get(input.owner.operationId) ?? []).some(
            (grant) =>
              grant.selectedComputerId === input.selectedComputerId &&
              grant.preparation.expiresAtEpochMs > now &&
              canonicalJson(grant.owner) === canonicalJson(input.owner),
          )
        }),
    })
  }),
)
