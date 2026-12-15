import type { SpaceOperationContext } from "@outer/gate"
import { personRef } from "@outer/gate/contracts/context-identity"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { RUNTIME_EVENT_SPACE_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import {
  SpaceFolderError,
  SpaceFolderIdSchema,
  SpaceFolderSpaceIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import {
  SPACE_RULES_PATH,
  SpaceViewPageIdSchema,
  type SpacePluginView,
  type SpacePluginViewPage,
  type SpacePluginViews,
  type SpacePluginViewSummary,
  type SpaceViewContribution,
} from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { decodeAdmittedUiDocument } from "@outer/services/ui-document"
import {
  Cause,
  Data,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  Stream,
} from "effect"
import { JournalReader } from "#outer/journal/read"
import {
  loadedPluginCopies,
  loadedPluginCopiesForTask,
} from "#outer/plugins/loaded-plugins-service"
import { pluginNotesMentionHandle } from "#outer/plugins/plugin-data"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  manifestAddressOf,
  type SpaceFolderListing,
} from "#outer/folders/space-folder-files"
import { createRuntimeEvent } from "#outer/runtime/events"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { publishToSpaceReaders } from "#outer/spaces/space-reader-events"

export class SpacePluginViewsError extends Data.TaggedError(
  "SpacePluginViewsError",
)<{
  readonly code:
    | "space_missing"
    | "view_missing"
    | "page_missing"
    | "content_away"
    | "storage_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

export const spacePluginViewsErrorStatus = (error: SpacePluginViewsError) =>
  error.code === "storage_failed"
    ? 500
    : error.code === "content_away"
      ? 503
      : 404

const storageFailure = (message: string) => (cause: unknown) =>
  new SpacePluginViewsError({ code: "storage_failed", message, cause })

type DeclaredView = {
  readonly pluginId: string
  readonly view: SpaceViewContribution
}

type ViewFile = { readonly digest: string; readonly content: string }

const LAYOUT_KINDS: ReadonlySet<unknown> = new Set([
  "stack",
  "row",
  "group",
  "grid",
  "metric_table",
  "page_link",
])

const JsonText = Schema.fromJsonString(Schema.Json)

const holdsNodes = (node: unknown): boolean => {
  if (!Predicate.isObject(node) || !Predicate.hasProperty(node, "kind"))
    return false
  if (node.kind === "split")
    return (
      (Predicate.hasProperty(node, "main") &&
        Array.isArray(node.main) &&
        node.main.some(holdsNodes)) ||
      (Predicate.hasProperty(node, "aside") &&
        Array.isArray(node.aside) &&
        node.aside.some(holdsNodes))
    )
  if (!LAYOUT_KINDS.has(node.kind)) return true
  return (
    Predicate.hasProperty(node, "children") &&
    Array.isArray(node.children) &&
    node.children.some(holdsNodes)
  )
}

function viewDocument(input: {
  readonly pluginId: string
  readonly content: string
}) {
  return Effect.gen(function* () {
    if (input.content.trim().length === 0) return Option.none()
    const parsed = Schema.decodeUnknownOption(JsonText)(input.content)
    if (Option.isNone(parsed)) {
      yield* Effect.logWarning(
        "A plugin's Space view file is not JSON; the view is not shown.",
        { pluginId: input.pluginId },
      )
      return Option.none()
    }
    const document = parsed.value
    if (
      !Predicate.isObject(document) ||
      !Predicate.hasProperty(document, "root") ||
      !holdsNodes(document.root)
    )
      return Option.none()
    return yield* Effect.try({
      try: () => decodeAdmittedUiDocument({ document, admittedActions: [] }),
      catch: (cause) => cause,
    }).pipe(
      Effect.as(Option.some(document)),
      Effect.catch((cause) =>
        Effect.logWarning(
          "A plugin's Space view file is not an outer.ui-document that only shows; the view is not shown.",
          { pluginId: input.pluginId, cause: String(cause) },
        ).pipe(Effect.as(Option.none())),
      ),
    )
  })
}

function declaredViews(input: {
  readonly spaceId: string
  readonly personId: string
}) {
  return loadedPluginCopiesForTask(input).pipe(
    Effect.map((plugins) =>
      plugins
        .flatMap((plugin): ReadonlyArray<DeclaredView> => {
          const view = plugin.artifact.contributions.contributes.spaceView
          return view !== undefined &&
            plugin.places.some(
              (place) => !place.account && place.spaceId === input.spaceId,
            )
            ? [{ pluginId: plugin.pluginId, view }]
            : []
        })
        .sort(
          (left, right) =>
            left.view.label.localeCompare(right.view.label) ||
            left.pluginId.localeCompare(right.pluginId),
        ),
    ),
  )
}

function viewFile(input: {
  readonly owner: OwnerPrincipalRef
  readonly viewer: string
  readonly spaceId: string
  readonly declared: DeclaredView
  readonly path: string
}) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const handle = pluginNotesMentionHandle(input.declared.pluginId)
    const folders = yield* repository.list(input.owner, {
      spaceId: Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
        input.spaceId,
      ),
    })
    const folder = folders.find(
      (candidate) => candidate.mentionHandle === handle,
    )
    if (folder === undefined) return Option.none<ViewFile>()
    const actor = personRef(input.viewer)
    if (
      !ownerPrincipalRefsEqual(input.owner, actor) &&
      (yield* repository
        .assertNotRestricted(actor, folder.folderId)
        .pipe(Effect.isFailure))
    )
      return Option.none<ViewFile>()
    const head = yield* repository.head(input.owner, folder.folderId)
    yield* Option.match(manifestAddressOf(head), {
      onNone: () => Effect.void,
      onSome: (manifestAddress) =>
        runtime.ensureManifestContent({
          spaceId: folder.spaceId,
          folderId: folder.folderId,
          manifestAddress,
          preferPairId: null,
        }),
    })
    const file = yield* runtime.spaceFolderFile({
      version: head,
      path: input.path,
    })
    return file === null
      ? Option.none<ViewFile>()
      : Option.some({
          digest: file.contentDigest,
          content: file.content,
        })
  })
}

function shownView(input: {
  readonly owner: OwnerPrincipalRef
  readonly viewer: string
  readonly spaceId: string
  readonly declared: DeclaredView
}) {
  return Effect.gen(function* () {
    const file = yield* viewFile({ ...input, path: input.declared.view.path })
    if (Option.isNone(file)) return Option.none()
    const document = yield* viewDocument({
      pluginId: input.declared.pluginId,
      content: file.value.content,
    })
    if (Option.isNone(document)) return Option.none()
    const summary: SpacePluginViewSummary = {
      pluginId: input.declared.pluginId,
      label: input.declared.view.label,
      icon: input.declared.view.icon,
      ...(input.declared.view.description === undefined
        ? {}
        : { description: input.declared.view.description }),
      digest: file.value.digest,
    }
    return Option.some({ summary, document: document.value })
  })
}

function spaceOf(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const space = yield* (yield* OuterSpacesRepository)
      .getUserSpace(input.context.actingPrincipal, input.spaceSlug)
      .pipe(Effect.mapError(storageFailure("The Space could not be read.")))
    if (space === null)
      return yield* new SpacePluginViewsError({
        code: "space_missing",
        message: `Space "${input.spaceSlug}" was not found.`,
      })
    const rules = yield* (yield* SpaceRulesStore)
      .current(space.id)
      .pipe(
        Effect.mapError(storageFailure("The Space's rules could not be read.")),
      )
    return { spaceId: space.id, owner: rules.owner }
  })
}

export function readSpacePluginViews(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const { spaceId, owner } = yield* spaceOf(input)
    const viewer = input.context.actingPrincipal.contextIdentityId
    const declared = yield* declaredViews({ spaceId, personId: viewer })
    const views = yield* Effect.forEach(declared, (entry) =>
      shownView({ owner, viewer, spaceId, declared: entry }).pipe(
        Effect.catch((cause) =>
          (cause instanceof SpaceFolderError &&
          cause.code === "provider_unavailable"
            ? Effect.logDebug(
                "A plugin's Space view is still arriving at this computer; it is left out of the list until its files are here.",
                { pluginId: entry.pluginId, cause },
              )
            : Effect.logWarning(
                "A plugin's Space view could not be read; it is left out of the list until the next read.",
                { pluginId: entry.pluginId, cause },
              )
          ).pipe(Effect.as(Option.none())),
        ),
      ),
    )
    return {
      spaceSlug: input.spaceSlug,
      views: views.flatMap((view) =>
        Option.isSome(view) ? [view.value.summary] : [],
      ),
    } satisfies SpacePluginViews
  })
}

export function readSpacePluginView(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const { spaceId, owner } = yield* spaceOf(input)
    const viewer = input.context.actingPrincipal.contextIdentityId
    const missing = new SpacePluginViewsError({
      code: "view_missing",
      message: `The Space has no view of "${input.pluginId}" to show.`,
    })
    const declared = (yield* declaredViews({
      spaceId,
      personId: viewer,
    })).find((entry) => entry.pluginId === input.pluginId)
    if (declared === undefined) return yield* missing
    const shown = yield* shownView({ owner, viewer, spaceId, declared }).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError &&
        cause.code === "provider_unavailable"
          ? new SpacePluginViewsError({
              code: "content_away",
              message: cause.message,
              cause,
            })
          : storageFailure("The plugin's view could not be read.")(cause),
      ),
    )
    if (Option.isNone(shown)) return yield* missing
    return {
      ...shown.value.summary,
      spaceSlug: input.spaceSlug,
      document: shown.value.document,
    } satisfies SpacePluginView
  })
}

export function readSpacePluginViewPage(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
  readonly pluginId: string
  readonly pageId: string
}) {
  return Effect.gen(function* () {
    const { spaceId, owner } = yield* spaceOf(input)
    const viewer = input.context.actingPrincipal.contextIdentityId
    const declared = (yield* declaredViews({
      spaceId,
      personId: viewer,
    })).find((entry) => entry.pluginId === input.pluginId)
    if (declared === undefined)
      return yield* new SpacePluginViewsError({
        code: "view_missing",
        message: `The Space has no view of "${input.pluginId}" to show.`,
      })
    const missing = new SpacePluginViewsError({
      code: "page_missing",
      message: `The view of "${input.pluginId}" has no page "${input.pageId}" to show.`,
    })
    const pages = declared.view.pages
    if (
      pages === undefined ||
      Option.isNone(
        Schema.decodeUnknownOption(SpaceViewPageIdSchema)(input.pageId),
      )
    )
      return yield* missing
    const awayOrFailed = (cause: unknown) =>
      cause instanceof SpaceFolderError && cause.code === "provider_unavailable"
        ? new SpacePluginViewsError({
            code: "content_away",
            message: cause.message,
            cause,
          })
        : storageFailure("The plugin's view page could not be read.")(cause)
    const file = yield* viewFile({
      owner,
      viewer,
      spaceId,
      declared,
      path: `${pages.replace(/\/+$/u, "")}/${input.pageId}.json`,
    }).pipe(Effect.mapError(awayOrFailed))
    if (Option.isNone(file)) return yield* missing
    const document = yield* viewDocument({
      pluginId: declared.pluginId,
      content: file.value.content,
    })
    if (Option.isNone(document)) return yield* missing
    return {
      pluginId: declared.pluginId,
      label: declared.view.label,
      icon: declared.view.icon,
      spaceSlug: input.spaceSlug,
      pageId: input.pageId,
      digest: file.value.digest,
      document: document.value,
    } satisfies SpacePluginViewPage
  })
}

const rulesDigest = (manifest: SpaceFolderListing) =>
  manifest.entries.flatMap((entry) =>
    entry.kind === "file" && entry.path === SPACE_RULES_PATH
      ? [entry.blobAddress]
      : [],
  )[0]

function rulesChanged(input: {
  readonly owner: OwnerPrincipalRef
  readonly versionId: string
  readonly parentVersionId: string | null
}) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const digestAt = (versionId: string) =>
      repository
        .getVersion(
          input.owner,
          Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(versionId),
        )
        .pipe(
          Effect.flatMap(runtime.spaceFolderManifest),
          Effect.map(rulesDigest),
        )
    const after = yield* digestAt(input.versionId)
    if (input.parentVersionId === null) return after !== undefined
    return after !== (yield* digestAt(input.parentVersionId))
  })
}

export const spacePluginViewsAnnouncerLayer = Layer.effectDiscard(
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
          const handles = new Set(
            (yield* loadedPluginCopies).flatMap((plugin) =>
              plugin.artifact.contributions.contributes.spaceView === undefined
                ? []
                : [pluginNotesMentionHandle(plugin.pluginId)],
            ),
          )
          if (handles.size === 0) return
          const spaceId = Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
            change.spaceId,
          )
          const owner = (yield* rulesStore.current(change.spaceId)).owner
          const spaceFolder = yield* repository.spaceFolder(spaceId)
          const changed =
            spaceFolder !== null && spaceFolder.folderId === change.folderId
              ? yield* rulesChanged({
                  owner,
                  versionId: change.versionId,
                  parentVersionId: change.parentVersionId,
                })
              : handles.has(
                  (yield* repository.get(
                    owner,
                    Schema.decodeUnknownSync(SpaceFolderIdSchema)(
                      change.folderId,
                    ),
                  )).mentionHandle ?? "",
                )
          if (!changed) return
          yield* publishToSpaceReaders({
            reader,
            bus: bus.value,
            space: { spaceId: change.spaceId },
            event: ({ personId, spaceId: readerSpaceId }) =>
              createRuntimeEvent({
                personId,
                type: RUNTIME_EVENT_SPACE_CHANGED,
                source: "space-plugin-views",
                spaceId: readerSpaceId,
                properties: { spaceId: readerSpaceId, pluginViews: true },
              }),
          })
        }).pipe(
          Effect.provideService(SpaceFolderRepository, repository),
          Effect.provideService(SpaceFolderRuntimeService, runtime),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A change to a plugin's Space view was not announced; it shows on the next read.",
                  { spaceId: change.spaceId, cause },
                ),
          ),
        ),
      ),
      Effect.forkScoped,
    )
  }),
)
