import { Effect, Context as EffectContext, Layer } from "effect"
import type {
  GatewayAnalyticsService,
  GatewayObservabilityService,
} from "./types.js"

export class Analytics extends EffectContext.Service<
  Analytics,
  GatewayAnalyticsService
>()("@outer/gate/Analytics") {}

export class Observability extends EffectContext.Service<
  Observability,
  GatewayObservabilityService
>()("@outer/gate/Observability") {}

export const noopAnalyticsService = Analytics.of({
  capture: () => Effect.void,
  flush: () => Effect.void,
  shutdown: () => Effect.void,
})

export const noopObservabilityService = Observability.of({
  span: (_name, effect) => effect,
})

export const noopAnalyticsLayer = Layer.succeed(Analytics, noopAnalyticsService)

export const noopObservabilityLayer = Layer.succeed(
  Observability,
  noopObservabilityService,
)
