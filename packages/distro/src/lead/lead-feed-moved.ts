import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, PubSub } from "effect"

const moved = new WeakMap<object, PubSub.PubSub<string>>()
const forgetters = new WeakMap<object, Array<(owner: string) => void>>()

export const leadFeedMoved = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const known = moved.get(database.db)
    if (known !== undefined) return known
    const made = yield* PubSub.sliding<string>(1)
    const raced = moved.get(database.db)
    if (raced !== undefined) return raced
    moved.set(database.db, made)
    return made
  })

export const forgetLeadStateWhenRewritten = (
  database: SqliteGatewayDatabaseService,
  forget: (owner: string) => void,
) =>
  Effect.sync(() => {
    const known = forgetters.get(database.db)
    if (known === undefined) forgetters.set(database.db, [forget])
    else known.push(forget)
  })

export const leadFeedRewritten = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) =>
  Effect.sync(() => {
    for (const forget of forgetters.get(database.db) ?? []) forget(owner)
  })
