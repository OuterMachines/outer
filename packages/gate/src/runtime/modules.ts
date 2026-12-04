import type { GatewayDefinition, GatewayModule } from "../types.js"

export function arrayOf<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

export function normalizeModuleId(value: string): string {
  return value.trim()
}

export function modulesForDefinition(
  definition: GatewayDefinition,
): GatewayModule[] {
  return definition.modules
}
