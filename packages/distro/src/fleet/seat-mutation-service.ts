import { recordSpaceMadeByApp } from "#outer/apps/repository"
import { and, eq } from "drizzle-orm"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { resolveSpaceOwner } from "#outer/spaces/task-space-access"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  PairedUploadConflictError,
  PairedUploadNotFoundError,
  PairedUploadPolicyError,
  PairedUploadReferenceError,
  PairedUploadService,
  type PairedUploadAuthority,
} from "#outer/apps/paired-upload-service"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  FleetSeatMutationSchema,
  fleetSeatMutationUploadReferences,
  type FleetSeatMutation,
  type FleetSeatMutationCommit,
} from "#outer/fleet/seat-mutation-contract"
import { pairedComposerProjection } from "#outer/gateway/http/routes/public-apps/composer-projection"
import {
  ProductPluginLifecycleService,
  ProductPluginLifecycleServiceError,
} from "#outer/plugins/product-plugins"
import {
  AppSpaceRulesError,
  makeAppSpace,
  updateAppSpaceRules,
} from "#outer/spaces/app-space-rules"
import { TaskService } from "#outer/roots/service"
import { OuterUsersRepository } from "#outer/users/repository"
import { ComposerService } from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { AppComposerQueryResultSchema } from "@outer/gate/contracts/apps"
import { type OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
  ProductPluginLifecycleMutationResultSchema,
  ProductPluginLifecycleSnapshotSchema,
} from "@outer/gate/contracts/product-plugin-lifecycle"
import { SpaceCommandService } from "@outer/gate/contracts/spaces"
import { Context, Data, Effect, Layer, Option, Schema } from "effect"

export class FleetSeatMutationError extends Data.TaggedError(
  "FleetSeatMutationError",
)<{
  readonly code:
    | "invalid_request"
    | "wrong_target"
    | "target_forbidden"
    | "seat_changed"
    | "command_conflict"
    | "storage_insufficient"
    | "authority_unavailable"
  readonly message: string
  readonly cause?: unknown
}> {}

const refuse = (code: FleetSeatMutationError["code"], message: string) =>
  Effect.fail(new FleetSeatMutationError({ code, message }))

export type SeatMutationActor = {
  readonly personId: string
  readonly everySpace: boolean
  readonly approvedSpaceIds: ReadonlySet<string>
  readonly spacesToMake: ReadonlySet<string>
  readonly appConnectionId: string
  readonly appId: string
  readonly upload: PairedUploadAuthority
}

type FleetSeatMutationServiceApi = {
  readonly executeLocal: (input: {
    readonly owner: OwnerPrincipalRef
    readonly mutation: FleetSeatMutation
    readonly actor: SeatMutationActor
  }) => Effect.Effect<
    FleetSeatMutationCommit,
    FleetSeatMutationError | ProductPluginLifecycleServiceError
  >
}

const makeFleetSeatMutationService = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const spaceProjectionCommands = yield* SpaceCommandService
  const appSpaceContext = yield* Effect.context<AppSpaceRulesServices>()
  const uploads = yield* PairedUploadService
  const users = yield* OuterUsersRepository
  const composer = yield* ComposerService
  const taskTrees = yield* TaskService
  const boundary = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((cause) => {
        if (
          cause instanceof FleetSeatMutationError ||
          cause instanceof ProductPluginLifecycleServiceError
        )
          return cause
        if (cause instanceof PairedUploadConflictError)
          return new FleetSeatMutationError({
            code: "command_conflict",
            message: cause.message,
            cause,
          })
        if (cause instanceof PairedUploadNotFoundError)
          return new FleetSeatMutationError({
            code: "wrong_target",
            message: "Upload is unavailable.",
            cause,
          })
        if (cause instanceof PairedUploadPolicyError)
          return new FleetSeatMutationError({
            code:
              cause.code === "space_forbidden"
                ? "target_forbidden"
                : cause.code === "storage_failure"
                  ? "authority_unavailable"
                  : cause.code === "storage_insufficient"
                    ? "storage_insufficient"
                    : "invalid_request",
            message: cause.message,
            cause,
          })
        if (cause instanceof PairedUploadReferenceError)
          return new FleetSeatMutationError({
            code:
              cause.code === "space_forbidden" || cause.code === "unauthorized"
                ? "target_forbidden"
                : cause.code === "storage_failure"
                  ? "authority_unavailable"
                  : cause.code === "cross_space"
                    ? "invalid_request"
                    : "wrong_target",
            message: `${cause.code}: ${cause.message}`,
            cause,
          })
        if (cause instanceof AppSpaceRulesError)
          return new FleetSeatMutationError({
            code: cause.code,
            message: cause.message,
            cause,
          })
        return new FleetSeatMutationError({
          code: "authority_unavailable",
          message:
            "The seat mutation could not establish current canonical authority.",
          cause,
        })
      }),
    )

  const operationContext = (actor: SeatMutationActor) => ({
    personId: actor.personId,
    actingPrincipal: personRef(actor.personId),
  })

  const mutatePlugin = (
    mutation: Extract<FleetSeatMutation, { family: "plugin" }>,
    actor: SeatMutationActor,
  ) =>
    Effect.gen(function* () {
      const plugins = yield* Effect.serviceOption(ProductPluginLifecycleService)
      if (Option.isNone(plugins))
        return yield* refuse(
          "authority_unavailable",
          "Product plugin lifecycle is unavailable on this computer.",
        )
      if (mutation.action === "list") {
        const snapshot = yield* plugins.value.snapshot({
          personId: actor.personId,
        })
        return {
          representation: yield* Schema.decodeUnknownEffect(
            ProductPluginLifecycleSnapshotSchema,
            { onExcessProperty: "error" },
          )({
            schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
            productId: snapshot.productId,
            productName: snapshot.productName,
            space: snapshot.space,
            plugins: snapshot.plugins,
          }),
        } satisfies FleetSeatMutationCommit
      }
      const user = yield* users.loginOfPerson(actor.personId)
      if (user?.status !== "active")
        return yield* refuse(
          "target_forbidden",
          `An active account is required for productPlugins.${mutation.action}`,
        )
      if (!actor.everySpace) {
        const spaceSlug = mutation.input.space
        if (spaceSlug === undefined)
          return yield* refuse(
            "target_forbidden",
            "App connection is not approved for account-wide plugin changes; pair again to ask for it",
          )
        const named = yield* database.db
          .select({ id: outerUserSpaces.id })
          .from(outerUserSpaces)
          .where(
            and(
              eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
              eq(outerUserSpaces.ownerPrincipalId, actor.personId),
              eq(outerUserSpaces.slug, spaceSlug),
            ),
          )
          .get()
          .pipe(
            Effect.mapError(
              (cause) =>
                new FleetSeatMutationError({
                  code: "authority_unavailable",
                  message: "The app's approved Spaces could not be read.",
                  cause,
                }),
            ),
          )
        if (named === undefined || !actor.approvedSpaceIds.has(named.id))
          return yield* refuse(
            "target_forbidden",
            `App connection is not approved for space "${spaceSlug}"; pair again to ask for it`,
          )
      }
      const command = {
        pluginId: mutation.pluginId,
        actor: {
          personId: actor.personId,
          role:
            user.role === "admin" ? ("admin" as const) : ("member" as const),
        },
        reason: mutation.input.reason,
        occurredAt: mutation.input.occurredAt,
        space: mutation.input.space,
        computers: mutation.input.computers,
        ...(mutation.input.grants === undefined
          ? {}
          : { grants: mutation.input.grants }),
      }
      const mutationResult = yield* mutation.action === "install"
        ? plugins.value.install(command)
        : mutation.action === "uninstall"
          ? plugins.value.uninstall(command)
          : plugins.value.setEnabled({
              ...command,
              enabled: mutation.action === "enable",
            })
      return {
        representation: yield* Schema.decodeUnknownEffect(
          ProductPluginLifecycleMutationResultSchema,
          { onExcessProperty: "error" },
        )({
          schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
          action: mutation.action,
          plugin: mutationResult.plugin,
          runtime: mutationResult.runtime,
        }),
      } satisfies FleetSeatMutationCommit
    })

  const madeByApp = (
    actor: SeatMutationActor,
    space: { readonly id: string; readonly slug: string },
  ) =>
    actor.spacesToMake.has(space.slug)
      ? recordSpaceMadeByApp(database.db, {
          connectionId: actor.appConnectionId,
          name: space.slug,
          spaceId: space.id,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new FleetSeatMutationError({
                code: "authority_unavailable",
                message:
                  "The Space was made, but the app's approved Spaces could not be updated to name it by id.",
                cause,
              }),
          ),
        )
      : Effect.void

  const mutateRaw = (mutation: FleetSeatMutation, actor: SeatMutationActor) =>
    Effect.gen(function* () {
      switch (mutation.family) {
        case "space":
          return yield* Effect.gen(function* () {
            const context = operationContext(actor)
            if (mutation.action === "create") {
              const requestedSlug = mutation.input.slug?.trim()
              if (
                !actor.everySpace &&
                (requestedSlug === undefined ||
                  requestedSlug.length === 0 ||
                  !actor.spacesToMake.has(requestedSlug))
              )
                return yield* refuse(
                  "target_forbidden",
                  "App connection is not approved to create that Space; pair again to ask for it",
                )
              const parentSpaceId = mutation.input.parentSpaceId
              if (
                parentSpaceId !== undefined &&
                !actor.everySpace &&
                !actor.approvedSpaceIds.has(parentSpaceId)
              )
                return yield* refuse(
                  "target_forbidden",
                  "App connection is not approved for the parent Space; pair again to ask for it",
                )
              const created = yield* spaceProjectionCommands.create(
                { ...context, madeByAppConnectionId: actor.appConnectionId },
                mutation.input,
              )
              if (created.space !== null) yield* madeByApp(actor, created.space)
              return {
                representation: created,
              } satisfies FleetSeatMutationCommit
            }
            const spaceSlug =
              mutation.action === "make"
                ? mutation.input.slug?.trim() || "app-space"
                : mutation.input.spaceSlug
            const named = actor.everySpace
              ? undefined
              : yield* database.db
                  .select({ id: outerUserSpaces.id })
                  .from(outerUserSpaces)
                  .where(
                    and(
                      eq(
                        outerUserSpaces.ownerPrincipalKind,
                        "context_identity",
                      ),
                      eq(outerUserSpaces.ownerPrincipalId, actor.personId),
                      eq(outerUserSpaces.slug, spaceSlug),
                    ),
                  )
                  .get()
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new FleetSeatMutationError({
                          code: "authority_unavailable",
                          message:
                            "The app's approved Spaces could not be read.",
                          cause,
                        }),
                    ),
                  )
            if (
              !actor.everySpace &&
              !(named === undefined
                ? mutation.action === "make" &&
                  actor.spacesToMake.has(spaceSlug)
                : actor.approvedSpaceIds.has(named.id))
            )
              return yield* refuse(
                "target_forbidden",
                `App connection is not approved for space "${spaceSlug}"; pair again to ask for it`,
              )
            const appActor = {
              appConnectionId: actor.appConnectionId,
              appId: actor.appId,
            }
            if (mutation.action === "make") {
              const made = yield* makeAppSpace({
                context,
                body: { ...mutation.input, slug: spaceSlug },
                actor: appActor,
              }).pipe(Effect.provideContext(appSpaceContext))
              if (named === undefined && made.space !== null)
                yield* madeByApp(actor, made.space)
              return { representation: made } satisfies FleetSeatMutationCommit
            }
            return {
              representation: yield* updateAppSpaceRules({
                context,
                spaceSlug,
                rules: mutation.input.rules,
                actor: appActor,
              }).pipe(Effect.provideContext(appSpaceContext)),
            } satisfies FleetSeatMutationCommit
          })
        case "upload":
          return yield* Effect.gen(function* () {
            if (mutation.action === "start")
              return {
                representation: yield* uploads.start(
                  actor.upload,
                  mutation.input,
                ),
              } satisfies FleetSeatMutationCommit
            if (mutation.action === "append")
              return {
                representation: yield* uploads.append(
                  actor.upload,
                  mutation.uploadId,
                  mutation.input,
                ),
              } satisfies FleetSeatMutationCommit
            if (mutation.action === "complete")
              return {
                representation: yield* uploads.complete(
                  actor.upload,
                  mutation.uploadId,
                  mutation.input,
                ),
              } satisfies FleetSeatMutationCommit
            if (mutation.action === "validate") {
              const references = fleetSeatMutationUploadReferences(mutation)
              if (references.length === 0)
                return yield* refuse(
                  "invalid_request",
                  "Upload reference validation requires at least one upload reference.",
                )
              return {
                representation: yield* uploads.validateReferences(
                  actor.upload,
                  references,
                ),
              } satisfies FleetSeatMutationCommit
            }
            return {
              representation: yield* uploads.cancel(
                actor.upload,
                mutation.uploadId,
              ),
            } satisfies FleetSeatMutationCommit
          })
        case "plugin":
          return yield* mutatePlugin(mutation, actor)
        case "composer":
          return yield* Effect.gen(function* () {
            if (!actor.everySpace) {
              const named = yield* database.db
                .select({ id: outerUserSpaces.id })
                .from(outerUserSpaces)
                .where(
                  and(
                    eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
                    eq(outerUserSpaces.ownerPrincipalId, actor.personId),
                    eq(outerUserSpaces.slug, mutation.input.spaceSlug),
                  ),
                )
                .get()
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new FleetSeatMutationError({
                        code: "authority_unavailable",
                        message: "The app's approved Spaces could not be read.",
                        cause,
                      }),
                  ),
                )
              if (named === undefined || !actor.approvedSpaceIds.has(named.id))
                return yield* refuse(
                  "target_forbidden",
                  `App connection is not approved for space "${mutation.input.spaceSlug}"; pair again to ask for it`,
                )
            }
            const context = operationContext(actor)
            let threadId: string | undefined
            if (mutation.input.rootId) {
              const taskTree = yield* taskTrees
                .getRootForOwner({
                  rootId: mutation.input.rootId,
                  ownerPrincipal: context.actingPrincipal,
                })
                .pipe(Effect.catch(() => Effect.succeed(Option.none())))
              if (
                Option.isNone(taskTree) ||
                (yield* resolveSpaceOwner(
                  (yield* taskTrees.requireExecutionIdentity(
                    taskTree.value.root.rootId,
                  )).spaceId,
                ).pipe(
                  Effect.provideService(SqliteGatewayDatabase, database),
                  Effect.orElseSucceed(() => null),
                ))?.spaceSlug !== mutation.input.spaceSlug
              )
                return yield* refuse("wrong_target", "root Task not found")
              threadId = taskTree.value.root.rootId
            }
            const result = yield* composer.query(context, {
              spaceSlug: mutation.input.spaceSlug,
              threadId,
              query: mutation.input.query,
              limit: mutation.input.limit,
            })
            return {
              representation: yield* Schema.decodeUnknownEffect(
                AppComposerQueryResultSchema,
                { onExcessProperty: "error" },
              )(pairedComposerProjection(result)),
            } satisfies FleetSeatMutationCommit
          })
      }
      const unreachable: never = mutation
      return unreachable
    })

  const mutate = (mutation: FleetSeatMutation, actor: SeatMutationActor) =>
    boundary(mutateRaw(mutation, actor))

  const executeLocal = (input: {
    readonly owner: OwnerPrincipalRef
    readonly mutation: FleetSeatMutation
    readonly actor: SeatMutationActor
  }) =>
    boundary(
      Effect.gen(function* () {
        const mutation = yield* Schema.decodeUnknownEffect(
          FleetSeatMutationSchema,
          { onExcessProperty: "error" },
        )(input.mutation)
        return yield* runsOutsideRoot(mutation)
          ? mutate(mutation, input.actor)
          : withSqliteTransaction(mutate(mutation, input.actor), database)
      }),
    )

  return {
    executeLocal,
  } satisfies FleetSeatMutationServiceApi
})

const runsOutsideRoot = (mutation: FleetSeatMutation) =>
  mutation.family === "space" ||
  mutation.family === "plugin" ||
  mutation.family === "composer"

type AppSpaceRulesServices =
  | Effect.Services<ReturnType<typeof makeAppSpace>>
  | Effect.Services<ReturnType<typeof updateAppSpaceRules>>

export class FleetSeatMutationService extends Context.Service<
  FleetSeatMutationService,
  FleetSeatMutationServiceApi
>()("@outer/distro/FleetSeatMutationService") {}

export const fleetSeatMutationServiceLayer = Layer.effect(
  FleetSeatMutationService,
  makeFleetSeatMutationService,
)
