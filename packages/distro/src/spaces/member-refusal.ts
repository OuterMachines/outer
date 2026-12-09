import type { FleetMemberRefusalStatement } from "@outer/gate/contracts/fleet-fact-sync"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"

type MemberAccessRevokedMark = {
  readonly ownerId: string
  readonly computerId: string
  readonly since: string
  readonly statement?: FleetMemberRefusalStatement
  readonly carriedUntil?: number
}

const marksOn = new WeakMap<object, Map<string, MemberAccessRevokedMark>>()

const unexpired = (
  marks: Map<string, MemberAccessRevokedMark>,
  ownerId: string,
) => {
  const mark = marks.get(ownerId)
  if (mark?.carriedUntil !== undefined && mark.carriedUntil <= Date.now()) {
    marks.delete(ownerId)
    return undefined
  }
  return mark
}

const marksOf = (database: SqliteGatewayDatabaseService) => {
  const held = marksOn.get(database.db)
  if (held !== undefined) return held
  const made = new Map<string, MemberAccessRevokedMark>()
  marksOn.set(database.db, made)
  return made
}

export function anyMemberAccessRevoked(database: SqliteGatewayDatabaseService) {
  const marks = marksOn.get(database.db)
  if (marks === undefined) return false
  for (const ownerId of marks.keys()) unexpired(marks, ownerId)
  return marks.size > 0
}

export function memberAccessRevokedOf(
  database: SqliteGatewayDatabaseService,
  ownerId: string,
) {
  return unexpired(marksOf(database), ownerId)
}
