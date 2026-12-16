import {
  Context,
  Data,
  type Deferred,
  type Duration,
  type Effect,
  Schema,
  type Scope,
} from "effect"
import type { AttemptPhases } from "#outer/execution-core/attempt-phases"
import type { AttemptPlan, PlannedAttempt } from "#outer/execution-core/plan"
import {
  ATTEMPT_OUTCOMES,
  INPUT_KINDS,
  INPUT_STATES,
  type HARNESS_SESSION_ORIGINS,
  type WAITING_REASONS,
} from "#outer/execution-core/schema"

const AttemptOutcomeSchema = Schema.Literals(ATTEMPT_OUTCOMES)
export type AttemptOutcome = typeof AttemptOutcomeSchema.Type

export type ExecutorOutcome = Extract<
  AttemptOutcome,
  "succeeded" | "waiting" | "failed" | "could-not-start"
>

export type CoreEndedOutcome = Extract<
  AttemptOutcome,
  "stopped" | "canceled" | "crashed" | "failed" | "could-not-start"
>

export type ConsumedInputKind = (typeof INPUT_KINDS)[number]

export type InputState = (typeof INPUT_STATES)[number]

export type ConsumedInput = {
  readonly kind: ConsumedInputKind
  readonly ref: string
}

export type DependencyRow = {
  readonly dependentTaskId: string
  readonly sourceTaskId: string
  readonly deadline: string | null
  readonly createdAt: string
}

export type ReleasedOutcome = "succeeded" | "failed" | "canceled"

export type ReleasedResult = {
  readonly sourceTaskId: string
  readonly ref: string
  readonly outcome: ReleasedOutcome
}

export type StartGate = {
  readonly sourceTaskId: string
  readonly result: ReleasedResult | null
  readonly consumed: boolean
  readonly returnQueued: boolean
  readonly wakesOwn: boolean
  readonly commandChild: boolean
}

export type ReleaseView = {
  readonly taskId: string
  readonly closedAs: ReleasedOutcome | null
  readonly held: boolean
  readonly wakesEach: boolean
  readonly attempted: boolean
  readonly parentTaskId: string | null
  readonly startsFromGates: boolean
  readonly gates: ReadonlyArray<StartGate>
}

export type OwnStep =
  | { readonly kind: "none" }
  | { readonly kind: "closed" }
  | {
      readonly kind: "start"
      readonly inputs: ReadonlyArray<ConsumedInput>
    }
  | { readonly kind: "cancel-children"; readonly reason: string }

export type ReleasedStart = {
  readonly attemptId: string
  readonly plan: AttemptPlan
  readonly results: ReadonlyArray<ConsumedInput>
}

export const GrantToolsSchema = Schema.Array(Schema.String)
export const GrantFoldersSchema = Schema.Array(
  Schema.Struct({
    folderId: Schema.String,
    mode: Schema.Literals(["read", "edit"]),
  }),
)
export const GrantBudgetsSchema = Schema.Array(
  Schema.Struct({ name: Schema.String, limit: Schema.Number }),
)

export const GrantAuthorityRefsSchema = Schema.Array(Schema.String)

export type GrantPlan = {
  readonly grantId: string
  readonly tools: typeof GrantToolsSchema.Type
  readonly folders: typeof GrantFoldersSchema.Type
  readonly modelRoute: string | null
  readonly budgets: typeof GrantBudgetsSchema.Type
  readonly authorityRefs: typeof GrantAuthorityRefsSchema.Type
}

export type GrantRow = GrantPlan & {
  readonly attemptId: string
  readonly issuedAt: string
}

export type AttemptRow = {
  readonly attemptId: string
  readonly taskId: string
  readonly number: number
  readonly placeId: string | null
  readonly executorId: string | null
  readonly modelId: string | null
  readonly effort: string | null
  readonly speed: string | null
  readonly goalRevision: string | null
  readonly account: string | null
  readonly computerId: string
  readonly promptRef: string | null
  readonly grantId: string | null
  readonly startedAt: string
  readonly resumedAt: string | null
  readonly endedAt: string | null
  readonly outcome: AttemptOutcome | null
  readonly resultRef: string | null
}

export const InstanceProcessSchema = Schema.Union([
  Schema.Struct({
    processId: Schema.Int,
    birth: Schema.String,
  }),
  Schema.Struct({ guestProcessId: Schema.Int }),
])
export type InstanceProcess = typeof InstanceProcessSchema.Type

export type InstanceRecord = {
  readonly instanceId: string
  readonly harness: string
  readonly configurationDigest: string | null
  readonly keptForTaskId: string | null
  readonly pool: string | null
  readonly processes: ReadonlyArray<InstanceProcess>
}

export type InstanceLease = InstanceRecord & {
  readonly placeId: string
  readonly reused: boolean
}

export type InstanceRow = InstanceRecord & {
  readonly liveAttemptId: string | null
  readonly lastUsedAt: string
}

export type WaitingReason = (typeof WAITING_REASONS)[number]

export type HarnessSessionOrigin = (typeof HARNESS_SESSION_ORIGINS)[number]

export type HeldUnder = {
  readonly taskId: string
  readonly closed: boolean
  readonly budget?: true
}

export type TurnGates = {
  readonly gatesWait: boolean
  readonly askRefused: boolean
}

export type TurnAdmission = {
  readonly spaceId: string
  readonly closed: boolean
  readonly archived: boolean
  readonly takesSteers: boolean
  readonly gates: Effect.Effect<TurnGates, ExecutionCoreTaskError>
}

export type Acquired =
  | {
      readonly kind: "instance"
      readonly instance: InstanceLease
      readonly computerId: string
      readonly plan: PlannedAttempt | null
    }
  | { readonly kind: "waiting"; readonly reason: WaitingReason }
  | {
      readonly kind: "refused"
      readonly placeId: string
      readonly reason: string
    }
  | { readonly kind: "elsewhere"; readonly computerId: string }

export type Placement = {
  readonly refused: ReadonlyArray<{
    readonly placeId: string
    readonly reason: string
  }>
  readonly pinned: string | null
  readonly fromCommit: boolean
}

export type AttemptKey = {
  readonly taskId: string
  readonly attemptId: string
}

export type WaitingAttempt = AttemptKey & {
  readonly reason: WaitingReason
  readonly acceptedAt: string
  readonly resumes?: { readonly waitingSince: number }
}

export type Gathered = {
  readonly changed: boolean
}

export type Settled = {
  readonly attempt: AttemptRow
  readonly gathered: Gathered
  readonly at: string
}

export type SubtreeTask = {
  readonly taskId: string
  readonly parentTaskId: string
  readonly detached: boolean
  readonly crashed: boolean
  readonly done: boolean
  readonly inParentWorkspace: boolean
  readonly adoptedCommand: boolean
}

export type EndedBy = {
  readonly taskId: string
  readonly key: string
}

export type AttemptEnded = {
  readonly taskId: string
  readonly attempt: AttemptRow | null
  readonly outcome: CoreEndedOutcome
  readonly stopJobs?: boolean
  readonly reason: string
  readonly by: EndedBy
  readonly at: string
  readonly startsAgain?: true
}

export type HandIn = {
  readonly attempt: AttemptRow
  readonly results: ReadonlyArray<ReleasedResult>
}

export type ReleasedAfter = {
  readonly handIns: ReadonlyArray<HandIn>
  readonly touched: ReadonlyArray<string>
}

export type CutOffCallKind = "ran" | "interrupted" | "not-started"

export type CutOffCall = {
  readonly toolCallId: string
  readonly name: string
  readonly kind: CutOffCallKind
  readonly said?: string
}

export class ExecutionCoreStoreError extends Data.TaggedError(
  "ExecutionCoreStoreError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class ExecutionCoreTaskError extends Data.TaggedError(
  "ExecutionCoreTaskError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class ExecutionCorePlaceError extends Data.TaggedError(
  "ExecutionCorePlaceError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class ExecutionCoreExecutorRefused extends Data.TaggedError(
  "ExecutionCoreExecutorRefused",
)<{
  readonly code: string
  readonly message: string
}> {}

export class ExecutionCoreCannotResume extends Data.TaggedError(
  "ExecutionCoreCannotResume",
)<{
  readonly message: string
}> {}

type ExecutionCoreRefusalReason =
  | "attempt_ended"
  | "unknown_attempt"
  | "task_closed"
  | "not_started"

export class ExecutionCoreRefusal extends Data.TaggedError(
  "ExecutionCoreRefusal",
)<{
  readonly reason: ExecutionCoreRefusalReason
  readonly taskId: string | null
  readonly attemptId: string | null
  readonly message: string
}> {}

export function attemptEndedRefusal(attempt: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return new ExecutionCoreRefusal({
    reason: "attempt_ended",
    taskId: attempt.taskId,
    attemptId: attempt.attemptId,
    message: `Attempt ${attempt.attemptId} of Task ${attempt.taskId} already has its outcome.`,
  })
}

export function unknownAttemptRefusal(attemptId: string) {
  return new ExecutionCoreRefusal({
    reason: "unknown_attempt",
    taskId: null,
    attemptId,
    message: `Attempt ${attemptId} is not recorded.`,
  })
}

export type AttemptRecorder = <A, E>(
  append: Effect.Effect<A, E>,
) => Effect.Effect<
  RecordResult<A>,
  E | ExecutionCoreStoreError | ExecutionCoreTaskError
>

export type RecordResult<A> =
  | { readonly kind: "recorded"; readonly value: A }
  | { readonly kind: "dropped" }

export type TurnResult = {
  readonly outcome: ExecutorOutcome | "cut-off" | "start-again"
  readonly repeats?: true
  readonly startAgainInMs?: number
  readonly keepsInstance?: true
  readonly reason: string | null
  readonly resultRef: string | null
  readonly gather: Effect.Effect<Gathered, ExecutionCoreTaskError>
  readonly aggregate: (
    settled: Settled,
  ) => Effect.Effect<void, ExecutionCoreTaskError>
}

export type ExecutorTurn = {
  readonly attempt: AttemptRow
  readonly grant: GrantRow
  readonly instance: InstanceLease
  readonly record: AttemptRecorder
  readonly opened: Effect.Effect<void>
}

export type CommittedAttempt = {
  readonly attempt: AttemptRow
  readonly grant: GrantRow
}

export type ResumedSession = {
  readonly continuation: string
}

export class ExecutionCoreCommit extends Context.Service<
  ExecutionCoreCommit,
  {
    readonly commit: <A, E, R>(
      taskIds: ReadonlyArray<string>,
      body: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | ExecutionCoreTaskError, R>
  }
>()("@outer/distro/ExecutionCoreCommit") {}

export class ExecutionCoreTasks extends Context.Service<
  ExecutionCoreTasks,
  {
    readonly ended: (
      ended: AttemptEnded,
    ) => Effect.Effect<void, ExecutionCoreTaskError | ExecutionCoreRefusal>
    readonly settleDone: (input: {
      readonly taskId: string
      readonly reason: string
    }) => Effect.Effect<void, ExecutionCoreTaskError>
    readonly view: (
      taskId: string,
    ) => Effect.Effect<ReleaseView | null, ExecutionCoreTaskError>
    readonly decide: (
      taskId: string,
    ) => Effect.Effect<OwnStep, ExecutionCoreTaskError>
    readonly released: (
      taskId: string,
      at: string,
    ) => Effect.Effect<ReleasedStart, ExecutionCoreTaskError>
    readonly recordStarted: (input: {
      readonly attempt: AttemptRow
      readonly executorId: string
      readonly grantId: string
      readonly inputs: ReadonlyArray<ConsumedInput>
    }) => Effect.Effect<{ readonly resumes: boolean }, ExecutionCoreTaskError>
    readonly closeEndedWaits: (input: {
      readonly taskId: string
      readonly excludeAttemptId: string
      readonly at: string
    }) => Effect.Effect<void, ExecutionCoreTaskError>
    readonly admits: (
      taskId: string,
    ) => Effect.Effect<TurnAdmission | null, ExecutionCoreTaskError>
    readonly afterRelease: (
      released: ReleasedAfter,
    ) => Effect.Effect<void, ExecutionCoreTaskError>
    readonly subtree: (
      taskId: string,
    ) => Effect.Effect<ReadonlyArray<SubtreeTask>, ExecutionCoreTaskError>
    readonly crashLeftToParent: (
      taskId: string,
    ) => Effect.Effect<boolean, ExecutionCoreTaskError>
    readonly restart: (
      taskId: string,
      told?: string,
    ) => Effect.Effect<void, ExecutionCoreTaskError>
    readonly crashHoldGivesWay: (
      taskId: string,
    ) => Effect.Effect<boolean, ExecutionCoreTaskError>
    readonly startHeldByCrash: (
      taskId: string,
    ) => Effect.Effect<boolean, ExecutionCoreTaskError>
    readonly heldBy: (
      taskId: string,
    ) => Effect.Effect<HeldUnder | null, ExecutionCoreTaskError>
    readonly heldElsewhere: (
      taskId: string,
    ) => Effect.Effect<boolean, ExecutionCoreTaskError>
    readonly cutOff: (
      attempt: AttemptRow,
    ) => Effect.Effect<ReadonlyArray<CutOffCall>, ExecutionCoreTaskError>
    readonly keptCallsRunning: (taskId: string) => Effect.Effect<boolean>
    readonly keptCallsEnded: (taskId: string) => Effect.Effect<void>
    readonly claimToRecover: (
      taskId: string,
    ) => Effect.Effect<"held_here" | "held_elsewhere">
  }
>()("@outer/distro/ExecutionCoreTasks") {}

export class ExecutionCorePlaces extends Context.Service<
  ExecutionCorePlaces,
  {
    readonly acquire: (
      attempt: AttemptRow,
      grant: GrantRow,
      placement: Placement,
    ) => Effect.Effect<
      Acquired,
      ExecutionCoreExecutorRefused | ExecutionCorePlaceError
    >
    readonly turn: (
      turn: ExecutorTurn,
    ) => Effect.Effect<TurnResult, ExecutionCorePlaceError>
    readonly resume: (
      turn: ExecutorTurn & ResumedSession,
    ) => Effect.Effect<
      TurnResult,
      ExecutionCoreCannotResume | ExecutionCorePlaceError
    >
    readonly interrupt: (attempt: AttemptRow) => Effect.Effect<void>
    readonly endTurn: (attempt: AttemptRow) => Effect.Effect<void>
    readonly stopping: Effect.Effect<boolean>
    readonly dataDiskIsNearlyFull: Effect.Effect<boolean>
    readonly recordHeldAccounts: Effect.Effect<void, ExecutionCorePlaceError>
    readonly finishReleases: (
      taskId: string,
    ) => Effect.Effect<void, ExecutionCorePlaceError>
    readonly endProcesses: (
      processes: ReadonlyArray<InstanceProcess>,
    ) => Effect.Effect<void>
    readonly release: (instanceId: string) => Effect.Effect<void>
    readonly dropIfPlaceGone: (instanceId: string) => Effect.Effect<void>
  }
>()("@outer/distro/ExecutionCorePlaces") {}

type RefusedElsewhere = {
  readonly placeId: string
  readonly computerId: string
  readonly refusal: string
}

export class ExecutionCoreComputer extends Context.Service<
  ExecutionCoreComputer,
  {
    readonly computerId: string
    readonly background: Scope.Scope
    readonly interruptBound: Duration.Input
    readonly endingTurns: Map<string, Set<Deferred.Deferred<void>>>
    readonly waiting: Map<string, WaitingAttempt>
    readonly woken: Map<WaitingReason, number>
    readonly resumedByInstance: Set<string>
    readonly refusedElsewhere: Map<string, ReadonlyArray<RefusedElsewhere>>
    readonly phases: AttemptPhases
    readonly refusedWhileCatchingUp: Effect.Effect<number>
    readonly caughtUp: Effect.Effect<void>
  }
>()("@outer/distro/ExecutionCoreComputer") {}
