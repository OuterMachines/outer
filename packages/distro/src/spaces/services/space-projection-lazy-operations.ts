import type { SpaceOperationContext } from "@outer/gate/contracts/spaces"
import { Effect } from "effect"

const loadSpaceProjectionImplementation = Effect.promise(
  () => import("#outer/spaces/services/space-projection-runtime"),
)

export function pluginSpaceUsage(context: SpaceOperationContext) {
  return Effect.promise(
    () => import("#outer/spaces/services/plugin-space-usage"),
  ).pipe(Effect.flatMap((module) => module.pluginSpaceUsage(context)))
}

export function spaceLastMessage(
  context: SpaceOperationContext,
  spaceSlug?: string,
) {
  return Effect.promise(
    () => import("#outer/spaces/services/space-last-message"),
  ).pipe(
    Effect.flatMap((module) => module.spaceLastMessage(context, spaceSlug)),
  )
}

export function spaceHealth(context: SpaceOperationContext) {
  return Effect.promise(
    () => import("#outer/spaces/services/space-health"),
  ).pipe(Effect.flatMap((module) => module.spaceHealth(context)))
}

export function internalProcessorModelCatalog(
  context: SpaceOperationContext,
  spaceSlug: string,
) {
  return loadSpaceProjectionImplementation.pipe(
    Effect.flatMap((module) =>
      module.internalProcessorModelCatalog(context, spaceSlug),
    ),
  )
}

export function accountProcessorModelCatalog(
  context: SpaceOperationContext,
  spaceSlug: string,
) {
  return loadSpaceProjectionImplementation.pipe(
    Effect.flatMap((module) =>
      module.accountProcessorModelCatalog(context, spaceSlug),
    ),
  )
}
