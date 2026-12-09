import type {
  TurnFrom,
  TurnFromTaskRelation,
  TurnSender,
} from "@outer/gate/contracts/turn-from"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq, sql } from "drizzle-orm"
import { Data, Effect } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"

export class TurnSenderUnreadable extends Data.TaggedError(
  "TurnSenderUnreadable",
)<{
  readonly taskId: string
  readonly message: string
  readonly cause: unknown
}> {}

export type ReceivingTask = {
  readonly taskId: string
  readonly spaceId: string
  readonly parentTaskId: string | undefined
  readonly returnToTaskId: string | undefined
}

function sendingTask(database: SqliteGatewayDatabaseService, taskId: string) {
  return database.db
    .select({
      spaceId: taskRows.spaceId,
      parentId: taskRows.parentId,
      title: taskRows.title,
      returnTo: sql<
        string | null
      >`json_extract(${taskRows.definitionJson}, '$.returnTo.taskId')`,
    })
    .from(taskRows)
    .where(eq(taskRows.taskId, taskId))
    .get()
}

function relationOf(input: {
  readonly senderTaskId: string
  readonly receiving: ReceivingTask
  readonly sender:
    | { readonly parentId: string | null; readonly returnTo: string | null }
    | undefined
}): TurnFromTaskRelation {
  const { receiving, sender } = input
  if (
    input.senderTaskId === receiving.parentTaskId ||
    input.senderTaskId === receiving.returnToTaskId
  )
    return "parent"
  if (
    sender !== undefined &&
    (sender.parentId === receiving.taskId ||
      sender.returnTo === receiving.taskId)
  )
    return "child"
  return "other"
}

export function stampTurnFrom(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly receiving: ReceivingTask
  readonly sender: TurnSender
}): Effect.Effect<TurnFrom, TurnSenderUnreadable> {
  const sender = input.sender
  if (sender.kind !== "task") return Effect.succeed(sender)
  return Effect.gen(function* () {
    const row = yield* sendingTask(input.database, sender.taskId).pipe(
      Effect.mapError(
        (cause) =>
          new TurnSenderUnreadable({
            taskId: sender.taskId,
            message: `Task ${sender.taskId}, which sent the turn, could not be read.`,
            cause,
          }),
      ),
    )
    const from: TurnFrom = {
      kind: "task",
      taskId: sender.taskId,
      relation: relationOf({
        senderTaskId: sender.taskId,
        receiving: input.receiving,
        sender: row,
      }),
      spaceId: row?.spaceId ?? sender.spaceId ?? input.receiving.spaceId,
    }
    const title = row?.title?.trim()
    return title === undefined || title.length === 0 ? from : { ...from, title }
  })
}
