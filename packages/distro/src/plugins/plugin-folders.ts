import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import {
  SpacePluginPinSchema,
  type SpacePluginPin,
  type SpaceRules,
  type SpaceRulesPolicies,
} from "@outer/gate/contracts/space-rules"
import { placeKey } from "@outer/gate/contracts/place"
import {
  SpaceFolderIdSchema,
  SpaceFolderMentionHandleSchema,
  SpaceFolderRegistrationInputSchema,
  SpaceFolderSpaceIdSchema,
  type SpaceFolder,
} from "@outer/gate/contracts/space-folders"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import { nodeStreamingHashLayer } from "@outer/services/streaming-hash"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { spaceStanders, spaceStanding } from "#outer/spaces/space-standing"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { eq, inArray } from "drizzle-orm"
import {
  Cause,
  Clock,
  Data,
  Effect,
  Option,
  Ref,
  Schedule,
  Schema,
  type Types,
} from "effect"
import { RuntimePackRepository } from "#outer/runtime-packs/repository"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { taskBlocksUserRuntimeRefresh } from "#outer/runtime/refresh-queue-gate"
import { TaskQueryService } from "#outer/task/queries/service"
import { SourcePluginLoadError } from "@outer/authoring/source-plugin"
import { readPluginArtifact } from "#outer/plugins/artifact-reader"
import type { PluginArtifact } from "#outer/plugins/artifact-schemas"
import {
  PluginApiVersionRefused,
  validatePluginArtifact,
} from "#outer/plugins/artifact-validator"
import {
  boundPluginStore,
  LoadedPlugins,
  LoadedPluginsSnapshot,
  loadedPluginCopies,
  placePluginCopies,
} from "#outer/plugins/loaded-plugins-service"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { NativeManagedFileTreeKindMetadata } from "#outer/folders/kind-registry"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { manifestAddressOf } from "#outer/folders/space-folder-files"
import { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { publishSpaceProjectionChange } from "#outer/spaces/services/space-projection-publication"
import {
  SpaceRulesCommitError,
  SpaceRulesService,
} from "#outer/spaces/services/space-rules-service"

export class PluginInstallRefused extends Data.TaggedError(
  "PluginInstallRefused",
)<{
  readonly code:
    | "not_found"
    | "checksum_mismatch"
    | "invalid"
    | "not_authorized"
    | "unavailable"
    | "in_use"
  readonly message: string
  readonly cause?: unknown
}> {}

const decodeSpaceId = Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)
const decodeFolderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)
const decodeMention = Schema.decodeUnknownSync(SpaceFolderMentionHandleSchema)
const decodeRegistration = Schema.decodeUnknownSync(
  SpaceFolderRegistrationInputSchema,
)

function refused(code: PluginInstallRefused["code"], message: string) {
  return (cause: unknown) =>
    cause instanceof PluginInstallRefused
      ? cause
      : new PluginInstallRefused({ code, message, cause })
}

export function pluginMentionHandle(pluginId: string) {
  const slug = pluginId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+/u, "")
    .slice(0, 56)
  return decodeMention(`plugin-${slug || "unnamed"}`)
}

export function pluginAsksPasswords(artifact: PluginArtifact) {
  return (
    artifact.manifest.privateNetwork !== undefined ||
    (artifact.contributions.contributes.providers ?? []).some((provider) =>
      (provider.capabilities ?? []).some(
        (capability) =>
          capability.type === "managed_mcp_server" &&
          "passwords" in capability &&
          capability.passwords === true,
      ),
    )
  )
}

const VALIDATED_PLUGIN_FOLDERS_KEPT = 256
const validatedPluginFolders = new Map<string, string>()

function keepValidatedPluginFolder(folderPath: string, stamp: string) {
  validatedPluginFolders.delete(folderPath)
  validatedPluginFolders.set(folderPath, stamp)
  if (validatedPluginFolders.size <= VALIDATED_PLUGIN_FOLDERS_KEPT) return
  const oldest = validatedPluginFolders.keys().next()
  if (oldest.done !== true) validatedPluginFolders.delete(oldest.value)
}

const pluginFolderStamp = (artifact: PluginArtifact) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const parts = yield* Effect.forEach(
      Object.keys(artifact.integrity.files),
      (relativePath) =>
        fileSystem.stat(path.join(artifact.rootPath, relativePath)).pipe(
          Effect.map(
            (info) =>
              `${relativePath}:${info.size}:${Option.match(info.mtime, {
                onNone: () => "",
                onSome: (mtime) => mtime.getTime(),
              })}`,
          ),
        ),
      { concurrency: 16 },
    )
    return [artifact.integrity.artifactFingerprint, ...parts].join("|")
  })

export function readPluginFolder(folderPath: string) {
  return readPluginArtifact({ artifactRoot: folderPath }).pipe(
    Effect.flatMap((artifact) =>
      Effect.gen(function* () {
        const stamp = yield* pluginFolderStamp(artifact)
        if (validatedPluginFolders.get(folderPath) === stamp) return artifact
        const validated = yield* validatePluginArtifact(artifact)
        keepValidatedPluginFolder(folderPath, stamp)
        return validated
      }),
    ),
    Effect.provide(nodeStreamingHashLayer),
    Effect.mapError((cause) =>
      cause instanceof SourcePluginLoadError ||
      cause instanceof PluginApiVersionRefused
        ? new PluginInstallRefused({
            code: "invalid",
            message: cause.message,
            cause,
          })
        : refused(
            "invalid",
            `The plugin at ${folderPath} is not a valid plugin.`,
          )(cause),
    ),
  )
}

function findPluginFolder(input: {
  readonly owner: OwnerPrincipalRef
  readonly homeSpaceId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    return yield* (yield* SpaceFolderRepository).activeByHandle(input.owner, {
      spaceId: decodeSpaceId(input.homeSpaceId),
      mentionHandle: pluginMentionHandle(input.pluginId),
    })
  })
}

function headChecksum(folder: SpaceFolder) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const head = yield* repository.head(
      yield* repository.ownerForFolder(folder.folderId),
      folder.folderId,
    )
    const address = manifestAddressOf(head)
    if (Option.isSome(address))
      yield* runtime.ensureManifestContent({
        spaceId: folder.spaceId,
        folderId: folder.folderId,
        manifestAddress: address.value,
        preferPairId: null,
      })
    const integrity = yield* runtime
      .spaceFolderFile({ version: head, path: "integrity.json" })
      .pipe(Effect.orElseSucceed(() => null))
    if (integrity === null) return { head, checksum: null }
    const fingerprint = Option.getOrNull(
      Schema.decodeUnknownOption(
        Schema.fromJsonString(
          Schema.Struct({ artifactFingerprint: Schema.String }),
        ),
      )(integrity.content),
    )
    return {
      head,
      checksum:
        fingerprint === null
          ? null
          : `sha256:${fingerprint.artifactFingerprint}`,
    }
  })
}

function storedPluginVersion(input: {
  readonly owner: OwnerPrincipalRef
  readonly homeSpaceId: string
  readonly checksum: string
}) {
  return Effect.gen(function* () {
    const snapshot = yield* Effect.serviceOption(LoadedPluginsSnapshot)
    if (Option.isNone(snapshot)) return null
    const copy = (yield* Ref.get(snapshot.value)).find(
      (plugin) => plugin.checksum === input.checksum,
    )
    if (copy === undefined) return null
    const folder = yield* findPluginFolder({
      owner: input.owner,
      homeSpaceId: input.homeSpaceId,
      pluginId: copy.artifact.manifest.id,
    })
    if (folder === null) return null
    const held = yield* headChecksum(folder)
    if (held.checksum !== input.checksum) return null
    return {
      folder,
      version: held.head,
      checksum: input.checksum,
      artifact: copy.artifact,
    }
  })
}

function importPluginVersion(input: {
  readonly owner: OwnerPrincipalRef
  readonly homeSpaceId: string
  readonly folder: string
  readonly expectedChecksum?: string | undefined
  readonly onPhase?: (phase: "verifying" | "copying") => Effect.Effect<void>
}) {
  return Effect.gen(function* () {
    const stored =
      input.expectedChecksum === undefined
        ? null
        : yield* storedPluginVersion({
            owner: input.owner,
            homeSpaceId: input.homeSpaceId,
            checksum: input.expectedChecksum,
          })
    if (stored !== null) return stored
    if (input.onPhase) yield* input.onPhase("verifying")
    const artifact = yield* readPluginFolder(input.folder)
    const checksum = `sha256:${artifact.integrity.artifactFingerprint}`
    if (
      input.expectedChecksum !== undefined &&
      input.expectedChecksum !== checksum
    )
      return yield* Effect.fail(
        new PluginInstallRefused({
          code: "checksum_mismatch",
          message: `The package for ${artifact.manifest.id} is ${checksum}, not the listed ${input.expectedChecksum}.`,
        }),
      )
    if (input.onPhase) yield* input.onPhase("copying")
    const runtime = yield* SpaceFolderRuntimeService
    const existing = findPluginFolder({
      owner: input.owner,
      homeSpaceId: input.homeSpaceId,
      pluginId: artifact.manifest.id,
    })
    const folder =
      (yield* existing) ??
      (yield* runtime
        .register(
          input.owner,
          decodeRegistration({
            spaceId: input.homeSpaceId,
            displayName: artifact.manifest.displayName,
            mentionHandle: pluginMentionHandle(artifact.manifest.id),
            boundaryRequirement: null,
            family: "materializable_file_tree",
            kindId: NativeManagedFileTreeKindMetadata.kindId,
            descriptorSchemaVersion:
              NativeManagedFileTreeKindMetadata.descriptorSchemaVersion,
            descriptor: { initialState: { kind: "empty" } },
            credentialBinding: null,
          }),
        )
        .pipe(
          Effect.catch((refusal) =>
            existing.pipe(
              Effect.flatMap((arrived) =>
                arrived === null
                  ? Effect.fail(refusal)
                  : Effect.succeed(arrived),
              ),
            ),
          ),
        ))
    const held = yield* headChecksum(folder)
    const version =
      held.checksum === checksum
        ? held.head
        : yield* runtime.commitFolderTree({
            folder,
            head: held.head,
            root: input.folder,
            operationId: `plugin-version:${yield* durableIdentityDigest(
              "outer.plugin-version.v1",
              [artifact.manifest.id, checksum, held.head.ref.versionId],
            )}`,
            author: { kind: "runtime", for: input.owner },
            at: new Date(yield* Clock.currentTimeMillis).toISOString(),
          })
    return { folder, version, checksum, artifact }
  }).pipe(
    Effect.mapError(
      refused("unavailable", "The plugin could not be stored as a Folder."),
    ),
  )
}

export type PluginPinChange =
  | {
      readonly kind: "pin"
      readonly pin: SpacePluginPin
    }
  | {
      readonly kind: "unpin"
      readonly pluginId: string
      readonly skills?: ReadonlyArray<string>
      readonly places?: ReadonlySet<string>
    }

function placesWithout(
  places: SpaceRules["places"],
  detached: ReadonlySet<string>,
): SpaceRules["places"] {
  if (places === undefined || detached.size === 0) return places
  const kept = (entry: {
    readonly placeId: string
    readonly computer?: string
  }) => !detached.has(placeKey(entry.placeId, entry.computer))
  const attached = places.attached.filter(kept)
  if (attached.length === places.attached.length) return places
  const next: Types.Mutable<NonNullable<SpaceRules["places"]>> = { attached }
  if (places.agents !== undefined) next.agents = places.agents.filter(kept)
  if (places.programs !== undefined)
    next.programs = places.programs.filter(kept)
  return next
}

const policiesWithoutSkills = (
  policies: SpaceRulesPolicies,
  skills: ReadonlyArray<string>,
): SpaceRulesPolicies => {
  const selection = policies.skills
  if (selection === undefined) return policies
  const kept = (names: ReadonlyArray<string> | undefined) =>
    (names ?? []).filter((name) => !skills.includes(name))
  const enabled = kept(selection.enabled)
  const disabled = kept(selection.disabled)
  if (
    enabled.length === (selection.enabled?.length ?? 0) &&
    disabled.length === (selection.disabled?.length ?? 0)
  )
    return policies
  const { skills: _skills, ...rest } = policies
  if (enabled.length === 0 && disabled.length === 0) return rest
  const next: Types.Mutable<NonNullable<typeof selection>> = {}
  if (enabled.length > 0) next.enabled = enabled
  if (disabled.length > 0) next.disabled = disabled
  return { ...rest, skills: next }
}

function pinsAfter(
  pins: ReadonlyArray<SpacePluginPin>,
  change: PluginPinChange,
): ReadonlyArray<SpacePluginPin> {
  if (change.kind === "unpin")
    return pins.filter((pin) => pin.id !== change.pluginId)
  const index = pins.findIndex((pin) => pin.id === change.pin.id)
  return index === -1
    ? [...pins, change.pin]
    : pins.map((pin, at) => (at === index ? change.pin : pin))
}

export function requireProvisionsUnleased(input: {
  readonly pluginId: string
  readonly spaceId: string | null
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const repository = yield* Effect.serviceOption(RuntimePackRepository)
    if (Option.isNone(repository)) return yield* Effect.void
    const held = (yield* repository.value.heldLaunches(
      yield* Clock.currentTimeMillis,
    )).filter(
      (launch) =>
        launch.providerId === input.pluginId &&
        (launch.taskId !== null || launch.folderOperationId !== null),
    )
    if (held.length === 0) return yield* Effect.void
    const taskIds = [
      ...new Set(
        held.flatMap((launch) =>
          launch.taskId === null ? [] : [launch.taskId],
        ),
      ),
    ]
    const database = yield* SqliteGatewayDatabase
    const people =
      taskIds.length === 0
        ? []
        : yield* database.db
            .select({ taskId: taskRows.taskId, personId: taskRows.personId })
            .from(taskRows)
            .where(inArray(taskRows.taskId, taskIds))
            .pipe(
              Effect.mapError(
                refused(
                  "unavailable",
                  "Whether the plugin's Runtime Packs are in use could not be read.",
                ),
              ),
            )
    const personByTask = new Map(
      people.map((row) => [row.taskId, row.personId] as const),
    )
    const leases = held.map((launch) => ({
      packId: launch.packId,
      spaceId: launch.spaceId,
      taskId: launch.taskId,
      folderOperationId: launch.folderOperationId,
      personId:
        launch.taskId === null
          ? null
          : (personByTask.get(launch.taskId) ?? null),
    }))
    const loaded = yield* Effect.serviceOption(LoadedPlugins)
    const remaining = Option.isNone(loaded)
      ? []
      : (yield* loaded.value.current).plugins
          .filter((plugin) => plugin.pluginId === input.pluginId)
          .flatMap((plugin) => plugin.places)
          .filter(
            (place) =>
              input.spaceId !== null && place.spaceId !== input.spaceId,
          )
    const tasks = yield* Effect.serviceOption(TaskQueryService)
    const consumerRank = (lease: (typeof leases)[number]) =>
      lease.taskId === null ? 2 : lease.personId === input.personId ? 0 : 1
    const ranked = [...leases].sort(
      (left, right) => consumerRank(left) - consumerRank(right),
    )
    for (const lease of ranked) {
      const person = lease.personId
      const stillSupplied =
        lease.spaceId !== input.spaceId &&
        remaining.some((place) =>
          place.account
            ? person !== null && place.person === person
            : place.spaceId === lease.spaceId,
        )
      if (stillSupplied) continue
      if (lease.taskId !== null && Option.isSome(tasks)) {
        const task = yield* tasks.value
          .getTask(lease.taskId)
          .pipe(
            Effect.mapError(
              refused(
                "unavailable",
                "Whether the Task that uses the plugin's Runtime Pack is running could not be read.",
              ),
            ),
          )
        if (Option.isNone(task) || !taskBlocksUserRuntimeRefresh(task.value))
          continue
      }
      const consumer =
        lease.taskId === null
          ? "a Folder operation"
          : lease.personId === input.personId
            ? `Task ${lease.taskId}`
            : "another person's Task"
      return yield* Effect.fail(
        new PluginInstallRefused({
          code: "in_use",
          message: `${input.pluginId} supplies the ${lease.packId} Runtime Pack that ${consumer} is still using, so it was not unpinned. Let that finish or stop it first.`,
        }),
      )
    }
    return yield* Effect.void
  })
}

function spaceAdministeredBy(input: {
  readonly person: OwnerPrincipalRef
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const space = yield* readRulesSpace(database, input.spaceId).pipe(
      Effect.catchIf(
        (cause) => cause.code === "space_missing",
        () => Effect.succeed(null),
      ),
    )
    if (space === null)
      return yield* Effect.fail(
        new PluginInstallRefused({
          code: "not_found",
          message: "The Space that would pin the plugin is not held here.",
        }),
      )
    const administers =
      input.person.kind === "context_identity"
        ? (yield* spaceStanding(database, {
            spaceId: input.spaceId,
            contextIdentityId: input.person.contextIdentityId,
          }))?.administers === true
        : ownerPrincipalRefsEqual(space.owner, input.person)
    if (!administers)
      return yield* Effect.fail(
        new PluginInstallRefused({
          code: "not_authorized",
          message:
            "Only a person who administers the Space changes which plugins it pins.",
        }),
      )
    return { id: space.spaceId, slug: space.slug, owner: space.owner }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof PluginInstallRefused
        ? cause
        : new PluginInstallRefused({
            code: "unavailable",
            message: "The Space's members could not be read.",
            cause,
          }),
    ),
  )
}

function announceSpacePluginsChanged(space: {
  readonly id: string
  readonly slug: string
}) {
  return Effect.gen(function* () {
    const people = yield* spaceStanders(yield* SqliteGatewayDatabase, space.id)
    yield* Effect.forEach(
      people,
      (person) =>
        publishSpaceProjectionChange({
          personId: person.contextIdentityId,
          scope: "space",
          spaceSlug: space.slug,
          projection: { spaceId: space.id },
          source: "space-plugins",
          reason: `space:${space.slug}:plugins`,
          areas: ["spaces", "capabilities", "tools", "skills"],
        }),
      { discard: true },
    )
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A Space's plugins changed but the change was not announced; its pages show it on their next read.",
            cause,
          ),
    ),
  )
}

export function changeSpacePins(input: {
  readonly personId: string
  readonly spaceId: string
  readonly changes: ReadonlyArray<PluginPinChange>
}) {
  return Effect.gen(function* () {
    const person = personRef(input.personId)
    const space = yield* spaceAdministeredBy({
      person,
      spaceId: input.spaceId,
    })
    const store = yield* SpaceRulesStore
    const initial = yield* store.current(input.spaceId)
    yield* placePluginCopies({
      spaceId: input.spaceId,
      pins: input.changes.flatMap((change) =>
        change.kind === "pin" ? [change.pin] : [],
      ),
    })
    const samePin = Schema.toEquivalence(Schema.NullOr(SpacePluginPinSchema))
    const samePins = Schema.toEquivalence(Schema.Array(SpacePluginPinSchema))
    const changed = yield* Effect.gen(function* () {
      const view = yield* store.current(input.spaceId)
      const plugins = input.changes.reduce(pinsAfter, view.file.plugins)
      const policies = policiesWithoutSkills(
        view.file.policies,
        input.changes.flatMap((change) =>
          change.kind === "unpin" ? (change.skills ?? []) : [],
        ),
      )
      const places = placesWithout(
        view.file.places,
        new Set(
          input.changes.flatMap((change) =>
            change.kind === "unpin" ? [...(change.places ?? [])] : [],
          ),
        ),
      )
      if (
        samePins(plugins, view.file.plugins) &&
        policies === view.file.policies &&
        places === view.file.places
      )
        return view
      if (
        input.changes.some((change) => {
          const id = change.kind === "pin" ? change.pin.id : change.pluginId
          return !samePin(
            initial.file.plugins.find((pin) => pin.id === id) ?? null,
            view.file.plugins.find((pin) => pin.id === id) ?? null,
          )
        })
      )
        return yield* Effect.fail(
          new PluginInstallRefused({
            code: "invalid",
            message:
              "The selected plugin pins changed while this change was prepared; read the current settings before applying it.",
          }),
        )
      yield* Effect.forEach(
        view.file.plugins.filter(
          (held) => !plugins.some((pin) => pin.id === held.id),
        ),
        (unpinned) =>
          requireProvisionsUnleased({
            pluginId: unpinned.id,
            spaceId: input.spaceId,
            personId: input.personId,
          }),
        { discard: true },
      )
      const committed = yield* (yield* SpaceRulesService).commit({
        personId: input.personId,
        spaceId: input.spaceId,
        rules: {
          ...view.file,
          plugins: [...plugins],
          policies,
          ...(places === undefined ? {} : { places }),
        },
        author: { kind: "person" },
        base: { digest: view.revision.digest },
        skipAmbientDiagnostics: true,
        refreshRuntime: false,
        declarationsInBackground: true,
      })
      const waitsOnHolder = committed.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "space_rules.queued_at_holder" ||
          diagnostic.code === "space_rules.committed_at_holder",
      )
      if (!committed.applied && !waitsOnHolder)
        return yield* Effect.fail(
          new PluginInstallRefused({
            code: "invalid",
            message: `The Space's rules refused the plugin change: ${committed.diagnostics
              .filter((diagnostic) => diagnostic.severity === "error")
              .map((diagnostic) => diagnostic.message)
              .join(" ")}`,
          }),
        )
      if (committed.applied) yield* announceSpacePluginsChanged(space)
      return committed.view ?? view
    }).pipe(
      Effect.retry({
        times: 3,
        schedule: Schedule.exponential("100 millis"),
        while: (cause) =>
          cause instanceof SpaceRulesCommitError &&
          cause.code === "base_changed",
      }),
    )
    yield* loadedPluginCopies
    return changed
  })
}

export function collectUnpinnedPluginFolder(input: {
  readonly folderId: string
  readonly leftSpaceId: string
}) {
  return Effect.gen(function* () {
    const folders = yield* SpaceFolderRepository
    const rules = yield* SpaceRulesStore
    const folderId = decodeFolderId(input.folderId)
    const owner = yield* folders.ownerForFolder(folderId)
    const sharing = yield* folders.sharing(owner, folderId)
    let pinned = false
    for (const spaceId of new Set([
      sharing.spaceId,
      ...sharing.attachments.map((attachment) => attachment.spaceId),
    ])) {
      pinned = yield* rules.current(spaceId).pipe(
        Effect.map((view) =>
          view.file.plugins.some(
            (pin) =>
              pin.edited?.folder === input.folderId ||
              pin.folder === input.folderId,
          ),
        ),
        Effect.catchIf(
          (cause) => cause.code === "rules_missing",
          () => Effect.succeed(true),
        ),
      )
      if (pinned) break
    }
    if (!pinned) {
      const folder = yield* folders.get(owner, folderId)
      if (folder.status === "active")
        yield* folders.revoke(owner, {
          folderId,
          expectedGeneration: folder.generation,
          reason: "No Space pins this copy of the plugin any more.",
        })
    }
    yield* folders.detach(owner, {
      folderId,
      spaceId: decodeSpaceId(input.leftSpaceId),
    })
  })
}

export function homeSharedPins(input: {
  readonly spaceId: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    if ((yield* spaceStanders(database, input.spaceId)).length < 2) return 0
    const space = yield* readRulesSpace(database, input.spaceId)
    const view = yield* (yield* SpaceRulesStore).current(input.spaceId)
    const copies = yield* loadedPluginCopies
    const store = yield* boundPluginStore
    const moved: Array<SpacePluginPin> = []
    for (const pin of view.file.plugins) {
      const copy = copies.find(
        (plugin) =>
          plugin.pluginId === pin.id &&
          plugin.places.some((place) => place.spaceId === input.spaceId),
      )
      if (copy === undefined) continue
      if (pin.edited === undefined && store.listed(pin.id) !== undefined)
        continue
      if (pin.edited !== undefined) {
        const home = yield* database.db
          .select({ spaceId: outerSpaceFolders.spaceId })
          .from(outerSpaceFolders)
          .where(eq(outerSpaceFolders.folderId, pin.edited.folder))
          .get()
        if (home === undefined || home.spaceId === input.spaceId) continue
      }
      const imported = yield* importPluginVersion({
        owner: space.owner,
        homeSpaceId: input.spaceId,
        folder: copy.root,
        expectedChecksum: copy.checksum,
      })
      moved.push({
        ...pin,
        edited: {
          folder: imported.folder.folderId,
          version: imported.version.ref.versionId,
          checksum: imported.checksum,
        },
      })
    }
    if (moved.length > 0)
      yield* changeSpacePins({
        personId: input.personId,
        spaceId: input.spaceId,
        changes: moved.map((pin) => ({ kind: "pin" as const, pin })),
      })
    return moved.length
  })
}

export const retireUninstalledPlugin = (pluginId: string) =>
  Effect.serviceOption(PluginArtifactHost).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (host) =>
          host
            .retirePlugin({ pluginId })
            .pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning(
                      "An uninstalled plugin's processes could not be stopped; they stop when the Gateway restarts.",
                      { pluginId },
                      cause,
                    ),
              ),
            ),
      }),
    ),
  )

export const forgetPluginLoadFailures = (pluginId: string) =>
  Effect.serviceOption(PluginArtifactHost).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (host) => host.forgetLoadFailures(pluginId),
      }),
    ),
  )

export function makePluginEditableCopy(input: {
  readonly personId: string
  readonly space: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const person = personRef(input.personId)
    const spaces = yield* OuterSpacesRepository
    const held = yield* spaces.getUserSpace(person, input.space)
    const administered = yield* spaceAdministeredBy({
      person,
      spaceId: held?.id ?? input.space,
    })
    const view = yield* (yield* SpaceRulesStore).current(administered.id)
    if (!view.file.plugins.some((pin) => pin.id === input.pluginId))
      return yield* new PluginInstallRefused({
        code: "not_found",
        message: `${input.pluginId} is not turned on in ${administered.slug}, so there is nothing to copy for it there.`,
      })
    const copy = (yield* loadedPluginCopies).find(
      (plugin) =>
        plugin.pluginId === input.pluginId &&
        plugin.places.some((place) => place.spaceId === administered.id),
    )
    if (copy === undefined)
      return yield* new PluginInstallRefused({
        code: "unavailable",
        message: `${input.pluginId} has not loaded on this computer yet, so it cannot be copied from here.`,
      })
    const imported = yield* importPluginVersion({
      owner: administered.owner,
      homeSpaceId: administered.id,
      folder: copy.root,
      expectedChecksum: copy.checksum,
    })
    const attach = (yield* SpaceFolderRepository).attach(administered.owner, {
      folderId: imported.folder.folderId,
      spaceId: decodeSpaceId(administered.id),
    })
    yield* attach
    return {
      folderId: imported.folder.folderId,
      mentionHandle: imported.folder.mentionHandle,
      versionId: imported.version.ref.versionId,
      checksum: imported.checksum,
      spaceSlug: administered.slug,
    }
  }).pipe(
    Effect.mapError(
      refused("unavailable", "The plugin could not be copied for editing."),
    ),
  )
}

export function switchPinnedProvider(input: {
  readonly personId: string
  readonly spaceId: string
  readonly pluginId: string
  readonly providerId: string
  readonly on: boolean
  readonly options?: GatewayRecord | null
}) {
  return Effect.gen(function* () {
    const view = yield* (yield* SpaceRulesStore).current(input.spaceId)
    const pin = view.file.plugins.find(
      (candidate) => candidate.id === input.pluginId,
    )
    if (pin === undefined)
      return yield* Effect.fail(
        new PluginInstallRefused({
          code: "not_found",
          message: `This Space does not pin ${input.pluginId}.`,
        }),
      )
    const { options: heldOptions, ...rest } = pin
    const options =
      input.options === undefined ? heldOptions : (input.options ?? undefined)
    const switched: Types.Mutable<SpacePluginPin> = {
      ...rest,
      providers: { ...pin.providers, [input.providerId]: input.on },
    }
    if (options !== undefined) switched.options = options
    return yield* changeSpacePins({
      personId: input.personId,
      spaceId: input.spaceId,
      changes: [{ kind: "pin", pin: switched }],
    })
  })
}
