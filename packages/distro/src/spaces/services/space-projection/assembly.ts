import { projectPreparedSkills } from "#outer/spaces/services/space-projection/callables"
import { type SpaceCompositionResult } from "@outer/gate"
import { Effect, Schema } from "effect"

import { SpaceCompositionResultSchema } from "@outer/gate"

import { type ProjectionData } from "#outer/spaces/services/space-projection-data"

import { spaceComposition } from "#outer/spaces/services/space-projection/snapshot"

import { listServices } from "#outer/spaces/services/space-projection/services"

import { projectServicesSelection } from "#outer/spaces/services/space-projection/capabilities"

import { listedSpaces } from "#outer/spaces/services/space-projection/space"

export function projectSpaceComposition(input: {
  readonly data: ProjectionData
  readonly preparedSkills: Effect.Success<
    ReturnType<typeof projectPreparedSkills>
  >
  readonly serviceStatuses: SpaceCompositionResult["serviceStatuses"]
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const data = input.data
    const personId = input.data.personId
    const spaceSlug = input.spaceSlug
    const composition = spaceComposition(data, spaceSlug)
    const baseServices = listServices(data, spaceSlug)
    const preparedSkills = input.preparedSkills
    const contributions = projectServicesSelection({
      composition,
      services: baseServices,
    })
    return yield* Schema.decodeUnknownEffect(SpaceCompositionResultSchema, {
      onExcessProperty: "error",
    })({
      personId,
      spaceSlug,
      diagnostics: [],
      contributions,
      skills: preparedSkills.skills,
      skillRegistryRevision: preparedSkills.revision,
      skillRegistryDiagnostics: preparedSkills.diagnostics,
      spaces: yield* listedSpaces(data),
      serviceStatuses: input.serviceStatuses,
      providerRuntimeConfig: contributions.map((service) => ({
        id: service.id,
        enabled: service.enabled,
        settings: service.settings ?? null,
      })),
    })
  })
}
