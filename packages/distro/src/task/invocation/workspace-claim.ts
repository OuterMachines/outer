import {
  type Attempt,
  attemptKindTakesWorkspaceGrant,
} from "@outer/gate/contracts/invocation"
import {
  declaredWorkspaceStrategy,
  type WorkspaceClaim,
  WorkspaceStrategyRefusedError,
} from "@outer/gate/contracts/workspace"
import { Effect } from "effect"

type WorkspaceClaimAttempt = Pick<Attempt, "input" | "provider">

export function workspaceClaimForAttempt(
  attempt: WorkspaceClaimAttempt,
): Effect.Effect<
  { readonly workspaceIsolation?: WorkspaceClaim },
  WorkspaceStrategyRefusedError
> {
  const declared = declaredWorkspaceStrategy(attempt.input)
  switch (declared.kind) {
    case "undeclared":
      return Effect.succeed(
        attemptKindTakesWorkspaceGrant(attempt.provider.kind)
          ? {}
          : { workspaceIsolation: null },
      )
    case "declared":
      return Effect.succeed({ workspaceIsolation: declared.claim })
    case "unavailable":
      return Effect.fail(new WorkspaceStrategyRefusedError(declared.refusal))
  }
  return declared satisfies never
}
