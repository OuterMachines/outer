import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import { UNPLACED_PLACE_ID } from "@outer/gate/contracts/place"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import type { GrantPlan } from "#outer/execution-core/ports"

export const UNPLACED_PLACE = UNPLACED_PLACE_ID

export type AttemptPlan = {
  readonly placeId: string
  readonly executorId: string
  readonly modelId: string | null
  readonly effort: string | null
  readonly speed: string | null
  readonly goalRevision: string | null
  readonly account: string | null
  readonly promptRef: string | null
  readonly grant: GrantPlan
}

export type PlannedAttempt = Omit<AttemptPlan, "placeId">

export type PlannedExecutor = {
  readonly executorId: string
  readonly modelId: string | null
  readonly selection: ExecutionSelectionTuple | null
}

function sortedOnce(values: ReadonlyArray<string>) {
  return [...new Set(values)].toSorted(compareCanonicalText)
}

export function planAttempt(input: {
  readonly grantId: string
  readonly executor: PlannedExecutor
  readonly goalRevision: string | null
  readonly account: string | null
  readonly promptRef: string | null
  readonly tools: ReadonlyArray<string>
  readonly folders: GrantPlan["folders"]
  readonly budgets: GrantPlan["budgets"]
  readonly authorityRefs: ReadonlyArray<string>
}): PlannedAttempt {
  const selection = input.executor.selection
  return {
    executorId: input.executor.executorId,
    modelId: input.executor.modelId,
    effort:
      selection?.reasoning.kind === "set" ? selection.reasoning.value : null,
    speed:
      selection === null
        ? null
        : selection.speed.kind === "service_tier"
          ? selection.speed.serviceTierId
          : selection.speed.kind,
    goalRevision: input.goalRevision,
    account: input.account,
    promptRef: input.promptRef,
    grant: {
      grantId: input.grantId,
      tools: sortedOnce(input.tools),
      folders: input.folders,
      modelRoute:
        selection === null
          ? null
          : `${selection.modelRouteRef.accessProviderId}/${selection.modelRouteRef.routeId}`,
      budgets: input.budgets,
      authorityRefs: sortedOnce(input.authorityRefs),
    },
  }
}
