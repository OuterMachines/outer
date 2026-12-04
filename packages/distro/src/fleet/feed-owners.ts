import { personRef } from "@outer/gate/contracts/context-identity"
import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, notExists } from "drizzle-orm"
import { Effect } from "effect"
import { joinedCollectives } from "#outer/collectives/collective-standing"
import { outerCollectiveMemberships } from "#outer/database/collective-context-schema"
import { outerSpaceMounts } from "#outer/database/space-mount-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"

export const ownersOfPerson = (
  database: SqliteGatewayDatabaseService,
  personId: string,
) =>
  Effect.gen(function* () {
    const person = personRef(personId)
    const collectives = new Set(
      (yield* joinedCollectives(database, person.contextIdentityId)).map(
        (row) => row.collectiveContextId,
      ),
    )
    for (const row of yield* database.db
      .selectDistinct({ ownerId: outerUserSpaces.ownerPrincipalId })
      .from(outerSpaceMounts)
      .innerJoin(
        outerUserSpaces,
        eq(outerUserSpaces.id, outerSpaceMounts.spaceId),
      )
      .where(
        and(
          eq(outerUserSpaces.ownerPrincipalKind, "collective"),
          eq(outerSpaceMounts.viewerPrincipalKind, "context_identity"),
          eq(outerSpaceMounts.viewerPrincipalId, person.contextIdentityId),
          notExists(
            database.db
              .select({ id: outerCollectiveMemberships.collectiveContextId })
              .from(outerCollectiveMemberships)
              .where(
                and(
                  eq(
                    outerCollectiveMemberships.collectiveContextId,
                    outerUserSpaces.ownerPrincipalId,
                  ),
                  eq(
                    outerCollectiveMemberships.memberContextIdentityId,
                    person.contextIdentityId,
                  ),
                ),
              ),
          ),
        ),
      ))
      collectives.add(row.ownerId)
    return [
      person,
      ...[...collectives].sort().map((collectiveContextId) => ({
        kind: "collective" as const,
        collectiveContextId,
      })),
    ] satisfies ReadonlyArray<FleetOwnerRef>
  })
