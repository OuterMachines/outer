import type { TaskView } from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import { UNPLACED_PLACE } from "#outer/execution-core/plan"
import {
  type HandleRow,
  hadGatewayAttachment,
  liveGatewayHandlesOfTask,
} from "#outer/handles/store"
import { confirmGatewayRoute } from "#outer/handles/peer"
import { TaskHolders } from "#outer/lead/task-holders"
import { resourceRevision } from "#outer/spaces/resource-seat"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import { TaskQueryService } from "#outer/task/queries/service"

export function gatewayHandleDigest(
  database: SqliteGatewayDatabaseService,
  parent: Pick<TaskView, "identity" | "taskId" | "rootRef">,
  selected: readonly HandleRow[],
) {
  return Effect.gen(function* () {
    const handles = selected.filter(
      (handle) => handle.locationKind === "gateway",
    )
    if (handles.length === 0) return null
    const attached = yield* liveGatewayHandlesOfTask(database, parent.taskId)
    const byHandle = new Map(
      attached.map(({ handle, attachment }) => [
        JSON.stringify([handle.serverId, handle.handleId]),
        attachment,
      ]),
    )
    const entries = handles.map((handle) => {
      const source = byHandle.get(
        JSON.stringify([handle.serverId, handle.handleId]),
      )
      return resourceRevision({
        serverId: handle.serverId,
        handleId: handle.handleId,
        madeBy: handle.madeByTaskId,
        personId: handle.personId,
        spaceId: handle.spaceId,
        createdAt: handle.createdAtMillis,
        sharing: handle.sharing,
        source:
          source === undefined
            ? null
            : {
                attachedAt: source.attachedAtMillis,
                inherit: source.inherit,
                role: source.role,
              },
      })
    })
    return resourceRevision({
      parent: parent.taskId,
      root: parent.rootRef.taskId,
      spaceId: parent.identity.spaceId,
      personId: parent.identity.personId,
      handles: entries.toSorted(),
    })
  })
}

export const unconfirmedGatewayAttachment = {
  kind: "refused",
  refusal:
    "The parent Gateway could not confirm this child's handle attachment after admission. Create a new child with a live handle or turn off handle inheritance.",
} as const

const detached = {
  kind: "refused",
  refusal:
    "The parent Task’s Gateway handle was detached or changed before this child could start. Create a new child with a live handle or turn off handle inheritance.",
} as const

export function childGatewayHandles(task: TaskView) {
  return Effect.gen(function* () {
    const metadata = task.origin.metadata
    const owner = metadata?.childGatewayComputerId
    const digest = metadata?.childGatewayHandleDigest
    if (owner === undefined && digest === undefined) return "ready" as const
    if (typeof digest !== "string" || typeof owner !== "string") return null
    if (owner !== (yield* (yield* TaskHolders).computer))
      return yield* confirmGatewayRoute(task, owner, digest)
    if (
      task.attempts.some(
        (attempt) =>
          attempt.place !== undefined &&
          attempt.place.placeId !== UNPLACED_PLACE &&
          attempt.status !== "planned" &&
          attempt.status !== "queued",
      )
    )
      return "ready" as const
    const id = parentTaskIdOf(task)
    if (!id || id !== metadata?.parentTaskId) return null
    const parent = yield* (yield* TaskQueryService).getTask(id)
    if (
      Option.isNone(parent) ||
      parent.value.rootRef.taskId !== task.rootRef.taskId ||
      parent.value.identity.spaceId !== task.identity.spaceId ||
      parent.value.identity.personId !== task.identity.personId
    )
      return null
    if (parent.value.settlement?.lifecycle === "terminal")
      return {
        kind: "refused" as const,
        refusal:
          "The parent Task finished before this child could use its Gateway handle. Create a new child with a live handle or turn off handle inheritance.",
      }
    const database = yield* SqliteGatewayDatabase
    if (!(yield* hadGatewayAttachment(database, task.taskId)))
      return unconfirmedGatewayAttachment
    const active = yield* liveGatewayHandlesOfTask(database, task.taskId)
    if (!active.length) return detached
    const current = yield* gatewayHandleDigest(
      database,
      parent.value,
      active.map(({ handle }) => handle),
    )
    return digest === current ? ("ready" as const) : detached
  })
}
