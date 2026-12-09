import type { ExecutionCellLaunchRequest } from "@outer/gate/contracts/execution-host"
import { Effect } from "effect"
import { type PlaceError, placeError } from "#services/place/service"

export const EXECUTION_CELL_JOIN_UNSUPPORTED = "cell_join_unsupported" as const

export function cellJoinUnsupported(input: {
  readonly provider: string
  readonly cellId: string
}) {
  return placeError({
    code: EXECUTION_CELL_JOIN_UNSUPPORTED,
    message: `${EXECUTION_CELL_JOIN_UNSUPPORTED}: ${input.provider} cannot run a second Attempt inside cell ${input.cellId}, so a Task cannot run in its parent's copy there.`,
  })
}

export function refuseCellJoin(input: {
  readonly provider: string
  readonly request: Pick<ExecutionCellLaunchRequest, "joinsCell">
}): Effect.Effect<void, PlaceError> {
  return input.request.joinsCell === undefined
    ? Effect.void
    : Effect.fail(
        cellJoinUnsupported({
          provider: input.provider,
          cellId: input.request.joinsCell,
        }),
      )
}
