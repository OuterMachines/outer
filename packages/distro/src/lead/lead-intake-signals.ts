import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, PubSub } from "effect"
import { publishRecordsChanges } from "#outer/journal/records-admitted"

type Behind = {
  readonly records: number
  readonly updateRequired?: boolean
  readonly why: string
  readonly since: string
}

const linkedHubs = new WeakMap<object, PubSub.PubSub<string>>()
const resyncHubs = new WeakMap<object, PubSub.PubSub<string>>()
const behindByStore = new WeakMap<object, Map<string, Behind>>()

export const leadLinkedHub = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const held = linkedHubs.get(database.db)
    if (held !== undefined) return held
    const made = yield* PubSub.unbounded<string>()
    const raced = linkedHubs.get(database.db)
    if (raced !== undefined) return raced
    linkedHubs.set(database.db, made)
    return made
  })

export const announceLeadLinked = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) =>
  Effect.gen(function* () {
    const hub = linkedHubs.get(database.db)
    if (hub !== undefined) yield* PubSub.publish(hub, owner)
  })

export const leadResyncHub = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const held = resyncHubs.get(database.db)
    if (held !== undefined) return held
    const made = yield* PubSub.unbounded<string>()
    const raced = resyncHubs.get(database.db)
    if (raced !== undefined) return raced
    resyncHubs.set(database.db, made)
    return made
  })

export const announceLeadResync = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) =>
  Effect.gen(function* () {
    const hub = resyncHubs.get(database.db)
    if (hub !== undefined) yield* PubSub.publish(hub, owner)
  })

export const setIntakeBehind = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  behind: Behind | undefined,
) =>
  Effect.gen(function* () {
    const held = behindByStore.get(database.db) ?? new Map<string, Behind>()
    const required = held.get(owner)?.updateRequired === true
    if (behind === undefined) held.delete(owner)
    else held.set(owner, behind)
    behindByStore.set(database.db, held)
    if (required !== (behind?.updateRequired === true))
      yield* publishRecordsChanges(database, [{ scope: "computers" }])
  })

export const intakeBehind = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) => Effect.sync(() => behindByStore.get(database.db)?.get(owner))

const lookedThroughByStore = new WeakMap<object, Map<string, number>>()
const lookedFurtherHubs = new WeakMap<object, PubSub.PubSub<string>>()

const lookedFurtherHub = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const held = lookedFurtherHubs.get(database.db)
    if (held !== undefined) return held
    const made = yield* PubSub.unbounded<string>()
    const raced = lookedFurtherHubs.get(database.db)
    if (raced !== undefined) return raced
    lookedFurtherHubs.set(database.db, made)
    return made
  })

const lookedThroughOf = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) => lookedThroughByStore.get(database.db)?.get(owner) ?? 0

export const setIntakeLookedThrough = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  revision: number,
) =>
  Effect.gen(function* () {
    const before = lookedThroughOf(database, owner)
    const held =
      lookedThroughByStore.get(database.db) ?? new Map<string, number>()
    held.set(owner, revision)
    lookedThroughByStore.set(database.db, held)
    if (revision > before)
      yield* PubSub.publish(yield* lookedFurtherHub(database), owner)
  })

export const intakeLookedThroughRevision = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) => Effect.sync(() => lookedThroughOf(database, owner))

export const intakeLookedThrough = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  revision: number,
) => Effect.sync(() => lookedThroughOf(database, owner) >= revision)

export const intakeLooksThrough = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  revision: number,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const further = yield* PubSub.subscribe(yield* lookedFurtherHub(database))
      while (lookedThroughOf(database, owner) < revision)
        yield* PubSub.take(further)
    }),
  )
