import {
  listDeferredTasks,
  type DeferredTasksRead,
} from "#outer/task/queries/deferred-tasks"
import { spaceViewTaskExpired } from "@outer/gate/contracts/space-view"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { taskAuthorPerson } from "#outer/task/authority/task-control-author"
import {
  deriveStoredTaskStatus,
  stoppedAncestorHolding,
  type TaskProgressReads,
} from "#outer/task/core/progress"
import {
  ConversationReader,
  type ConversationTaskContent,
  restoredConversationOf,
} from "#outer/conversation/conversation-reader"
import {
  type JournalHistoryReader,
  JournalReadRefused,
} from "#outer/journal/read"
import { makeTaskGoalProjection } from "#outer/task/projections/goal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { consistentRead } from "#outer/database/table-read-cache"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { TaskRef } from "@outer/gate/contracts/task-refs"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  type TaskTenancyOwnerBinding,
  type TaskTenancyOwnerFailure,
  taskTenancyOwnerMatches,
  TaskTenancyOwnerQueryService,
} from "@outer/gate/contracts/task-tenancy-owner"
import type {
  DeferredTaskSummary,
  TaskIdentityContext,
  TaskRecord,
  TaskSummary,
  TaskView,
} from "@outer/gate/contracts/task"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Scheduler,
  Struct,
} from "effect"
import {
  OuterTaskRepository,
  TaskRepositoryDecodeError,
  TASK_GRAPH_CHILD_CREATOR,
  withRepositoryBoundary,
  type RequestTaskFilter,
  type TaskRepositoryFailure,
  type TaskWithAttempt,
} from "#outer/task/persistence/repository"
import { decodeSpaceRef } from "@outer/gate/contracts/space-refs"
import { rememberTaskPlaces } from "#outer/task/persistence/task-space"
import {
  listTaskViewOutputs,
  NO_TASK_CONTENT,
  projectTaskListItem,
  projectTaskView,
  TaskContentProjectionError,
  type TaskListProjection,
  type TaskViewWindow,
} from "#outer/task/projections/content"
import {
  hydrateCurrentOutput,
  newestTaskOutputIds,
} from "#outer/task/outputs/task-outputs"
import {
  readAttemptUsageMetrics,
  type AttemptUsageMetrics,
  type StoredTask,
} from "#outer/task/persistence/task-attempts"
import { TaskExistenceQueryService } from "#outer/task/queries/existence"
import {
  readProgressRows,
  readTaskViewRows,
  taskProgressReadsOf,
  type TaskViewReads,
  taskViewReadsOf,
} from "#outer/task/queries/task-view-reads"
import {
  makeTaskShortIds,
  type SpacesOnce,
  spacesOnce,
} from "#outer/task/short-id"
import { hasUnreadInputs } from "#outer/execution-core/rows"
import * as NodeCrypto from "@outer/utils/node-crypto"

const LISTED_OPS_BEFORE_YIELD = 65_536

const inLongerSlices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(
    effect,
    Scheduler.MaxOpsBeforeYield,
    LISTED_OPS_BEFORE_YIELD,
  )

function readerRefused(error: unknown): boolean {
  for (
    let current: unknown = error;
    current !== null && current !== undefined;
    current = Predicate.hasProperty(current, "cause")
      ? current.cause
      : undefined
  )
    if (current instanceof JournalReadRefused) return true
  return false
}

export type TaskQueryFailure = TaskRepositoryFailure

export type TaskOwnerQueryFailure = TaskQueryFailure | TaskTenancyOwnerFailure

type TaskQueryEffect<A> = Effect.Effect<A, TaskQueryFailure>
type TaskSnapshot = {
  readonly task: Parameters<typeof projectTaskView>[0]["task"]
  readonly outputs: Parameters<typeof projectTaskView>[0]["outputs"]
}
type TaskOwnerQueryEffect<A> = Effect.Effect<A, TaskOwnerQueryFailure>

export type TaskUsageMetadata = {
  readonly taskId: string
  readonly rootId: string
  readonly title: string | undefined
  readonly status: TaskView["status"]
}

export type TaskListWhere = {
  readonly rootsOnly: boolean
  readonly status: TaskView["status"] | null
}

/** Read-only Task aggregate projection surface. */
export type TaskQueryApi = {
  readonly getTask: (taskId: string) => TaskQueryEffect<Option.Option<TaskView>>
  readonly getTaskWindowed: (
    taskId: string,
    window: TaskViewWindow,
  ) => TaskQueryEffect<Option.Option<TaskView>>
  readonly getTaskItem: (
    taskId: string,
  ) => TaskQueryEffect<Option.Option<TaskListProjection>>
  readonly getTaskRecord: (
    taskId: string,
  ) => TaskQueryEffect<Option.Option<TaskRecord>>
  readonly getTaskWithAttempt: (input: {
    readonly taskId: string
    readonly attemptId: string
  }) => TaskQueryEffect<Option.Option<TaskWithAttempt>>
  readonly hasTask: (taskId: string) => TaskQueryEffect<boolean>
  readonly getStoredTask: (
    taskId: string,
  ) => TaskQueryEffect<Option.Option<StoredTask>>
  readonly getTaskForIdentity: (input: {
    readonly taskId: string
    readonly identity: TaskIdentityContext
  }) => TaskQueryEffect<Option.Option<TaskView>>
  readonly listTask: () => TaskQueryEffect<ReadonlyArray<TaskView>>
  readonly listTaskUsageMetadata: (
    taskIds: ReadonlyArray<string>,
  ) => TaskQueryEffect<ReadonlyArray<TaskUsageMetadata>>
  readonly listAttemptUsageMetrics: (
    attemptIds: ReadonlyArray<string>,
  ) => TaskQueryEffect<ReadonlyArray<AttemptUsageMetrics>>
  readonly listTaskForIdentity: (input: {
    readonly identity: TaskIdentityContext
  }) => TaskQueryEffect<ReadonlyArray<TaskView>>
  readonly listTaskForPerson: (
    personId: string,
  ) => TaskQueryEffect<ReadonlyArray<TaskView>>
  readonly listTaskUnsettledOrAttempting: () => TaskQueryEffect<
    ReadonlyArray<TaskView>
  >
  /** Stable-owner read; Task tenancy derives only through structural rootRef. */
  readonly getTaskForOwner: (input: {
    readonly taskId: string
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly reader?: JournalHistoryReader | undefined
    readonly window?: TaskViewWindow | undefined
  }) => TaskOwnerQueryEffect<Option.Option<TaskView>>
  readonly getTasksForOwner: (input: {
    readonly taskIds: ReadonlyArray<string>
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly reader?: JournalHistoryReader | undefined
    readonly window?: TaskViewWindow | undefined
  }) => TaskOwnerQueryEffect<ReadonlyMap<string, TaskView>>
  readonly getTaskOwnerBinding: (
    taskId: string,
  ) => TaskOwnerQueryEffect<TaskTenancyOwnerBinding | null>
  readonly getTaskAuthor: (
    taskId: string,
  ) => TaskQueryEffect<ContextIdentityRef | null>
  readonly listTaskForOwner: (input: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly spaceId?: string
    readonly window?: TaskViewWindow | undefined
    readonly where?: TaskListWhere
  }) => TaskOwnerQueryEffect<ReadonlyArray<TaskView>>
  readonly listTaskForRootOwner: (input: {
    readonly rootRef: TaskRef
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly window?: TaskViewWindow | undefined
  }) => TaskOwnerQueryEffect<ReadonlyArray<TaskView>>
  readonly listTaskForRootOwners: (input: {
    readonly roots: ReadonlyArray<{
      readonly rootRef: TaskRef
      readonly ownerPrincipal: OwnerPrincipalRef
    }>
    readonly window?: TaskViewWindow | undefined
    readonly where?: TaskListWhere
  }) => TaskOwnerQueryEffect<ReadonlyArray<TaskView>>
  readonly listTaskItemsForOwner: (input: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly spaceId?: string
    readonly where?: TaskListWhere
  }) => TaskOwnerQueryEffect<ReadonlyArray<TaskListProjection>>
  readonly listTaskItemsForRootOwners: (input: {
    readonly roots: ReadonlyArray<{
      readonly rootRef: TaskRef
      readonly ownerPrincipal: OwnerPrincipalRef
    }>
    readonly where?: TaskListWhere
  }) => TaskOwnerQueryEffect<ReadonlyArray<TaskListProjection>>
  readonly listTaskSummariesForOwner: (input: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly spaceId?: string
  }) => TaskOwnerQueryEffect<ReadonlyArray<TaskSummary>>
  readonly listDeferredTasks: (
    input: DeferredTasksRead,
  ) => TaskQueryEffect<ReadonlyArray<DeferredTaskSummary>>
  readonly listTaskRootRefsForOwner: (input: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly spaceId?: string
  }) => TaskOwnerQueryEffect<ReadonlyArray<TaskRef>>
  readonly listTaskSummariesForRootOwners: (input: {
    readonly roots: ReadonlyArray<{
      readonly rootRef: TaskRef
      readonly ownerPrincipal: OwnerPrincipalRef
    }>
  }) => TaskOwnerQueryEffect<ReadonlyArray<TaskSummary>>
  readonly listTaskForRoot: (input: {
    readonly rootRef: TaskRef
    readonly identity: TaskIdentityContext
  }) => TaskQueryEffect<ReadonlyArray<TaskView>>
  readonly listTaskDependingOn: (
    taskId: string,
  ) => TaskQueryEffect<ReadonlyArray<TaskView>>
  readonly listOpenTasksForReleaseRecovery: () => TaskQueryEffect<
    ReadonlyArray<string>
  >
  readonly listRunningTaskIdsOfPerson: (
    personId: string,
  ) => TaskQueryEffect<ReadonlyArray<string>>
  readonly listUnstartedChildTaskIds: (
    parentTaskId: string,
  ) => TaskQueryEffect<ReadonlyArray<string>>
  readonly listChildTaskIds: (
    parentTaskId: string,
  ) => TaskQueryEffect<ReadonlyArray<string>>
  readonly listOpenOwnedChildTaskIds: (
    parentTaskId: string,
  ) => TaskQueryEffect<ReadonlyArray<string>>
  readonly listDependsOnTaskIds: (
    taskId: string,
  ) => TaskQueryEffect<ReadonlyArray<string>>
  readonly listRequestTaskIds: (
    input: RequestTaskFilter,
  ) => TaskQueryEffect<ReadonlyArray<string>>
  readonly listContinuingRootIds: (input: {
    readonly rootId: string
    readonly identity: TaskIdentityContext
  }) => TaskQueryEffect<ReadonlyArray<string>>
}

/**
 * Read-only access to Task state. This service has no mutation methods and
 * cannot acquire command authority through its implementation dependencies.
 */
export class TaskQueryService extends EffectContext.Service<
  TaskQueryService,
  TaskQueryApi
>()("@outer/distro/TaskQueryService") {}

/**
 * Evidence-independent structural reads for lifecycle infrastructure that must
 * remain available while a Task graph is being erased. Product callers use
 * TaskQueryService and its Evidence-backed TaskView projection instead.
 */
export type TaskStructuralQueryApi = {
  readonly getTask: (
    taskId: string,
  ) => Effect.Effect<Option.Option<TaskRecord>, TaskRepositoryFailure>
  readonly listTask: () => Effect.Effect<
    ReadonlyArray<TaskRecord>,
    TaskRepositoryFailure
  >
}

export class TaskStructuralQueryService extends EffectContext.Service<
  TaskStructuralQueryService,
  TaskStructuralQueryApi
>()("@outer/distro/TaskStructuralQueryService") {}

export const taskStructuralQueryServiceLayer = Layer.effect(
  TaskStructuralQueryService,
  Effect.gen(function* () {
    const repository = yield* OuterTaskRepository
    return TaskStructuralQueryService.of({
      getTask: repository.getTask,
      listTask: repository.listTask,
    })
  }),
)

export const taskExistenceQueryServiceLayer = Layer.effect(
  TaskExistenceQueryService,
  Effect.gen(function* () {
    const repository = yield* OuterTaskRepository
    return TaskExistenceQueryService.of({
      exists: (taskId) =>
        repository.getTask(taskId).pipe(Effect.map(Option.isSome)),
    })
  }),
)

/** Environment-aware read facade for helpers that cannot capture a service. */
type TaskQueryFacade = {
  readonly [Method in keyof TaskQueryApi]: (
    ...args: Parameters<TaskQueryApi[Method]>
  ) => Effect.Effect<
    Effect.Success<ReturnType<TaskQueryApi[Method]>>,
    Effect.Error<ReturnType<TaskQueryApi[Method]>>,
    TaskQueryService
  >
}

export const TaskQueries: TaskQueryFacade = {
  getTask: (taskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) => queries.getTask(taskId)),
  getTaskWindowed: (taskId: string, window: TaskViewWindow) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.getTaskWindowed(taskId, window),
    ),
  getTaskItem: (taskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) => queries.getTaskItem(taskId)),
  getTaskRecord: (taskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.getTaskRecord(taskId),
    ),
  getTaskWithAttempt: (input: {
    readonly taskId: string
    readonly attemptId: string
  }) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.getTaskWithAttempt(input),
    ),
  hasTask: (taskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) => queries.hasTask(taskId)),
  getStoredTask: (taskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.getStoredTask(taskId),
    ),
  getTaskForIdentity: (input: {
    readonly taskId: string
    readonly identity: TaskIdentityContext
  }) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.getTaskForIdentity(input),
    ),
  listTask: () =>
    Effect.flatMap(TaskQueryService, (queries) => queries.listTask()),
  listTaskUsageMetadata: (taskIds: ReadonlyArray<string>) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskUsageMetadata(taskIds),
    ),
  listAttemptUsageMetrics: (attemptIds: ReadonlyArray<string>) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listAttemptUsageMetrics(attemptIds),
    ),
  listTaskForIdentity: (input: { readonly identity: TaskIdentityContext }) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskForIdentity(input),
    ),
  listTaskForPerson: (personId: string) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskForPerson(personId),
    ),
  listTaskUnsettledOrAttempting: () =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskUnsettledOrAttempting(),
    ),
  getTaskForOwner: (input: {
    readonly taskId: string
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly window?: TaskViewWindow | undefined
  }) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.getTaskForOwner(input),
    ),
  getTasksForOwner: (input) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.getTasksForOwner(input),
    ),
  getTaskOwnerBinding: (taskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.getTaskOwnerBinding(taskId),
    ),
  getTaskAuthor: (taskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.getTaskAuthor(taskId),
    ),
  listTaskForOwner: (input: {
    readonly ownerPrincipal: OwnerPrincipalRef
    readonly spaceId?: string
    readonly window?: TaskViewWindow | undefined
    readonly where?: TaskListWhere
  }) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskForOwner(input),
    ),
  listTaskForRootOwner: (input: {
    readonly rootRef: TaskRef
    readonly ownerPrincipal: OwnerPrincipalRef
  }) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskForRootOwner(input),
    ),
  listTaskForRootOwners: (input) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskForRootOwners(input),
    ),
  listTaskItemsForOwner: (input) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskItemsForOwner(input),
    ),
  listTaskItemsForRootOwners: (input) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskItemsForRootOwners(input),
    ),
  listTaskSummariesForOwner: (input) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskSummariesForOwner(input),
    ),
  listDeferredTasks: (input) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listDeferredTasks(input),
    ),
  listTaskRootRefsForOwner: (input) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskRootRefsForOwner(input),
    ),
  listTaskSummariesForRootOwners: (input) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskSummariesForRootOwners(input),
    ),
  listTaskForRoot: (input: {
    readonly rootRef: TaskRef
    readonly identity: TaskIdentityContext
  }) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskForRoot(input),
    ),
  listTaskDependingOn: (taskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listTaskDependingOn(taskId),
    ),
  listOpenTasksForReleaseRecovery: () =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listOpenTasksForReleaseRecovery(),
    ),
  listRunningTaskIdsOfPerson: (personId: string) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listRunningTaskIdsOfPerson(personId),
    ),
  listUnstartedChildTaskIds: (parentTaskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listUnstartedChildTaskIds(parentTaskId),
    ),
  listChildTaskIds: (parentTaskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listChildTaskIds(parentTaskId),
    ),
  listOpenOwnedChildTaskIds: (parentTaskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listOpenOwnedChildTaskIds(parentTaskId),
    ),
  listDependsOnTaskIds: (taskId: string) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listDependsOnTaskIds(taskId),
    ),
  listRequestTaskIds: (input: RequestTaskFilter) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listRequestTaskIds(input),
    ),
  listContinuingRootIds: (input) =>
    Effect.flatMap(TaskQueryService, (queries) =>
      queries.listContinuingRootIds(input),
    ),
} as const

export const taskQueryServiceLayer = Layer.effect(
  TaskQueryService,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const repository = yield* OuterTaskRepository
    const conversations = yield* ConversationReader
    const tenancy = yield* TaskTenancyOwnerQueryService
    const shortIds = yield* makeTaskShortIds
    const amongSpaces = () => spacesOnce(shortIds)
    const withEvidence = (
      task: Parameters<typeof projectTaskView>[0]["task"],
      reads?: TaskViewReads,
      window?: TaskViewWindow,
    ): TaskQueryEffect<TaskSnapshot> =>
      listTaskViewOutputs({
        database,
        task,
        reads: reads?.output,
        only:
          window === undefined
            ? undefined
            : newestTaskOutputIds(task, window.outputs),
      }).pipe(
        Effect.mapError(
          (cause) =>
            new TaskRepositoryDecodeError({
              operation: "projectTaskContent",
              message: String(cause),
              data: { taskId: task.taskId },
            }),
        ),
        Effect.map((outputs) => ({ task, outputs })),
      )
    const snapshotOne = (
      read: TaskQueryEffect<
        Option.Option<Parameters<typeof projectTaskView>[0]["task"]>
      >,
      window?: TaskViewWindow,
    ) =>
      consistentRead(
        read.pipe(
          Effect.flatMap((task) =>
            Option.isSome(task)
              ? withEvidence(task.value, undefined, window).pipe(
                  Effect.map(Option.some),
                )
              : Effect.succeed(Option.none<TaskSnapshot>()),
          ),
        ),
        database,
      )
    const heldRows = (
      tasks: ReadonlyArray<Parameters<typeof projectTaskView>[0]["task"]>,
      content: boolean,
    ) =>
      Effect.gen(function* () {
        const active = yield* SqliteTransactionContext
        return Option.isSome(active) &&
          active.value.database === database.db &&
          !active.value.readOnly
          ? undefined
          : yield* withRepositoryBoundary(
              "readTaskViewRows",
              readTaskViewRows({
                database,
                tasks,
                keptTurnCommands: conversations.keptTurnCommands,
                content,
              }),
            )
      })
    const heldProgressRows = (
      tasks: ReadonlyArray<Parameters<typeof projectTaskView>[0]["task"]>,
    ) =>
      Effect.gen(function* () {
        const active = yield* SqliteTransactionContext
        return Option.isSome(active) &&
          active.value.database === database.db &&
          !active.value.readOnly
          ? undefined
          : yield* withRepositoryBoundary(
              "readTaskListRows",
              readProgressRows({ database, tasks }),
            )
      })
    const snapshotMany = (
      read: TaskQueryEffect<
        ReadonlyArray<Parameters<typeof projectTaskView>[0]["task"]>
      >,
      content: boolean,
    ) =>
      consistentRead(
        read.pipe(
          Effect.flatMap((tasks) =>
            heldRows(tasks, content).pipe(
              Effect.map((rows) => ({ tasks, rows })),
            ),
          ),
        ),
        database,
      )
    const taskStatusOf = (
      task: Parameters<typeof projectTaskView>[0]["task"],
      reads?: TaskProgressReads,
    ) =>
      withRepositoryBoundary(
        "deriveTaskStatus",
        stoppedAncestorHolding({ task, database, reads }).pipe(
          Effect.flatMap((heldUnder) =>
            deriveStoredTaskStatus({
              database,
              task,
              reads,
              ...(heldUnder === undefined ? {} : { heldUnder }),
            }),
          ),
        ),
      )
    const taskNameOf = (
      task: Parameters<typeof projectTaskView>[0]["task"],
      spaceId: string,
      among?: SpacesOnce,
    ) =>
      Effect.gen(function* () {
        return yield* shortIds.nameOf(
          among === undefined
            ? { task, spaceId }
            : { task, spaceId, among: yield* among(spaceId) },
        )
      }).pipe(
        Effect.mapError(
          (cause) =>
            new TaskRepositoryDecodeError({
              operation: "projectTaskName",
              message: cause.message,
              data: { taskId: task.taskId },
            }),
        ),
      )
    const project = (
      { task, outputs }: TaskSnapshot,
      reader?: JournalHistoryReader,
      among?: SpacesOnce,
      reads?: TaskViewReads,
      window?: TaskViewWindow,
      derivedAlready?: Effect.Success<ReturnType<typeof taskStatusOf>>,
    ) =>
      makeTaskGoalProjection(database)(task.goalRef, reads?.journal).pipe(
        Effect.mapError(
          (cause) =>
            new TaskRepositoryDecodeError({
              operation: "projectTaskGoal",
              message: String(cause),
              data: { taskId: task.taskId },
            }),
        ),
        Effect.flatMap((goal) =>
          hydrateCurrentOutput(database, outputs, task).pipe(
            Effect.map((hydrated) => ({ outputs: hydrated, goal })),
          ),
        ),
        Effect.map(({ outputs, goal }) => ({
          outputs,
          goal,
          spaceRef: decodeSpaceRef({ spaceId: task.identity.spaceId }),
        })),
        Effect.flatMap((projected) =>
          conversations
            .taskContent({
              taskId: task.taskId,
              restored: restoredConversationOf(task.metadata),
              task,
              reader:
                reader ??
                (task.external?.kind === "request"
                  ? { kind: "task", taskId: task.external.askingTaskId }
                  : undefined),
              held: reads?.turnsOf(task),
              newest: window?.turns,
            })
            .pipe(
              Effect.map(Option.some),
              Effect.catchIf(
                (error) =>
                  task.external?.kind === "request" &&
                  reader !== undefined &&
                  readerRefused(error),
                () => Effect.succeed(Option.none<ConversationTaskContent>()),
              ),
              Effect.mapError(
                (cause) =>
                  new TaskRepositoryDecodeError({
                    operation: "projectTaskConversation",
                    message: cause.message,
                    data: { taskId: task.taskId },
                  }),
              ),
              Effect.map((conversation) => ({ ...projected, conversation })),
            ),
        ),
        Effect.flatMap((projected) =>
          (derivedAlready === undefined
            ? taskStatusOf(task, reads?.progress)
            : Effect.succeed(derivedAlready)
          ).pipe(Effect.map((derived) => ({ ...projected, derived }))),
        ),
        Effect.flatMap((projected) =>
          taskNameOf(task, projected.spaceRef.spaceId, among).pipe(
            Effect.map((name) => ({ ...projected, name })),
          ),
        ),
        Effect.flatMap(
          ({ outputs, goal, spaceRef, conversation, derived, name }) =>
            Effect.try({
              try: () =>
                projectTaskView({
                  task,
                  spaceRef,
                  outputs,
                  conversation: Option.getOrElse(conversation, () => ({
                    turns: [],
                  })),
                  derived,
                  shortId: name.shortId,
                  windowed: window !== undefined,
                  ...goal,
                }),
              catch: (cause) =>
                new TaskRepositoryDecodeError({
                  operation: "projectTaskView",
                  message:
                    cause instanceof TaskContentProjectionError
                      ? cause.reason
                      : `Task content projection failed: ${String(cause)}`,
                  data: {
                    taskId: task.taskId,
                    ...(cause instanceof TaskContentProjectionError &&
                    cause.evidenceId
                      ? { evidenceId: cause.evidenceId }
                      : {}),
                  },
                }),
            }),
        ),
      )
    const getTaskItem = (taskId: string) =>
      consistentRead(repository.getTask(taskId), database).pipe(
        Effect.flatMap((found) =>
          Option.isNone(found)
            ? Effect.succeed(Option.none<TaskListProjection>())
            : Effect.gen(function* () {
                const task = found.value
                const derived = yield* taskStatusOf(task)
                const name = yield* taskNameOf(task, task.identity.spaceId)
                return Option.some(
                  projectTaskListItem({
                    task,
                    spaceRef: decodeSpaceRef({
                      spaceId: task.identity.spaceId,
                    }),
                    derived,
                    shortId: name.shortId,
                  }),
                )
              }),
        ),
      )
    const projectOption = <
      A extends Option.Option<Parameters<typeof projectTaskView>[0]["task"]>,
    >(
      effect: TaskQueryEffect<A>,
      window?: TaskViewWindow,
    ) =>
      snapshotOne(effect, window).pipe(
        Effect.flatMap((task) =>
          Option.isSome(task)
            ? project(task.value, undefined, undefined, undefined, window).pipe(
                Effect.map(Option.some),
              )
            : Effect.succeed(Option.none()),
        ),
      )
    const projectArray = (
      effect: TaskQueryEffect<
        ReadonlyArray<Parameters<typeof projectTaskView>[0]["task"]>
      >,
      window?: TaskViewWindow,
      status?: TaskView["status"] | null,
    ) =>
      snapshotMany(
        effect,
        window === undefined || window.turns > 0 || window.outputs > 0,
      ).pipe(
        Effect.flatMap(({ tasks, rows }) =>
          Effect.gen(function* () {
            const reads =
              rows === undefined
                ? undefined
                : yield* withRepositoryBoundary(
                    "readTaskViewContent",
                    taskViewReadsOf({ database, rows }),
                  )
            const among = amongSpaces()
            if (status === undefined || status === null)
              return yield* Effect.forEach(tasks, (task) =>
                withEvidence(task, reads, window).pipe(
                  Effect.flatMap((item) =>
                    project(item, undefined, among, reads, window),
                  ),
                ),
              )
            const listed = yield* Effect.forEach(tasks, (task) =>
              taskStatusOf(task, reads?.progress).pipe(
                Effect.map((derived) => ({ task, derived })),
              ),
            )
            return yield* Effect.forEach(
              listed.filter(({ derived }) => derived.status === status),
              ({ task, derived }) =>
                withEvidence(task, reads, window).pipe(
                  Effect.flatMap((item) =>
                    project(item, undefined, among, reads, window, derived),
                  ),
                ),
            )
          }),
        ),
      )
    const getTaskForOwner: TaskQueryApi["getTaskForOwner"] = (input) =>
      Effect.gen(function* () {
        const task = yield* snapshotOne(
          repository.getTask(input.taskId),
          input.window,
        )
        if (Option.isNone(task)) return Option.none()
        yield* tenancy.assertOwner({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: task.value.task.rootRef,
          ownerPrincipal: input.ownerPrincipal,
        })
        return Option.some(
          yield* project(
            task.value,
            input.reader,
            undefined,
            undefined,
            input.window,
          ),
        )
      })
    const getTasksForOwner: TaskQueryApi["getTasksForOwner"] = (input) =>
      Effect.gen(function* () {
        if (input.taskIds.length === 0) return new Map<string, TaskView>()
        const { tasks, rows } = yield* snapshotMany(
          repository.listTaskForIds(input.taskIds),
          input.window === undefined ||
            input.window.turns > 0 ||
            input.window.outputs > 0,
        )
        const owned = new Set(
          (yield* ownedRootRefs(
            [
              ...new Map(
                tasks.map((task) => [task.rootRef.taskId, task.rootRef]),
              ).values(),
            ].map((rootRef) => ({
              rootRef,
              ownerPrincipal: input.ownerPrincipal,
            })),
          )).map((rootRef) => rootRef.taskId),
        )
        const reads =
          rows === undefined
            ? undefined
            : yield* withRepositoryBoundary(
                "readTaskViewContent",
                taskViewReadsOf({ database, rows }),
              )
        const views = new Map<string, TaskView>()
        for (const task of tasks) {
          if (!owned.has(task.rootRef.taskId)) continue
          const item = yield* withEvidence(task, reads, input.window)
          views.set(
            task.taskId,
            yield* project(item, input.reader, undefined, reads, input.window),
          )
        }
        return views
      })
    const getTaskOwnerBinding: TaskQueryApi["getTaskOwnerBinding"] = (taskId) =>
      Effect.gen(function* () {
        const task = yield* repository.getTask(taskId)
        if (Option.isNone(task)) return null
        return yield* tenancy.require({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: task.value.rootRef,
        })
      })
    const listTaskForRootOwner: TaskQueryApi["listTaskForRootOwner"] = (
      input,
    ) =>
      Effect.gen(function* () {
        yield* tenancy.assertOwner({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: input.rootRef,
          ownerPrincipal: input.ownerPrincipal,
        })
        return yield* projectArray(
          repository.listTaskForRootRef(input.rootRef),
          input.window,
        )
      })
    const listTaskForOwner: TaskQueryApi["listTaskForOwner"] = (input) =>
      ownerRootRefs(input).pipe(
        Effect.flatMap((rootRefs) =>
          projectArray(
            repository.listTaskForRootRefs(rootRefs, input.where?.rootsOnly),
            input.window,
            input.where?.status,
          ),
        ),
      )
    const ownedRootRefs = (
      roots: Parameters<TaskQueryApi["listTaskForRootOwners"]>[0]["roots"],
    ) =>
      tenancy
        .listByRoots({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRefs: roots.map((root) => root.rootRef),
        })
        .pipe(
          Effect.map((listed) => {
            const bindings = new Map(
              listed.map((binding) => [binding.rootRef.taskId, binding]),
            )
            return roots.flatMap(({ rootRef, ownerPrincipal }) => {
              const binding = bindings.get(rootRef.taskId)
              return binding !== undefined &&
                taskTenancyOwnerMatches(binding, rootRef, ownerPrincipal)
                ? [rootRef]
                : []
            })
          }),
        )
    const ownerRootRefs = (input: {
      readonly ownerPrincipal: OwnerPrincipalRef
      readonly spaceId?: string
    }) =>
      tenancy
        .listByOwner({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          ownerPrincipal: input.ownerPrincipal,
          ...(input.spaceId === undefined ? {} : { spaceId: input.spaceId }),
        })
        .pipe(
          Effect.map((bindings) => bindings.map((binding) => binding.rootRef)),
        )
    const listTaskForRootOwners: TaskQueryApi["listTaskForRootOwners"] = (
      input,
    ) =>
      ownedRootRefs(input.roots).pipe(
        Effect.flatMap((rootRefs) =>
          projectArray(
            repository.listTaskForRootRefs(rootRefs, input.where?.rootsOnly),
            input.window,
            input.where?.status,
          ),
        ),
      )
    const summarize = (rootRefs: ReadonlyArray<TaskRef>) =>
      consistentRead(
        repository.listTaskSummaryRecordsForRootRefs(rootRefs).pipe(
          Effect.flatMap((listed) => {
            const tasks = listed.map((entry) => entry.task)
            return withRepositoryBoundary(
              "readTaskSummaries",
              rememberTaskPlaces(
                database,
                tasks.map((task) => ({
                  taskId: task.taskId,
                  spaceId: task.identity.spaceId,
                  rootId: task.rootRef.taskId,
                })),
              ).pipe(
                Effect.andThen(readProgressRows({ database, tasks })),
                Effect.map((rows) => ({ listed, rows })),
              ),
            )
          }),
        ),
        database,
      ).pipe(
        Effect.flatMap(({ listed, rows }) =>
          Effect.gen(function* () {
            const reads = yield* withRepositoryBoundary(
              "readTaskSummaries",
              taskProgressReadsOf({ database, rows }),
            )
            const among = amongSpaces()
            return yield* Effect.forEach(
              listed,
              ({ task, attemptCount }): TaskQueryEffect<TaskSummary> =>
                Effect.gen(function* () {
                  const spaceId = task.identity.spaceId
                  const derived = yield* taskStatusOf(task, reads)
                  const name = yield* taskNameOf(task, spaceId, among)
                  return {
                    ...Struct.pick(task, [
                      "taskId",
                      "rootRef",
                      "title",
                      "statusLine",
                      "standing",
                      "lineage",
                      "triggers",
                      "executor",
                      "declaration",
                      "createdAt",
                      "updatedAt",
                    ]),
                    attempts: task.attempts
                      .slice(-1)
                      .map(({ attemptId }) => ({ attemptId })),
                    attemptCount,
                    shortId: name.shortId,
                    status: derived.status,
                    ...(spaceViewTaskExpired(task) ? { expired: true } : {}),
                    spaceRef: { spaceId },
                  }
                }),
            )
          }),
        ),
        inLongerSlices,
      )
    const itemsOf = (
      rootRefs: ReadonlyArray<TaskRef>,
      where: TaskListWhere | undefined,
    ) =>
      consistentRead(
        repository
          .listTaskForRootRefs(rootRefs, where?.rootsOnly)
          .pipe(
            Effect.flatMap((tasks) =>
              heldProgressRows(tasks).pipe(
                Effect.map((rows) => ({ tasks, rows })),
              ),
            ),
          ),
        database,
      ).pipe(
        Effect.flatMap(({ tasks, rows }) =>
          Effect.gen(function* () {
            const reads =
              rows === undefined
                ? undefined
                : yield* withRepositoryBoundary(
                    "readTaskListContent",
                    taskProgressReadsOf({ database, rows }),
                  )
            const among = amongSpaces()
            const listed = yield* Effect.forEach(tasks, (task) =>
              taskStatusOf(task, reads).pipe(
                Effect.map((derived) => ({ task, derived })),
              ),
            )
            return yield* Effect.forEach(
              where?.status === undefined || where.status === null
                ? listed
                : listed.filter(
                    ({ derived }) => derived.status === where.status,
                  ),
              ({ task, derived }) =>
                taskNameOf(task, task.identity.spaceId, among).pipe(
                  Effect.map((name) =>
                    projectTaskListItem({
                      task,
                      spaceRef: decodeSpaceRef({
                        spaceId: task.identity.spaceId,
                      }),
                      derived,
                      shortId: name.shortId,
                    }),
                  ),
                ),
            )
          }),
        ),
        inLongerSlices,
      )
    const listTaskItemsForOwner: TaskQueryApi["listTaskItemsForOwner"] = (
      input,
    ) =>
      ownerRootRefs(input).pipe(
        Effect.flatMap((rootRefs) => itemsOf(rootRefs, input.where)),
      )
    const listTaskItemsForRootOwners: TaskQueryApi["listTaskItemsForRootOwners"] =
      (input) =>
        ownedRootRefs(input.roots).pipe(
          Effect.flatMap((rootRefs) => itemsOf(rootRefs, input.where)),
        )
    const listTaskSummariesForOwner: TaskQueryApi["listTaskSummariesForOwner"] =
      (input) => ownerRootRefs(input).pipe(Effect.flatMap(summarize))
    const listTaskSummariesForRootOwners: TaskQueryApi["listTaskSummariesForRootOwners"] =
      (input) => ownedRootRefs(input.roots).pipe(Effect.flatMap(summarize))
    const getTaskAuthor: TaskQueryApi["getTaskAuthor"] = (taskId) =>
      Effect.gen(function* () {
        const task = yield* repository.getTask(taskId)
        if (Option.isNone(task)) return null
        return Option.getOrNull(
          yield* taskAuthorPerson(task.value).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
          ),
        )
      }).pipe(
        Effect.catchIf(
          (cause) =>
            cause._tag === "JournalRefusal" ||
            cause._tag === "JournalPersistenceError",
          (cause) =>
            Effect.fail(
              new TaskRepositoryDecodeError({
                operation: "getTaskAuthor",
                message: `The author of Task ${taskId} could not be read: ${cause.message}`,
                data: { taskId },
              }),
            ),
        ),
      )
    return TaskQueryService.of({
      getTaskAuthor,
      getTask: (taskId) => projectOption(repository.getTask(taskId)),
      getTaskWindowed: (taskId, window) =>
        projectOption(repository.getTask(taskId), window),
      getTaskItem,
      getTaskRecord: repository.getTask,
      getTaskWithAttempt: repository.getTaskWithAttempt,
      hasTask: repository.hasTask,
      getStoredTask: repository.getStoredTask,
      getTaskForIdentity: (input) =>
        projectOption(repository.getTaskForIdentity(input)),
      listTask: () => projectArray(repository.listTask()),
      listTaskUsageMetadata: (taskIds) =>
        taskIds.length === 0
          ? Effect.succeed([])
          : consistentRead(
              repository.listTaskSummaryRecordsForIds(taskIds).pipe(
                Effect.flatMap((listed) => {
                  const tasks = listed.map((entry) => entry.task)
                  return heldProgressRows(tasks).pipe(
                    Effect.map((rows) => ({ tasks, rows })),
                  )
                }),
              ),
              database,
            ).pipe(
              Effect.flatMap(({ tasks, rows }) =>
                Effect.gen(function* () {
                  const reads =
                    rows === undefined
                      ? undefined
                      : yield* withRepositoryBoundary(
                          "readTaskUsageMetadata",
                          taskProgressReadsOf({ database, rows }),
                        )
                  return yield* Effect.forEach(tasks, (task) =>
                    taskStatusOf(task, reads).pipe(
                      Effect.map((derived) => ({
                        taskId: task.taskId,
                        rootId: task.rootRef.taskId,
                        title: task.title,
                        status: derived.status,
                      })),
                    ),
                  )
                }),
              ),
            ),
      listAttemptUsageMetrics: (attemptIds) =>
        attemptIds.length === 0
          ? Effect.succeed([])
          : withRepositoryBoundary(
              "listAttemptUsageMetrics",
              readAttemptUsageMetrics({ database, attemptIds }),
            ),
      listTaskForIdentity: (input) =>
        projectArray(repository.listTaskForIdentity(input)),
      listTaskForPerson: (personId) =>
        projectArray(repository.listTaskForPerson(personId)),
      listTaskUnsettledOrAttempting: () =>
        projectArray(
          repository.listTaskUnsettledOrAttempting(),
          NO_TASK_CONTENT,
        ),
      getTaskForOwner,
      getTasksForOwner,
      getTaskOwnerBinding,
      listTaskForOwner,
      listTaskForRootOwner,
      listTaskForRootOwners,
      listTaskItemsForOwner,
      listTaskItemsForRootOwners,
      listTaskSummariesForOwner,
      listDeferredTasks: (input) =>
        withRepositoryBoundary(
          "listDeferredTasks",
          listDeferredTasks(database, input),
        ),
      listTaskRootRefsForOwner: ownerRootRefs,
      listTaskSummariesForRootOwners,
      listTaskForRoot: (input) =>
        projectArray(repository.listTaskForRoot(input)),
      listTaskDependingOn: (taskId) =>
        projectArray(repository.listTaskDependingOn(taskId)),
      listRunningTaskIdsOfPerson: (personId) =>
        repository.listRunningTaskIdsOfPerson(personId),
      listOpenTasksForReleaseRecovery: () =>
        repository.listOpenTasksForReleaseRecovery().pipe(
          Effect.flatMap((taskIds) =>
            Effect.filter(taskIds, (taskId) =>
              Effect.gen(function* () {
                const found = yield* repository.getTask(taskId)
                if (Option.isNone(found)) return false
                const task = found.value
                if (
                  task.attempts.length > 0 ||
                  task.dependsOn.length > 0 ||
                  task.metadata?.createdBy === TASK_GRAPH_CHILD_CREATOR
                )
                  return true
                return yield* hasUnreadInputs(task.taskId).pipe(
                  Effect.provideService(SqliteGatewayDatabase, database),
                  Effect.mapError(
                    (cause) =>
                      new TaskRepositoryDecodeError({
                        operation: "listOpenTasksForReleaseRecovery",
                        message: cause.message,
                        data: { taskId },
                      }),
                  ),
                )
              }),
            ),
          ),
        ),
      listUnstartedChildTaskIds: repository.listUnstartedChildTaskIds,
      listChildTaskIds: repository.listChildTaskIds,
      listOpenOwnedChildTaskIds: repository.listOpenOwnedChildTaskIds,
      listDependsOnTaskIds: repository.listDependsOnTaskIds,
      listRequestTaskIds: repository.listRequestTaskIds,
      listContinuingRootIds: repository.listContinuingRootIds,
    })
  }),
).pipe(Layer.provide(NodeCrypto.layer))
