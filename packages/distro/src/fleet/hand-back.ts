import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Clock, Effect, Option, PubSub } from "effect"
import { openFleetChanges } from "#outer/fleet/fleet-changes"

const HAND_BACK_FRESH_MILLIS = 30_000

type HandBackNow = (taskId: string) => Effect.Effect<void>

type HandBacks = {
  goingBack: ReadonlyMap<string, string>
  readonly wanted: Set<string>
  readonly handing: Set<string>
  recordedAt: number
  now: HandBackNow | undefined
}

const registries = new WeakMap<object, HandBacks>()

const registryOf = (database: SqliteGatewayDatabaseService) => {
  const existing = registries.get(database.db)
  if (existing !== undefined) return existing
  const created: HandBacks = {
    goingBack: new Map(),
    wanted: new Set(),
    handing: new Set(),
    recordedAt: 0,
    now: undefined,
  }
  registries.set(database.db, created)
  return created
}

export const registerHandBackNow = (
  database: SqliteGatewayDatabaseService,
  now: HandBackNow,
) =>
  Effect.sync(() => {
    registryOf(database).now = now
  })

export const recordHandBacks = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly goingBack: ReadonlyMap<string, string>
    readonly handed: ReadonlySet<string>
    readonly at: number
  },
) =>
  Effect.sync(() => {
    const registry = registryOf(database)
    registry.goingBack = new Map(input.goingBack)
    registry.recordedAt = input.at
    for (const taskId of registry.wanted)
      if (input.handed.has(taskId) || !input.goingBack.has(taskId))
        registry.wanted.delete(taskId)
  })

export const wantedHandBacks = (database: SqliteGatewayDatabaseService) =>
  Effect.sync((): ReadonlySet<string> => new Set(registryOf(database).wanted))

export const handBackOf = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      const registry = registryOf(database)
      return now - registry.recordedAt > HAND_BACK_FRESH_MILLIS
        ? Option.none<string>()
        : Option.fromUndefinedOr(registry.goingBack.get(taskId))
    }),
  )

export const wantHandBack = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
) =>
  Effect.gen(function* () {
    const registry = registryOf(database)
    registry.wanted.add(taskId)
    const now = registry.now
    if (now !== undefined && !registry.handing.has(taskId)) {
      registry.handing.add(taskId)
      yield* now(taskId).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            registry.handing.delete(taskId)
          }),
        ),
        Effect.forkDetach,
      )
    }
    yield* PubSub.publish(yield* openFleetChanges(database), "local")
  })
