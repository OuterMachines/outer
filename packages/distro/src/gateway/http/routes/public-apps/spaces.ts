import { NO_TASK_CONTENT } from "#outer/task/projections/content"
import {
  AppSpaceProfilePatchSchema,
  AppSpaceExecutionSettingsInputSchema,
} from "@outer/gate/contracts/app-management"
import {
  SpaceFolderService,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import { SpaceCommandService } from "@outer/gate/contracts/spaces"
import { SpaceExecutionSetupResponseSchema } from "@outer/gate/contracts/space-messages"
import { spaceExecutionModelScope } from "#outer/gateway/http/routes/space-execution-model-scope"
import {
  readSpaceExecutionSettings,
  executeSpaceExecutionSettings,
  SpaceMessageActionError,
} from "#outer/spaces/message-actions"
import { TaskQueryService } from "#outer/task/queries/service"
import { listSharedSpaceMemberRoots } from "#outer/roots/shared-space-visibility"
import { SpaceThreadProjectionService } from "#outer/spaces/thread/space-thread-projector"
import {
  readSpaceDocuments,
  readSpaceDocumentAsset,
  spaceDocumentsErrorStatus,
} from "#outer/spaces/space-documents"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { defaultRootFor } from "#outer/spaces/default-root"
import { spaceDesignations } from "#outer/spaces/designations"
import { taskTranscript } from "#outer/conversation/task-transcript"
import { isPersonalDevice } from "#outer/gateway/http/paired-device-operations"
import { sharedAppConversation } from "#outer/gateway/http/routes/public-apps/shared-room"
import { spacesWithSharing } from "#outer/gateway/http/routes/space-projections"
import { appRouteReachesSpace } from "#outer/apps/app-space-reach"
import { personRef } from "@outer/gate/contracts/context-identity"
import { personTaskListItem } from "@outer/gate/contracts/task"
import {
  AppConnectionService,
  AppSpaceMakeBodySchema,
  AppSpaceRulesUpdateBodySchema,
  GatewayRequestAuth,
  SpaceCreateInputSchema,
  SpaceProjectionService,
  SpaceRetentionService,
  RetentionDeletionPreviewInputSchema,
  RetentionDeleteSpaceInputSchema,
} from "@outer/gate"
import { FLEET_PROJECTION_FRONTIER_STAMP_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-fact"
import { Clock, Effect, Option, Schema } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { stringField } from "#outer/gateway/http/fields"
import {
  badRequest,
  forbidden,
  notFound,
  jsonResponse,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"
import {
  pairedSeatMutationActor,
  respondPairedSeatMutation,
} from "#outer/gateway/http/routes/public-apps/seat-mutation"

const AppConnectionSchema = Schema.Struct({
  id: Schema.String,
  appId: Schema.String,
  scopes: Schema.optional(Schema.Array(Schema.String)),
  spaceSlugs: Schema.optional(Schema.Array(Schema.String)),
})

function hasScope(
  connection: Schema.Schema.Type<typeof AppConnectionSchema>,
  scope: string,
): boolean {
  return (connection.scopes ?? []).includes(scope)
}

function canAccessSpace(input: {
  readonly auth: GatewayRouteContext["auth"]
  readonly spaceSlug: string
  readonly making: boolean
}) {
  const auth = input.auth
  if (!auth) return Effect.succeed(false)
  return appRouteReachesSpace({
    auth,
    spaceSlug: input.spaceSlug,
    making: input.making,
  })
}

function currentAppConnection() {
  return Effect.gen(function* () {
    const requestAuth = yield* Effect.serviceOption(GatewayRequestAuth)
    if (
      Option.isNone(requestAuth) ||
      requestAuth.value.auth?.authPrincipal !== "app_token"
    ) {
      return null
    }
    const apps = yield* AppConnectionService
    const connection = Option.getOrNull(
      Schema.decodeUnknownOption(AppConnectionSchema)(
        (yield* apps.currentConnection()).connection,
      ),
    )
    return connection?.id ? connection : null
  })
}

function appSpaceRetention(
  input: GatewayRouteInput,
  action: "status" | "deletion-preview" | "delete-space",
) {
  const { options, request } = input
  return Effect.gen(function* () {
    const actor = yield* authenticatedSpaceOperationContext(input)
    if (!actor || !input.auth)
      return unauthorized(request, options, "Authentication is required.")
    const slug = routeParameter(input, "slug")
    if (
      !(yield* canAccessSpace({
        auth: input.auth,
        spaceSlug: slug,
        making: false,
      }))
    )
      return notFound(request, options)
    const main = (yield* spaceDesignations(input.auth.personId)).bots.find(
      (bot) => bot.main,
    )
    if (main?.spaceSlug === slug || main?.spaceId === slug)
      return forbidden(request, options, "Main cannot be deleted.")
    const retention = yield* SpaceRetentionService
    if (action === "status")
      return ok(request, options, yield* retention.status(actor, slug))
    if (action === "deletion-preview") {
      const preview = yield* decodeRequest(
        RetentionDeletionPreviewInputSchema,
        { onExcessProperty: "error" },
      )(yield* readJsonBody(request))
      return ok(
        request,
        options,
        yield* retention.previewDeletion(actor, slug, preview),
      )
    }
    const deletion = yield* decodeRequest(RetentionDeleteSpaceInputSchema, {
      onExcessProperty: "error",
    })(yield* readJsonBody(request))
    return ok(
      request,
      options,
      yield* retention.deleteSpace(actor, slug, deletion),
    )
  })
}

function appSpaceInfo(
  input: GatewayRouteInput,
  route:
    | "profile"
    | "execution-settings"
    | "execution-settings-update"
    | "folders"
    | "tasks",
) {
  const { options, request } = input
  return Effect.gen(function* () {
    const spaces = yield* SpaceProjectionService
    const actor = yield* authenticatedSpaceOperationContext(input)
    if (!actor || !input.auth)
      return unauthorized(request, options, "Authentication is required.")
    const slug = routeParameter(input, "slug")
    if (
      !(yield* canAccessSpace({
        auth: input.auth,
        spaceSlug: slug,
        making: false,
      }))
    )
      return notFound(request, options)
    const catalog = yield* spaces.list(actor)
    const space = catalog.spaces.find((item) => item.slug === slug)
    if (!space) return notFound(request, options)
    if (route === "folders") {
      const listed = yield* (yield* SpaceFolderService).list(
        personRef(input.auth.personId),
        {
          spaceId: SpaceFolderSpaceIdSchema.make(space.id),
        },
      )
      const prewarmed = listed.prewarmed && new Set(listed.prewarmed)
      const places = new Map(
        listed.prewarmPlaces?.map((entry) => [entry.folderId, entry.places]),
      )
      return ok(request, options, {
        folders: listed.folders.map((folder) => ({
          folderId: folder.folderId,
          displayName: folder.displayName,
          mentionHandle: folder.mentionHandle,
          kindId: folder.kindId,
          family: folder.family,
          ownFolder: folder.spaceId === space.id && folder.role !== null,
          prewarm: prewarmed?.has(folder.folderId),
          prewarmPlaces: places.get(folder.folderId),
        })),
      })
    }
    if (route === "profile") {
      const patch = yield* decodeRequest(AppSpaceProfilePatchSchema, {
        onExcessProperty: "error",
      })(yield* readJsonBody(request))
      const result = yield* (yield* SpaceCommandService).update(
        actor,
        slug,
        patch,
      )
      return result.space
        ? ok(request, options, result)
        : notFound(request, options)
    }
    if (
      route === "execution-settings" ||
      route === "execution-settings-update"
    ) {
      const scope = spaceExecutionModelScope(request)
      if (scope === undefined)
        return badRequest(request, options, "models takes only all.")
      return yield* (
        route === "execution-settings-update"
          ? executeSpaceExecutionSettings(
              actor,
              slug,
              yield* decodeRequest(AppSpaceExecutionSettingsInputSchema, {
                onExcessProperty: "error",
              })(yield* readJsonBody(request)),
              { scope },
            )
          : readSpaceExecutionSettings(actor, slug, scope)
      ).pipe(
        Effect.flatMap(Schema.encodeEffect(SpaceExecutionSetupResponseSchema)),
        Effect.map((value) => ok(request, options, value)),
        Effect.catch((error) =>
          error instanceof SpaceMessageActionError
            ? Effect.succeed(badRequest(request, options, error.message))
            : Effect.fail(error),
        ),
      )
    }
    const ownerPrincipal = personRef(input.auth.personId)
    const queries = yield* TaskQueryService
    const pending = yield* queries.listDeferredTasks({
      ownerPrincipal,
      spaceId: space.id,
    })
    const deferredIds = new Set(pending.map((row) => row.taskId))
    const owned = yield* queries.listTaskForOwner({
      ownerPrincipal,
      window: NO_TASK_CONTENT,
    })
    const shared = yield* Effect.forEach(
      (yield* listSharedSpaceMemberRoots(ownerPrincipal)).filter(
        (visibility) => visibility.spaceId === space.id,
      ),
      (visibility) =>
        queries
          .listTaskForRootOwner({
            rootRef: { kind: "task", taskId: visibility.rootId },
            ownerPrincipal: visibility.tenancyOwner,
            window: NO_TASK_CONTENT,
          })
          .pipe(
            Effect.catchTag("TaskTenancyOwnerFailure", () =>
              Effect.succeed([]),
            ),
          ),
    )
    const conversationRoot = yield* defaultRootFor({
      spaceId: space.id,
      viewer: input.auth.personId,
    })
    const roots = new Set(
      Option.isSome(conversationRoot) ? [conversationRoot.value.taskId] : [],
    )
    const deferred = pending.filter((row) => !roots.has(row.taskId))
    return ok(request, options, {
      ...(deferred.length ? { deferred } : {}),
      task: [
        ...owned.filter((task) => task.identity.spaceId === space.id),
        ...shared.flat(),
      ]
        .filter(
          (task) => !roots.has(task.taskId) && !deferredIds.has(task.taskId),
        )
        .map((task) => personTaskListItem(task)),
    })
  })
}

function appSpaceDocuments(input: GatewayRouteInput, asset: boolean) {
  const { options, request } = input
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext)
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    const slug = routeParameter(input, "slug")
    if (
      !(yield* canAccessSpace({
        auth: input.auth,
        spaceSlug: slug,
        making: false,
      }))
    )
      return notFound(request, options)
    const read = Effect.gen(function* () {
      if (asset)
        return yield* readSpaceDocumentAsset({
          context: operationContext,
          spaceSlug: slug,
          path: routeParameter(input, "assetPath"),
        })
      return yield* readSpaceDocuments({
        context: operationContext,
        spaceSlug: slug,
      })
    })
    return yield* read.pipe(
      Effect.map((value) => ok(request, options, value)),
      Effect.catchTag("SpaceDocumentsError", (error) =>
        Effect.succeed(
          jsonResponse(
            request,
            options,
            {
              _tag: error._tag,
              name: error._tag,
              data: { code: error.code, message: error.message },
            },
            spaceDocumentsErrorStatus(error),
          ),
        ),
      ),
    )
  })
}

function appSpaceConversation(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const spaces = yield* SpaceProjectionService
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext || !input.auth)
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    const slug = routeParameter(input, "slug")
    if (
      !(yield* canAccessSpace({
        auth: input.auth,
        spaceSlug: slug,
        making: false,
      }))
    )
      return yield* sharedAppConversation(input, slug)
    const catalog = yield* spaces.list(operationContext)
    const space = catalog.spaces.find(
      (item) => item.slug === slug || item.id === slug,
    )
    if (!space) return notFound(request, options)
    const personId = input.auth.personId
    const root = yield* defaultRootFor({
      spaceId: space.id,
      viewer: personId,
    })
    const questions =
      Option.isSome(root) && input.auth.appScopes?.includes("interactions.read")
        ? (yield* (yield* SpaceThreadProjectionService).project({
            viewer: personRef(personId),
            scope: {
              kind: "root",
              rootRef: { kind: "task", taskId: root.value.taskId },
            },
          })).rows.filter((row) => row.askLineage !== null)
        : []
    return ok(request, options, {
      questions,
      viewer: personRef(personId),
      transcript: Option.isNone(root)
        ? null
        : yield* taskTranscript({
            taskId: root.value.taskId,
            reader: { kind: "person", personId },
          }),
    })
  })
}

function listAppSpaces(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const spaces = yield* SpaceProjectionService
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) {
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    }
    const result = yield* spaces.list(operationContext)
    const approved = new Set(
      input.auth?.appSpaceIds ?? result.spaces.map((space) => space.id),
    )
    const approvedSpaces = result.spaces.filter((space) =>
      approved.has(space.id),
    )
    const frontier = {
      schemaVersion: FLEET_PROJECTION_FRONTIER_STAMP_SCHEMA_VERSION,
      kind: "unavailable" as const,
      assurance: "entry_local_projection" as const,
      sourceComputer: {
        computerId: (yield* (yield* LocalComputerIdentity).current())
          .computerId,
      },
      reason: "frontier_unavailable" as const,
      observedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    }
    const defaultSpace =
      input.url.searchParams.get("includeDefaultBot") === "true"
        ? ((yield* spaceDesignations(input.auth!.personId)).bots.find(
            (bot) => bot.main && approved.has(bot.spaceId),
          ) ?? null)
        : undefined
    return ok(request, options, {
      ...result,
      spaces:
        input.auth && isPersonalDevice(input.auth)
          ? yield* spacesWithSharing(input.auth.personId, approvedSpaces)
          : approvedSpaces,
      defaultSpace,
      frontier,
    })
  })
}

function createAppSpace(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) {
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    }
    const space = yield* Schema.decodeUnknownEffect(SpaceCreateInputSchema)(
      (yield* readJsonBody(request)) ?? {},
    ).pipe(Effect.catch(() => Effect.succeed(null)))
    if (!space) return badRequest(request, options, "Invalid Space input")
    const spaceSlug = space.slug?.trim()
    if (
      !(input.auth?.appPairedDevice && input.auth.appEverySpace) &&
      (!spaceSlug || !(input.auth?.appSpacesToMake ?? []).includes(spaceSlug))
    ) {
      return forbidden(
        request,
        options,
        "App connection may create only an explicitly approved Space",
      )
    }
    const owner = operationContext.actingPrincipal
    const connection = yield* currentAppConnection()
    const actor = pairedSeatMutationActor({
      auth: input.auth,
      owner,
      ...(connection ? { appId: stringField(connection, "appId") } : {}),
    })
    if (!actor) {
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    }
    return yield* respondPairedSeatMutation({
      context: input,
      owner,
      mutation: { family: "space", action: "create", input: space },
      actor,
    })
  })
}

function makeAppSpace(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const made = yield* decodeRequest(AppSpaceMakeBodySchema, {
      onExcessProperty: "error",
    })((yield* readJsonBody(request)) ?? {})
    const spaceSlug = made.slug?.trim() || "app-space"
    const connection = yield* currentAppConnection()
    if (!connection) {
      return unauthorized(
        request,
        options,
        "App space creation requires an app token",
      )
    }
    if (!hasScope(connection, "spaces.write")) {
      return forbidden(
        request,
        options,
        "App connection is not approved for spaces.write",
      )
    }
    if (
      !(yield* canAccessSpace({
        auth: input.auth,
        spaceSlug,
        making: true,
      }))
    ) {
      return forbidden(
        request,
        options,
        `App connection is not approved for space "${spaceSlug}"; pair again to ask for it`,
      )
    }
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) {
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    }
    const owner = operationContext.actingPrincipal
    const actor = pairedSeatMutationActor({
      auth: input.auth,
      owner,
      appId: stringField(connection, "appId"),
    })
    if (!actor) {
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    }
    return yield* respondPairedSeatMutation({
      context: input,
      owner,
      mutation: {
        family: "space",
        action: "make",
        input: { ...made, slug: spaceSlug },
      },
      actor,
    })
  })
}

function updateAppSpaceRules(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const spaceSlug = routeParameter(input, "spaceSlug")
    const connection = yield* currentAppConnection()
    if (!connection) {
      return unauthorized(
        request,
        options,
        "Space rules updates require an app token",
      )
    }
    if (!hasScope(connection, "spaces.write")) {
      return forbidden(
        request,
        options,
        "App connection is not approved for spaces.write",
      )
    }
    if (
      !(yield* canAccessSpace({
        auth: input.auth,
        spaceSlug,
        making: false,
      }))
    ) {
      return forbidden(
        request,
        options,
        `App connection is not approved for space "${spaceSlug}"; pair again to ask for it`,
      )
    }
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) {
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    }
    const body = yield* decodeRequest(AppSpaceRulesUpdateBodySchema, {
      onExcessProperty: "error",
    })((yield* readJsonBody(request)) ?? {})
    const owner = operationContext.actingPrincipal
    const actor = pairedSeatMutationActor({
      auth: input.auth,
      owner,
      appId: stringField(connection, "appId"),
    })
    if (!actor) {
      return unauthorized(
        request,
        options,
        "A stable authenticated Space principal is required.",
      )
    }
    return yield* respondPairedSeatMutation({
      context: input,
      owner,
      mutation: {
        family: "space",
        action: "rules.update",
        input: { spaceSlug, rules: body.rules },
      },
      actor,
    })
  })
}

export const publicAppSpaceOperations = {
  "apps.spaces.retention": (input) => appSpaceRetention(input, "status"),
  "apps.spaces.deletionPreview": (input) =>
    appSpaceRetention(input, "deletion-preview"),
  "apps.spaces.delete": (input) => appSpaceRetention(input, "delete-space"),
  "apps.spaces.profile.update": (input) => appSpaceInfo(input, "profile"),
  "apps.spaces.executionSettings": (input) =>
    appSpaceInfo(input, "execution-settings"),
  "apps.spaces.executionSettings.update": (input) =>
    appSpaceInfo(input, "execution-settings-update"),
  "apps.spaces.folders": (input) => appSpaceInfo(input, "folders"),
  "apps.spaces.tasks": (input) => appSpaceInfo(input, "tasks"),
  "apps.spaces.documents": (input) => appSpaceDocuments(input, false),
  "apps.spaces.documentAsset": (input) => appSpaceDocuments(input, true),
  "apps.spaces.conversation": appSpaceConversation,
  "apps.spaces.list": listAppSpaces,
  "apps.spaces.create": createAppSpace,
  "apps.spaces.make": makeAppSpace,
  "apps.spaces.rules.update": updateAppSpaceRules,
} satisfies GatewayOperationHandlers
