import {
  IGNORE_FILE,
  ignoreScope,
  type IgnoreScope,
} from "@outer/gate/contracts/ignore-scope"
import {
  FOLDER_PACK_LEFT_OUT_FOLDERS,
  FOLDER_PACK_MAX_ENTRIES,
  type FolderPackEntry,
  folderPackHeader,
  folderPackPathIssue,
} from "@outer/gate/contracts/folder-upload"
import { Data, Effect, Option, Predicate } from "effect"
import { useState } from "react"
import * as Base64 from "effect/encoding/Base64"

type UploadFile = Pick<File, "size" | "text">

export type UploadEntry<F extends UploadFile = File> =
  | { readonly kind: "directory"; readonly path: string }
  | { readonly kind: "file"; readonly path: string; readonly file: F }

export type FolderUploadSelection<F extends UploadFile = File> = {
  readonly key: string
  readonly entries: ReadonlyArray<UploadEntry<F>>
  readonly rootName: string | undefined
  readonly files: number
  readonly folders: number
  readonly bytes: number
  readonly leftOutFolders: ReadonlyArray<string>
  readonly leftOutIgnored: number
}

export class FolderUploadUnreadable extends Data.TaggedError(
  "FolderUploadUnreadable",
)<{ readonly message: string }> {}

const unreadable = (message: string) => new FolderUploadUnreadable({ message })

const READ_CONCURRENCY = 16
const SHEBANG = [0x23, 0x21] as const

let selections = 0

export const folderPickingSupported = () =>
  typeof document !== "undefined" &&
  typeof navigator !== "undefined" &&
  "webkitdirectory" in document.createElement("input") &&
  !/Android|iPhone|iPad|iPod/iu.test(navigator.userAgent)

const parentOf = (path: string) => {
  const slash = path.lastIndexOf("/")
  return slash === -1 ? "" : path.slice(0, slash)
}

const ancestorsOf = (path: string) => {
  const found: Array<string> = []
  for (let parent = parentOf(path); parent !== ""; parent = parentOf(parent))
    found.push(parent)
  return found.reverse()
}

const withoutRoot = <F extends UploadFile>(
  entries: ReadonlyArray<UploadEntry<F>>,
) => {
  const roots = new Set(entries.map((entry) => entry.path.split("/")[0] ?? ""))
  const [root] = roots
  const nested =
    roots.size === 1 &&
    root !== undefined &&
    entries.some((entry) => entry.path !== root) &&
    !entries.some((entry) => entry.kind === "file" && entry.path === root)
  const [only] = entries
  if (!nested)
    return {
      entries,
      rootName:
        entries.length === 1 && only?.kind === "file"
          ? only.path.replace(/\.[^./]+$/u, "") || only.path
          : undefined,
    }
  return {
    rootName: root,
    entries: entries.flatMap((entry): ReadonlyArray<UploadEntry<F>> => {
      if (entry.path === root) return []
      const path = entry.path.slice(root.length + 1)
      return [entry.kind === "file" ? { ...entry, path } : { ...entry, path }]
    }),
  }
}

const isLeftOutFolder = (segment: string) =>
  FOLDER_PACK_LEFT_OUT_FOLDERS.includes(segment)

export const selectFolderUpload = <F extends UploadFile>(
  raw: ReadonlyArray<UploadEntry<F>>,
) =>
  Effect.gen(function* () {
    const { entries, rootName } = withoutRoot(raw)
    for (const entry of entries) {
      const issue = folderPackPathIssue(entry.path)
      if (issue !== undefined) return yield* unreadable(issue)
    }
    const leftOutFolders = new Set<string>()
    const kept = entries.filter((entry) => {
      const segment = entry.path
        .split("/")
        .find((part) => isLeftOutFolder(part))
      if (segment === undefined) return true
      leftOutFolders.add(segment)
      return false
    })
    const rules = new Map<string, string>()
    yield* Effect.forEach(
      kept.filter(
        (entry): entry is Extract<UploadEntry<F>, { kind: "file" }> =>
          entry.kind === "file" &&
          (entry.path === IGNORE_FILE ||
            entry.path.endsWith(`/${IGNORE_FILE}`)),
      ),
      (entry) =>
        Effect.tryPromise({
          try: () => entry.file.text(),
          catch: () => unreadable(`${entry.path} could not be read.`),
        }).pipe(
          Effect.map((text) => {
            rules.set(parentOf(entry.path), text)
          }),
        ),
      { concurrency: READ_CONCURRENCY, discard: true },
    )
    const scopes = new Map<string, IgnoreScope>()
    const scopeOf = (directory: string): IgnoreScope => {
      const known = scopes.get(directory)
      if (known !== undefined) return known
      const inherited =
        directory === "" ? ignoreScope() : scopeOf(parentOf(directory))
      const text = rules.get(directory)
      const scope =
        text === undefined ? inherited : inherited.including(directory, text)
      scopes.set(directory, scope)
      return scope
    }
    const ignoredDirectories = new Map<string, boolean>()
    const directoryIgnored = (directory: string): boolean => {
      const known = ignoredDirectories.get(directory)
      if (known !== undefined) return known
      const parent = parentOf(directory)
      const ignored =
        (parent !== "" && directoryIgnored(parent)) ||
        scopeOf(parent).ignores(directory, true)
      ignoredDirectories.set(directory, ignored)
      return ignored
    }
    const ignoredRoots = new Set<string>()
    const included = kept.filter((entry) => {
      const blocked = ancestorsOf(entry.path).find(directoryIgnored)
      if (blocked !== undefined) {
        ignoredRoots.add(blocked)
        return false
      }
      const ignored =
        entry.kind === "directory"
          ? directoryIgnored(entry.path)
          : scopeOf(parentOf(entry.path)).ignores(entry.path, false)
      if (ignored) ignoredRoots.add(entry.path)
      return !ignored
    })
    const directories = new Set<string>()
    for (const entry of included) {
      for (const ancestor of ancestorsOf(entry.path)) directories.add(ancestor)
      if (entry.kind === "directory") directories.add(entry.path)
    }
    const files = included.filter(
      (entry): entry is Extract<UploadEntry<F>, { kind: "file" }> =>
        entry.kind === "file",
    )
    if (files.length + directories.size > FOLDER_PACK_MAX_ENTRIES)
      return yield* unreadable(
        `That holds more than ${FOLDER_PACK_MAX_ENTRIES.toLocaleString("en-US")} files and folders, more than one upload takes. Choose a smaller folder, or make the folder from a folder on one of your computers.`,
      )
    if (files.length + directories.size === 0)
      return yield* unreadable(
        "Nothing in what you chose can be sent: it holds no files or folders, or only ones that are left out.",
      )
    selections += 1
    return {
      key: `selection-${selections}`,
      entries: [
        ...[...directories]
          .sort()
          .map((path): UploadEntry<F> => ({ kind: "directory", path })),
        ...files,
      ],
      rootName,
      files: files.length,
      folders: directories.size,
      bytes: files.reduce((total, entry) => total + entry.file.size, 0),
      leftOutFolders: [...leftOutFolders].sort(),
      leftOutIgnored: ignoredRoots.size,
    } satisfies FolderUploadSelection<F>
  })

const selectionFromFiles = (files: ReadonlyArray<File>) =>
  selectFolderUpload(
    files.map(
      (file): UploadEntry => ({
        kind: "file",
        path:
          file.webkitRelativePath === "" ? file.name : file.webkitRelativePath,
        file,
      }),
    ),
  )

const isFileEntry = (entry: FileSystemEntry): entry is FileSystemFileEntry =>
  entry.isFile

const isDirectoryEntry = (
  entry: FileSystemEntry,
): entry is FileSystemDirectoryEntry => entry.isDirectory

const fileOf = (entry: FileSystemFileEntry) =>
  Effect.callback<File, FolderUploadUnreadable>((resume) => {
    entry.file(
      (file) => resume(Effect.succeed(file)),
      () => resume(Effect.fail(unreadable(`${entry.name} could not be read.`))),
    )
  })

const childrenOf = (entry: FileSystemDirectoryEntry) =>
  Effect.gen(function* () {
    const reader = entry.createReader()
    const children: Array<FileSystemEntry> = []
    for (;;) {
      const batch = yield* Effect.callback<
        ReadonlyArray<FileSystemEntry>,
        FolderUploadUnreadable
      >((resume) => {
        reader.readEntries(
          (entries) => resume(Effect.succeed(entries)),
          () =>
            resume(
              Effect.fail(
                unreadable(`The folder ${entry.name} could not be read.`),
              ),
            ),
        )
      })
      if (batch.length === 0) return children
      children.push(...batch)
    }
  })

const walk = (
  entry: FileSystemEntry,
  prefix: string,
): Effect.Effect<ReadonlyArray<UploadEntry>, FolderUploadUnreadable> =>
  Effect.gen(function* () {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`
    if (isFileEntry(entry))
      return [{ kind: "file", path, file: yield* fileOf(entry) }]
    if (!isDirectoryEntry(entry)) return []
    if (isLeftOutFolder(entry.name)) return [{ kind: "directory", path }]
    const below = yield* Effect.forEach(
      yield* childrenOf(entry),
      (child) => walk(child, path),
      { concurrency: READ_CONCURRENCY },
    )
    return [{ kind: "directory", path } satisfies UploadEntry, ...below.flat()]
  })

export const selectionFromDrop = (transfer: DataTransfer) => {
  const dropped = Array.from(transfer.items).flatMap((item) =>
    item.kind === "file"
      ? Option.toArray(Option.fromNullishOr(item.webkitGetAsEntry()))
      : [],
  )
  const files = Array.from(transfer.files)
  return dropped.length === 0
    ? selectionFromFiles(files)
    : Effect.forEach(dropped, (entry) => walk(entry, ""), {
        concurrency: READ_CONCURRENCY,
      }).pipe(Effect.flatMap((walked) => selectFolderUpload(walked.flat())))
}

const GIGABYTE = 1_000_000_000
const MEGABYTE = 1_000_000
const KILOBYTE = 1_000

const readableBytes = (bytes: number) => {
  if (bytes >= GIGABYTE) return `${(bytes / GIGABYTE).toFixed(1)} GB`
  if (bytes >= MEGABYTE) return `${(bytes / MEGABYTE).toFixed(1)} MB`
  if (bytes >= KILOBYTE) return `${Math.round(bytes / KILOBYTE)} KB`
  return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`
}

const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

export const selectionSummary = (
  selection: FolderUploadSelection<UploadFile>,
) =>
  selection.folders === 0
    ? `${counted(selection.files, "file", "files")} · ${readableBytes(selection.bytes)}`
    : `${counted(selection.files, "file", "files")} in ${counted(selection.folders, "folder", "folders")} · ${readableBytes(selection.bytes)}`

export const selectionLeftOut = (
  selection: FolderUploadSelection<UploadFile>,
) => {
  const parts = [
    ...(selection.leftOutFolders.length === 0
      ? []
      : [
          selection.leftOutFolders.length === 1
            ? `the ${selection.leftOutFolders[0]} folder`
            : `the ${selection.leftOutFolders.join(" and ")} folders`,
        ]),
    ...(selection.leftOutIgnored === 0
      ? []
      : [
          `${counted(selection.leftOutIgnored, "item", "items")} its .gitignore leaves out`,
        ]),
  ]
  return parts.length === 0 ? undefined : `Not sent: ${parts.join(" and ")}.`
}

const executable = (file: File) =>
  file.size < SHEBANG.length
    ? Effect.succeed(false)
    : Effect.tryPromise({
        try: () => file.slice(0, SHEBANG.length).arrayBuffer(),
        catch: () => unreadable(`${file.name} could not be read.`),
      }).pipe(
        Effect.map((buffer) => {
          const bytes = new Uint8Array(buffer)
          return bytes[0] === SHEBANG[0] && bytes[1] === SHEBANG[1]
        }),
      )

export const folderPackPrefix = <F extends UploadFile>(
  selection: FolderUploadSelection<F>,
  runsAsScript: (file: F) => Effect.Effect<boolean, FolderUploadUnreadable>,
) =>
  Effect.gen(function* () {
    const entries = yield* Effect.forEach(
      selection.entries,
      (entry): Effect.Effect<FolderPackEntry, FolderUploadUnreadable> =>
        entry.kind === "directory"
          ? Effect.succeed({ kind: "directory", path: entry.path })
          : runsAsScript(entry.file).pipe(
              Effect.map((runs) => ({
                kind: "file" as const,
                path: entry.path,
                size: entry.file.size,
                executable: runs,
              })),
            ),
      { concurrency: READ_CONCURRENCY },
    )
    const manifest = JSON.stringify({ entries })
    return folderPackHeader(manifest) + manifest
  })

export const folderPackOf = (selection: FolderUploadSelection) =>
  Effect.gen(function* () {
    const header = yield* folderPackPrefix(selection, executable)
    const blob = new Blob([
      header,
      ...selection.entries.flatMap((entry) =>
        entry.kind === "file" ? [entry.file] : [],
      ),
    ])
    return blob
  })

type FolderUploadProgress = {
  readonly phase: "sending" | "creating"
  readonly sentBytes: number
  readonly sizeBytes: number
  readonly reconnecting: boolean
}

const progress = new Map<string, FolderUploadProgress>()
const stops = new Map<string, () => void>()
const watchers = new Set<() => void>()

export const reportFolderUpload = (
  uploadId: string,
  current: FolderUploadProgress | undefined,
) => {
  if (current === undefined) progress.delete(uploadId)
  else progress.set(uploadId, current)
  for (const watcher of watchers) watcher()
}

export const folderUploadProgressOf = (uploadId: string) =>
  progress.get(uploadId)

export const watchFolderUploads = (watcher: () => void) => {
  watchers.add(watcher)
  return () => {
    watchers.delete(watcher)
  }
}

export const whenFolderUploadStopped = (uploadId: string, stop: () => void) => {
  stops.set(uploadId, stop)
  return () => {
    if (stops.get(uploadId) === stop) stops.delete(uploadId)
  }
}

export const stopFolderUpload = (uploadId: string) => {
  const stop = stops.get(uploadId)
  stops.delete(uploadId)
  stop?.()
}

const newFolderUploadId = () => `folder.${globalThis.crypto.randomUUID()}`

const DATA_URL_BASE64 = ";base64,"
export const dataUrlBase64 = (bytes: Uint8Array) =>
  Effect.callback<string>((resume) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = Predicate.isString(reader.result) ? reader.result : ""
      const at = url.indexOf(DATA_URL_BASE64)
      resume(
        at < 0
          ? Effect.sync(() => Base64.encode(bytes))
          : Effect.succeed(url.slice(at + DATA_URL_BASE64.length)),
      )
    }
    reader.onerror = () => resume(Effect.sync(() => Base64.encode(bytes)))
    reader.readAsDataURL(new Blob([new Uint8Array(bytes)]))
  })

export type FolderUploadPick = {
  readonly selection?: FolderUploadSelection | undefined
  readonly reading: boolean
  readonly error?: string | undefined
  readonly uploadId: string
}

export const useFolderUploadPick = (initial?: FolderUploadSelection) => {
  const [pick, setPick] = useState<FolderUploadPick>(() => ({
    selection: initial,
    reading: false,
    uploadId: newFolderUploadId(),
  }))
  const read = (
    reading: Effect.Effect<FolderUploadSelection, FolderUploadUnreadable>,
  ) => {
    setPick((current) => ({ ...current, reading: true, error: undefined }))
    void Effect.runPromise(
      reading.pipe(
        Effect.match({
          onSuccess: (selection) =>
            setPick({
              selection,
              reading: false,
              uploadId: newFolderUploadId(),
            }),
          onFailure: (failure) =>
            setPick((current) => ({
              ...current,
              reading: false,
              error: failure.message,
            })),
        }),
      ),
    )
  }
  return {
    pick,
    onFiles: (files: ReadonlyArray<File>) => read(selectionFromFiles(files)),
    onDrop: (transfer: DataTransfer) => read(selectionFromDrop(transfer)),
  }
}

export const uploadSourceStateOf = (input: {
  readonly pick: FolderUploadPick
  readonly progress: FolderUploadProgress | null | undefined
  readonly computerName: string | undefined
}) => {
  const { pick, progress } = input
  if (progress !== undefined && progress !== null) {
    const percent =
      progress.sizeBytes === 0
        ? 100
        : (progress.sentBytes * 100) / progress.sizeBytes
    if (progress.phase === "creating")
      return {
        kind: "sending" as const,
        summary:
          input.computerName === undefined
            ? "Making the folder from the files…"
            : `Making the folder on ${input.computerName}…`,
        percent: 100,
      }
    return {
      kind: "sending" as const,
      summary: `Sending ${readableBytes(progress.sentBytes)} of ${readableBytes(progress.sizeBytes)}`,
      percent,
      detail: progress.reconnecting
        ? "The connection dropped. Trying again…"
        : undefined,
    }
  }
  if (pick.reading) return { kind: "reading" as const }
  if (pick.selection === undefined) return { kind: "empty" as const }
  return {
    kind: "chosen" as const,
    summary: selectionSummary(pick.selection),
    detail: selectionLeftOut(pick.selection),
  }
}
