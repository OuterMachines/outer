import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import type { RuntimePackAttemptBinding } from "@outer/gate/contracts/runtime-packs"
import type { RuntimePackPluginCellBrokerApi } from "#outer/runtime-packs/plugin-cell-broker"
import { Data, Effect } from "effect"

export class RuntimePackPathsError extends Data.TaggedError(
  "RuntimePackPathsError",
)<{
  readonly message: string
}> {}

export function projectRuntimePackPaths(input: {
  readonly binding: RuntimePackAttemptBinding
  readonly place: TaskPlaceBinding
  readonly broker?: RuntimePackPluginCellBrokerApi
}) {
  return Effect.gen(function* () {
    if (input.binding.opaqueExecutionGrantIds.length === 0)
      return { readPaths: [], executablePaths: [] }
    const grant = input.broker?.grants.find(
      (grant) =>
        grant.resolutionSetFingerprint ===
          input.binding.resolutionSetFingerprint &&
        input.binding.opaqueExecutionGrantIds.includes(grant.grantRef),
    )
    if (!grant || !input.broker?.projectEntrypoint)
      return yield* new RuntimePackPathsError({
        message:
          "Sandbox runtime packs require their exact admitted grant and host broker.",
      })
    const launch = yield* Effect.acquireRelease(
      input.broker.projectEntrypoint({
        grantRef: grant.grantRef,
        redemptionId: `sandbox-pack-paths:${input.place.bindingFingerprint}`,
        taskPlaceBinding: input.place,
      }),
      (launch) =>
        launch.release.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("A runtime pack launch was not released.", {
              cause,
            }),
          ),
        ),
    )
    if (
      launch.resolutionSetFingerprint !== input.binding.resolutionSetFingerprint
    )
      return yield* new RuntimePackPathsError({
        message:
          "Sandbox runtime pack projection changed its admitted resolution set or launch authority.",
      })
    return {
      readPaths: launch.readPaths ?? [launch.command],
      executablePaths: launch.executablePaths ?? [launch.command],
    }
  })
}
