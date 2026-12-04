import { GatewayError, type GatewayModule } from "../types.js"
import { normalizeModuleId } from "./modules.js"

function assertNonEmptyModuleId(module: GatewayModule): void {
  if (!normalizeModuleId(module.id)) {
    throw new GatewayError("Gateway module id is required", [
      { message: "Gateway module id is required" },
    ])
  }
}

export function validateGatewayModules(modules: GatewayModule[]): void {
  const ids = new Set<string>()
  const issues: Array<{ moduleId?: string; message: string }> = []

  for (const module of modules) {
    try {
      assertNonEmptyModuleId(module)
    } catch (cause) {
      if (cause instanceof GatewayError) {
        issues.push(...cause.issues)
        continue
      }
      throw cause
    }
    const moduleId = normalizeModuleId(module.id)
    if (ids.has(moduleId)) {
      issues.push({
        moduleId,
        message: `Duplicate gateway module "${moduleId}"`,
      })
    }
    ids.add(moduleId)
  }

  for (const module of modules) {
    for (const requiredId of module.requires ?? []) {
      const normalizedRequiredId = normalizeModuleId(requiredId)
      if (!ids.has(normalizedRequiredId)) {
        issues.push({
          moduleId: module.id,
          message: `Gateway module "${module.id}" requires missing module "${normalizedRequiredId}"`,
        })
      }
    }
  }

  if (issues.length > 0) {
    throw new GatewayError(
      `Invalid gateway: ${issues.map((issue) => issue.message).join("; ")}`,
      issues,
    )
  }
}

export function orderGatewayModules(modules: GatewayModule[]): GatewayModule[] {
  validateGatewayModules(modules)
  const byId = new Map(modules.map((module) => [module.id, module]))
  const ordered: GatewayModule[] = []
  const visiting = new Set<string>()
  const visited = new Set<string>()

  const visit = (moduleId: string) => {
    if (visited.has(moduleId)) return
    if (visiting.has(moduleId)) {
      throw new GatewayError(
        `Gateway module dependency cycle at "${moduleId}"`,
        [{ moduleId, message: "Gateway module dependency cycle" }],
      )
    }
    const module = byId.get(moduleId)
    if (!module) {
      throw new GatewayError(`Gateway module "${moduleId}" is missing`, [
        { moduleId, message: "Gateway module is missing" },
      ])
    }

    visiting.add(moduleId)
    for (const requiredId of module.requires ?? []) {
      visit(normalizeModuleId(requiredId))
    }
    visiting.delete(moduleId)
    visited.add(moduleId)
    ordered.push(module)
  }

  for (const module of modules) {
    visit(module.id)
  }

  return ordered
}
