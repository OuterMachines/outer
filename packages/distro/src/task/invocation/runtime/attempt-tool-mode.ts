import type { PlaceDeclaration } from "@outer/gate/contracts/place"
import { placeCannot } from "@outer/gate/contracts/space-places"
import { onlyGatewayReadOnlyTools } from "@outer/gate/contracts/task-tools"

export function attemptToolMode<Mode extends string>(input: {
  readonly place: Pick<PlaceDeclaration, "cannot"> | null
  readonly committed: Mode | undefined
  readonly tools: ReadonlyArray<string> | undefined
}): "none" | "callables_only" | Mode | undefined {
  if (placeCannot(input.place, ["tools"]) === undefined) return input.committed
  return onlyGatewayReadOnlyTools(input.tools) ? "callables_only" : "none"
}
