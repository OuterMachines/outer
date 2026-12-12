import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { leadTaskHolderKey } from "@outer/gate/contracts/lead"
import type { PlacePeerRequest } from "@outer/gate/contracts/place-peer"
import { runsAsItsOwner } from "@outer/gate/contracts/space-places"
import { and, eq } from "drizzle-orm"
import { outerTaskContinuity } from "#outer/database/joined-place-schema"
import { Effect, Option } from "effect"
import {
  TaskPlaceAuthority,
  type ApprovedOfflinePlace,
} from "#outer/execution-host/task-place"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { LeadContentHere } from "#outer/lead/lead-ports"
import type { OfflineScope } from "#outer/lead/offline-access"
import { taskBirthStamp } from "#outer/lead/task-birth"

export const folderOfCopyKey = (key: string) => {
  const last = key.split(":").at(-1)
  if (!last) return null
  try {
    return decodeURIComponent(last)
  } catch {
    return null
  }
}

export function approveOfflinePlace(input: {
  readonly offline: OfflineScope
  readonly request: PlacePeerRequest
  readonly fromComputer: string
  readonly spaceId: string | undefined
}) {
  return Effect.gen(function* () {
    const { request, offline, fromComputer } = input
    const { action, taskId, placeId, person, offlineBirth } = request
    const spaceId = input.spaceId ?? offlineBirth?.spaceId
    const fresh = offlineBirth !== undefined
    const scope = offline.spaces.find(
      (space) => space.spaceId === spaceId && space.placeIds.includes(placeId),
    )
    if (!scope || !spaceId || offline.noticesOnly || !(yield* offline.valid))
      return undefined
    if (fresh) {
      if (
        input.spaceId !== undefined ||
        request.claim !== undefined ||
        offlineBirth.stamp !== taskBirthStamp(taskId, fromComputer)
      )
        return undefined
      const database = yield* SqliteGatewayDatabase
      const held = yield* database.db
        .select({ key: outerLeadObjects.key })
        .from(outerLeadObjects)
        .where(eq(outerLeadObjects.key, leadTaskHolderKey(taskId)))
        .get()
      if (held) return undefined
    } else if (
      request.claim &&
      request.claim.owner !== person.contextIdentityId
    )
      return undefined
    const authority = yield* TaskPlaceAuthority
    const here = yield* authority.localComputerId
    if (offline.host !== here) return undefined
    const choice = {
      placeId,
      host: { computerId: here },
      source: "chosen" as const,
    }
    const check = fresh
      ? yield* authority.check({
          choice,
          author: person,
          spaceId,
          isolatedOnly: true,
        })
      : yield* authority.checkTask(taskId, choice)
    if (
      !check ||
      check.refusal ||
      !check.attachment ||
      !check.declaration?.available ||
      check.declaration.host.computerId !== here ||
      runsAsItsOwner(check.declaration) ||
      check.declaration.joined !== undefined
    )
      return undefined
    const inFolder = (key: string) =>
      scope.folderIds.includes(folderOfCopyKey(key) ?? "")
    switch (action.kind) {
      case "call": {
        const op = action.operation
        if (
          action.granted ||
          op.kind === "mcp.call" ||
          op.kind === "mcp.watch" ||
          (op.kind === "process.start" &&
            (op.outsideSandbox || op.judge || op.toolServer))
        )
          return undefined
        if (
          [
            "run",
            "process.start",
            "file.write",
            "file.remove",
            "file.mkdir",
          ].includes(op.kind) &&
          !action.receiptAttemptId
        )
          return undefined
        break
      }
      case "open":
      case "copy.hold":
      case "copy.update": {
        const storage = yield* Effect.serviceOption(LeadContentHere)
        const copies = action.kind === "open" ? action.copies : [action]
        for (const copy of copies) {
          const folder = folderOfCopyKey(copy.key)
          if (
            !folder ||
            !scope.folderIds.includes(folder) ||
            ("disk" in copy && copy.disk)
          )
            return undefined
          for (const entry of copy.entries) {
            if (entry.kind !== "file") continue
            if (
              Option.isNone(storage) ||
              Option.isNone(storage.value.folders) ||
              !(yield* storage.value.folders.value.maySend(
                person,
                entry.contentDigest,
                folder,
              ))
            )
              return undefined
          }
        }
        break
      }
      case "copy.capture":
      case "copy.read":
      case "copy.outputs":
        if (!inFolder(action.key)) return undefined
        break
      case "await":
      case "close":
      case "running":
        break
      default:
        return undefined
    }
    if (offlineBirth) {
      const database = yield* SqliteGatewayDatabase
      const table = outerTaskContinuity
      const binding = {
        ownerId: person.contextIdentityId,
        taskId,
        spaceId,
        localBirth: offlineBirth.stamp,
        needsReview: false,
        cancellationPending: false,
      }
      if (action.kind === "open" || action.kind === "close")
        yield* database.db
          .insert(table)
          .values(binding)
          .onConflictDoNothing()
          .run()
      const held = yield* database.db
        .select({ taskId: table.taskId })
        .from(table)
        .where(
          and(
            eq(table.ownerId, binding.ownerId),
            eq(table.taskId, taskId),
            eq(table.spaceId, spaceId),
            eq(table.localBirth, offlineBirth.stamp),
          ),
        )
        .get()
      if (!held) return undefined
    }
    return {
      taskId,
      personId: person.contextIdentityId,
      fromComputer,
      spaceId,
      placeId,
      fresh,
      check,
      valid: offline.valid,
    } satisfies ApprovedOfflinePlace
  }).pipe(Effect.orElseSucceed(() => undefined))
}
