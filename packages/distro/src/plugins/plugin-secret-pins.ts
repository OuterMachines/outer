import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  personIsGatewayAdmin,
  pluginIsInstalled,
} from "#outer/plugins/plugin-install-list"
import { isSecretRef } from "@outer/gate/contracts/account-settings"
import {
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import type { SpacePluginPin } from "@outer/gate/contracts/space-rules"
import { Effect, Option, Schema } from "effect"
import {
  boundPluginStore,
  loadedPluginCopies,
} from "#outer/plugins/loaded-plugins-service"
import {
  decodeSettingsForm,
  pinSecretRefusals,
  secretSettingKeys,
  sensitiveKeys,
} from "#outer/plugins/plugin-secret-settings"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { manifestAddressOf } from "#outer/folders/space-folder-files"

const decodeContributedSettings = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      contributes: Schema.Struct({ settings: Schema.optional(Schema.Unknown) }),
    }),
  ),
)

function pinnedSecretKeys(pin: SpacePluginPin) {
  return Effect.gen(function* () {
    const edited = pin.edited
    if (edited === undefined) {
      const listed = (yield* boundPluginStore).listed(pin.id)
      return listed === undefined
        ? new Set<string>()
        : sensitiveKeys(
            decodeSettingsForm(listed.contributions.contributes.settings),
          )
    }
    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
      edited.folder,
    )
    const owner = yield* repository.ownerForFolder(folderId)
    const folder = yield* repository.get(owner, folderId)
    const version = yield* repository.getVersion(
      owner,
      yield* Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)(
        edited.version,
      ),
    )
    if (version.ref.folderId !== folderId)
      return yield* Effect.fail(
        new Error(
          `Version ${edited.version} does not belong to the plugin Folder ${edited.folder}.`,
        ),
      )
    const address = manifestAddressOf(version)
    if (Option.isSome(address))
      yield* runtime.ensureManifestContent({
        spaceId: folder.spaceId,
        folderId,
        manifestAddress: address.value,
        preferPairId: null,
      })
    const file = yield* runtime.spaceFolderFile({
      version,
      path: "contributions.json",
    })
    if (file === null) return new Set<string>()
    return sensitiveKeys(
      decodeSettingsForm(
        (yield* decodeContributedSettings(file.content)).contributes.settings,
      ),
    )
  })
}

function literalOptions(pin: SpacePluginPin) {
  return Object.values(pin.options ?? {}).some(
    (value) => value !== null && !isSecretRef(value),
  )
}

export function pinSecretDiagnostics(pins: ReadonlyArray<SpacePluginPin>) {
  return Effect.gen(function* () {
    if (!pins.some((pin) => pin.options !== undefined)) return []
    const loaded = yield* loadedPluginCopies
    const keys = new Map<SpacePluginPin, ReadonlySet<string>>()
    const unread: Array<string> = []
    for (const pin of pins) {
      if (!literalOptions(pin)) continue
      const artifact = loaded.find(
        (plugin) =>
          plugin.pluginId === pin.id &&
          (pin.edited === undefined || plugin.checksum === pin.edited.checksum),
      )?.artifact
      if (artifact !== undefined) {
        keys.set(pin, secretSettingKeys(artifact))
        continue
      }
      const read = yield* pinnedSecretKeys(pin).pipe(Effect.result)
      if (read._tag === "Success") keys.set(pin, read.success)
      else {
        yield* Effect.logWarning(
          "The build of a plugin could not be read to check which of its settings are secret.",
          { pluginId: pin.id, cause: read.failure },
        )
        unread.push(
          `The build of ${pin.id} could not be read here to check which of its settings are secret, so its settings cannot be written in space.json until it can.`,
        )
      }
    }
    return [
      ...pinSecretRefusals({
        pins,
        secretKeysOf: (pin) => keys.get(pin) ?? new Set<string>(),
      }),
      ...unread,
    ].map((message) => ({
      severity: "error" as const,
      code: "plugin_settings.secret_in_file",
      message,
      path: "plugins",
    }))
  })
}

export function pinInstallDiagnostics(input: {
  readonly before: ReadonlyArray<SpacePluginPin>
  readonly after: ReadonlyArray<SpacePluginPin>
  readonly personId: string | null
}) {
  return Effect.gen(function* () {
    const added = input.after.filter(
      (line) =>
        line.edited === undefined &&
        !input.before.some((held) => held.id === line.id),
    )
    if (added.length === 0) return []
    const database = yield* SqliteGatewayDatabase
    if (
      input.personId !== null &&
      (yield* personIsGatewayAdmin(database, input.personId))
    )
      return []
    const store = yield* boundPluginStore
    const installs = yield* store.installs
    return added.flatMap((line) => {
      const listed = store.listed(line.id)
      return pluginIsInstalled(listed, installs.get(line.id))
        ? []
        : [
            {
              severity: "error" as const,
              code: "plugin_settings.not_installed",
              message: `${listed?.pluginJson.displayName ?? line.id} is not installed on this Outer yet; an admin installs it first.`,
              path: "plugins",
            },
          ]
    })
  }).pipe(Effect.orElseSucceed(() => []))
}
