import type { AccountPluginSetting } from "@outer/gate/contracts/plugin-folders"
import { isSecretRef } from "@outer/gate/contracts/account-settings"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { outerRuntimeProviderStorageKv } from "#outer/database/runtime-service-local-schema"
import {
  purgePluginAccounts,
  removeKeychainTokens,
} from "#outer/plugins/plugin-accounts"
import { isOwnedPluginSettingSecret } from "#outer/plugins/plugin-secret-settings"
import {
  outerRuntimeRoots,
  pluginStoragePaths,
} from "#outer/runtime/services/plugin-runtime/runtime-paths"
import {
  accountSettingsForPerson,
  updateAccountSettings,
} from "#outer/users/account-settings"

export function changePersonPluginSetting(input: {
  readonly personId: string
  readonly pluginId: string
  readonly change: (setting: AccountPluginSetting) => AccountPluginSetting
}) {
  return updateAccountSettings({
    personId: input.personId,
    change: (settings) => ({
      ...settings,
      plugins: {
        ...settings.plugins,
        [input.pluginId]: input.change(
          settings.plugins?.[input.pluginId] ?? {},
        ),
      },
    }),
  })
}

export function forgetPersonPluginChoices(input: {
  readonly personId: string
  readonly pluginId: string
}) {
  return updateAccountSettings({
    personId: input.personId,
    change: (held) => {
      const setting = held.plugins?.[input.pluginId]
      if (setting === undefined) return held
      const { [input.pluginId]: _forgotten, ...plugins } = held.plugins ?? {}
      return {
        ...held,
        plugins:
          setting.options === undefined
            ? plugins
            : { ...plugins, [input.pluginId]: { options: setting.options } },
      }
    },
  })
}

export function purgePersonPluginSettings(input: {
  readonly personId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const settings = yield* accountSettingsForPerson(input.personId)
    const options = settings?.plugins?.[input.pluginId]?.options ?? {}
    yield* removeKeychainTokens({
      personId: input.personId,
      names: Object.values(options).flatMap((value) =>
        isSecretRef(value) &&
        isOwnedPluginSettingSecret(input.pluginId, value.secret)
          ? [value.secret]
          : [],
      ),
    })
    yield* updateAccountSettings({
      personId: input.personId,
      change: (held) => {
        if (held.plugins?.[input.pluginId] === undefined) return held
        const { [input.pluginId]: _removed, ...plugins } = held.plugins
        return { ...held, plugins }
      },
    })
  })
}

export function purgePersonPluginData(input: {
  readonly personId: string
  readonly pluginId: string
  readonly before: string
}) {
  return Effect.gen(function* () {
    yield* purgePluginAccounts(input)
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(outerRuntimeProviderStorageKv)
      .where(
        and(
          eq(outerRuntimeProviderStorageKv.personId, input.personId),
          eq(outerRuntimeProviderStorageKv.pluginId, input.pluginId),
        ),
      )
      .run()
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const storage = yield* pluginStoragePaths({
      path,
      dataRoot: outerRuntimeRoots(path).dataRoot,
      personId: input.personId,
      pluginId: input.pluginId,
    })
    yield* fileSystem
      .remove(storage.userDataDir, { recursive: true, force: true })
      .pipe(Effect.ignore)
  })
}
