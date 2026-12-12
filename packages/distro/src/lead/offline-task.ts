import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  leadComputerStatusKey,
  leadTaskHolderKey,
} from "@outer/gate/contracts/lead"
import { LeadComputerStatusValueSchema } from "@outer/gate/contracts/lead-computer-status"
import { and, desc, eq, isNull } from "drizzle-orm"
import { Context, Effect, Option, Schema } from "effect"
import { outerTaskContinuity } from "#outer/database/joined-place-schema"
import { outerLeadObjects, outerLeadTerms } from "#outer/lead/lead-schema"
import { outerRecords } from "#outer/lead/records-schema"
import { taskBirthStamp } from "#outer/lead/task-birth"

export const OfflineTaskOwner = Context.Reference<string | undefined>(
  "@outer/distro/OfflineTaskOwner",
  { defaultValue: () => undefined },
)

const decodeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadComputerStatusValueSchema),
)

export const supportsOfflineTasks = (
  database: SqliteGatewayDatabaseService,
  owner: string,
) =>
  Effect.gen(function* () {
    const term = yield* database.db
      .select({ lead: outerLeadTerms.lead })
      .from(outerLeadTerms)
      .where(eq(outerLeadTerms.owner, owner))
      .orderBy(desc(outerLeadTerms.term))
      .limit(1)
      .get()
    if (!term) return false
    const status = yield* database.db
      .select({ value: outerLeadObjects.valueJson })
      .from(outerLeadObjects)
      .where(
        and(
          eq(outerLeadObjects.owner, owner),
          eq(outerLeadObjects.key, leadComputerStatusKey(term.lead)),
        ),
      )
      .get()
    return (
      status !== undefined &&
      Option.exists(
        decodeStatus(status.value),
        (value) => value.offlineProtocol === 1,
      )
    )
  }).pipe(Effect.orElseSucceed(() => false))

export const activeOfflineBirth = (
  database: SqliteGatewayDatabaseService,
  owner: string,
  taskId: string,
  computer: string,
  state: "pending" | "confirmed" = "pending",
) =>
  Effect.gen(function* () {
    const stamp = taskBirthStamp(taskId, computer)
    const held = yield* database.db
      .select({ spaceId: outerTaskContinuity.spaceId })
      .from(outerTaskContinuity)
      .innerJoin(
        outerRecords,
        and(
          eq(outerRecords.owner, outerTaskContinuity.ownerId),
          eq(outerRecords.recordRef, outerTaskContinuity.taskId),
          eq(outerRecords.stream, "task"),
          eq(outerRecords.authorComputerId, computer),
          eq(outerRecords.claim, stamp),
          eq(outerRecords.state, state),
          eq(outerRecords.recordFamily, "conversation"),
          eq(outerRecords.recordSchemaVersion, "task.admitted.v1"),
        ),
      )
      .leftJoin(
        outerLeadObjects,
        and(
          eq(outerLeadObjects.owner, outerTaskContinuity.ownerId),
          eq(outerLeadObjects.key, leadTaskHolderKey(taskId)),
        ),
      )
      .where(
        and(
          eq(outerTaskContinuity.ownerId, owner),
          eq(outerTaskContinuity.taskId, taskId),
          eq(outerTaskContinuity.localBirth, stamp),
          isNull(outerLeadObjects.version),
        ),
      )
      .limit(1)
      .get()
    return held === undefined ? undefined : { spaceId: held.spaceId, stamp }
  })
