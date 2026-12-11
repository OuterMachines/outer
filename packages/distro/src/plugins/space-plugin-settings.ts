import type { SpacePlugins } from "@outer/gate/contracts/user-plugins"
import type { PluginAccountsDeclaration } from "@outer/gate/contracts/account-settings"
import { Cause, Effect, Option } from "effect"
import {
  loadedPluginCopies,
  type LoadedPlugin,
} from "#outer/plugins/loaded-plugins-service"
import { borrowedFamilies } from "#outer/plugins/account-families"
import {
  lackedScopes,
  modelLoginsOnly,
  offeredKinds,
  pluginAccountRows,
  pluginAccountsDeclaration,
  spaceOwnership,
  spacePluginAccount,
} from "#outer/plugins/plugin-accounts"
import {
  pluginSettingsFields,
  pluginSettingsFormFor,
  spaceOfViewer,
} from "#outer/plugins/plugin-user-settings"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import { placeKey } from "@outer/gate/contracts/place"
import { computerLabel, placeNameOf } from "@outer/gate/contracts/space-places"

export function loadedPluginOfSpace(input: {
  readonly spaceId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const pin = (yield* (yield* SpaceRulesStore)
      .current(input.spaceId)
      .pipe(Effect.orElseSucceed(() => null)))?.file.plugins.find(
      (candidate) => candidate.id === input.pluginId,
    )
    if (pin === undefined) return Option.none<LoadedPlugin>()
    return Option.fromNullishOr(
      (yield* loadedPluginCopies).find(
        (plugin) =>
          plugin.pluginId === pin.id &&
          plugin.places.some((place) => place.spaceId === input.spaceId),
      ),
    )
  })
}

function spacePlacesOffered(spaceId: string) {
  return Effect.gen(function* () {
    const authority = yield* Effect.serviceOption(TaskPlaceAuthority)
    if (Option.isNone(authority)) return { places: [] }
    const rules = yield* authority.value.space(spaceId)
    const declarations = yield* authority.value.declarations
    const computers = yield* authority.value.computers
    const attached = (rules.places?.attached ?? []).map((attachment) => ({
      placeId: attachment.placeId,
      computerId: attachment.computer.computerId,
    }))
    return {
      places: attached.map((place) => {
        const declaration = declarations.get(
          placeKey(place.placeId, place.computerId),
        )
        const placeName = placeNameOf({ place, places: attached, computers })
        const shown = declaration?.displayName ?? place.placeId
        return {
          placeId: placeName,
          name:
            placeName === place.placeId
              ? shown
              : `${shown} on ${declaration?.hostName ?? computerLabel(place.computerId, computers)}`,
        }
      }),
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A Space's places could not be read for its plugin settings.",
            { spaceId, cause: Cause.pretty(cause) },
          ).pipe(
            Effect.as({
              places: [],
              placesUnread:
                "Outer could not read which places are attached to this Space.",
            }),
          ),
    ),
  )
}

const lendsOnly = (input: {
  readonly plugin: LoadedPlugin
  readonly declaration: PluginAccountsDeclaration
  readonly borrowedHere: ReadonlySet<string>
}) =>
  input.declaration.repositories === undefined &&
  input.declaration.kinds.length > 0 &&
  input.declaration.kinds.every(
    (kind) =>
      kind.commitIdentity !== true &&
      kind.providerId === undefined &&
      input.borrowedHere.has(kind.family),
  ) &&
  !(
    input.plugin.artifact.contributions.contributes.remoteMcpServers ?? []
  ).some((server) => server.auth === "account")

export function spacePluginsView(input: {
  readonly personId: string
  readonly space: string
}) {
  return Effect.gen(function* () {
    const viewed = yield* spaceOfViewer(input.personId, input.space)
    if (Option.isNone(viewed)) return Option.none<SpacePlugins>()
    const space = viewed.value
    const pins =
      (yield* (yield* SpaceRulesStore)
        .current(space.id)
        .pipe(Effect.orElseSucceed(() => null)))?.file.plugins ?? []
    const copies = yield* loadedPluginCopies
    const { owner, shared } = yield* spaceOwnership(space.id)
    const viewerOwns = owner.personId === input.personId
    const borrowedHere = new Set(
      pins.flatMap((pin) =>
        copies
          .filter(
            (copy) =>
              copy.pluginId === pin.id &&
              copy.places.some((place) => place.spaceId === space.id),
          )
          .flatMap((copy) =>
            Option.match(pluginAccountsDeclaration(copy), {
              onNone: () => [],
              onSome: borrowedFamilies,
            }),
          ),
      ),
    )
    const plugins = []
    for (const pin of pins) {
      const plugin = copies.find(
        (copy) =>
          copy.pluginId === pin.id &&
          copy.places.some((place) => place.spaceId === space.id),
      )
      if (plugin === undefined) continue
      const declared = pluginAccountsDeclaration(plugin)
      const fields = pluginSettingsFields(plugin, "space")
      if (Option.isNone(declared) && fields.length === 0) continue
      if (
        fields.length === 0 &&
        Option.isSome(declared) &&
        lendsOnly({ plugin, declaration: declared.value, borrowedHere })
      )
        continue
      const name = plugin.artifact.manifest.displayName
      const resolved = yield* spacePluginAccount({
        spaceId: space.id,
        pluginId: plugin.pluginId,
        name,
      })
      const choices =
        viewerOwns && owner.personId !== null
          ? yield* pluginAccountRows(owner.personId, plugin.pluginId)
          : []
      const lacking =
        Option.isNone(declared) || resolved.account === null
          ? []
          : lackedScopes({
              declaration: declared.value,
              row: resolved.account,
            })
      const allowKind =
        lacking.length === 0 || Option.isNone(declared)
          ? undefined
          : (yield* offeredKinds({ plugin, declaration: declared.value })).find(
              (entry) =>
                entry.kind.family === resolved.account?.family &&
                (entry.kind.type === "oauth" ||
                  entry.kind.type === "device_code"),
            )
      plugins.push({
        pluginId: plugin.pluginId,
        displayName: name,
        description: plugin.artifact.manifest.description ?? null,
        settingsForm:
          fields.length === 0
            ? null
            : Option.getOrNull(pluginSettingsFormFor(plugin, "space")),
        settings: pin.options ?? null,
        account:
          Option.isNone(declared) || modelLoginsOnly(declared.value)
            ? null
            : {
                allow:
                  allowKind === undefined || resolved.account === null
                    ? null
                    : {
                        label: `Allow ${name} for ${resolved.account.identity}`,
                        kindId: allowKind.kind.id,
                        accountId: viewerOwns
                          ? resolved.account.accountId
                          : null,
                        scopes: lacking,
                      },
                login: resolved.login,
                using:
                  resolved.account === null
                    ? null
                    : {
                        accountId: viewerOwns
                          ? resolved.account.accountId
                          : null,
                        identity: resolved.account.identity,
                        label: resolved.account.label,
                      },
                reason: resolved.reason,
                choices: choices.map((row) => ({
                  accountId: row.accountId,
                  identity: row.identity,
                  label: row.label,
                  default: row.isDefault === 1,
                })),
              },
      })
    }
    return Option.some<SpacePlugins>({
      space: space.slug,
      owner: owner.name,
      canChange: viewerOwns,
      shared,
      plugins,
      ...(yield* spacePlacesOffered(space.id)),
    })
  })
}
