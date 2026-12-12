import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, notExists } from "drizzle-orm"
import {
  outerSpaceFolders,
  outerSpaceFolderRestrictions,
} from "#outer/database/space-folder-schema"

export const unrestrictedFolder = (database: SqliteGatewayDatabaseService) =>
  notExists(
    database.db
      .select({ id: outerSpaceFolderRestrictions.restrictionId })
      .from(outerSpaceFolderRestrictions)
      .where(
        and(
          eq(outerSpaceFolderRestrictions.folderId, outerSpaceFolders.folderId),
          eq(outerSpaceFolderRestrictions.status, "active"),
        ),
      ),
  )
