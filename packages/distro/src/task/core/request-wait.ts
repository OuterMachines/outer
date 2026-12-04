import type {
  Attempt,
  ProcessorAttemptOutput,
} from "@outer/gate/contracts/invocation"
import type { AttemptSettlement, TaskView } from "@outer/gate/contracts/task"
import { Effect, Option } from "effect"
import type { RequestTaskServiceApi } from "#outer/task/core/request-task"
import type { TaskTriggerEvent } from "@outer/gate/contracts/task-trigger"
import { usageLimitWaitEndedSummary } from "#outer/task/core/usage-limit-wait"
import { USAGE_LIMIT_TRIGGER } from "#outer/task/triggers/task-wait"
import type { TaskQueryApi } from "#outer/task/queries/service"

const WAIT_ENDED = {
  answered:
    "This run asked for an answer and ended before it came; the answer came, and the next Attempt carried on with it.",
  closed:
    "This run asked for an answer and ended before it came; the request closed without one, and the next Attempt carried on without it.",
} as const

type EndedWaitKind = keyof typeof WAIT_ENDED

const WAIT_ENDED_KINDS: ReadonlyArray<EndedWaitKind> = ["answered", "closed"]

export type EndedWait =
  | { readonly attemptId: string; readonly kind: "open" }
  | { readonly attemptId: string; readonly kind: EndedWaitKind }

export function endedWaitOf(
  upstream: Pick<TaskView, "external" | "settlement">,
): EndedWait | undefined {
  const external = upstream.external
  if (external === undefined || external.askingAttemptId === null)
    return undefined
  const attemptId = external.askingAttemptId
  if (upstream.settlement?.lifecycle !== "terminal")
    return { attemptId, kind: "open" }
  const result = upstream.settlement.externalResult
  return {
    attemptId,
    kind:
      result?.kind === "request" && result.outcome === "answered"
        ? "answered"
        : "closed",
  }
}

type EndedWaitClosing = {
  readonly outcome: "succeeded" | "failed"
  readonly summary: string
}

export function endedWaitClosing(
  waits: ReadonlyArray<EndedWait>,
): EndedWaitClosing | undefined {
  if (waits.length === 0 || waits.some((wait) => wait.kind === "open"))
    return undefined
  const kinds = new Set(waits.map((wait) => wait.kind))
  const kind = WAIT_ENDED_KINDS.find((candidate) => kinds.has(candidate))
  return kind === undefined
    ? undefined
    : { outcome: "succeeded", summary: WAIT_ENDED[kind] }
}

export function triggerWaitClosing(input: {
  readonly endedAt: string
  readonly heard: ReadonlyArray<{
    readonly authoredAt: string
    readonly trigger: { readonly key: string; readonly label: string }
    readonly value: { readonly outcome: string }
    readonly event: TaskTriggerEvent
  }>
}): EndedWaitClosing {
  const woke = input.heard
    .filter(
      (heard) =>
        heard.value.outcome === "fired" && heard.authoredAt >= input.endedAt,
    )
    .toSorted((left, right) => left.authoredAt.localeCompare(right.authoredAt))
    .at(0)
  if (woke === undefined)
    return {
      outcome: "succeeded",
      summary:
        "This run ended waiting for its triggers; a message came first, and the next Attempt carried on with it.",
    }
  if (
    woke.trigger.key === USAGE_LIMIT_TRIGGER &&
    woke.event.kind === "schedule"
  )
    return {
      outcome: "failed",
      summary: usageLimitWaitEndedSummary(woke.event.occurrenceAt),
    }
  if (woke.event.kind === "expired")
    return {
      outcome: "succeeded",
      summary: `This run ended waiting for ${woke.trigger.label}; the wait expired at ${woke.event.expiresAt} before it fired, and the next Attempt carried on without it.`,
    }
  return {
    outcome: "succeeded",
    summary: `This run ended waiting for ${woke.trigger.label}; it fired, and the next Attempt carried on from it.`,
  }
}

export function waitEndedSettlement(input: {
  readonly waiting: AttemptSettlement
  readonly closing: EndedWaitClosing
  readonly sequence: number
  readonly at: string
}): AttemptSettlement {
  return {
    ...input.waiting,
    lifecycle: "terminal",
    terminalOutcome: {
      kind: input.closing.outcome,
      summary: input.closing.summary,
      recordedAt: input.at,
      evidenceRefs: input.waiting.evidenceRefs,
    },
    continuation: null,
    ...(input.closing.outcome === "failed"
      ? { failureClass: "provider_transient" as const }
      : {}),
    sequence: input.sequence,
    recordedAt: input.at,
  }
}

export function holdSettlementOnExternalDependency(input: {
  readonly attempt: Pick<Attempt, "taskId" | "attemptId">
  readonly rootId: string
  readonly settlement: ProcessorAttemptOutput["settlement"]
  readonly queries: Pick<TaskQueryApi, "getTaskRecord" | "listDependsOnTaskIds">
  readonly requests?: Pick<RequestTaskServiceApi, "waitOnApprovalsAskedBy">
}) {
  return Effect.gen(function* () {
    if (
      input.settlement.lifecycle !== "terminal" ||
      input.settlement.terminalOutcome !== "succeeded"
    )
      return input.settlement
    if (input.requests !== undefined)
      yield* input.requests.waitOnApprovalsAskedBy({
        taskId: input.attempt.taskId,
        attemptId: input.attempt.attemptId,
        rootId: input.rootId,
      })
    if (
      (yield* input.queries.listDependsOnTaskIds(input.attempt.taskId))
        .length === 0
    )
      return input.settlement
    const task = yield* input.queries.getTaskRecord(input.attempt.taskId)
    if (Option.isNone(task)) return input.settlement
    const heard = new Set(
      (
        task.value.attempts.find(
          (attempt) => attempt.attemptId === input.attempt.attemptId,
        )?.dependencyResults ?? []
      ).map((result) => result.taskId),
    )
    for (const dependency of task.value.dependsOn) {
      if (heard.has(dependency.taskId)) continue
      const upstream = yield* input.queries.getTaskRecord(dependency.taskId)
      if (Option.isNone(upstream)) continue
      const external = upstream.value.external
      if (
        external?.askingTaskId === input.attempt.taskId &&
        external.askingAttemptId === input.attempt.attemptId
      ) {
        return {
          lifecycle: "waiting" as const,
          terminalOutcome: null,
          continuation: null,
        }
      }
    }
    return input.settlement
  })
}
