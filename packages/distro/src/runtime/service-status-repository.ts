import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  GatewayJsonObjectSchema,
  type GatewayJsonObject,
} from "@outer/gate/contracts/common"
import { and, eq } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Schema } from "effect"
import {
  type RuntimeServiceStatusRecord,
  RuntimeServiceStatusRecordSchema,
} from "../gateway/http/types.js"
import { outerServiceRuntimeStatuses } from "#outer/database/runtime-service-local-schema"

const decodeServiceStatus = Schema.decodeUnknownSync(
  RuntimeServiceStatusRecordSchema,
)
const decodeServiceStatusNoticeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(GatewayJsonObjectSchema),
)

type OuterServiceStatusRepositoryApi = {
  readonly listServiceRuntimeStatusesForSpace: (input: {
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<ReadonlyArray<RuntimeServiceStatusRecord>>
  readonly upsertServiceRuntimeStatus: (
    status: RuntimeServiceStatusRecord,
  ) => Effect.Effect<RuntimeServiceStatusRecord>
  readonly deleteServiceRuntimeStatusesForUser: (
    personId: string,
  ) => Effect.Effect<ReadonlyArray<RuntimeServiceStatusRecord>>
}

export class OuterServiceStatusRepository extends EffectContext.Service<
  OuterServiceStatusRepository,
  OuterServiceStatusRepositoryApi
>()("@outer/distro/OuterServiceStatusRepository") {}

function parseJsonRecord(value: string | null): GatewayJsonObject {
  if (!value) return {}
  return decodeServiceStatusNoticeJson(value)
}

function toServiceStatus(
  row: typeof outerServiceRuntimeStatuses.$inferSelect,
): RuntimeServiceStatusRecord {
  const optional: Pick<
    RuntimeServiceStatusRecord,
    "error" | "lastTriggeredAt" | "notice"
  > = {}
  if (row.error) Object.assign(optional, { error: row.error })
  if (row.lastTriggeredAt)
    Object.assign(optional, { lastTriggeredAt: row.lastTriggeredAt })
  if (row.noticeJson)
    Object.assign(optional, { notice: parseJsonRecord(row.noticeJson) })
  return decodeServiceStatus({
    personId: row.personId,
    serviceId: row.serviceId,
    spaceId: row.spaceId,
    key: row.statusKey,
    label: row.label,
    state: row.state,
    updatedAt: row.updatedAt,
    ...optional,
  })
}

export const outerServiceStatusRepositoryLayer = Layer.effect(
  OuterServiceStatusRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    return OuterServiceStatusRepository.of({
      listServiceRuntimeStatusesForSpace: (input) =>
        Effect.gen(function* () {
          const rows = yield* db
            .select()
            .from(outerServiceRuntimeStatuses)
            .where(
              and(
                eq(outerServiceRuntimeStatuses.personId, input.personId),
                eq(outerServiceRuntimeStatuses.spaceId, input.spaceId),
              ),
            )
            .all()
          return rows
            .map(toServiceStatus)
            .sort(
              (left, right) =>
                left.serviceId.localeCompare(right.serviceId) ||
                left.key.localeCompare(right.key),
            )
        }).pipe(Effect.orDie),
      upsertServiceRuntimeStatus: (status) =>
        Effect.gen(function* () {
          const record = decodeServiceStatus({
            ...status,
            personId: status.personId,
          })
          yield* db
            .insert(outerServiceRuntimeStatuses)
            .values({
              personId: record.personId,
              spaceId: record.spaceId,
              serviceId: record.serviceId,
              statusKey: record.key,
              label: record.label,
              state: record.state,
              error: record.error ?? null,
              lastTriggeredAt: record.lastTriggeredAt ?? null,
              noticeJson: record.notice ? JSON.stringify(record.notice) : null,
              updatedAt: record.updatedAt,
            })
            .onConflictDoUpdate({
              target: [
                outerServiceRuntimeStatuses.personId,
                outerServiceRuntimeStatuses.spaceId,
                outerServiceRuntimeStatuses.serviceId,
                outerServiceRuntimeStatuses.statusKey,
              ],
              set: {
                label: record.label,
                state: record.state,
                error: record.error ?? null,
                lastTriggeredAt: record.lastTriggeredAt ?? null,
                noticeJson: record.notice
                  ? JSON.stringify(record.notice)
                  : null,
                updatedAt: record.updatedAt,
              },
            })
            .run()
          return record
        }).pipe(Effect.orDie),
      deleteServiceRuntimeStatusesForUser: (personId) =>
        Effect.gen(function* () {
          const normalizedPersonId = personId
          const existingRows = yield* db
            .select()
            .from(outerServiceRuntimeStatuses)
            .where(eq(outerServiceRuntimeStatuses.personId, normalizedPersonId))
            .all()
          const existing = existingRows.map(toServiceStatus)
          yield* db
            .delete(outerServiceRuntimeStatuses)
            .where(eq(outerServiceRuntimeStatuses.personId, normalizedPersonId))
            .run()
          return existing
        }).pipe(Effect.orDie),
    })
  }),
)
