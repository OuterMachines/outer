import type { TaskFolderScopeRevision } from "@outer/gate/contracts/space-folders"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import type { TaskGoalRevision } from "@outer/gate/contracts/root-goal"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  TaskTenancyOwnerQueryService,
  type TaskTenancyOwnerBinding,
  type TaskTenancyOwnerFailure,
} from "@outer/gate/contracts/task-tenancy-owner"
import type { TaskIdentityContext } from "@outer/gate/contracts/task"
import type { TaskClosure } from "@outer/gate/contracts/task-authority"
import { Data, Effect, Context, Layer, Option } from "effect"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import type { RootUsageMetadata } from "#outer/roots/authority-query-service"
import {
  OuterRootRepository,
  type OuterRootRepositoryApi,
  type RootRepositoryFailure,
} from "#outer/roots/repository"

export class TaskPolicyError extends Data.TaggedError("TaskPolicyError")<{
  readonly rootId: string
  readonly operation: string
  readonly reason: string
}> {}
export type TaskServiceFailure = TaskPolicyError | RootRepositoryFailure
export type RootOwnerServiceFailure =
  | TaskServiceFailure
  | TaskTenancyOwnerFailure
type TaskServiceEffect<A> = Effect.Effect<A, TaskServiceFailure>
type RootOwnerServiceEffect<A> = Effect.Effect<A, RootOwnerServiceFailure>
export type RootQueryApi = {
  readonly requireFolderScopeRevision: (
    rootId: string,
  ) => TaskServiceEffect<TaskFolderScopeRevision>
  readonly requireExecutionIdentity: (
    rootId: string,
  ) => TaskServiceEffect<TaskIdentityContext>
  readonly requireSnapshot: (rootId: string) => TaskServiceEffect<TaskSnapshot>
  readonly getRoot: (
    rootId: string,
  ) => TaskServiceEffect<Option.Option<TaskSnapshot>>
  readonly getRootForIdentity: (input: {
    readonly rootId: string
    readonly identity: TaskIdentityContext
  }) => TaskServiceEffect<Option.Option<TaskSnapshot>>
  readonly getRootByTaskForIdentity: (input: {
    readonly taskId: string
    readonly identity: TaskIdentityContext
  }) => TaskServiceEffect<Option.Option<TaskSnapshot>>
  readonly listRoots: () => TaskServiceEffect<ReadonlyArray<TaskSnapshot>>
  readonly listRootUsageMetadata: (
    rootIds: ReadonlyArray<string>,
  ) => TaskServiceEffect<ReadonlyArray<RootUsageMetadata>>
  readonly listRootsForIdentity: (input: {
    readonly identity: TaskIdentityContext
  }) => TaskServiceEffect<ReadonlyArray<TaskSnapshot>>
  readonly getRootForOwner: (input: {
    readonly rootId: string
    readonly ownerPrincipal: OwnerPrincipalRef
  }) => RootOwnerServiceEffect<Option.Option<TaskSnapshot>>
  readonly getRootClosure: (
    rootId: string,
  ) => TaskServiceEffect<Option.Option<{ readonly closed: TaskClosure | null }>>
  readonly getRootClosureForOwner: (input: {
    readonly rootId: string
    readonly ownerPrincipal: OwnerPrincipalRef
  }) => RootOwnerServiceEffect<
    Option.Option<{ readonly closed: TaskClosure | null }>
  >
  readonly getSubtreeForOwner: (input: {
    readonly rootId: string
    readonly taskId: string
    readonly ownerPrincipal: OwnerPrincipalRef
  }) => RootOwnerServiceEffect<Option.Option<TaskSnapshot>>
  readonly listRootsForOwner: (input: {
    readonly ownerPrincipal: OwnerPrincipalRef
  }) => RootOwnerServiceEffect<ReadonlyArray<TaskSnapshot>>
  readonly assertRootOwner: (input: {
    readonly rootId: string
    readonly ownerPrincipal: OwnerPrincipalRef
  }) => RootOwnerServiceEffect<TaskSnapshot>
  readonly requireRootOwnerBinding: (
    rootId: string,
  ) => RootOwnerServiceEffect<TaskTenancyOwnerBinding>
  readonly getCurrentGoalRevision: (
    rootId: string,
  ) => TaskServiceEffect<Option.Option<TaskGoalRevision>>
  readonly listGoalRevisions: (
    rootId: string,
    taskId?: string,
  ) => TaskServiceEffect<ReadonlyArray<TaskGoalRevision>>
}

export type TaskServiceApi = RootQueryApi
export class TaskService extends Context.Service<TaskService, TaskServiceApi>()(
  "@outer/distro/TaskService",
) {}
export const taskServiceLayer = Layer.effect(
  TaskService,
  Effect.gen(function* () {
    const stored = yield* OuterRootRepository
    const tenancy = yield* TaskTenancyOwnerQueryService
    const reader = yield* Effect.serviceOption(ConversationReader)
    const withReader = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Option.isNone(reader)
        ? effect
        : effect.pipe(Effect.provideService(ConversationReader, reader.value))
    const repository: OuterRootRepositoryApi = {
      ...stored,
      getRoot: (...input) => withReader(stored.getRoot(...input)),
      getRootForIdentity: (input) =>
        withReader(stored.getRootForIdentity(input)),
      listRoots: () => withReader(stored.listRoots()),
      listRootsForIdentity: (input) =>
        withReader(stored.listRootsForIdentity(input)),
    }
    const getRootForIdentity: TaskServiceApi["getRootForIdentity"] = (input) =>
      repository.getRootForIdentity(input)

    const listRootsForIdentity: TaskServiceApi["listRootsForIdentity"] = (
      input,
    ) => repository.listRootsForIdentity(input)

    const getRootByTaskForIdentity: TaskServiceApi["getRootByTaskForIdentity"] =
      (input) =>
        Effect.map(
          listRootsForIdentity({ identity: input.identity }),
          (taskTrees) => {
            const taskTree = taskTrees.find((candidate) =>
              candidate.tasks.some((task) => task.taskId === input.taskId),
            )
            return taskTree ? Option.some(taskTree) : Option.none()
          },
        )

    const getRequiredRoot = (rootId: string, operation: string) =>
      Effect.gen(function* () {
        const taskTree = yield* repository.getRoot(rootId)
        if (Option.isSome(taskTree)) return taskTree.value
        return yield* Effect.fail(
          new TaskPolicyError({
            rootId,
            operation,
            reason: `root Task "${rootId}" does not exist.`,
          }),
        )
      })

    const assertRootOwner: TaskServiceApi["assertRootOwner"] = (input) =>
      Effect.gen(function* () {
        yield* tenancy.assertOwner({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: { kind: "task", taskId: input.rootId },
          ownerPrincipal: input.ownerPrincipal,
        })
        return yield* getRequiredRoot(input.rootId, "assertRootOwner")
      })

    const requireRootOwnerBinding: TaskServiceApi["requireRootOwnerBinding"] = (
      rootId,
    ) =>
      tenancy.require({
        schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
        rootRef: { kind: "task", taskId: rootId },
      })

    const getSubtreeForOwner: TaskServiceApi["getSubtreeForOwner"] = (input) =>
      Effect.gen(function* () {
        yield* tenancy.assertOwner({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: { kind: "task", taskId: input.rootId },
          ownerPrincipal: input.ownerPrincipal,
        })
        return yield* withReader(
          repository.getSubtree({
            rootId: input.rootId,
            taskId: input.taskId,
            viewerPrincipalId:
              input.ownerPrincipal.kind === "context_identity"
                ? input.ownerPrincipal.contextIdentityId
                : input.ownerPrincipal.collectiveContextId,
          }),
        )
      })

    const getRootClosureForOwner: TaskServiceApi["getRootClosureForOwner"] = (
      input,
    ) =>
      Effect.gen(function* () {
        yield* tenancy.assertOwner({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: { kind: "task", taskId: input.rootId },
          ownerPrincipal: input.ownerPrincipal,
        })
        return yield* repository.getRootClosure(input.rootId)
      })

    const getRootForOwner: TaskServiceApi["getRootForOwner"] = (input) =>
      getSubtreeForOwner({ ...input, taskId: input.rootId })

    const listRootsForOwner: TaskServiceApi["listRootsForOwner"] = (input) =>
      Effect.gen(function* () {
        const bindings = yield* tenancy.listByOwner({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          ownerPrincipal: input.ownerPrincipal,
        })
        const values = yield* Effect.forEach(bindings, (binding) =>
          getRootForOwner({
            rootId: binding.rootRef.taskId,
            ownerPrincipal: input.ownerPrincipal,
          }),
        )
        return values.flatMap(Option.toArray)
      })

    return TaskService.of({
      requireFolderScopeRevision: (rootId) =>
        Effect.gen(function* () {
          const revision = yield* repository.getFolderScopeRevision(rootId)
          if (Option.isNone(revision))
            return yield* Effect.fail(
              new TaskPolicyError({
                rootId,
                operation: "requireFolderScopeRevision",
                reason: "The root Task folder scope is absent.",
              }),
            )
          return revision.value
        }),
      requireExecutionIdentity: (rootId) =>
        Effect.gen(function* () {
          const identity = yield* repository.getTaskIdentity(rootId)
          if (Option.isNone(identity))
            return yield* Effect.fail(
              new TaskPolicyError({
                rootId,
                operation: "requireExecutionIdentity",
                reason: "The root Task execution context is absent.",
              }),
            )
          return identity.value
        }),
      requireSnapshot: (rootId) => getRequiredRoot(rootId, "requireSnapshot"),
      getRoot: repository.getRoot,
      getRootForIdentity,
      getRootByTaskForIdentity,
      getRootForOwner,
      getRootClosure: repository.getRootClosure,
      getRootClosureForOwner,
      getSubtreeForOwner,
      listRoots: repository.listRoots,
      listRootUsageMetadata: repository.listRootUsageMetadata,
      listRootsForIdentity,
      listRootsForOwner,
      assertRootOwner,
      requireRootOwnerBinding,
      getCurrentGoalRevision: repository.getCurrentGoalRevision,
      listGoalRevisions: repository.listGoalRevisions,
    })
  }),
)
