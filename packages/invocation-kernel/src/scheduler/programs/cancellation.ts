import type { Attempt } from "@outer/gate/contracts/invocation"
import type {
  AttemptSettlement,
  TaskEvidenceRef,
  TaskView,
} from "@outer/gate/contracts/task"
import { Effect, Context as EffectContext, Layer } from "effect"

export type AttemptCancellationProgramApi = {
  readonly attemptsForTask: (input: {
    readonly attempts: ReadonlyArray<Attempt>
    readonly taskId: string
  }) => Effect.Effect<ReadonlyArray<Attempt>>
  readonly descendantTask: (input: {
    readonly allTask: ReadonlyArray<TaskView>
    readonly parentTaskId: string
  }) => Effect.Effect<ReadonlyArray<TaskView>>
  readonly interruptionSettlement: (input: {
    readonly attempt: Pick<Attempt, "sequence">
    readonly interruption: "canceled" | "failed" | "stopped"
    readonly failureClass?: NonNullable<AttemptSettlement["failureClass"]>
    readonly reason: string
    readonly recordedAt: string
    readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
    readonly resourceUsage: AttemptSettlement["resourceUsage"]
    readonly pausedBy?: {
      readonly taskId: string
      readonly commandKey: string
    }
  }) => Effect.Effect<AttemptSettlement>
}

function descendantTask(input: {
  readonly allTask: ReadonlyArray<TaskView>
  readonly parentTaskId: string
}) {
  return input.allTask.filter((task) =>
    (task.lineage ?? []).some(
      (lineage) =>
        lineage.relation === "parent" &&
        lineage.taskRef.kind === "task" &&
        lineage.taskRef.taskId === input.parentTaskId,
    ),
  )
}

export class AttemptCancellationProgram extends EffectContext.Service<
  AttemptCancellationProgram,
  AttemptCancellationProgramApi
>()("@outer/distro/AttemptCancellationProgram") {}

export const attemptCancellationProgramLayer = Layer.succeed(
  AttemptCancellationProgram,
  AttemptCancellationProgram.of({
    attemptsForTask: (input) =>
      Effect.succeed(
        input.attempts.filter((attempt) => attempt.taskId === input.taskId),
      ),
    descendantTask: (input) => Effect.succeed(descendantTask(input)),
    interruptionSettlement: (input) => {
      const sequence = input.attempt.sequence + 1
      const settlement: AttemptSettlement = {
        lifecycle: "terminal",
        terminalOutcome: {
          kind: input.interruption === "failed" ? "failed" : "canceled",
          summary:
            input.interruption === "canceled"
              ? `Interrupted by Task cancellation: ${input.reason}`
              : input.interruption === "stopped"
                ? `Stopped: ${input.reason}`
                : `Execution infrastructure failed: ${input.reason}`,
          recordedAt: input.recordedAt,
          evidenceRefs: input.evidenceRefs,
        },
        continuation: null,
        ...(input.failureClass ? { failureClass: input.failureClass } : {}),
        resourceUsage: input.resourceUsage,
        evidenceRefs: input.evidenceRefs,
        sequence,
        recordedAt: input.recordedAt,
      }
      return Effect.succeed(
        input.pausedBy === undefined
          ? settlement
          : { ...settlement, pausedBy: input.pausedBy },
      )
    },
  }),
)
