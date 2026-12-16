import { UsersAuthService } from "@outer/gate"
import { standingSpaceIdOf } from "#outer/spaces/designations"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import type { TaskRef } from "@outer/gate/contracts/task-refs"
import type { OwnerPrincipalRef, TaskView } from "@outer/gate"
import { Effect, Layer, Option } from "effect"
import { TaskSpaceAccess } from "#outer/spaces/task-space-access"
import { TaskService } from "#outer/roots/service"
import {
  type TaskQueryApi,
  TaskQueryService,
} from "#outer/task/queries/service"
import type {
  GatewayRouteHandler,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"

type VisibleTask = {
  readonly taskId: string
  readonly rootRef: { readonly taskId: string }
}

type ViewerScopedRead = {
  readonly [Method in keyof TaskQueryApi]: Parameters<
    TaskQueryApi[Method]
  >[0] extends
    | { readonly ownerPrincipal: OwnerPrincipalRef }
    | { readonly roots: ReadonlyArray<unknown> }
    ? Method
    : never
}[keyof TaskQueryApi]

type ViewerScopedReads = {
  readonly [Method in ViewerScopedRead]: TaskQueryApi[Method]
}

type ReadsNamingNoViewer = {
  readonly [Method in Exclude<
    keyof TaskQueryApi,
    ViewerScopedRead
  >]: TaskQueryApi[Method]
}

function nativeRootSpaceVisibilityReadLayer(input: {
  readonly taskListSpaceId: string | null
}) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const access = yield* TaskSpaceAccess
      const taskTrees = yield* TaskService
      const queries = yield* TaskQueryService
      const rootVisible = (
        taskTree: TaskSnapshot,
        ownerPrincipal: OwnerPrincipalRef,
      ) =>
        access
          .requireRoot({
            rootId: taskTree.root.rootId,
            viewerPrincipal: ownerPrincipal,
            approvedSpaceIds: null,
          })
          .pipe(
            Effect.as(true),
            Effect.catch(() => Effect.succeed(false)),
          )
      const taskVisible = (task: TaskView, ownerPrincipal: OwnerPrincipalRef) =>
        access
          .requireTask({
            rootId: task.rootRef.taskId,
            viewerPrincipal: ownerPrincipal,
            approvedSpaceIds: null,
            taskId: task.taskId,
          })
          .pipe(
            Effect.as(true),
            Effect.catch(() => Effect.succeed(false)),
          )
      const inListedSpace = (grant: { readonly spaceId: string }) =>
        input.taskListSpaceId === null ||
        grant.spaceId === input.taskListSpaceId
      const listedSpace = <Request extends object>(request: Request) =>
        input.taskListSpaceId === null
          ? request
          : { ...request, spaceId: input.taskListSpaceId }
      const rootOwners = (
        roots: ReadonlyArray<{
          readonly rootRef: { readonly taskId: string }
          readonly ownerPrincipal: OwnerPrincipalRef
        }>,
      ) => {
        const owners = new Map(
          roots.map((root) => [root.rootRef.taskId, root.ownerPrincipal]),
        )
        return (task: VisibleTask) => owners.get(task.rootRef.taskId)
      }
      const tasksVisible = <Task extends VisibleTask>(
        records: ReadonlyArray<Task>,
        viewerOf: (task: VisibleTask) => OwnerPrincipalRef | undefined,
        keep: (grant: { readonly spaceId: string }) => boolean,
      ) =>
        access
          .requireTasks({
            tasks: records.flatMap((task) => {
              const viewerPrincipal = viewerOf(task)
              return viewerPrincipal === undefined
                ? []
                : [
                    {
                      taskId: task.taskId,
                      rootId: task.rootRef.taskId,
                      viewerPrincipal,
                    },
                  ]
            }),
            approvedSpaceIds: null,
          })
          .pipe(
            Effect.map((grants) =>
              records.filter((task) => {
                const grant = grants.get(task.taskId)
                return grant !== undefined && keep(grant)
              }),
            ),
            Effect.catch(() => Effect.succeed<ReadonlyArray<Task>>([])),
          )
      const listedFor =
        (viewer: OwnerPrincipalRef) =>
        <Task extends VisibleTask>(records: ReadonlyArray<Task>) =>
          tasksVisible(records, () => viewer, inListedSpace)
      const listedForRoots =
        (
          roots: ReadonlyArray<{
            readonly rootRef: { readonly taskId: string }
            readonly ownerPrincipal: OwnerPrincipalRef
          }>,
        ) =>
        <Task extends VisibleTask>(records: ReadonlyArray<Task>) =>
          tasksVisible(records, rootOwners(roots), inListedSpace)
      const viewerScoped: ViewerScopedReads = {
        getTaskForOwner: (request) =>
          Effect.gen(function* () {
            const task = yield* queries.getTaskForOwner(request)
            if (Option.isNone(task)) return Option.none<TaskView>()
            return (yield* taskVisible(task.value, request.ownerPrincipal))
              ? task
              : Option.none<TaskView>()
          }),
        getTasksForOwner: (request) =>
          queries.getTasksForOwner(request).pipe(
            Effect.flatMap((views) =>
              tasksVisible(
                [...views.values()],
                () => request.ownerPrincipal,
                () => true,
              ),
            ),
            Effect.map(
              (visible) =>
                new Map(visible.map((view) => [view.taskId, view] as const)),
            ),
          ),
        listDeferredTasks: (request) =>
          queries.listDeferredTasks(listedSpace(request)),
        listTaskForOwner: (request) =>
          queries
            .listTaskForOwner(listedSpace(request))
            .pipe(Effect.flatMap(listedFor(request.ownerPrincipal))),
        listTaskItemsForOwner: (request) =>
          queries
            .listTaskItemsForOwner(listedSpace(request))
            .pipe(Effect.flatMap(listedFor(request.ownerPrincipal))),
        listTaskSummariesForOwner: (request) =>
          queries
            .listTaskSummariesForOwner(listedSpace(request))
            .pipe(Effect.flatMap(listedFor(request.ownerPrincipal))),
        listTaskRootRefsForOwner: (request) =>
          queries.listTaskRootRefsForOwner(listedSpace(request)).pipe(
            Effect.flatMap((rootRefs) =>
              access
                .requireTasks({
                  tasks: rootRefs.map((rootRef) => ({
                    taskId: rootRef.taskId,
                    rootId: rootRef.taskId,
                    viewerPrincipal: request.ownerPrincipal,
                  })),
                  approvedSpaceIds: null,
                })
                .pipe(
                  Effect.map((grants) =>
                    rootRefs.filter((rootRef) => {
                      const grant = grants.get(rootRef.taskId)
                      return grant !== undefined && inListedSpace(grant)
                    }),
                  ),
                  Effect.catch(() =>
                    Effect.succeed<ReadonlyArray<TaskRef>>([]),
                  ),
                ),
            ),
          ),
        listTaskForRootOwner: (request) =>
          queries
            .listTaskForRootOwner(request)
            .pipe(Effect.flatMap(listedFor(request.ownerPrincipal))),
        listTaskForRootOwners: (request) =>
          queries
            .listTaskForRootOwners(request)
            .pipe(Effect.flatMap(listedForRoots(request.roots))),
        listTaskItemsForRootOwners: (request) =>
          queries
            .listTaskItemsForRootOwners(request)
            .pipe(Effect.flatMap(listedForRoots(request.roots))),
        listTaskSummariesForRootOwners: (request) =>
          queries
            .listTaskSummariesForRootOwners(request)
            .pipe(Effect.flatMap(listedForRoots(request.roots))),
      }
      const namingNoViewer: ReadsNamingNoViewer = {
        getTask: queries.getTask,
        getTaskWindowed: queries.getTaskWindowed,
        getTaskItem: queries.getTaskItem,
        getTaskRecord: queries.getTaskRecord,
        getTaskWithAttempt: queries.getTaskWithAttempt,
        hasTask: queries.hasTask,
        getStoredTask: queries.getStoredTask,
        getTaskForIdentity: queries.getTaskForIdentity,
        listTask: queries.listTask,
        listTaskUsageMetadata: queries.listTaskUsageMetadata,
        listAttemptUsageMetrics: queries.listAttemptUsageMetrics,
        listTaskForIdentity: queries.listTaskForIdentity,
        listTaskForPerson: queries.listTaskForPerson,
        listTaskUnsettledOrAttempting: queries.listTaskUnsettledOrAttempting,
        getTaskOwnerBinding: queries.getTaskOwnerBinding,
        getTaskAuthor: queries.getTaskAuthor,
        listTaskForRoot: queries.listTaskForRoot,
        listTaskDependingOn: queries.listTaskDependingOn,
        listOpenTasksForReleaseRecovery:
          queries.listOpenTasksForReleaseRecovery,
        listRunningTaskIdsOfPerson: queries.listRunningTaskIdsOfPerson,
        listUnstartedChildTaskIds: queries.listUnstartedChildTaskIds,
        listChildTaskIds: queries.listChildTaskIds,
        listOpenOwnedChildTaskIds: queries.listOpenOwnedChildTaskIds,
        listDependsOnTaskIds: queries.listDependsOnTaskIds,
        listRequestTaskIds: queries.listRequestTaskIds,
        listContinuingRootIds: queries.listContinuingRootIds,
      }
      return Layer.mergeAll(
        Layer.succeed(TaskService, {
          ...taskTrees,
          getRootForOwner: (request) =>
            Effect.gen(function* () {
              const taskTree = yield* taskTrees.getRootForOwner(request)
              if (Option.isNone(taskTree)) return Option.none<TaskSnapshot>()
              return (yield* rootVisible(
                taskTree.value,
                request.ownerPrincipal,
              ))
                ? taskTree
                : Option.none<TaskSnapshot>()
            }),
          listRootsForOwner: (request) =>
            taskTrees
              .listRootsForOwner(request)
              .pipe(
                Effect.flatMap((records) =>
                  Effect.filter(records, (taskTree) =>
                    rootVisible(taskTree, request.ownerPrincipal),
                  ),
                ),
              ),
        }),
        Layer.succeed(
          TaskQueryService,
          TaskQueryService.of({ ...namingNoViewer, ...viewerScoped }),
        ),
      )
    }),
  )
}

function nativeRootSpaceRead(input: {
  readonly route: GatewayRouteInput
  readonly handler: GatewayRouteHandler
  readonly taskList: boolean
}) {
  const url = new URL(input.route.url)
  const named = url.searchParams.get("spaceSlug")
  const taskListSpaceName = input.taskList ? named?.trim() || null : null
  if (input.taskList) url.searchParams.delete("spaceSlug")
  return Effect.gen(function* () {
    const personId =
      taskListSpaceName !== null
        ? (input.route.auth?.personId ??
          (yield* (yield* UsersAuthService).currentPersonId()))
        : null
    const taskListSpaceId =
      taskListSpaceName !== null && personId !== null
        ? Option.getOrElse(
            yield* standingSpaceIdOf(personId, taskListSpaceName),
            () => "",
          )
        : null
    return yield* input
      .handler({ ...input.route, url })
      .pipe(
        Effect.provide(nativeRootSpaceVisibilityReadLayer({ taskListSpaceId })),
      )
  })
}

export function nativeRootSpaceVisible(
  handler: GatewayRouteHandler,
): GatewayRouteHandler {
  return (route) => nativeRootSpaceRead({ route, handler, taskList: false })
}

export function nativeRootSpaceListVisible(
  handler: GatewayRouteHandler,
): GatewayRouteHandler {
  return (route) => nativeRootSpaceRead({ route, handler, taskList: true })
}
