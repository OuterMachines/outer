import { GatewayEventBus, type RuntimeEventEnvelope } from "@outer/gate"
import {
  BudgetExhaustedNotificationSourceSchema,
  BudgetExhaustedRuntimeEventPropertiesSchema,
  BudgetThresholdRuntimeEventPropertiesSchema,
  TASK_BUDGET_EXHAUSTED_EVENT_SCHEMA_VERSION,
  TASK_BUDGET_EXHAUSTED_EVENT_TYPE,
  TASK_BUDGET_THRESHOLD_EVENT_SCHEMA_VERSION,
  TASK_BUDGET_THRESHOLD_EVENT_TYPE,
} from "@outer/gate/contracts/runtime-event-payloads"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task"
import {
  Cause,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect"
import { createRuntimeEvent } from "#outer/runtime/events"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  userBudgetDay,
  userBudgetTimeZone,
} from "#outer/task/resources/user-budget-day"

const BudgetNotificationNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)

type BudgetExhaustedNotificationSource = Schema.Schema.Type<
  typeof BudgetExhaustedNotificationSourceSchema
>

const BudgetExhaustedRuntimeEventSchema = Schema.Struct({
  eventId: BudgetNotificationNonEmptyStringSchema,
  occurredAt: BudgetNotificationNonEmptyStringSchema,
  type: Schema.Literal(TASK_BUDGET_EXHAUSTED_EVENT_TYPE),
  personId: BudgetNotificationNonEmptyStringSchema,
  source: Schema.Literal("task-budget-notification"),
  requestId: BudgetNotificationNonEmptyStringSchema,
  properties: BudgetExhaustedRuntimeEventPropertiesSchema,
})

type BudgetExhaustedNotificationInput = {
  readonly personId?: string
  readonly taskId: string
  readonly meter: string
  readonly limit: number
  readonly used: number
  readonly localDay?: string
  readonly source: BudgetExhaustedNotificationSource
  readonly evidenceRef?: Schema.Schema.Type<typeof TaskEvidenceRefSchema>
  readonly currency?: "USD"
  readonly usdMicrosAttempted?: number
  readonly usdMicrosLimit?: number
  readonly usdMicrosUsed?: number
}

const BudgetThresholdRuntimeEventSchema = Schema.Struct({
  eventId: BudgetNotificationNonEmptyStringSchema,
  occurredAt: BudgetNotificationNonEmptyStringSchema,
  type: Schema.Literal(TASK_BUDGET_THRESHOLD_EVENT_TYPE),
  personId: BudgetNotificationNonEmptyStringSchema,
  source: Schema.Literal("task-budget-notification"),
  requestId: BudgetNotificationNonEmptyStringSchema,
  properties: BudgetThresholdRuntimeEventPropertiesSchema,
})

type BudgetThresholdNotificationInput = {
  readonly personId?: string
  readonly taskId: string
  readonly meter: string
  readonly threshold: number
  readonly used: number
  readonly localDay?: string
}

type BudgetNotificationServiceApi = {
  readonly publishBudgetExhausted: (
    input: BudgetExhaustedNotificationInput,
  ) => Effect.Effect<boolean, Error>
  readonly publishBudgetThreshold: (
    input: BudgetThresholdNotificationInput,
  ) => Effect.Effect<boolean, Error>
}

export class BudgetNotificationService extends EffectContext.Service<
  BudgetNotificationService,
  BudgetNotificationServiceApi
>()("@outer/distro/BudgetNotificationService") {}

const budgetNotificationLocalDay = (personId: string) =>
  Effect.gen(function* () {
    return userBudgetDay({
      personId,
      meter: "",
      at: new Date(),
      timezone: yield* userBudgetTimeZone(personId),
    }).localDay
  })

function decodeBudgetExhaustedEvent(event: RuntimeEventEnvelope) {
  return Schema.decodeUnknownEffect(BudgetExhaustedRuntimeEventSchema)(event)
}

function decodeBudgetThresholdEvent(event: RuntimeEventEnvelope) {
  return Schema.decodeUnknownEffect(BudgetThresholdRuntimeEventSchema)(event)
}

export const budgetNotificationServiceLayer = Layer.effect(
  BudgetNotificationService,
  Effect.gen(function* () {
    const publishedKeys = yield* Ref.make(new Set<string>())

    const resolvePersonId = (input: BudgetExhaustedNotificationInput) =>
      Effect.gen(function* () {
        const explicit = input.personId?.trim()
        if (explicit) return explicit
        const taskQueries = yield* Effect.serviceOption(TaskQueryService)
        if (Option.isNone(taskQueries)) return null
        const task = yield* taskQueries.value.getTask(input.taskId)
        if (Option.isNone(task)) return null
        return task.value.identity.personId
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.succeed(null),
        ),
      )

    const reserveDebounceKey = (key: string) =>
      Ref.modify(publishedKeys, (keys) => {
        if (keys.has(key)) return [true, keys]
        const next = new Set(keys)
        next.add(key)
        return [false, next]
      })

    const publishBudgetExhausted = (input: BudgetExhaustedNotificationInput) =>
      Effect.gen(function* () {
        const eventBus = yield* Effect.serviceOption(GatewayEventBus)
        if (Option.isNone(eventBus)) return false

        const personId = yield* resolvePersonId(input)
        if (!personId) return false

        const localDay =
          input.localDay ?? (yield* budgetNotificationLocalDay(personId))
        const debounceKey = `${personId}\u0000${input.meter}\u0000${localDay}`
        const alreadyPublished = yield* reserveDebounceKey(debounceKey)
        if (alreadyPublished) return false

        const propertiesInput = {
          schemaVersion: TASK_BUDGET_EXHAUSTED_EVENT_SCHEMA_VERSION,
          notificationKind: "needs_attention",
          notificationType: "budget_exhausted",
          notificationSource: input.source,
          personId,
          taskId: input.taskId,
          meter: input.meter,
          limit: input.limit,
          used: input.used,
          localDay,
        }
        if (input.evidenceRef) {
          Object.assign(propertiesInput, { evidenceRef: input.evidenceRef })
        }
        if (input.currency) {
          Object.assign(propertiesInput, { currency: input.currency })
        }
        if (input.usdMicrosAttempted !== undefined) {
          Object.assign(propertiesInput, {
            usdMicrosAttempted: input.usdMicrosAttempted,
          })
        }
        if (input.usdMicrosLimit !== undefined) {
          Object.assign(propertiesInput, {
            usdMicrosLimit: input.usdMicrosLimit,
          })
        }
        if (input.usdMicrosUsed !== undefined) {
          Object.assign(propertiesInput, { usdMicrosUsed: input.usdMicrosUsed })
        }
        const properties = yield* Schema.decodeUnknownEffect(
          BudgetExhaustedRuntimeEventPropertiesSchema,
        )(propertiesInput)
        const event = yield* decodeBudgetExhaustedEvent(
          createRuntimeEvent({
            type: TASK_BUDGET_EXHAUSTED_EVENT_TYPE,
            source: "task-budget-notification",
            personId,
            properties,
          }),
        )
        yield* eventBus.value.publish(event)
        return true
      })

    const publishBudgetThreshold = (input: BudgetThresholdNotificationInput) =>
      Effect.gen(function* () {
        const eventBus = yield* Effect.serviceOption(GatewayEventBus)
        if (Option.isNone(eventBus)) return false

        const personId = yield* resolvePersonId({
          ...input,
          limit: input.threshold,
          used: input.used,
          source: "user_budget_ledger",
        })
        if (!personId) return false

        const localDay =
          input.localDay ?? (yield* budgetNotificationLocalDay(personId))
        const debounceKey = `${personId}\u0000${input.meter}\u0000${localDay}\u0000threshold:${input.threshold}`
        const alreadyPublished = yield* reserveDebounceKey(debounceKey)
        if (alreadyPublished) return false

        const properties = yield* Schema.decodeUnknownEffect(
          BudgetThresholdRuntimeEventPropertiesSchema,
        )({
          schemaVersion: TASK_BUDGET_THRESHOLD_EVENT_SCHEMA_VERSION,
          notificationKind: "needs_attention",
          notificationType: "user_budget_threshold",
          notificationSource: "user_budget_ledger",
          personId,
          taskId: input.taskId,
          meter: input.meter,
          limit: input.threshold,
          used: input.used,
          localDay,
        })
        const event = yield* decodeBudgetThresholdEvent(
          createRuntimeEvent({
            type: TASK_BUDGET_THRESHOLD_EVENT_TYPE,
            source: "task-budget-notification",
            personId,
            properties,
          }),
        )
        yield* eventBus.value.publish(event)
        return true
      })

    return BudgetNotificationService.of({
      publishBudgetExhausted,
      publishBudgetThreshold,
    })
  }),
)
