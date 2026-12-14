import {
  questionAskOfPayload,
  questionOfPayload,
  type Question,
} from "@outer/gate/contracts/question"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { TaskRecord } from "@outer/gate/contracts/task"
import type { AskedOfDependency } from "@outer/invocation-kernel/scheduler/internal/task-dependencies"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { isPasswordRequestPayload } from "#outer/task/core/request-answer"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import { taskSeatRoute } from "#outer/journal/person-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"

const PERSON_ONLY_FIELD_KINDS: ReadonlySet<Question["fields"][number]["kind"]> =
  new Set(["secret", "file", "location", "config"])

const decodePayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

function fieldLine(field: Question["fields"][number]) {
  const optional = field.optional === true ? ", optional" : ""
  switch (field.kind) {
    case "choice":
      return `- ${field.id} (choice, ${field.multiple === true ? "pick one or several" : "pick one"}${optional}) ${field.label}: ${field.options.map((option) => `${option.id} (${option.label})`).join(", ")}`
    case "text":
      return `- ${field.id} (text${optional}) ${field.label}`
    case "secret":
      return `- ${field.id} (secret${optional}) ${field.label}: only the person answers it, by saving the secret`
    case "file":
      return `- ${field.id} (file${optional}) ${field.label}: only the person answers it, by attaching a file`
    case "location":
      return `- ${field.id} (location${optional}) ${field.label}: only the person answers it`
    case "config":
      return `- ${field.id} (drafted change${optional}) ${field.label}: the person submits it on its form, or tells you to in their own message, and then you submit it with tools.tasks.update settle and personMessage`
  }
  return field satisfies never
}

export function questionTaskMayAnswer(question: Question) {
  return question.fields.every(
    (field) => !PERSON_ONLY_FIELD_KINDS.has(field.kind),
  )
}

export function questionsAskedIn(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly attemptId: string
  readonly openAt: string
}) {
  return input.database.db
    .select({
      requestTaskId: outerRequestTaskProjection.requestTaskId,
      spaceId: outerRequestTaskProjection.spaceId,
      status: outerRequestTaskProjection.status,
      payloadJson: outerRequestTaskProjection.payloadJson,
      updatedAt: outerRequestTaskProjection.updatedAt,
    })
    .from(outerRequestTaskProjection)
    .where(
      and(
        eq(outerRequestTaskProjection.attemptId, input.attemptId),
        eq(outerRequestTaskProjection.taskId, input.taskId),
        inArray(outerRequestTaskProjection.status, ["pending", "resolved"]),
      ),
    )
    .orderBy(asc(outerRequestTaskProjection.createdAt))
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap(
          (
            row,
          ): ReadonlyArray<
            AskedOfDependency & { readonly spaceId: string }
          > => {
            if (row.status !== "pending" && row.updatedAt <= input.openAt)
              return []
            const payload = Option.getOrUndefined(
              decodePayload(row.payloadJson),
            )
            const question =
              payload === undefined ? undefined : questionOfPayload(payload)
            if (
              payload === undefined ||
              question === undefined ||
              questionAskOfPayload(payload)?.to === "parent"
            )
              return []
            return [
              {
                requestTaskId: row.requestTaskId,
                spaceId: row.spaceId,
                ...(question.title === undefined
                  ? {}
                  : { title: question.title }),
                prompt: question.prompt,
                fields: question.fields.map(fieldLine),
                answerable: questionTaskMayAnswer(question),
                answered: row.status !== "pending",
              },
            ]
          },
        ),
      ),
    )
}

export function attemptAsksPersonQuestion(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly attemptId: string
}) {
  return input.database.db
    .select({ payloadJson: outerRequestTaskProjection.payloadJson })
    .from(outerRequestTaskProjection)
    .where(
      and(
        eq(outerRequestTaskProjection.attemptId, input.attemptId),
        eq(outerRequestTaskProjection.taskId, input.taskId),
        eq(outerRequestTaskProjection.status, "pending"),
      ),
    )
    .all()
    .pipe(
      Effect.map((pending) =>
        pending.some((row) => {
          const payload = Option.getOrUndefined(decodePayload(row.payloadJson))
          return (
            payload !== undefined &&
            questionOfPayload(payload) !== undefined &&
            questionAskOfPayload(payload)?.to !== "parent"
          )
        }),
      ),
    )
}

type OpenTaskQuestion = {
  readonly requestTaskId: string
  readonly summary: string
}

export function openTaskQuestions(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}) {
  return input.database.db
    .select({
      requestTaskId: outerRequestTaskProjection.requestTaskId,
      kind: outerRequestTaskProjection.kind,
      payloadJson: outerRequestTaskProjection.payloadJson,
    })
    .from(outerRequestTaskProjection)
    .where(
      and(
        eq(outerRequestTaskProjection.taskId, input.taskId),
        eq(outerRequestTaskProjection.status, "pending"),
      ),
    )
    .orderBy(
      asc(outerRequestTaskProjection.createdAt),
      asc(outerRequestTaskProjection.requestTaskId),
    )
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap((row): ReadonlyArray<OpenTaskQuestion> => {
          if (row.kind === "problem") return []
          const payload = Option.getOrUndefined(decodePayload(row.payloadJson))
          if (payload === undefined) return []
          const question = questionOfPayload(payload)
          if (question !== undefined) {
            return [
              {
                requestTaskId: row.requestTaskId,
                summary:
                  question.title === undefined
                    ? question.prompt
                    : `${question.title}: ${question.prompt}`,
              },
            ]
          }
          if (isPasswordRequestPayload(payload)) {
            const title =
              typeof payload.title === "string" && payload.title !== ""
                ? payload.title
                : "password request"
            return [{ requestTaskId: row.requestTaskId, summary: title }]
          }
          return []
        }),
      ),
    )
}

export function asksItsCreatorToDecide(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: Pick<TaskRecord, "taskId" | "lineage" | "returnTo">
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const creator = input.task.returnTo?.taskId
    if (creator === undefined || creator === parentTaskIdOf(input.task))
      return false
    const asksThePerson = yield* attemptAsksPersonQuestion({
      database: input.database,
      taskId: input.task.taskId,
      attemptId: input.attemptId,
    })
    if (!asksThePerson) return false
    const creatorRow = yield* input.database.db
      .select({ spaceId: taskRows.spaceId })
      .from(taskRows)
      .where(eq(taskRows.taskId, creator))
      .get()
    if (creatorRow === undefined) return false
    const elsewhere = yield* computerHoldingElsewhere({
      taskId: creator,
      spaceId: creatorRow.spaceId,
    })
    return elsewhere !== "unknown"
  })
}

export function computerHoldingElsewhere(input: {
  readonly taskId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const local = yield* Effect.serviceOption(LocalComputerIdentity)
    if (Option.isNone(local)) return undefined
    const route = yield* taskSeatRoute(input).pipe(
      Effect.provideService(LocalComputerIdentity, local.value),
      Effect.option,
    )
    if (Option.isNone(route)) return "unknown" as const
    if (route.value.kind === "local") return undefined
    const computerId = route.value.computer.computerId
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    return {
      computerId,
      name: Option.isNone(pairings)
        ? "another of your computers"
        : yield* pairedComputerName(pairings.value, computerId),
    }
  })
}

export const QUESTION_HOLDER_UNKNOWN =
  "Which computer holds it could not be read here, so your answer waits until it can be."
