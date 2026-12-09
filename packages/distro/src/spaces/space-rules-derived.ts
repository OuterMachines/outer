import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, PubSub } from "effect"

const derived = new WeakMap<object, PubSub.PubSub<string>>()

export const spaceRulesDerived = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const known = derived.get(database.db)
    if (known !== undefined) return known
    const made = yield* PubSub.unbounded<string>()
    const raced = derived.get(database.db)
    if (raced !== undefined) return raced
    derived.set(database.db, made)
    return made
  })
