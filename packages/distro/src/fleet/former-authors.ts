import type { FleetSpaceReplicationRule } from "@outer/gate/contracts/fleet-replication-law"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { inArray } from "drizzle-orm"
import { Effect } from "effect"
import { outerFleetCertifiedComputerAuthorProjections } from "#outer/database/fleet-fact-schema"

export const certifiedAuthorsOfOwners = (
  database: SqliteGatewayDatabaseService,
  rules: ReadonlyArray<FleetSpaceReplicationRule>,
) =>
  Effect.gen(function* () {
    const ownerIds = [
      ...new Set(
        rules.map(({ subject: { owner } }) =>
          owner.kind === "context_identity"
            ? owner.contextIdentityId
            : owner.collectiveContextId,
        ),
      ),
    ]
    if (ownerIds.length === 0) return []
    return (yield* database.db
      .selectDistinct({
        computerId: outerFleetCertifiedComputerAuthorProjections.computerId,
      })
      .from(outerFleetCertifiedComputerAuthorProjections)
      .where(
        inArray(
          outerFleetCertifiedComputerAuthorProjections.contextIdentityId,
          ownerIds,
        ),
      ))
      .map(({ computerId }) => computerId)
      .sort()
  })
