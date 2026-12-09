import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"
import {
  outerCollectiveContexts,
  outerCollectiveMemberships,
} from "#outer/database/collective-context-schema"

export function currentCollectiveMembers(
  database: SqliteGatewayDatabaseService,
  collectiveContextId: string,
) {
  return database.db
    .select({
      membershipId: outerCollectiveMemberships.membershipId,
      contextIdentityId: outerCollectiveMemberships.memberContextIdentityId,
      admin: outerCollectiveMemberships.admin,
    })
    .from(outerCollectiveMemberships)
    .innerJoin(
      outerCollectiveContexts,
      eq(
        outerCollectiveContexts.collectiveContextId,
        outerCollectiveMemberships.collectiveContextId,
      ),
    )
    .where(
      and(
        eq(outerCollectiveMemberships.collectiveContextId, collectiveContextId),
        eq(outerCollectiveMemberships.status, "joined"),
        eq(outerCollectiveContexts.status, "active"),
      ),
    )
    .all()
}

export function collectiveStanding(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly collectiveContextId: string
    readonly contextIdentityId: string
  },
) {
  return currentCollectiveMembers(database, input.collectiveContextId).pipe(
    Effect.map(
      (members) =>
        members.find(
          (member) => member.contextIdentityId === input.contextIdentityId,
        ) ?? null,
    ),
  )
}

export function joinedCollectives(
  database: SqliteGatewayDatabaseService,
  contextIdentityId: string,
) {
  return database.db
    .select({
      collectiveContextId: outerCollectiveMemberships.collectiveContextId,
      admin: outerCollectiveMemberships.admin,
    })
    .from(outerCollectiveMemberships)
    .innerJoin(
      outerCollectiveContexts,
      eq(
        outerCollectiveContexts.collectiveContextId,
        outerCollectiveMemberships.collectiveContextId,
      ),
    )
    .where(
      and(
        eq(
          outerCollectiveMemberships.memberContextIdentityId,
          contextIdentityId,
        ),
        eq(outerCollectiveMemberships.status, "joined"),
        eq(outerCollectiveContexts.status, "active"),
      ),
    )
    .all()
}
