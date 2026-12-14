import { makePluginEditableCopy } from "#outer/plugins/plugin-folders"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
  ProductPluginDownloadsInputSchema,
  ProductPluginLifecycleCommandInputSchema,
  ProductPluginLifecycleMutationResultSchema,
  ProductPluginLifecycleSnapshotSchema,
  ProductPluginMarketplaceCommandSchema,
  ProductPluginEditCopyInputSchema,
  ProductPluginRollbackInputSchema,
  ProductPluginUpdatesInputSchema,
  type ProductPluginNames,
} from "@outer/gate/contracts/product-plugin-lifecycle"
import { Effect, Schema, type Types } from "effect"
import { PluginFolderCommandSchema } from "@outer/gate/contracts/plugin-folders"
import {
  localPluginFolderCommand,
  localPluginFoldersSnapshot,
} from "#outer/plugins/local-plugin-folders"
import {
  pairedSeatMutationActor,
  respondPairedSeatMutation,
} from "#outer/gateway/http/routes/public-apps/seat-mutation"
import {
  type ProductPluginLifecycleMutationResult,
  ProductPluginLifecycleService,
  type ProductPluginLifecycleServiceApi,
  type ProductPluginLifecycleSnapshot,
} from "#outer/plugins/product-plugins"
import { prepareSpaceMcpServersTurnedOn } from "#outer/apps/services/mcp-runtime-preparation"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { changePersonalMarketplaces } from "#outer/plugins/personal-marketplaces"
import {
  forbidden,
  ok,
  readJsonBody,
  refusal,
  unauthorized,
} from "#outer/gateway/http/responses"
import { accountsNotAllowed } from "#outer/plugins/account-families"
import { isPersonalDevice } from "#outer/gateway/http/paired-device-operations"
import { personIsActiveAdmin } from "#outer/users/repository"
import { requiredAppRouteAllowed } from "#outer/gateway/http/routes/public-apps/access"
import { requireActiveAdmin } from "#outer/gateway/http/routes/authorization"
import {
  applyProductPluginMutation,
  type ProductPluginMutation,
} from "#outer/plugins/product-plugin-mutation"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import type { GatewayAuthContext } from "@outer/gate"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { SeatMutationActor } from "#outer/fleet/seat-mutation-service"

function requirePluginAdmin(context: GatewayRouteContext, action: string) {
  const { auth } = context
  if (
    !auth ||
    !isPersonalDevice(auth) ||
    !auth.appScopes?.includes("product-plugins.manage") ||
    !requiredAppRouteAllowed(context)
  )
    return requireActiveAdmin(context, action)
  return personIsActiveAdmin(auth.personId).pipe(
    Effect.map((admin) =>
      admin
        ? null
        : forbidden(
            context.request,
            context.options,
            "An administrator must manage these plugins.",
          ),
    ),
  )
}

function encodeSnapshot(snapshot: ProductPluginLifecycleSnapshot) {
  const encoded: Types.Mutable<ProductPluginLifecycleSnapshot> = {
    schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
    productId: snapshot.productId,
    productName: snapshot.productName,
    space: snapshot.space,
    plugins: snapshot.plugins,
  }
  if (snapshot.marketplaces !== undefined)
    encoded.marketplaces = snapshot.marketplaces
  return Schema.decodeUnknownEffect(ProductPluginLifecycleSnapshotSchema, {
    onExcessProperty: "error",
  })(encoded)
}

const decodeDownloads = decodeRequest(ProductPluginDownloadsInputSchema, {
  onExcessProperty: "error",
})
const decodeMarketplaceCommand = decodeRequest(
  ProductPluginMarketplaceCommandSchema,
  { onExcessProperty: "error" },
)
const decodeUpdates = decodeRequest(ProductPluginUpdatesInputSchema, {
  onExcessProperty: "error",
})
const decodeEditCopy = decodeRequest(ProductPluginEditCopyInputSchema, {
  onExcessProperty: "error",
})
const decodeRollback = decodeRequest(ProductPluginRollbackInputSchema, {
  onExcessProperty: "error",
})
const decodeCommand = decodeRequest(ProductPluginLifecycleCommandInputSchema, {
  onExcessProperty: "error",
})
const decodeFolderCommand = decodeRequest(PluginFolderCommandSchema, {
  onExcessProperty: "error",
})

function lifecycleRoute(
  context: GatewayRouteContext,
  answer: (
    auth: GatewayAuthContext,
    service: ProductPluginLifecycleServiceApi,
  ) => GatewayRouteResult,
): GatewayRouteResult {
  return Effect.gen(function* () {
    if (!context.auth) {
      return unauthorized(
        context.request,
        context.options,
        "Product-plugin lifecycle requires an authenticated principal.",
      )
    }
    const service = yield* ProductPluginLifecycleService
    return yield* answer(context.auth, service)
  })
}

function listPluginFolders(context: GatewayRouteContext) {
  return lifecycleRoute(context, (auth) =>
    Effect.gen(function* () {
      return ok(
        context.request,
        context.options,
        yield* localPluginFoldersSnapshot(auth.personId),
      )
    }),
  )
}

function changePluginFolders(context: GatewayRouteContext) {
  return lifecycleRoute(context, (auth) =>
    Effect.gen(function* () {
      const denied = yield* requirePluginAdmin(
        context,
        "productPlugins.folders.change",
      )
      if (denied) return denied
      const folderCommand = yield* decodeFolderCommand(
        yield* readJsonBody(context.request),
      )
      const folderPaths = yield* localPluginFolderCommand(
        auth.personId,
        folderCommand,
      )
      if (folderCommand.kind === "install" && folderCommand.space !== undefined)
        yield* prepareSpaceMcpServersTurnedOn(folderCommand.space)
      return ok(context.request, context.options, folderPaths)
    }),
  )
}

function listProductPlugins(context: GatewayRouteContext) {
  return lifecycleRoute(context, (auth, service) => {
    const space = context.url.searchParams.get("space")?.trim()
    return service
      .snapshot({
        personId: auth.personId,
        space: space || undefined,
      })
      .pipe(
        Effect.flatMap(encodeSnapshot),
        Effect.map((snapshot) =>
          ok(context.request, context.options, snapshot),
        ),
      )
  })
}

function productPluginNames(context: GatewayRouteContext) {
  return lifecycleRoute(context, (auth, service) =>
    service.snapshot({ personId: auth.personId }).pipe(
      Effect.map((snapshot) =>
        ok(context.request, context.options, {
          plugins: snapshot.plugins.map((plugin) => ({
            pluginId: plugin.pluginId,
            name: plugin.displayName,
            description: plugin.description,
            installed: plugin.installed,
          })),
        } satisfies ProductPluginNames),
      ),
    ),
  )
}

function updateProductPlugins(context: GatewayRouteContext) {
  return lifecycleRoute(context, (auth, service) =>
    Effect.gen(function* () {
      const denied = yield* requirePluginAdmin(
        context,
        "productPlugins.updates",
      )
      if (denied) return denied
      const decoded = yield* decodeUpdates(yield* readJsonBody(context.request))
      const updated = yield* service.updatePlugins({
        pluginIds: decoded.pluginIds,
        actor: { personId: auth.personId, role: "admin" },
        occurredAt: decoded.occurredAt,
      })
      return ok(
        context.request,
        context.options,
        yield* encodeSnapshot(updated),
      )
    }),
  )
}

function editProductPluginCopy(input: GatewayRouteInput) {
  return lifecycleRoute(input, (auth) =>
    Effect.gen(function* () {
      const decoded = yield* decodeEditCopy(yield* readJsonBody(input.request))
      const pluginId = routeParameter(input, "pluginId")
      const made = yield* makePluginEditableCopy({
        personId: auth.personId,
        space: decoded.space,
        pluginId,
      })
      return ok(input.request, input.options, {
        schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
        pluginId,
        space: made.spaceSlug,
        folderId: made.folderId,
        mentionHandle: made.mentionHandle,
        checksum: made.checksum,
      })
    }),
  )
}

function productPluginUpdateHistory(context: GatewayRouteContext) {
  return lifecycleRoute(context, (_auth, service) =>
    Effect.gen(function* () {
      const denied = yield* requirePluginAdmin(
        context,
        "productPlugins.updateHistory",
      )
      if (denied) return denied
      return ok(context.request, context.options, yield* service.updateHistory)
    }),
  )
}

function rollbackProductPlugin(context: GatewayRouteContext) {
  return lifecycleRoute(context, (auth, service) =>
    Effect.gen(function* () {
      const denied = yield* requirePluginAdmin(
        context,
        "productPlugins.rollback",
      )
      if (denied) return denied
      const decoded = yield* decodeRollback(
        yield* readJsonBody(context.request),
      )
      return ok(
        context.request,
        context.options,
        yield* encodeSnapshot(
          yield* service.rollbackPlugin({
            pluginId: decoded.pluginId,
            actor: { personId: auth.personId, role: "admin" },
            occurredAt: decoded.occurredAt,
          }),
        ),
      )
    }),
  )
}

function changeProductPluginMarketplaces(context: GatewayRouteContext) {
  return lifecycleRoute(context, (auth, service) =>
    Effect.gen(function* () {
      const denied = yield* requirePluginAdmin(
        context,
        "productPlugins.marketplaces.change",
      )
      if (denied) return denied
      yield* changePersonalMarketplaces({
        personId: auth.personId,
        command: yield* decodeMarketplaceCommand(
          yield* readJsonBody(context.request),
        ),
      })
      return ok(
        context.request,
        context.options,
        yield* encodeSnapshot(
          yield* service.snapshot({ personId: auth.personId }),
        ),
      )
    }),
  )
}

function refreshProductPluginMarketplaces(context: GatewayRouteContext) {
  return lifecycleRoute(context, (auth, service) =>
    Effect.gen(function* () {
      const denied = yield* requirePluginAdmin(
        context,
        "productPlugins.marketplaces.refresh",
      )
      if (denied) return denied
      return ok(
        context.request,
        context.options,
        yield* encodeSnapshot(
          yield* service.refreshMarketplaces({
            personId: auth.personId,
          }),
        ),
      )
    }),
  )
}

function downloadProductPlugins(context: GatewayRouteContext) {
  return lifecycleRoute(context, (auth, service) =>
    Effect.gen(function* () {
      const denied = yield* requirePluginAdmin(
        context,
        "productPlugins.downloads",
      )
      const decoded = yield* decodeDownloads(
        yield* readJsonBody(context.request),
      )
      const started = yield* service.startDownloads({
        pluginIds: decoded.pluginIds,
        actor: {
          personId: auth.personId,
          role: denied === null ? "admin" : "member",
        },
        occurredAt: decoded.occurredAt,
        space: decoded.space,
        computers: decoded.computers,
      })
      return ok(
        context.request,
        context.options,
        yield* encodeSnapshot(started),
      )
    }),
  )
}

function mutateProductPlugin(
  input: GatewayRouteInput,
  action: ProductPluginMutation,
) {
  return lifecycleRoute(input, (auth) =>
    Effect.gen(function* () {
      const pluginId = routeParameter(input, "pluginId")
      const denied = yield* requireActiveAdmin(
        input,
        `productPlugins.${action}`,
      )
      const decoded = yield* decodeCommand(yield* readJsonBody(input.request))
      const unallowed =
        action === "enable" && decoded.space !== undefined
          ? yield* accountsNotAllowed({
              pluginId,
              allowed: decoded.grants?.accounts ?? [],
            })
          : null
      if (unallowed !== null)
        return refusal(input.request, input.options, {
          status: 409,
          code: "accounts_not_allowed",
          message: unallowed,
        })
      const command = {
        pluginId,
        actor: {
          personId: auth.personId,
          role: denied === null ? ("admin" as const) : ("member" as const),
        },
        reason: decoded.reason,
        occurredAt: decoded.occurredAt,
        space: decoded.space,
        computers: decoded.computers,
        grants: decoded.grants,
        purge: decoded.purge,
      }
      const mutationResult: ProductPluginLifecycleMutationResult =
        yield* applyProductPluginMutation({ action, command })
      const encoded = yield* Schema.decodeUnknownEffect(
        ProductPluginLifecycleMutationResultSchema,
        { onExcessProperty: "error" },
      )({
        schemaVersion: PRODUCT_PLUGIN_LIFECYCLE_SCHEMA_VERSION,
        action,
        plugin: mutationResult.plugin,
        ...(mutationResult.waiting === undefined
          ? {}
          : { waiting: mutationResult.waiting }),
        runtime: mutationResult.runtime,
      })
      return ok(input.request, input.options, encoded)
    }),
  )
}

function pairedProductPluginRoute(
  context: GatewayRouteContext,
  answer: (
    owner: OwnerPrincipalRef,
    actor: SeatMutationActor,
  ) => GatewayRouteResult,
): GatewayRouteResult {
  return Effect.gen(function* () {
    if (
      context.auth?.authPrincipal !== "app_token" ||
      !context.auth.personId?.trim()
    ) {
      return unauthorized(
        context.request,
        context.options,
        "Product-plugin lifecycle requires an authenticated principal.",
      )
    }
    const owner = personRef(context.auth.personId)
    const actor = pairedSeatMutationActor({
      auth: context.auth,
      owner,
    })
    if (!actor) {
      return unauthorized(
        context.request,
        context.options,
        "Product-plugin lifecycle requires an authenticated principal.",
      )
    }
    return yield* answer(owner, actor)
  })
}

function mutatePairedProductPlugin(
  input: GatewayRouteInput,
  action: ProductPluginMutation,
) {
  return pairedProductPluginRoute(input, (owner, actor) =>
    Effect.gen(function* () {
      const pluginId = routeParameter(input, "pluginId")
      const decoded = yield* decodeCommand(yield* readJsonBody(input.request))
      return yield* respondPairedSeatMutation({
        context: input,
        owner,
        mutation: {
          family: "plugin",
          action,
          pluginId,
          input: decoded,
        },
        actor,
      })
    }),
  )
}

export const productPluginLifecycleOperations = {
  "productPlugins.list": listProductPlugins,
  "productPlugins.names": productPluginNames,
  "productPlugins.folders.list": listPluginFolders,
  "productPlugins.folders.change": changePluginFolders,
  "productPlugins.updates": updateProductPlugins,
  "productPlugins.editCopy": editProductPluginCopy,
  "productPlugins.updateHistory": productPluginUpdateHistory,
  "productPlugins.rollback": rollbackProductPlugin,
  "productPlugins.marketplaces.change": changeProductPluginMarketplaces,
  "productPlugins.marketplaces.refresh": refreshProductPluginMarketplaces,
  "productPlugins.downloads": downloadProductPlugins,
  "productPlugins.install": (input) => mutateProductPlugin(input, "install"),
  "productPlugins.uninstall": (input) =>
    mutateProductPlugin(input, "uninstall"),
  "productPlugins.enable": (input) => mutateProductPlugin(input, "enable"),
  "productPlugins.disable": (input) => mutateProductPlugin(input, "disable"),
  "apps.appProductPlugins.list": (input) =>
    pairedProductPluginRoute(input, (owner, actor) =>
      respondPairedSeatMutation({
        context: input,
        owner,
        mutation: { family: "plugin", action: "list" },
        actor,
      }),
    ),
  "apps.appProductPlugins.install": (input) =>
    mutatePairedProductPlugin(input, "install"),
  "apps.appProductPlugins.uninstall": (input) =>
    mutatePairedProductPlugin(input, "uninstall"),
  "apps.appProductPlugins.enable": (input) =>
    mutatePairedProductPlugin(input, "enable"),
  "apps.appProductPlugins.disable": (input) =>
    mutatePairedProductPlugin(input, "disable"),
} satisfies GatewayOperationHandlers
