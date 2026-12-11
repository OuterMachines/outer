import { recordPluginInstall } from "#outer/plugins/plugin-install-list"
import { boundPluginStore } from "#outer/plugins/loaded-plugins-service"
import {
  managedLocalFolderDenial,
  managedPluginDenial,
} from "@outer/gate/contracts/managed-policy"
import { readSourcePluginManifest } from "@outer/authoring/source-plugin"
import { personRef } from "@outer/gate/contracts/context-identity"
import type {
  PluginFolderCommand,
  PluginFolderSetting,
  PluginFoldersSnapshot,
} from "@outer/gate/contracts/plugin-folders"
import { Data, Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { accountSpaceOf } from "#outer/plugins/account-space"
import {
  changeSpacePins,
  readPluginFolder,
} from "#outer/plugins/plugin-folders"
import {
  managedPluginFacts,
  productPluginRole,
} from "#outer/plugins/product-plugin-role"
import { ProductPluginLifecycleService } from "#outer/plugins/product-plugins"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { PluginArtifactManifestSchema } from "#outer/plugins/artifact-schemas"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  accountSettingsForPerson,
  updateAccountSettings,
} from "#outer/users/account-settings"
import { registerPluginUserPlaces } from "#outer/runtime/services/plugin-runtime/user-service-runtime"
import { recordKnownSpacePlaces } from "#outer/execution-host/space-place-records"
import * as Crypto from "@outer/utils/crypto"

export class PluginFolderError extends Data.TaggedError("PluginFolderError")<{
  readonly code:
    | "folder_invalid"
    | "folder_unreadable"
    | "folder_not_added"
    | "plugin_not_in_folder"
    | "plugin_invalid"
    | "space_unavailable"
    | "dependency_missing"
    | "managed_policy"
  readonly message: string
  readonly cause?: unknown
}> {}

function unreadable(cause: unknown) {
  return cause instanceof PluginFolderError
    ? cause
    : new PluginFolderError({
        code: "folder_unreadable",
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      })
}

function localFolders(personId: string) {
  return Effect.gen(function* () {
    const { computerId } = yield* (yield* LocalComputerIdentity).current()
    const settings = yield* accountSettingsForPerson(personId)
    return {
      computerId,
      folders: (settings?.pluginFolders ?? []).filter(
        (folderPath) => folderPath.computerId === computerId,
      ),
    }
  })
}

function containedFolder(root: string, entry: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const canonicalRoot = yield* fs.realPath(root)
    const candidate = path.resolve(canonicalRoot, entry)
    const lexical = path.relative(canonicalRoot, candidate)
    if (
      path.isAbsolute(entry) ||
      lexical === ".." ||
      lexical.startsWith(`..${path.sep}`)
    )
      return yield* Effect.fail(
        new PluginFolderError({
          code: "folder_invalid",
          message: "The plugin must be inside the added folder.",
        }),
      )
    const canonical = yield* fs.realPath(candidate)
    const relative = path.relative(canonicalRoot, canonical)
    if (
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    )
      return yield* Effect.fail(
        new PluginFolderError({
          code: "folder_invalid",
          message: "The plugin folder links outside the added folder.",
        }),
      )
    return canonical
  }).pipe(Effect.mapError(unreadable))
}

function folderEntry(root: string, entry: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const folderPath = yield* containedFolder(root, entry)
    if ((yield* fs.stat(folderPath)).type !== "Directory") return null
    if (yield* fs.exists(path.join(folderPath, "plugin.json"))) {
      const manifest = yield* fs
        .readFileString(path.join(folderPath, "plugin.json"))
        .pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(
              Schema.fromJsonString(PluginArtifactManifestSchema),
            ),
          ),
        )
      return {
        entry,
        name: manifest.displayName,
        description: manifest.description ?? "",
        version: manifest.version ?? null,
        kind: "prepared" as const,
        pluginId: manifest.id,
      }
    }
    const source = yield* readSourcePluginManifest(folderPath)
    return Option.isSome(source)
      ? {
          entry,
          name: source.value.name || path.basename(folderPath),
          description: source.value.description ?? "Local source plugin",
          version: source.value.version,
          kind: "source" as const,
          pluginId: null,
        }
      : null
  })
}

function scanFolder(folderPath: PluginFolderSetting) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const direct = yield* folderEntry(folderPath.path, ".")
    if (direct) return [direct]
    const entries = yield* fs.readDirectory(folderPath.path)
    if (entries.length > 512)
      return yield* Effect.fail(
        new PluginFolderError({
          code: "folder_invalid",
          message:
            "Choose a plugin folder or a folder containing at most 512 entries.",
        }),
      )
    const found = yield* Effect.forEach(
      entries.sort(),
      (entry) => folderEntry(folderPath.path, entry),
      { concurrency: 4 },
    )
    return found.filter((entry) => entry !== null)
  }).pipe(Effect.mapError(unreadable))
}

export function localPluginFoldersSnapshot(personId: string) {
  return Effect.gen(function* () {
    const { folders: folderPaths } = yield* localFolders(personId)
    const installs = yield* (yield* boundPluginStore).installs
    const pinned = new Set(
      [...installs.values()]
        .filter((row) => row.installed)
        .map((row) => row.pluginId),
    )
    return {
      folders: yield* Effect.forEach(
        folderPaths,
        (folderPath) =>
          scanFolder(folderPath).pipe(
            Effect.map((plugins) => ({
              id: folderPath.id,
              path: folderPath.path,
              error: null,
              plugins: plugins.map((plugin) => {
                const pluginId =
                  folderPath.installations?.[plugin.entry] ?? plugin.pluginId
                return {
                  ...plugin,
                  pluginId,
                  installed: pluginId !== null && pinned.has(pluginId),
                }
              }),
            })),
            Effect.catch((cause) =>
              Effect.succeed({
                id: folderPath.id,
                path: folderPath.path,
                error: cause.message,
                plugins: [],
              }),
            ),
          ),
        { concurrency: 4 },
      ),
    } satisfies PluginFoldersSnapshot
  })
}

export function localPluginFolderCommand(
  personId: string,
  command: PluginFolderCommand,
) {
  return Effect.gen(function* () {
    const { computerId, folders: folderPaths } = yield* localFolders(personId)
    if (command.kind === "add") {
      const { policy } =
        yield* (yield* SpaceRulesStore).managedPolicies.forSpaceOwner(
          personRef(personId),
        )
      const denied =
        policy === null ? undefined : managedLocalFolderDenial(policy)
      if (denied !== undefined)
        return yield* new PluginFolderError({
          code: "managed_policy",
          message: denied,
        })
      const fs = yield* FileSystem
      const path = yield* Path
      if (!path.isAbsolute(command.path))
        return yield* Effect.fail(
          new PluginFolderError({
            code: "folder_invalid",
            message: "Enter the folder's full path on this computer.",
          }),
        )
      const root = yield* fs
        .realPath(command.path)
        .pipe(Effect.mapError(unreadable))
      if (
        (yield* fs.stat(root).pipe(Effect.mapError(unreadable))).type !==
        "Directory"
      )
        return yield* Effect.fail(
          new PluginFolderError({
            code: "folder_invalid",
            message: "Choose a directory containing plugins.",
          }),
        )
      if (!folderPaths.some((folderPath) => folderPath.path === root)) {
        const id = yield* (yield* Crypto.Crypto).randomUUIDv4
        const folderPath = { id, computerId, path: root }
        yield* scanFolder(folderPath)
        yield* updateAccountSettings({
          personId,
          change: (settings) => ({
            ...settings,
            pluginFolders: [
              ...(settings.pluginFolders ?? []).filter(
                (entry) =>
                  entry.computerId !== computerId || entry.path !== root,
              ),
              folderPath,
            ],
          }),
        })
      }
      return yield* localPluginFoldersSnapshot(personId)
    }
    const folderPath = folderPaths.find((entry) => entry.id === command.id)
    if (!folderPath)
      return yield* Effect.fail(
        new PluginFolderError({
          code: "folder_not_added",
          message: "This plugin folder is not added on this computer.",
        }),
      )
    if (command.kind === "remove") {
      yield* updateAccountSettings({
        personId,
        change: (settings) => ({
          ...settings,
          pluginFolders: settings.pluginFolders?.filter(
            (entry) =>
              entry.id !== folderPath.id || entry.computerId !== computerId,
          ),
        }),
      })
      return yield* localPluginFoldersSnapshot(personId)
    }
    const { policy } =
      yield* (yield* SpaceRulesStore).managedPolicies.forSpaceOwner(
        personRef(personId),
      )
    const folderDenied =
      policy === null ? undefined : managedLocalFolderDenial(policy)
    if (folderDenied !== undefined)
      return yield* new PluginFolderError({
        code: "managed_policy",
        message: folderDenied,
      })
    const available = yield* scanFolder(folderPath)
    if (!available.some((entry) => entry.entry === command.entry))
      return yield* Effect.fail(
        new PluginFolderError({
          code: "plugin_not_in_folder",
          message:
            "This plugin is no longer in the added folder. Refresh and select it again.",
        }),
      )
    const root = yield* containedFolder(folderPath.path, command.entry)
    const artifact = yield* readPluginFolder(root).pipe(
      Effect.mapError(
        (cause) =>
          new PluginFolderError({
            code: "plugin_invalid",
            message: cause.message,
            cause,
          }),
      ),
    )
    const owner = personRef(personId)
    const account = yield* accountSpaceOf(owner)
    const target = command.space
      ? yield* (yield* OuterSpacesRepository).getUserSpace(owner, command.space)
      : account
    if (!target || !account)
      return yield* Effect.fail(
        new PluginFolderError({
          code: "space_unavailable",
          message: "The plugin's destination Space is unavailable.",
        }),
      )
    const rules = yield* SpaceRulesStore
    const store = yield* boundPluginStore
    const installs = yield* store.installs
    const pinned = new Set([
      ...[...installs.values()]
        .filter((row) => row.installed)
        .map((row) => row.pluginId),
      ...(yield* rules.current(target.id)).file.plugins.map((pin) => pin.id),
    ])
    const distribution = yield* ProductDistributionService
    const listed = distribution.plugins.find(
      (plugin) => plugin.pluginJson.id === artifact.manifest.id,
    )
    const pluginDenied =
      policy === null
        ? undefined
        : managedPluginDenial(
            policy,
            managedPluginFacts(artifact.manifest.id, listed),
          )
    if (pluginDenied !== undefined)
      return yield* new PluginFolderError({
        code: "managed_policy",
        message: pluginDenied,
      })
    const lifecycle = yield* ProductPluginLifecycleService
    for (const dependency of artifact.manifest.requiresPlugins ?? []) {
      if (pinned.has(dependency)) continue
      if (
        dependency === artifact.manifest.id ||
        !distribution.plugins.some(
          (plugin) => plugin.pluginJson.id === dependency,
        )
      )
        return yield* Effect.fail(
          new PluginFolderError({
            code: "dependency_missing",
            message: `Install the required plugin ${dependency} first.`,
          }),
        )
      yield* lifecycle.install({
        pluginId: dependency,
        actor: { personId, role: "admin" },
        reason: `Required by local plugin ${artifact.manifest.id}.`,
        occurredAt: new Date().toISOString(),
        space: command.space,
      })
    }
    const pluginId = artifact.manifest.id
    const checksum = `sha256:${artifact.integrity.artifactFingerprint}`
    yield* store.placeFolder({ pluginId, checksum, folder: root }).pipe(
      Effect.mapError(
        (cause) =>
          new PluginFolderError({
            code: "plugin_invalid",
            message: cause.message,
            cause,
          }),
      ),
    )
    yield* store.move({ pluginId, checksum })
    yield* recordPluginInstall({
      personId,
      change: {
        pluginId,
        installed: true,
        wantedChecksum: checksum,
        decidedOn: computerId,
      },
    })
    if (target.id !== account.id)
      yield* changeSpacePins({
        personId,
        spaceId: target.id,
        changes: [
          {
            kind: "pin",
            pin: {
              ...(yield* rules.current(target.id)).file.plugins.find(
                (line) => line.id === pluginId,
              ),
              id: pluginId,
            },
          },
        ],
      })
    if (
      productPluginRole({ contributions: artifact.contributions }) === "place"
    ) {
      yield* registerPluginUserPlaces({ personId })
      yield* recordKnownSpacePlaces(personId)
    }
    yield* updateAccountSettings({
      personId,
      change: (settings) => ({
        ...settings,
        pluginFolders: settings.pluginFolders?.map((entry) =>
          entry.id === folderPath.id && entry.computerId === computerId
            ? {
                ...entry,
                installations: {
                  ...entry.installations,
                  [command.entry]: pluginId,
                },
              }
            : entry,
        ),
      }),
    })
    return yield* localPluginFoldersSnapshot(personId)
  })
}
