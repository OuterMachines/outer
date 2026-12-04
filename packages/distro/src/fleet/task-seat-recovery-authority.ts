import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { FleetFactRepositoryApi } from "#outer/fleet/fact-repository"
import type { FleetAuthorityIdentity } from "#outer/fleet/certified-computer-author-lifecycle"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import { ownerHoldsSeatRecovery } from "#outer/fleet/owner-public-authority"
import { resolveSpaceRulesSeat } from "#outer/spaces/space-law"
import { Data, Effect } from "effect"

export class TaskSeatRecoveryAuthorityError extends Data.TaggedError(
  "TaskSeatRecoveryAuthorityError",
)<{ readonly message: string }> {}

export function verifyTaskSeatRecoveryAuthority(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly facts: FleetFactRepositoryApi
  readonly identity: FleetAuthorityIdentity
  readonly owner: FleetOwnerRef
  readonly spaceId: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const decision = yield* resolveSpaceRulesSeat(input)
    if (
      canonicalJson(decision.seat.recoveryAuthority.owner) !==
        canonicalJson(input.owner) ||
      !ownerHoldsSeatRecovery(decision.seat.recoveryAuthority, input)
    )
      return yield* Effect.fail(
        new TaskSeatRecoveryAuthorityError({
          message:
            "The Space folder's rules seat must belong to the exact current owner's recovery authority.",
        }),
      )
    return decision
  })
}
