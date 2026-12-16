import type { TaskFolderScopeRevision } from "@outer/gate/contracts/space-folders"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import type { TaskGoalRevision } from "@outer/gate/contracts/root-goal"
import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import type { TaskIdentityContext } from "@outer/gate/contracts/task"
import type { TaskClosure } from "@outer/gate/contracts/task-authority"
import { Context as EffectContext, Data, Effect, Layer, Option } from "effect"
import {
  makeTaskAuthorityQuery,
  type RootUsageMetadata,
} from "#outer/roots/authority-query-service"
import { taskAuthorityRepositoryLayer } from "#outer/roots/authority-repository"

export class RootRepositoryMissingTaskError extends Data.TaggedError(
  "RootRepositoryMissingTaskError",
)<{
  readonly rootId: string
  readonly operation: string
}> {}

export class RootRepositoryDecodeError extends Data.TaggedError(
  "RootRepositoryDecodeError",
)<{
  readonly operation: string
  readonly message: string
  readonly data?: GatewayJsonObject
}> {}

export type RootRepositoryFailure =
  | RootRepositoryDecodeError
  | RootRepositoryMissingTaskError

export type RootRepositoryEffect<A> = Effect.Effect<A, RootRepositoryFailure>

export type OuterRootRepositoryApi = {
  readonly getFolderScopeRevision: (
    rootId: string,
  ) => RootRepositoryEffect<Option.Option<TaskFolderScopeRevision>>
  readonly getRoot: (
    rootId: string,
    viewerPrincipalId?: string | null,
  ) => RootRepositoryEffect<Option.Option<TaskSnapshot>>
  readonly getSubtree: (input: {
    readonly rootId: string
    readonly taskId: string
    readonly viewerPrincipalId: string | null
  }) => RootRepositoryEffect<Option.Option<TaskSnapshot>>
  readonly getRootClosure: (
    rootId: string,
  ) => RootRepositoryEffect<
    Option.Option<{ readonly closed: TaskClosure | null }>
  >
  readonly getTaskIdentity: (
    rootId: string,
  ) => RootRepositoryEffect<
    Option.Option<{ readonly personId: string; readonly spaceId: string }>
  >
  readonly listRoots: () => RootRepositoryEffect<ReadonlyArray<TaskSnapshot>>
  readonly listRootUsageMetadata: (
    rootIds: ReadonlyArray<string>,
  ) => RootRepositoryEffect<ReadonlyArray<RootUsageMetadata>>
  readonly getRootForIdentity: (input: {
    readonly rootId: string
    readonly identity: TaskIdentityContext
  }) => RootRepositoryEffect<Option.Option<TaskSnapshot>>
  readonly listRootsForIdentity: (input: {
    readonly identity: TaskIdentityContext
  }) => RootRepositoryEffect<ReadonlyArray<TaskSnapshot>>
  readonly listGoalRevisions: (
    rootId: string,
    taskId?: string,
  ) => RootRepositoryEffect<ReadonlyArray<TaskGoalRevision>>
  readonly getCurrentGoalRevision: (
    rootId: string,
  ) => RootRepositoryEffect<Option.Option<TaskGoalRevision>>
}

export class OuterRootRepository extends EffectContext.Service<
  OuterRootRepository,
  OuterRootRepositoryApi
>()("@outer/distro/OuterRootRepository") {}

const boundary = <A, E>(operation: string, effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.mapError((cause) =>
      cause instanceof RootRepositoryMissingTaskError ||
      cause instanceof RootRepositoryDecodeError
        ? cause
        : new RootRepositoryDecodeError({
            operation,
            message: String(cause),
          }),
    ),
  )
export const outerRootRepositoryLayer = Layer.effect(
  OuterRootRepository,
  Effect.gen(function* () {
    const queries = yield* makeTaskAuthorityQuery.pipe(
      Effect.provide(taskAuthorityRepositoryLayer),
    )
    const getRoot: OuterRootRepositoryApi["getRoot"] = (
      rootId,
      viewerPrincipalId,
    ) => boundary("getRoot", queries.getRoot(rootId, viewerPrincipalId))
    return OuterRootRepository.of({
      getRoot,
      getSubtree: (input) => boundary("getSubtree", queries.getSubtree(input)),
      getFolderScopeRevision: (rootId) =>
        boundary(
          "getFolderScopeRevision",
          queries.getFolderScopeRevision(rootId),
        ),
      getRootClosure: (rootId) =>
        boundary("getRootClosure", queries.getRootClosure(rootId)),
      getTaskIdentity: (rootId) =>
        boundary("getTaskIdentity", queries.getTaskIdentity(rootId)),
      getRootForIdentity: (input) =>
        boundary("getRootForIdentity", queries.getRootForIdentity(input)),
      listRoots: () => boundary("listRoots", queries.listRoots()),
      listRootUsageMetadata: (rootIds) =>
        boundary(
          "listRootUsageMetadata",
          queries.listRootUsageMetadata(rootIds),
        ),
      listRootsForIdentity: (input) =>
        boundary("listRootsForIdentity", queries.listRootsForIdentity(input)),
      listGoalRevisions: (rootId, taskId) =>
        boundary(
          "listGoalRevisions",
          queries.listGoalRevisions(rootId, taskId),
        ),
      getCurrentGoalRevision: (rootId) =>
        boundary(
          "getCurrentGoalRevision",
          queries.getCurrentGoalRevision(rootId),
        ),
    })
  }),
)
