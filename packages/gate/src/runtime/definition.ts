import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Schema } from "effect"
import {
  GATEWAY_INSTANCE_MARKER,
  GATEWAY_INSTANCE_VERSION,
  type GatewayDefinition,
  type GatewayInstance,
} from "../types.js"
import {
  createNoopAnalyticsModule,
  createNoopObservabilityModule,
  defineGatewayModuleDefinition,
} from "./constructors.js"
import { modulesForDefinition } from "./modules.js"
import { planGateway } from "./plan.js"
import { GatewayDefinitionSchema } from "./schemas.js"
import { createGatewayRuntime } from "./service.js"
import { orderGatewayModules, validateGatewayModules } from "./validation.js"

function isGateway(value: GatewayUnknownValue): value is GatewayInstance {
  // SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { __gatewayInstance?: GatewayUnknownValue }).__gatewayInstance ===
      GATEWAY_INSTANCE_MARKER &&
    (value as { version?: GatewayUnknownValue }).version ===
      GATEWAY_INSTANCE_VERSION
  )
}

function makeGateway(definition: GatewayDefinition): GatewayInstance {
  const decoded = Schema.decodeUnknownSync(GatewayDefinitionSchema)(definition)
  const modules = modulesForDefinition(definition)
  validateGatewayModules(modules)

  const gateway: GatewayInstance = {
    ...definition,
    identity: {
      ...definition.identity,
      id: decoded.identity.id ?? definition.identity.id.trim(),
      name: decoded.identity.name ?? definition.identity.name.trim(),
      version: decoded.identity.version ?? null,
      description: decoded.identity.description ?? null,
    },
    __gatewayInstance: GATEWAY_INSTANCE_MARKER,
    version: GATEWAY_INSTANCE_VERSION,
    modules,
    runtime: {
      create: () => createGatewayRuntime(gateway),
    },
  }

  return gateway
}

export const Gateway = {
  make: makeGateway,
  is: isGateway,
  plan: planGateway,
  module: {
    define: defineGatewayModuleDefinition,
    order: orderGatewayModules,
    validate: validateGatewayModules,
  },
  analytics: {
    noop: createNoopAnalyticsModule,
  },
  observability: {
    noop: createNoopObservabilityModule,
  },
} as const
