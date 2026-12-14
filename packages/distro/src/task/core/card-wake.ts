import type { GatewayRecord } from "@outer/gate/contracts/common"
import { questionAskOfPayload } from "@outer/gate/contracts/question"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { Option, Schema } from "effect"
import { heldByOf } from "#outer/task/core/held-asks"

export type RaisedCard = {
  readonly requestTaskId: string
  readonly askingTaskId: string
  readonly frontTaskId: string
  readonly asking: string
  readonly asks: string
  readonly raisedAt: string
}

const PresentedSchema = Schema.Struct({
  presentation: Schema.Struct({
    title: Schema.optional(Schema.String),
    message: Schema.optional(Schema.String),
  }),
})

export function cardCommandKey(requestTaskId: string) {
  return `card:${requestTaskId}`
}

export function cardAsks(payload: unknown) {
  const shown = Option.getOrUndefined(
    Schema.decodeUnknownOption(PresentedSchema)(payload),
  )?.presentation
  const said = [shown?.title, shown?.message]
    .flatMap((text) =>
      text === undefined || text.trim() === "" ? [] : [text.trim()],
    )
    .join(": ")
  return said === "" ? "an answer from the person" : said
}

export function askingTaskName(task: Pick<TaskRecord, "title">) {
  const title = task.title?.trim()
  return title === undefined || title === "" ? "a Task below you" : title
}

type Asking = Pick<TaskRecord, "taskId" | "title" | "identity">

export function cardHolderOf(input: {
  readonly request: Pick<TaskRecord, "metadata">
  readonly reviewed: boolean
  readonly payload: GatewayRecord
}) {
  return input.reviewed || questionAskOfPayload(input.payload)?.to === "parent"
    ? undefined
    : heldByOf(input.request.metadata)?.taskId
}

export function raisedCard(input: {
  readonly requestTaskId: string
  readonly asking: Asking
  readonly frontTaskId: string
  readonly payload: GatewayRecord
  readonly raisedAt: string
}): RaisedCard {
  return {
    requestTaskId: input.requestTaskId,
    askingTaskId: input.asking.taskId,
    frontTaskId: input.frontTaskId,
    asking: askingTaskName(input.asking),
    asks: cardAsks(input.payload),
    raisedAt: input.raisedAt,
  }
}

export function cardRaisedText(
  card: Pick<RaisedCard, "asking" | "asks" | "requestTaskId">,
) {
  return [
    `A Task, "${card.asking}", asks the person: ${card.asks}`,
    `Only the person answers it, and they have not seen it yet: it waits with you. Show it to them with tools.tasks.sendMessage, question {"passOn": "${card.requestTaskId}"}, and one line in text saying which Task asks and why, unless the person's own message already told you what to answer it: then answer it with tools.tasks.update settle, taskId ${card.requestTaskId}, answer and personMessage. If you end your turn without either, it is shown to them as it is, unless a question of your own to the person is open: then it waits for that answer, so one question of yours may cover several of these. Never quote its request id, a Task id or a file path to the person. Your next turn says when it is answered or expires.`,
  ].join("\n")
}

export function cardSettledText(input: {
  readonly asking: string
  readonly asks: string
  readonly outcome: string
}) {
  return `The card "${input.asking}" put in front of the person (${input.asks}) is ${input.outcome.replaceAll("_", " ")}. It no longer waits on the person: do not ask them about it.`
}
