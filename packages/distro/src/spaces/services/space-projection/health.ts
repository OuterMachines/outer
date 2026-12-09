import { Effect, Schema } from "effect"

import {
  SPACE_HEALTH_SCHEMA_VERSION,
  SpaceHealthResultSchema,
} from "@outer/gate"

import { type ProjectionData } from "#outer/spaces/services/space-projection-data"

import { allSpaces } from "#outer/spaces/services/space-projection/space"

function spaceAccessVisibility(
  data: ProjectionData,
  spaceSlug: string,
): "private" | "collective-internal" | "shared" {
  const owner = data.userSpaces.find(
    (space) => space.slug === spaceSlug,
  )?.ownerPrincipal
  return owner?.kind === "collective" ? "collective-internal" : "private"
}

export function spaceHealthForProjectionData(data: ProjectionData) {
  return Effect.gen(function* () {
    return yield* Schema.decodeUnknownEffect(SpaceHealthResultSchema, {
      onExcessProperty: "error",
    })({
      schemaVersion: SPACE_HEALTH_SCHEMA_VERSION,
      spaces: (yield* allSpaces(data))
        .map((space) => ({
          spaceSlug: space.slug,
          compileStatus: "compiled" as const,
          diagnostics: [],
          accessVisibility: spaceAccessVisibility(data, space.slug),
        }))
        .sort((left, right) => (left.spaceSlug < right.spaceSlug ? -1 : 1)),
    })
  })
}
