import { outerServiceRegistryLayer } from "#outer/spaces/services/service-registry"
import { outerSpaceCommandServiceLayer } from "#outer/spaces/services/space-command-service"
import { spaceRulesServiceLayer } from "#outer/spaces/services/space-rules-service"
import {
  outerSpaceProjectionRuntimeLayer,
  outerSpaceRuntimeGraphLayer,
} from "#outer/spaces/services/space-projection-runtime"
import { Layer } from "effect"
export const outerSpaceProjectionServiceLayer =
  outerSpaceCommandServiceLayer.pipe(
    Layer.provideMerge(outerSpaceProjectionRuntimeLayer),
    Layer.provideMerge(outerSpaceRuntimeGraphLayer),
    Layer.provideMerge(outerServiceRegistryLayer),
    Layer.provideMerge(spaceRulesServiceLayer),
  )
