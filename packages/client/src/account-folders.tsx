import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  AttachFolderDialog,
  Button,
  CreateFolderDialog,
  LogoLoader,
  MarketplacePage,
  RenameFolderDialog,
  FolderTable,
  SectionSidebar,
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
import {
  AccountFoldersResource,
  FolderAttachAction,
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
  spaces: AccountFolderList["spaces"],
) => {
  const names = folder.spaceIds.flatMap(
    (id) => spaces.find((space) => space.id === id)?.displayName ?? [],
  )
  if (folder.spaceIds.length === 0) return "Not in a Space"
  if (names.length === folder.spaceIds.length && names.length <= 2)
    return names.join(", ")
  return `${folder.spaceIds.length} ${folder.spaceIds.length === 1 ? "Space" : "Spaces"}`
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

const deletionDetail = (folder: AccountFolderEntry) =>
  folder.folder === true
    ? "It leaves every Space it's in, and Tasks can no longer use it. Its folder stays where it is on your computer."
    : "It leaves every Space it's in, and Tasks can no longer use it. This can't be undone."

const useAccountFolders = () => {
  const listed = useResource(AccountFoldersResource, { version: 1 })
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
  const folders = useAccountFolders().list?.folders ?? []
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
  const [confirming, setConfirming] = useState<string>()
  const [renaming, setRenaming] = useState<{
    readonly folderId: string
    readonly before: unknown
  }>()
  const [query, setQuery] = useState("")
  const [unattachedOnly, setUnattachedOnly] = useState(false)
  const [ownership, setOwnership] = useState<Ownership>("all")
  const { list, failed } = useAccountFolders()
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
  const spaces = list?.spaces ?? []
  const renamed =
    renaming === undefined
      ? undefined
      : folders.find((folder) => folder.folderId === renaming.folderId)
  const kinds = kindsOf(folders)
  const shownKind = kinds.includes(props.kind) ? props.kind : ALL_FOLDER_KINDS
  const needle = query.trim().toLowerCase()
  const shown = folders
    .filter(
      (folder) =>
        (shownKind === ALL_FOLDER_KINDS || folder.kind === shownKind) &&
        (!unattachedOnly || folder.spaceIds.length === 0) &&
        (ownership === "all" || (ownership === "yours") === folder.owned) &&
        (needle.length === 0 ||
          folder.displayName.toLowerCase().includes(needle) ||
          folder.kind.toLowerCase().includes(needle)),
    )
    .sort((left, right) => left.displayName.localeCompare(right.displayName))
  const unattached = folders.filter(
    (folder) => folder.spaceIds.length === 0,
  ).length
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
                icon: "folder",
                kind: folder.kind,
                spaces: spaceSummary(folder, spaces),
                note: addedNote(folder, folders),
                onOpen: () => openAttach(folder.folderId),
                menu: [
                  {
                    id: "attach",
                    label: "Edit Spaces",
                    icon: "spaces",
                    onPress: () => openAttach(folder.folderId),
                  },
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
          folders={folders.map((folder) => ({
            id: folder.folderId,
            label: folder.displayName,
            detail: folder.kind,
            spaceIds: folder.spaceIds,
          }))}
          spaces={(list?.spaces ?? []).map((space) => ({
            id: space.id,
            label: space.displayName,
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
