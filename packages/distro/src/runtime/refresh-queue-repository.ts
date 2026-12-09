import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Schema } from "effect"
import { outerRuntimeRefreshQueue } from "#outer/database/runtime-refresh-queue-schema"
import { RuntimeRefreshQueueRecordSchema } from "@outer/gate/contracts/runtime-event-payloads"

export type RuntimeRefreshQueueRecord = Schema.Schema.Type<
  typeof RuntimeRefreshQueueRecordSchema
>

export type RuntimeRefreshPlugins = {
  readonly spaceId: string
  readonly pluginIds: ReadonlyArray<string>
}

export type QueuedRuntimeRefresh = RuntimeRefreshQueueRecord & {
  readonly plugins: RuntimeRefreshPlugins | null
}

type OuterRuntimeRefreshQueueRepositoryApi = {
  readonly enqueueRuntimeRefresh: (input: {
    readonly personId: string
    readonly reason: string
    readonly plugins?: RuntimeRefreshPlugins
  }) => Effect.Effect<RuntimeRefreshQueueRecord>
  readonly hasQueuedRuntimeRefresh: (input: {
    readonly personId: string
  }) => Effect.Effect<boolean>
  readonly listPeopleWithQueuedRuntimeRefreshes: () => Effect.Effect<
    ReadonlyArray<string>
  >
  readonly clearQueuedRuntimeRefreshes: (input: {
    readonly personId: string
  }) => Effect.Effect<number>
  readonly claimQueuedRuntimeRefreshes: (input: {
    readonly personId: string
    readonly limit?: number
  }) => Effect.Effect<ReadonlyArray<QueuedRuntimeRefresh>>
}

export class OuterRuntimeRefreshQueueRepository extends EffectContext.Service<
  OuterRuntimeRefreshQueueRepository,
  OuterRuntimeRefreshQueueRepositoryApi
>()("@outer/distro/OuterRuntimeRefreshQueueRepository") {}

const decodeRuntimeRefreshQueueRecord = Schema.decodeUnknownSync(
  RuntimeRefreshQueueRecordSchema,
)

const decodePluginIds = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)

function mergedRuntimeRefreshPlugins(
  first: RuntimeRefreshPlugins | null,
  second: RuntimeRefreshPlugins | null,
): RuntimeRefreshPlugins | null {
  if (first === null || second === null || first.spaceId !== second.spaceId)
    return null
  return {
    spaceId: first.spaceId,
    pluginIds: [
      ...new Set([...first.pluginIds, ...second.pluginIds]),
    ].toSorted(),
  }
}

function pluginsOfRow(
  row: typeof outerRuntimeRefreshQueue.$inferSelect,
): RuntimeRefreshPlugins | null {
  if (row.spaceId === null || row.pluginIdsJson === null) return null
  return { spaceId: row.spaceId, pluginIds: decodePluginIds(row.pluginIdsJson) }
}

function pluginColumns(plugins: RuntimeRefreshPlugins | null) {
  return {
    spaceId: plugins?.spaceId ?? null,
    pluginIdsJson: plugins === null ? null : JSON.stringify(plugins.pluginIds),
  }
}

function currentIso(): string {
  return new Date().toISOString()
}

function normalizeQueueInput(input: {
  readonly personId: string
  readonly reason: string
}) {
  return {
    personId: input.personId,
    reason: input.reason.trim() || "runtime_refresh",
  }
}

function toRuntimeRefreshQueueRecord(
  row: typeof outerRuntimeRefreshQueue.$inferSelect,
): RuntimeRefreshQueueRecord {
  return decodeRuntimeRefreshQueueRecord({
    id: row.id,
    personId: row.personId,
    reason: row.reason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  })
}

export const outerRuntimeRefreshQueueRepositoryLayer = Layer.effect(
  OuterRuntimeRefreshQueueRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db

    return OuterRuntimeRefreshQueueRepository.of({
      enqueueRuntimeRefresh: (input) =>
        Effect.gen(function* () {
          const normalized = normalizeQueueInput(input)
          const now = currentIso()
          const existing = yield* db
            .select()
            .from(outerRuntimeRefreshQueue)
            .where(
              and(
                eq(outerRuntimeRefreshQueue.personId, normalized.personId),
                eq(outerRuntimeRefreshQueue.reason, normalized.reason),
              ),
            )
            .orderBy(outerRuntimeRefreshQueue.createdAt)
            .limit(1)
            .get()
          const plugins = input.plugins ?? null
          if (existing) {
            yield* db
              .update(outerRuntimeRefreshQueue)
              .set({
                updatedAt: now,
                ...pluginColumns(
                  mergedRuntimeRefreshPlugins(pluginsOfRow(existing), plugins),
                ),
              })
              .where(eq(outerRuntimeRefreshQueue.id, existing.id))
              .run()
            return toRuntimeRefreshQueueRecord({
              ...existing,
              updatedAt: now,
            })
          }
          const record = decodeRuntimeRefreshQueueRecord({
            id: `runtime-refresh:${crypto.randomUUID()}`,
            personId: normalized.personId,
            reason: normalized.reason,
            createdAt: now,
            updatedAt: now,
          })
          yield* db
            .insert(outerRuntimeRefreshQueue)
            .values({
              id: record.id,
              personId: record.personId,
              reason: record.reason,
              ...pluginColumns(plugins),
              createdAt: record.createdAt,
              updatedAt: record.updatedAt,
            })
            .run()
          return record
        }).pipe(Effect.orDie),
      hasQueuedRuntimeRefresh: (input) =>
        db
          .select({ id: outerRuntimeRefreshQueue.id })
          .from(outerRuntimeRefreshQueue)
          .where(eq(outerRuntimeRefreshQueue.personId, input.personId))
          .limit(1)
          .get()
          .pipe(
            Effect.map((queued) => queued !== undefined),
            Effect.orDie,
          ),
      listPeopleWithQueuedRuntimeRefreshes: () =>
        db
          .selectDistinct({ personId: outerRuntimeRefreshQueue.personId })
          .from(outerRuntimeRefreshQueue)
          .all()
          .pipe(
            Effect.map((rows) => rows.map((row) => row.personId)),
            Effect.orDie,
          ),
      clearQueuedRuntimeRefreshes: (input) =>
        Effect.gen(function* () {
          const personId = input.personId
          const deleted = yield* db
            .delete(outerRuntimeRefreshQueue)
            .where(eq(outerRuntimeRefreshQueue.personId, personId))
            .returning({ id: outerRuntimeRefreshQueue.id })
          return deleted.length
        }).pipe(Effect.orDie),
      claimQueuedRuntimeRefreshes: (input) =>
        Effect.gen(function* () {
          const personId = input.personId
          const limit = input.limit ?? 100
          const rows = yield* db
            .select()
            .from(outerRuntimeRefreshQueue)
            .where(eq(outerRuntimeRefreshQueue.personId, personId))
            .orderBy(outerRuntimeRefreshQueue.createdAt)
            .all()
          const selected = new Map<string, QueuedRuntimeRefresh>()
          const claimedIds = new Set<string>()
          for (const row of rows) {
            const claimed = selected.get(row.reason)
            if (claimed === undefined && selected.size >= limit) continue
            selected.set(
              row.reason,
              claimed === undefined
                ? {
                    ...toRuntimeRefreshQueueRecord(row),
                    plugins: pluginsOfRow(row),
                  }
                : {
                    ...claimed,
                    plugins: mergedRuntimeRefreshPlugins(
                      claimed.plugins,
                      pluginsOfRow(row),
                    ),
                  },
            )
            claimedIds.add(row.id)
          }
          for (const id of claimedIds) {
            yield* db
              .delete(outerRuntimeRefreshQueue)
              .where(eq(outerRuntimeRefreshQueue.id, id))
              .run()
          }
          return [...selected.values()]
        }).pipe(Effect.orDie),
    })
  }),
)
