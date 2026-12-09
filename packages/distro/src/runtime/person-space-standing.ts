import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect } from "effect"
import { spaceStanding } from "#outer/spaces/space-standing"

export class InteractionAddressingRefusal extends Data.TaggedError(
  "InteractionAddressingRefusal",
)<{
  readonly code:
    | "invalid_proposal"
    | "standing_required"
    | "not_addressed"
    | "admission_changed"
    | "disclosure_refused"
  readonly message: string
  readonly cause?: unknown
}> {}

export function requirePersonSpaceStanding(input: {
  readonly space: { readonly spaceId: string }
  readonly principal: ContextIdentityOwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const standing = yield* spaceStanding(yield* SqliteGatewayDatabase, {
      spaceId: input.space.spaceId,
      contextIdentityId: input.principal.contextIdentityId,
    })
    if (standing === null)
      return yield* Effect.fail(
        new InteractionAddressingRefusal({
          code: "standing_required",
          message:
            "The interaction addressee no longer has active standing in this Space.",
        }),
      )
    return standing.kind === "member"
      ? { membershipId: standing.membershipId, revision: standing.revision }
      : { membershipId: null, revision: null }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof InteractionAddressingRefusal
        ? cause
        : new InteractionAddressingRefusal({
            code: "standing_required",
            message:
              "The interaction addressee requires current standing in the Task's Space.",
            cause,
          }),
    ),
  )
}
