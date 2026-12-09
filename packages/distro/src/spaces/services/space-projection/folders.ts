import { type ProjectionData } from "#outer/spaces/services/space-projection-data"
import { SpaceCapabilitiesResultSchema } from "@outer/gate"

import { Effect, Schema } from "effect"

import { allSpaces } from "#outer/spaces/services/space-projection/space"

import { spaceRulesComposition } from "#outer/spaces/services/space-projection/snapshot"

import { accessRootsFromRuntimeDeclaration } from "#outer/spaces/services/space-projection/bindings"

import { type ProjectedSpaceResponse } from "#outer/spaces/services/space-projection/contracts"

export function accessRootsForSpace(data: ProjectionData, spaceSlug: string) {
  return Effect.gen(function* () {
    const space = (yield* allSpaces(data)).find(
      (candidate) => candidate.slug === spaceSlug,
    )
    const composition = spaceRulesComposition(data, spaceSlug)
    const folder = data.spaceFolderRoots.get(spaceSlug)?.root
    const workingDirectory =
      space?.workspace.kind === "explicit"
        ? [
            {
              hostPath: space.workspace.path,
              kind: "working_directory",
              readonly: false,
            },
          ]
        : folder
          ? [{ hostPath: folder, kind: "working_directory", readonly: true }]
          : []
    return yield* Schema.decodeUnknownEffect(
      SpaceCapabilitiesResultSchema.fields.effectiveAccessRoots,
    )([...workingDirectory, ...accessRootsFromRuntimeDeclaration(composition)])
  })
}

export function spaceWithResolvedSandboxForProjectionData(input: {
  readonly data: ProjectionData
  readonly spaceSlug: string
  readonly sandbox: ProjectedSpaceResponse["sandbox"]
}): Effect.Effect<ProjectedSpaceResponse | null, Schema.SchemaError> {
  return Effect.gen(function* () {
    const space =
      (yield* allSpaces(input.data)).find(
        (candidate) => candidate.slug === input.spaceSlug,
      ) ?? null
    return space ? { ...space, sandbox: input.sandbox } : null
  })
}
