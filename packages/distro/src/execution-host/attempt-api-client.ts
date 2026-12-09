import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import type { RuntimePackAttemptBinding } from "@outer/gate/contracts/runtime-packs"
import type { RuntimePackPluginCellBrokerApi } from "#outer/runtime-packs/plugin-cell-broker"
import { Data, Effect } from "effect"

export class AttemptApiClientProvisionError extends Data.TaggedError(
  "AttemptApiClientProvisionError",
)<{
  readonly message: string
}> {}

export function suppliedByGuestRuntime(requirement: {
  readonly usage?: "attempt-api-client" | null | undefined
}) {
  return requirement.usage === "attempt-api-client"
}

export function projectAttemptApiClient(input: {
  readonly sessionKey: string
  readonly binding: RuntimePackAttemptBinding
  readonly place: TaskPlaceBinding
  readonly broker?: RuntimePackPluginCellBrokerApi
}) {
  return Effect.gen(function* () {
    const requirements =
      input.binding.requirementPlan?.requirements.filter(
        (requirement) => requirement.usage === "attempt-api-client",
      ) ?? []
    if (requirements.length === 0) return undefined
    const requirement = requirements[0]
    if (
      requirements.length !== 1 ||
      !requirement ||
      !input.broker?.projectEntrypoint
    )
      return yield* Effect.fail(
        new AttemptApiClientProvisionError({
          message:
            "Attempt API client requires its selected Runtime Pack provision.",
        }),
      )
    const grants = input.broker.grants.filter(
      (grant) =>
        grant.packId === requirement.packId &&
        grant.entrypoint === requirement.entrypoint &&
        grant.resolutionSetFingerprint ===
          input.binding.resolutionSetFingerprint &&
        input.binding.opaqueExecutionGrantIds.includes(grant.grantRef),
    )
    const grant = grants[0]
    if (grants.length !== 1 || !grant)
      return yield* Effect.fail(
        new AttemptApiClientProvisionError({
          message: "Attempt API client has no exact executable grant.",
        }),
      )
    return yield* input.broker.projectEntrypoint({
      grantRef: grant.grantRef,
      redemptionId: `attempt-api-client:${input.sessionKey}`,
      taskPlaceBinding: input.place,
    })
  })
}
