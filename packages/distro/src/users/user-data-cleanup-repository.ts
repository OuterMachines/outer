import { outerUserSetupState } from "#outer/database/user-setup-schema"
import { outerRuntimeRefreshQueue } from "#outer/database/runtime-refresh-queue-schema"
import {
  outerServiceRuntimeStatuses,
  outerRuntimeChannels,
} from "#outer/database/runtime-service-local-schema"
import { outerRuntimeProviderAvailability } from "#outer/database/space-ownership-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { isRootRow } from "#outer/roots/root-space"
import { outerWorkspaceAccessGrants } from "#outer/database/workspace-schema"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Option, Schema } from "effect"
import {
  outerAppConnections,
  outerAppEventTypes,
  outerAppPairRequests,
} from "#outer/database/identity-auth-schema"
import { outerRequestTaskProjection } from "#outer/database/interaction-schema"
import {
  outerRuntimeEventReceipts,
  outerRuntimeEvents,
} from "#outer/database/runtime-event-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import * as Crypto from "@outer/utils/crypto"

const OuterUserDataCleanupResultSchema = Schema.Struct({
  personId: Schema.String,
  deletedRows: Schema.Number,
})
type OuterUserDataCleanupResult = Schema.Schema.Type<
  typeof OuterUserDataCleanupResultSchema
>

type OuterUserDataCleanupRepositoryApi = {
  readonly deleteUserOwnedData: (
    personId: string,
  ) => Effect.Effect<OuterUserDataCleanupResult, never, Crypto.Crypto>
}

export class OuterUserDataCleanupRepository extends EffectContext.Service<
  OuterUserDataCleanupRepository,
  OuterUserDataCleanupRepositoryApi
>()("@outer/distro/OuterUserDataCleanupRepository") {}

const decodeCleanupResult = Schema.decodeUnknownSync(
  OuterUserDataCleanupResultSchema,
)
const CleanupOwnedRecordSchema = Schema.Struct({
  personId: Schema.optional(Schema.String),
})
const decodeCleanupOwnedRecordOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(CleanupOwnedRecordSchema),
)

function jsonRecordBelongsToUser(value: string, personId: string): boolean {
  const parsed = decodeCleanupOwnedRecordOption(value)
  if (Option.isNone(parsed)) return false
  const parsedPersonId = parsed.value.personId
  return typeof parsedPersonId === "string" && parsedPersonId === personId
}

function deleteByIds<TId extends string, Row, Error>(input: {
  readonly ids: ReadonlyArray<TId>
  readonly delete: (
    ids: ReadonlyArray<TId>,
  ) => Effect.Effect<ReadonlyArray<Row>, Error>
}): Effect.Effect<number, Error> {
  if (input.ids.length === 0) return Effect.succeed(0)
  return input.delete(input.ids).pipe(Effect.map((rows) => rows.length))
}

/** Canonical interaction slice of the all-user-data cleanup transaction. */
function deleteUserRuntimeInteractionRows(input: {
  readonly db: SqliteGatewayDatabaseService["db"]
  readonly personId: string
}) {
  const personId = input.personId
  return input.db
    .delete(outerRequestTaskProjection)
    .where(eq(outerRequestTaskProjection.personId, personId))
    .returning({ id: outerRequestTaskProjection.interactionId })
    .pipe(Effect.map((rows) => rows.length))
}

export const outerUserDataCleanupRepositoryLayer = Layer.effect(
  OuterUserDataCleanupRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db

    return OuterUserDataCleanupRepository.of({
      deleteUserOwnedData: (rawPersonId) =>
        Effect.gen(function* () {
          const personId = rawPersonId
          const deletedRows = yield* withSqliteTransaction(
            Effect.gen(function* () {
              let deletedRows = 0

              const rootIds = (yield* db
                .select({ rootId: taskRows.rootId })
                .from(taskRows)
                .where(and(isRootRow, eq(taskRows.personId, personId)))
                .all()).map((row) => row.rootId)
              if (rootIds.length > 0)
                return yield* Effect.die(
                  new Error(
                    "User cleanup requires completed root Task graph retention.",
                  ),
                )
              const appEventTypeIds = (yield* db
                .select({
                  id: outerAppEventTypes.id,
                  eventTypeJson: outerAppEventTypes.eventTypeJson,
                })
                .from(outerAppEventTypes)
                .all())
                .filter((row) =>
                  jsonRecordBelongsToUser(row.eventTypeJson, personId),
                )
                .map((row) => row.id)

              deletedRows += (yield* db
                .delete(outerWorkspaceAccessGrants)
                .where(eq(outerWorkspaceAccessGrants.personId, personId))
                .returning({ id: outerWorkspaceAccessGrants.id })).length
              deletedRows += yield* deleteByIds({
                ids: appEventTypeIds,
                delete: (ids) =>
                  db
                    .delete(outerAppEventTypes)
                    .where(inArray(outerAppEventTypes.id, ids))
                    .returning({ id: outerAppEventTypes.id }),
              })

              deletedRows += (yield* db
                .delete(outerAppConnections)
                .where(eq(outerAppConnections.personId, personId))
                .returning({ id: outerAppConnections.id })).length
              deletedRows += (yield* db
                .delete(outerAppPairRequests)
                .where(eq(outerAppPairRequests.personId, personId))
                .returning({ id: outerAppPairRequests.id })).length
              deletedRows += (yield* db
                .delete(outerUserSetupState)
                .where(eq(outerUserSetupState.personId, personId))
                .returning({ personId: outerUserSetupState.personId })).length
              deletedRows += (yield* db
                .delete(outerServiceRuntimeStatuses)
                .where(eq(outerServiceRuntimeStatuses.personId, personId))
                .returning({ personId: outerServiceRuntimeStatuses.personId }))
                .length
              deletedRows += (yield* db
                .delete(outerRuntimeChannels)
                .where(eq(outerRuntimeChannels.personId, personId))
                .returning({ personId: outerRuntimeChannels.personId })).length
              deletedRows += (yield* db
                .delete(outerRuntimeEvents)
                .where(eq(outerRuntimeEvents.personId, personId))
                .returning({ eventId: outerRuntimeEvents.eventId })).length
              deletedRows += (yield* db
                .delete(outerRuntimeEventReceipts)
                .where(eq(outerRuntimeEventReceipts.personId, personId))
                .returning({ eventId: outerRuntimeEventReceipts.eventId }))
                .length
              deletedRows += yield* deleteUserRuntimeInteractionRows({
                db,
                personId,
              })
              deletedRows += (yield* db
                .delete(outerRuntimeProviderAvailability)
                .where(eq(outerRuntimeProviderAvailability.personId, personId))
                .returning({
                  cacheKey: outerRuntimeProviderAvailability.cacheKey,
                })).length
              deletedRows += (yield* db
                .delete(outerRuntimeRefreshQueue)
                .where(eq(outerRuntimeRefreshQueue.personId, personId))
                .returning({ id: outerRuntimeRefreshQueue.id })).length
              return deletedRows
            }),
            sqlite,
          )
          return decodeCleanupResult({ personId, deletedRows })
        }).pipe(Effect.orDie),
    })
  }),
)
