import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import type { GatewaySpace } from "@outer/gate"
import { Layer } from "effect"
import { outerServiceRegistryLayer } from "#outer/spaces/services/service-registry"
import { spaceRulesServiceLayer } from "#outer/spaces/services/space-rules-service"
import { lazyOuterSpaceProjectionServiceLayer } from "#outer/spaces/services/space-projection-lazy-service"
import { spaceDocumentsAnnouncerLayer } from "#outer/spaces/space-documents"
import { spacePluginViewsAnnouncerLayer } from "#outer/spaces/space-plugin-views"

export function outerSpaceServices(spaces: GatewaySpace[] = []) {
  return composedGatewayModule(
    {
      id: "spaces",
      displayName: "Outer Space Services",
      routes: [
        {
          id: "route:spaces",
          scope: "internal",
          mountPath: "/gateway/v1/internal/spaces",
        },
      ],
      runtime: { spaces },
    },
    gatewayServiceStack().with({
      id: "service:outer-spaces",
      provides: [
        "@outer/gate/SpaceProjectionService",
        "@outer/gate/SpaceCommandService",
        "@outer/distro/SpaceGraphCompiler",
        "@outer/distro/SpaceGraphSnapshotStore",
        "@outer/distro/SpaceRuntimeOverlayService",
        "@outer/distro/SpaceViewMaterializer",
        "@outer/distro/SpaceRulesService",
        "@outer/distro/TaskModelRoutePolicyService",
        "@outer/distro/OuterServiceRegistry",
      ],
      layer: Layer.mergeAll(
        spaceRulesServiceLayer,
        spaceDocumentsAnnouncerLayer,
        spacePluginViewsAnnouncerLayer,
        lazyOuterSpaceProjectionServiceLayer.pipe(
          Layer.provideMerge(outerServiceRegistryLayer),
        ),
      ),
    }),
  )
}
