import { Schema } from "effect"
import { GatewayNonEmptyStringSchema } from "./common.js"
import {
  SpaceAccessVisibilitySchema,
  SpaceCompileDiagnosticSchema,
} from "./spaces.js"

export const SPACE_HEALTH_SCHEMA_VERSION = "space-health.v1" as const

const SpaceHealthSpaceSlugSchema = GatewayNonEmptyStringSchema

export const SpaceHealthSchema = Schema.Struct({
  spaceSlug: SpaceHealthSpaceSlugSchema,
  compileStatus: Schema.Literals(["compiled", "failed"]),
  diagnostics: Schema.Array(SpaceCompileDiagnosticSchema),
  accessVisibility: SpaceAccessVisibilitySchema,
}).check(
  Schema.makeFilter((space) => {
    const expected = space.diagnostics.some(
      (diagnostic) => diagnostic.severity === "error",
    )
      ? "failed"
      : "compiled"
    return space.compileStatus === expected
      ? undefined
      : "Space compile status must be derived from its diagnostics."
  }),
)
export type SpaceHealth = Schema.Schema.Type<typeof SpaceHealthSchema>

export const SpaceHealthResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SPACE_HEALTH_SCHEMA_VERSION),
  spaces: Schema.Array(SpaceHealthSchema),
}).check(
  Schema.makeFilter((result) => {
    for (let index = 1; index < result.spaces.length; index += 1) {
      if (
        result.spaces[index - 1]!.spaceSlug >= result.spaces[index]!.spaceSlug
      ) {
        return "Space health rows repeat or are not ordered by slug."
      }
    }
    return undefined
  }),
)
export type SpaceHealthResult = Schema.Schema.Type<
  typeof SpaceHealthResultSchema
>

export const decodeSpaceHealthResult = Schema.decodeUnknownSync(
  SpaceHealthResultSchema,
)

export function spaceHealthForSpace(
  spaces: ReadonlyArray<SpaceHealth> | null | undefined,
  spaceSlug: string,
): SpaceHealth | undefined {
  return spaces?.find((space) => space.spaceSlug === spaceSlug)
}
