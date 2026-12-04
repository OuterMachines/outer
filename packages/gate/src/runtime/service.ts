import { Effect, Context as EffectContext, Layer } from "effect"
import { Analytics, Observability } from "../services.js"
import type { GatewayInstance, GatewayRuntimeApi } from "../types.js"
import { gatewayAnalyticsProperties } from "./layers.js"
import {
  initializeDatabaseModules,
  projectGatewayModules,
  registerRouteModules,
  startGatewayModules,
  stopGatewayModules,
} from "./phases.js"
import { planGateway } from "./plan.js"

export function startGatewayRuntimeInContext(
  runtime: Pick<GatewayRuntimeApi, "gateway" | "plan">,
) {
  const { gateway, plan } = runtime
  return Effect.gen(function* () {
    const observability = yield* Observability
    yield* observability.span(
      "gateway.start",
      Effect.gen(function* () {
        const analytics = yield* Analytics
        yield* analytics.capture(
          "distribution.started",
          gatewayAnalyticsProperties(gateway),
        )
        yield* initializeDatabaseModules(gateway, plan)
        yield* projectGatewayModules(gateway, plan)
        yield* startGatewayModules(gateway, plan)
        yield* registerRouteModules(gateway, plan)
      }),
      { attributes: { "gateway.id": gateway.identity.id } },
    )
  })
}

export function stopGatewayRuntimeInContext(
  runtime: Pick<GatewayRuntimeApi, "gateway" | "plan">,
) {
  const { gateway, plan } = runtime
  return Effect.gen(function* () {
    const observability = yield* Observability
    yield* observability.span(
      "gateway.stop",
      Effect.gen(function* () {
        yield* stopGatewayModules(gateway, plan)
        const analytics = yield* Analytics
        yield* analytics.capture(
          "distribution.stopped",
          gatewayAnalyticsProperties(gateway),
        )
        yield* analytics.flush()
        yield* analytics.shutdown()
      }),
      { attributes: { "gateway.id": gateway.identity.id } },
    )
  })
}

export function createGatewayRuntime(
  gateway: GatewayInstance,
): GatewayRuntimeApi {
  const plan = planGateway(gateway)
  return {
    gateway,
    plan,
  }
}

export class GatewayRuntime extends EffectContext.Service<
  GatewayRuntime,
  GatewayRuntimeApi
>()("@outer/gate/GatewayRuntime") {}

export function gatewayRuntimeLayer(gateway: GatewayInstance) {
  return Layer.succeed(
    GatewayRuntime,
    GatewayRuntime.of(createGatewayRuntime(gateway)),
  )
}
