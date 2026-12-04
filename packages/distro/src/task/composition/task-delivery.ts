import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import {
  TASK_DELIVERY_KEY,
  type TaskDelivery,
  TaskDeliverySchema,
} from "@outer/gate/contracts/message-send"
import {
  type StoredTask,
  taskWithAttempts,
} from "#outer/task/persistence/task-attempts"
import { type TaskRecord } from "@outer/gate/contracts/task"
import type { TurnFrom } from "@outer/gate/contracts/turn-from"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Option, Schema, type Types } from "effect"
import { outerIngressArrivals } from "#outer/database/ingress-arrival-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { startedFromTaskIdOf } from "#outer/task/core/started-from"

type ChannelFrom = Extract<TurnFrom, { readonly kind: "channel" }>

export function channelSender(input: {
  readonly delivery: TaskDelivery
  readonly personId?: string | undefined
}): ChannelFrom {
  const { delivery, personId } = input
  const from: Types.Mutable<ChannelFrom> = {
    kind: "channel",
    channel: delivery.channel,
    thread: delivery.thread,
  }
  if (delivery.sender !== undefined) {
    const sender: Types.Mutable<NonNullable<ChannelFrom["sender"]>> = {
      id: delivery.sender.id,
    }
    if (delivery.sender.name !== undefined) sender.name = delivery.sender.name
    if (personId !== undefined) sender.personId = personId
    from.sender = sender
  }
  if (delivery.chat !== undefined) from.chat = delivery.chat
  if (delivery.messageId !== undefined) from.messageId = delivery.messageId
  return from
}

export function taskDeliveryOf(task: Pick<TaskRecord, "origin">) {
  return Schema.decodeUnknownOption(TaskDeliverySchema)(
    task.origin.metadata?.[TASK_DELIVERY_KEY],
  )
}

type DeliveryCarrier = {
  readonly delivery: TaskDelivery
  readonly carrier: StoredTask
}

export function originDelivery<E>(input: {
  readonly task: StoredTask
  readonly taskQueries: {
    readonly getTask: (
      taskId: string,
    ) => Effect.Effect<Option.Option<StoredTask>, E>
  }
}) {
  return Effect.gen(function* () {
    const visited = new Set<string>()
    let current: StoredTask = input.task
    while (!visited.has(current.taskId)) {
      visited.add(current.taskId)
      const delivery = taskDeliveryOf(current)
      if (Option.isSome(delivery))
        return Option.some({ delivery: delivery.value, carrier: current })
      const startedFrom = startedFromTaskIdOf(current)
      const nextId =
        startedFrom ??
        (current.rootRef.taskId === current.taskId
          ? undefined
          : current.returnTo?.taskId)
      if (nextId === undefined) return Option.none<DeliveryCarrier>()
      const next = yield* input.taskQueries.getTask(nextId)
      if (
        Option.isNone(next) ||
        (startedFrom === undefined &&
          next.value.rootRef.taskId !== current.rootRef.taskId)
      )
        return Option.none<DeliveryCarrier>()
      current = next.value
    }
    return Option.none<DeliveryCarrier>()
  })
}

export function storedTask(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return Effect.gen(function* () {
    const row = yield* database.db
      .select()
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
    if (row === undefined) return Option.none<TaskRecord>()
    return Option.some(
      yield* taskWithAttempts({
        database,
        task: yield* storedTaskOfRow(database, row),
      }),
    )
  })
}

export function answersDeliveryHeldElsewhere(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly channel: string
  readonly thread: string
}) {
  return Effect.gen(function* () {
    const getTask = (taskId: string) => storedTask(input.database, taskId)
    const task = yield* getTask(input.taskId)
    if (Option.isNone(task)) return false
    const origin = yield* originDelivery({
      task: task.value,
      taskQueries: { getTask },
    })
    if (
      Option.isNone(origin) ||
      origin.value.delivery.channel !== input.channel ||
      origin.value.delivery.thread !== input.thread
    )
      return false
    const arrival = yield* input.database.db
      .select({ arrivalId: outerIngressArrivals.arrivalId })
      .from(outerIngressArrivals)
      .where(
        eq(outerIngressArrivals.arrivalId, origin.value.delivery.arrivalId),
      )
      .get()
    return arrival === undefined
  })
}
