import { personRef } from "@outer/gate/contracts/context-identity"
import type {
  GatewayJsonObject,
  GatewayRecord,
} from "@outer/gate/contracts/common"
import { Data, Effect, Option, Path, Predicate, Schema } from "effect"
import { accountSpaceOf } from "#outer/plugins/account-space"
import {
  type LoadedPlugin,
  LoadedPlugins,
} from "#outer/plugins/loaded-plugins-service"
import { changePersonPluginSetting } from "#outer/plugins/person-plugin-settings"
import { sourceFromLoadedPlugin } from "#outer/plugins/plugin-sources"
import {
  PluginArtifactHost,
  stablePluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { buildArtifactServiceContext } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { OuterChannelRepository } from "#outer/runtime/channel-repository"
import {
  outerRuntimeRoots,
  pluginStoragePaths,
} from "#outer/runtime/services/plugin-runtime/runtime-paths"

export class PluginAccountLinkRefused extends Data.TaggedError(
  "PluginAccountLinkRefused",
)<{
  readonly code:
    | "not_pinned"
    | "nothing_to_link"
    | "action_failed"
    | "nothing_linked"
    | "not_the_link_action"
  readonly message: string
}> {}

const UserActionResultSchema = Schema.Struct({
  userSettingsUpdated: Schema.Boolean,
  userSettings: Schema.NullOr(Schema.Record(Schema.String, Schema.Json)),
})

function refuse(code: PluginAccountLinkRefused["code"], message: string) {
  return Effect.fail(new PluginAccountLinkRefused({ code, message }))
}

function linkedSourceOf(plugin: LoadedPlugin) {
  return Option.flatMap(
    Option.fromNullishOr(
      plugin.artifact.contributions.contributes.triggerSurface?.contribution.sources.find(
        (source) =>
          source.actor?.linkedSetting !== undefined &&
          source.actor.linkAction !== undefined,
      ),
    ),
    (source) =>
      source.actor?.linkedSetting === undefined ||
      source.actor.linkAction === undefined
        ? Option.none()
        : Option.some({
            channel: source.bundle,
            setting: source.actor.linkedSetting,
            action: source.actor.linkAction,
          }),
  )
}

export function pluginLinkAction(plugin: LoadedPlugin) {
  return Option.getOrNull(
    Option.map(linkedSourceOf(plugin), (source) => source.action),
  )
}

const LinkedIdsSchema = Schema.Array(Schema.Unknown)

function linkedIdsIn(settings: GatewayRecord | null, setting: string) {
  return Option.match(
    Schema.decodeUnknownOption(LinkedIdsSchema)(settings?.[setting]),
    {
      onNone: (): ReadonlyArray<string> => [],
      onSome: (listed) => listed.filter(Predicate.isString),
    },
  )
}

export function linkPluginAccount(input: {
  readonly personId: string
  readonly pluginId: string
  readonly actionId: string
  readonly actionInput: GatewayJsonObject
}) {
  return Effect.gen(function* () {
    const owner = personRef(input.personId)
    const account = yield* accountSpaceOf(owner)
    const loaded = yield* LoadedPlugins
    const pinned = (yield* loaded.accountPinsFor({
      person: owner.contextIdentityId,
    })).find(
      (pin): pin is LoadedPlugin =>
        "artifact" in pin && pin.pluginId === input.pluginId,
    )
    if (account === null || pinned === undefined)
      return yield* refuse(
        "not_pinned",
        `Your account does not pin the plugin ${input.pluginId}, so it has no settings of yours to link an account in.`,
      )
    const linkedSource = linkedSourceOf(pinned)
    if (Option.isNone(linkedSource))
      return yield* refuse(
        "nothing_to_link",
        `The plugin ${input.pluginId} offers no source whose senders a person links as theirs.`,
      )
    if (input.actionId !== linkedSource.value.action)
      return yield* refuse(
        "not_the_link_action",
        `Pairing runs only the plugin's ${linkedSource.value.action} action, which links an account as your own; ${input.actionId} is not it.`,
      )
    const source = sourceFromLoadedPlugin(pinned, {
      person: owner.contextIdentityId,
      scope: null,
    })
    const host = yield* PluginArtifactHost
    if (host.runUserAction === undefined)
      return yield* refuse(
        "action_failed",
        "This gateway does not run plugin user actions.",
      )
    const runUserAction = host.runUserAction
    const context = yield* buildArtifactServiceContext({
      source,
      personId: input.personId,
    })
    const runWith = (storageContext: GatewayRecord) =>
      runUserAction({
        source,
        scopeKey: stablePluginArtifactScopeKey({
          scope: "owner",
          ownerPrincipal: owner,
        }),
        actionId: input.actionId,
        actionInput: input.actionInput,
        context: storageContext,
      })
    let response = yield* runWith(context)
    const issuers = response.ok
      ? []
      : (yield* (yield* OuterChannelRepository).listChannelsWithId({
          channelId: linkedSource.value.channel,
        })).filter((channel) => channel.personId !== input.personId)
    const path = yield* Path.Path
    for (const issuer of issuers) {
      if (response.ok) break
      const storage = yield* pluginStoragePaths({
        path,
        dataRoot: outerRuntimeRoots(path).dataRoot,
        personId: issuer.personId,
        pluginId: input.pluginId,
      })
      response = yield* runWith({ ...context, storage })
    }
    if (!response.ok)
      return yield* refuse(
        "action_failed",
        `The plugin's ${input.actionId} action refused: ${response.error.message}`,
      )
    const result = yield* Schema.decodeUnknownEffect(UserActionResultSchema)(
      response.result,
    )
    const before = linkedIdsIn(source.userSettings, linkedSource.value.setting)
    const after = linkedIdsIn(result.userSettings, linkedSource.value.setting)
    if (
      !result.userSettingsUpdated ||
      result.userSettings === null ||
      after.every((id) => before.includes(id))
    )
      return yield* refuse(
        "nothing_linked",
        `The plugin's ${input.actionId} action linked no new account.`,
      )
    const options = result.userSettings
    yield* changePersonPluginSetting({
      personId: input.personId,
      pluginId: input.pluginId,
      change: (setting) => ({ ...setting, options }),
    })
    return {
      pluginId: input.pluginId,
      setting: linkedSource.value.setting,
      linked: after,
    }
  })
}
