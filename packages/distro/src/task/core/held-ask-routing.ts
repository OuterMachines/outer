import {
  type Question,
  questionAskOfPayload,
  questionOfPayload,
} from "@outer/gate/contracts/question"
import type { TaskView } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, isNotNull, isNull } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { askingTaskName } from "#outer/task/core/card-wake"
import { type HeldBy, heldByOf } from "#outer/task/core/held-asks"
import {
  heldTurnDueAt,
  heldTurnOutcome,
} from "#outer/task/core/held-turn-outcome"
import {
  type QuestionMessage,
  questionTakerAbove,
  questionTurnText,
  takesQuestionTurn,
} from "#outer/task/core/question-rise"

export type HeldAskRoutingPorts<E, R> = {
  readonly taskOf: (taskId: string) => Effect.Effect<TaskView | undefined, E, R>
  readonly seatedHere: (taskId: string) => Effect.Effect<boolean, E, R>
  readonly tellQuestion: (input: {
    readonly taker: TaskView
    readonly askingTaskId: string
    readonly requestTaskId: string
    readonly guidance: string
  }) => Effect.Effect<boolean, E, R>
  readonly move: (input: {
    readonly requestTaskId: string
    readonly fromTaskId: string
    readonly toTaskId: string
    readonly at: string
  }) => Effect.Effect<boolean, E, R>
  readonly show: (input: {
    readonly requestTaskId: string
    readonly byTaskId: string
    readonly at: string
  }) => Effect.Effect<boolean, E, R>
  readonly contactOf: (
    taskId: string,
  ) => Effect.Effect<string | undefined, E, R>
  readonly questionMessage: (input: {
    readonly askingTaskId: string
    readonly interactionId: string
  }) => Effect.Effect<QuestionMessage | undefined, E, R>
}

const decodePayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

function upwardQuestion(payloadJson: string): Question | undefined {
  const payload = Option.getOrUndefined(decodePayload(payloadJson))
  return payload === undefined || questionAskOfPayload(payload)?.to !== "parent"
    ? undefined
    : questionOfPayload(payload)
}

function passHeldAskOn<E, R>(input: {
  readonly ports: HeldAskRoutingPorts<E, R>
  readonly requestTaskId: string
  readonly askingTaskId: string
  readonly interactionId: string
  readonly payloadJson: string
  readonly heldBy: HeldBy
  readonly holder: TaskView | undefined
  readonly at: string
}): Effect.Effect<boolean, E, R> {
  return Effect.gen(function* () {
    const { ports, heldBy } = input
    const question = upwardQuestion(input.payloadJson)
    const asking = yield* ports.taskOf(input.askingTaskId)
    const start = input.holder ?? asking
    if (question !== undefined && start !== undefined) {
      const except = new Set([heldBy.taskId])
      const contact = yield* ports.contactOf(input.askingTaskId)
      const contactTask =
        contact === undefined ? undefined : yield* ports.taskOf(contact)
      const message = yield* ports.questionMessage({
        askingTaskId: input.askingTaskId,
        interactionId: input.interactionId,
      })
      while (true) {
        const taker =
          (yield* questionTakerAbove({
            task: start,
            taskOf: ports.taskOf,
            except,
          })) ??
          (contactTask !== undefined &&
          takesQuestionTurn(contactTask) &&
          !except.has(contactTask.taskId)
            ? contactTask
            : undefined)
        if (taker === undefined) break
        const told = yield* ports.tellQuestion({
          taker,
          askingTaskId: input.askingTaskId,
          requestTaskId: input.requestTaskId,
          guidance: questionTurnText({
            asking:
              asking === undefined
                ? "a Task below you"
                : askingTaskName(asking),
            requestTaskId: input.requestTaskId,
            question,
            message,
          }),
        })
        if (told)
          return yield* ports.move({
            requestTaskId: input.requestTaskId,
            fromTaskId: heldBy.taskId,
            toTaskId: taker.taskId,
            at: input.at,
          })
        except.add(taker.taskId)
      }
    }
    return yield* ports.show({
      requestTaskId: input.requestTaskId,
      byTaskId: heldBy.taskId,
      at: input.at,
    })
  })
}

function waitsOnItsPerson(holderTaskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const asked = yield* database.db
      .select({ requestTaskId: outerRequestTaskProjection.requestTaskId })
      .from(outerRequestTaskProjection)
      .where(
        and(
          eq(outerRequestTaskProjection.taskId, holderTaskId),
          eq(outerRequestTaskProjection.status, "pending"),
          isNull(outerRequestTaskProjection.heldByTaskId),
        ),
      )
      .limit(1)
      .get()
      .pipe(Effect.orDie)
    return asked !== undefined
  })
}

export function routeHeldAsks<E, R>(input: {
  readonly ports: HeldAskRoutingPorts<E, R>
  readonly now: number
}): Effect.Effect<
  { readonly dueAt: number | undefined },
  E,
  R | SqliteGatewayDatabase
> {
  return Effect.gen(function* () {
    const { ports, now } = input
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({
        requestTaskId: outerRequestTaskProjection.requestTaskId,
        askingTaskId: outerRequestTaskProjection.taskId,
        interactionId: outerRequestTaskProjection.interactionId,
        payloadJson: outerRequestTaskProjection.payloadJson,
      })
      .from(outerRequestTaskProjection)
      .where(
        and(
          eq(outerRequestTaskProjection.status, "pending"),
          isNotNull(outerRequestTaskProjection.heldByTaskId),
        ),
      )
      .all()
      .pipe(Effect.orDie)
    let dueAt: number | undefined
    for (const row of rows) {
      if (!(yield* ports.seatedHere(row.requestTaskId))) continue
      const request = yield* ports.taskOf(row.requestTaskId)
      const heldBy =
        request === undefined ? undefined : heldByOf(request.metadata)
      if (
        request === undefined ||
        heldBy === undefined ||
        request.settlement?.lifecycle === "terminal"
      )
        continue
      const toldAt = Date.parse(heldBy.toldAt)
      const holder = yield* ports.taskOf(heldBy.taskId)
      const outcome = heldTurnOutcome({ holder, toldAt, now })
      if (outcome === undefined) {
        const lateAt = heldTurnDueAt(toldAt)
        dueAt = dueAt === undefined ? lateAt : Math.min(dueAt, lateAt)
        continue
      }
      if (outcome === "silent" && (yield* waitsOnItsPerson(heldBy.taskId)))
        continue
      yield* passHeldAskOn({
        ports,
        requestTaskId: row.requestTaskId,
        askingTaskId: row.askingTaskId,
        interactionId: row.interactionId,
        payloadJson: row.payloadJson,
        heldBy,
        holder,
        at: new Date(now).toISOString(),
      })
    }
    return { dueAt }
  })
}
