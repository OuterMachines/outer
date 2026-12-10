import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import { Effect, Layer } from "effect"
import { spaceFolderGatewayServiceLayer } from "#outer/folders/gateway-service"
import { taskBranchesLayer } from "#outer/folders/branches/task-branches"
import { folderMergeLayer } from "#outer/folders/folder-merge"
import { folderMergeRuntimeLayer } from "#outer/folders/folder-merge-runtime"
import { folderMirrorsLayer } from "#outer/folders/folder-mirrors"
import { FolderContentCollector } from "#outer/folders/content-collection"
import { SpaceFolderRuntimeService } from "#outer/folders/service"

export function outerSpaceFolderServices() {
  const merges = folderMergeRuntimeLayer.pipe(
    Layer.provideMerge(folderMergeLayer),
    Layer.provideMerge(taskBranchesLayer),
    Layer.provide(spaceFolderGatewayServiceLayer),
  )
  const collector = Layer.effect(
    FolderContentCollector,
    SpaceFolderRuntimeService.use((runtime) =>
      Effect.succeed(FolderContentCollector.of(runtime.contentCollector)),
    ),
  ).pipe(Layer.provide(spaceFolderGatewayServiceLayer))
  const mirrors = folderMirrorsLayer.pipe(
    Layer.provide(spaceFolderGatewayServiceLayer),
  )
  return composedGatewayModule(
    {
      id: "space-folders",
      displayName: "Outer Space Folder Services",
      requires: ["runtime"],
      routes: [
        {
          id: "route:space-folders",
          scope: "internal",
          mountPath: "/gateway/v1/internal/space-folders",
        },
      ],
    },
    gatewayServiceStack().with({
      id: "service:outer-space-folders",
      layer: Layer.mergeAll(
        spaceFolderGatewayServiceLayer,
        merges,
        collector,
        mirrors,
      ),
    }),
  )
}
