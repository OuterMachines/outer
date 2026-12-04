import {
  RetentionInventoryCountsSchema,
  RetentionParticipantReceiptSchema,
  type RetentionScope,
} from "@outer/gate/contracts/retention"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type RetentionParticipant,
  RetentionParticipantError,
} from "@outer/services/retention"
import { and, eq } from "drizzle-orm"
import { Clock, Effect, Schema } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { forgetJoinedPlacesOf } from "#outer/joined-places/service"

const descriptor = {
  participantId: "core.joined-places",
  participantVersion: "1",
  namespaces: ["outer_place_join_tokens", "outer_joined_places"],
  retentionClasses: ["authority"],
  storageKinds: ["database"],
} as const

const nothingCounted = Schema.decodeUnknownSync(RetentionInventoryCountsSchema)(
  {
    taskTrees: 0,
    taskItems: 0,
    artifacts: 0,
    artifactObjects: 0,
    telemetryRows: 0,
  },
)

const decodeReceipt = Schema.decodeUnknownSync(
  RetentionParticipantReceiptSchema,
)

const failed = (operation: "inventory" | "erase") => (cause: unknown) =>
  new RetentionParticipantError({
    participantId: descriptor.participantId,
    operation,
    code: "joined_places_unavailable",
    message: `The Space's join tokens and joined places could not be ${operation === "erase" ? "removed" : "counted"}: ${String(cause)}`,
    retryable: true,
  })

export const joinedPlacesRetentionParticipant = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const spacesOf = (scope: RetentionScope) =>
    scope.kind === "space"
      ? Effect.succeed({ spaceIds: [scope.spaceId], personId: undefined })
      : scope.kind === "user"
        ? database.db
            .select({ id: outerUserSpaces.id })
            .from(outerUserSpaces)
            .where(
              and(
                eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
                eq(outerUserSpaces.ownerPrincipalId, scope.personId),
              ),
            )
            .all()
            .pipe(
              Effect.map((rows) => ({
                spaceIds: rows.map((row) => row.id),
                personId: scope.personId,
              })),
            )
        : Effect.succeed(undefined)
  const participant: RetentionParticipant = {
    descriptor,
    inventory: () =>
      Effect.succeed({
        participant: descriptor,
        counts: nothingCounted,
        storage: { bytes: 0, accuracy: "exact" as const },
        blockers: [],
      }),
    erase: (request) =>
      Effect.gen(function* () {
        const owned = yield* spacesOf(request.scope)
        if (
          owned !== undefined &&
          (request.dataClass === "space_delete" ||
            request.dataClass === "user_delete")
        )
          yield* forgetJoinedPlacesOf({
            spaceIds: owned.spaceIds,
            personId: owned.personId,
            reason:
              request.scope.kind === "space"
                ? "its Space was deleted"
                : "the person it belonged to was removed",
          }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
        return decodeReceipt({
          participantId: descriptor.participantId,
          idempotencyKey: request.idempotencyKey,
          completedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          deletedCounts: nothingCounted,
          deletedStorage: { bytes: 0, accuracy: "exact" },
        })
      }).pipe(Effect.mapError(failed("erase"))),
  }
  return participant
})
