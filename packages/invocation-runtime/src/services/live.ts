import { Layer } from "effect"
import { RunnerHostSessionBootstrapService } from "../host/session-bootstrap.js"
import { type RunnerChannelApi, RunnerChannelService } from "#runner-channel"
import { RunnerHookRunnerFactoryService } from "../services/hooks/index.js"
import { RunnerServiceRegistryService } from "../services/registry.js"
import { RunnerProviderRuntimeService } from "../services/runtime.js"
import { RunnerHostBridgeService } from "../tools/host-bridge.js"
import { RunnerMcpProxyService } from "../tools/mcp-proxy.js"
import { RunnerPermissionService } from "../tools/permission.js"
import { RunnerIpcFileStoreService } from "../tools/shared.js"

export function runnerSessionServicesLayer(channel: RunnerChannelApi) {
  const RunnerChannelLayer = Layer.succeed(RunnerChannelService, channel)

  const RunnerHostBridgeLayer = RunnerHostBridgeService.layer.pipe(
    Layer.provide(RunnerChannelLayer),
  )

  const RunnerIpcFileStoreLayer = RunnerIpcFileStoreService.layer.pipe(
    Layer.provide(RunnerHostBridgeLayer),
  )

  const RunnerIndependentServicesLayer = Layer.mergeAll(
    RunnerHookRunnerFactoryService.layer,
    RunnerServiceRegistryService.layer,
    RunnerPermissionService.layer,
    RunnerMcpProxyService.layer,
    RunnerChannelLayer,
    RunnerHostBridgeLayer,
    RunnerIpcFileStoreLayer,
  )

  const RunnerProviderRuntimeLayer = RunnerProviderRuntimeService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        RunnerHookRunnerFactoryService.layer,
        RunnerServiceRegistryService.layer,
      ),
    ),
  )

  const RunnerHostSessionBootstrapLayer =
    RunnerHostSessionBootstrapService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          RunnerProviderRuntimeLayer,
          RunnerPermissionService.layer,
          RunnerMcpProxyService.layer,
          RunnerChannelLayer,
          RunnerHostBridgeLayer,
          RunnerIpcFileStoreLayer,
        ),
      ),
    )

  return Layer.mergeAll(
    RunnerIndependentServicesLayer,
    RunnerProviderRuntimeLayer,
    RunnerHostSessionBootstrapLayer,
  )
}
