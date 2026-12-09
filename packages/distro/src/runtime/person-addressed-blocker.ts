import type { PersonAddressedBlockerState } from "@outer/gate/contracts/person-addressed-interaction"
import {
  AdmittedInteractionAddressingSchema,
  PERSON_ADDRESSED_BLOCKER_SCHEMA_VERSION,
} from "@outer/gate/contracts/person-addressed-interaction"
import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import type { RuntimeInteractionRecord } from "#outer/runtime/interaction-repository"
import { personalInteractionRecordFamily } from "#outer/runtime/personal-attention"
import { requirePersonSpaceStanding } from "#outer/runtime/person-addressed-interaction-authority"
import { spacesStoodIn } from "#outer/spaces/space-standing"

const decodeAdmittedAddressing = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AdmittedInteractionAddressingSchema),
)
const decodeInteractionStatus = Schema.decodeUnknownEffect(
  Schema.Literals(["pending", "resolved", "expired"]),
)

function projectPersonAddressedBlocker(
  interaction: Pick<
    RuntimeInteractionRecord,
    "id" | "taskId" | "rootId" | "kind" | "status" | "addressing"
  >,
): PersonAddressedBlockerState {
  return {
    schemaVersion: PERSON_ADDRESSED_BLOCKER_SCHEMA_VERSION,
    interactionId: interaction.id,
    taskId: interaction.taskId,
    rootId: interaction.rootId,
    recordFamily: personalInteractionRecordFamily(interaction.kind),
    addressees: interaction.addressing.addressees.map(
      (addressee) => addressee.principal,
    ),
    status: interaction.status === "pending" ? "pending" : "cleared",
    admittedAt: interaction.addressing.admittedAt,
  }
}

export function listPersonAddressedBlockers(input: {
  readonly viewer: ContextIdentityOwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const { db } = database
    const spaceIds = [
      ...(yield* spacesStoodIn(database, input.viewer.contextIdentityId)),
    ]
    if (spaceIds.length === 0) return []
    const rows = yield* db
      .select({
        interaction: outerRequestTaskProjection,
        spaceId: taskRows.spaceId,
      })
      .from(outerRequestTaskProjection)
      .innerJoin(
        taskRows,
        eq(taskRows.taskId, outerRequestTaskProjection.taskId),
      )
      .where(
        and(
          eq(outerRequestTaskProjection.status, "pending"),
          isNull(outerRequestTaskProjection.heldByTaskId),
          inArray(taskRows.spaceId, spaceIds),
        ),
      )
      .orderBy(
        asc(outerRequestTaskProjection.createdAt),
        asc(outerRequestTaskProjection.interactionId),
      )
      .all()
    return yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        const addressing = yield* decodeAdmittedAddressing(
          row.interaction.addressingJson,
        )
        const status = yield* decodeInteractionStatus(row.interaction.status)
        yield* requirePersonSpaceStanding({
          space: { spaceId: row.spaceId },
          principal: input.viewer,
        })
        return projectPersonAddressedBlocker({
          id: row.interaction.interactionId,
          taskId: row.interaction.taskId,
          rootId: row.interaction.rootId,
          kind: row.interaction.kind,
          status,
          addressing,
        })
      }),
    )
  })
}
