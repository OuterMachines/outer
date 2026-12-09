import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, isNull } from "drizzle-orm"
import { outerSpaceMounts } from "#outer/database/space-mount-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { ACCOUNT_SPACE_SLUG } from "@outer/gate/contracts/space-rules"

export function personMainMount(
  db: SqliteGatewayDatabaseService["db"],
  contextIdentityId: string,
) {
  return db
    .select({
      mountId: outerSpaceMounts.mountId,
      spaceId: outerSpaceMounts.spaceId,
    })
    .from(outerSpaceMounts)
    .where(
      and(
        eq(outerSpaceMounts.viewerPrincipalKind, "context_identity"),
        eq(outerSpaceMounts.viewerPrincipalId, contextIdentityId),
        isNull(outerSpaceMounts.parentMountId),
      ),
    )
    .get()
}

export function personAccountSpace(
  db: SqliteGatewayDatabaseService["db"],
  contextIdentityId: string,
) {
  return db
    .select({ spaceId: outerUserSpaces.id })
    .from(outerUserSpaces)
    .where(
      and(
        eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
        eq(outerUserSpaces.ownerPrincipalId, contextIdentityId),
        eq(outerUserSpaces.slug, ACCOUNT_SPACE_SLUG),
      ),
    )
    .get()
}
