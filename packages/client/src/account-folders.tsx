import { FolderAccessDetails, folderUses } from "#folder-access"
import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  AttachFolderDialog,
  Button,
  CreateFolderDialog,
  FolderSyncDialog,
  IconButton,
  LogoLoader,
  MarketplacePage,
  RenameFolderDialog,
  FolderTable,
  SectionSidebar,
  type FolderSyncAuthority,
  type FolderSyncInspection,
} from "@outer/ui-react"
import { FOLDER_UPLOAD_KIND_ID } from "@outer/gate/contracts/folder-upload"
import { folderNameKey } from "@outer/gate/contracts/account-folders"
import { Effect } from "effect"
import { type ComponentProps, type ReactNode, useRef, useState } from "react"
import {
  folderPackOf,
  folderPickingSupported,
  type FolderUploadSelection,
  selectionFromDrop,
  stopFolderUpload,
  uploadSourceStateOf,
  useFolderUploadPick,
} from "#internal/folder-upload"
import { SpaceExecutionSettingsResource } from "#internal/space-thread"

import { installedDesktopShellBridge } from "#internal/desktop-shell-bridge"
import { ArtifactViewerHost } from "#artifact-viewer-host"
import { DocumentPreviewHost } from "#document-preview-host"
import { OuterFolderContentsExplorer } from "#folder-explorer"
import { formatModifiedDate } from "#internal/folder-explorer-store"
import type { SpaceThreadAttachment } from "#internal/space-thread-contract"
import {
  AccountFoldersResource,
  ChooseCreationFolderAction,
  CreationCatalogResource,
  FolderAttachAction,
  FolderAuthoritySetAction,
  FolderMirrorBindAction,
  FolderMirrorInspectAction,
  FolderMirrorSyncAction,
  FolderMirrorUnbindAction,
  FolderMirrorUpdateAction,
  FolderMirrorsResource,
  FolderRemoveAction,
  FolderRenameAction,
  FolderUploadProgressResource,
  RevealPathAction,
  UploadFolderAction,
  type AccountFolderEntry,
  type AccountFolderList,
} from "#creation-data"

export const ALL_FOLDER_KINDS = "all"

const OWNERSHIP = [
  { id: "all", label: "All" },
  { id: "yours", label: "Yours" },
  { id: "shared", label: "Shared with you" },
] as const

type Ownership = (typeof OWNERSHIP)[number]["id"]

const isOwnership = (id: string): id is Ownership =>
  OWNERSHIP.some((option) => option.id === id)

const kindsOf = (folders: ReadonlyArray<AccountFolderEntry>) =>
  [...new Set(folders.map((folder) => folder.kind))].sort((left, right) =>
    left.localeCompare(right),
  )

const spaceSummary = (
  folder: AccountFolderEntry,
  list: AccountFolderList | undefined,
) => {
  if (!list) return ""
  const names = folderUses(folder, list).map((entry) => entry.space.displayName)
  if (names.length === 0) return "Not in a Space"
  return names.length <= 2 ? names.join(", ") : String(names.length) + " Spaces"
}

export const takenFolderName =
  (folders: ReadonlyArray<AccountFolderEntry>) => (name: string) => {
    const key = folderNameKey(name)
    const taken =
      key === ""
        ? undefined
        : folders.find(
            (folder) =>
              folder.owned &&
              folder.preparation?.state !== "failed" &&
              folderNameKey(folder.displayName) === key,
          )
    return taken === undefined
      ? undefined
      : `You already have a folder named ${taken.displayName}. Choose another name.`
  }

const addedLabel = (addedAt: string, seconds: boolean) =>
  `Added ${new Date(addedAt).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" as const } : {}),
  })}`

const addedNote = (
  folder: AccountFolderEntry,
  folders: ReadonlyArray<AccountFolderEntry>,
) => {
  const key = folderNameKey(folder.displayName)
  const named = folders.filter(
    (other) => folderNameKey(other.displayName) === key,
  )
  if (named.length < 2 || folder.addedAt === undefined) return undefined
  const minutes = named.map((other) =>
    other.addedAt === undefined ? "" : addedLabel(other.addedAt, false),
  )
  return addedLabel(folder.addedAt, new Set(minutes).size < minutes.length)
}

export const folderSyncModeSummary = (folder: AccountFolderEntry): string => {
  if (folder.authority?.kind === "computer") return "Direct on one computer"
  if (folder.authority?.kind === "remote") return "Git remote"
  if ((folder.syncedComputerCount ?? 0) > 1)
    return `Synced on ${folder.syncedComputerCount} computers`
  if ((folder.syncedComputerCount ?? 0) === 1) return "Synced on 1 computer"
  return "Synced across your computers"
}

const modeNote = (folder: AccountFolderEntry): string | undefined => {
  if (folder.authority?.kind === "computer") return "Direct on one computer"
  if (folder.authority?.kind === "remote") return "Git remote"
  if ((folder.syncedComputerCount ?? 0) > 1)
    return `Synced on ${folder.syncedComputerCount} computers`
  if (
    (folder.syncedComputerCount ?? 0) === 1 ||
    folder.authority?.kind === "lead"
  )
    return "Synced"
  return undefined
}

const folderRowNote = (
  folder: AccountFolderEntry,
  folders: ReadonlyArray<AccountFolderEntry>,
) => {
  const parts = [modeNote(folder), addedNote(folder, folders)].filter(
    (part): part is string => part !== undefined,
  )
  return parts.length === 0 ? undefined : parts.join(" · ")
}

const deletionDetail = (folder: AccountFolderEntry) =>
  folder.folder === true || folder.localFolder !== undefined
    ? "It leaves every Space it's in, and Tasks can no longer use it. Any synced folders on your computers stay where they are."
    : "It leaves every Space it's in, and Tasks can no longer use it. This can't be undone."

const useAccountFolders = (view: "list" | "details" | "hidden" = "list") => {
  const listed = useResource(AccountFoldersResource, {
    version: 1,
    details: view === "details",
    hidden: view === "hidden",
  })
  return {
    list:
      listed.status === "ready" || listed.status === "refreshing"
        ? listed.value
        : undefined,
    failed: listed.status === "failed",
  }
}

export function OuterAccountFoldersSidebar(props: {
  readonly selectedKind: string
  readonly onSelectKind: (kind: string) => void
  readonly titlebarInset?: boolean
  readonly width?: number
}) {
  const [filter, setFilter] = useState("")
  const folders = useAccountFolders("details").list?.folders ?? []
  const kinds = kindsOf(folders)
  return (
    <SectionSidebar
      title="Folders"
      groups={[
        {
          id: "kinds",
          items: [
            { id: ALL_FOLDER_KINDS, label: "All", icon: "grid" },
            ...kinds.map((kind) => ({
              id: kind,
              label: kind,
              icon: "folder" as const,
            })),
          ],
        },
      ]}
      selectedId={
        kinds.includes(props.selectedKind)
          ? props.selectedKind
          : ALL_FOLDER_KINDS
      }
      onSelect={props.onSelectKind}
      search={{
        label: "Search folders",
        value: filter,
        onValueChange: setFilter,
      }}
      titlebarInset={props.titlebarInset}
      width={props.width}
    />
  )
}

export function OuterAccountFolders(props: {
  readonly listOpen: boolean
  readonly attachSpaceSlug?: string
  readonly kind: string
  readonly onCreateFolder: () => void
  readonly onDropFiles?:
    | ((selection: FolderUploadSelection) => void)
    | undefined
  readonly onCloseAttach: () => void
}) {
  const [dropFailure, setDropFailure] = useState<string>()
  const { onDropFiles } = props
  const dropFiles =
    onDropFiles === undefined
      ? undefined
      : (transfer: DataTransfer) => {
          const reading = selectionFromDrop(transfer)
          setDropFailure(undefined)
          void Effect.runPromise(
            reading.pipe(
              Effect.match({
                onSuccess: onDropFiles,
                onFailure: (failure) => setDropFailure(failure.message),
              }),
            ),
          )
        }
  const [attaching, setAttaching] = useState<string>()
  const [exploringFolderId, setExploringFolderId] = useState<string>()
  const [explorerQuery, setExplorerQuery] = useState("")
  const [filesShown, setFilesShown] = useState<boolean>()
  const [previewingFile, setPreviewingFile] = useState<{
    readonly attachment: SpaceThreadAttachment
    readonly meta?: string
    readonly origin?: HTMLElement
  }>()
  const [syncing, setSyncing] = useState<string>()
  const [confirming, setConfirming] = useState<string>()
  const [renaming, setRenaming] = useState<{
    readonly folderId: string
    readonly before: unknown
  }>()
  const [query, setQuery] = useState("")
  const [unattachedOnly, setUnattachedOnly] = useState(false)
  const [ownership, setOwnership] = useState<Ownership>("all")
  const { list, failed } = useAccountFolders(
    props.listOpen || props.attachSpaceSlug !== undefined
      ? "details"
      : "hidden",
  )
  const attach = useAction(FolderAttachAction)
  const remove = useAction(FolderRemoveAction)
  const reveal = useAction(RevealPathAction)
  const rename = useAction(FolderRenameAction)
  const renameLatest = rename.state.latest
  const renamePending =
    rename.state.active.length > 0 || rename.state.queued.length > 0
  if (
    renaming !== undefined &&
    renameLatest !== renaming.before &&
    renameLatest._tag === "succeeded" &&
    !renamePending
  )
    setRenaming(undefined)
  const revealLabel = installedDesktopShellBridge()?.pathReveal?.label
  const [seen, setSeen] = useState({
    attach: attach.state.latest,
    remove: remove.state.latest,
  })
  const attachFinished =
    attach.state.latest !== seen.attach &&
    attach.state.latest._tag === "succeeded"
  const removeFinished =
    remove.state.latest !== seen.remove &&
    remove.state.latest._tag === "succeeded"
  const told = useRef<unknown>(undefined)
  if (attachFinished || removeFinished) {
    const finished = attachFinished ? attach.state.latest : remove.state.latest
    setSeen({ attach: attach.state.latest, remove: remove.state.latest })
    if (attachFinished) setAttaching(undefined)
    // onCloseAttach updates the route, which must not change while this
    // component renders, so it runs just after this render, once per
    // finished attachment.
    const { onCloseAttach } = props
    if (attachFinished && props.attachSpaceSlug !== undefined)
      Effect.runFork(
        Effect.yieldNow.pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (told.current === finished) return
              told.current = finished
              onCloseAttach()
            }),
          ),
        ),
      )
  }
  const pending =
    attach.state.active.length > 0 ||
    attach.state.queued.length > 0 ||
    remove.state.active.length > 0 ||
    remove.state.queued.length > 0
  const attachSpace = list?.spaces.find(
    (space) => space.slug === props.attachSpaceSlug,
  )
  const attachOpen =
    props.attachSpaceSlug !== undefined ||
    (props.listOpen && attaching !== undefined)
  const failure = (
    latest: typeof attach.state.latest | typeof remove.state.latest,
    previous: typeof attach.state.latest | typeof remove.state.latest,
  ) =>
    latest !== previous && latest._tag === "expected-failure"
      ? latest.presentation.label
      : undefined
  const folders = list?.folders ?? []
  const renamed =
    renaming === undefined
      ? undefined
      : folders.find((folder) => folder.folderId === renaming.folderId)
  const syncedFolder =
    syncing === undefined
      ? undefined
      : folders.find((folder) => folder.folderId === syncing)
  const exploringFolder =
    exploringFolderId === undefined
      ? undefined
      : folders.find((folder) => folder.folderId === exploringFolderId)
  const browsable =
    exploringFolder !== undefined &&
    (!exploringFolder.boundOnly ||
      (exploringFolder.mode === "volume" && exploringFolder.owned))
  const filesOpen =
    browsable && (filesShown ?? exploringFolder.boundOnly !== true)
  const openFolder = (folderId: string) => {
    setExplorerQuery("")
    setFilesShown(undefined)
    setExploringFolderId(folderId)
  }
  const unattachedFolder = (folder: AccountFolderEntry) =>
    list !== undefined && folderUses(folder, list).length === 0
  const kinds = kindsOf(folders)
  const shownKind = kinds.includes(props.kind) ? props.kind : ALL_FOLDER_KINDS
  const needle = query.trim().toLowerCase()
  const shown = folders
    .filter(
      (folder) =>
        (shownKind === ALL_FOLDER_KINDS || folder.kind === shownKind) &&
        (!unattachedOnly || unattachedFolder(folder)) &&
        (ownership === "all" || (ownership === "yours") === folder.owned) &&
        (needle.length === 0 ||
          folder.displayName.toLowerCase().includes(needle) ||
          folder.kind.toLowerCase().includes(needle)),
    )
    .sort((left, right) => left.displayName.localeCompare(right.displayName))
  const unattached = folders.filter(unattachedFolder).length
  const openAttach = (folderId: string) => {
    setSeen({ attach: attach.state.latest, remove: remove.state.latest })
    setAttaching(folderId)
  }
  const revealItem = (path: string | undefined) =>
    revealLabel === undefined || path === undefined
      ? []
      : [
          {
            id: "reveal",
            label: revealLabel,
            icon: "folder" as const,
            onPress: () => reveal.execute({ path }),
          },
        ]
  const rowFailure =
    dropFailure ??
    failure(remove.state.latest, seen.remove) ??
    (reveal.state.latest._tag === "expected-failure"
      ? reveal.state.latest.presentation.label
      : undefined)
  return (
    <>
      {props.listOpen ? (
        list === undefined && !failed ? (
          <LogoLoader label="Loading folders" cover />
        ) : exploringFolder !== undefined ? (
          <MarketplacePage
            title={exploringFolder.displayName}
            search={
              filesOpen
                ? undefined
                : {
                    label: "Filter Spaces and computers",
                    value: explorerQuery,
                    onValueChange: setExplorerQuery,
                  }
            }
            action={
              <>
                {exploringFolder.boundOnly ? null : (
                  <Button
                    variant="native"
                    disabled={pending}
                    onPress={() => openAttach(exploringFolder.folderId)}
                  >
                    Edit Spaces
                  </Button>
                )}
                <Button
                  variant="native"
                  onPress={() => {
                    setExplorerQuery("")
                    setExploringFolderId(undefined)
                  }}
                >
                  Back to Folders
                </Button>
                {browsable ? (
                  <IconButton
                    native
                    icon="sidebar-right"
                    label={filesOpen ? "Hide files" : "Show files"}
                    pressed={filesOpen}
                    onPress={() => {
                      setExplorerQuery("")
                      setFilesShown(!filesOpen)
                    }}
                  />
                ) : null}
              </>
            }
            side={
              filesOpen
                ? {
                    label: `Files in ${exploringFolder.displayName}`,
                    content: (
                      <OuterFolderContentsExplorer
                        key={exploringFolder.folderId}
                        variant="full"
                        folder={{
                          id: exploringFolder.folderId,
                          name: exploringFolder.displayName,
                          kind: exploringFolder.kind,
                          writable:
                            exploringFolder.kind === "Managed folder" &&
                            exploringFolder.owned &&
                            exploringFolder.preparation === undefined,
                        }}
                        onOpenFolderSettings={
                          exploringFolder.boundOnly
                            ? undefined
                            : () => setSyncing(exploringFolder.folderId)
                        }
                        onOpenFile={(file, element) =>
                          setPreviewingFile({
                            attachment: file.attachment,
                            meta: formatModifiedDate(file.modifiedAt),
                            origin: element,
                          })
                        }
                      />
                    ),
                  }
                : undefined
            }
          >
            {list ? (
              <FolderAccessDetails
                folder={exploringFolder}
                list={list}
                query={explorerQuery}
              />
            ) : null}
          </MarketplacePage>
        ) : (
          <MarketplacePage
            title={shownKind === ALL_FOLDER_KINDS ? "Folders" : shownKind}
            onDropFiles={dropFiles}
            trailing={
              unattached === 0 && !unattachedOnly
                ? undefined
                : {
                    label: `${unattached} not in a Space`,
                    selected: unattachedOnly,
                    onPress: () => setUnattachedOnly(!unattachedOnly),
                  }
            }
            action={
              <Button
                variant="native"
                disabled={pending}
                onPress={props.onCreateFolder}
              >
                Create
              </Button>
            }
            categories={{
              items: OWNERSHIP,
              selected: ownership,
              onSelect: (id) => {
                if (isOwnership(id)) setOwnership(id)
              },
            }}
            search={{
              label: "Search folders",
              value: query,
              onValueChange: setQuery,
            }}
            empty={
              failed
                ? "Your folders could not be loaded."
                : folders.length === 0
                  ? "No folders yet. Add a folder, repository or service with Create, or drop files here."
                  : shown.length === 0
                    ? "No folders match."
                    : undefined
            }
          >
            {rowFailure === undefined ? null : <p role="alert">{rowFailure}</p>}
            <FolderTable
              label="Folders"
              pending={pending}
              rows={shown.map((folder) => ({
                id: folder.folderId,
                name: folder.displayName,
                icon:
                  folder.kind === "Managed folder" || folder.mode === "volume"
                    ? "folder"
                    : "branch",
                kind: folder.kind,
                spaces: spaceSummary(folder, list),
                note: folderRowNote(folder, folders),
                onOpen: () => {
                  openFolder(folder.folderId)
                },
                menu: folder.boundOnly
                  ? []
                  : [
                      {
                        id: "open",
                        label: "Open folder",
                        icon: "folder",
                        onPress: () => {
                          openFolder(folder.folderId)
                        },
                      },
                      {
                        id: "attach",
                        label: "Edit Spaces",
                        icon: "spaces",
                        onPress: () => openAttach(folder.folderId),
                      },
                      ...(folder.preparation === undefined
                        ? [
                            {
                              id: "sync",
                              label: "Sync settings",
                              icon: "computers" as const,
                              onPress: () => setSyncing(folder.folderId),
                            },
                          ]
                        : []),
                      ...revealItem(folder.localFolder),
                      ...(folder.owned && folder.preparation === undefined
                        ? [
                            {
                              id: "rename",
                              label: "Rename",
                              icon: "edit" as const,
                              onPress: () =>
                                setRenaming({
                                  folderId: folder.folderId,
                                  before: rename.state.latest,
                                }),
                            },
                          ]
                        : []),
                      ...(folder.owned
                        ? [
                            {
                              id: "remove",
                              label: "Delete",
                              icon: "minus" as const,
                              onPress: () => setConfirming(folder.folderId),
                            },
                          ]
                        : []),
                    ],
                confirmation:
                  confirming === folder.folderId
                    ? {
                        message: `Delete ${folder.displayName}?`,
                        detail: deletionDetail(folder),
                        confirmLabel: "Delete",
                        onCancel: () => setConfirming(undefined),
                        onConfirm: () => {
                          setConfirming(undefined)
                          setSeen({
                            attach: attach.state.latest,
                            remove: remove.state.latest,
                          })
                          remove.execute({
                            folderId: folder.folderId,
                            generation: folder.generation,
                          })
                        },
                      }
                    : undefined,
              }))}
            />
          </MarketplacePage>
        )
      ) : null}
      {props.listOpen && syncedFolder !== undefined ? (
        <OuterFolderSyncDialog
          key={syncedFolder.folderId}
          folder={syncedFolder}
          revealLabel={revealLabel}
          onRevealPath={(path) => reveal.execute({ path })}
          onClose={() => setSyncing(undefined)}
        />
      ) : null}
      {props.listOpen && renaming !== undefined && renamed !== undefined ? (
        <RenameFolderDialog
          key={renaming.folderId}
          name={renamed.displayName}
          pending={renamePending}
          error={
            renameLatest !== renaming.before &&
            renameLatest._tag === "expected-failure"
              ? renameLatest.presentation.label
              : undefined
          }
          nameIssue={takenFolderName(
            folders.filter((folder) => folder.folderId !== renaming.folderId),
          )}
          onRename={(displayName) =>
            rename.execute({ folderId: renaming.folderId, displayName })
          }
          onClose={() => setRenaming(undefined)}
        />
      ) : null}
      {attachOpen ? (
        <AttachFolderDialog
          key={`${attaching ?? ""}:${props.attachSpaceSlug ?? ""}:${list === undefined}`}
          open
          folders={folders
            .filter((folder) => !folder.boundOnly)
            .map((folder) => ({
              id: folder.folderId,
              label: folder.displayName,
              detail: folder.kind,
              spaceIds: folder.spaceIds,
            }))}
          spaces={(list?.spaces ?? []).map((space) => ({
            id: space.id,
            label: space.displayName,
            avatar: space.spaceAvatar || undefined,
          }))}
          initialFolderId={attaching}
          includeSpaceId={attachSpace?.id}
          pending={pending}
          loading={list === undefined}
          error={
            failure(attach.state.latest, seen.attach) ??
            (failed ? "Your folders could not be loaded." : undefined)
          }
          onClose={() => {
            if (attaching !== undefined) setAttaching(undefined)
            else props.onCloseAttach()
          }}
          onSubmit={(draft) => attach.execute(draft)}
        />
      ) : null}
      {props.listOpen && previewingFile !== undefined ? (
        previewingFile.attachment.fileKind === "artifact" ? (
          <ArtifactViewerHost
            attachment={previewingFile.attachment}
            meta={previewingFile.meta}
            origin={previewingFile.origin}
            onClose={() => setPreviewingFile(undefined)}
          />
        ) : (
          <DocumentPreviewHost
            attachment={previewingFile.attachment}
            meta={previewingFile.meta}
            origin={previewingFile.origin}
            onClose={() => setPreviewingFile(undefined)}
          />
        )
      ) : null}
    </>
  )
}

function SpaceDefaultComputer(props: {
  readonly space: string
  readonly children: (computer: string | undefined) => ReactNode
}) {
  const settings = useResource(SpaceExecutionSettingsResource, {
    space: props.space,
  })
  const value =
    settings.status === "ready" || settings.status === "refreshing"
      ? settings.value
      : undefined
  return props.children(
    value?.placeOrder?.agents.places.find(
      (place) => place.computer !== undefined,
    )?.computer,
  )
}

type DialogProps = ComponentProps<typeof CreateFolderDialog>

export function OuterCreateFolderDialog(
  props: DialogProps & {
    readonly space?: string | undefined
    readonly dropped?: FolderUploadSelection | undefined
  },
) {
  const { space, dropped, ...dialog } = props
  return space === undefined ? (
    <UploadingFolderDialog {...dialog} dropped={dropped} />
  ) : (
    <SpaceDefaultComputer space={space}>
      {(computer) => (
        <UploadingFolderDialog
          {...dialog}
          dropped={dropped}
          defaultComputer={computer}
        />
      )}
    </SpaceDefaultComputer>
  )
}

function UploadingFolderDialog(
  props: DialogProps & {
    readonly dropped?: FolderUploadSelection | undefined
    readonly defaultComputer?: string | undefined
  },
) {
  const { dropped, defaultComputer, ...dialog } = props
  const upload = useFolderUploadPick(dropped)
  const owned = useAccountFolders().list?.folders ?? []
  const action = useAction(UploadFolderAction)
  const watched = useResource(FolderUploadProgressResource, {
    uploadId: upload.pick.uploadId,
  })
  const progress =
    watched.status === "ready" || watched.status === "refreshing"
      ? watched.value
      : undefined
  const [packFailure, setPackFailure] = useState<string>()
  const [sentAfter, setSentAfter] = useState<unknown>()
  const latest = action.state.latest
  const finished = sentAfter !== undefined && latest !== sentAfter
  const [closed, setClosed] = useState<unknown>()
  if (finished && latest._tag === "succeeded" && closed !== latest) {
    setClosed(latest)
    Effect.runFork(
      Effect.yieldNow.pipe(Effect.andThen(Effect.sync(dialog.onClose))),
    )
  }
  const computerName = (computerId: string | undefined) =>
    dialog.computers.find((computer) => computer.computerId === computerId)
      ?.name
  const [sendingTo, setSendingTo] = useState<string>()
  return (
    <CreateFolderDialog
      {...dialog}
      nameIssue={takenFolderName(owned)}
      initialSource={dropped === undefined ? dialog.initialSource : "upload"}
      error={
        upload.pick.error ??
        packFailure ??
        (finished && latest._tag === "expected-failure"
          ? latest.presentation.label
          : undefined) ??
        dialog.error
      }
      upload={{
        kindId: FOLDER_UPLOAD_KIND_ID,
        state: uploadSourceStateOf({
          pick: upload.pick,
          progress,
          computerName: computerName(sendingTo),
        }),
        folders: folderPickingSupported(),
        suggestedName: upload.pick.selection?.rootName,
        defaultComputer,
        onFiles: upload.onFiles,
        onDrop: upload.onDrop,
        onStop: () => stopFolderUpload(upload.pick.uploadId),
        onSubmit: (draft) => {
          const selection = upload.pick.selection
          if (selection === undefined) return
          setPackFailure(undefined)
          setSendingTo(draft.computer)
          void Effect.runPromise(
            folderPackOf(selection).pipe(
              Effect.match({
                onSuccess: (pack) => {
                  setSentAfter(action.state.latest)
                  action.execute({
                    uploadId: upload.pick.uploadId,
                    computer: draft.computer,
                    displayName: draft.displayName,
                    spaceIds: draft.spaceIds,
                    pack,
                  })
                },
                onFailure: (failure) => setPackFailure(failure.message),
              }),
            ),
          )
        },
      }}
    />
  )
}

export function OuterFolderSyncDialog(props: {
  readonly folder: AccountFolderEntry
  readonly revealLabel?: string | undefined
  readonly onRevealPath: (path: string) => void
  readonly onClose: () => void
}) {
  const { folder } = props
  const [refreshKey, setRefreshKey] = useState(0)
  const catalogState = useResource(CreationCatalogResource, {
    refreshKey: "folder-sync",
  })
  const catalog =
    catalogState.status === "ready" || catalogState.status === "refreshing"
      ? catalogState.value
      : undefined
  const mirrorsState = useResource(FolderMirrorsResource, {
    folderId: folder.folderId,
    refreshKey,
  })
  const mirrorsValue =
    mirrorsState.status === "ready" || mirrorsState.status === "refreshing"
      ? mirrorsState.value
      : undefined
  const chooseFolder = useAction(ChooseCreationFolderAction)
  const inspect = useAction(FolderMirrorInspectAction)
  const bind = useAction(FolderMirrorBindAction)
  const unbind = useAction(FolderMirrorUnbindAction)
  const update = useAction(FolderMirrorUpdateAction)
  const sync = useAction(FolderMirrorSyncAction)
  const setAuthority = useAction(FolderAuthoritySetAction)

  const [seen, setSeen] = useState({
    choose: chooseFolder.state.latest,
    inspect: inspect.state.latest,
    bind: bind.state.latest,
    unbind: unbind.state.latest,
    update: update.state.latest,
    sync: sync.state.latest,
    authority: setAuthority.state.latest,
  })
  const [inspectedTarget, setInspectedTarget] = useState<{
    readonly computerId: string
    readonly localPath: string
  }>()
  const [activeComputerTarget, setActiveComputerTarget] = useState<{
    readonly sync?: string | undefined
    readonly update?: string | undefined
    readonly unbind?: string | undefined
  }>({})
  const [confirmedAuthority, setConfirmedAuthority] =
    useState<FolderSyncAuthority>()

  const authoritySucceeded =
    setAuthority.state.latest !== seen.authority &&
    setAuthority.state.latest._tag === "succeeded"
  const mutated =
    (bind.state.latest !== seen.bind &&
      bind.state.latest._tag === "succeeded") ||
    (unbind.state.latest !== seen.unbind &&
      unbind.state.latest._tag === "succeeded") ||
    (update.state.latest !== seen.update &&
      update.state.latest._tag === "succeeded") ||
    (sync.state.latest !== seen.sync &&
      sync.state.latest._tag === "succeeded") ||
    authoritySucceeded

  if (mutated) {
    if (
      authoritySucceeded &&
      setAuthority.state.latest._tag === "succeeded" &&
      setAuthority.state.latest.value.folder.authority !== undefined
    ) {
      setConfirmedAuthority(setAuthority.state.latest.value.folder.authority)
    }
    setSeen({
      choose: chooseFolder.state.latest,
      inspect: inspect.state.latest,
      bind: bind.state.latest,
      unbind: unbind.state.latest,
      update: update.state.latest,
      sync: sync.state.latest,
      authority: setAuthority.state.latest,
    })
    setRefreshKey((value) => value + 1)
  }

  const pickedFolder =
    chooseFolder.state.latest !== seen.choose &&
    chooseFolder.state.latest._tag === "succeeded" &&
    chooseFolder.state.latest.value.path
      ? chooseFolder.state.latest.value.path
      : undefined

  const localComputerId =
    mirrorsValue?.localComputerId ??
    catalog?.computers.find((computer) => computer.thisComputer)?.computerId ??
    ""

  const inspection: FolderSyncInspection | undefined =
    inspectedTarget !== undefined &&
    inspect.state.latest !== seen.inspect &&
    inspect.state.latest._tag === "succeeded"
      ? {
          computerId: inspectedTarget.computerId,
          localPath: inspectedTarget.localPath,
          ...inspect.state.latest.value,
        }
      : undefined

  type SyncDialogActionLatest =
    | typeof chooseFolder.state.latest
    | typeof inspect.state.latest
    | typeof bind.state.latest
    | typeof unbind.state.latest
    | typeof update.state.latest
    | typeof sync.state.latest
    | typeof setAuthority.state.latest

  const actionError = (
    latest: SyncDialogActionLatest,
    previous: SyncDialogActionLatest,
  ) =>
    latest !== previous && latest._tag === "expected-failure"
      ? latest.presentation.label
      : undefined

  const error =
    actionError(chooseFolder.state.latest, seen.choose) ??
    actionError(inspect.state.latest, seen.inspect) ??
    actionError(bind.state.latest, seen.bind) ??
    actionError(unbind.state.latest, seen.unbind) ??
    actionError(update.state.latest, seen.update) ??
    actionError(sync.state.latest, seen.sync) ??
    actionError(setAuthority.state.latest, seen.authority) ??
    (mirrorsState.status === "failed"
      ? "Synced folders could not be loaded."
      : undefined)

  const busy =
    bind.state.active.length > 0 ||
    bind.state.queued.length > 0 ||
    unbind.state.active.length > 0 ||
    unbind.state.queued.length > 0 ||
    update.state.active.length > 0 ||
    update.state.queued.length > 0 ||
    sync.state.active.length > 0 ||
    sync.state.queued.length > 0 ||
    setAuthority.state.active.length > 0 ||
    setAuthority.state.queued.length > 0

  const binding = bind.state.active.length > 0 || bind.state.queued.length > 0
  const syncing = sync.state.active.length > 0 || sync.state.queued.length > 0
  const updating =
    update.state.active.length > 0 || update.state.queued.length > 0
  const unbinding =
    unbind.state.active.length > 0 || unbind.state.queued.length > 0
  const switchingMode =
    setAuthority.state.active.length > 0 || setAuthority.state.queued.length > 0
  const pickingFolder =
    chooseFolder.state.active.length > 0 || chooseFolder.state.queued.length > 0
  const inspecting =
    inspect.state.active.length > 0 || inspect.state.queued.length > 0

  const authority: FolderSyncAuthority =
    confirmedAuthority ??
    folder.authority ??
    (folder.source !== undefined
      ? { kind: "computer", computerId: folder.source.computerId }
      : { kind: "lead" })

  const isVcs =
    folder.kindId === "outer.vcs.git" || folder.kindId === "outer.vcs.jj"

  return (
    <FolderSyncDialog
      folderName={folder.displayName}
      folderKind={folder.kind}
      isVcs={isVcs}
      owned={folder.owned}
      authority={authority}
      directSource={folder.source}
      localComputerId={localComputerId}
      computers={catalog?.computers ?? []}
      syncedFolders={mirrorsValue?.mirrors ?? []}
      loading={
        mirrorsState.status === "pending" ||
        mirrorsState.status === "refreshing"
      }
      busy={busy}
      switchingMode={switchingMode}
      binding={binding}
      syncingComputerId={syncing ? activeComputerTarget.sync : undefined}
      updatingComputerId={updating ? activeComputerTarget.update : undefined}
      unbindingComputerId={unbinding ? activeComputerTarget.unbind : undefined}
      error={error}
      folderPicker={catalog?.folderPicker ?? false}
      pickedFolder={pickedFolder}
      pickingFolder={pickingFolder}
      inspection={inspection}
      inspecting={inspecting}
      revealLabel={props.revealLabel}
      onClose={props.onClose}
      onRefresh={() => setRefreshKey((value) => value + 1)}
      onChooseFolder={() => {
        setSeen((current) => ({
          ...current,
          choose: chooseFolder.state.latest,
        }))
        chooseFolder.execute({})
      }}
      onInspect={(input) => {
        setSeen((current) => ({
          ...current,
          inspect: inspect.state.latest,
        }))
        setInspectedTarget(input)
        inspect.execute({
          folderId: folder.folderId,
          computerId: input.computerId,
          localPath: input.localPath,
        })
      }}
      onAddSyncedFolder={(input) => {
        setSeen((current) => ({
          ...current,
          bind: bind.state.latest,
        }))
        bind.execute({
          folderId: folder.folderId,
          computerId: input.computerId,
          localPath: input.localPath,
          ...(input.allowNonEmptyPlain !== undefined
            ? { allowNonEmptyPlain: input.allowNonEmptyPlain }
            : {}),
        })
      }}
      onStopSyncing={(input) => {
        setSeen((current) => ({
          ...current,
          unbind: unbind.state.latest,
        }))
        setActiveComputerTarget((current) => ({
          ...current,
          unbind: input.computerId,
        }))
        unbind.execute({
          folderId: folder.folderId,
          computerId: input.computerId,
        })
      }}
      onTogglePaused={(input) => {
        setSeen((current) => ({
          ...current,
          update: update.state.latest,
        }))
        setActiveComputerTarget((current) => ({
          ...current,
          update: input.computerId,
        }))
        update.execute({
          folderId: folder.folderId,
          computerId: input.computerId,
          syncPolicy: input.paused ? "paused" : "auto",
        })
      }}
      onSyncNow={(input) => {
        setSeen((current) => ({
          ...current,
          sync: sync.state.latest,
        }))
        setActiveComputerTarget((current) => ({
          ...current,
          sync: input.computerId,
        }))
        sync.execute({
          folderId: folder.folderId,
          computerId: input.computerId,
          ...(input.confirmMassDelete !== undefined
            ? { confirmMassDelete: input.confirmMassDelete }
            : {}),
        })
      }}
      onRevealPath={props.onRevealPath}
      onSwitchToSynced={() => {
        setSeen((current) => ({
          ...current,
          authority: setAuthority.state.latest,
        }))
        setAuthority.execute({
          folderId: folder.folderId,
          authority: { kind: "lead" },
        })
      }}
      onSwitchToDirect={(input) => {
        setSeen((current) => ({
          ...current,
          authority: setAuthority.state.latest,
        }))
        setAuthority.execute({
          folderId: folder.folderId,
          authority: { kind: "computer", computerId: input.computerId },
          localPath: input.localPath,
        })
      }}
    />
  )
}
