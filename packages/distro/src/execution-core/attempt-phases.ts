import type { GatewayEventBusApi } from "@outer/gate/contracts/event-bus"
import {
  RUNTIME_EVENT_TASK_ATTEMPT_PHASE,
  type TaskAttemptPhaseChanged,
} from "@outer/gate/contracts/runtime-rpc"
import type {
  TaskAttemptPhase,
  TaskLandingNote,
  TaskView,
} from "@outer/gate/contracts/task"
import { Cause, Effect } from "effect"
import { createRuntimeEvent } from "#outer/runtime/events"

export type AttemptPhases = {
  readonly launching: (attemptId: string) => void
  readonly ended: (attemptId: string) => void
  readonly of: (attemptId: string) => TaskAttemptPhase | undefined
  readonly unrecorded: (attemptId: string, reason: string | null) => void
  readonly unrecordedOf: (attemptId: string) => string | undefined
  readonly mergeHeld: (
    taskId: string,
    note: Extract<TaskLandingNote, { readonly kind: "merge_waiting" }> | null,
  ) => void
  readonly mergeHeldOf: (taskId: string) => TaskLandingNote | undefined
  readonly working: (attempt: {
    readonly taskId: string
    readonly attemptId: string
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<void>
}

export function makeAttemptPhases(
  publish:
    | GatewayEventBusApi["publish"]
    | NonNullable<GatewayEventBusApi["publishTransient"]>
    | undefined,
): AttemptPhases {
  const phases = new Map<string, TaskAttemptPhase>()
  const unrecorded = new Map<string, string>()
  const mergesHeld = new Map<string, TaskLandingNote>()
  return {
    launching: (attemptId) => {
      phases.set(attemptId, "launching")
    },
    ended: (attemptId) => {
      phases.delete(attemptId)
    },
    of: (attemptId) => phases.get(attemptId),
    unrecorded: (attemptId, reason) => {
      if (reason === null) unrecorded.delete(attemptId)
      else unrecorded.set(attemptId, reason)
    },
    unrecordedOf: (attemptId) => unrecorded.get(attemptId),
    mergeHeld: (taskId, note) => {
      if (note === null) mergesHeld.delete(taskId)
      else mergesHeld.set(taskId, note)
    },
    mergeHeldOf: (taskId) => mergesHeld.get(taskId),
    working: (attempt) =>
      Effect.suspend(() => {
        if (phases.get(attempt.attemptId) !== "launching") return Effect.void
        phases.set(attempt.attemptId, "working")
        unrecorded.delete(attempt.attemptId)
        if (publish === undefined) return Effect.void
        const changed: TaskAttemptPhaseChanged = {
          taskId: attempt.taskId,
          attemptId: attempt.attemptId,
          phase: "working",
        }
        return publish(
          createRuntimeEvent({
            personId: attempt.personId,
            spaceId: attempt.spaceId,
            type: RUNTIME_EVENT_TASK_ATTEMPT_PHASE,
            source: "execution-core",
            properties: changed,
          }),
        ).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "An Attempt's phase could not be published; its Task view still shows it.",
                  { attemptId: attempt.attemptId, cause },
                ),
          ),
        )
      }),
  }
}

export function runningAttemptPhase(
  task: Pick<TaskView, "attempts">,
  phases: AttemptPhases,
): TaskAttemptPhase | undefined {
  const latest = task.attempts.at(-1)
  return latest === undefined ||
    latest.status !== "running" ||
    latest.waiting !== undefined
    ? undefined
    : phases.of(latest.attemptId)
}

export function withAttemptPhase(task: TaskView, phases: AttemptPhases) {
  const phase = runningAttemptPhase(task, phases)
  const latest = task.attempts.at(-1)
  const statement =
    latest?.status === "running"
      ? phases.unrecordedOf(latest.attemptId)
      : undefined
  const endUnrecorded = statement === undefined ? undefined : { statement }
  const held = phases.mergeHeldOf(task.taskId)
  const landing =
    held === undefined ||
    task.landing?.some((note) => note.kind === "merge_waiting") === true
      ? task.landing
      : [...(task.landing ?? []), held]
  const attempts =
    phase === undefined && endUnrecorded === undefined
      ? task.attempts
      : task.attempts.map((attempt, index) =>
          index === task.attempts.length - 1
            ? { ...attempt, phase, endUnrecorded }
            : attempt,
        )
  return attempts === task.attempts && landing === task.landing
    ? task
    : { ...task, attempts, landing }
}
