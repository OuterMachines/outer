import type { outerTaskWebhookSubscriptions } from "#outer/database/webhook-schema"
import { noticeComputerStatusChanged } from "#outer/fleet/computer-status"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, type Types } from "effect"
import type { TaskWebhookStatusSchema } from "@outer/gate/contracts/task-trigger"

export const taskWebhookStatusOf = (
  row: typeof outerTaskWebhookSubscriptions.$inferSelect,
) => {
  const status: Types.Mutable<typeof TaskWebhookStatusSchema.Type> = {
    status: row.status,
  }
  if (row.message !== null) status.message = row.message
  if (row.lastReceivedAt !== null) status.lastReceivedAt = row.lastReceivedAt
  return status
}

export const publishTaskWebhookStatus = (
  row: typeof outerTaskWebhookSubscriptions.$inferSelect,
) =>
  Effect.gen(function* () {
    yield* announceTaskCommit(yield* SqliteGatewayDatabase, row.taskId)
    yield* noticeComputerStatusChanged({ tasks: [row.taskId] })
  })
