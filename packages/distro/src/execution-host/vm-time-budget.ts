import { taskAlwaysOn } from "@outer/gate/contracts/space-places"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { Clock, Duration, Effect } from "effect"
import type { ProviderCredentialCatalogApi } from "#outer/credentials/provider-credential-catalog"
import type { UserBudgetLedgerServiceApi } from "#outer/task/resources/user-budget-ledger"
import {
  USER_DAILY_USD_MICROS_METER,
  USER_DAILY_VM_SECONDS_METER,
} from "#outer/task/resources/user-budget-policy"
import type { UserBudgetPolicyServiceApi } from "#outer/task/resources/user-budget-policy-service"

const LONGEST_METERING_STEP_SECONDS = 60
const ALWAYS_ON_METERING_STEP_SECONDS = 15 * 60

export function vmMeteringStepSeconds(task: Pick<TaskRecord, "metadata">) {
  return taskAlwaysOn(task)
    ? ALWAYS_ON_METERING_STEP_SECONDS
    : LONGEST_METERING_STEP_SECONDS
}

type VmTimeBudgetInput = {
  readonly actingPersonId: string
  readonly spaceId: string
  readonly connectionPerson:
    | ProviderCredentialCatalogApi["connectionPerson"]
    | undefined
  readonly taskId: string
  readonly attemptId: string
  readonly priceMicrosPerHour: number
  readonly stepSeconds: number
  readonly ledger: UserBudgetLedgerServiceApi
  readonly policies: UserBudgetPolicyServiceApi
  readonly stop: (reason: string) => Effect.Effect<void>
  readonly clock: VmTimeClock
}

type VmTimeClock = { meteredUntil: number }

export function makeVmTimeClocks() {
  const clocks = new Map<
    string,
    { readonly clock: VmTimeClock; meters: number }
  >()
  return (instance: string) =>
    Effect.acquireRelease(
      Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
          const held = clocks.get(instance) ?? {
            clock: { meteredUntil: now },
            meters: 0,
          }
          held.meters += 1
          clocks.set(instance, held)
          return held.clock
        }),
      ),
      () =>
        Effect.sync(() => {
          const held = clocks.get(instance)
          if (held === undefined) return
          held.meters -= 1
          if (held.meters === 0) clocks.delete(instance)
        }),
    )
}

function vmTimeBudgetExhausted(input: {
  readonly meter: string
  readonly limit: number
}) {
  return input.meter === USER_DAILY_VM_SECONDS_METER
    ? `Today's VM time budget (${input.limit} seconds) is used up, so this Attempt was stopped. Raise "vm.seconds" in settings.json or continue it tomorrow.`
    : `Today's spending budget (${input.limit} micro-dollars) is used up by VM time, so this Attempt was stopped. Raise "billing.usd_micros" in settings.json or continue it tomorrow.`
}

export function meterVmTime(input: VmTimeBudgetInput) {
  return Effect.gen(function* () {
    const personId =
      input.connectionPerson === undefined
        ? input.actingPersonId
        : yield* input.connectionPerson({
            spaceId: input.spaceId,
            actingPersonId: input.actingPersonId,
          })
    const subject = {
      personId,
      actingPersonId: input.actingPersonId,
      taskId: input.taskId,
      attemptId: input.attemptId,
    }
    const limitOf = (meter: string) =>
      input.policies.resolveLimit({ personId, meter })
    const spend = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const from = input.clock.meteredUntil
      const seconds = Math.floor((now - from) / 1000)
      if (seconds <= 0) return null
      input.clock.meteredUntil = from + seconds * 1000
      const at = new Date(now)
      const vmLimit = yield* limitOf(USER_DAILY_VM_SECONDS_METER)
      const time = yield* input.ledger.spend({
        subject: { ...subject, source: "vm_time" },
        meter: USER_DAILY_VM_SECONDS_METER,
        amount: seconds,
        limit: vmLimit,
        at,
      })
      if (time.status === "budget_exhausted" && vmLimit !== null)
        return vmTimeBudgetExhausted({
          meter: USER_DAILY_VM_SECONDS_METER,
          limit: vmLimit,
        })
      const micros = Math.ceil((input.priceMicrosPerHour * seconds) / 3600)
      if (micros === 0) return null
      const usdLimit = yield* limitOf(USER_DAILY_USD_MICROS_METER)
      const spent = yield* input.ledger.spend({
        subject: { ...subject, source: "vm_usd_spend" },
        meter: USER_DAILY_USD_MICROS_METER,
        amount: micros,
        limit: usdLimit,
        at,
      })
      return spent.status === "budget_exhausted" && usdLimit !== null
        ? vmTimeBudgetExhausted({
            meter: USER_DAILY_USD_MICROS_METER,
            limit: usdLimit,
          })
        : null
    })
    const remainingSeconds = Effect.gen(function* () {
      const limit = yield* limitOf(USER_DAILY_VM_SECONDS_METER)
      if (limit === null) return null
      const used = yield* input.ledger.used({
        personId,
        meter: USER_DAILY_VM_SECONDS_METER,
      })
      return { limit, remaining: Math.max(0, limit - used) }
    })
    const spendingLeft = Effect.gen(function* () {
      if (input.priceMicrosPerHour <= 0) return null
      const limit = yield* limitOf(USER_DAILY_USD_MICROS_METER)
      const remaining = yield* input.ledger.remaining({
        personId,
        meter: USER_DAILY_USD_MICROS_METER,
        limit,
      })
      return limit === null || remaining === null ? null : { limit, remaining }
    })
    const metering = Effect.gen(function* () {
      for (;;) {
        const spending = yield* spendingLeft
        if (spending !== null && spending.remaining === 0)
          return yield* input.stop(
            vmTimeBudgetExhausted({
              meter: USER_DAILY_USD_MICROS_METER,
              limit: spending.limit,
            }),
          )
        const budget = yield* remainingSeconds
        if (budget !== null && budget.remaining === 0)
          return yield* input.stop(
            vmTimeBudgetExhausted({
              meter: USER_DAILY_VM_SECONDS_METER,
              limit: budget.limit,
            }),
          )
        yield* Effect.sleep(
          Duration.seconds(
            budget === null
              ? input.stepSeconds
              : Math.min(input.stepSeconds, budget.remaining),
          ),
        )
        const exhausted = yield* spend
        if (exhausted !== null) return yield* input.stop(exhausted)
      }
    })
    return yield* metering.pipe(
      Effect.onInterrupt(() => spend.pipe(Effect.ignore)),
    )
  })
}
