import { remainingTaskBudgets } from "#outer/task/resources/task-budgets"
import {
  ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
  type AttemptResourceCeilings,
  decodeAttemptResourceGrant,
} from "@outer/gate/contracts/invocation-resource-grant"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { Effect } from "effect"
import { SchedulerLifecycleError } from "#outer/task/errors"

const IDLE_TIMEOUT_MS = 2 * 60 * 1_000
const HEARTBEAT_INTERVAL_MS = 15_000

const CEILING_OF_METER = new Map<string, keyof AttemptResourceCeilings>([
  ["model.tokens", "modelTokens"],
  ["runtime.kernel_turns", "modelTurns"],
  ["model.provider_attempts", "modelProviderAttempts"],
  ["runtime.tool_calls", "toolCalls"],
])

type MutableCeilings = {
  -readonly [Key in keyof AttemptResourceCeilings]: AttemptResourceCeilings[Key]
}

function grantFailure(message: string, cause?: unknown) {
  return new SchedulerLifecycleError({
    message,
    module: "task.resources.attempt-grant",
    cause,
  })
}

function ceilingsOf(
  task: Pick<TaskRecord, "taskId" | "budgets" | "resources">,
) {
  return Effect.gen(function* () {
    const remaining = yield* remainingTaskBudgets(task)
    const ceilings: MutableCeilings = {}
    if (remaining.tokens !== undefined) ceilings.modelTokens = remaining.tokens
    if (remaining.turns !== undefined) ceilings.modelTurns = remaining.turns
    if (remaining.time !== undefined)
      ceilings.wallClockMs = Math.floor(remaining.time * 1000)
    for (const budget of task.resources.budgets) {
      const key = CEILING_OF_METER.get(budget.meter)
      if (key === undefined) continue
      if (!Number.isSafeInteger(budget.limit) || budget.limit < 0)
        return yield* grantFailure(
          `Task resource budget ${budget.meter} must be a non-negative safe integer.`,
          { taskId: task.taskId, budget },
        )
      ceilings[key] = Math.min(ceilings[key] ?? budget.limit, budget.limit)
    }
    return ceilings
  })
}

function activeGrantScope(
  task: Pick<TaskRecord, "authority">,
  grantId: string,
  at: string,
) {
  const matches = task.authority.grants.filter(
    (grant) => grant.grantId === grantId,
  )
  const grant = matches[0]
  if (matches.length !== 1 || grant === undefined) return []
  if (grant.expiresAt === undefined || grant.expiresAt === null)
    return [grant.scope]
  return Date.parse(grant.expiresAt) > Date.parse(at) ? [grant.scope] : []
}

function sortedOnce(values: ReadonlyArray<string>) {
  return [...new Set(values)].sort()
}

export function attemptResourceGrantOf(input: {
  readonly task: Pick<
    TaskRecord,
    "taskId" | "budgets" | "resources" | "authority" | "identity" | "rootRef"
  >
  readonly grantId: string
  readonly attemptId: string
  readonly authorityRefs: ReadonlyArray<string>
  readonly capabilityCeiling: ReadonlyArray<string>
  readonly requestedDeadlineAt: string | null
  readonly cancellationRef: string
  readonly issuedAt: string
  readonly requestedCeilings?: {
    readonly modelTokens?: number | undefined
    readonly wallClockMs?: number
  }
}) {
  return Effect.gen(function* () {
    const bounded = yield* ceilingsOf(input.task)
    const ceilings: MutableCeilings = { ...bounded }
    if (input.requestedCeilings?.modelTokens !== undefined)
      ceilings.modelTokens = Math.min(
        ceilings.modelTokens ?? input.requestedCeilings.modelTokens,
        input.requestedCeilings.modelTokens,
      )
    if (input.requestedCeilings?.wallClockMs !== undefined)
      ceilings.wallClockMs = Math.min(
        ceilings.wallClockMs ?? input.requestedCeilings.wallClockMs,
        input.requestedCeilings.wallClockMs,
      )
    const authorityRefs = sortedOnce(input.authorityRefs)
    const deadlines =
      ceilings.wallClockMs === undefined
        ? []
        : [Date.parse(input.issuedAt) + ceilings.wallClockMs]
    if (input.requestedDeadlineAt !== null)
      deadlines.push(Date.parse(input.requestedDeadlineAt))
    return yield* Effect.try({
      try: () =>
        decodeAttemptResourceGrant({
          schemaVersion: ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
          grantId: input.grantId,
          subleaseId: `invocation-resource-sublease:${input.attemptId}`,
          taskResourceRoot: {
            kind: "task_resource_root",
            rootRef: input.task.rootRef,
            taskRef: { kind: "task", taskId: input.task.taskId },
            owner: {
              personId: input.task.identity.personId,
              spaceId: input.task.identity.spaceId,
            },
          },
          attemptRef: {
            kind: "attempt",
            taskId: input.task.taskId,
            attemptId: input.attemptId,
          },
          authorityRefs,
          ceilings,
          capabilityCeiling: sortedOnce([
            ...input.capabilityCeiling,
            ...authorityRefs.flatMap((grantId) =>
              activeGrantScope(input.task, grantId, input.issuedAt),
            ),
          ]),
          timing: {
            idleTimeoutMs: Math.max(
              1,
              Math.min(
                IDLE_TIMEOUT_MS,
                ceilings.wallClockMs ?? IDLE_TIMEOUT_MS,
              ),
            ),
            heartbeatIntervalMs: Math.min(
              HEARTBEAT_INTERVAL_MS,
              Math.max(1, ceilings.wallClockMs ?? HEARTBEAT_INTERVAL_MS),
            ),
          },
          issuedAt: input.issuedAt,
          deadlineAt:
            deadlines.length === 0
              ? null
              : new Date(Math.min(...deadlines)).toISOString(),
          cancellationRef: input.cancellationRef,
          reservationRefs: [],
          debitRefs: [],
        }),
      catch: (cause) =>
        grantFailure("The Attempt's grant could not be issued.", cause),
    })
  })
}
