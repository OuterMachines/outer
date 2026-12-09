import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"

const levels = new WeakMap<object, Map<string, boolean>>()

export const leadLevelsOf = (database: SqliteGatewayDatabaseService) => {
  const held = levels.get(database.db)
  if (held !== undefined) return held
  const made = new Map<string, boolean>()
  levels.set(database.db, made)
  return made
}
