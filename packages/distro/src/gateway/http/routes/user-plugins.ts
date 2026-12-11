import {
  modelAccountsChanged,
  modelAccountVersions,
} from "#outer/users/model-accounts-changed"
import { SpaceConverge } from "#outer/spaces/space-converge-service"
import {
  UserPluginAccountsChangeInputSchema,
  UserPluginAccountsChangeResultSchema,
  UserPluginPairInputSchema,
  UserPluginPairResultSchema,
  UserPluginSettingsInputSchema,
  UserPluginSettingsResultSchema,
  UserPluginSetupStartInputSchema,
  UserPluginSetupStartResultSchema,
  SpacePluginsSchema,
  UserPluginsResultSchema,
} from "@outer/gate/contracts/user-plugins"
import { Effect, Option, Schema } from "effect"
import { appReachesSpace } from "#outer/apps/app-space-reach"
import {
  badRequest,
  forbidden,
  notFound,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayNonApiHandlers,
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import {
  linkPluginAccount,
  PluginAccountLinkRefused,
  pluginLinkAction,
} from "#outer/plugins/linked-accounts"
import { loadedPluginsForUser } from "#outer/plugins/plugin-sources"
import {
  changePluginAccounts,
  PluginAccountRefused,
  pluginAccountsView,
} from "#outer/plugins/plugin-accounts"
import {
  completePluginSetup,
  installedPluginsOf,
  pluginSetupFor,
  withFreshAccountPins,
  PluginSetupRefused,
  startPluginSetup,
} from "#outer/plugins/plugin-setup"
import {
  pluginUserSettingsForm,
  PluginSettingsRefused,
  savePluginUserSettings,
  spaceOfViewer,
} from "#outer/plugins/plugin-user-settings"
import {
  loadedPluginOfSpace,
  spacePluginsView,
} from "#outer/plugins/space-plugin-settings"
import { PluginRuntimeLifecycleService } from "#outer/runtime/services/plugin-runtime-service"
import {
  oauthCallbackResponse,
  requestOrigin,
} from "#outer/gateway/http/routes/workspace/mcp"

function reachesPluginSpace(
  context: GatewayRouteContext,
  space: string | undefined,
) {
  const auth = context.auth
  if (
    space === undefined ||
    auth?.authPrincipal !== "app_token" ||
    auth.apiGrant !== undefined
  )
    return Effect.succeed(true)
  if (auth.appSpaceIds?.includes(space)) return Effect.succeed(true)
  return appReachesSpace({
    personId: auth.personId,
    spaceIds: auth.appSpaceIds ?? [],
    spaceSlug: space,
  })
}

function pluginForChange(input: {
  readonly personId: string
  readonly pluginId: string
  readonly space: string | undefined
}) {
  return Effect.gen(function* () {
    const installed = (yield* installedPluginsOf(input.personId)).find(
      (candidate) => candidate.pluginId === input.pluginId,
    )
    if (installed !== undefined || input.space === undefined) return installed
    const space = yield* spaceOfViewer(input.personId, input.space)
    if (Option.isNone(space)) return undefined
    return Option.getOrUndefined(
      yield* loadedPluginOfSpace({
        spaceId: space.value.id,
        pluginId: input.pluginId,
      }),
    )
  })
}

function refusedChange(
  context: GatewayRouteContext,
  refused: { readonly code: string; readonly message: string },
) {
  return refused.code === "not_owner"
    ? forbidden(
        context.request,
        context.options,
        `${refused.code}: ${refused.message}`,
      )
    : badRequest(
        context.request,
        context.options,
        `${refused.code}: ${refused.message}`,
      )
}

function readSpacePlugins(
  context: GatewayRouteContext,
  space: string,
): GatewayRouteResult {
  return Effect.gen(function* () {
    if (!context.auth)
      return unauthorized(
        context.request,
        context.options,
        "Reading a Space's plugins requires an authenticated person.",
      )
    if (!(yield* reachesPluginSpace(context, space)))
      return forbidden(
        context.request,
        context.options,
        "This connection cannot access that Space.",
      )
    const view = yield* spacePluginsView({
      personId: context.auth.personId,
      space,
    })
    if (Option.isNone(view)) return notFound(context.request, context.options)
    return ok(
      context.request,
      context.options,
      yield* Schema.decodeUnknownEffect(SpacePluginsSchema)(view.value),
    )
  })
}

function restartChangedManagedApps(input: {
  readonly personId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const lifecycle = yield* Effect.serviceOption(PluginRuntimeLifecycleService)
    const spaces = yield* Effect.serviceOption(SpaceConverge)
    if (Option.isNone(lifecycle)) return
    yield* lifecycle.value
      .restartChangedManagedApps(input)
      .pipe(
        Effect.ignore,
        Effect.andThen(
          Option.isSome(spaces)
            ? spaces.value.convergeHeld().pipe(Effect.ignore)
            : Effect.void,
        ),
        Effect.forkDetach({ startImmediately: true }),
      )
  })
}

function listUserPlugins(context: GatewayRouteContext): GatewayRouteResult {
  return Effect.gen(function* () {
    if (!context.auth)
      return unauthorized(
        context.request,
        context.options,
        "Listing plugins requires an authenticated person.",
      )
    const personId = context.auth.personId
    const plugins = yield* withFreshAccountPins(
      personId,
      (yield* loadedPluginsForUser(personId)).plugins,
    )
    return ok(
      context.request,
      context.options,
      yield* Schema.decodeUnknownEffect(UserPluginsResultSchema)({
        personId,
        plugins: yield* Effect.forEach(
          plugins,
          (plugin) =>
            Effect.all([
              pluginSetupFor(personId, plugin),
              pluginAccountsView({ personId, plugin }),
            ]).pipe(
              Effect.map(([setup, accounts]) => ({
                pluginId: plugin.pluginId,
                displayName: plugin.artifact.manifest.displayName,
                description: plugin.artifact.manifest.description ?? null,
                enabled: true,
                settingsTarget: null,
                settingsForm: Option.getOrNull(pluginUserSettingsForm(plugin)),
                settings:
                  plugin.places.find(
                    (place) => place.account && place.person === personId,
                  )?.options ?? null,
                actions: [],
                setup,
                accounts,
                linkAction: pluginLinkAction(plugin),
              })),
            ),
          { concurrency: 4 },
        ),
      }),
    )
  })
}

function pairUserPlugin(
  context: GatewayRouteContext,
  pluginId: string,
): GatewayRouteResult {
  return Effect.gen(function* () {
    const auth = context.auth
    if (!auth)
      return unauthorized(
        context.request,
        context.options,
        "Linking an account requires an authenticated person.",
      )
    if (
      auth.apiGrant !== undefined ||
      (auth.authPrincipal === "app_token" && auth.appPairedDevice !== true)
    )
      return forbidden(
        context.request,
        context.options,
        "Only the person links an account as their own, from their own session.",
      )
    const body = yield* Schema.decodeUnknownEffect(UserPluginPairInputSchema)(
      (yield* readJsonBody(context.request)) ?? {},
      { onExcessProperty: "error" },
    ).pipe(Effect.option)
    if (body._tag === "None")
      return badRequest(
        context.request,
        context.options,
        "A pairing names the plugin's pairing action as actionId and its input.",
      )
    const linked = yield* linkPluginAccount({
      personId: auth.personId,
      pluginId,
      actionId: body.value.actionId,
      actionInput: body.value.input ?? {},
    }).pipe(
      Effect.map((result) => ({ refused: null, result })),
      Effect.catchIf(
        (error) => error instanceof PluginAccountLinkRefused,
        (refused) => Effect.succeed({ refused, result: null }),
      ),
    )
    if (linked.refused !== null)
      return badRequest(
        context.request,
        context.options,
        `${linked.refused.code}: ${linked.refused.message}`,
      )
    return ok(
      context.request,
      context.options,
      yield* Schema.decodeUnknownEffect(UserPluginPairResultSchema)(
        linked.result,
      ),
    )
  })
}

function startUserPluginSetup(
  context: GatewayRouteContext,
  pluginId: string,
): GatewayRouteResult {
  return Effect.gen(function* () {
    const auth = context.auth
    if (!auth)
      return unauthorized(
        context.request,
        context.options,
        "Setting up a plugin requires an authenticated person.",
      )
    if (
      auth.apiGrant !== undefined ||
      (auth.authPrincipal === "app_token" && auth.appPairedDevice !== true)
    )
      return forbidden(
        context.request,
        context.options,
        "Only the person sets up a plugin for themselves, from their own session.",
      )
    const body = yield* Schema.decodeUnknownEffect(
      UserPluginSetupStartInputSchema,
    )((yield* readJsonBody(context.request)) ?? {}, {
      onExcessProperty: "error",
    }).pipe(Effect.option)
    if (body._tag === "None")
      return badRequest(
        context.request,
        context.options,
        "A setup start names at most the Space to set the plugin up for, as space.",
      )
    if (!(yield* reachesPluginSpace(context, body.value.space)))
      return forbidden(
        context.request,
        context.options,
        "This connection cannot access that Space.",
      )
    const started = yield* startPluginSetup({
      personId: auth.personId,
      pluginId,
      redirectBaseUrl: requestOrigin(context.url),
      ...body.value,
    }).pipe(
      Effect.map((result) => ({ refused: null, result })),
      Effect.catchIf(
        (error) => error instanceof PluginSetupRefused,
        (refused) => Effect.succeed({ refused, result: null }),
      ),
    )
    if (started.refused !== null)
      return badRequest(
        context.request,
        context.options,
        `${started.refused.code}: ${started.refused.message}`,
      )
    return ok(
      context.request,
      context.options,
      yield* Schema.decodeUnknownEffect(UserPluginSetupStartResultSchema)(
        started.result,
      ),
    )
  })
}

function updateUserPluginSettings(
  context: GatewayRouteContext,
  pluginId: string,
): GatewayRouteResult {
  return Effect.gen(function* () {
    const auth = context.auth
    if (!auth)
      return unauthorized(
        context.request,
        context.options,
        "Changing a plugin's settings requires an authenticated person.",
      )
    if (
      auth.apiGrant !== undefined ||
      (auth.authPrincipal === "app_token" && auth.appPairedDevice !== true)
    )
      return forbidden(
        context.request,
        context.options,
        "Only the person changes their own settings of a plugin, from their own session.",
      )
    const body = yield* Schema.decodeUnknownEffect(
      UserPluginSettingsInputSchema,
    )((yield* readJsonBody(context.request)) ?? {}, {
      onExcessProperty: "error",
    }).pipe(Effect.option)
    if (body._tag === "None")
      return badRequest(
        context.request,
        context.options,
        "A settings change names its values as settings.",
      )
    if (!(yield* reachesPluginSpace(context, body.value.space)))
      return forbidden(
        context.request,
        context.options,
        "This connection cannot access that Space.",
      )
    const plugin = yield* pluginForChange({
      personId: auth.personId,
      pluginId,
      space: body.value.space,
    })
    if (plugin === undefined)
      return badRequest(
        context.request,
        context.options,
        `not_installed: You have not installed the plugin ${pluginId}.`,
      )
    const saved = yield* savePluginUserSettings({
      personId: auth.personId,
      plugin,
      values: body.value.settings,
      space: body.value.space,
    }).pipe(
      Effect.map((result) => ({ refused: null, result })),
      Effect.catchIf(
        (error) => error instanceof PluginSettingsRefused,
        (refused) => Effect.succeed({ refused, result: null }),
      ),
    )
    if (saved.refused !== null) return refusedChange(context, saved.refused)
    yield* restartChangedManagedApps({ personId: auth.personId, pluginId })
    return ok(
      context.request,
      context.options,
      yield* Schema.decodeUnknownEffect(UserPluginSettingsResultSchema)(
        saved.result,
      ),
    )
  })
}

function changeUserPluginAccounts(
  context: GatewayRouteContext,
  pluginId: string,
): GatewayRouteResult {
  return Effect.gen(function* () {
    const auth = context.auth
    if (!auth)
      return unauthorized(
        context.request,
        context.options,
        "Changing a plugin's accounts requires an authenticated person.",
      )
    if (
      auth.apiGrant !== undefined ||
      (auth.authPrincipal === "app_token" && auth.appPairedDevice !== true)
    )
      return forbidden(
        context.request,
        context.options,
        "Only the person changes their own accounts, from their own session.",
      )
    const body = yield* Schema.decodeUnknownEffect(
      UserPluginAccountsChangeInputSchema,
    )((yield* readJsonBody(context.request)) ?? {}, {
      onExcessProperty: "error",
    }).pipe(Effect.option)
    if (body._tag === "None")
      return badRequest(
        context.request,
        context.options,
        "An accounts change names its action and the account or kind it acts on.",
      )
    if (
      body.value.action === "choose_for_space" &&
      !(yield* reachesPluginSpace(context, body.value.space))
    )
      return forbidden(
        context.request,
        context.options,
        "This connection cannot access that Space.",
      )
    const plugin = yield* pluginForChange({
      personId: auth.personId,
      pluginId,
      space:
        body.value.action === "choose_for_space" ? body.value.space : undefined,
    })
    if (plugin === undefined)
      return badRequest(
        context.request,
        context.options,
        `not_installed: You have not installed the plugin ${pluginId}.`,
      )
    const before = yield* modelAccountVersions(auth.personId)
    const changed = yield* changePluginAccounts({
      personId: auth.personId,
      plugin,
      change: body.value,
      returnBaseUrl: requestOrigin(context.url),
    }).pipe(
      Effect.map(({ signIn, accountId }) => ({
        refused: null,
        signIn,
        accountId,
      })),
      Effect.catchIf(
        (error) => error instanceof PluginAccountRefused,
        (refused) => Effect.succeed({ refused, signIn: null, accountId: null }),
      ),
    )
    if (changed.refused !== null) return refusedChange(context, changed.refused)
    yield* modelAccountsChanged({
      personId: auth.personId,
      before,
      reason: `plugin_account:${pluginId}`,
    })
    yield* restartChangedManagedApps({ personId: auth.personId, pluginId })
    return ok(
      context.request,
      context.options,
      yield* Schema.decodeUnknownEffect(UserPluginAccountsChangeResultSchema)({
        pluginId,
        accounts: yield* pluginAccountsView({
          personId: auth.personId,
          plugin,
        }),
        signIn: changed.signIn,
        accountId: changed.accountId,
      }),
    )
  })
}

function finishPluginSetup(
  context: GatewayRouteContext,
  personId: string,
  pluginId: string,
): GatewayRouteResult {
  return Effect.gen(function* () {
    const finished = yield* completePluginSetup({
      personId,
      pluginId,
      query: Object.fromEntries(context.url.searchParams),
    }).pipe(
      Effect.map((result) => ({ refused: null, result })),
      Effect.catchIf(
        (error) => error instanceof PluginSetupRefused,
        (refused) => Effect.succeed({ refused, result: null }),
      ),
    )
    if (finished.refused !== null)
      return oauthCallbackResponse({
        tone: "error",
        title: "Setup did not finish",
        description: "Return to Outer and press Set up to try again.",
        detail: finished.refused.message,
        status: 400,
      })
    if (!finished.result.ready)
      return oauthCallbackResponse({
        tone: "error",
        title: "Setup did not finish",
        description: `${finished.result.displayName} is not set up yet. Return to Outer and press Set up to try again.`,
      })
    return oauthCallbackResponse({
      tone: "success",
      title: `${finished.result.displayName} is set up`,
      description: "You can close this window and return to Outer.",
    })
  })
}

const pluginIdOf = (input: GatewayRouteInput) =>
  routeParameter(input, "pluginId")

export const userPluginOperations = {
  "users.me.plugins.list": listUserPlugins,
  "users.me.plugins.space.get": (input) =>
    readSpacePlugins(input, routeParameter(input, "spaceSlug")),
  "users.me.plugins.settings.update": (input) =>
    updateUserPluginSettings(input, pluginIdOf(input)),
  "users.me.plugins.setup.start": (input) =>
    startUserPluginSetup(input, pluginIdOf(input)),
  "users.me.plugins.accounts.change": (input) =>
    changeUserPluginAccounts(input, pluginIdOf(input)),
  "users.me.plugins.pair": (input) => pairUserPlugin(input, pluginIdOf(input)),
  "apps.plugins.list": listUserPlugins,
  "apps.plugins.space.get": (input) =>
    readSpacePlugins(input, routeParameter(input, "spaceSlug")),
  "apps.plugins.settings": (input) =>
    updateUserPluginSettings(input, pluginIdOf(input)),
  "apps.plugins.setup": (input) =>
    startUserPluginSetup(input, pluginIdOf(input)),
  "apps.plugins.pair": (input) => pairUserPlugin(input, pluginIdOf(input)),
  "apps.plugins.accounts.change": (input) =>
    changeUserPluginAccounts(input, pluginIdOf(input)),
} satisfies GatewayOperationHandlers

export const userPluginNonApiRoutes = {
  "pluginSetup.callback": (input) =>
    finishPluginSetup(
      input,
      routeParameter(input, "personId"),
      pluginIdOf(input),
    ),
} satisfies GatewayNonApiHandlers
