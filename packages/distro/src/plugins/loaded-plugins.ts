import { readSpaceIdentity } from "#outer/spaces/space-identity"
import {
  ACCOUNT_SETTINGS_PATH,
  AccountSettingsSchema,
  type AccountSettings,
} from "@outer/gate/contracts/account-settings"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { AccountPluginSetting } from "@outer/gate/contracts/plugin-folders"
import {
  isAccountSpace,
  type SpacePluginComputer,
  type SpacePluginPin,
} from "@outer/gate/contracts/space-rules"
import {
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { nodeStreamingHashLayer } from "@outer/services/streaming-hash"
import { and, eq } from "drizzle-orm"
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  PubSub,
  Queue,
  Ref,
  Schema,
  Semaphore,
  Stream,
  type Types,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  outerSpaceFolderHeads,
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { validatePluginArtifact } from "#outer/plugins/artifact-validator"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { managedPluginDenial } from "@outer/gate/contracts/managed-policy"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { managedPolicyRevision } from "#outer/managed-policy/policy-revision"
import {
  managedPluginFacts,
  productPluginRole,
} from "#outer/plugins/product-plugin-role"
import {
  personIsGatewayAdmin,
  pluginIsInstalled,
  pluginStoreRevision,
} from "#outer/plugins/plugin-install-list"
import {
  buildIsTrusted,
  NO_BUILD,
  pluginBuildTarget,
  PluginStore,
} from "#outer/plugins/plugin-store"
import { SourcePluginLoadError } from "@outer/authoring/source-plugin"
import { readPluginArtifact } from "#outer/plugins/artifact-reader"
import {
  sealEditedPlugin,
  writeSealedPlugin,
} from "#outer/plugins/edited-plugin-seal"
import type { PluginArtifact } from "#outer/plugins/artifact-schemas"
import { verifiedCopyStamps } from "#outer/plugins/verified-copy-stamps"
import { verifyPluginArtifactIntegrity } from "#outer/plugins/artifact-validator"
import {
  isSourcePluginFolder,
  SourcePluginCopyMismatch,
} from "#outer/plugins/source-plugin-artifact"
import {
  type LoadedPlugin,
  type LoadedPluginChange,
  LoadedPlugins,
  LoadedPluginsBinding,
  type LoadedPluginSet,
  LoadedPluginsListeners,
  LoadedPluginsSnapshot,
  PluginStoreBinding,
  type LiveTaskProbe,
  type PluginLoadRefusal,
} from "#outer/plugins/loaded-plugins-service"

import type { PluginPinPlace } from "#outer/plugins/runtime-source-schema"
import {
  outsideSqliteTransaction,
  SqliteTransactionContext,
} from "#outer/database/sqlite-transaction"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { removeSealedTree } from "#outer/folders/current-tree-files"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { pruneSourcePluginCopies } from "#outer/plugins/source-plugin-artifact"
import { prunePluginToolServers } from "#outer/apps/plugin-tool-servers"
import { stopUnloadedOwnPlaceMcpServers } from "#outer/processor-setup/own-place-mcp"
import {
  afterGatewayStarted,
  gatewayHasStarted,
} from "#outer/runtime/gateway-started"
import * as Crypto from "@outer/utils/crypto"

type LoadMode = "read" | "retry" | "force"

type ResolvedPin = SpacePluginPin & { readonly checksum: string }

type PinnedLine = {
  readonly pin: ResolvedPin
  readonly place: PluginPinPlace
}

type HeldSpace = {
  readonly spaceId: string
  readonly slug: string
  readonly ownerKind: string
  readonly ownerId: string
  readonly rulesDigest: string | null
  readonly headVersionId: string | null
}

const keptHeldSpaces = tableReadFamily<ReadonlyArray<HeldSpace>>(4)

const SETTINGS_CONTENT_WAIT = "5 seconds"
const SETTINGS_CONTENT_RECHECK = "60 seconds"

const LoadInProgress =
  Context.Reference<Deferred.Deferred<LoadedPluginSet> | null>(
    "@outer/distro/LoadedPluginsLoadInProgress",
    { defaultValue: () => null },
  )

const decodeFolderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)
const decodeBundleManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayRecordSchema),
)
const decodeVersionId = Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)
const decodeAccountSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(AccountSettingsSchema),
)

function checksumHex(checksum: string) {
  return checksum.startsWith("sha256:") ? checksum.slice(7) : checksum
}

function pluginKeyOf(pluginId: string, checksum: string) {
  return `${pluginId}@${checksumHex(checksum)}`
}

type ComputerKind = Extract<
  SpacePluginComputer,
  { readonly kind: string }
>["kind"]

export function computerKind(): ComputerKind {
  return process.platform === "darwin" ? "mac" : "linux"
}

function pinIsForComputer(
  pin: Pick<SpacePluginPin, "computers">,
  computer: { readonly computerId: string; readonly kind: ComputerKind },
) {
  const computers = pin.computers ?? []
  if (computers.length === 0) return true
  return computers.some((named) =>
    "computer" in named
      ? named.computer === computer.computerId
      : named.kind === computer.kind,
  )
}

function sameBuildOfPin(pin: ResolvedPin, other: ResolvedPin) {
  return (
    pin.id === other.id &&
    pin.checksum === other.checksum &&
    JSON.stringify(pin.edited ?? null) === JSON.stringify(other.edited ?? null)
  )
}

function placeOf(space: HeldSpace, pin: ResolvedPin): PluginPinPlace {
  const account = isAccountSpace(space)
  return {
    spaceId: space.spaceId,
    account,
    person: account ? space.ownerId : null,
    grants: pin.grants ?? {},
    options: pin.options ?? null,
    providers: pin.providers ?? {},
    ...(pin.setupComputers === undefined
      ? {}
      : { setupComputers: pin.setupComputers }),
  }
}

const makeLoadedPlugins = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const spaces = yield* OuterSpacesRepository
  const rules = yield* SpaceRulesStore
  const folders = yield* SpaceFolderRepository
  const runtime = yield* SpaceFolderRuntimeService
  const localComputer = yield* LocalComputerIdentity
  const distribution = yield* ProductDistributionService
  const managedPolicies = yield* Effect.serviceOption(ManagedPolicy)
  const store = yield* PluginStore
  yield* (yield* PluginStoreBinding).bind(store)
  const snapshot = yield* LoadedPluginsSnapshot
  const listeners = yield* Effect.serviceOption(LoadedPluginsListeners)
  const fileSystem = yield* FileSystem
  const path = yield* Path
  const crypto = yield* Crypto.Crypto
  const platform = Layer.mergeAll(
    Layer.succeed(FileSystem, fileSystem),
    Layer.succeed(Path, path),
    Layer.succeed(Crypto.Crypto, crypto),
    nodeStreamingHashLayer,
  )
  const copiesRoot = store.root
  const productHooks = () =>
    new Map(
      distribution.plugins
        .filter((plugin) => plugin.marketplace?.personal !== true)
        .map((plugin) => [
          `sha256:${plugin.integrity.artifactFingerprint}`,
          plugin.contributions.contributes.toolCallHooks ?? [],
        ]),
    )
  const state = yield* Ref.make<LoadedPluginSet>({
    key: "",
    plugins: [],
    refused: [],
  })
  const pinsBySpace = new Map<
    string,
    { readonly digest: string; readonly pins: ReadonlyArray<ResolvedPin> }
  >()
  const adopted = new Map<string, ReadonlyArray<ResolvedPin>>()
  const heldSettings = new Map<string, AccountSettings>()
  const settingsArriving = new Set<string>()
  const settingsArrived = yield* Queue.sliding<true>(1)
  const taskEditedVersions = new Map<string, boolean>()
  let generation = 0
  let committedToken = 0
  let loading: {
    readonly key: string
    readonly mode: LoadMode
    readonly token: number
    readonly completed: Deferred.Deferred<LoadedPluginSet>
  } | null = null
  let waitingForIdle = false
  let liveTask: Option.Option<LiveTaskProbe> = Option.none()
  const lock = yield* Semaphore.make(1)
  const loadScope = yield* Effect.scope
  const events = yield* PubSub.unbounded<LoadedPluginChange>()
  yield* Effect.addFinalizer(() => PubSub.shutdown(events))
  yield* Effect.addFinalizer(() =>
    Effect.sync(() =>
      prunePluginToolServers({
        rootPrefix: `${copiesRoot}${path.sep}`,
        plugins: [],
      }),
    ),
  )

  const heldSpaces = keptHeldSpaces(database).read(
    "held-spaces",
    "",
    database.db
      .select({
        spaceId: outerUserSpaces.id,
        slug: outerUserSpaces.slug,
        ownerKind: outerUserSpaces.ownerPrincipalKind,
        ownerId: outerUserSpaces.ownerPrincipalId,
        rulesDigest: outerSpaceFolderVersions.rulesDigest,
        headVersionId: outerSpaceFolderHeads.versionId,
      })
      .from(outerUserSpaces)
      .leftJoin(
        outerSpaceFolders,
        and(
          eq(outerSpaceFolders.spaceId, outerUserSpaces.id),
          eq(outerSpaceFolders.role, "space_folder"),
          eq(outerSpaceFolders.status, "active"),
        ),
      )
      .leftJoin(
        outerSpaceFolderHeads,
        eq(outerSpaceFolderHeads.folderId, outerSpaceFolders.folderId),
      )
      .leftJoin(
        outerSpaceFolderVersions,
        eq(outerSpaceFolderVersions.versionId, outerSpaceFolderHeads.versionId),
      )
      .all()
      .pipe(
        Effect.map(
          (rows): ReadonlyArray<HeldSpace> =>
            rows
              .map((row) => ({
                ...row,
                rulesDigest: row.rulesDigest ?? null,
                headVersionId: row.headVersionId ?? null,
              }))
              .sort((left, right) =>
                left.spaceId < right.spaceId
                  ? -1
                  : left.spaceId > right.spaceId
                    ? 1
                    : 0,
              ),
        ),
        Effect.orDie,
      ),
  )

  const digestOf = (space: HeldSpace) =>
    isAccountSpace(space)
      ? `${space.rulesDigest}:${space.headVersionId}`
      : space.rulesDigest

  const keyOf = (computerId: string, spaces: ReadonlyArray<HeldSpace>) =>
    [
      computerId,
      `store:${pluginStoreRevision(database)}`,
      ...spaces.map((space) => `${space.spaceId}:${digestOf(space)}`),
    ].join("|")

  const editedCopyOf = (pin: SpacePluginPin) =>
    Effect.gen(function* () {
      if (pin.edited !== undefined) return pin.edited
      const { folder, version, checksum } = pin
      if (folder === undefined || version === undefined) return undefined
      if (checksum === undefined) return undefined
      const known = taskEditedVersions.get(version)
      const edited =
        known ??
        (yield* Effect.gen(function* () {
          const folderId = decodeFolderId(folder)
          const owner = yield* folders.ownerForFolder(folderId)
          const held = yield* folders.getVersion(
            owner,
            decodeVersionId(version),
          )
          return held.producerTaskRef !== null
        }).pipe(Effect.orElseSucceed(() => false)))
      taskEditedVersions.set(version, edited)
      return edited ? { folder, version, checksum } : undefined
    })

  const resolveLine = (
    pin: SpacePluginPin,
    known: {
      readonly rows: Effect.Success<typeof store.rows>
      readonly installs: Effect.Success<typeof store.installs>
    },
  ) =>
    Effect.gen(function* () {
      const edited = yield* editedCopyOf(pin)
      const {
        folder: _folder,
        version: _version,
        checksum: _checksum,
        edited: _edited,
        ...line
      } = pin
      const resolved: ResolvedPin =
        edited !== undefined
          ? { ...line, edited, checksum: edited.checksum }
          : {
              ...line,
              checksum:
                pluginBuildTarget({
                  listed: store.listed(pin.id),
                  install: known.installs.get(pin.id),
                  row: known.rows.get(pin.id),
                  appMoved: false,
                }) ?? NO_BUILD,
            }
      return resolved
    })

  const settingsOf = (space: HeldSpace) =>
    Effect.gen(function* () {
      if (space.ownerKind !== "context_identity") return {}
      const read = yield* Effect.gen(function* () {
        if (space.headVersionId === null) return Option.none<AccountSettings>()
        const view = yield* rules.current(space.spaceId)
        const version = yield* folders.head(
          personRef(space.ownerId),
          decodeFolderId(view.revision.folderId),
        )
        const read = runtime.spaceFolderFile({
          version,
          path: ACCOUNT_SETTINGS_PATH,
        })
        const file = yield* read.pipe(
          Effect.timeoutOption(SETTINGS_CONTENT_WAIT),
        )
        if (Option.isNone(file)) {
          yield* settingsWhenContentArrives(space, read)
          return Option.none<AccountSettings>()
        }
        return file.value === null
          ? Option.some<AccountSettings>({})
          : decodeAccountSettings(file.value.content)
      }).pipe(Effect.orElseSucceed(() => Option.none<AccountSettings>()))
      if (Option.isSome(read)) heldSettings.set(space.spaceId, read.value)
      return heldSettings.get(space.spaceId) ?? {}
    })

  const settingsWhenContentArrives = <A, E>(
    space: HeldSpace,
    read: Effect.Effect<A, E>,
  ) =>
    Effect.gen(function* () {
      if (settingsArriving.has(space.spaceId)) return
      settingsArriving.add(space.spaceId)
      yield* Effect.logInfo("plugin.settings_content_not_here", {
        spaceId: space.spaceId,
        message:
          "The plugin settings of this Space are on another computer; plugins load without them now and again once they arrive.",
      })
      yield* Effect.gen(function* () {
        for (;;) {
          const current = (yield* heldSpaces).find(
            (held) => held.spaceId === space.spaceId,
          )
          if (current?.headVersionId !== space.headVersionId) return
          if (Option.isSome(yield* read.pipe(Effect.option))) {
            yield* Queue.offer(settingsArrived, true)
            return
          }
          yield* runtime.custodyArrivals.pipe(
            Stream.take(1),
            Stream.runDrain,
            Effect.timeoutOption(SETTINGS_CONTENT_RECHECK),
          )
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            settingsArriving.delete(space.spaceId)
          }),
        ),
        outsideSqliteTransaction,
        Effect.forkIn(loadScope),
      )
    })

  const legacyAccountLines = (space: HeldSpace) =>
    rules.current(space.spaceId).pipe(
      Effect.map((view) => view.file.plugins),
      Effect.orElseSucceed((): ReadonlyArray<SpacePluginPin> => []),
    )

  const personLinesOf = (
    space: HeldSpace,
    known: {
      readonly rows: Effect.Success<typeof store.rows>
      readonly installs: Effect.Success<typeof store.installs>
    },
  ) =>
    Effect.gen(function* () {
      const settings = (yield* settingsOf(space)).plugins ?? {}
      const legacy = yield* legacyAccountLines(space)
      const admin =
        space.ownerKind === "context_identity" &&
        (yield* personIsGatewayAdmin(database, space.ownerId).pipe(
          Effect.orElseSucceed(() => false),
        ))
      const ids = new Set([
        ...distribution.plugins
          .filter((plugin) =>
            pluginIsInstalled(plugin, known.installs.get(plugin.pluginJson.id)),
          )
          .map((plugin) => plugin.pluginJson.id),
        ...[...known.installs.values()]
          .filter((row) => row.installed)
          .map((row) => row.pluginId),
        ...legacy
          .filter(
            (pin) => admin && known.installs.get(pin.id)?.installed !== false,
          )
          .map((pin) => pin.id),
      ])
      const lines: Array<SpacePluginPin> = []
      for (const id of ids) {
        const listed = store.listed(id)
        if (
          !admin &&
          listed?.marketplace !== undefined &&
          productPluginRole(listed) === "place"
        )
          continue
        const held = legacy.find((pin) => pin.id === id)
        const setting: AccountPluginSetting = settings[id] ?? {}
        const setup = listed?.pluginJson.computerSetup
        const decidedOn = known.installs.get(id)?.decidedOn
        const setupComputers =
          setting.setupComputers ??
          held?.setupComputers ??
          (!admin
            ? []
            : setup !== undefined &&
                setup.newComputers !== "automatic" &&
                decidedOn !== undefined
              ? [decidedOn]
              : undefined)
        const computers = setting.computers ?? held?.computers
        const grants = setting.grants ?? held?.grants
        const options = setting.options ?? held?.options
        const providers = setting.providers ?? held?.providers
        const line: Types.Mutable<SpacePluginPin> = { id }
        if (computers !== undefined) line.computers = computers
        if (setupComputers !== undefined) line.setupComputers = setupComputers
        if (grants !== undefined) line.grants = grants
        if (options !== undefined) line.options = options
        if (providers !== undefined) line.providers = providers
        lines.push(line)
      }
      return lines
    })

  const pinsOf = (space: HeldSpace) =>
    Effect.gen(function* () {
      if (space.rulesDigest === null) return []
      const digest = `${digestOf(space)}|${pluginStoreRevision(database)}`
      const held = pinsBySpace.get(space.spaceId)
      if (held?.digest === digest) return held.pins
      const known = { rows: yield* store.rows, installs: yield* store.installs }
      const lines = isAccountSpace(space)
        ? yield* personLinesOf(space, known)
        : Option.match(
            yield* rules.current(space.spaceId).pipe(Effect.option),
            {
              onNone: (): ReadonlyArray<SpacePluginPin> => [],
              onSome: (current) => current.file.plugins,
            },
          )
      const pins = yield* Effect.forEach(
        lines.filter(
          (line) =>
            line.edited !== undefined ||
            known.installs.get(line.id)?.installed !== false,
        ),
        (line) => resolveLine(line, known),
      )
      pinsBySpace.set(space.spaceId, { digest, pins })
      return pins
    })

  const managedPluginOff = (space: HeldSpace, pin: SpacePluginPin) =>
    Option.isNone(managedPolicies)
      ? Effect.succeed(false)
      : managedPolicies.value.forSpaceId(space.spaceId).pipe(
          Effect.map(({ policy }) => {
            if (policy === null) return false
            const listed = distribution.plugins.find(
              (plugin) => plugin.pluginJson.id === pin.id,
            )
            return (
              (listed === undefined && policy.limits.localFolders === false) ||
              managedPluginDenial(
                policy,
                managedPluginFacts(pin.id, listed),
              ) !== undefined
            )
          }),
        )

  const keptWhileLive = (space: HeldSpace) =>
    Effect.gen(function* () {
      const current = yield* pinsOf(space)
      const held = adopted.get(space.spaceId)
      const kept =
        held === undefined
          ? current
          : [
              ...held.map(
                (pinned) =>
                  current.find((pin) => sameBuildOfPin(pin, pinned)) ?? pinned,
              ),
              ...current.filter(
                (pin) => !held.some((pinned) => pinned.id === pin.id),
              ),
            ]
      return {
        current,
        kept,
        waits: JSON.stringify(kept) !== JSON.stringify(current),
      }
    })

  const spaceHasLiveTask = (space: HeldSpace) =>
    Option.isNone(liveTask)
      ? Effect.succeed(false)
      : liveTask.value({
          spaceId: space.spaceId,
          account: isAccountSpace(space),
          ownerId: space.ownerId,
        })

  const heldChangesCanLand = (spaces: ReadonlyArray<HeldSpace>) =>
    Effect.gen(function* () {
      let stillHeld = false
      for (const space of spaces) {
        const { waits } = yield* keptWhileLive(space)
        if (!waits) continue
        if (!(yield* spaceHasLiveTask(space))) return true
        stillHeld = true
      }
      return !stillHeld
    })

  const inEffect = (space: HeldSpace) =>
    Effect.gen(function* () {
      const { current, kept, waits } = yield* keptWhileLive(space)
      if (waits && (yield* spaceHasLiveTask(space))) {
        waitingForIdle = true
        adopted.set(space.spaceId, kept)
        return kept
      }
      adopted.set(space.spaceId, current)
      return current
    })

  const refusal = (
    lines: ReadonlyArray<PinnedLine>,
    failure: Pick<PluginLoadRefusal, "reason" | "message"> & {
      readonly declaredHooks?: PluginLoadRefusal["declaredHooks"]
    },
  ): PluginLoadRefusal => ({
    pluginId: lines[0]!.pin.id,
    checksum: lines[0]!.pin.checksum,
    places: lines.map((line) => line.place),
    reason: failure.reason,
    message: failure.message,
    declaredHooks:
      failure.declaredHooks ??
      productHooks().get(lines[0]!.pin.checksum) ??
      null,
  })

  const materializeEdited = (
    edited: NonNullable<SpacePluginPin["edited"]>,
    target: string,
  ) =>
    Effect.gen(function* () {
      const folderId = decodeFolderId(edited.folder)
      const owner = yield* folders.ownerForFolder(folderId)
      const folder = yield* folders.get(owner, folderId)
      const version = yield* folders.getVersion(
        owner,
        decodeVersionId(edited.version),
      )
      if (version.ref.folderId !== folderId)
        return yield* Effect.fail(
          new Error(
            `Version ${edited.version} does not belong to the plugin Folder ${edited.folder}.`,
          ),
        )
      const partial = `${target}.partial-${yield* crypto.randomUUIDv4}`
      let moved = false
      yield* Effect.gen(function* () {
        yield* runtime.materializeVersion({
          spaceId: folder.spaceId,
          version,
          target: partial,
        })
        const sealed = yield* sealEditedPlugin(partial)
        if (sealed !== null) yield* writeSealedPlugin(partial, sealed)
        const artifact = yield* readPluginArtifact({
          artifactRoot: partial,
        }).pipe(Effect.provide(platform))
        yield* validatePluginArtifact(artifact, { builtIn: false }).pipe(
          Effect.provide(platform),
        )
        yield* fileSystem.makeDirectory(path.dirname(target), {
          recursive: true,
        })
        const renamed = yield* fileSystem
          .rename(partial, target)
          .pipe(Effect.result)
        if (renamed._tag === "Success") {
          moved = true
          return
        }
        if (!(yield* fileSystem.exists(target))) {
          yield* Effect.fail(renamed.failure)
        }
      }).pipe(
        Effect.onExit((exit) =>
          moved && Exit.isSuccess(exit)
            ? Effect.void
            : removeSealedTree(partial).pipe(
                Effect.provide(platform),
                Effect.ignore,
              ),
        ),
      )
      return yield* Effect.void
    })

  const materialize = (pin: ResolvedPin, target: string) =>
    pin.edited !== undefined
      ? materializeEdited(pin.edited, target)
      : store.place({ pluginId: pin.id, checksum: pin.checksum })

  const verified = new Map<
    string,
    { readonly artifact: PluginArtifact; readonly stamp: string }
  >()

  const stamps = verifiedCopyStamps({ fileSystem, path, copiesRoot })
  const stampOf = stamps.stampOf

  const trustedBeforeStart = new Map<string, string>()

  const unchangedCopy = (root: string) =>
    Effect.gen(function* () {
      const known = verified.get(root)
      if (known === undefined) return undefined
      return (yield* stampOf(root, known.artifact)) === known.stamp
        ? known.artifact
        : undefined
    })

  const bundleManifestAt = (root: string) =>
    fileSystem.readFileString(path.join(root, "bundle.json")).pipe(
      Effect.map((text) => Option.getOrNull(decodeBundleManifest(text))),
      Effect.orElseSucceed(() => null),
    )

  const loadGroup = (lines: ReadonlyArray<PinnedLine>, mode: LoadMode) =>
    Effect.gen(function* () {
      const pin = lines[0]!.pin
      if (pin.checksum === NO_BUILD)
        return yield* Effect.fail({
          reason: "copy_unavailable",
          message: `No build of ${pin.id} fits this version of the app.`,
        } as const)
      const hex = checksumHex(pin.checksum)
      const root = path.join(copiesRoot, hex)
      const known = mode === "force" ? undefined : yield* unchangedCopy(root)
      const artifact =
        known !== undefined
          ? known
          : yield* Effect.gen(function* () {
              const place = materialize(pin, root).pipe(
                Effect.mapError(
                  (cause) =>
                    ({
                      reason: "copy_unavailable",
                      message: `This computer has no copy of ${pin.id} at ${pin.checksum} yet: ${cause instanceof Error ? cause.message : String(cause)}`,
                    }) as const,
                ),
              )
              const present =
                (yield* fileSystem
                  .exists(path.join(root, "integrity.json"))
                  .pipe(Effect.orElseSucceed(() => false))) ||
                (yield* isSourcePluginFolder(root).pipe(
                  Effect.orElseSucceed(() => false),
                ))
              if (!present && mode === "read")
                return yield* Effect.fail({
                  reason: "copy_unavailable",
                  message: `This computer has not placed its copy of ${pin.id} at ${pin.checksum} yet.`,
                } as const)
              if (!present) yield* place
              const readCopy = readPluginArtifact({
                artifactRoot: root,
                expectedFingerprint: hex,
              }).pipe(
                Effect.mapError((cause) =>
                  cause instanceof SourcePluginCopyMismatch
                    ? cause
                    : ({
                        reason: "invalid",
                        message:
                          cause instanceof SourcePluginLoadError
                            ? cause.message
                            : `The copy of ${pin.id} could not be read: ${cause.message}`,
                      } as const),
                ),
              )
              const read = yield* readCopy.pipe(
                Effect.catchIf(
                  (cause) => cause instanceof SourcePluginCopyMismatch,
                  () =>
                    Effect.sync(() => verified.delete(root)).pipe(
                      Effect.andThen(removeSealedTree(root)),
                      Effect.orDie,
                      Effect.andThen(place),
                      Effect.andThen(readCopy),
                    ),
                ),
                Effect.mapError((cause) =>
                  cause instanceof SourcePluginCopyMismatch
                    ? ({
                        reason: "checksum_mismatch",
                        message: `The copy of ${pin.id} on this computer is ${cause.actual}, not its pin ${pin.checksum}.`,
                      } as const)
                    : cause,
                ),
              )
              const recorded =
                read.integrity.artifactFingerprint === hex
                  ? yield* stamps.recorded(hex)
                  : undefined
              const trusted =
                recorded !== undefined && !(yield* gatewayHasStarted)
              const stamp = trusted ? recorded : yield* stampOf(root, read)
              if (trusted) trustedBeforeStart.set(root, stamp)
              const verifiedBefore =
                recorded !== undefined && recorded === stamp
              const fingerprint = verifiedBefore
                ? hex
                : yield* verifyPluginArtifactIntegrity(read).pipe(
                    Effect.mapError(
                      (cause) =>
                        ({
                          reason: "checksum_mismatch",
                          message: `The copy of ${pin.id} on this computer does not match its pin ${pin.checksum}: ${cause instanceof Error ? cause.message : String(cause)}`,
                        }) as const,
                    ),
                  )
              if (`sha256:${fingerprint}` !== pin.checksum)
                return yield* Effect.fail({
                  reason: "checksum_mismatch",
                  message: `The copy of ${pin.id} on this computer is ${fingerprint}, not its pin ${pin.checksum}.`,
                } as const)
              if (read.manifest.id !== pin.id)
                return yield* Effect.fail({
                  reason: "invalid",
                  message: `The build named ${pin.id} holds the plugin ${read.manifest.id}.`,
                  declaredHooks:
                    read.contributions.contributes.toolCallHooks ?? [],
                } as const)
              verified.set(root, { artifact: read, stamp })
              if (!verifiedBefore) yield* stamps.record(hex, stamp)
              return read
            }).pipe(
              Effect.provide(platform),
              Effect.tapError((failure) =>
                failure.reason === "checksum_mismatch"
                  ? Effect.sync(() => verified.delete(root)).pipe(
                      Effect.andThen(
                        removeSealedTree(root).pipe(
                          Effect.provide(platform),
                          Effect.ignore,
                        ),
                      ),
                    )
                  : Effect.void,
              ),
            )
      if (distribution.watchInstalledPlugin)
        yield* distribution
          .watchInstalledPlugin(pin.id)
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning(
                "Could not watch installed development plugin.",
                cause,
              ),
            ),
          )
      return {
        pluginId: pin.id,
        pluginKey: pluginKeyOf(pin.id, pin.checksum),
        checksum: pin.checksum,
        fingerprint: hex,
        folderId: pin.edited?.folder ?? null,
        versionId: pin.edited?.version ?? null,
        root,
        artifact,
        bundleManifest: yield* bundleManifestAt(root),
        product:
          productHooks().has(pin.checksum) ||
          buildIsTrusted({
            listed: store.listed(pin.id),
            checksum: pin.checksum,
            row: (yield* store.rows).get(pin.id),
          }),
        places: lines.map((line) => line.place),
      } satisfies LoadedPlugin
    }).pipe(
      Effect.catch((failure) =>
        (mode === "read" &&
          failure.reason === "copy_unavailable" &&
          lines[0]!.pin.checksum !== NO_BUILD
          ? Effect.logInfo
          : Effect.logWarning)("plugin.load_refused", {
          pluginId: firstPinId(lines),
          reason: failure.reason,
          message: failure.message,
        }).pipe(Effect.as(refusal(lines, failure))),
      ),
    )

  const compute = (mode: LoadMode) =>
    Effect.gen(function* () {
      const transaction = yield* SqliteTransactionContext
      if (mode !== "force" && Option.isSome(transaction))
        return yield* Ref.get(state)
      return yield* computeHeld(mode)
    })

  yield* Queue.take(settingsArrived).pipe(
    Effect.andThen(compute("force")),
    Effect.forever,
    Effect.forkIn(loadScope),
  )

  let pruneAfterStart: ReadonlySet<string> | null = null

  const pruneUnretained = (retained: ReadonlySet<string>) =>
    Effect.gen(function* () {
      yield* pruneSourcePluginCopies(retained).pipe(
        Effect.provide(platform),
        Effect.ignore,
      )
      yield* stamps.prune(retained)
    })

  const pruneHeldBeforeStart = lock.withPermit(
    Effect.gen(function* () {
      const retained = pruneAfterStart
      pruneAfterStart = null
      if (retained === null || committedToken !== generation) return
      yield* pruneUnretained(retained)
    }),
  )

  const checkTrustedCopies = Effect.gen(function* () {
    const changed: Array<string> = []
    for (const [root, recorded] of trustedBeforeStart) {
      const known = verified.get(root)
      if (known === undefined || known.stamp !== recorded) continue
      if ((yield* stampOf(root, known.artifact)) !== recorded)
        changed.push(root)
    }
    trustedBeforeStart.clear()
    if (changed.length === 0) return
    yield* Effect.logWarning("plugin.copy_changed_since_verified", {
      roots: changed,
    })
    for (const root of changed) verified.delete(root)
    yield* compute("force")
  }).pipe(Effect.provide(platform))

  const load = (plan: {
    readonly key: string
    readonly groups: ReadonlyMap<string, ReadonlyArray<PinnedLine>>
    readonly mode: LoadMode
    readonly token: number
    readonly completed: Deferred.Deferred<LoadedPluginSet>
    readonly retainedFingerprints: ReadonlySet<string>
  }) =>
    Effect.gen(function* () {
      const outcomes: ReadonlyArray<LoadedPlugin | PluginLoadRefusal> =
        yield* Effect.forEach(
          [...plan.groups.values()],
          (lines) => loadGroup(lines, plan.mode),
          { concurrency: 4 },
        )
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const before = yield* Ref.get(state)
          if (plan.token < committedToken) return before
          committedToken = plan.token
          const latest = generation === plan.token
          const plugins = outcomes.filter(
            (outcome): outcome is LoadedPlugin => "artifact" in outcome,
          )
          const roots = new Set(plugins.map((plugin) => plugin.root))
          if (latest)
            for (const root of verified.keys())
              if (!roots.has(root)) verified.delete(root)
          const refused = outcomes.filter(
            (outcome): outcome is PluginLoadRefusal => "reason" in outcome,
          )
          const next: LoadedPluginSet = {
            key: plan.key,
            plugins,
            refused,
          }
          yield* Ref.set(state, next)
          yield* Ref.set(snapshot, plugins)
          if (Option.isSome(listeners)) yield* listeners.value.announce(plugins)
          yield* Effect.forkDetach(stopUnloadedOwnPlaceMcpServers(plugins))
          prunePluginToolServers({
            rootPrefix: `${copiesRoot}${path.sep}`,
            plugins,
          })
          const keys = (set: ReadonlyArray<LoadedPlugin>) =>
            new Set(set.map((plugin) => plugin.pluginKey))
          const beforeKeys = keys(before.plugins)
          const afterKeys = keys(plugins)
          const added = plugins.filter(
            (plugin) => !beforeKeys.has(plugin.pluginKey),
          )
          const removed = before.plugins.filter(
            (plugin) => !afterKeys.has(plugin.pluginKey),
          )
          const placesByKey = (set: ReadonlyArray<LoadedPlugin>) => {
            const byKey = new Map<string, Array<unknown>>()
            for (const plugin of set)
              byKey.set(plugin.pluginKey, [
                ...(byKey.get(plugin.pluginKey) ?? []),
                plugin.places,
              ])
            return byKey
          }
          const priorPlaces = placesByKey(before.plugins)
          const placesChanged = [...placesByKey(plugins)].some(
            ([pluginKey, places]) => {
              const prior = priorPlaces.get(pluginKey)
              return (
                prior !== undefined &&
                JSON.stringify(prior) !== JSON.stringify(places)
              )
            },
          )
          if (added.length > 0 || removed.length > 0 || placesChanged)
            yield* PubSub.publish(events, {
              added,
              removed,
              spaces: spacesWhosePlacesChanged(before.plugins, plugins),
              withdrawn: pluginsWithdrawnFromSpaces(before.plugins, plugins),
            })
          if (latest && (yield* gatewayHasStarted)) {
            pruneAfterStart = null
            yield* pruneUnretained(plan.retainedFingerprints)
          } else if (latest) pruneAfterStart = plan.retainedFingerprints
          return next
        }),
      )
    }).pipe(
      Effect.interruptible,
      Effect.provideService(LoadInProgress, plan.completed),
      Effect.onExit((exit) =>
        lock.withPermit(
          Effect.gen(function* () {
            if (loading?.token === plan.token) loading = null
            yield* Deferred.done(plan.completed, exit)
          }),
        ),
      ),
    )

  const computeHeld = (mode: LoadMode) =>
    lock
      .withPermit(
        Effect.gen(function* () {
          const force = mode === "force"
          const inLoad = yield* LoadInProgress
          const computer = yield* localComputer.current().pipe(Effect.orDie)
          const spaces = yield* heldSpaces
          const key = `${keyOf(computer.computerId, spaces)}|${managedPolicyRevision(database)}`
          const before = yield* Ref.get(state)
          if (loading?.key === key)
            return (mode === "read" && before.key === key) ||
              inLoad === loading.completed
              ? ({ kind: "cached", before } as const)
              : mode !== "read" && loading.mode === "read"
                ? ({ kind: "after", completed: loading.completed } as const)
                : ({ kind: "wait", completed: loading.completed } as const)
          if (
            !force &&
            before.key === key &&
            (mode === "read" ||
              (!(waitingForIdle && (yield* heldChangesCanLand(spaces))) &&
                !before.refused.some(
                  (entry) => entry.reason === "copy_unavailable",
                )))
          )
            return { kind: "cached", before } as const
          const groups = new Map<string, Array<PinnedLine>>()
          const retainedFingerprints = new Set<string>()
          waitingForIdle = false
          for (const space of spaces) {
            for (const pin of yield* pinsOf(space))
              retainedFingerprints.add(checksumHex(pin.checksum))
            for (const pin of yield* inEffect(space)) {
              retainedFingerprints.add(checksumHex(pin.checksum))
              if (
                !pinIsForComputer(pin, {
                  computerId: computer.computerId,
                  kind: computerKind(),
                })
              )
                continue
              if (yield* managedPluginOff(space, pin)) continue
              const groupKey = `${pin.edited?.folder ?? "store"}|${pin.edited?.version ?? ""}|${pin.checksum}|${pin.id}`
              const lines = groups.get(groupKey) ?? []
              lines.push({ pin, place: placeOf(space, pin) })
              groups.set(groupKey, lines)
            }
          }
          const token = ++generation
          const completed = yield* Deferred.make<LoadedPluginSet>()
          loading = { key, mode, token, completed }
          yield* Effect.forkIn(
            load({
              key,
              groups,
              mode,
              token,
              completed,
              retainedFingerprints,
            }),
            loadScope,
            { uninterruptible: true },
          )
          return { kind: "wait", completed } as const
        }),
      )
      .pipe(
        Effect.uninterruptible,
        Effect.flatMap(
          (plan): Effect.Effect<LoadedPluginSet> =>
            plan.kind === "cached"
              ? Effect.succeed(plan.before)
              : plan.kind === "after"
                ? Deferred.await(plan.completed).pipe(
                    Effect.andThen(() => computeHeld(mode)),
                  )
                : Deferred.await(plan.completed),
        ),
      )

  const accountPinsFor = (input: {
    readonly person: string
    readonly computer?: {
      readonly computerId: string
      readonly kind: ComputerKind
    }
  }) =>
    Effect.gen(function* () {
      const account = (yield* heldSpaces).find(
        (space) => isAccountSpace(space) && space.ownerId === input.person,
      )
      if (account === undefined) return []
      return yield* resolvePins(
        account,
        (yield* inEffect(account)).filter(
          (pin) =>
            input.computer === undefined ||
            pinIsForComputer(pin, input.computer),
        ),
      )
    })

  const resolvePins = (space: HeldSpace, pins: ReadonlyArray<ResolvedPin>) =>
    Effect.gen(function* () {
      const held = new Map(
        (yield* Ref.get(state)).plugins.map((plugin) => [
          plugin.pluginKey,
          plugin,
        ]),
      )
      const transaction = yield* SqliteTransactionContext
      return yield* Effect.forEach(
        pins,
        (pin): Effect.Effect<LoadedPlugin | PluginLoadRefusal> => {
          const place = placeOf(space, pin)
          const loaded = held.get(pluginKeyOf(pin.id, pin.checksum))
          return loaded === undefined
            ? loadGroup([{ pin, place }], "retry")
            : Effect.succeed({ ...loaded, places: [place] })
        },
        { concurrency: Option.isSome(transaction) ? 1 : 4 },
      )
    })

  const pinsFor = (input: {
    readonly spaceId: string
    readonly pins: ReadonlyArray<SpacePluginPin>
  }) =>
    Effect.gen(function* () {
      const computer = yield* localComputer.current().pipe(Effect.orDie)
      const forComputer = {
        computerId: computer.computerId,
        kind: computerKind(),
      }
      const spaces = yield* heldSpaces
      const space = spaces.find((held) => held.spaceId === input.spaceId)
      const known = { rows: yield* store.rows, installs: yield* store.installs }
      const mine = yield* Effect.forEach(
        input.pins.filter((pin) => pinIsForComputer(pin, forComputer)),
        (pin) => resolveLine(pin, known),
      )
      return space === undefined
        ? mine.map((pin): LoadedPlugin | PluginLoadRefusal => ({
            pluginId: pin.id,
            checksum: pin.checksum,
            places: [],
            reason: "copy_unavailable",
            message: `This computer does not hold the Space ${input.spaceId} that uses it.`,
            declaredHooks: productHooks().get(pin.checksum) ?? null,
          }))
        : yield* resolvePins(space, mine)
    })

  yield* Effect.forkIn(
    afterGatewayStarted(
      Effect.all([pruneHeldBeforeStart, checkTrustedCopies], {
        discard: true,
      }),
    ).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("plugin.copies_unchecked_after_start", { cause }),
      ),
    ),
    loadScope,
  )

  return LoadedPlugins.of({
    current: compute("read"),
    latest: Ref.get(state).pipe(
      Effect.flatMap((set) =>
        set.key === "" ? compute("read") : Effect.succeed(set),
      ),
    ),
    accountPinsFor,
    pinsFor,
    refresh: compute("force"),
    retryUnavailable: compute("retry"),
    changesWaitForIdle: Effect.sync(() => waitingForIdle),
    changes: Stream.fromPubSub(events),
    subscribeChanges: PubSub.subscribe(events).pipe(
      Effect.map(Stream.fromSubscription),
    ),
    ownSpacesOf: (person) =>
      person === null
        ? Effect.succeed(new Set<string>())
        : spaces
            .listUserSpaces({
              kind: "context_identity",
              contextIdentityId: person,
            })
            .pipe(
              Effect.map((held) => new Set(held.map((space) => space.id))),
              Effect.orElseSucceed(() => new Set<string>()),
            ),
    bindLiveTask: (probe) =>
      Effect.sync(() => {
        liveTask = Option.some(probe)
      }),
    readCopyFile: (input) =>
      Effect.gen(function* () {
        if (
          path.isAbsolute(input.path) ||
          input.path.split(/[\\/]/u).includes("..")
        )
          return null
        const realCopies = yield* fileSystem.realPath(copiesRoot)
        const realRoot = yield* fileSystem.realPath(input.root)
        if (!realRoot.startsWith(`${realCopies}${path.sep}`)) return null
        const candidate = path.resolve(realRoot, input.path)
        if (!candidate.startsWith(`${realRoot}${path.sep}`)) return null
        const isSymlink = Option.isSome(
          yield* fileSystem.readLink(candidate).pipe(Effect.option),
        )
        if (isSymlink) return null
        const realTarget = yield* fileSystem.realPath(candidate)
        if (!realTarget.startsWith(`${realRoot}${path.sep}`)) return null
        return yield* fileSystem.readFileString(realTarget)
      }).pipe(Effect.orElseSucceed(() => null)),
    copyChanged: (root) =>
      verified.has(root)
        ? unchangedCopy(root).pipe(
            Effect.map((artifact) => artifact === undefined),
          )
        : Effect.succeed(false),
    scopeOf: (input) =>
      Effect.gen(function* () {
        const owner =
          input.spaceId === null
            ? undefined
            : yield* readSpaceIdentity(database, input.spaceId).pipe(
                Effect.map((identity) =>
                  identity === undefined
                    ? undefined
                    : { kind: identity.ownerKind, id: identity.ownerId },
                ),
                Effect.orDie,
              )
        return {
          spaceId: owner === undefined ? null : input.spaceId,
          persons: [
            ...(input.person === null ? [] : [input.person]),
            ...(owner?.kind === "collective" ? [owner.id] : []),
          ],
        }
      }),
  })
})

function firstPinId(lines: ReadonlyArray<PinnedLine>) {
  return lines[0]?.pin.id ?? "unknown"
}

const placesBySpace = (set: ReadonlyArray<LoadedPlugin>) => {
  const bySpace = new Map<string, Array<string>>()
  for (const plugin of set)
    for (const place of plugin.places)
      bySpace.set(place.spaceId, [
        ...(bySpace.get(place.spaceId) ?? []),
        JSON.stringify([plugin.pluginKey, plugin.checksum, place]),
      ])
  return bySpace
}

const everywherePlugins = (set: ReadonlyArray<LoadedPlugin>) =>
  set
    .filter(
      (plugin) =>
        plugin.places.length === 0 ||
        plugin.places.some((place) => place.account),
    )
    .map((plugin) =>
      JSON.stringify([
        plugin.pluginKey,
        plugin.checksum,
        plugin.places.filter((place) => place.account),
      ]),
    )
    .toSorted()

const spacesWhosePlacesChanged = (
  before: ReadonlyArray<LoadedPlugin>,
  after: ReadonlyArray<LoadedPlugin>,
): ReadonlySet<string> | "all" => {
  if (
    JSON.stringify(everywherePlugins(before)) !==
    JSON.stringify(everywherePlugins(after))
  )
    return "all"
  const prior = placesBySpace(before)
  const next = placesBySpace(after)
  return new Set(
    [...new Set([...prior.keys(), ...next.keys()])].filter(
      (spaceId) =>
        JSON.stringify((prior.get(spaceId) ?? []).toSorted()) !==
        JSON.stringify((next.get(spaceId) ?? []).toSorted()),
    ),
  )
}

const pluginsWithdrawnFromSpaces = (
  before: ReadonlyArray<LoadedPlugin>,
  after: ReadonlyArray<LoadedPlugin>,
) => {
  const held = new Set(
    after.flatMap((plugin) =>
      plugin.places.map((place) =>
        JSON.stringify([plugin.pluginId, place.spaceId]),
      ),
    ),
  )
  return before.flatMap((plugin) =>
    plugin.places
      .filter(
        (place) => !held.has(JSON.stringify([plugin.pluginId, place.spaceId])),
      )
      .map((place) => ({ plugin, spaceId: place.spaceId })),
  )
}

export const loadedPluginsLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const binding = yield* LoadedPluginsBinding
    yield* binding.bind(yield* makeLoadedPlugins)
  }),
)
