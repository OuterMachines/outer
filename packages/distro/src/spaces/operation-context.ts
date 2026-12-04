import type { SpaceOperationContext } from "@outer/gate"
import { personRef } from "@outer/gate/contracts/context-identity"

export function spaceOperationContextForPerson(
  personId: string,
): SpaceOperationContext {
  return { actingPrincipal: personRef(personId) }
}
