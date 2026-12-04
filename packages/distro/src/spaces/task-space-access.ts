import { collectiveStanding } from "#outer/collectives/collective-standing"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { Context, Data, Effect, Layer, Schema } from "effect"
import type { TaskAdmissionAuthority } from "#outer/roots/admit-submission-command"
import {
  RuntimeUserSpaceRecordSchema,
  RuntimeUserSpaceProvenanceSchema,
  type RuntimeUserSpaceRecord,
} from "#outer/gateway/http/types"
import { outerSpaceCurrentMemberships } from "#outer/database/space-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import { spaceStanding } from "#outer/spaces/space-standing"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  SpaceRepository,
  SpaceRepositoryError,
} from "#outer/spaces/space-repository"

export class TaskSpaceAccessError extends Data.TaggedError(
  "TaskSpaceAccessError",
)<{
  readonly message: string
}> {}

export function resolveTaskSpaceAccess(input: {
  readonly rootId: string
  readonly principal: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const repository = yield* SpaceRepository
    const space = yield* repository.loadRootSpace(input.rootId)
    const row = yield* readSpaceIdentity(database, space.spaceId).pipe(
      Effect.map((identity) =>
        identity === undefined
          ? undefined
          : {
              spaceId: identity.spaceId,
              spaceSlug: identity.slug,
              ownerPrincipalKind: identity.ownerKind,
              ownerPrincipalId: identity.ownerId,
            },
      ),
    )
    if (!row) {
      return yield* Effect.fail(
        new TaskSpaceAccessError({
          message:
            "root Task space access requires membership in its exact Space.",
        }),
      )
    }
    const placed = { spaceId: row.spaceId, spaceSlug: row.spaceSlug }
    if (
      row.ownerPrincipalKind === input.principal.kind &&
      row.ownerPrincipalId ===
        (input.principal.kind === "context_identity"
          ? input.principal.contextIdentityId
          : input.principal.collectiveContextId)
    )
      return { ...placed, membershipId: null }
    const standing =
      input.principal.kind === "context_identity"
        ? yield* spaceStanding(database, {
            spaceId: row.spaceId,
            contextIdentityId: input.principal.contextIdentityId,
          })
        : null
    if (standing?.kind === "member")
      return { ...placed, membershipId: standing.membershipId }
    if (standing !== null) return { ...placed, membershipId: null }
    const law = yield* repository.loadCurrentLaw(row.spaceId)
    if (!law.membershipRequired) return { ...placed, membershipId: null }
    return yield* Effect.fail(
      new TaskSpaceAccessError({
        message:
          "root Task space access requires membership in its exact Space.",
      }),
    )
  })
}

export function resolveSpaceMemberAccess(input: {
  readonly spaceId: string
  readonly principal: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const repository = yield* SpaceRepository
    const row = yield* db
      .select({
        membershipId: outerSpaceCurrentMemberships.membershipId,
      })
      .from(outerSpaceCurrentMemberships)
      .where(
        and(
          eq(outerSpaceCurrentMemberships.spaceId, input.spaceId),
          eq(outerSpaceCurrentMemberships.principalKind, input.principal.kind),
          eq(
            outerSpaceCurrentMemberships.principalId,
            input.principal.kind === "context_identity"
              ? input.principal.contextIdentityId
              : input.principal.collectiveContextId,
          ),
        ),
      )
      .get()
    const membership = row
      ? yield* repository.loadCurrentMembership(row.membershipId)
      : undefined
    if (
      !membership ||
      membership.status !== "active" ||
      membership.space.spaceId !== input.spaceId ||
      !ownerPrincipalRefsEqual(membership.principal, input.principal)
    ) {
      return yield* Effect.fail(
        new TaskSpaceAccessError({
          message:
            "A member's Task is admitted only under that member's own active membership in the exact Space.",
        }),
      )
    }
    return membership
  })
}

export function resolveSpaceOwner(spaceId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const space = yield* readSpaceIdentity(database, spaceId).pipe(
      Effect.map((identity) =>
        identity === undefined
          ? undefined
          : {
              spaceId: identity.spaceId,
              spaceSlug: identity.slug,
              ownerPrincipalKind: identity.ownerKind,
              ownerPrincipalId: identity.ownerId,
            },
      ),
    )
    if (!space)
      return yield* Effect.fail(
        new TaskSpaceAccessError({
          message: "The addressed Space does not exist.",
        }),
      )
    return {
      spaceId: space.spaceId,
      spaceSlug: space.spaceSlug,
      owner:
        space.ownerPrincipalKind === "context_identity"
          ? ({
              kind: "context_identity",
              contextIdentityId: space.ownerPrincipalId,
            } as const)
          : ({
              kind: "collective",
              collectiveContextId: space.ownerPrincipalId,
            } as const),
    }
  })
}

export function resolveSpaceAdmissionOwner(input: {
  readonly spaceId: string
  readonly principal: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const space = yield* resolveSpaceOwner(input.spaceId)
    const spaceOwner: OwnerPrincipalRef = space.owner
    if (ownerPrincipalRefsEqual(spaceOwner, input.principal))
      return {
        spaceId: space.spaceId,
        spaceSlug: space.spaceSlug,
        spaceOwner,
        membership: null,
      }
    if (
      spaceOwner.kind === "collective" &&
      input.principal.kind === "context_identity"
    ) {
      const standing = yield* collectiveStanding(yield* SqliteGatewayDatabase, {
        collectiveContextId: spaceOwner.collectiveContextId,
        contextIdentityId: input.principal.contextIdentityId,
      })
      if (standing !== null)
        return {
          spaceId: space.spaceId,
          spaceSlug: space.spaceSlug,
          spaceOwner,
          membership: null,
        }
    }
    if (spaceOwner.kind !== "context_identity")
      return yield* Effect.fail(
        new TaskSpaceAccessError({
          message:
            "Only a person-owned shared Space admits its members' own requests directly.",
        }),
      )
    return {
      spaceId: space.spaceId,
      spaceSlug: space.spaceSlug,
      spaceOwner,
      membership: yield* resolveSpaceMemberAccess(input),
    }
  })
}

const keptSpaceRows = tableReadFamily<
  typeof outerUserSpaces.$inferSelect | undefined
>()

export function resolveTaskSpace(input: {
  readonly rootId: string
  readonly principal: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const access = yield* resolveTaskSpaceAccess(input)
    const database = yield* SqliteGatewayDatabase
    const row = yield* keptSpaceRows(database).read(
      access.spaceId,
      "",
      database.db
        .select()
        .from(outerUserSpaces)
        .where(eq(outerUserSpaces.id, access.spaceId))
        .get(),
    )
    if (!row)
      return yield* Effect.fail(
        new TaskSpaceAccessError({
          message: "The admitted root Task space Space is unavailable.",
        }),
      )
    return yield* Schema.decodeUnknownEffect(RuntimeUserSpaceRecordSchema)({
      ...row,
      ownerPrincipal:
        row.ownerPrincipalKind === "context_identity"
          ? {
              kind: "context_identity",
              contextIdentityId: row.ownerPrincipalId,
            }
          : { kind: "collective", collectiveContextId: row.ownerPrincipalId },
      provenance:
        row.provenanceJson === null
          ? null
          : yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(RuntimeUserSpaceProvenanceSchema),
            )(row.provenanceJson),
    })
  })
}

export class RootSpaceAccessError extends Data.TaggedError(
  "RootSpaceAccessError",
)<{
  readonly code: "forbidden" | "not_found" | "unavailable"
  readonly message: string
}> {}

type RootSpaceViewer = {
  readonly rootId: string
  readonly viewerPrincipal: OwnerPrincipalRef
  readonly approvedSpaceIds: ReadonlySet<string> | null
}

type RootSpaceGrant = {
  readonly spaceId: string
  readonly spaceSlug: string
}

function spaceAccessError(code: RootSpaceAccessError["code"], message: string) {
  return new RootSpaceAccessError({ code, message })
}

export class TaskSpaceAccess extends Context.Service<
  TaskSpaceAccess,
  {
    readonly resolve: (input: {
      readonly rootId: string
      readonly principal: OwnerPrincipalRef
    }) => Effect.Effect<RuntimeUserSpaceRecord, TaskSpaceAccessError>
    readonly requireRoot: (
      input: RootSpaceViewer,
    ) => Effect.Effect<RootSpaceGrant, RootSpaceAccessError>
    readonly requireTask: (
      input: RootSpaceViewer & { readonly taskId: string },
    ) => Effect.Effect<RootSpaceGrant, RootSpaceAccessError>
    readonly requireTasks: (input: {
      readonly tasks: ReadonlyArray<{
        readonly taskId: string
        readonly rootId: string
        readonly viewerPrincipal: OwnerPrincipalRef
      }>
      readonly approvedSpaceIds: ReadonlySet<string> | null
    }) => Effect.Effect<
      ReadonlyMap<string, RootSpaceGrant>,
      RootSpaceAccessError
    >
  }
>()("@outer/distro/TaskSpaceAccess") {}

export const taskSpaceAccessLayer = Layer.effect(
  TaskSpaceAccess,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const repository = yield* SpaceRepository
    const requireRoot = (input: RootSpaceViewer) =>
      resolveTaskSpaceAccess({
        rootId: input.rootId,
        principal: input.viewerPrincipal,
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(SpaceRepository, repository),
        Effect.catchTag("TaskSpaceAccessError", () =>
          Effect.fail(
            spaceAccessError(
              "forbidden",
              "The root Task's Space is outside this viewer's access.",
            ),
          ),
        ),
        Effect.catchIf(
          (error) =>
            error instanceof SpaceRepositoryError && error.code === "not_found",
          () =>
            Effect.fail(
              spaceAccessError("not_found", "The root Task is not recorded."),
            ),
        ),
        Effect.flatMap((space) =>
          input.approvedSpaceIds === null ||
          input.approvedSpaceIds.has(space.spaceId)
            ? Effect.succeed({
                spaceId: space.spaceId,
                spaceSlug: space.spaceSlug,
              })
            : Effect.fail(
                spaceAccessError(
                  "forbidden",
                  "The root Task's Space is outside this connection's approved Spaces.",
                ),
              ),
        ),
        Effect.mapError((error) =>
          error instanceof RootSpaceAccessError
            ? error
            : spaceAccessError(
                "unavailable",
                "root Task Space access is unavailable.",
              ),
        ),
      )
    return TaskSpaceAccess.of({
      resolve: (input) =>
        resolveTaskSpace(input).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.provideService(SpaceRepository, repository),
          Effect.mapError(
            (cause) =>
              new TaskSpaceAccessError({
                message: `root Task space access failed: ${String(cause)}`,
              }),
          ),
        ),
      requireRoot,
      requireTask: (input) =>
        Effect.gen(function* () {
          const row = yield* database.db
            .select({ taskId: taskRows.taskId })
            .from(taskRows)
            .where(
              and(
                eq(taskRows.rootId, input.rootId),
                eq(taskRows.taskId, input.taskId),
              ),
            )
            .get()
            .pipe(
              Effect.mapError(() =>
                spaceAccessError("unavailable", "Task is unavailable."),
              ),
            )
          if (!row)
            return yield* Effect.fail(
              spaceAccessError(
                "not_found",
                "The Task is not in this root Task.",
              ),
            )
          return yield* requireRoot(input)
        }),
      requireTasks: (input) =>
        Effect.gen(function* () {
          const grants = new Map<string, RootSpaceGrant>()
          if (input.tasks.length === 0) return grants
          const rootIds = [...new Set(input.tasks.map((task) => task.rootId))]
          const held = new Map(
            (yield* database.db
              .select({ taskId: taskRows.taskId, rootId: taskRows.rootId })
              .from(taskRows)
              .where(
                inArray(
                  taskRows.taskId,
                  input.tasks.map((task) => task.taskId),
                ),
              )
              .all()).map((row) => [row.taskId, row.rootId]),
          )
          const places = new Map(
            (yield* database.db
              .select({
                rootId: taskRows.rootId,
                spaceId: outerUserSpaces.id,
                spaceSlug: outerUserSpaces.slug,
                ownerKind: outerUserSpaces.ownerPrincipalKind,
                ownerId: outerUserSpaces.ownerPrincipalId,
              })
              .from(taskRows)
              .innerJoin(
                outerUserSpaces,
                eq(outerUserSpaces.id, taskRows.spaceId),
              )
              .where(
                and(
                  inArray(taskRows.taskId, rootIds),
                  eq(taskRows.taskId, taskRows.rootId),
                ),
              )
              .all()).map((row) => [row.rootId, row]),
          )
          const decided = new Map<string, RootSpaceGrant | null>()
          for (const task of input.tasks) {
            const place = places.get(task.rootId)
            if (held.get(task.taskId) !== task.rootId || place === undefined)
              continue
            const viewer = task.viewerPrincipal
            const owned =
              place.ownerKind === viewer.kind &&
              place.ownerId ===
                (viewer.kind === "context_identity"
                  ? viewer.contextIdentityId
                  : viewer.collectiveContextId)
            const placed = {
              spaceId: place.spaceId,
              spaceSlug: place.spaceSlug,
            }
            const key = JSON.stringify([place.spaceId, viewer])
            const known =
              owned &&
              (input.approvedSpaceIds === null ||
                input.approvedSpaceIds.has(place.spaceId))
                ? placed
                : decided.has(key)
                  ? decided.get(key)
                  : yield* requireRoot({
                      rootId: task.rootId,
                      viewerPrincipal: viewer,
                      approvedSpaceIds: input.approvedSpaceIds,
                    }).pipe(Effect.catch(() => Effect.succeed(null)))
            if (!owned) decided.set(key, known ?? null)
            if (known !== null && known !== undefined)
              grants.set(task.taskId, known)
          }
          return grants
        }).pipe(
          Effect.mapError((error) =>
            error instanceof RootSpaceAccessError
              ? error
              : spaceAccessError("unavailable", "Tasks are unavailable."),
          ),
        ),
    })
  }),
)

export function spaceMemberAdmissionAuthority(input: {
  readonly authority: TaskAdmissionAuthority
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const authority = input.authority
    if (
      authority.source !== "local_auth_context" ||
      !ownerPrincipalRefsEqual(
        authority.ownerPrincipal,
        authority.actingPrincipal,
      )
    )
      return authority
    const { db } = yield* SqliteGatewayDatabase
    const space = yield* db
      .select({
        ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
        ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, input.spaceId))
      .get()
    if (
      !space ||
      space.ownerPrincipalKind !== "context_identity" ||
      (authority.actingPrincipal.kind === "context_identity" &&
        authority.actingPrincipal.contextIdentityId === space.ownerPrincipalId)
    )
      return authority
    const membership = yield* resolveSpaceMemberAccess({
      spaceId: input.spaceId,
      principal: authority.actingPrincipal,
    })
    return {
      ownerPrincipal: {
        kind: "context_identity",
        contextIdentityId: space.ownerPrincipalId,
      },
      actingPrincipal: authority.actingPrincipal,
      source: "space_membership",
      authorityRef: `space-membership:${membership.membershipId}:${membership.revision}`,
      metadata: {
        membershipId: membership.membershipId,
        membershipRevision: membership.revision,
      },
    } satisfies TaskAdmissionAuthority
  })
}
