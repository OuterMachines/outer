import { useAction, useResource } from "@outer/constellation/react-dom"
import { forgetAttachedBlob } from "#internal/attachment-blobs"
import { type FolderCopy, folderCopyReview } from "#internal/folder-copies"
import {
  FOLDER_FILE_MAX_READ_BYTES,
  type FolderFileEntry,
} from "@outer/gate/contracts/space-folders"
import {
  Button,
  FolderExplorer,
  IconButton,
  LogoLoader,
  PopupMenu,
  type FolderExplorerBreadcrumb,
  type FolderExplorerEntry,
  type FolderExplorerSortField,
  type FolderExplorerTileTone,
  type UiIconName,
} from "@outer/ui-react"
import { Effect, type Types } from "effect"
import { useRef, useState } from "react"
import {
  FolderFileReadAction,
  FolderFilesListResource,
  FolderFilesMutateAction,
} from "#creation-data"
import {
  fileTypeLabel,
  isDiffDocument,
  officeDocumentKind,
} from "#internal/document-preview"
import {
  explorerFileBadge,
  formatFileSize,
  formatModifiedDate,
  readDroppedExplorerFiles,
  saveAttachmentToExplorerFolder,
  type DroppedExplorerFile,
} from "#internal/folder-explorer-store"
import type { SharedChatFileItem } from "#internal/shared-chat-files"
import type { SpaceThreadAttachment } from "#internal/space-thread-contract"

export interface ExplorerFolderTarget {
  readonly id: string
  readonly name: string
  readonly handle?: string | undefined
  readonly kind: string
  readonly writable: boolean
}

const CODE_EXTENSIONS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "json",
  "jsonl",
  "yaml",
  "yml",
  "toml",
  "sh",
  "bash",
  "zsh",
  "py",
  "rs",
  "go",
  "css",
  "scss",
  "html",
  "sql",
  "c",
  "cpp",
  "h",
  "swift",
])

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "avif",
  "mp4",
  "webm",
  "mov",
])

export interface FolderFileVisual {
  readonly icon: UiIconName
  readonly tone: FolderExplorerTileTone
}

export function fileVisualFor(input: {
  readonly name: string
  readonly mediaType?: string | undefined
  readonly fileKind?: "diff" | "artifact" | undefined
}): FolderFileVisual {
  if (input.fileKind === "artifact") return { icon: "react", tone: "attention" }
  if (input.fileKind === "diff") return { icon: "branch", tone: "info" }
  const office = officeDocumentKind(input.name, input.mediaType)
  if (office === "pptx") return { icon: "file", tone: "attention" }
  if (office === "docx") return { icon: "file", tone: "info" }
  if (office === "xlsx") return { icon: "grid", tone: "positive" }
  const ext = input.name.split(".").at(-1)?.toLowerCase() ?? ""
  if (ext === "pdf" || input.mediaType === "application/pdf")
    return { icon: "file", tone: "default" }
  if (
    input.mediaType?.startsWith("image/") === true ||
    input.mediaType?.startsWith("video/") === true ||
    IMAGE_EXTENSIONS.has(ext)
  )
    return { icon: "image", tone: "positive" }
  if (CODE_EXTENSIONS.has(ext)) return { icon: "code", tone: "default" }
  return { icon: "file", tone: "default" }
}

const modifiedTime = (entry: FolderFileEntry) =>
  entry.modifiedAt === undefined ? 0 : Date.parse(entry.modifiedAt)

const baseNameOf = (path: string) => {
  const index = path.lastIndexOf("/")
  return index < 0 ? path : path.slice(index + 1)
}

const triggerDownload = (src: string, name: string) => {
  const link = document.createElement("a")
  link.href = src
  link.download = name
  link.rel = "noopener noreferrer"
  link.click()
}

export async function encodeExplorerFilesForUpload(
  items: ReadonlyArray<DroppedExplorerFile>,
): Promise<
  ReadonlyArray<{ readonly relativePath: string; readonly dataBase64: string }>
> {
  const results: Array<{
    readonly relativePath: string
    readonly dataBase64: string
  }> = []
  for (const item of items) {
    const buffer = await item.file.arrayBuffer()
    const bytes = new Uint8Array(buffer)
    const chunks: Array<string> = []
    const chunkSize = 8192
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      chunks.push(
        String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)),
      )
    }
    results.push({
      relativePath: item.relativePath || item.file.name,
      dataBase64: btoa(chunks.join("")),
    })
  }
  return results
}

function fileKindOf(entry: {
  readonly name: string
  readonly mediaType?: string | undefined
}): "diff" | "artifact" | undefined {
  if (entry.mediaType === "application/vnd.outer.artifact+html")
    return "artifact"
  if (isDiffDocument(entry.name, entry.mediaType)) return "diff"
  return undefined
}

export function buildFolderFileAttachment(input: {
  readonly folderId: string
  readonly version?: string | undefined
  readonly path: string
  readonly name?: string | undefined
  readonly src: string
  readonly mediaType: string
  readonly sizeBytes?: number | undefined
  readonly producerTaskId?: string | undefined
}): SpaceThreadAttachment {
  const name = input.name ?? baseNameOf(input.path)
  const effectiveType = input.mediaType || "application/octet-stream"
  const kind = fileKindOf({ name, mediaType: effectiveType })
  const isImage = effectiveType.startsWith("image/")
  const isVideo = effectiveType.startsWith("video/")
  const description = [
    fileTypeLabel(name, effectiveType),
    input.sizeBytes === undefined ? "" : formatFileSize(input.sizeBytes),
  ]
    .filter((part) => part !== "")
    .join(" · ")
  const attachment: Types.Mutable<SpaceThreadAttachment> = {
    id: `explorer:${input.folderId}:${input.version ?? "current"}:${input.path}`,
    name,
    description,
  }
  if (isImage) {
    attachment.preview = { src: input.src, alt: name }
  } else if (isVideo) {
    attachment.video = { src: input.src }
  } else {
    attachment.document = { src: input.src, mediaType: effectiveType }
  }
  if (kind !== undefined) attachment.fileKind = kind
  if (input.producerTaskId !== undefined)
    attachment.sourceTaskId = input.producerTaskId
  return attachment
}

function buildLoadedAttachment(input: {
  readonly folderId: string
  readonly version: string | undefined
  readonly entry: FolderFileEntry
  readonly src: string
  readonly mediaType: string
}): SpaceThreadAttachment {
  return buildFolderFileAttachment({
    folderId: input.folderId,
    version: input.version,
    path: input.entry.path,
    name: input.entry.name,
    src: input.src,
    mediaType: input.mediaType || input.entry.mediaType || "",
    sizeBytes: input.entry.sizeBytes,
    producerTaskId: input.entry.producerTaskId,
  })
}

export function OuterFolderContentsExplorer({
  variant,
  rootLabel,
  folder,
  initialPath,
  initialNotice,
  externalQuery,
  taskTitles,
  onBackToRoot,
  onOpenFolderSettings,
  onOpenFile,
}: {
  readonly variant: "compact" | "full"
  readonly rootLabel?: string | undefined
  readonly folder: ExplorerFolderTarget
  readonly initialPath?: string | undefined
  readonly initialNotice?: string | undefined
  readonly externalQuery?: string | undefined
  readonly taskTitles?: ReadonlyMap<string, string> | undefined
  readonly onBackToRoot?: (() => void) | undefined
  readonly onOpenFolderSettings?: (() => void) | undefined
  readonly onOpenFile: (
    file: {
      readonly path: string
      readonly attachment: SpaceThreadAttachment
      readonly producerTaskId?: string | undefined
      readonly modifiedAt?: string | undefined
    },
    element?: HTMLElement,
  ) => void
}) {
  const [currentPath, setCurrentPath] = useState(initialPath ?? "")
  const [selected, setSelected] = useState<FolderCopy>()
  const copy = selected?.folderId === folder.id ? selected : undefined
  const version = copy?.reviewVersion ?? copy?.pendingVersion
  const source = {
    folderId: folder.id,
    reviewVersion: copy?.reviewVersion,
    pendingFrom: copy?.pendingFrom,
    pendingVersion: copy?.pendingVersion,
  }
  const [internalQuery, setInternalQuery] = useState("")
  const [refreshKey, setRefreshKey] = useState(0)
  const [sortField, setSortField] = useState<FolderExplorerSortField>("name")
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc")
  const [creating, setCreating] = useState<{
    readonly value: string
    readonly error?: string
  }>()
  const [renaming, setRenaming] = useState<{
    readonly path: string
    readonly value: string
    readonly error?: string
  }>()
  const [confirmingDelete, setConfirmingDelete] = useState<string>()
  const [notice, setNotice] = useState(initialNotice)

  const query = externalQuery ?? internalQuery
  const setQuery = setInternalQuery

  const fileInputRef = useRef<HTMLInputElement>(null)
  const dirInputRef = useRef<HTMLInputElement>(null)

  const listedState = useResource(FolderFilesListResource, {
    ...source,
    path: currentPath,
    ...(query.trim() === "" ? {} : { query: query.trim() }),
    refreshKey,
  })
  const listed =
    listedState.status === "ready" || listedState.status === "refreshing"
      ? listedState.value
      : undefined
  const writable =
    folder.kind !== "Volume" &&
    copy === undefined &&
    (listed?.writable ?? folder.writable)

  const mutate = useAction(FolderFilesMutateAction)
  const readFile = useAction(FolderFileReadAction)

  const [pendingMutation, setPendingMutation] = useState<{
    readonly before: unknown
    readonly successMessage: string
    readonly onFailureKind?: "create" | "rename"
  }>()
  const [pendingRead, setPendingRead] = useState<{
    readonly before: unknown
    readonly mode: "preview" | "download"
    readonly entry: FolderFileEntry
    readonly element?: HTMLElement
  }>()

  const mutateLatest = mutate.state.latest
  const mutateIdle =
    mutate.state.active.length === 0 && mutate.state.queued.length === 0
  if (
    pendingMutation !== undefined &&
    mutateLatest !== pendingMutation.before &&
    mutateIdle
  ) {
    setPendingMutation(undefined)
    if (mutateLatest._tag === "succeeded") {
      setCreating(undefined)
      setRenaming(undefined)
      setConfirmingDelete(undefined)
      setNotice(pendingMutation.successMessage)
      setRefreshKey((value) => value + 1)
    } else if (mutateLatest._tag === "expected-failure") {
      const errorText = mutateLatest.presentation.label
      if (
        pendingMutation.onFailureKind === "create" &&
        creating !== undefined
      ) {
        setCreating({ value: creating.value, error: errorText })
      } else if (
        pendingMutation.onFailureKind === "rename" &&
        renaming !== undefined
      ) {
        setRenaming({
          path: renaming.path,
          value: renaming.value,
          error: errorText,
        })
      } else {
        setNotice(errorText)
      }
    }
  }

  const readLatest = readFile.state.latest
  const readIdle =
    readFile.state.active.length === 0 && readFile.state.queued.length === 0
  if (
    pendingRead !== undefined &&
    readLatest !== pendingRead.before &&
    readIdle
  ) {
    const handled = pendingRead
    setPendingRead(undefined)
    if (readLatest._tag === "succeeded") {
      const value = readLatest.value
      Effect.runFork(
        Effect.yieldNow.pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (handled.mode === "download") {
                triggerDownload(value.src, handled.entry.name)
                if (value.src.startsWith("blob:")) {
                  setTimeout(() => {
                    forgetAttachedBlob(value.src)
                  }, 60_000)
                }
              } else {
                onOpenFile(
                  {
                    path: handled.entry.path,
                    attachment: buildLoadedAttachment({
                      folderId: folder.id,
                      version,
                      entry: handled.entry,
                      src: value.src,
                      mediaType: value.mediaType,
                    }),
                    producerTaskId: handled.entry.producerTaskId,
                    modifiedAt: handled.entry.modifiedAt,
                  },
                  handled.element,
                )
              }
            }),
          ),
        ),
      )
    } else if (readLatest._tag === "expected-failure") {
      setNotice(readLatest.presentation.label)
    }
  }

  const runMutation = (
    mutation: Parameters<typeof mutate.execute>[0]["mutation"],
    successMessage: string,
    onFailureKind?: "create" | "rename",
  ) => {
    if (!writable) return
    setPendingMutation({
      before: mutate.state.latest,
      successMessage,
      onFailureKind,
    })
    mutate.execute({ folderId: folder.id, mutation })
  }

  const requestFile = (
    entry: FolderFileEntry,
    mode: "preview" | "download",
    element?: HTMLElement,
  ) => {
    if (entry.sizeBytes > FOLDER_FILE_MAX_READ_BYTES) {
      setNotice(`${entry.name} is over 64 MB, so it can't be opened here.`)
      return
    }
    setPendingRead({
      before: readFile.state.latest,
      mode,
      entry,
      element,
    })
    readFile.execute({ ...source, path: entry.path })
  }

  const segments = currentPath === "" ? [] : currentPath.split("/")
  const breadcrumbs: ReadonlyArray<FolderExplorerBreadcrumb> = [
    ...(rootLabel === undefined
      ? []
      : [{ id: "root", label: rootLabel, canDrop: false }]),
    { id: `folder:${folder.id}`, label: folder.name, canDrop: writable },
    ...segments.map((segment, index) => ({
      id: `seg:${segments.slice(0, index + 1).join("/")}`,
      label: segment,
      canDrop: writable,
    })),
  ]

  const rootOffset = rootLabel === undefined ? 1 : 0
  const navigateBreadcrumb = (index: number) => {
    setQuery("")
    setCreating(undefined)
    setRenaming(undefined)
    setConfirmingDelete(undefined)
    setNotice(undefined)
    if (index <= 0) {
      onBackToRoot?.()
      return
    }
    if (index === 1) {
      setCurrentPath("")
      return
    }
    setCurrentPath(segments.slice(0, index - 1).join("/"))
  }

  const sortedNodes = [...(listed?.entries ?? [])].sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === "dir" ? -1 : 1
    let cmp = 0
    if (sortField === "name") {
      cmp = left.name.localeCompare(right.name)
    } else if (sortField === "size") {
      cmp = left.sizeBytes - right.sizeBytes
    } else {
      cmp = modifiedTime(left) - modifiedTime(right)
    }
    return sortDirection === "asc" ? cmp : -cmp
  })

  const handleSortChange = (field: FolderExplorerSortField) => {
    if (sortField === field) {
      setSortDirection((dir) => (dir === "asc" ? "desc" : "asc"))
    } else {
      setSortField(field)
      setSortDirection(field === "modified" ? "desc" : "asc")
    }
  }

  const uploadDroppedItems = (
    items: ReadonlyArray<DroppedExplorerFile>,
    targetDir: string,
  ) => {
    if (items.length === 0 || !writable) return
    setNotice(
      `Uploading ${items.length} ${items.length === 1 ? "file" : "files"}…`,
    )
    void encodeExplorerFilesForUpload(items)
      .then((encoded) => {
        runMutation(
          { kind: "upload", targetDir, files: [...encoded] },
          `Uploaded ${encoded.length} ${encoded.length === 1 ? "file" : "files"}${targetDir === "" ? "" : ` to ${baseNameOf(targetDir)}`}.`,
        )
      })
      .catch(() => {
        setNotice("Could not read one of the dropped files.")
      })
  }

  const handleUploadFileList = (files: FileList | null, targetDir: string) => {
    if (files === null || files.length === 0 || !writable) return
    const items = Array.from(files).map((file) => ({
      relativePath: file.webkitRelativePath || file.name,
      file,
    }))
    uploadDroppedItems(items, targetDir)
  }

  const handleDropExternal = (
    transfer: DataTransfer,
    targetEntryId?: string,
  ) => {
    if (!writable) return
    const targetDir = targetEntryId ?? currentPath
    void readDroppedExplorerFiles(transfer).then(({ files }) => {
      uploadDroppedItems(files, targetDir)
    })
  }

  const handleMove = (
    sourcePath: string,
    target:
      | { readonly kind: "entry"; readonly entryId: string }
      | { readonly kind: "breadcrumb"; readonly index: number },
  ) => {
    if (!writable) return
    const destination =
      target.kind === "entry"
        ? target.entryId
        : target.index + rootOffset <= 1
          ? ""
          : segments.slice(0, target.index + rootOffset - 1).join("/")
    runMutation(
      { kind: "move", path: sourcePath, targetDir: destination },
      `Moved ${baseNameOf(sourcePath)} to ${destination === "" ? folder.name : baseNameOf(destination)}.`,
    )
  }

  const entries: ReadonlyArray<FolderExplorerEntry> = sortedNodes.map(
    (node) => {
      const isDir = node.kind === "dir"
      const kind = isDir
        ? undefined
        : fileKindOf({ name: node.name, mediaType: node.mediaType })
      const visual = isDir
        ? { icon: "folder" as const, tone: "default" as const }
        : fileVisualFor({
            name: node.name,
            mediaType: node.mediaType,
            fileKind: kind,
          })
      const badge = isDir
        ? undefined
        : explorerFileBadge(node.name, node.mediaType, kind)
      const itemCount = node.itemCount ?? 0
      const sizeLabel = isDir
        ? `${itemCount} ${itemCount === 1 ? "item" : "items"}`
        : formatFileSize(node.sizeBytes) || "—"
      const modifiedLabel = formatModifiedDate(node.modifiedAt)
      const producerTitle =
        node.producerTaskId === undefined
          ? undefined
          : taskTitles?.get(node.producerTaskId)

      const detailParts: Array<string> = []
      if (query.trim() !== "" && node.path.includes("/")) {
        detailParts.push(node.path.slice(0, node.path.lastIndexOf("/")))
      }
      if (isDir) {
        detailParts.push(sizeLabel)
      } else if (producerTitle !== undefined) {
        detailParts.push(`From ${producerTitle}`)
      } else if (sizeLabel !== "—") {
        detailParts.push(sizeLabel)
      }
      if (variant === "compact" && modifiedLabel !== "") {
        detailParts.push(modifiedLabel)
      }

      const refText =
        folder.handle !== undefined
          ? `@${folder.handle}/${node.path}`
          : node.path

      return {
        id: node.path,
        name: node.name,
        kind: isDir ? "folder" : "file",
        icon: visual.icon,
        tileTone: visual.tone,
        badge: variant === "compact" ? badge : undefined,
        detail: detailParts.join(" · "),
        kindLabel: isDir ? "Folder" : (badge ?? "File"),
        sizeLabel,
        modifiedLabel: modifiedLabel || "—",
        canDropInto: isDir && writable,
        draggable: writable,
        menu: [
          {
            id: "open",
            label: isDir ? "Open folder" : "Preview",
            icon: isDir ? "folder" : "eye",
            onPress: () => {
              if (isDir) {
                setCurrentPath(node.path)
                setQuery("")
              } else {
                requestFile(node, "preview")
              }
            },
          },
          ...(!isDir
            ? [
                {
                  id: "download",
                  label: "Download",
                  icon: "download" as const,
                  onPress: () => requestFile(node, "download"),
                },
              ]
            : []),
          {
            id: "copy-ref",
            label: "Copy reference",
            icon: "copy",
            onPress: () => {
              void navigator.clipboard?.writeText(refText).catch(() => {})
              setNotice(`Copied ${refText}`)
            },
          },
          ...(writable
            ? [
                {
                  id: "rename",
                  label: "Rename",
                  icon: "edit" as const,
                  onPress: () => {
                    setConfirmingDelete(undefined)
                    setCreating(undefined)
                    setRenaming({ path: node.path, value: node.name })
                  },
                },
                {
                  id: "delete",
                  label: "Delete",
                  icon: "trash" as const,
                  tone: "critical" as const,
                  onPress: () => {
                    setRenaming(undefined)
                    setConfirmingDelete(node.path)
                  },
                },
              ]
            : []),
        ],
        confirmation:
          confirmingDelete === node.path
            ? {
                message: `Delete ${node.name}?`,
                detail: isDir
                  ? "This removes the folder and everything inside it."
                  : "This removes the file from this folder.",
                confirmLabel: "Delete",
                onCancel: () => setConfirmingDelete(undefined),
                onConfirm: () => {
                  runMutation(
                    { kind: "delete", path: node.path },
                    `Deleted ${node.name}.`,
                  )
                },
              }
            : undefined,
      }
    },
  )

  const currentLabel =
    currentPath === "" ? folder.name : `${folder.name} / ${currentPath}`

  const offlineComputer = listed?.offlineComputer
  const { copies, reviewNote } = folderCopyReview(folder.id, listed, copy)
  const chooseCopy = (next: FolderCopy | undefined) => {
    navigateBreadcrumb(1)
    setSelected(next)
    setRefreshKey((value) => value + 1)
  }

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          handleUploadFileList(event.currentTarget.files, currentPath)
          event.currentTarget.value = ""
        }}
      />
      <input
        ref={(element) => {
          dirInputRef.current = element
          if (element !== null) {
            element.setAttribute("webkitdirectory", "")
            element.setAttribute("directory", "")
          }
        }}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          handleUploadFileList(event.currentTarget.files, currentPath)
          event.currentTarget.value = ""
        }}
      />
      {listed === undefined && listedState.status !== "failed" ? (
        <LogoLoader label={`Loading ${folder.name}`} />
      ) : (
        <FolderExplorer
          variant={variant}
          breadcrumbs={breadcrumbs}
          onNavigateBreadcrumb={(index) =>
            navigateBreadcrumb(index + rootOffset)
          }
          entries={entries}
          query={query}
          onQueryChange={setQuery}
          showSearch={externalQuery === undefined}
          searchLabel={`Search in ${baseNameOf(currentPath) || folder.name}`}
          readOnlyNote={
            reviewNote ??
            (offlineComputer !== undefined
              ? `${offlineComputer} is offline`
              : writable
                ? undefined
                : `${folder.kind} · Browse, preview, and download`)
          }
          statusNotice={
            listed?.waitingForSync
              ? [
                  notice,
                  "Saved on this computer · Waiting to sync with the host",
                ]
                  .filter(Boolean)
                  .join(" ")
              : notice
          }
          dropLabel={
            writable
              ? `Drop files or folders to upload into ${currentLabel}`
              : undefined
          }
          dropHint={
            writable
              ? "Drag files here to upload, or drag items onto a folder to move"
              : undefined
          }
          headerActions={
            <>
              {copy !== undefined ? (
                <Button
                  size="card"
                  variant="ghost"
                  disabled={!readIdle}
                  onPress={() => chooseCopy(undefined)}
                >
                  Current Folder
                </Button>
              ) : null}
              {copies.length > 0 ? (
                <PopupMenu
                  label="Review copies"
                  triggerContent="Review copies"
                  presentation="native"
                  triggerIcon="clock"
                  disabled={!readIdle || !mutateIdle}
                  items={copies.map((entry) => ({
                    id: JSON.stringify([
                      entry.reviewVersion,
                      entry.pendingFrom,
                      entry.pendingVersion,
                      entry.label,
                    ]),
                    label: entry.label,
                    icon: entry.pendingVersion ? "computers" : "folder",
                    onPress: () => chooseCopy(entry),
                  }))}
                />
              ) : null}
              {offlineComputer !== undefined || listed?.waitingForSync ? (
                <Button
                  variant="ghost"
                  size="card"
                  onPress={() => setRefreshKey((value) => value + 1)}
                >
                  {listed?.waitingForSync ? "Check sync" : "Retry"}
                </Button>
              ) : null}
              {writable ? (
                <PopupMenu
                  label="Add to folder"
                  triggerIcon="plus"
                  items={[
                    {
                      id: "new-folder",
                      label: "New folder",
                      icon: "folder",
                      onPress: () => {
                        setRenaming(undefined)
                        setConfirmingDelete(undefined)
                        setCreating({ value: "" })
                      },
                    },
                    {
                      id: "upload-files",
                      label: "Upload files",
                      icon: "file",
                      onPress: () => fileInputRef.current?.click(),
                    },
                    {
                      id: "upload-folder",
                      label: "Upload folder",
                      icon: "folder-filled",
                      onPress: () => dirInputRef.current?.click(),
                    },
                  ]}
                />
              ) : null}
              {onOpenFolderSettings === undefined ? null : (
                <IconButton
                  label={`${folder.name} settings`}
                  icon="settings"
                  size="compact"
                  onPress={onOpenFolderSettings}
                />
              )}
            </>
          }
          creatingFolder={
            creating === undefined
              ? undefined
              : {
                  value: creating.value,
                  error: creating.error,
                  onChange: (value) => setCreating({ value }),
                  onCancel: () => setCreating(undefined),
                  onSubmit: () => {
                    const name = creating.value.trim()
                    if (name === "") {
                      setCreating({
                        value: creating.value,
                        error: "Enter a folder name.",
                      })
                      return
                    }
                    const nextPath =
                      currentPath === "" ? name : `${currentPath}/${name}`
                    runMutation(
                      { kind: "mkdir", path: nextPath },
                      `Created folder "${name}".`,
                      "create",
                    )
                  },
                }
          }
          renaming={
            renaming === undefined
              ? undefined
              : {
                  id: renaming.path,
                  value: renaming.value,
                  error: renaming.error,
                  onChange: (value) =>
                    setRenaming({ path: renaming.path, value }),
                  onCancel: () => setRenaming(undefined),
                  onSubmit: () => {
                    const newName = renaming.value.trim()
                    if (newName === "") {
                      setRenaming({
                        path: renaming.path,
                        value: renaming.value,
                        error: "Enter a name.",
                      })
                      return
                    }
                    runMutation(
                      { kind: "rename", path: renaming.path, newName },
                      `Renamed to "${newName}".`,
                      "rename",
                    )
                  },
                }
          }
          sort={
            variant === "full"
              ? {
                  field: sortField,
                  direction: sortDirection,
                  onChange: handleSortChange,
                }
              : undefined
          }
          empty={
            listedState.status === "failed"
              ? {
                  icon: "alert",
                  title: copy ? "Copy unavailable" : "Could not load folder",
                  description: copy
                    ? "Return to the current Folder to refresh available copies."
                    : "Check your connection and try again.",
                }
              : offlineComputer !== undefined
                ? {
                    icon: "computers",
                    title: `${offlineComputer} is offline`,
                    description:
                      "This linked folder lives on that computer. Wake it and press Retry to browse.",
                  }
                : query.trim() !== ""
                  ? {
                      icon: "search",
                      title: "No files match",
                      description: "Try a different filename or path.",
                    }
                  : {
                      icon: "folder",
                      title:
                        folder.kind === "Volume" && currentPath === ""
                          ? "This Volume is empty"
                          : "This folder is empty",
                      description: writable
                        ? "Drop files here or use + to create a folder or upload."
                        : folder.kind === "Volume"
                          ? "No files have been published to this Volume yet."
                          : "No files in this folder yet.",
                    }
          }
          onOpenEntry={(entry, element) => {
            if (entry.kind === "folder") {
              setCurrentPath(entry.id)
              setQuery("")
              setNotice(undefined)
              return
            }
            const node = sortedNodes.find((item) => item.path === entry.id)
            if (node === undefined) return
            requestFile(node, "preview", element)
          }}
          onDropExternalFiles={writable ? handleDropExternal : undefined}
          onMoveEntry={writable ? handleMove : undefined}
        />
      )}
    </>
  )
}

export function OuterSharedChatFilesExplorer({
  rootLabel,
  items,
  saveTargetFolder,
  onBackToRoot,
  onOpenItem,
}: {
  readonly rootLabel: string
  readonly items: ReadonlyArray<SharedChatFileItem>
  readonly saveTargetFolder?: { readonly id: string; readonly name: string }
  readonly onBackToRoot: () => void
  readonly onOpenItem: (item: SharedChatFileItem, element?: HTMLElement) => void
}) {
  const [query, setQuery] = useState("")
  const [notice, setNotice] = useState<string>()
  const mutate = useAction(FolderFilesMutateAction)
  const [pendingSave, setPendingSave] = useState<{
    readonly before: unknown
    readonly label: string
  }>()

  const mutateLatest = mutate.state.latest
  const mutateIdle =
    mutate.state.active.length === 0 && mutate.state.queued.length === 0
  if (
    pendingSave !== undefined &&
    mutateLatest !== pendingSave.before &&
    mutateIdle
  ) {
    setPendingSave(undefined)
    if (mutateLatest._tag === "succeeded") {
      const savedPath = mutateLatest.value.paths[0] ?? pendingSave.label
      setNotice(
        `Saved "${savedPath}" to ${saveTargetFolder?.name ?? "Space folder"}.`,
      )
    } else if (mutateLatest._tag === "expected-failure") {
      setNotice(mutateLatest.presentation.label)
    }
  }

  const needle = query.trim().toLowerCase()
  const shown = items.filter(
    (item) =>
      needle === "" ||
      item.attachment.name.toLowerCase().includes(needle) ||
      item.attachment.description.toLowerCase().includes(needle) ||
      (item.originLabel?.toLowerCase().includes(needle) ?? false),
  )

  const entries: ReadonlyArray<FolderExplorerEntry> = shown.map((item) => {
    const visual = fileVisualFor({
      name: item.attachment.name,
      mediaType: item.attachment.document?.mediaType,
      fileKind: item.attachment.fileKind,
    })
    const badge = explorerFileBadge(
      item.attachment.name,
      item.attachment.document?.mediaType,
      item.attachment.fileKind,
    )
    const src =
      item.attachment.document?.src ??
      item.attachment.preview?.src ??
      item.attachment.video?.src
    const detailParts = [
      item.attachment.description,
      item.originLabel,
      item.sentAt !== undefined ? formatModifiedDate(item.sentAt) : undefined,
    ].filter((part): part is string => part !== undefined && part !== "")

    return {
      id: item.id,
      name: item.attachment.name,
      kind: "file",
      icon: visual.icon,
      tileTone: visual.tone,
      badge,
      detail: detailParts.join(" · "),
      menu: [
        {
          id: "open",
          label: "Preview with thread",
          icon: "eye",
          onPress: () => onOpenItem(item),
        },
        ...(saveTargetFolder === undefined
          ? []
          : [
              {
                id: "save-to-folder",
                label: `Save to ${saveTargetFolder.name}`,
                icon: "folder-filled" as const,
                onPress: () => {
                  const stored = item.attachment.stored
                  if (stored !== undefined) {
                    setPendingSave({
                      before: mutate.state.latest,
                      label: item.attachment.name,
                    })
                    mutate.execute({
                      folderId: saveTargetFolder.id,
                      mutation: {
                        kind: "copy_from_message_file",
                        targetDir: "",
                        taskId: stored.taskId,
                        sha256: stored.sha256,
                        name: item.attachment.name,
                      },
                    })
                    return
                  }
                  const savedPath = saveAttachmentToExplorerFolder(
                    saveTargetFolder.id,
                    "",
                    item.attachment,
                    {
                      taskId:
                        item.attachment.sourceTaskId ?? item.messageTaskId,
                      taskTitle: item.originLabel,
                    },
                  )
                  setNotice(`Saved "${savedPath}" to ${saveTargetFolder.name}.`)
                },
              },
            ]),
        ...(src === undefined
          ? []
          : [
              {
                id: "download",
                label: "Download",
                icon: "download" as const,
                onPress: () => triggerDownload(src, item.attachment.name),
              },
            ]),
      ],
    }
  })

  return (
    <FolderExplorer
      variant="compact"
      breadcrumbs={[
        { id: "root", label: rootLabel },
        { id: "shared-in-chat", label: "Shared in chat" },
      ]}
      onNavigateBreadcrumb={(index) => {
        if (index === 0) onBackToRoot()
      }}
      entries={entries}
      query={query}
      onQueryChange={setQuery}
      searchLabel="Filter shared files"
      readOnlyNote="Files and pages sent in this Space's threads"
      statusNotice={notice}
      empty={
        query.trim() !== ""
          ? {
              icon: "search",
              title: "No shared files match",
              description: "Try another filename or type.",
            }
          : {
              icon: "file",
              title: "No files shared in chat yet",
              description:
                "Files, decks, and artifacts sent in this Space will appear here.",
            }
      }
      onOpenEntry={(entry, element) => {
        const matched = shown.find((item) => item.id === entry.id)
        if (matched !== undefined) onOpenItem(matched, element)
      }}
    />
  )
}
