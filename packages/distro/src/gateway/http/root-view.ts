import { personRef } from "@outer/gate/contracts/context-identity"
import type { TaskTenancyOwnerFailure } from "@outer/gate/contracts/task-tenancy-owner"
import {
  RUNTIME_EVENT_SPACE_CHANGED,
  RUNTIME_EVENT_TASK_CHANGED,
  RUNTIME_EVENT_TASK_CONVERSATION_ENTRY,
} from "@outer/gate/contracts/runtime-rpc"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import { type TaskId, TaskIdSchema } from "@outer/gate/contracts/task-refs"
import type { RuntimeEventEnvelope } from "@outer/gate"
import {
  Cause,
  Data,
  Duration,
  Effect,
  Option,
  Queue,
  Schema,
  Semaphore,
} from "effect"
import {
  type AppSocketTaskViewChangeParams,
  treePatch,
} from "@outer/gate/contracts/app-socket-rpc"
import { jsonRpcNotification } from "#outer/gateway/http/runtime-rpc-dispatcher"
import type { GatewaySocketConnection } from "#outer/gateway/http/types"
import { TaskSpaceAccess } from "#outer/spaces/task-space-access"
import { TaskService, type RootOwnerServiceFailure } from "#outer/roots/service"
import { OuterTaskRepository } from "#outer/task/persistence/repository"

export class RootViewRefused extends Data.TaggedError("RootViewRefused")<{
  readonly rootId: string
  readonly reason: string
  readonly message: string
}> {}

export const refuseRootView = (rootId: string, reason: string) =>
  new RootViewRefused({
    rootId,
    reason,
    message: `root Task ${rootId} is not visible: ${reason}.`,
  })

type TaskViewer = {
  readonly personId: string
  readonly approvedSpaceIds: ReadonlySet<string> | null
}

const isTenancyRefusal = (
  error: RootOwnerServiceFailure,
): error is TaskTenancyOwnerFailure =>
  error._tag === "TaskTenancyOwnerFailure" &&
  error.code !== "persistence_failure"

export function authorizeTaskViewer(
  input: TaskViewer & { readonly rootId: string },
) {
  const refused = (reason: string) => refuseRootView(input.rootId, reason)
  return Effect.gen(function* () {
    const ownerPrincipal = personRef(input.personId)
    const taskTree = yield* (yield* TaskService)
      .getRootForOwner({ rootId: input.rootId, ownerPrincipal })
      .pipe(
        Effect.catchIf(isTenancyRefusal, () =>
          Effect.fail(refused("the root Task owner did not match")),
        ),
      )
    if (Option.isNone(taskTree))
      return yield* Effect.fail(
        refused("the viewer does not own the root Task"),
      )
    yield* (yield* TaskSpaceAccess)
      .requireRoot({
        rootId: input.rootId,
        viewerPrincipal: ownerPrincipal,
        approvedSpaceIds: input.approvedSpaceIds,
      })
      .pipe(
        Effect.catchIf(
          (error) => error.code !== "unavailable",
          () =>
            Effect.fail(
              refused("the root Task is outside the approved Spaces"),
            ),
        ),
      )
    return { ownerPrincipal, taskTree: taskTree.value }
  })
}

export const readRootView = (input: TaskViewer & { readonly rootId: string }) =>
  authorizeTaskViewer(input).pipe(Effect.map(({ taskTree }) => taskTree))

const taskChangeEventTypes: ReadonlySet<string> = new Set([
  RUNTIME_EVENT_TASK_CHANGED,
  RUNTIME_EVENT_TASK_CONVERSATION_ENTRY,
])

const TASK_FOLLOW_COALESCE = Duration.millis(60)

const treeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))

type TaskFollow = {
  seq: number
  held: Schema.Json | null
}

export function makeTaskFollowWatch<E, R>(input: {
  readonly connection: Effect.Effect<GatewaySocketConnection | null>
  readonly read: (
    rootId: string,
  ) => Effect.Effect<TaskSnapshot, RootViewRefused | E, R>
  readonly refused: (
    connection: GatewaySocketConnection,
    error: RootViewRefused,
  ) => Effect.Effect<void>
}) {
  return Effect.gen(function* () {
    const tasks = yield* OuterTaskRepository
    const follows = new Map<TaskId, TaskFollow>()
    const dirty = new Set<TaskId>()
    const changed = yield* Queue.sliding<true>(1)
    const markDirty = (rootIds: Iterable<TaskId>) => {
      for (const rootId of rootIds) dirty.add(rootId)
      Queue.offerUnsafe(changed, true)
    }
    const sending = yield* Semaphore.make(1)
    const requests = new Map<TaskId, number>()
    const inFlightFollows = new Map<TaskId, number>()
    const requested = (rootId: TaskId) => {
      const request = (requests.get(rootId) ?? 0) + 1
      requests.set(rootId, request)
      return request
    }
    const pruneRequestCounter = (rootId: TaskId) => {
      if ((inFlightFollows.get(rootId) ?? 0) === 0) {
        inFlightFollows.delete(rootId)
        requests.delete(rootId)
      }
    }
    const send = (
      connection: GatewaySocketConnection,
      params:
        | AppSocketTaskViewChangeParams
        | Omit<AppSocketTaskViewChangeParams, "tree">,
    ) => {
      if (!connection.closed)
        connection.sendLive(jsonRpcNotification("task.view.change", params))
    }
    const deliver = (connection: GatewaySocketConnection, rootId: TaskId) =>
      Effect.suspend(() =>
        connection.closed ? Effect.void : input.read(rootId),
      ).pipe(
        Effect.flatMap((taskTree) =>
          taskTree === undefined
            ? Effect.void
            : treeJson(JSON.stringify(taskTree)).pipe(
                Effect.orDie,
                Effect.map((next) => {
                  const follow = follows.get(rootId)
                  if (follow === undefined) return
                  if (follow.held === null) {
                    follow.seq += 1
                    follow.held = next
                    send(connection, {
                      rootId,
                      seq: follow.seq,
                      tree: taskTree,
                    })
                    return
                  }
                  const patch = treePatch(follow.held, next)
                  follow.held = next
                  if (patch === null) return
                  follow.seq += 1
                  send(connection, { rootId, seq: follow.seq, patch })
                }),
              ),
        ),
        Effect.catchIf(
          (error): error is RootViewRefused => error instanceof RootViewRefused,
          (error) =>
            Effect.sync(() => {
              follows.delete(rootId)
            }).pipe(Effect.andThen(input.refused(connection, error))),
        ),
      )
    const keepFollowing = <A, E2, R2>(
      rootId: string,
      delivery: Effect.Effect<A, E2, R2>,
    ) =>
      delivery.pipe(
        Effect.asVoid,
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning(
              `The root Task view for ${rootId} could not be delivered and stays followed.`,
              cause,
            ),
        ),
      )
    yield* Effect.forever(
      Effect.gen(function* () {
        yield* Queue.take(changed)
        const connection = yield* input.connection
        if (connection === null || connection.closed) {
          dirty.clear()
          return
        }
        yield* connection.drained
        yield* Effect.sleep(TASK_FOLLOW_COALESCE)
        yield* Queue.clear(changed)
        const batch = [...dirty]
        dirty.clear()
        for (const rootId of batch)
          if (follows.has(rootId)) {
            yield* connection.drained
            if (connection.closed) return
            yield* keepFollowing(
              rootId,
              sending.withPermit(deliver(connection, rootId)),
            )
          }
      }),
    ).pipe(Effect.forkScoped)
    const rootOfTask = (taskId: string) =>
      tasks.getTask(taskId).pipe(
        Effect.map(
          Option.flatMap((task) =>
            Schema.decodeUnknownOption(TaskIdSchema)(task.rootRef.taskId),
          ),
        ),
        Effect.orElseSucceed(() => Option.none<TaskId>()),
      )
    return {
      size: () => follows.size,
      follow: (rootId: TaskId) =>
        Effect.gen(function* () {
          const request = requested(rootId)
          inFlightFollows.set(rootId, (inFlightFollows.get(rootId) ?? 0) + 1)
          const connection = yield* input.connection
          if (connection !== null) yield* connection.drained
          yield* sending.withPermit(
            Effect.gen(function* () {
              if (requests.get(rootId) !== request) return
              if (connection !== null && connection.closed) return
              const taskTree = yield* input.read(rootId)
              if (requests.get(rootId) !== request) return
              const next = yield* treeJson(JSON.stringify(taskTree)).pipe(
                Effect.orDie,
              )
              const follow = follows.get(rootId) ?? { seq: 0, held: null }
              follow.seq += 1
              follow.held = next
              follows.set(rootId, follow)
              if (connection !== null)
                send(connection, { rootId, seq: follow.seq, tree: taskTree })
            }),
          )
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              const remaining = (inFlightFollows.get(rootId) ?? 1) - 1
              if (remaining <= 0) inFlightFollows.delete(rootId)
              else inFlightFollows.set(rootId, remaining)
              pruneRequestCounter(rootId)
            }),
          ),
        ),
      unfollow: (rootId: TaskId) =>
        Effect.sync(() => {
          requested(rootId)
          follows.delete(rootId)
          pruneRequestCounter(rootId)
        }),
      observe: (event: RuntimeEventEnvelope) =>
        Effect.gen(function* () {
          if (follows.size === 0) return
          if (event.type === RUNTIME_EVENT_SPACE_CHANGED) {
            markDirty(follows.keys())
            return
          }
          if (!taskChangeEventTypes.has(event.type)) return
          const taskId = event.properties?.["taskId"]
          if (typeof taskId !== "string") return
          const rootId = yield* rootOfTask(taskId)
          if (Option.isSome(rootId) && follows.has(rootId.value))
            markDirty([rootId.value])
        }),
    }
  })
}
