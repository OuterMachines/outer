import type {
  FleetFactJsonValue,
  FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import type { LeadInlineContent } from "@outer/gate/contracts/lead-verbs"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option, PubSub, Result } from "effect"
import * as Base64 from "effect/encoding/Base64"

const MAX_INLINE_ENTRIES = 8_192
const MAX_INLINE_BYTES = 128 * 1024 * 1024

type InlineCache = {
  readonly entries: Map<string, Uint8Array>
  bytes: number
}

const inlineCaches = new WeakMap<object, InlineCache>()
const followingUnsynced = new WeakMap<object, Set<string>>()
const tipIntakeReady = new WeakMap<object, Set<string>>()
const tipSyncDoneHubs = new WeakMap<object, PubSub.PubSub<string>>()
const backfillHubs = new WeakMap<object, PubSub.PubSub<string>>()

export type LazyContentHint = {
  readonly owner: string
  readonly scope: FleetFactScope
  readonly subject: string
}

type LazyContentFetcher = (
  digests: ReadonlyArray<string>,
  hints?: ReadonlyMap<string, LazyContentHint>,
) => Effect.Effect<ReadonlyMap<string, FleetFactJsonValue>>

const lazyFetchers = new WeakMap<object, Map<string, LazyContentFetcher>>()

export type TaskPull = {
  readonly inserted: boolean
  readonly whole: boolean
}

type OnDemandTaskPull = (taskId: string) => Effect.Effect<TaskPull>

const taskPullers = new WeakMap<object, Map<string, OnDemandTaskPull>>()

const cacheOf = (database: SqliteGatewayDatabaseService): InlineCache => {
  const known = inlineCaches.get(database.db)
  if (known !== undefined) return known
  const made: InlineCache = { entries: new Map(), bytes: 0 }
  inlineCaches.set(database.db, made)
  return made
}

export const rememberInlineContents = (
  database: SqliteGatewayDatabaseService,
  contents: ReadonlyArray<LeadInlineContent> | undefined,
) =>
  Effect.sync(() => {
    if (contents === undefined || contents.length === 0) return
    const cache = cacheOf(database)
    for (const item of contents) {
      if (cache.entries.has(item.address)) continue
      const decoded = Result.getSuccess(Base64.decode(item.bytes))
      if (Option.isNone(decoded)) continue
      const bytes = decoded.value
      while (
        cache.entries.size >= MAX_INLINE_ENTRIES ||
        (cache.entries.size > 0 &&
          cache.bytes + bytes.byteLength > MAX_INLINE_BYTES)
      ) {
        const oldest = cache.entries.keys().next()
        if (oldest.done === true) break
        const removed = cache.entries.get(oldest.value)
        cache.entries.delete(oldest.value)
        if (removed !== undefined) cache.bytes -= removed.byteLength
      }
      cache.entries.set(item.address, bytes)
      cache.bytes += bytes.byteLength
    }
  })

export const takeInlineContent = (
  database: SqliteGatewayDatabaseService,
  address: string,
): Option.Option<Uint8Array> => {
  const cache = inlineCaches.get(database.db)
  if (cache === undefined) return Option.none()
  const held = cache.entries.get(address)
  if (held === undefined) return Option.none()
  cache.entries.delete(address)
  cache.bytes -= held.byteLength
  return Option.some(held)
}

export const tipSyncDoneHub = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const held = tipSyncDoneHubs.get(database.db)
    if (held !== undefined) return held
    const made = yield* PubSub.unbounded<string>()
    const raced = tipSyncDoneHubs.get(database.db)
    if (raced !== undefined) return raced
    tipSyncDoneHubs.set(database.db, made)
    return made
  })

const notifyTipSyncDone = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) =>
  Effect.gen(function* () {
    const hub = tipSyncDoneHubs.get(database.db)
    if (hub !== undefined) yield* PubSub.publish(hub, owner)
  })

export const setConnectionFollowingUnsynced = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  unsynced: boolean,
) =>
  Effect.gen(function* () {
    const set = followingUnsynced.get(database.db) ?? new Set<string>()
    if (unsynced) {
      set.add(owner)
      tipIntakeReady.get(database.db)?.delete(owner)
    } else set.delete(owner)
    followingUnsynced.set(database.db, set)
    if (!unsynced) yield* notifyTipSyncDone(database, owner)
  })

export const isConnectionFollowingUnsynced = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) => Effect.sync(() => followingUnsynced.get(database.db)?.has(owner) === true)

export const setTipIntakeReady = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  ready: boolean,
) =>
  Effect.gen(function* () {
    const set = tipIntakeReady.get(database.db) ?? new Set<string>()
    if (ready) set.add(owner)
    else set.delete(owner)
    tipIntakeReady.set(database.db, set)
    if (ready) yield* notifyTipSyncDone(database, owner)
  })

export const isOwnerSyncingTip = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) =>
  Effect.sync(
    () =>
      followingUnsynced.get(database.db)?.has(owner) === true &&
      tipIntakeReady.get(database.db)?.has(owner) !== true,
  )

export const isAnyOwnerSyncingTip = (database: SqliteGatewayDatabaseService) =>
  Effect.sync(() => {
    const unsynced = followingUnsynced.get(database.db)
    if (unsynced === undefined || unsynced.size === 0) return false
    const ready = tipIntakeReady.get(database.db)
    for (const owner of unsynced) if (ready?.has(owner) !== true) return true
    return false
  })

export const waitUntilTipSyncIdle = (database: SqliteGatewayDatabaseService) =>
  Effect.scoped(
    Effect.gen(function* () {
      const done = yield* PubSub.subscribe(yield* tipSyncDoneHub(database))
      while (yield* isAnyOwnerSyncingTip(database)) yield* PubSub.take(done)
    }),
  )

export const backfillArrivedHub = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const held = backfillHubs.get(database.db)
    if (held !== undefined) return held
    const made = yield* PubSub.unbounded<string>()
    const raced = backfillHubs.get(database.db)
    if (raced !== undefined) return raced
    backfillHubs.set(database.db, made)
    return made
  })

export const notifyBackfillArrived = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) =>
  Effect.gen(function* () {
    const hub = backfillHubs.get(database.db)
    if (hub !== undefined) yield* PubSub.publish(hub, owner)
  })

export const registerLazyContentFetcher = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  fetcher: LazyContentFetcher,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const map =
        lazyFetchers.get(database.db) ?? new Map<string, LazyContentFetcher>()
      map.set(owner, fetcher)
      lazyFetchers.set(database.db, map)
    }),
    () =>
      Effect.sync(() => {
        const map = lazyFetchers.get(database.db)
        if (map?.get(owner) === fetcher) map.delete(owner)
      }),
  )

export const fetchLazyJournalContent = (
  database: SqliteGatewayDatabaseService,
  digests: ReadonlyArray<string>,
  hints?: ReadonlyMap<string, LazyContentHint>,
): Effect.Effect<ReadonlyMap<string, FleetFactJsonValue>> =>
  Effect.gen(function* () {
    const result = new Map<string, FleetFactJsonValue>()
    if (digests.length === 0) return result
    const map = lazyFetchers.get(database.db)
    if (map === undefined || map.size === 0) return result
    let remaining = [...new Set(digests)].filter((digest) =>
      digest.startsWith("sha256:"),
    )
    if (remaining.length === 0) return result
    const emptyContent: ReadonlyMap<string, FleetFactJsonValue> = new Map()
    for (const fetcher of map.values()) {
      if (remaining.length === 0) break
      const fetched = yield* fetcher(remaining, hints).pipe(
        Effect.orElseSucceed(() => emptyContent),
      )
      for (const [digest, value] of fetched) result.set(digest, value)
      remaining = remaining.filter((digest) => !result.has(digest))
    }
    return result
  })

export const registerOnDemandTaskPull = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  pull: OnDemandTaskPull,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const map =
        taskPullers.get(database.db) ?? new Map<string, OnDemandTaskPull>()
      map.set(owner, pull)
      taskPullers.set(database.db, map)
    }),
    () =>
      Effect.sync(() => {
        const map = taskPullers.get(database.db)
        if (map?.get(owner) === pull) map.delete(owner)
      }),
  )

export const pullTaskOnDemand = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  taskId: string,
): Effect.Effect<TaskPull> =>
  Effect.suspend(() => {
    const pull = taskPullers.get(database.db)?.get(owner)
    const unanswered: TaskPull = { inserted: false, whole: false }
    return pull === undefined
      ? Effect.succeed(unanswered)
      : pull(taskId).pipe(Effect.orElseSucceed(() => unanswered))
  })
