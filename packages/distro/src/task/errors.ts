import type { GatewayRecord } from "@outer/gate/contracts/common"
import type { PlaceCheckRefusal } from "@outer/gate/contracts/place"
import type { TaskBusyRefusalCode } from "@outer/gate/contracts/task-intake"
import { Cause, Data, Option, Schema } from "effect"

export class TaskVerbRejection extends Data.TaggedError("TaskVerbRejection")<{
  readonly reason:
    | "invalid_arguments"
    | "processes_running"
    | "nothing_merged"
    | "refused"
  readonly message: string
  readonly explanation: string
}> {}

type SchedulerErrorFields = {
  readonly message: string
  readonly module?: string
  readonly cause?: unknown
}

export class SchedulerPersistenceError extends Data.TaggedError(
  "SchedulerPersistenceError",
)<SchedulerErrorFields> {}

export class SchedulerReceiptConflictError extends Data.TaggedError(
  "SchedulerReceiptConflictError",
)<
  SchedulerErrorFields & {
    readonly conflictKind: string
  }
> {}

export class SchedulerCancellationError extends Data.TaggedError(
  "SchedulerCancellationError",
)<SchedulerErrorFields> {}

export class SchedulerBudgetError extends Data.TaggedError(
  "SchedulerBudgetError",
)<SchedulerErrorFields> {}

export class SchedulerLifecycleError extends Data.TaggedError(
  "SchedulerLifecycleError",
)<SchedulerErrorFields> {}

export class TaskAttemptAlreadyRunningError extends SchedulerLifecycleError {}

export class TaskQuestionRefusedError extends Data.TaggedError(
  "TaskQuestionRefusedError",
)<{
  readonly reason: "root_settled"
  readonly taskId: string
  readonly rootId: string
  readonly message: string
}> {}

export class SchedulerEntityNotFoundError extends Data.TaggedError(
  "SchedulerEntityNotFoundError",
)<SchedulerErrorFields> {}

export class SchedulerProviderDispatchError extends Data.TaggedError(
  "SchedulerProviderDispatchError",
)<SchedulerErrorFields> {}

export class SchedulerWaitTimeoutError extends Data.TaggedError(
  "SchedulerWaitTimeoutError",
)<SchedulerErrorFields> {}

export class SchedulerAttemptFailedError extends Data.TaggedError(
  "SchedulerAttemptFailedError",
)<SchedulerErrorFields> {}

export class SchedulerPlaceRefusedError extends Data.TaggedError(
  "SchedulerPlaceRefusedError",
)<{
  readonly reason: PlaceCheckRefusal["reason"]
  readonly refusal: PlaceCheckRefusal
  readonly message: string
  readonly taskId: string
}> {}

export class ModelCallUnknownError extends Data.TaggedError(
  "ModelCallUnknownError",
)<{
  readonly reason: "request_changed" | "response_unreadable"
  readonly message: string
  readonly taskId: string
  readonly entryId: string
  readonly turnIndex: number
}> {}

export class TaskSteeringRefusedError extends Data.TaggedError(
  "TaskSteeringRefusedError",
)<{
  readonly reason:
    | "steering_author_mismatch"
    | "task_settled"
    | "task_rewound"
    | typeof TaskBusyRefusalCode
  readonly message: string
  readonly taskId: string
  readonly actorTaskId: string
}> {}

export class TaskStopRefusedError extends Data.TaggedError(
  "TaskStopRefusedError",
)<{
  readonly reason: "not_started"
  readonly message: string
  readonly taskId: string
}> {}

interface SchedulerAttemptCompletionFailure<Failure> {
  readonly cause: Cause.Cause<Failure>
}

const SchedulerFailureDetailSchema = Schema.Struct({
  _tag: Schema.optional(Schema.String),
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
})

export function schedulerAttemptCompletionFailureFirstLine<Failure>(
  failure: SchedulerAttemptCompletionFailure<Failure>,
) {
  const found = Cause.findFail(failure.cause)
  if (found._tag === "Success") {
    const decoded = Schema.decodeUnknownOption(SchedulerFailureDetailSchema)(
      found.success.error,
    )
    if (Option.isSome(decoded)) {
      const tagged = decoded.value
      const detail =
        tagged.reason !== undefined && tagged.reason.length > 0
          ? tagged.reason
          : tagged.message !== undefined && tagged.message.length > 0
            ? tagged.message
            : undefined
      if (detail) {
        const label = tagged._tag ?? "SchedulerFailure"
        const code = tagged.code === undefined ? "" : ` (${tagged.code})`
        return `${label}${code}: ${detail}`.slice(0, 512)
      }
    }
  }
  const prettyCause = Cause.pretty(failure.cause)
  return (prettyCause.split("\n")[0] ?? prettyCause).slice(0, 512)
}

export class TaskShellTaggedError extends Data.TaggedError("TaskShellError")<{
  readonly message: string
  readonly module?: string
  readonly cause?: unknown
}> {}

export type TaskShellError =
  | TaskShellTaggedError
  | SchedulerPersistenceError
  | SchedulerReceiptConflictError
  | SchedulerCancellationError
  | SchedulerBudgetError
  | SchedulerLifecycleError
  | SchedulerEntityNotFoundError
  | SchedulerProviderDispatchError
  | SchedulerWaitTimeoutError
  | SchedulerAttemptFailedError
  | TaskSteeringRefusedError
  | ModelCallUnknownError
  | SchedulerPlaceRefusedError
  | Error
  | (GatewayRecord & { readonly _tag: string })
  | (GatewayRecord & { readonly message: string })

export function taskShellError(input: {
  readonly message: string
  readonly module?: string
  readonly cause?: unknown
}) {
  return new TaskShellTaggedError(input)
}
