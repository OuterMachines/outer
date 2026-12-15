import {
  type TaskBudgetMeter,
  TaskBudgetMeterSchema,
  type TaskBudgetPeriod,
  TaskBudgetPeriodSchema,
  type TaskBudgets,
} from "@outer/gate/contracts/task-execution"
import { GatewayJsonObjectSchema } from "@outer/gate/contracts/common"
import type { TaskRecord, TaskView } from "@outer/gate/contracts/task"
import { canonicalJson } from "@outer/utils/canonical-json"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, gte, lt, or, sql } from "drizzle-orm"
import { Clock, Effect, Option, Schema, type Types } from "effect"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import {
  outerTaskBudgetSpent,
  outerTaskBudgetWatch,
  TASK_BUDGET_DECLINED_KEY,
} from "#outer/database/task-tree-budget-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { durableIdentityDigest } from "#outer/crypto/hash"
import type { RuntimeInteractionRecord } from "#outer/runtime/interaction-repository"
import { answerApproves } from "#outer/task/authority/request-approval"
import { PERSON_ONLY_ASK_KEY } from "#outer/task/core/held-asks"
import { TaskCommandService } from "#outer/task/commands/service"
import { RequestDomainRefusal } from "#outer/task/core/request-task"
import {
  type RequestAnswerer,
  TaskInteractionService,
  type TaskInteractionServiceApi,
} from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  answerTooLowText,
  pausedCardText,
  raiseLabel,
  requestCardText,
  shownAmountAtLeast,
  staleCardText,
  taskViewNameOf,
} from "#outer/task/resources/task-budget-text"
import {
  isSpaceConversationTask,
  taskBudgetLimitOf,
  treeSpentUnder,
} from "#outer/task/resources/task-budgets"

export const TASK_BUDGET_REQUEST_PAYLOAD_KEY = "taskBudgetRequest"

export const TASK_BUDGET_REQUESTER = "task-budget"

export const TASK_BUDGET_CARD_FIRST = "task-budget:"

export const TASK_BUDGET_CARD_PAST = "task-budget;"

const CARD_SEQUENCE_LIMIT = 256

const PAUSED_CARD_EXPIRY_MILLIS = 366 * 24 * 60 * 60 * 1000

const AmountSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

const TaskBudgetRequestSchema = Schema.Struct({
  taskId: Schema.String,
  meter: TaskBudgetMeterSchema,
  period: TaskBudgetPeriodSchema,
  limit: Schema.NullOr(AmountSchema),
  asked: AmountSchema,
  spent: AmountSchema,
  paused: Schema.Boolean,
  month: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  replaces: Schema.optional(
    Schema.Struct({
      period: TaskBudgetPeriodSchema,
      limit: AmountSchema,
      spent: AmountSchema,
      month: Schema.optional(Schema.String),
    }),
  ),
})
export type TaskBudgetRequest = typeof TaskBudgetRequestSchema.Type

const DEFAULT_ASK = {
  tokens: 100_000,
  turns: 50,
  time: 3_600,
  usd: 1_000_000,
} satisfies Record<TaskBudgetMeter, number>

export function raisedAsk(input: {
  readonly meter: TaskBudgetMeter
  readonly limit: number
  readonly spent: number
}) {
  return shownAmountAtLeast(
    input.meter,
    Math.max(input.spent, input.limit) +
      (input.limit > 0 ? input.limit : DEFAULT_ASK[input.meter]),
  )
}

function cardMessage(request: TaskBudgetRequest, name: string) {
  if (request.paused && request.limit !== null)
    return pausedCardText({
      name,
      meter: request.meter,
      period: request.period,
      limit: request.limit,
      spent: request.spent,
      month: request.month,
    })
  return requestCardText({
    name,
    meter: request.meter,
    period: request.period,
    asked: request.asked,
    spent: request.spent,
    month: request.month,
    limit: request.limit,
    replaces: request.replaces,
    reason: request.reason,
  })
}

function taskBudgetRequestBaseId(request: TaskBudgetRequest) {
  return durableIdentityDigest("task-budget-request.v3", [
    canonicalJson({
      taskId: request.taskId,
      meter: request.meter,
      period: request.period,
      limit: request.limit,
      month: request.month ?? null,
      paused: request.paused,
      asked: request.paused ? null : request.asked,
      replaces: request.replaces?.period ?? null,
    }),
  ]).pipe(Effect.map((digest) => `task-budget:${digest}`))
}

const DeclinedTaskBudgetSchema = Schema.Struct({
  meter: TaskBudgetMeterSchema,
  period: TaskBudgetPeriodSchema,
  limit: Schema.NullOr(AmountSchema),
  spent: Schema.optional(AmountSchema),
  month: Schema.optional(Schema.String),
})

export function declinedTaskBudgetOf(
  metadata: TaskRecord["metadata"] | undefined,
) {
  return Schema.decodeUnknownOption(DeclinedTaskBudgetSchema)(
    metadata?.[TASK_BUDGET_DECLINED_KEY],
  )
}

const ownerPersonOf = (taskId: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const row = yield* db
      .select({ personId: taskRows.personId })
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
    return row?.personId
  })

const watchAgain = (taskId: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    yield* db
      .insert(outerTaskBudgetWatch)
      .values({ taskId })
      .onConflictDoNothing()
      .run()
  })

const markOwed = (taskId: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    yield* db
      .insert(outerTaskBudgetSpent)
      .values({ taskId })
      .onConflictDoNothing()
      .run()
  })

const cardTaskOf = (requestId: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const row = yield* db
      .select({ requestTaskId: outerRequestTaskProjection.requestTaskId })
      .from(outerRequestTaskProjection)
      .where(eq(outerRequestTaskProjection.interactionId, requestId))
      .get()
    if (row === undefined) return Option.none<TaskView>()
    return yield* (yield* TaskQueryService).getTask(row.requestTaskId)
  })

const cardsOfBase = (base: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    return yield* db
      .select({
        interactionId: outerRequestTaskProjection.interactionId,
        status: outerRequestTaskProjection.status,
        holderTaskId: outerRequestTaskProjection.taskId,
        asked: sql<
          number | null
        >`json_extract(${outerRequestTaskProjection.payloadJson}, ${`$.${TASK_BUDGET_REQUEST_PAYLOAD_KEY}.asked`})`,
      })
      .from(outerRequestTaskProjection)
      .where(
        or(
          eq(outerRequestTaskProjection.interactionId, base),
          and(
            gte(outerRequestTaskProjection.interactionId, `${base}:`),
            lt(outerRequestTaskProjection.interactionId, `${base};`),
          ),
        ),
      )
      .all()
  })

function cardIdAt(base: string, computerId: string, sequence: number) {
  return sequence === 0
    ? `${base}:${computerId}`
    : `${base}:${computerId}:${sequence}`
}

export function requestTaskBudget(input: {
  readonly request: TaskBudgetRequest
  readonly attemptId: string | null
  readonly holderTaskId?: string
}) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const interactions = yield* TaskInteractionService
    const holderTaskId =
      input.attemptId === null
        ? (input.holderTaskId ?? input.request.taskId)
        : input.request.taskId
    const owner = yield* queries.getTask(input.request.taskId)
    if (Option.isNone(owner))
      return yield* Effect.fail(
        new Error(`Task ${input.request.taskId} was not found.`),
      )
    const task =
      holderTaskId === input.request.taskId
        ? owner
        : yield* queries.getTask(holderTaskId)
    if (Option.isNone(task))
      return yield* Effect.fail(
        new Error(`Task ${holderTaskId} was not found.`),
      )
    const base = yield* taskBudgetRequestBaseId(input.request)
    const raised = yield* cardsOfBase(base)
    const pending = raised
      .filter(
        (card) =>
          card.status === "pending" &&
          card.holderTaskId === task.value.taskId &&
          card.asked === input.request.asked,
      )
      .map((card) => card.interactionId)
      .sort()[0]
    if (pending !== undefined) return pending
    const taken = new Set(raised.map((card) => card.interactionId))
    const { computerId } = yield* (yield* LocalComputerIdentity).current()
    let sequence = 0
    while (taken.has(cardIdAt(base, computerId, sequence))) sequence += 1
    if (sequence >= CARD_SEQUENCE_LIMIT)
      return yield* Effect.fail(
        new Error(
          `Task ${input.request.taskId} has asked for this budget ${CARD_SEQUENCE_LIMIT} times; nothing more was asked.`,
        ),
      )
    const id = cardIdAt(base, computerId, sequence)
    const requestBody = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(GatewayJsonObjectSchema),
    )(canonicalJson(Schema.encodeSync(TaskBudgetRequestSchema)(input.request)))
    const now = yield* Clock.currentTimeMillis
    const at = new Date(now).toISOString()
    const conversation = isSpaceConversationTask(task.value)
    const holding: Types.Mutable<
      Pick<
        Parameters<TaskInteractionServiceApi["request"]>[0],
        "forTask" | "forTaskWaits"
      >
    > = {}
    if (input.attemptId === null) holding.forTask = task.value.taskId
    if (conversation) holding.forTaskWaits = false
    yield* interactions.request({
      review: false,
      requester: TASK_BUDGET_REQUESTER,
      ...holding,
      interaction: {
        id,
        personId: owner.value.identity.personId,
        kind: "permission",
        status: "pending",
        response: null,
        createdAt: at,
        updatedAt: at,
        payload: {
          addressee: {
            kind: "person",
            principals: [
              {
                kind: "context_identity",
                contextIdentityId: owner.value.identity.personId,
              },
            ],
          },
          scope: { taskId: task.value.taskId, attemptId: input.attemptId },
          wait: !conversation,
          [PERSON_ONLY_ASK_KEY]: true,
          [TASK_BUDGET_REQUEST_PAYLOAD_KEY]: requestBody,
          ...(input.request.paused
            ? {
                expiresAt: new Date(
                  now + PAUSED_CARD_EXPIRY_MILLIS,
                ).toISOString(),
              }
            : {}),
          presentation: {
            title: input.request.paused ? "Budget used up" : "Budget request",
            message: cardMessage(input.request, taskViewNameOf(owner.value)),
            options: [
              {
                id: "approve",
                label: raiseLabel(input.request),
              },
              {
                id: "deny",
                label: input.request.paused ? "Decline and end it" : "Decline",
              },
            ],
          },
          optionResolution: {
            approve: { outcome: "grant" },
            deny: { outcome: "reject" },
          },
        },
      },
    })
    return id
  })
}

export function taskBudgetRequestOf(
  interaction: Pick<RuntimeInteractionRecord, "payload">,
) {
  return Schema.decodeUnknownOption(TaskBudgetRequestSchema)(
    interaction.payload[TASK_BUDGET_REQUEST_PAYLOAD_KEY],
  )
}

const AnsweredLimitSchema = Schema.Struct({
  limit: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})

function answeredLimit(response: unknown, request: TaskBudgetRequest) {
  return Option.match(
    Schema.decodeUnknownOption(AnsweredLimitSchema)(response),
    {
      onNone: () => request.asked,
      onSome: (answered) => answered.limit,
    },
  )
}

function budgetsWith(input: {
  readonly budgets: TaskBudgets | undefined
  readonly meter: TaskBudgetMeter
  readonly period: TaskBudgetPeriod
  readonly limit: number
}): TaskBudgets {
  const current = input.budgets ?? {}
  return input.meter === "usd"
    ? { ...current, usd: { usdMicros: input.limit, period: input.period } }
    : { ...current, [input.meter]: input.limit }
}

function leavesTreeSpent(
  request: TaskBudgetRequest,
  limit: number,
  task: TaskView,
) {
  return Effect.gen(function* () {
    const spent = yield* treeSpentUnder({
      taskId: request.taskId,
      meter: request.meter,
      period: request.period,
    })
    if (limit > spent.spent) return undefined
    return answerTooLowText({
      name: taskViewNameOf(task),
      meter: request.meter,
      period: request.period,
      limit,
      spent: spent.spent,
      month: spent.month,
    })
  })
}

function cardNamedLimit(request: TaskBudgetRequest) {
  return request.replaces === undefined
    ? { period: request.period, limit: request.limit, month: request.month }
    : {
        period: request.replaces.period,
        limit: request.replaces.limit,
        month: request.replaces.month,
      }
}

export function cardLimitCurrent(
  request: TaskBudgetRequest,
  budgets: TaskBudgets | undefined,
) {
  const current =
    budgets === undefined
      ? undefined
      : taskBudgetLimitOf(budgets, request.meter)
  const named = cardNamedLimit(request)
  return named.limit === null
    ? current === undefined
    : current !== undefined &&
        current.limit === named.limit &&
        current.period === named.period
}

const staleCard = (request: TaskBudgetRequest, task: TaskView) =>
  Effect.gen(function* () {
    const named = cardNamedLimit(request)
    const current =
      task.budgets === undefined
        ? undefined
        : taskBudgetLimitOf(task.budgets, request.meter)
    const stale = !cardLimitCurrent(request, task.budgets)
      ? true
      : request.paused &&
        named.period === "month" &&
        named.month !== undefined &&
        (yield* treeSpentUnder({
          taskId: request.taskId,
          meter: request.meter,
          period: named.period,
        })).month !== named.month
    if (!stale) return undefined
    return staleCardText({
      name: taskViewNameOf(task),
      meter: request.meter,
      current,
    })
  })

const ONLY_THE_PERSON = "Only the person whose Task it is sets its budget."

export function taskBudgetAnswerRefusal(input: {
  readonly interaction: Pick<RuntimeInteractionRecord, "payload">
  readonly response: NonNullable<RuntimeInteractionRecord["response"]>
  readonly answeringPersonId: string
}) {
  const { interaction, response } = input
  return Effect.gen(function* () {
    if (interaction.payload[TASK_BUDGET_REQUEST_PAYLOAD_KEY] === undefined)
      return undefined
    const request = taskBudgetRequestOf(interaction)
    if (Option.isNone(request)) return undefined
    if (
      (yield* ownerPersonOf(request.value.taskId)) !== input.answeringPersonId
    )
      return ONLY_THE_PERSON
    const approves = answerApproves(response)
    if (!approves && !request.value.paused) return undefined
    const task = yield* (yield* TaskQueryService).getTask(request.value.taskId)
    if (Option.isNone(task)) return undefined
    const stale = yield* staleCard(request.value, task.value)
    if (stale !== undefined) {
      yield* watchAgain(request.value.taskId)
      return stale
    }
    if (!approves) return undefined
    return yield* leavesTreeSpent(
      request.value,
      answeredLimit(response, request.value),
      task.value,
    )
  })
}

const refused = (code: "failed" | "not_authorized", message: string) =>
  Effect.fail(new RequestDomainRefusal({ code, message }))

export function applyTaskBudgetAnswer(
  interaction: RuntimeInteractionRecord,
  answerer: RequestAnswerer,
) {
  return Effect.gen(function* () {
    if (interaction.payload[TASK_BUDGET_REQUEST_PAYLOAD_KEY] === undefined)
      return yield* Effect.void
    const request = taskBudgetRequestOf(interaction)
    if (Option.isNone(request))
      return yield* refused(
        "failed",
        "The budget in this request is not readable.",
      )
    const base = yield* taskBudgetRequestBaseId(request.value)
    const notRaisedByBudget = refused(
      "not_authorized",
      "This card was not raised by the Task's budget, so answering it changes no limit.",
    )
    if (
      interaction.payload.requester !== TASK_BUDGET_REQUESTER ||
      (interaction.id !== base && !interaction.id.startsWith(`${base}:`))
    )
      return yield* notRaisedByBudget
    const onOwner = request.value.taskId === interaction.taskId
    if (!onOwner && !request.value.paused) return yield* notRaisedByBudget
    const queries = yield* TaskQueryService
    const kernel = yield* TaskCommandService
    const task = yield* queries.getTask(request.value.taskId)
    if (Option.isNone(task))
      return yield* refused(
        "failed",
        "This Task is no longer here to take the budget.",
      )
    if (!onOwner) {
      const holder = yield* queries.getTask(interaction.taskId)
      if (
        Option.isNone(holder) ||
        !isSpaceConversationTask(holder.value) ||
        holder.value.identity.spaceId !== task.value.identity.spaceId ||
        holder.value.identity.personId !== task.value.identity.personId
      )
        return yield* notRaisedByBudget
    }
    if (
      answerer.kind !== "person" ||
      answerer.principal.kind !== "context_identity" ||
      answerer.principal.contextIdentityId !== task.value.identity.personId
    )
      return yield* refused("not_authorized", ONLY_THE_PERSON)
    const approves = answerApproves(interaction.response)
    if (approves || request.value.paused) {
      const stale = yield* staleCard(request.value, task.value).pipe(
        Effect.mapError(
          (cause) =>
            new RequestDomainRefusal({
              code: "failed",
              message: cause.message,
            }),
        ),
      )
      if (stale !== undefined) return yield* refused("failed", stale)
    }
    if (!approves) {
      if (!request.value.paused) return yield* Effect.void
      const card = yield* cardTaskOf(interaction.id).pipe(
        Effect.mapError(
          (cause) =>
            new RequestDomainRefusal({
              code: "failed",
              message: cause.message,
            }),
        ),
      )
      const holder = yield* queries.getTask(interaction.taskId)
      if (
        Option.isSome(card) &&
        Option.isSome(holder) &&
        holder.value.dependsOn.some(
          (dependency) => dependency.taskId === card.value.taskId,
        )
      )
        yield* kernel
          .dropDependency({
            taskId: holder.value.taskId,
            dependencyTaskId: card.value.taskId,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new RequestDomainRefusal({
                  code: "failed",
                  message: cause.message,
                }),
            ),
          )
      const declined = {
        meter: request.value.meter,
        period: request.value.period,
        limit: request.value.limit,
        spent: request.value.spent,
        ...(request.value.month === undefined
          ? {}
          : { month: request.value.month }),
      }
      yield* markOwed(request.value.taskId).pipe(
        Effect.mapError(
          (cause) =>
            new RequestDomainRefusal({
              code: "failed",
              message: cause.message,
            }),
        ),
      )
      return yield* kernel
        .replaceMetadata({
          taskId: request.value.taskId,
          change: (metadata) => ({
            ...metadata,
            [TASK_BUDGET_DECLINED_KEY]: declined,
          }),
        })
        .pipe(
          Effect.asVoid,
          Effect.mapError(
            (cause) =>
              new RequestDomainRefusal({
                code: "failed",
                message: cause.message,
              }),
          ),
        )
    }
    const leaves = yield* leavesTreeSpent(
      request.value,
      answeredLimit(interaction.response, request.value),
      task.value,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new RequestDomainRefusal({ code: "failed", message: cause.message }),
      ),
    )
    if (leaves !== undefined) return yield* refused("failed", leaves)
    return yield* kernel
      .setBudgets({
        taskId: request.value.taskId,
        personId: interaction.personId,
        spaceId: interaction.spaceId,
        budgets: budgetsWith({
          budgets: task.value.budgets,
          meter: request.value.meter,
          period: request.value.period,
          limit: answeredLimit(interaction.response, request.value),
        }),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new RequestDomainRefusal({
              code: "failed",
              message: cause.message,
            }),
        ),
      )
  })
}
