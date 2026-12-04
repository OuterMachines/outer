import type { SpaceOperationContext } from "@outer/gate"
import { Effect } from "effect"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import type { GatewayRouteContext } from "#outer/gateway/http/routes/context"

export function authenticatedSpaceOperationContext(
  context: GatewayRouteContext,
): Effect.Effect<SpaceOperationContext | null> {
  const personId = context.auth?.personId
  if (!personId) return Effect.succeed(null)
  const person = spaceOperationContextForPerson(personId)
  const attemptId = context.auth?.apiGrant?.attemptId
  return Effect.succeed(
    attemptId === undefined
      ? person
      : { ...person, actingAttemptId: attemptId },
  )
}
