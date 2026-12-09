import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { Effect, Layer } from "effect"
import {
  GATEWAY_HTTP_APPLICATION_SERVICE,
  noopGatewayHttpApplicationLayer,
} from "../contracts/http-application.js"
import { noopAnalyticsLayer, noopObservabilityLayer } from "../services.js"
import type {
  GatewayInstance,
  GatewayLayer,
  GatewayModule,
  GatewayRuntimePlan,
} from "../types.js"
import { GatewayRuntimePlanContext } from "./context.js"
import { arrayOf } from "./modules.js"

function mergeLayers(layers: ReadonlyArray<GatewayLayer>): GatewayLayer {
  const [firstLayer, ...remainingLayers] = layers
  return firstLayer
    ? Layer.mergeAll(firstLayer, ...remainingLayers)
    : Layer.empty
}

function provideLayersInOrder(input: {
  readonly baseLayer: GatewayLayer
  readonly layers: ReadonlyArray<GatewayLayer>
}): GatewayLayer {
  return input.layers.reduce(
    (accumulatedLayer, layer) =>
      layer.pipe(Layer.provideMerge(accumulatedLayer)),
    input.baseLayer,
  )
}

export type GatewayRuntimeFoundation =
  | GatewayRuntimePlanContext
  | Layer.Success<typeof noopAnalyticsLayer>
  | Layer.Success<typeof noopObservabilityLayer>

function runtimeContextLayerForPlan(plan: GatewayRuntimePlan): GatewayLayer {
  const analyticsLayers =
    plan.analyticsModules.length > 0
      ? plan.analyticsModules.map((module) => module.layer)
      : [noopAnalyticsLayer]
  const observabilityLayers =
    plan.observabilityModules.length > 0
      ? plan.observabilityModules.map((module) => module.layer)
      : [noopObservabilityLayer]
  return mergeLayers([
    Layer.succeed(
      GatewayRuntimePlanContext,
      GatewayRuntimePlanContext.of(plan),
    ),
    ...analyticsLayers,
    ...observabilityLayers,
  ])
}

function databaseLayerForPlan(input: {
  readonly plan: GatewayRuntimePlan
  readonly runtimeContextLayer: GatewayLayer
}): {
  readonly databaseLayer: GatewayLayer
  readonly hasDatabaseLayers: boolean
} {
  const plan = input.plan
  const databaseLayers = plan.modules.flatMap((module) =>
    arrayOf(module.runtime?.database).flatMap((database) =>
      database.layer ? [database.layer] : [],
    ),
  )
  const schemaDeclarations = plan.databaseModules.flatMap((database) =>
    database.schemaDeclaration ? [database.schemaDeclaration] : [],
  )
  const databaseLayer =
    databaseLayers.length > 0
      ? mergeLayers(databaseLayers).pipe(
          Layer.provideMerge(input.runtimeContextLayer),
          Layer.tap((context) =>
            Effect.forEach(
              schemaDeclarations,
              (declaration) => declaration.run,
              { discard: true },
            ).pipe(Effect.provide(context)),
          ),
        )
      : Layer.empty
  // oxlint-disable-next-line outer-anti-slop/no-known-value-widening -- This explicit type is the stable Gate ABI contract; preserving that owner-facing annotation is intentional.
  return {
    databaseLayer,
    hasDatabaseLayers: databaseLayers.length > 0,
  }
}

export function runtimeLayerForPlan(plan: GatewayRuntimePlan): GatewayLayer
export function runtimeLayerForPlan<ROut, E, RIn>(
  plan: GatewayRuntimePlan,
  preServiceLayer: Layer.Layer<ROut, E, RIn>,
): Layer.Layer<ROut, GatewayUnknownValue, GatewayUnknownValue>
export function runtimeLayerForPlan<ROut, E, RIn>(
  plan: GatewayRuntimePlan,
  preServiceLayer?: Layer.Layer<ROut, E, RIn>,
) {
  const runtimeContextLayer = runtimeContextLayerForPlan(plan)
  const { databaseLayer, hasDatabaseLayers } = databaseLayerForPlan({
    plan,
    runtimeContextLayer,
  })
  const repositoryLayers = plan.modules.flatMap((module) =>
    module.repositories
      ? [
          hasDatabaseLayers
            ? module.repositories.pipe(Layer.provideMerge(databaseLayer))
            : module.repositories.pipe(Layer.provideMerge(runtimeContextLayer)),
        ]
      : [],
  )
  const serviceLayers = plan.modules.flatMap((module) =>
    arrayOf(module.services).map((service) =>
      "layer" in service ? service.layer : service,
    ),
  )
  const hasHttpApplication = plan.serviceModules.some((module) =>
    module.provides?.includes(GATEWAY_HTTP_APPLICATION_SERVICE),
  )

  const baseLayer = mergeLayers([
    runtimeContextLayer,
    ...(hasHttpApplication ? [] : [noopGatewayHttpApplicationLayer]),
    ...(hasDatabaseLayers ? [databaseLayer] : []),
    ...repositoryLayers,
  ])

  const runtimeLayer = provideLayersInOrder({
    baseLayer,
    layers: serviceLayers,
  })
  return preServiceLayer
    ? runtimeLayer.pipe(Layer.provideMerge(preServiceLayer))
    : runtimeLayer
}

export function provideRuntimeServicesWithPreServiceLayer<
  A,
  E,
  R,
  ROut,
  LayerError,
  RIn,
>(
  plan: GatewayRuntimePlan,
  effect: Effect.Effect<A, E, R>,
  preServiceLayer: Layer.Layer<ROut, LayerError, RIn>,
): Effect.Effect<A, GatewayUnknownValue, RIn>
export function provideRuntimeServicesWithPreServiceLayer<
  A,
  E,
  R,
  ROut,
  LayerError,
  RIn,
>(
  plan: GatewayRuntimePlan,
  effect: Effect.Effect<A, E, R>,
  preServiceLayer: Layer.Layer<ROut, LayerError, RIn>,
) {
  return Effect.provide(effect, runtimeLayerForPlan(plan, preServiceLayer))
}

export function gatewayAnalyticsProperties(
  gateway: GatewayInstance,
): GatewayRecord {
  return {
    gatewayId: gateway.identity.id,
    version: gateway.identity.version,
  }
}

export function moduleLifecycleContext(
  gateway: GatewayInstance,
  module: GatewayModule,
) {
  return {
    gateway,
    moduleId: module.id,
  }
}
