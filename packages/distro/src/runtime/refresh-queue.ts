import { GatewayEventBus, type UserRuntimeStateSnapshot } from "@outer/gate"
import { Effect } from "effect"
import { OuterUsersRepository } from "#outer/users/repository"
import { createRuntimeEvent } from "#outer/runtime/events"
import {
  hasRuntimeRefreshBlockingTask,
  queueUserRuntimeRefreshIfBlocked,
} from "#outer/runtime/refresh-queue-gate"
import {
  OuterRuntimeRefreshQueueRepository,
  type QueuedRuntimeRefresh,
} from "#outer/runtime/refresh-queue-repository"
import { toRuntimeSnapshot } from "#outer/runtime/services/user-runtime-records"
import {
  applyUserRuntimeRefreshNow,
  reloadSpacePluginsNow,
} from "#outer/runtime/services/user-runtime-service"
import type { UserRuntimeRefreshRequest } from "#outer/runtime/user-runtime-refresh-request-service"
import { OuterUserRuntimeRepository } from "#outer/runtime/user-runtime-repository"

function runtimeReady(runtime: UserRuntimeStateSnapshot | null): boolean {
  return runtime?.ready === true && runtime.lifecycleState === "ready"
}

function coalescedRuntimeRefreshReason(
  refreshes: ReadonlyArray<{ readonly reason: string }>,
): string {
  if (refreshes.length === 0) return "runtime_refresh"
  if (refreshes.length === 1) return refreshes[0]?.reason ?? "runtime_refresh"
  return `runtime_refresh_queue:${refreshes.map((refresh) => refresh.reason).join("|")}`
}

export function queueOrRefreshUserRuntime(input: {
  readonly personId: string
  readonly reason: string
}) {
  return Effect.gen(function* () {
    if (yield* queueUserRuntimeRefreshIfBlocked(input)) return true
    yield* applyUserRuntimeRefreshNow(input)
    return false
  })
}

export function queueOrReloadSpacePlugins(input: UserRuntimeRefreshRequest) {
  const pluginIds = input.pluginIds
  if (pluginIds === "all") return queueOrRefreshUserRuntime(input)
  return Effect.gen(function* () {
    if (
      yield* queueUserRuntimeRefreshIfBlocked({
        personId: input.personId,
        reason: input.reason,
        plugins: { spaceId: input.spaceId, pluginIds },
      })
    )
      return true
    yield* reloadSpacePluginsNow({ ...input, pluginIds })
    return false
  })
}

function applyQueuedRuntimeRefreshes(
  personId: string,
  refreshes: ReadonlyArray<QueuedRuntimeRefresh>,
) {
  return Effect.gen(function* () {
    const reason = coalescedRuntimeRefreshReason(refreshes)
    const queued = refreshes.flatMap(({ plugins }) =>
      plugins === null ? [] : [plugins],
    )
    if (queued.length < refreshes.length) {
      yield* applyUserRuntimeRefreshNow({ personId, reason })
      return
    }
    const reloads = new Map<string, Set<string>>()
    for (const plugins of queued) {
      const pluginIds = reloads.get(plugins.spaceId) ?? new Set<string>()
      for (const pluginId of plugins.pluginIds) pluginIds.add(pluginId)
      reloads.set(plugins.spaceId, pluginIds)
    }
    for (const [spaceId, pluginIds] of reloads)
      yield* reloadSpacePluginsNow({
        personId,
        spaceId,
        pluginIds: [...pluginIds].toSorted(),
        reason,
      })
  })
}

function drainQueuedUserRuntimeRefreshes(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const runtimeRefreshQueue = yield* OuterRuntimeRefreshQueueRepository
    const users = yield* OuterUsersRepository
    if (
      !(yield* runtimeRefreshQueue.hasQueuedRuntimeRefresh(input)) ||
      (yield* hasRuntimeRefreshBlockingTask(input.personId))
    ) {
      return { drained: 0 }
    }
    const user = yield* users.loginOfPerson(input.personId)
    if (user?.status !== "active") {
      return {
        drained: yield* runtimeRefreshQueue.clearQueuedRuntimeRefreshes(input),
      }
    }
    const refreshes =
      yield* runtimeRefreshQueue.claimQueuedRuntimeRefreshes(input)
    if (refreshes.length > 0)
      yield* applyQueuedRuntimeRefreshes(input.personId, refreshes)
    if (refreshes.length > 0) {
      const eventBus = yield* GatewayEventBus
      yield* eventBus.publish(
        createRuntimeEvent({
          personId: input.personId,
          type: "runtime.user_runtime.refresh_queue_drained",
          source: "runtime_refresh_queue",
          properties: {
            drained: refreshes.length,
            reasons: refreshes.map((refresh) => refresh.reason),
          },
        }),
      )
    }
    return { drained: refreshes.length }
  })
}

function drainQueuedUserRuntimeRefreshesWhenReady(input: {
  readonly personId: string
  readonly runtime?: UserRuntimeStateSnapshot | null
}) {
  return Effect.gen(function* () {
    const userRuntimes = yield* OuterUserRuntimeRepository
    const record = input.runtime
      ? null
      : yield* userRuntimes.getUserRuntime(input.personId)
    const runtime = input.runtime ?? (record ? toRuntimeSnapshot(record) : null)
    if (!runtimeReady(runtime)) return { drained: 0 }
    return yield* drainQueuedUserRuntimeRefreshes({ personId: input.personId })
  })
}

export function drainEveryQueuedUserRuntimeRefresh() {
  return Effect.gen(function* () {
    const queue = yield* OuterRuntimeRefreshQueueRepository
    const people = yield* queue.listPeopleWithQueuedRuntimeRefreshes()
    if (people.length === 0) return false
    for (const personId of people)
      yield* drainQueuedUserRuntimeRefreshesWhenReady({ personId })
    return (yield* queue.listPeopleWithQueuedRuntimeRefreshes()).length > 0
  })
}
