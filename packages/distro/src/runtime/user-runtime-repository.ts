import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Schema } from "effect"
import {
  type RuntimeUserRuntimeRecord,
  RuntimeUserRuntimeRecordSchema,
} from "../gateway/http/types.js"
import { outerUserRuntimes } from "#outer/database/runtime-service-local-schema"

type OuterUserRuntimeRepositoryApi = {
  readonly listUserRuntimes: () => Effect.Effect<
    ReadonlyArray<RuntimeUserRuntimeRecord>
  >
  readonly getUserRuntime: (
    personId: string,
  ) => Effect.Effect<RuntimeUserRuntimeRecord | null>
  readonly upsertUserRuntime: (
    runtime: RuntimeUserRuntimeRecord,
  ) => Effect.Effect<RuntimeUserRuntimeRecord>
  readonly deleteUserRuntime: (personId: string) => Effect.Effect<boolean>
}

export class OuterUserRuntimeRepository extends EffectContext.Service<
  OuterUserRuntimeRepository,
  OuterUserRuntimeRepositoryApi
>()("@outer/distro/OuterUserRuntimeRepository") {}

const decodeUserRuntime = Schema.decodeUnknownSync(
  RuntimeUserRuntimeRecordSchema,
)

function toUserRuntimeRecord(
  row: typeof outerUserRuntimes.$inferSelect,
): RuntimeUserRuntimeRecord {
  return decodeUserRuntime({
    personId: row.personId,
    runtimeInstanceId: row.runtimeInstanceId,
    ready: row.ready === 1,
    lifecycleState: row.lifecycleState,
    startedAt: row.startedAt,
    stoppedAt: row.stoppedAt,
    heartbeatAt: row.heartbeatAt,
    updatedAt: row.updatedAt,
    refreshReason: row.refreshReason,
    stopReason: row.stopReason,
    socketConnectionId: row.socketConnectionId,
    socketClientKind: row.socketClientKind,
    socketConnectedAt: row.socketConnectedAt,
    socketDisconnectedAt: row.socketDisconnectedAt,
    restartCount: row.restartCount,
    restartAfterAt: row.restartAfterAt,
    crashTimestampsJson: row.crashTimestampsJson,
    lastError: row.lastError,
  })
}

export const outerUserRuntimeRepositoryLayer = Layer.effect(
  OuterUserRuntimeRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    return OuterUserRuntimeRepository.of({
      listUserRuntimes: () =>
        Effect.gen(function* () {
          const rows = yield* db.select().from(outerUserRuntimes).all()
          return rows
            .map(toUserRuntimeRecord)
            .sort((left, right) => left.personId.localeCompare(right.personId))
        }).pipe(Effect.orDie),
      getUserRuntime: (personId) =>
        Effect.gen(function* () {
          const normalizedPersonId = personId
          const row = yield* db
            .select()
            .from(outerUserRuntimes)
            .where(eq(outerUserRuntimes.personId, normalizedPersonId))
            .limit(1)
            .get()
          return row ? toUserRuntimeRecord(row) : null
        }).pipe(Effect.orDie),
      upsertUserRuntime: (runtime) =>
        Effect.gen(function* () {
          const normalizedRuntime = decodeUserRuntime({
            ...runtime,
            personId: runtime.personId,
          })
          yield* db
            .insert(outerUserRuntimes)
            .values({
              personId: normalizedRuntime.personId,
              runtimeInstanceId: normalizedRuntime.runtimeInstanceId,
              ready: normalizedRuntime.ready ? 1 : 0,
              lifecycleState: normalizedRuntime.lifecycleState,
              startedAt: normalizedRuntime.startedAt,
              stoppedAt: normalizedRuntime.stoppedAt,
              heartbeatAt: normalizedRuntime.heartbeatAt,
              updatedAt: normalizedRuntime.updatedAt,
              refreshReason: normalizedRuntime.refreshReason,
              stopReason: normalizedRuntime.stopReason,
              socketConnectionId: normalizedRuntime.socketConnectionId ?? null,
              socketClientKind: normalizedRuntime.socketClientKind ?? null,
              socketConnectedAt: normalizedRuntime.socketConnectedAt ?? null,
              socketDisconnectedAt:
                normalizedRuntime.socketDisconnectedAt ?? null,
              restartCount: normalizedRuntime.restartCount,
              restartAfterAt: normalizedRuntime.restartAfterAt ?? null,
              crashTimestampsJson:
                normalizedRuntime.crashTimestampsJson ?? "[]",
              lastError: normalizedRuntime.lastError,
            })
            .onConflictDoUpdate({
              target: outerUserRuntimes.personId,
              set: {
                runtimeInstanceId: normalizedRuntime.runtimeInstanceId,
                ready: normalizedRuntime.ready ? 1 : 0,
                lifecycleState: normalizedRuntime.lifecycleState,
                startedAt: normalizedRuntime.startedAt,
                stoppedAt: normalizedRuntime.stoppedAt,
                heartbeatAt: normalizedRuntime.heartbeatAt,
                updatedAt: normalizedRuntime.updatedAt,
                refreshReason: normalizedRuntime.refreshReason,
                stopReason: normalizedRuntime.stopReason,
                socketConnectionId:
                  normalizedRuntime.socketConnectionId ?? null,
                socketClientKind: normalizedRuntime.socketClientKind ?? null,
                socketConnectedAt: normalizedRuntime.socketConnectedAt ?? null,
                socketDisconnectedAt:
                  normalizedRuntime.socketDisconnectedAt ?? null,
                restartCount: normalizedRuntime.restartCount,
                restartAfterAt: normalizedRuntime.restartAfterAt ?? null,
                crashTimestampsJson:
                  normalizedRuntime.crashTimestampsJson ?? "[]",
                lastError: normalizedRuntime.lastError,
              },
            })
            .run()
          return normalizedRuntime
        }).pipe(Effect.orDie),
      deleteUserRuntime: (personId) =>
        Effect.gen(function* () {
          const normalizedPersonId = personId
          const deleted = yield* db
            .delete(outerUserRuntimes)
            .where(eq(outerUserRuntimes.personId, normalizedPersonId))
            .returning({ personId: outerUserRuntimes.personId })
          return deleted.length > 0
        }).pipe(Effect.orDie),
    })
  }),
)
