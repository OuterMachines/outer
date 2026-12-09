import { Layer } from "effect"
import {
  Analytics,
  noopAnalyticsService,
  noopObservabilityService,
  Observability,
} from "../services.js"
import type {
  GatewayAnalytics,
  GatewayModule,
  GatewayObservability,
  GatewayService,
} from "../types.js"

export function defineGatewayModuleDefinition(
  input: GatewayModule,
): GatewayModule {
  return input
}

export function gatewayService(input: GatewayService): GatewayService {
  return input
}

export function createNoopAnalyticsModule(
  input: { id?: string; displayName?: string | null } = {},
): GatewayModule {
  const analytics: GatewayAnalytics = {
    id: `analytics:${input.id ?? "noop"}`,
    displayName: input.displayName ?? "No-op Analytics",
    provider: "noop",
    layer: Layer.succeed(Analytics, noopAnalyticsService),
  }
  return defineGatewayModuleDefinition({
    id: analytics.id,
    displayName: analytics.displayName,
    runtime: { analytics },
  })
}

export function createNoopObservabilityModule(
  input: { id?: string; displayName?: string | null } = {},
): GatewayModule {
  const observability: GatewayObservability = {
    id: `observability:${input.id ?? "noop"}`,
    displayName: input.displayName ?? "No-op Observability",
    provider: "noop",
    layer: Layer.succeed(Observability, noopObservabilityService),
  }
  return defineGatewayModuleDefinition({
    id: observability.id,
    displayName: observability.displayName,
    runtime: { observability },
  })
}
