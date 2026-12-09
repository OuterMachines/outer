import {
  GatewayRuntimePlanContext,
  type SpaceOperationContext,
} from "@outer/gate"
import { isAccountSpace } from "@outer/gate/contracts/space-rules"
import { Effect } from "effect"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { archivedSpaceIds } from "#outer/spaces/space-archive"

type VisibleSpaceRef = {
  readonly id: string
  readonly slug: string
}

export function visibleSpaceRefs(context: SpaceOperationContext) {
  return Effect.gen(function* () {
    const plan = yield* GatewayRuntimePlanContext
    const repository = yield* OuterSpacesRepository
    const viewer = context.actingPrincipal
    const [owned, joined, archived] = yield* Effect.all(
      [
        repository.listUserSpaces(viewer),
        repository.listJoinedSpaces(viewer),
        viewer.kind === "context_identity"
          ? archivedSpaceIds(viewer.contextIdentityId)
          : Effect.succeed(new Set<string>()),
      ] as const,
      { concurrency: 3 },
    )
    const ownedBySlug = new Map(owned.map((space) => [space.slug, space]))
    const plannedSlugs = new Set(
      plan.spaceModules.map((module) => module.space.slug),
    )
    const refs: ReadonlyArray<VisibleSpaceRef> = [
      ...plan.spaceModules.map((module) => ({
        id: ownedBySlug.get(module.space.slug)?.id ?? module.space.id,
        slug: module.space.slug,
      })),
      ...owned
        .filter((space) => !plannedSlugs.has(space.slug))
        .map((space) => ({ id: space.id, slug: space.slug })),
      ...joined.map((space) => ({ id: space.id, slug: space.slug })),
    ]
    return refs.filter(
      (space) => !archived.has(space.id) && !isAccountSpace(space),
    )
  })
}
