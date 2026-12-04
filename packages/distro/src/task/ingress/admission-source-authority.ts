import {
  AdmissionSourceScopeSchema,
  type AdmissionSourceScope,
} from "@outer/gate/contracts/space-thread"
import {
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { decodeSpaceRef, type SpaceRef } from "@outer/gate/contracts/space-refs"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  SpaceRepository,
  type SpaceRepositoryApi,
} from "#outer/spaces/space-repository"
import {
  SpaceMountRepository,
  type SpaceMountRepositoryApi,
} from "#outer/spaces/space-mount-repository"
import {
  TaskSpaceAccess,
  type TaskSpaceAccessError,
} from "#outer/spaces/task-space-access"

const decodeOwnerPrincipal = Schema.decodeUnknownSync(OwnerPrincipalRefSchema)

const AdmissionSourceAuthorityInputSchema = Schema.Struct({
  viewer: OwnerPrincipalRefSchema,
  sourceScope: AdmissionSourceScopeSchema,
})

type ResolvedAdmissionSourceAuthority = {
  readonly viewer: OwnerPrincipalRef
  readonly sourceScope: AdmissionSourceScope
  readonly space: SpaceRef
}

export class AdmissionSourceAuthorityError extends Schema.TaggedError<AdmissionSourceAuthorityError>()(
  "AdmissionSourceAuthorityError",
  {
    code: Schema.Literals([
      "invalid_scope",
      "foreign_viewer",
      "stale_scope",
      "policy_refused",
      "authority_unavailable",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

type SourceAuthorityDependencies = {
  readonly mounts: Pick<
    SpaceMountRepositoryApi,
    "loadPersonalRoot" | "loadMount"
  >
  readonly spaceRepository: Pick<SpaceRepositoryApi, "loadCurrentLaw">
  readonly authorizeRoot: (input: {
    readonly viewer: OwnerPrincipalRef
    readonly rootId: string
  }) => Effect.Effect<SpaceRef, TaskSpaceAccessError>
  readonly spaceOwner: (
    spaceId: string,
  ) => Effect.Effect<OwnerPrincipalRef | null, AdmissionSourceAuthorityError>
}

function refuse(code: AdmissionSourceAuthorityError["code"], message: string) {
  return Effect.fail(new AdmissionSourceAuthorityError({ code, message }))
}

function resolveAdmissionSourceAuthority(
  candidate: unknown,
  dependencies: SourceAuthorityDependencies,
): Effect.Effect<
  ResolvedAdmissionSourceAuthority,
  AdmissionSourceAuthorityError
> {
  return Effect.gen(function* () {
    const input = yield* Schema.decodeUnknownEffect(
      AdmissionSourceAuthorityInputSchema,
    )(candidate, { onExcessProperty: "error" }).pipe(
      Effect.mapError(
        (cause) =>
          new AdmissionSourceAuthorityError({
            code: "invalid_scope",
            message:
              "Authoring requires one exact preaccept source scope and authenticated viewer.",
            cause,
          }),
      ),
    )
    const source = input.sourceScope
    const space = yield* Effect.gen(function* () {
      if (source.kind === "root") {
        return yield* dependencies.authorizeRoot({
          rootId: source.rootRef.taskId,
          viewer: input.viewer,
        })
      }
      const treeOwner =
        source.kind === "main"
          ? source.rootRef.treeOwner
          : source.sourceMountRef.treeOwner
      if (!ownerPrincipalRefsEqual(input.viewer, treeOwner)) {
        return yield* refuse(
          "foreign_viewer",
          "Authoring must retain the authenticated viewer's own mount tree.",
        )
      }
      if (source.kind === "main") {
        if (input.viewer.kind !== "context_identity") {
          return yield* refuse(
            "foreign_viewer",
            "Main authoring requires one personal Context owner.",
          )
        }
        const root = yield* dependencies.mounts.loadPersonalRoot(
          input.viewer.contextIdentityId,
        )
        if (canonicalJson(root.rootRef) !== canonicalJson(source.rootRef)) {
          return yield* refuse(
            "stale_scope",
            "Main authoring requires the exact current personal root and mount revision.",
          )
        }
        return source.rootRef.rootSpaceRef
      }
      const mount = yield* dependencies.mounts.loadMount(source.sourceMountRef)
      if (
        canonicalJson(mount.mount.mountRef) !==
          canonicalJson(source.sourceMountRef) ||
        mount.mount.spaceRef.spaceId !== source.space.spaceId
      ) {
        return yield* refuse(
          "stale_scope",
          "Space authoring requires the exact current viewer mount and space.",
        )
      }
      return source.space
    })
    const law = yield* dependencies.spaceRepository
      .loadCurrentLaw(space.spaceId)
      .pipe(Effect.result)
    if (law._tag === "Failure") {
      if (law.failure.code !== "not_found")
        return yield* Effect.fail(law.failure)
      const owner = yield* dependencies.spaceOwner(space.spaceId)
      if (owner === null || !ownerPrincipalRefsEqual(owner, input.viewer)) {
        return yield* refuse(
          "authority_unavailable",
          "The addressed Space has no rules yet and the viewer is not its owner.",
        )
      }
      return { viewer: input.viewer, sourceScope: source, space }
    }
    if (law.success.spaceId !== space.spaceId)
      return yield* refuse(
        "policy_refused",
        "The addressed Space's law belongs to another Space.",
      )
    return { viewer: input.viewer, sourceScope: source, space }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof AdmissionSourceAuthorityError
        ? cause
        : new AdmissionSourceAuthorityError({
            code: "authority_unavailable",
            message:
              "The addressed source no longer has current authoring authority.",
            cause,
          }),
    ),
  )
}

export class AdmissionSourceAuthority extends Context.Service<
  AdmissionSourceAuthority,
  {
    readonly resolve: (
      input: Schema.Schema.Type<typeof AdmissionSourceAuthorityInputSchema>,
    ) => Effect.Effect<
      ResolvedAdmissionSourceAuthority,
      AdmissionSourceAuthorityError
    >
  }
>()("@outer/distro/AdmissionSourceAuthority") {}

export const admissionSourceAuthorityLayer = Layer.effect(
  AdmissionSourceAuthority,
  Effect.gen(function* () {
    const taskAccess = yield* TaskSpaceAccess
    const { db } = yield* SqliteGatewayDatabase
    const dependencies = {
      mounts: yield* SpaceMountRepository,
      spaceRepository: yield* SpaceRepository,
      spaceOwner: (spaceId: string) =>
        db
          .select({
            kind: outerUserSpaces.ownerPrincipalKind,
            id: outerUserSpaces.ownerPrincipalId,
          })
          .from(outerUserSpaces)
          .where(eq(outerUserSpaces.id, spaceId))
          .get()
          .pipe(
            Effect.map((row) =>
              row
                ? decodeOwnerPrincipal(
                    row.kind === "context_identity"
                      ? { kind: row.kind, contextIdentityId: row.id }
                      : { kind: row.kind, collectiveContextId: row.id },
                  )
                : null,
            ),
            Effect.mapError(
              (cause) =>
                new AdmissionSourceAuthorityError({
                  code: "authority_unavailable",
                  message: "The addressed Space's owner could not be read.",
                  cause,
                }),
            ),
          ),
      authorizeRoot: (input: {
        readonly viewer: OwnerPrincipalRef
        readonly rootId: string
      }) =>
        taskAccess
          .resolve({ rootId: input.rootId, principal: input.viewer })
          .pipe(Effect.map((space) => decodeSpaceRef({ spaceId: space.id }))),
    }
    return AdmissionSourceAuthority.of({
      resolve: (input) => resolveAdmissionSourceAuthority(input, dependencies),
    })
  }),
)
