import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { Data, Effect, Option } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { spacesStoodIn } from "#outer/spaces/space-standing"
import {
  requireTaskControlAuthorPrincipal,
  type TaskControlAuthorRecord,
  type TaskControlOperation,
} from "#outer/task/authority/task-control-author"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { rootRowWhere } from "#outer/roots/root-space"
import { declaredRootOf } from "#outer/spaces/default-root"
import { canAdministerSpace } from "#outer/spaces/space-administration"

export class SharedSpaceTaskAuthorError extends Data.TaggedError(
  "SharedSpaceTaskAuthorError",
)<{
  readonly rootId: string
  readonly message: string
}> {}

type SharedSpaceTaskVisibility = {
  readonly rootId: string
  readonly tenancyOwner: OwnerPrincipalRef
  readonly spaceId: string
  readonly spaceSlug: string
  readonly access: "tenancy_owner" | "space_member"
}

function principalOf(kind: string, id: string): OwnerPrincipalRef {
  return kind === "collective"
    ? { kind: "collective", collectiveContextId: id }
    : { kind: "context_identity", contextIdentityId: id }
}

function activeMemberSpaceIds(viewer: OwnerPrincipalRef) {
  return Effect.gen(function* () {
    if (viewer.kind !== "context_identity") return new Set<string>()
    return yield* spacesStoodIn(
      yield* SqliteGatewayDatabase,
      viewer.contextIdentityId,
    )
  })
}

function taskPlacements(
  rootIds: ReadonlyArray<string> | null,
  spaceIds: ReadonlyArray<string> | null,
) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    if (
      (rootIds !== null && rootIds.length === 0) ||
      (spaceIds !== null && spaceIds.length === 0)
    )
      return []
    return yield* db
      .select({
        rootId: taskRows.rootId,
        spaceId: taskRows.spaceId,
        spaceSlug: outerUserSpaces.slug,
        spaceOwnerKind: outerUserSpaces.ownerPrincipalKind,
        spaceOwnerId: outerUserSpaces.ownerPrincipalId,
        privateTo: taskRows.declaredMember,
      })
      .from(taskRows)
      .innerJoin(outerUserSpaces, eq(outerUserSpaces.id, taskRows.spaceId))
      .where(
        and(
          eq(taskRows.taskId, taskRows.rootId),
          rootIds === null ? undefined : inArray(taskRows.rootId, [...rootIds]),
          spaceIds === null
            ? undefined
            : inArray(taskRows.spaceId, [...spaceIds]),
        ),
      )
      .all()
  })
}

type TaskPlacementRow = Effect.Success<
  ReturnType<typeof taskPlacements>
>[number]

function visibilityOf(input: {
  readonly row: TaskPlacementRow
  readonly viewer: OwnerPrincipalRef
  readonly memberSpaceIds: ReadonlySet<string>
  readonly administers: boolean
  readonly readsPrivateRoots: boolean
}): Option.Option<SharedSpaceTaskVisibility> {
  const tenancyOwner = principalOf(
    input.row.spaceOwnerKind,
    input.row.spaceOwnerId,
  )
  const base = {
    rootId: input.row.rootId,
    tenancyOwner,
    spaceId: input.row.spaceId,
    spaceSlug: input.row.spaceSlug,
  }
  if (
    !input.readsPrivateRoots &&
    input.row.privateTo !== null &&
    (input.viewer.kind !== "context_identity" ||
      input.viewer.contextIdentityId !== input.row.privateTo)
  )
    return Option.none()
  if (ownerPrincipalRefsEqual(tenancyOwner, input.viewer))
    return Option.some({ ...base, access: "tenancy_owner" })
  return input.administers || input.memberSpaceIds.has(input.row.spaceId)
    ? Option.some({ ...base, access: "space_member" })
    : Option.none()
}

function rootVisibility(input: {
  readonly rootId: string
  readonly viewer: OwnerPrincipalRef
  readonly readsPrivateRoots: boolean
}) {
  return Effect.gen(function* () {
    const [row] = yield* taskPlacements([input.rootId], null)
    if (!row) return Option.none<SharedSpaceTaskVisibility>()
    return visibilityOf({
      row,
      viewer: input.viewer,
      memberSpaceIds: yield* activeMemberSpaceIds(input.viewer),
      administers: yield* canAdministerSpace({
        spaceId: row.spaceId,
        actor: input.viewer,
      }),
      readsPrivateRoots: input.readsPrivateRoots,
    })
  })
}

export function resolveSharedSpaceTaskVisibility(input: {
  readonly rootId: string
  readonly viewer: OwnerPrincipalRef
}) {
  return rootVisibility({ ...input, readsPrivateRoots: false })
}

export function resolveSharedSpaceTaskReadability(input: {
  readonly rootId: string
  readonly viewer: OwnerPrincipalRef
}) {
  return rootVisibility({ ...input, readsPrivateRoots: true })
}

export function listSharedSpaceMemberRoots(viewer: OwnerPrincipalRef) {
  return Effect.gen(function* () {
    const memberSpaceIds = yield* activeMemberSpaceIds(viewer)
    const rows = yield* taskPlacements(null, [...memberSpaceIds])
    const administered = new Set(
      yield* Effect.filter(
        [...new Set(rows.map((row) => row.spaceId))],
        (spaceId) => canAdministerSpace({ spaceId, actor: viewer }),
      ),
    )
    return rows.flatMap((row) =>
      Option.toArray(
        visibilityOf({
          row,
          viewer,
          memberSpaceIds,
          administers: administered.has(row.spaceId),
          readsPrivateRoots: true,
        }),
      ).filter((visibility) => visibility.access === "space_member"),
    )
  })
}

function rootInputAuthorRefused(rootId: string, message: string) {
  return Effect.fail(new SharedSpaceTaskAuthorError({ rootId, message }))
}

export function resolveRootInputOwner<E, R>(input: {
  readonly rootId: string
  readonly viewer: OwnerPrincipalRef
  readonly personId: string
  readonly continuedTask?: Effect.Effect<TaskControlAuthorRecord | null, E, R>
  readonly continuedTaskOperation?: TaskControlOperation
}) {
  return Effect.gen(function* () {
    if (input.viewer.kind !== "context_identity")
      return yield* rootInputAuthorRefused(
        input.rootId,
        `A collective never acts in root Task ${input.rootId} by itself; a person acts for it.`,
      )
    const { db } = yield* SqliteGatewayDatabase
    const row = yield* db
      .select({
        ownerKind: outerUserSpaces.ownerPrincipalKind,
        ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
        taskPersonId: taskRows.personId,
      })
      .from(taskRows)
      .innerJoin(outerUserSpaces, eq(outerUserSpaces.id, taskRows.spaceId))
      .where(rootRowWhere(input.rootId))
      .get()
    const tenancyOwner =
      row === undefined
        ? null
        : principalOf(row.ownerKind, row.ownerPrincipalId)
    if (input.continuedTask !== undefined) {
      const continued = yield* input.continuedTask
      if (continued !== null)
        yield* requireTaskControlAuthorPrincipal({
          task: continued,
          caller: input.viewer,
          operation: input.continuedTaskOperation ?? "steer",
          tenancyOwner,
        }).pipe(
          Effect.mapError(
            (refusal) =>
              new SharedSpaceTaskAuthorError({
                rootId: input.rootId,
                message: refusal.message,
              }),
          ),
        )
      if (tenancyOwner === null) return input.viewer
      if (ownerPrincipalRefsEqual(tenancyOwner, input.viewer))
        return input.viewer
      const visibility = yield* resolveSharedSpaceTaskVisibility(input)
      if (Option.isNone(visibility)) return input.viewer
      return continued === null
        ? yield* rootInputAuthorRefused(
            input.rootId,
            `The continued Task in root Task ${input.rootId} could not be read; in a shared Space a person continues only a Task that serves their own request.`,
          )
        : visibility.value.tenancyOwner
    }
    if (row === undefined || tenancyOwner === null) return input.viewer
    const declared = yield* declaredRootOf(input.rootId)
    if (Option.isSome(declared)) {
      const member = declared.value.declaration.member
      if (member !== undefined && member !== input.viewer.contextIdentityId)
        return yield* rootInputAuthorRefused(
          input.rootId,
          `root Task ${input.rootId} is another member's private root of this Space.`,
        )
      if (ownerPrincipalRefsEqual(tenancyOwner, input.viewer))
        return input.viewer
      const visible = yield* resolveSharedSpaceTaskVisibility(input)
      if (Option.isNone(visible))
        return yield* rootInputAuthorRefused(
          input.rootId,
          `root Task ${input.rootId} belongs to a Space this person does not stand in.`,
        )
      return visible.value.tenancyOwner
    }
    const viewerOwnsTenancy = ownerPrincipalRefsEqual(
      tenancyOwner,
      input.viewer,
    )
    if (viewerOwnsTenancy && row.taskPersonId === input.personId)
      return input.viewer
    const visibility = yield* resolveSharedSpaceTaskVisibility(input)
    if (Option.isNone(visibility)) return input.viewer
    return row.taskPersonId === input.personId
      ? visibility.value.tenancyOwner
      : yield* rootInputAuthorRefused(
          input.rootId,
          `root Task ${input.rootId} was started by another person; in a shared Space a person types only into a root Task they started.`,
        )
  })
}
