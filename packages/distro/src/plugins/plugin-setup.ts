import { personRef } from "@outer/gate/contracts/context-identity"
import { SecretNameSchema } from "@outer/gate/contracts/account-settings"
import type {
  UserPluginSetup,
  UserPluginSetupStartResult,
} from "@outer/gate/contracts/user-plugins"
import {
  Data,
  Effect,
  Option,
  Predicate,
  Redacted,
  Schedule,
  Schema,
} from "effect"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import { SpaceSecrets } from "#outer/credentials/space-secrets"
import { accountSpaceOf } from "#outer/plugins/account-space"
import { pluginAccountRows } from "#outer/plugins/plugin-accounts"
import { pluginSetupOf } from "#outer/plugins/plugin-set-up-by"
import {
  type LoadedPlugin,
  LoadedPlugins,
} from "#outer/plugins/loaded-plugins-service"
import {
  loadedPluginsForUser,
  sourceFromLoadedPlugin,
} from "#outer/plugins/plugin-sources"
import {
  PluginArtifactHost,
  stablePluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { buildArtifactServiceContext } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { pluginSpaceSettingsFor } from "#outer/runtime/services/plugin-runtime/user-service-runtime"
import { prepareMcpServers } from "#outer/apps/services/mcp-runtime-preparation"
import * as Crypto from "@outer/utils/crypto"

export class PluginSetupRefused extends Data.TaggedError("PluginSetupRefused")<{
  readonly code:
    | "not_installed"
    | "no_setup"
    | "setup_failed"
    | "not_started"
    | "unavailable"
  readonly message: string
}> {}

const CheckResultSchema = Schema.Struct({ ready: Schema.Boolean })
const StartResultSchema = Schema.Union([
  Schema.Struct({ open: Schema.String }),
  Schema.Struct({ done: Schema.Literal(true) }),
])
const PendingSetupSchema = Schema.fromJsonString(
  Schema.Struct({ state: Schema.String }),
)

const refuse = (code: PluginSetupRefused["code"], message: string) =>
  Effect.fail(new PluginSetupRefused({ code, message }))

function pluginSetupCallbackPath(input: {
  readonly personId: string
  readonly pluginId: string
}) {
  return `/gateway/v1/plugin-setup/callback/${encodeURIComponent(input.personId)}/${encodeURIComponent(input.pluginId)}`
}

const pendingSecretName = (pluginId: string) =>
  Schema.decodeUnknownSync(SecretNameSchema)(
    `plugin-setup.${pluginId.replaceAll(/[^A-Za-z0-9._-]/gu, "-")}`,
  )

const setupView = (
  plugin: LoadedPlugin,
  ready: boolean,
): Option.Option<UserPluginSetup> =>
  Option.map(pluginSetupOf(plugin), (setup) => ({
    label: setup.label,
    description: setup.description ?? null,
    state: ready ? "ready" : "needed",
    spaceFields: setup.spaceFields ?? [],
    spaceAvatar: setup.spaceAvatar === true,
    auto: setup.auto !== false,
    account: setup.account ?? null,
    ...(setup.steps === undefined ? {} : { steps: setup.steps }),
  }))

const spacesOfPlugin = (personId: string, plugin: LoadedPlugin) =>
  Effect.gen(function* () {
    const everywhere =
      (yield* loadedPluginsForUser(personId, { scope: null })).plugins.find(
        (candidate) => candidate.pluginId === plugin.pluginId,
      ) ?? plugin
    return yield* pluginSpaceSettingsFor({
      personId,
      source: sourceFromLoadedPlugin(everywhere, {
        person: personId,
        scope: null,
      }),
    })
  })

const remoteSetupServers = (plugin: LoadedPlugin) =>
  (plugin.artifact.contributions.contributes.remoteMcpServers ?? []).filter(
    (server) => server.auth === undefined && server.oauthClient === undefined,
  )

const remoteSetup = (
  personId: string,
  plugin: LoadedPlugin,
  requested?: string,
) =>
  Effect.gen(function* () {
    const servers = remoteSetupServers(plugin)
    if (servers.length === 0) return null
    const spaces = (yield* spacesOfPlugin(personId, plugin)).filter(
      (space) =>
        requested === undefined ||
        space.spaceSlug === requested ||
        space.spaceId === requested,
    )
    if (spaces.length === 0) return null
    const runtime = yield* OuterMcpRuntime
    for (const space of spaces) {
      const statuses = yield* runtime.listStatuses({
        personId,
        spaceId: space.spaceId,
      })
      const server = servers.find(
        (candidate) =>
          !statuses.some(
            (status) =>
              status.serverId === candidate.id && status.state === "ready",
          ),
      )
      if (server) {
        const setup: UserPluginSetup = {
          label: `Connect ${server.name} to ${space.spaceName || space.spaceSlug}`,
          description:
            "Sign in to let agents in this Space use the connected MCP server.",
          state: "needed",
          spaceFields: [],
          auto: false,
          spaceAvatar: false,
          account: null,
        }
        return { setup, space, server }
      }
    }
    return null
  })

const startRemoteSetup = (input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly space?: string
  readonly redirectBaseUrl: string
}) =>
  Effect.gen(function* () {
    const pending = yield* remoteSetup(
      input.personId,
      input.plugin,
      input.space,
    )
    if (!pending)
      return yield* refuse(
        "no_setup",
        "No enabled Space needs to connect this server.",
      )
    const { space, server, setup } = pending
    const prepared = yield* prepareMcpServers(space.spaceSlug, {
      spaceId: space.spaceId,
      mcpOAuthRedirectBaseUrl: input.redirectBaseUrl,
    })
    if (
      !prepared.servers.some(
        (entry) =>
          entry.serverId === server.id &&
          entry.ownerPluginId === input.plugin.pluginId &&
          entry.url === server.url,
      )
    )
      return yield* refuse(
        "unavailable",
        "This Space does not have that plugin server enabled.",
      )
    const runtime = yield* OuterMcpRuntime
    const status = yield* runtime
      .listStatuses({ personId: input.personId, spaceId: space.spaceId })
      .pipe(
        Effect.map((statuses) =>
          statuses.find((entry) => entry.serverId === server.id),
        ),
        Effect.repeat({
          while: (entry) => entry?.state === "connecting" && !entry.authUrl,
          times: 40,
          schedule: Schedule.spaced("250 millis"),
        }),
      )
    const current = status ?? prepared.statusesByServerId.get(server.id)
    if (!current?.authUrl && current?.state !== "ready")
      return yield* refuse(
        "setup_failed",
        `Could not connect to ${server.name}. Try again.`,
      )
    return {
      pluginId: input.plugin.pluginId,
      setup:
        current.state === "ready"
          ? { ...setup, state: "ready" as const }
          : setup,
      open: current.authUrl ?? null,
    } satisfies UserPluginSetupStartResult
  })

const remoteMcpSignIn = (input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly space: string
  readonly redirectBaseUrl: string
}) =>
  Effect.gen(function* () {
    const space = (yield* spacesOfPlugin(input.personId, input.plugin)).find(
      (candidate) =>
        candidate.spaceId === input.space ||
        candidate.spaceSlug === input.space,
    )
    if (space === undefined) return undefined
    const servers = (
      input.plugin.artifact.contributions.contributes.remoteMcpServers ?? []
    ).filter((server) => {
      const clientId =
        server.oauthClient === undefined
          ? undefined
          : space.settings[server.oauthClient.clientIdSetting]
      return Predicate.isString(clientId) && clientId.trim().length > 0
    })
    if (servers.length === 0) return undefined
    const prepared = yield* prepareMcpServers(space.spaceSlug, {
      spaceId: space.spaceId,
      mcpOAuthRedirectBaseUrl: input.redirectBaseUrl,
    })
    return servers
      .map((server) => prepared.statusesByServerId.get(server.id)?.authUrl)
      .find((authUrl) => authUrl !== undefined && authUrl.length > 0)
  }).pipe(Effect.orElseSucceed(() => undefined))

const runStep = (input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly step: "check" | "start" | "complete"
  readonly setupInput?:
    | {
        readonly redirectUri: string
        readonly state: string
        readonly space?: string
      }
    | { readonly query: Readonly<Record<string, string>> }
}) =>
  Effect.gen(function* () {
    const host = yield* PluginArtifactHost
    if (host.runSetup === undefined)
      return yield* refuse(
        "unavailable",
        "This gateway does not run plugin setup.",
      )
    const source = sourceFromLoadedPlugin(input.plugin, {
      person: input.personId,
      scope: null,
    })
    const response = yield* host.runSetup({
      source,
      scopeKey: stablePluginArtifactScopeKey({
        scope: "owner",
        ownerPrincipal: personRef(input.personId),
      }),
      step: input.step,
      ...(input.setupInput === undefined
        ? {}
        : { setupInput: input.setupInput }),
      context: {
        ...(yield* buildArtifactServiceContext({
          source,
          personId: input.personId,
        })),
        spaces: yield* spacesOfPlugin(input.personId, input.plugin),
      },
    })
    if (!response.ok)
      return yield* refuse(
        "setup_failed",
        `${input.plugin.artifact.manifest.displayName} could not ${input.step === "check" ? "check its setup" : "finish setting up"}: ${response.error.message}`,
      )
    return response.result
  })

const isReady = (personId: string, plugin: LoadedPlugin) =>
  Effect.gen(function* () {
    const account = Option.flatMapNullishOr(
      pluginSetupOf(plugin),
      (setup) => setup.account,
    )
    if (Option.isSome(account))
      return (yield* pluginAccountRows(personId, plugin.pluginId)).length > 0
    const checked = yield* runStep({ personId, plugin, step: "check" }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(CheckResultSchema)),
    )
    return checked.ready
  })

export function withFreshAccountPins(
  personId: string,
  plugins: ReadonlyArray<LoadedPlugin>,
) {
  return Effect.gen(function* () {
    const account = (yield* (yield* LoadedPlugins).accountPinsFor({
      person: personId,
    })).filter((entry): entry is LoadedPlugin => "artifact" in entry)
    const named = new Set(account.map((plugin) => plugin.pluginId))
    return [
      ...account,
      ...plugins.filter(
        (plugin) =>
          !named.has(plugin.pluginId) &&
          !plugin.places.every((place) => place.account),
      ),
    ]
  })
}

export function installedPluginsOf(personId: string) {
  return loadedPluginsForUser(personId, { scope: null }).pipe(
    Effect.flatMap(({ plugins }) => withFreshAccountPins(personId, plugins)),
  )
}

const installedPlugin = (
  personId: string,
  pluginId: string,
  step: "start" | "complete",
) =>
  Effect.gen(function* () {
    const plugin = (yield* installedPluginsOf(personId)).find(
      (candidate) => candidate.pluginId === pluginId,
    )
    if (plugin === undefined)
      return yield* refuse(
        "not_installed",
        `You have not installed the plugin ${pluginId}.`,
      )
    if (
      Option.isNone(pluginSetupOf(plugin)) &&
      (step === "complete" || remoteSetupServers(plugin).length === 0)
    )
      return yield* refuse(
        "no_setup",
        `${plugin.artifact.manifest.displayName} has nothing to set up.`,
      )
    return plugin
  })

const accountSpaceId = (personId: string) =>
  Effect.gen(function* () {
    const account = yield* accountSpaceOf(personRef(personId))
    if (account === null)
      return yield* refuse("unavailable", "You have no account Space yet.")
    return account.id
  })

export function pluginSetupFor(personId: string, plugin: LoadedPlugin) {
  if (Option.isNone(pluginSetupOf(plugin)))
    return remoteSetup(personId, plugin).pipe(
      Effect.map((pending) => pending?.setup ?? null),
    )
  return isReady(personId, plugin).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("A plugin's setup could not be checked.", {
        pluginId: plugin.pluginId,
        cause: cause.message,
      }).pipe(Effect.as(false)),
    ),
    Effect.map((ready) => Option.getOrNull(setupView(plugin, ready))),
  )
}

export function startPluginSetup(input: {
  readonly personId: string
  readonly pluginId: string
  readonly redirectBaseUrl: string
  readonly space?: string
  readonly signIn?: boolean
}) {
  return Effect.gen(function* () {
    const plugin = yield* installedPlugin(
      input.personId,
      input.pluginId,
      "start",
    )
    if (Option.isNone(pluginSetupOf(plugin)))
      return yield* startRemoteSetup({ ...input, plugin })
    const signIn =
      input.space === undefined
        ? undefined
        : yield* remoteMcpSignIn({
            personId: input.personId,
            plugin,
            space: input.space,
            redirectBaseUrl: input.redirectBaseUrl,
          })
    if (
      signIn !== undefined ||
      input.signIn === true ||
      Option.isSome(
        Option.flatMapNullishOr(
          pluginSetupOf(plugin),
          (setup) => setup.account,
        ),
      )
    )
      return {
        pluginId: input.pluginId,
        setup: Option.getOrThrow(
          setupView(
            plugin,
            signIn === undefined && (yield* isReady(input.personId, plugin)),
          ),
        ),
        open: signIn ?? null,
      } satisfies UserPluginSetupStartResult
    const spaceId = yield* accountSpaceId(input.personId)
    const state = yield* (yield* Crypto.Crypto).randomUUIDv4
    const secrets = yield* SpaceSecrets
    yield* secrets.hold({
      spaceId,
      name: pendingSecretName(input.pluginId),
      value: Redacted.make(JSON.stringify({ state })),
    })
    const started = yield* runStep({
      personId: input.personId,
      plugin,
      step: "start",
      setupInput: {
        redirectUri: new URL(
          pluginSetupCallbackPath(input),
          input.redirectBaseUrl,
        ).toString(),
        state,
        ...(input.space === undefined ? {} : { space: input.space }),
      },
    }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(StartResultSchema)))
    const open = "open" in started ? started.open : null
    if (open === null)
      yield* secrets.release({
        spaceId,
        name: pendingSecretName(input.pluginId),
      })
    const ready = open === null && (yield* isReady(input.personId, plugin))
    return {
      pluginId: input.pluginId,
      setup: Option.getOrThrow(setupView(plugin, ready)),
      open,
    } satisfies UserPluginSetupStartResult
  })
}

export function completePluginSetup(input: {
  readonly personId: string
  readonly pluginId: string
  readonly query: Record<string, string>
}) {
  return Effect.gen(function* () {
    const plugin = yield* installedPlugin(
      input.personId,
      input.pluginId,
      "complete",
    )
    const spaceId = yield* accountSpaceId(input.personId)
    const secrets = yield* SpaceSecrets
    const name = pendingSecretName(input.pluginId)
    const pending = yield* secrets
      .use({
        spaceId,
        name,
        use: (secret) =>
          Schema.decodeUnknownEffect(PendingSetupSchema)(
            Redacted.value(secret),
          ),
      })
      .pipe(Effect.option)
    if (Option.isNone(pending) || pending.value.state !== input.query.state)
      return yield* refuse(
        "not_started",
        "This sign-in does not match a setup you started. Start setup again from Outer.",
      )
    yield* secrets.release({ spaceId, name })
    const completed = yield* runStep({
      personId: input.personId,
      plugin,
      step: "complete",
      setupInput: { query: input.query },
    }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(CheckResultSchema)))
    return {
      displayName: plugin.artifact.manifest.displayName,
      ready: completed.ready,
    }
  })
}
