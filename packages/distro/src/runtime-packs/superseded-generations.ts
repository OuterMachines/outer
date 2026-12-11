import type { RuntimePackProvisionTarget } from "@outer/services/runtime-executable"
import { Effect } from "effect"
import type { RuntimePackRepositoryApi } from "#outer/runtime-packs/repository"
import type { RuntimePackServiceApi } from "#outer/runtime-packs/service"

type SupersededGenerationStore = Pick<
  RuntimePackServiceApi,
  "inventory" | "collectGarbage"
>

type SupersededGenerationRepository = Pick<
  RuntimePackRepositoryApi,
  | "managedGcRoots"
  | "awaitHoldRelease"
  | "generationsAwaitingRelease"
  | "forgetAwaitingRelease"
  | "withSupplyMutation"
>

export const collectSupersededRuntimePackGenerations = (input: {
  readonly store: SupersededGenerationStore
  readonly repository: SupersededGenerationRepository
  readonly selectedComputerId: string
  readonly packId: string
  readonly target: RuntimePackProvisionTarget
}) =>
  Effect.gen(function* () {
    const superseded = (yield* input.store.inventory)
      .filter(
        (entry) =>
          entry.packId === input.packId &&
          entry.target.platform === input.target.platform &&
          entry.target.architecture === input.target.architecture &&
          entry.target.compatibilityTier === input.target.compatibilityTier,
      )
      .flatMap((entry) => entry.previousContentAddresses)
    if (superseded.length === 0) return
    yield* input.repository.withSupplyMutation(
      Effect.gen(function* () {
        const held = new Set(
          yield* input.repository.managedGcRoots(input.selectedComputerId),
        )
        yield* input.repository.awaitHoldRelease({
          selectedComputerId: input.selectedComputerId,
          contentAddresses: superseded.filter((address) => held.has(address)),
        })
        yield* input.store.collectGarbage({
          retainPrevious: 0,
          protectedContentAddresses: [...held],
          onlyContentAddresses: superseded,
        })
      }),
    )
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "The runtime pack's older version could not be removed.",
        { packId: input.packId, cause: cause.message },
      ),
    ),
  )

export const collectReleasedRuntimePackGenerations = (input: {
  readonly store: SupersededGenerationStore
  readonly repository: SupersededGenerationRepository
}) =>
  input.repository
    .withSupplyMutation(
      Effect.gen(function* () {
        const awaiting = yield* input.repository.generationsAwaitingRelease
        for (const selectedComputerId of new Set(
          awaiting.map((entry) => entry.selectedComputerId),
        )) {
          const held = new Set(
            yield* input.repository.managedGcRoots(selectedComputerId),
          )
          const released = awaiting
            .filter(
              (entry) =>
                entry.selectedComputerId === selectedComputerId &&
                !held.has(entry.contentAddress),
            )
            .map((entry) => entry.contentAddress)
          if (released.length === 0) continue
          const removed = yield* input.store.collectGarbage({
            retainPrevious: 0,
            protectedContentAddresses: [...held],
            onlyContentAddresses: released,
          })
          if (removed.length > 0)
            yield* input.repository.forgetAwaitingRelease(removed)
        }
      }),
    )
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "A runtime pack's older version could not be removed once nothing held it.",
          { cause: cause.message },
        ),
      ),
    )
