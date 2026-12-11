import type { SpaceOperationContext } from "@outer/gate"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { RUNTIME_EVENT_SPACE_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import {
  SpaceFolderError,
  SpaceFolderSpaceIdSchema,
  type SpaceFolderVersion,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import {
  SPACE_RULES_PATH,
  type SpaceDocument,
  type SpaceDocumentAsset,
  type SpaceDocumentAssetContent,
  type SpaceDocuments,
} from "@outer/gate/contracts/space-rules"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Cause, Data, Effect, Layer, Option, Schema, Stream } from "effect"
import { JournalReader } from "#outer/journal/read"
import {
  loadedPluginCopies,
  loadedPluginCopiesForTask,
} from "#outer/plugins/loaded-plugins-service"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import type { SpaceFolderListing } from "#outer/folders/space-folder-files"
import { createRuntimeEvent } from "#outer/runtime/events"
import { openDeclaredRoots, privateRootHides } from "#outer/spaces/default-root"
import { memberName } from "#outer/spaces/declared-root-law"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { publishToSpaceReaders } from "#outer/spaces/space-reader-events"
import * as Base64 from "effect/encoding/Base64"

export class SpaceDocumentsError extends Data.TaggedError(
  "SpaceDocumentsError",
)<{
  readonly code:
    | "space_missing"
    | "asset_missing"
    | "content_away"
    | "storage_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

export const spaceDocumentsErrorStatus = (error: SpaceDocumentsError) =>
  error.code === "storage_failed"
    ? 500
    : error.code === "content_away"
      ? 503
      : 404

const HISTORY_VERSIONS_READ = 50

const storageFailure = (message: string) => (cause: unknown) =>
  new SpaceDocumentsError({ code: "storage_failed", message, cause })

const folderReadFailure = (message: string) => (cause: unknown) =>
  cause instanceof SpaceFolderError && cause.code === "provider_unavailable"
    ? new SpaceDocumentsError({
        code: "content_away",
        message: cause.message,
        cause,
      })
    : storageFailure(message)(cause)

type DocumentFile = { readonly path: string; readonly digest: string }

function spaceDocumentsPlugin(input: {
  readonly spaceId: string
  readonly personId: string
}) {
  return loadedPluginCopiesForTask(input).pipe(
    Effect.map((plugins) => {
      for (const plugin of plugins) {
        const declared =
          plugin.artifact.contributions.contributes.spaceDocuments
        if (
          declared !== undefined &&
          plugin.places.some(
            (place) => !place.account && place.spaceId === input.spaceId,
          )
        )
          return {
            pluginId: plugin.pluginId,
            directory: declared.directory,
          }
      }
      return null
    }),
  )
}

function spaceDocumentsTaskId(input: {
  readonly spaceId: string
  readonly pluginId: string
  readonly viewer: string
}) {
  return openDeclaredRoots(input.spaceId).pipe(
    Effect.map((roots) => {
      const visible = roots.filter(
        (root) =>
          root.declaration.plugin === input.pluginId &&
          !privateRootHides({ root, viewer: input.viewer }),
      )
      return (
        visible.find((root) => root.declaration.withoutGoal === true)?.taskId ??
        null
      )
    }),
  )
}

function documentFiles(manifest: SpaceFolderListing, directory: string) {
  return manifest.entries.flatMap((entry): ReadonlyArray<DocumentFile> => {
    const path = entry.path
    return entry.kind === "file" &&
      path.startsWith(directory) &&
      path.endsWith(".md")
      ? [{ path: path.slice(directory.length), digest: entry.blobAddress }]
      : []
  })
}

const ASSET_MEDIA_TYPES = new Map([
  ["avif", "image/avif"],
  ["gif", "image/gif"],
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["png", "image/png"],
  ["svg", "image/svg+xml"],
  ["webp", "image/webp"],
])

const assetMediaType = (path: string) =>
  ASSET_MEDIA_TYPES.get(path.split(".").at(-1)?.toLowerCase() ?? "")

function documentAssets(manifest: SpaceFolderListing, directory: string) {
  return manifest.entries.flatMap(
    (entry): ReadonlyArray<SpaceDocumentAsset> => {
      const path = entry.path
      const mediaType = assetMediaType(path)
      return entry.kind === "file" &&
        path.startsWith(directory) &&
        mediaType !== undefined
        ? [
            {
              path: path.slice(directory.length),
              mediaType,
              digest: entry.blobAddress,
              sizeBytes: entry.byteLength,
            },
          ]
        : []
    },
  )
}

const digestsOf = (manifest: SpaceFolderListing, directory: string) =>
  new Map(
    documentFiles(manifest, directory).map((file) => [file.path, file.digest]),
  )

function lastChanges(input: {
  readonly owner: OwnerPrincipalRef
  readonly head: SpaceFolderListing
  readonly directory: string
}) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const changes = new Map<
      string,
      { readonly at: string; readonly taskId: string | null }
    >()
    const pending = digestsOf(input.head, input.directory)
    const changeOf = (manifest: SpaceFolderListing) => ({
      at: manifest.version.createdAt,
      taskId: manifest.version.producerTaskRef?.taskId ?? null,
    })
    let current = input.head
    for (
      let read = 0;
      read < HISTORY_VERSIONS_READ &&
      pending.size > 0 &&
      current.version.parentVersionRef !== null;
      read++
    ) {
      const parent = yield* repository
        .getVersion(input.owner, current.version.parentVersionRef.versionId)
        .pipe(
          Effect.flatMap(runtime.spaceFolderManifest),
          Effect.map(Option.some),
          Effect.catchIf(
            (cause) => cause.code === "provider_unavailable",
            () => Effect.succeedNone,
          ),
        )
      if (Option.isNone(parent)) break
      const before = digestsOf(parent.value, input.directory)
      for (const [path, digest] of pending)
        if (before.get(path) !== digest) {
          changes.set(path, changeOf(current))
          pending.delete(path)
        }
      current = parent.value
    }
    for (const path of pending.keys()) changes.set(path, changeOf(current))
    return changes
  })
}

function spaceFolderHead(spaceId: string, owner: OwnerPrincipalRef) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const folderPath = yield* repository.spaceFolder(
      Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(spaceId),
    )
    if (folderPath === null) return Option.none<SpaceFolderVersion>()
    return Option.some(yield* repository.head(owner, folderPath.folderId))
  })
}

function spacePeople(input: {
  readonly spaceId: string
  readonly viewer: string
}) {
  return Effect.gen(function* () {
    const rulesStore = yield* SpaceRulesStore
    const readers = yield* (yield* JournalReader).spaceReaders(input.spaceId)
    const ids = [
      ...new Set([
        input.viewer,
        ...readers.map((reader) => reader.contextIdentityId),
      ]),
    ]
    return yield* Effect.forEach(ids, (id) =>
      memberName({ rulesStore, member: id }).pipe(
        Effect.map((name) => ({
          id,
          name: name ?? null,
          isViewer: id === input.viewer,
        })),
      ),
    )
  })
}

export function readSpaceDocuments(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const space = yield* (yield* OuterSpacesRepository)
      .getUserSpace(input.context.actingPrincipal, input.spaceSlug)
      .pipe(Effect.mapError(storageFailure("The Space could not be read.")))
    if (space === null)
      return yield* new SpaceDocumentsError({
        code: "space_missing",
        message: `Space "${input.spaceSlug}" was not found.`,
      })
    const view = yield* (yield* SpaceRulesStore)
      .current(space.id)
      .pipe(
        Effect.mapError(storageFailure("The Space's rules could not be read.")),
      )
    const viewer = input.context.actingPrincipal.contextIdentityId
    const plugin = yield* spaceDocumentsPlugin({
      spaceId: space.id,
      personId: viewer,
    })
    const off = {
      spaceSlug: input.spaceSlug,
      enabled: false,
      directory: null,
      versionId: null,
      taskId: null,
      documents: [],
      assets: [],
      people: [],
    } satisfies SpaceDocuments
    if (plugin === null) return off
    const directory = plugin.directory
    const taskId = yield* spaceDocumentsTaskId({
      spaceId: space.id,
      pluginId: plugin.pluginId,
      viewer,
    }).pipe(
      Effect.mapError(
        storageFailure("The Space's documents task could not be read."),
      ),
    )
    const people = yield* spacePeople({ spaceId: space.id, viewer }).pipe(
      Effect.mapError(storageFailure("The Space's people could not be read.")),
    )
    const head = yield* spaceFolderHead(space.id, view.owner).pipe(
      Effect.mapError(storageFailure("The Space folder could not be read.")),
    )
    if (Option.isNone(head))
      return {
        ...off,
        enabled: true,
        directory,
        taskId,
        people,
      } satisfies SpaceDocuments
    const runtime = yield* SpaceFolderRuntimeService
    const manifest = yield* runtime
      .spaceFolderManifest(head.value)
      .pipe(
        Effect.mapError(
          folderReadFailure("The Space's documents could not be read."),
        ),
      )
    const documents = yield* Effect.gen(function* () {
      const changes = yield* lastChanges({
        owner: view.owner,
        head: manifest,
        directory,
      })
      return yield* Effect.forEach(documentFiles(manifest, directory), (file) =>
        runtime.spaceFolderText(file.digest, head.value).pipe(
          Effect.map(
            (content): SpaceDocument => ({
              path: file.path,
              content,
              updatedAt:
                changes.get(file.path)?.at ?? manifest.version.createdAt,
              updatedByTaskId: changes.get(file.path)?.taskId ?? null,
            }),
          ),
        ),
      )
    }).pipe(
      Effect.mapError(
        folderReadFailure("The Space's documents could not be read."),
      ),
    )
    return {
      spaceSlug: input.spaceSlug,
      enabled: true,
      directory,
      versionId: head.value.ref.versionId,
      taskId,
      documents,
      assets: documentAssets(manifest, directory),
      people,
    } satisfies SpaceDocuments
  })
}

export function readSpaceDocumentAsset(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
  readonly path: string
}) {
  return Effect.gen(function* () {
    const missing = new SpaceDocumentsError({
      code: "asset_missing",
      message: `The documents have no image at "${input.path}".`,
    })
    const space = yield* (yield* OuterSpacesRepository)
      .getUserSpace(input.context.actingPrincipal, input.spaceSlug)
      .pipe(Effect.mapError(storageFailure("The Space could not be read.")))
    if (space === null)
      return yield* new SpaceDocumentsError({
        code: "space_missing",
        message: `Space "${input.spaceSlug}" was not found.`,
      })
    const plugin = yield* spaceDocumentsPlugin({
      spaceId: space.id,
      personId: input.context.actingPrincipal.contextIdentityId,
    })
    if (plugin === null) return yield* missing
    const directory = plugin.directory
    const view = yield* (yield* SpaceRulesStore)
      .current(space.id)
      .pipe(
        Effect.mapError(storageFailure("The Space's rules could not be read.")),
      )
    const head = yield* spaceFolderHead(space.id, view.owner).pipe(
      Effect.mapError(storageFailure("The Space folder could not be read.")),
    )
    if (Option.isNone(head)) return yield* missing
    const runtime = yield* SpaceFolderRuntimeService
    const manifest = yield* runtime
      .spaceFolderManifest(head.value)
      .pipe(
        Effect.mapError(
          folderReadFailure("The Space folder could not be read."),
        ),
      )
    const asset = documentAssets(manifest, directory).find(
      (candidate) => candidate.path === input.path,
    )
    if (asset === undefined) return yield* missing
    const bytes = yield* runtime
      .spaceFolderBytes(asset.digest, head.value)
      .pipe(Effect.mapError(folderReadFailure("The image could not be read.")))
    return {
      ...asset,
      dataBase64: Base64.encode(bytes),
    } satisfies SpaceDocumentAssetContent
  })
}

function watchedDigests(
  manifest: SpaceFolderListing,
  directories: ReadonlyArray<string>,
) {
  return new Map(
    manifest.entries.flatMap((entry) => {
      const path = entry.path
      return entry.kind === "file" &&
        (path.endsWith(".md") || assetMediaType(path) !== undefined) &&
        directories.some((directory) => path.startsWith(directory))
        ? [[path, entry.blobAddress] as const]
        : []
    }),
  )
}

function documentsChanged(input: {
  readonly owner: OwnerPrincipalRef
  readonly versionId: string
  readonly parentVersionId: string | null
  readonly directories: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const versionOf = (versionId: string) =>
      repository.getVersion(
        input.owner,
        Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(versionId),
      )
    const afterVersion = yield* versionOf(input.versionId)
    const afterManifest = yield* runtime.spaceFolderManifest(afterVersion)
    const after = watchedDigests(afterManifest, input.directories)
    if (input.parentVersionId === null) return after.size > 0
    const beforeVersion = yield* versionOf(input.parentVersionId)
    const beforeManifest = yield* runtime.spaceFolderManifest(beforeVersion)
    const before = watchedDigests(beforeManifest, input.directories)
    if (
      after.size !== before.size ||
      [...after].some(([path, digest]) => before.get(path) !== digest)
    )
      return true
    const rulesBefore = rulesDigest(beforeManifest)
    const rulesAfter = rulesDigest(afterManifest)
    if (rulesBefore === rulesAfter) return false
    const partOf = (digest: string | undefined, version: typeof afterVersion) =>
      digest === undefined
        ? Effect.succeed("")
        : runtime
            .spaceFolderText(digest, version)
            .pipe(Effect.map(documentsPartOfRules))
    return (
      (yield* partOf(rulesBefore, beforeVersion)) !==
      (yield* partOf(rulesAfter, afterVersion))
    )
  })
}

const rulesDigest = (manifest: SpaceFolderListing) =>
  manifest.entries.flatMap((entry) =>
    entry.kind === "file" && entry.path === SPACE_RULES_PATH
      ? [entry.blobAddress]
      : [],
  )[0]

const RulesPartsReadByDocumentsSchema = Schema.fromJsonString(
  Schema.Struct({
    plugins: Schema.optional(Schema.Json),
    person: Schema.optional(Schema.Json),
  }),
)

const documentsPartOfRules = (text: string) =>
  Option.match(
    Schema.decodeUnknownOption(RulesPartsReadByDocumentsSchema)(text),
    {
      onNone: () => text,
      onSome: (parts) =>
        canonicalJson({
          plugins: parts.plugins ?? null,
          person: parts.person ?? null,
        }),
    },
  )

export const spaceDocumentsAnnouncerLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const bus = yield* Effect.serviceOption(GatewayEventBus)
    if (Option.isNone(bus)) return
    const reader = yield* JournalReader
    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const rulesStore = yield* SpaceRulesStore
    const heads = yield* openFolderHeadHub(database)
    yield* Stream.fromPubSub(heads).pipe(
      Stream.runForEach((change) =>
        Effect.gen(function* () {
          const folderPath = yield* repository.spaceFolder(
            Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(change.spaceId),
          )
          if (folderPath === null || folderPath.folderId !== change.folderId)
            return
          const directories = [
            ...new Set(
              (yield* loadedPluginCopies).flatMap((plugin) => {
                const declared =
                  plugin.artifact.contributions.contributes.spaceDocuments
                return declared === undefined ? [] : [declared.directory]
              }),
            ),
          ]
          if (directories.length === 0) return
          const view = yield* rulesStore.current(change.spaceId)
          const changed = yield* documentsChanged({
            owner: view.owner,
            versionId: change.versionId,
            parentVersionId: change.parentVersionId,
            directories,
          })
          if (!changed) return
          yield* publishToSpaceReaders({
            reader,
            bus: bus.value,
            space: { spaceId: change.spaceId },
            event: ({ personId, spaceId }) =>
              createRuntimeEvent({
                personId,
                type: RUNTIME_EVENT_SPACE_CHANGED,
                source: "space-documents",
                spaceId,
                properties: { spaceId, documents: true },
              }),
          })
        }).pipe(
          Effect.provideService(SpaceFolderRepository, repository),
          Effect.provideService(SpaceFolderRuntimeService, runtime),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A change to a Space's documents was not announced; it shows on the next read.",
                  { spaceId: change.spaceId, cause },
                ),
          ),
        ),
      ),
      Effect.forkScoped,
    )
  }),
)
