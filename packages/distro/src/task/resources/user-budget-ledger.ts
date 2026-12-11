import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  Cause,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Schema,
} from "effect"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { outerUserBudgetLedger } from "#outer/database/user-budget-ledger-schema"
import { Journal } from "#outer/journal/journal-service"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { BudgetNotificationService } from "#outer/task/resources/budget-notification"
import { commitUsageBudgetSpentEntry } from "#outer/task/resources/usage-budget-spent-entry"
import {
  USER_DAILY_USD_MICROS_METER,
  userDefaultBudgetLimit,
  userDefaultBudgetThreshold,
} from "#outer/task/resources/user-budget-policy"
import { UserBudgetPolicyService } from "#outer/task/resources/user-budget-policy-service"
import type { UsageBudgetSpent } from "#outer/task/resources/usage-budget-spent"
import {
  readUserBudgetUsed,
  userBudgetDay,
  userBudgetTimeZone,
} from "#outer/task/resources/user-budget-day"

const UserBudgetNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
/** Signed integer: refund entries carry a negative applied amount. */
const UserBudgetIntegerSchema = Schema.Number.check(Schema.isInt())
const UserBudgetNonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const UserBudgetOperationSchema = Schema.Literals([
  "reserve",
  "spend",
  "refund",
  "budget_exhausted",
])
export type UserBudgetOperation = Schema.Schema.Type<
  typeof UserBudgetOperationSchema
>

export const UserBudgetSourceSchema = Schema.Literals([
  "task_admission",
  "runtime_turn_reserve",
  "model_token_reserve",
  "model_token_spend",
  "model_usd_spend",
  "vm_time",
  "vm_usd_spend",
  "test",
])
export type UserBudgetSource = Schema.Schema.Type<typeof UserBudgetSourceSchema>

export const UserBudgetSubjectSchema = Schema.Struct({
  personId: UserBudgetNonEmptyStringSchema,
  actingPersonId: Schema.optional(UserBudgetNonEmptyStringSchema),
  taskId: UserBudgetNonEmptyStringSchema,
  attemptId: Schema.optional(UserBudgetNonEmptyStringSchema),
  source: Schema.optional(UserBudgetSourceSchema),
})
export type UserBudgetSubject = Schema.Schema.Type<
  typeof UserBudgetSubjectSchema
>

/**
 * One persisted row of the per-user daily budget ledger. Also the shape of
 * the `record_json` column, so readers decode rows with the exported helper
 * instead of trusting stored JSON.
 */
export const UserBudgetLedgerEntrySchema = Schema.Struct({
  entryId: UserBudgetNonEmptyStringSchema,
  personId: UserBudgetNonEmptyStringSchema,
  actingPersonId: Schema.optional(UserBudgetNonEmptyStringSchema),
  taskId: UserBudgetNonEmptyStringSchema,
  attemptId: Schema.optional(UserBudgetNonEmptyStringSchema),
  localDay: UserBudgetNonEmptyStringSchema,
  timezone: UserBudgetNonEmptyStringSchema,
  meter: UserBudgetNonEmptyStringSchema,
  operation: UserBudgetOperationSchema,
  budgetPolicy: Schema.Literals(["capped", "uncapped"]),
  // Applied amount is signed: refunds apply as negative usage.
  amount: UserBudgetIntegerSchema,
  attemptedAmount: UserBudgetNonNegativeIntegerSchema,
  limit: Schema.NullOr(UserBudgetNonNegativeIntegerSchema),
  usedAfter: UserBudgetNonNegativeIntegerSchema,
  source: Schema.optional(UserBudgetSourceSchema),
  occurredAt: Schema.optional(UserBudgetNonEmptyStringSchema),
  createdAt: UserBudgetNonEmptyStringSchema,
})
export type UserBudgetLedgerEntry = Schema.Schema.Type<
  typeof UserBudgetLedgerEntrySchema
>

export const UserBudgetLedgerResultSchema = Schema.Struct({
  status: Schema.Literals(["recorded", "budget_exhausted"]),
  entry: UserBudgetLedgerEntrySchema,
})
export type UserBudgetLedgerResult = Schema.Schema.Type<
  typeof UserBudgetLedgerResultSchema
>

export const decodeUserBudgetSubject = Schema.decodeUnknownSync(
  UserBudgetSubjectSchema,
)
export const decodeUserBudgetLedgerEntry = Schema.decodeUnknownSync(
  UserBudgetLedgerEntrySchema,
)

export type UserBudgetLedgerDecisionInput = {
  readonly subject: UserBudgetSubject
  readonly meter: string
  readonly amount: number
  readonly limit?: number | null
  readonly at?: Date
  readonly timezone?: string
}

export type UserBudgetLedgerReadInput = {
  readonly personId: string
  readonly meter: string
  readonly at?: Date
  readonly timezone?: string
}

export type UserBudgetLedgerRemainingInput = UserBudgetLedgerReadInput & {
  readonly limit?: number | null
}

export type UserBudgetLedgerServiceApi = {
  readonly reserve: (
    input: UserBudgetLedgerDecisionInput,
  ) => Effect.Effect<UserBudgetLedgerResult, Error>
  readonly spend: (
    input: UserBudgetLedgerDecisionInput,
  ) => Effect.Effect<UserBudgetLedgerResult, Error>
  readonly refund: (
    input: UserBudgetLedgerDecisionInput,
  ) => Effect.Effect<UserBudgetLedgerResult, Error>
  readonly used: (
    input: UserBudgetLedgerReadInput,
  ) => Effect.Effect<number, Error>
  readonly remaining: (
    input: UserBudgetLedgerRemainingInput,
  ) => Effect.Effect<number | null, Error>
}

export class UserBudgetLedgerService extends EffectContext.Service<
  UserBudgetLedgerService,
  UserBudgetLedgerServiceApi
>()("@outer/distro/UserBudgetLedgerService") {}

export { outerUserBudgetLedger }

function safeAmount(amount: number): Effect.Effect<number, Error> {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    return Effect.fail(
      new Error(`User budget amount must be a non-negative safe integer.`),
    )
  }
  return Effect.succeed(amount)
}

function safeLimit(limit: number): Effect.Effect<number, Error> {
  if (!Number.isSafeInteger(limit) || limit < 0) {
    return Effect.fail(
      new Error(`User budget limit must be a non-negative safe integer.`),
    )
  }
  return Effect.succeed(limit)
}

function safeOptionalLimit(
  limit: number | null | undefined,
): Effect.Effect<number | null, Error> {
  if (limit === null || limit === undefined) return Effect.succeed(null)
  return safeLimit(limit)
}

function resolveUserBudgetLimit(input: {
  readonly personId: string
  readonly meter: string
  readonly limit: number | null | undefined
}): Effect.Effect<number | null, Error> {
  if (input.limit !== undefined) return safeOptionalLimit(input.limit)
  return Effect.gen(function* () {
    const policies = yield* Effect.serviceOption(UserBudgetPolicyService)
    if (Option.isSome(policies)) {
      return yield* policies.value.resolveLimit({
        personId: input.personId,
        meter: input.meter,
      })
    }
    return userDefaultBudgetLimit(input.meter)
  })
}

function resolveUserBudgetThresholds(input: {
  readonly personId: string
  readonly meter: string
}): Effect.Effect<readonly number[], Error> {
  return Effect.gen(function* () {
    const policies = yield* Effect.serviceOption(UserBudgetPolicyService)
    if (Option.isSome(policies)) {
      const threshold = yield* policies.value.resolveThreshold(input)
      return threshold.enabled ? threshold.levels : []
    }
    const defaultThreshold = userDefaultBudgetThreshold(input.meter)
    return defaultThreshold === null ? [] : [defaultThreshold]
  })
}

export function budgetSpentOf(entry: UserBudgetLedgerEntry): UsageBudgetSpent {
  return {
    entryId: entry.entryId,
    personId: entry.personId,
    actingPersonId: entry.actingPersonId ?? null,
    taskId: entry.taskId,
    attemptId: entry.attemptId ?? null,
    meter: entry.meter,
    amount: entry.amount,
    limit: entry.limit,
    source: entry.source ?? null,
    occurredAt: entry.occurredAt ?? entry.createdAt,
    recordedAt: entry.createdAt,
  }
}

function userBudgetLedgerLayerBase(
  database: SqliteGatewayDatabaseService,
  replicate: (entry: UserBudgetLedgerEntry) => Effect.Effect<void>,
): UserBudgetLedgerServiceApi {
  const db = database.db

  const used: UserBudgetLedgerServiceApi["used"] = (input) =>
    Effect.gen(function* () {
      return yield* readUserBudgetUsed(
        db,
        userBudgetDay({
          personId: input.personId,
          meter: input.meter,
          at: input.at ?? new Date(),
          timezone:
            input.timezone ?? (yield* userBudgetTimeZone(input.personId)),
        }),
      )
    })

  const record = (
    input: UserBudgetLedgerDecisionInput & {
      readonly operation: Exclude<UserBudgetOperation, "budget_exhausted">
    },
  ) =>
    Effect.gen(function* () {
      const amount = yield* safeAmount(input.amount)
      const limit = yield* resolveUserBudgetLimit({
        personId: input.subject.personId,
        meter: input.meter,
        limit: input.limit,
      })
      const at = input.at ?? new Date()
      const recordedAt = new Date()
      const now = recordedAt.toISOString()
      const key = userBudgetDay({
        personId: input.subject.personId,
        meter: input.meter,
        at: recordedAt,
        timezone:
          input.timezone ?? (yield* userBudgetTimeZone(input.subject.personId)),
      })
      const signedAmount =
        input.operation === "refund" ? -Math.abs(amount) : amount
      const optional: Pick<
        UserBudgetLedgerEntry,
        "attemptId" | "actingPersonId" | "source"
      > = {}
      if (input.subject.attemptId)
        Object.assign(optional, { attemptId: input.subject.attemptId })
      if (input.subject.actingPersonId)
        Object.assign(optional, {
          actingPersonId: input.subject.actingPersonId,
        })
      if (input.subject.source)
        Object.assign(optional, { source: input.subject.source })
      const ledgerEntry = (usedAfter: number): UserBudgetLedgerEntry => ({
        entryId: `user-budget:${crypto.randomUUID()}`,
        personId: input.subject.personId,
        taskId: input.subject.taskId,
        localDay: key.localDay,
        timezone: key.timezone,
        meter: input.meter,
        operation: input.operation,
        budgetPolicy: limit === null ? "uncapped" : "capped",
        amount: signedAmount,
        attemptedAmount: amount,
        limit,
        usedAfter,
        occurredAt: at.toISOString(),
        createdAt: now,
        ...optional,
      })
      const recorded = yield* withSqliteTransaction(
        Effect.gen(function* () {
          const usedBefore = yield* readUserBudgetUsed(db, key)
          const usedAfter = Math.max(0, usedBefore + signedAmount)
          const entry = ledgerEntry(usedAfter)
          yield* db.insert(outerUserBudgetLedger).values({
            entryId: entry.entryId,
            personId: entry.personId,
            taskId: entry.taskId,
            attemptId: entry.attemptId ?? null,
            meter: entry.meter,
            operation: entry.operation,
            amount: entry.amount,
            attemptedAmount: entry.attemptedAmount,
            limit: entry.limit ?? 0,
            subjectJson: JSON.stringify(input.subject),
            recordJson: JSON.stringify(entry),
            source: entry.source ?? null,
            createdAt: entry.createdAt,
          })
          return { usedAfter, entry }
        }),
        database,
      )
      const { usedAfter, entry } = recorded
      const exhausted = limit !== null && usedAfter > limit
      const crossed = exhausted && usedAfter - signedAmount <= limit
      if (signedAmount > 0)
        yield* afterSqliteTransactionCommit(
          replicate(entry),
          database,
          `user-budget-spent:${entry.entryId}`,
        )
      const notifications = yield* Effect.serviceOption(
        BudgetNotificationService,
      )
      if (crossed && Option.isSome(notifications))
        yield* notifications.value
          .publishBudgetExhausted({
            personId: input.subject.personId,
            taskId: input.subject.taskId,
            meter: input.meter,
            limit: limit ?? 0,
            used: usedAfter,
            localDay: key.localDay,
            source: "user_budget_ledger",
            ...(input.meter === USER_DAILY_USD_MICROS_METER
              ? {
                  currency: "USD",
                  usdMicrosAttempted: amount,
                  usdMicrosLimit: limit ?? 0,
                  usdMicrosUsed: usedAfter,
                }
              : {}),
          })
          .pipe(Effect.ignore)
      if (!exhausted && Option.isSome(notifications)) {
        const thresholds = yield* resolveUserBudgetThresholds({
          personId: input.subject.personId,
          meter: input.meter,
        })
        for (const threshold of thresholds.filter(
          (level) => usedAfter >= level,
        ))
          yield* notifications.value
            .publishBudgetThreshold({
              personId: input.subject.personId,
              taskId: input.subject.taskId,
              meter: input.meter,
              threshold,
              used: usedAfter,
              localDay: key.localDay,
            })
            .pipe(Effect.ignore)
      }
      return {
        status: exhausted ? "budget_exhausted" : "recorded",
        entry,
      } satisfies UserBudgetLedgerResult
    })

  const remaining: UserBudgetLedgerServiceApi["remaining"] = (input) =>
    Effect.gen(function* () {
      const limit = yield* safeOptionalLimit(input.limit)
      if (limit === null) return null
      const current = yield* used(input)
      return Math.max(0, limit - current)
    })

  return {
    reserve: (input) => record({ ...input, operation: "reserve" }),
    spend: (input) => record({ ...input, operation: "spend" }),
    refund: (input) => record({ ...input, operation: "refund" }),
    used,
    remaining,
  }
}

export const userBudgetLedgerServiceLayer = Layer.effect(
  UserBudgetLedgerService,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const journal = yield* Effect.serviceOption(Journal)
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    const runOutsideCommits = Effect.runForkWith(yield* Effect.context())
    const toOtherComputers = (entry: UserBudgetLedgerEntry) =>
      Effect.gen(function* () {
        if (
          Option.isNone(journal) ||
          Option.isNone(pairings) ||
          (yield* pairings.value.listActivePairedComputers()).length === 0
        )
          return
        yield* commitUsageBudgetSpentEntry(budgetSpentOf(entry)).pipe(
          Effect.provideService(Journal, journal.value),
        )
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A budget spend could not be recorded for the person's other computers.",
                { entryId: entry.entryId, cause },
              ),
        ),
      )
    return UserBudgetLedgerService.of(
      userBudgetLedgerLayerBase(database, (entry) =>
        Effect.sync(() => {
          runOutsideCommits(toOtherComputers(entry))
        }),
      ),
    )
  }),
)
