import type { JournalPersonAuthor } from "#outer/journal/journal-service"
import type { TaskWhenBusy } from "@outer/gate/contracts/task-intake"
import type { TurnSender } from "@outer/gate/contracts/turn-from"
import type { AttemptStartInput } from "@outer/gate/contracts/invocation"

import type {
  AuthoredSubmission,
  TaskEvidenceRef,
  TaskOrigin,
  TaskView,
} from "@outer/gate/contracts/task"
import type { WorkspaceAuthorityService } from "@outer/services/workspace"
import type { ProductDistributionService } from "#outer/distribution/product-distribution"
import type { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { Effect, Context as EffectContext, Layer, Schema } from "effect"
import type { TaskCallableInvocationOutput } from "@outer/invocation-kernel/scheduler/contracts"
import type { AttemptEmissionClass } from "@outer/gate/contracts/emission"
import type { PublishedCallable } from "@outer/services/tool"
import type { LiveAttempt } from "#outer/execution-core/live-attempt"
import type { EventAccepted } from "#outer/execution-core/accept"

export type TaskPublishedCallableInvocationInput = {
  readonly live: LiveAttempt
  readonly canPlanJobs: boolean
  readonly callable: PublishedCallable
  readonly arguments: AttemptStartInput["input"]
  readonly toolCallId?: string
  readonly emissionClass: AttemptEmissionClass
}

export type TaskSteeringAsk = "rebase" | "question"

export const TaskSteeringDeliveredSchema = Schema.Struct({
  commandId: Schema.String.check(Schema.isMinLength(1)),
  payload: Schema.Json,
})
export type TaskSteeringDelivered = Schema.Schema.Type<
  typeof TaskSteeringDeliveredSchema
>

export { TaskCallableInvocationOutputSchema } from "@outer/invocation-kernel/scheduler/contracts"
export type { TaskCallableInvocationOutput } from "@outer/invocation-kernel/scheduler/contracts"

export {
  ExecutionSurfaceSelectionService,
  type ExecutionSurfaceSelectionServiceApi,
} from "#outer/execution-host/surface-selection-service"
import * as Crypto from "@outer/utils/crypto"

export type TaskCallableInvocationServiceApi = {
  readonly invokePublished: (
    input: TaskPublishedCallableInvocationInput,
  ) => Effect.Effect<
    TaskCallableInvocationOutput,
    import("#outer/task/errors").TaskShellError
  >
}

export class TaskCallableInvocationService extends EffectContext.Service<
  TaskCallableInvocationService,
  TaskCallableInvocationServiceApi
>()("@outer/distro/TaskCallableInvocationService") {}

export const taskCallableInvocationUnavailableLayer = Layer.succeed(
  TaskCallableInvocationService,
  TaskCallableInvocationService.of({
    invokePublished: (input) =>
      Effect.fail(
        new Error(
          `No Task callable executor is configured for ${input.callable.address}.`,
        ),
      ),
  }),
)

export type ForwardedFrom = {
  readonly taskId: string
  readonly turnId: string
  readonly sentAt: string
}

export type ForwardedMessage = {
  readonly from: ForwardedFrom
  readonly text: string
}

export type MessageInput = {
  readonly actorTaskId: string
  readonly from?: TurnSender
  readonly steeredBy?: JournalPersonAuthor
  readonly forwardedFrom?: ForwardedFrom
  readonly forwarded?: ReadonlyArray<ForwardedMessage>
  readonly forwardedNote?: string
  readonly passesOnFiles?: false
  readonly asks?: TaskSteeringAsk
  readonly delivered?: TaskSteeringDelivered
  readonly authorityRefs?: ReadonlyArray<string>
  readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
  readonly guidance: string
  readonly submission?: AuthoredSubmission
  readonly origin?: TaskOrigin
  readonly taskId: string
  readonly commandKey: string
  readonly requestedAt: string
  readonly targetAttemptId?: string
  readonly whenBusy?: TaskWhenBusy
  readonly heldWhileStopped?: true
  readonly files?: ReadonlyArray<
    import("#outer/conversation/turn-attachments").MessageFile
  >
  readonly keepsFiles?: Effect.Effect<void, Error>
  readonly recordsWith?: Effect.Effect<void, Error>
}

export type MessageAccepted = {
  readonly kind: "started" | "steered" | "queued" | "held" | "replayed"
  readonly turnId: string
}

export type AttemptSchedulerAdmissionRequirements =
  | Crypto.Crypto
  | ProductDistributionService
  | LoadedPlugins
  | WorkspaceAuthorityService

export type IdleCompaction =
  | {
      readonly kind: "compacted"
      readonly harness: string
      readonly reopened: boolean
    }
  | {
      readonly kind: "skipped"
      readonly reason: "no_session" | "no_place" | "busy" | "unavailable"
    }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "abandoned" }

export type AttemptSchedulerServiceApi = {
  readonly shutdown: () => Effect.Effect<void>
  readonly compactIdleConversation: (input: {
    readonly taskId: string
  }) => Effect.Effect<IdleCompaction>
  readonly warmSpacePlan: (input: {
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<void>
  readonly prepareIdleShutdown?: () => Effect.Effect<
    boolean,
    import("#outer/task/errors").TaskShellError
  >
  readonly acceptLateEntries: <E>(input: {
    readonly taskId: string
    readonly unanswered: ReadonlyArray<{
      readonly turnId: string
      readonly whenBusy: TaskWhenBusy
    }>
    readonly record: (turnId: string) => Effect.Effect<void, E>
  }) => Effect.Effect<void, E | import("#outer/task/errors").TaskShellError>
  readonly recordTaskCancellation: (input: {
    readonly taskId: string
    readonly commandKey: string
    readonly reason: string
    readonly requestedAt: string
    readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
  }) => Effect.Effect<
    void,
    import("#outer/task/errors").TaskShellError,
    Crypto.Crypto
  >
  readonly cancelTask: (input: {
    readonly taskId: string
    readonly reason: string
    readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
    readonly commandKey?: string
  }) => Effect.Effect<
    TaskView,
    import("#outer/task/errors").TaskShellError,
    Crypto.Crypto
  >
  readonly interruptTask: (input: {
    readonly stopJobs?: boolean
    readonly taskId: string
    readonly reason: string
    readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
    /** Stable identity for restart-safe recorded interruption. */
    readonly commandKey: string
    /** Stable receipt time paired with `commandKey`. */
    readonly requestedAt: string
    readonly attemptId?: string
  }) => Effect.Effect<
    TaskView,
    | import("#outer/task/errors").TaskShellError
    | import("#outer/task/errors").TaskStopRefusedError,
    Crypto.Crypto
  >
  /**
   * Cancels exactly one named Invocation of a Task. It never cancels the Task
   * and never touches a sibling Invocation: Task-granularity cancellation is
   * `cancelTask`, and the two are not interchangeable.
   */
  readonly cancelAttempt: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly reason: string
    readonly commandKey: string
  }) => Effect.Effect<
    TaskView,
    import("#outer/task/errors").TaskShellError,
    Crypto.Crypto
  >
  readonly accept: (
    input: MessageInput,
  ) => Effect.Effect<
    MessageAccepted,
    import("#outer/task/errors").TaskShellError,
    AttemptSchedulerAdmissionRequirements
  >
  readonly queueBeforeStart: (
    input: MessageInput,
  ) => Effect.Effect<void, import("#outer/task/errors").TaskShellError>
  readonly acceptEvent: <E>(input: {
    readonly taskId: string
    readonly event: string
    readonly wakesItsWait?: boolean
    readonly record: Effect.Effect<void, E>
  }) => Effect.Effect<
    EventAccepted,
    import("#outer/task/errors").TaskShellError | E
  >
  readonly startHeldByCrash: (
    taskId: string,
  ) => Effect.Effect<boolean, import("#outer/task/errors").TaskShellError>
  readonly pauseForAway: (
    reason: string,
    taskIds: ReadonlySet<string>,
  ) => Effect.Effect<{
    readonly stopped: number
    readonly failed: ReadonlySet<string>
  }>
  readonly resumeAfterAway: (
    taskIds?: ReadonlyArray<string>,
  ) => Effect.Effect<number>
  readonly endWorkTakenOver: (
    taskIds: ReadonlyArray<string>,
    lost: string | ReadonlySet<string>,
  ) => Effect.Effect<number>
  readonly endWorkRemovedHere: (personId: string) => Effect.Effect<number>
  readonly cutOffTakenOver: (input: {
    readonly taskId: string
    readonly from: string
    readonly unwoken?: true
  }) => Effect.Effect<boolean>
  readonly cutOffLeftBehind: (taskId: string) => Effect.Effect<boolean>
  readonly carryOnNoMore: (taskId: string) => Effect.Effect<boolean>
  readonly wakingAfterAway: (taskId: string) => Effect.Effect<boolean>
  readonly restartTask: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly guidance: string
    readonly commandKey: string
    readonly requestedAt: string
    readonly afterCallResult?: true
  }) => Effect.Effect<
    void,
    import("#outer/task/errors").TaskShellError,
    AttemptSchedulerAdmissionRequirements
  >
  readonly release: (input: {
    readonly taskIds: ReadonlyArray<string>
  }) => Effect.Effect<
    void,
    import("#outer/task/errors").TaskShellError,
    AttemptSchedulerAdmissionRequirements
  >
}

export class AttemptSchedulerService extends EffectContext.Service<
  AttemptSchedulerService,
  AttemptSchedulerServiceApi
>()("@outer/distro/AttemptSchedulerService") {}
