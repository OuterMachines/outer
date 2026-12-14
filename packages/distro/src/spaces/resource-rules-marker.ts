import type { LeadSpaceRulesValue } from "@outer/gate/contracts/lead"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Schema, type Types } from "effect"
import { outerSpaceFolderVersions } from "#outer/database/space-folder-schema"

type ResourceRulesMarker = Types.Mutable<
  Pick<LeadSpaceRulesValue, "resourceRules">
>

const fields = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      resourceBindings: Schema.optional(Schema.Array(Schema.Unknown)),
      workflowRequirements: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
  ),
)

export function resourceRulesMarker(
  database: SqliteGatewayDatabaseService,
  versionId: string,
) {
  return Effect.gen(function* () {
    const marker: ResourceRulesMarker = {}
    const row = yield* database.db
      .select({ text: outerSpaceFolderVersions.rulesText })
      .from(outerSpaceFolderVersions)
      .where(eq(outerSpaceFolderVersions.versionId, versionId))
      .get()
    if (row === undefined || row.text === null) return marker
    const { resourceBindings, workflowRequirements } = yield* fields(row.text)
    if (resourceBindings !== undefined || workflowRequirements !== undefined)
      marker.resourceRules = Boolean(
        resourceBindings?.length || workflowRequirements?.length,
      )
    return marker
  })
}
