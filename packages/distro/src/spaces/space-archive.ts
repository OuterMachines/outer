import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Cause, Data, Effect, Option, Schema } from "effect"
import {
  outerSpaceMountRemovals,
  outerSpaceMounts,
} from "#outer/database/space-mount-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import type { TaskShellError } from "#outer/task/errors"
import { tableReadFamily } from "#outer/database/table-read-cache"

export const SPACE_ARCHIVED = "space_archived"

export function spaceArchivedMessage(spaceId: string) {
  return `${SPACE_ARCHIVED}: Space ${spaceId} is archived, so nothing new starts in it; its owner mounts it again to bring it back.`
}

export class TaskHeldInArchivedSpace extends Data.TaggedError(
  "TaskHeldInArchivedSpace",
)<{
  readonly taskId: string
  readonly spaceId: string
  readonly message: string
}> {}

const WrappedFailureSchema = Schema.Struct({
  cause: Schema.optional(Schema.Unknown),
})

export function taskHeldInArchivedSpace(
  failure: TaskShellError | Cause.Cause<TaskShellError>,
): Option.Option<TaskHeldInArchivedSpace> {
  let current: unknown = failure
  for (let depth = 0; depth < 16; depth += 1) {
    if (current instanceof TaskHeldInArchivedSpace) return Option.some(current)
    if (Cause.isCause(current)) {
      const first = Cause.findFail(current)
      if (first._tag !== "Success") return Option.none()
      current = first.success.error
      continue
    }
    const wrapped = Schema.decodeUnknownOption(WrappedFailureSchema)(current)
    if (Option.isNone(wrapped) || wrapped.value.cause === undefined)
      return Option.none()
    current = wrapped.value.cause
  }
  return Option.none()
}

export function archivedSpaceIds(owner: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const removed = yield* db
      .selectDistinct({ spaceId: outerSpaceMountRemovals.spaceId })
      .from(outerSpaceMountRemovals)
      .innerJoin(
        outerUserSpaces,
        and(
          eq(outerUserSpaces.id, outerSpaceMountRemovals.spaceId),
          eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
          eq(outerUserSpaces.ownerPrincipalId, owner),
        ),
      )
      .where(eq(outerSpaceMountRemovals.viewerPrincipalId, owner))
      .all()
    if (removed.length === 0) return new Set<string>()
    const mounted = new Set(
      (yield* db
        .select({ spaceId: outerSpaceMounts.spaceId })
        .from(outerSpaceMounts)
        .where(
          and(
            eq(outerSpaceMounts.viewerPrincipalKind, "context_identity"),
            eq(outerSpaceMounts.viewerPrincipalId, owner),
          ),
        )
        .all()).map((row) => row.spaceId),
    )
    return new Set(
      removed.map((row) => row.spaceId).filter((id) => !mounted.has(id)),
    )
  })
}

const keptArchived = tableReadFamily<boolean>()

export function spaceArchived(spaceId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* keptArchived(database).read(
      spaceId,
      "",
      spaceArchivedNow(spaceId),
    )
  })
}

function spaceArchivedNow(spaceId: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const space = yield* db
      .select({
        ownerKind: outerUserSpaces.ownerPrincipalKind,
        ownerId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, spaceId))
      .get()
    if (space === undefined || space.ownerKind !== "context_identity")
      return false
    return (yield* archivedSpaceIds(space.ownerId)).has(spaceId)
  })
}
