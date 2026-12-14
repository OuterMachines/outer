import {
  listExplorerVolume,
  readExplorerVolume,
  volumeExplorerFailure,
  type VolumeExplorerRequest,
} from "#outer/folders/volume-explorer"
import {
  changeExplorerVolume,
  type VolumeUpload,
} from "#outer/folders/volume-explorer-write"
import {
  inaccessible,
  invalid,
  waitForVolume,
} from "#outer/folders/volume-storage"
import * as Fs from "node:fs"
import * as Path from "node:path"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import {
  FOLDER_FILE_MAX_READ_BYTES,
  type FolderFileEntry,
  type FolderFilesListResult,
  type FolderFilesMutateInput,
  type ManagedFileTreeEntry,
  type SpaceFolder,
  SpaceFolderError,
  type SpaceFolderId,
  SpaceFolderService,
  type SpaceFolderVersion,
  type SpaceFolderVersionId,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { leadFolderHeadKey } from "@outer/gate/contracts/lead"
import { and, desc, eq, isNotNull } from "drizzle-orm"
import { outerSpaceFolderVersions } from "#outer/database/space-folder-schema"
import { outerLeadWriteOutbox } from "#outer/lead/records-schema"
import { pendingFolderVersions } from "#outer/folders/pending-folder-versions"
import * as Base64 from "effect/encoding/Base64"
import { Clock, Effect, Option, Result, Stream, type Types } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import { taskMessageFileNamed } from "#outer/conversation/message-file-read"
import { FolderMirrors } from "#outer/folders/folder-mirrors"
import {
  folderStreamAuthor,
  readFolderLocation,
} from "#outer/folders/folder-stream"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  manifestAddressOf,
  type SpaceFolderListing,
} from "#outer/folders/space-folder-files"
import { TaskQueryService } from "#outer/task/queries/service"
import { viewerVisibleTask } from "#outer/task/queries/viewer-visible-task"

const DEFAULT_LIST_LIMIT = 500
const MAX_LIST_LIMIT = 1_000
const HISTORY_VERSIONS_READ = 50
const MAX_LOCAL_SEARCH_VISITS = 8_000
const MAX_UPLOAD_TOTAL_BYTES = 64 * 1024 * 1024
const DEFAULT_FILE_MODE = 0o644
const DEFAULT_DIR_MODE = 0o755

const EXTENSION_MEDIA_TYPES = new Map<string, string>([
  [
    "pptx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ],
  [
    "ppsx",
    "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
  ],
  [
    "potx",
    "application/vnd.openxmlformats-officedocument.presentationml.template",
  ],
  [
    "docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  [
    "dotx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
  ],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [
    "xltx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.template",
  ],
  ["pdf", "application/pdf"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["svg", "image/svg+xml"],
  ["avif", "image/avif"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
  ["mov", "video/quicktime"],
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["m4a", "audio/mp4"],
  ["ogg", "audio/ogg"],
  ["html", "text/html; charset=utf-8"],
  ["htm", "text/html; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["js", "application/javascript; charset=utf-8"],
  ["mjs", "application/javascript; charset=utf-8"],
  ["ts", "text/plain; charset=utf-8"],
  ["tsx", "text/plain; charset=utf-8"],
  ["jsx", "text/plain; charset=utf-8"],
  ["json", "application/json; charset=utf-8"],
  ["jsonl", "text/plain; charset=utf-8"],
  ["md", "text/markdown; charset=utf-8"],
  ["markdown", "text/markdown; charset=utf-8"],
  ["txt", "text/plain; charset=utf-8"],
  ["csv", "text/csv; charset=utf-8"],
  ["tsv", "text/tab-separated-values; charset=utf-8"],
  ["diff", "text/x-diff; charset=utf-8"],
  ["patch", "text/x-patch; charset=utf-8"],
  ["xml", "application/xml; charset=utf-8"],
  ["yaml", "text/yaml; charset=utf-8"],
  ["yml", "text/yaml; charset=utf-8"],
  ["sh", "text/plain; charset=utf-8"],
  ["py", "text/plain; charset=utf-8"],
  ["rs", "text/plain; charset=utf-8"],
  ["go", "text/plain; charset=utf-8"],
  ["sql", "text/plain; charset=utf-8"],
  ["toml", "text/plain; charset=utf-8"],
  ["log", "text/plain; charset=utf-8"],
  ["zip", "application/zip"],
])

function inferMediaType(filePath: string): string {
  const dot = filePath.lastIndexOf(".")
  if (dot <= 0) return "application/octet-stream"
  const ext = filePath.slice(dot + 1).toLowerCase()
  return EXTENSION_MEDIA_TYPES.get(ext) ?? "application/octet-stream"
}

function isVcsSegment(segment: string): boolean {
  const lower = segment.normalize("NFC").toLowerCase()
  return lower === ".git" || lower === ".jj"
}

function normalizeRelativePath(
  raw: string,
  allowEmpty: boolean,
  folderId: SpaceFolderId,
): Effect.Effect<string, SpaceFolderError> {
  const trimmed = raw
    .replaceAll("\\", "/")
    .replace(/^\/+/u, "")
    .replace(/\/+$/u, "")
  if (trimmed === "") {
    return allowEmpty
      ? Effect.succeed("")
      : Effect.fail(
          new SpaceFolderError({
            code: "manifest_invalid",
            message: "Path must not be empty.",
            folderId,
          }),
        )
  }
  if (trimmed.includes("\u0000")) {
    return Effect.fail(
      new SpaceFolderError({
        code: "manifest_invalid",
        message: "Path contains invalid characters.",
        folderId,
      }),
    )
  }
  const parts = trimmed.split("/")
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") {
      return Effect.fail(
        new SpaceFolderError({
          code: "manifest_invalid",
          message: "Path must stay inside the folder.",
          folderId,
        }),
      )
    }
    if (isVcsSegment(part)) {
      return Effect.fail(
        new SpaceFolderError({
          code: "manifest_invalid",
          message:
            "Internal repository metadata (.git / .jj) cannot be accessed.",
          folderId,
        }),
      )
    }
  }
  return Effect.succeed(parts.join("/"))
}

function validateSingleName(
  raw: string,
  folderId: SpaceFolderId,
): Effect.Effect<string, SpaceFolderError> {
  const name = raw.trim()
  if (
    name === "" ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\u0000") ||
    isVcsSegment(name)
  ) {
    return Effect.fail(
      new SpaceFolderError({
        code: "manifest_invalid",
        message: `"${raw}" is not a valid file or folder name.`,
        folderId,
      }),
    )
  }
  return Effect.succeed(name)
}

function parentDirOf(path: string): string {
  const slash = path.lastIndexOf("/")
  return slash < 0 ? "" : path.slice(0, slash)
}

function baseNameOf(path: string): string {
  const slash = path.lastIndexOf("/")
  return slash < 0 ? path : path.slice(slash + 1)
}

function joinRelPath(dir: string, name: string): string {
  return dir === "" ? name : `${dir}/${name}`
}

function isManagedFolder(
  folder: SpaceFolder,
  head: SpaceFolderVersion | null,
): boolean {
  if (head !== null && Option.isSome(manifestAddressOf(head))) return true
  return folder.kindId === "outer.native.managed-file-tree"
}

function isHiddenEntryPath(path: string): boolean {
  return path.split("/").some(isVcsSegment)
}

function resolveLocalFolderRoot(input: {
  readonly actor: OwnerPrincipalRef
  readonly folder: SpaceFolder
}) {
  return Effect.gen(function* () {
    const identity = yield* LocalComputerIdentity
    const localComputer = yield* identity.current().pipe(
      Effect.mapError(
        (cause) =>
          new SpaceFolderError({
            code: "provider_unavailable",
            message: "Local computer identity is unavailable.",
            folderId: input.folder.folderId,
            cause,
          }),
      ),
    )
    const localComputerId = localComputer.computerId
    const mirrors = yield* FolderMirrors
    const listedMirrors = yield* mirrors
      .list(input.actor, { folderId: input.folder.folderId })
      .pipe(
        Effect.catch(() =>
          Effect.succeed({
            localComputerId,
            mirrors: [],
          }),
        ),
      )
    const localMirror = listedMirrors.mirrors.find(
      (mirror) => mirror.computerId === localComputerId,
    )
    if (localMirror !== undefined) {
      return {
        kind: "local" as const,
        rootPath: localMirror.localPath,
      }
    }

    const database = yield* SqliteGatewayDatabase
    const location = yield* readFolderLocation({
      database,
      spaceId: input.folder.spaceId,
      folderId: input.folder.folderId,
    }).pipe(Effect.option)

    if (Option.isSome(location) && location.value.source !== undefined) {
      if (location.value.source.computerId === localComputerId) {
        return {
          kind: "local" as const,
          rootPath: location.value.source.path,
        }
      }
      const remoteMirror = listedMirrors.mirrors.find(
        (mirror) => mirror.computerId === location.value.source?.computerId,
      )
      return {
        kind: "offline" as const,
        computer:
          remoteMirror?.computerName ?? location.value.source.computerId,
      }
    }

    const anyRemoteMirror = listedMirrors.mirrors[0]
    if (anyRemoteMirror !== undefined) {
      return {
        kind: "offline" as const,
        computer: anyRemoteMirror.computerName ?? anyRemoteMirror.computerId,
      }
    }

    return {
      kind: "offline" as const,
      computer: "Owning computer",
    }
  })
}

function resolveContainedLocalPath(
  rootPath: string,
  relativePath: string,
  folderId: SpaceFolderId,
): Effect.Effect<string, SpaceFolderError> {
  return Effect.try({
    try: () => {
      const realRoot = Fs.realpathSync(rootPath)
      const target =
        relativePath === "" ? realRoot : Path.resolve(realRoot, relativePath)
      const realTarget = Fs.realpathSync(target)
      const rel = Path.relative(realRoot, realTarget)
      if (rel.startsWith("..") || Path.isAbsolute(rel)) {
        throw new Error("outside_root")
      }
      return realTarget
    },
    catch: (cause) =>
      new SpaceFolderError({
        code:
          cause instanceof Error && cause.message === "outside_root"
            ? "folder_authorization_denied"
            : "managed_path_missing",
        message:
          cause instanceof Error && cause.message === "outside_root"
            ? "Path escapes the folder root."
            : "File or directory was not found.",
        folderId,
        cause,
      }),
  })
}

function fileDigestsOf(
  manifest: SpaceFolderListing,
  paths: ReadonlySet<string>,
): Map<string, string> {
  const result = new Map<string, string>()
  for (const entry of manifest.entries) {
    if (entry.kind === "file" && paths.has(entry.path)) {
      result.set(entry.path, entry.blobAddress)
    }
  }
  return result
}

function resolveManagedProvenance(input: {
  readonly actor: OwnerPrincipalRef
  readonly head: SpaceFolderListing
  readonly targetFilePaths: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    const changes = new Map<
      string,
      { readonly at: string; readonly taskId: string | null }
    >()
    if (input.targetFilePaths.size === 0) return changes

    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const pending = fileDigestsOf(input.head, input.targetFilePaths)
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
      read += 1
    ) {
      const parent = yield* repository
        .getVersion(input.actor, current.version.parentVersionRef.versionId)
        .pipe(
          Effect.flatMap(runtime.spaceFolderManifest),
          Effect.map(Option.some),
          Effect.catch(() => Effect.succeedNone),
        )
      if (Option.isNone(parent)) break
      const before = fileDigestsOf(parent.value, new Set(pending.keys()))
      for (const [path, digest] of pending) {
        if (before.get(path) !== digest) {
          changes.set(path, changeOf(current))
          pending.delete(path)
        }
      }
      current = parent.value
    }
    for (const path of pending.keys()) {
      changes.set(path, changeOf(current))
    }
    return changes
  })
}

function canEditFolder(input: {
  readonly actor: OwnerPrincipalRef
  readonly folder: SpaceFolder
}) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const owner = yield* repository.ownerForFolder(input.folder.folderId)
    if (ownerPrincipalRefsEqual(owner, input.actor)) return true
    return false
  })
}

type FolderRead = {
  readonly actor: OwnerPrincipalRef
  readonly folderId: SpaceFolderId
  readonly reviewVersion?: SpaceFolderVersionId | undefined
  readonly pendingVersion?: string | undefined
  readonly pendingFrom?: string | undefined
}

const folderCopies = (
  request: FolderRead,
  folder: SpaceFolder,
  listing: boolean,
) =>
  Effect.gen(function* () {
    const service = yield* SpaceFolderService
    const { actor, folderId, reviewVersion, pendingFrom, pendingVersion } =
      request
    const pending = pendingFrom !== undefined || pendingVersion !== undefined
    const unavailable = new SpaceFolderError({
      code: "folder_missing",
      message: "That copy is unavailable for this Folder.",
      folderId,
    })
    const current = yield* service.head(actor, folderId).pipe(
      Effect.map(Option.some),
      Effect.catchIf(
        (cause) =>
          cause.code === "managed_path_missing" ||
          cause.code === "folder_missing",
        () => Effect.succeedNone,
      ),
    )
    const managed = isManagedFolder(folder, Option.getOrNull(current))
    const owner =
      managed &&
      folder.status === "active" &&
      (listing || reviewVersion !== undefined || pending) &&
      (yield* canEditFolder({ actor, folder }))
    let head = current
    let waitingForSync: boolean | undefined
    let conflicts: FolderFilesListResult["conflicts"]
    let pendingVersions: FolderFilesListResult["pendingVersions"]
    if (
      (pending || reviewVersion !== undefined) &&
      (!owner || (pending && reviewVersion !== undefined))
    )
      return yield* Effect.fail(unavailable)
    if (owner && !pending && Option.isSome(current)) {
      const db = (yield* SqliteGatewayDatabase).db
      if (
        listing &&
        reviewVersion === undefined &&
        actor.kind === "context_identity"
      ) {
        const queued = yield* db
          .select({ id: outerLeadWriteOutbox.writeId })
          .from(outerLeadWriteOutbox)
          .where(
            and(
              eq(outerLeadWriteOutbox.owner, actor.contextIdentityId),
              eq(outerLeadWriteOutbox.objectKey, leadFolderHeadKey(folderId)),
            ),
          )
          .limit(1)
          .get()
          .pipe(Effect.mapError(() => unavailable))
        if (queued) waitingForSync = true
      }
      const versions = yield* db
        .select({
          savedVersion: outerSpaceFolderVersions.versionId,
          acceptedVersion: outerSpaceFolderVersions.conflictWith,
          savedAt: outerSpaceFolderVersions.createdAt,
        })
        .from(outerSpaceFolderVersions)
        .where(
          and(
            eq(outerSpaceFolderVersions.folderId, folderId),
            eq(outerSpaceFolderVersions.folderGeneration, folder.generation),
            isNotNull(outerSpaceFolderVersions.conflictWith),
          ),
        )
        .orderBy(desc(outerSpaceFolderVersions.createdAt))
        .limit(HISTORY_VERSIONS_READ)
        .all()
        .pipe(Effect.mapError(() => unavailable))
      if (versions.length > 0)
        conflicts = versions.flatMap(
          ({ savedVersion, acceptedVersion, savedAt }) =>
            acceptedVersion === null
              ? []
              : [{ savedVersion, acceptedVersion, savedAt }],
        )
    }
    if (reviewVersion !== undefined) {
      if (
        !conflicts?.some(
          (pair) =>
            pair.savedVersion === reviewVersion ||
            pair.acceptedVersion === reviewVersion,
        )
      )
        return yield* Effect.fail(unavailable)
      const version = yield* service.getVersion(actor, reviewVersion)
      if (
        version.ref.folderId !== folderId ||
        version.ref.folderGeneration !== folder.generation ||
        Option.isNone(manifestAddressOf(version))
      )
        return yield* Effect.fail(unavailable)
      head = Option.some(version)
    } else if (owner) {
      const other = yield* pendingFolderVersions({
        actor,
        folder,
        pendingFrom,
        pendingVersion,
      })
      pendingVersions = other.pendingVersions
      if (pending) {
        if (
          other.head === undefined ||
          other.head.ref.folderId !== folderId ||
          other.head.ref.folderGeneration !== folder.generation ||
          other.head.ref.versionId !== pendingVersion ||
          Option.isNone(manifestAddressOf(other.head))
        )
          return yield* Effect.fail(unavailable)
        head = Option.some(other.head)
      }
    }
    return {
      head,
      waitingForSync,
      conflicts,
      pendingVersions,
      writable: owner && !pending && reviewVersion === undefined,
    }
  })

export function listFolderFiles(
  input: FolderRead &
    VolumeExplorerRequest & {
      readonly path?: string | undefined
      readonly query?: string | undefined
      readonly limit?: number | undefined
    },
) {
  if (!input.folderId.startsWith("volume:"))
    return listVersionedFolderFiles(input)
  return listExplorerVolume(
    {
      ...input,
      path: input.path ?? "",
      query: (input.query ?? "").trim().toLowerCase(),
      limit: Math.min(
        MAX_LIST_LIMIT,
        Math.max(1, input.limit ?? DEFAULT_LIST_LIMIT),
      ),
    },
    inferMediaType,
  )
}

function listVersionedFolderFiles(
  input: FolderRead & {
    readonly path?: string | undefined
    readonly query?: string | undefined
    readonly limit?: number | undefined
  },
): Effect.Effect<
  FolderFilesListResult,
  SpaceFolderError,
  | SpaceFolderService
  | SpaceFolderRepository
  | SpaceFolderRuntimeService
  | FolderMirrors
  | LocalComputerIdentity
  | SqliteGatewayDatabase
> {
  return Effect.gen(function* () {
    const service = yield* SpaceFolderService
    const runtime = yield* SpaceFolderRuntimeService
    const folder = yield* service.get(input.actor, input.folderId)
    const relPath = yield* normalizeRelativePath(
      input.path ?? "",
      true,
      input.folderId,
    )
    const query = (input.query ?? "").trim().toLowerCase()
    const limit = Math.min(
      MAX_LIST_LIMIT,
      Math.max(1, input.limit ?? DEFAULT_LIST_LIMIT),
    )
    const { head, writable, waitingForSync, conflicts, pendingVersions } =
      yield* folderCopies(input, folder, true)

    if (isManagedFolder(folder, Option.getOrNull(head))) {
      if (Option.isNone(head)) {
        return {
          folderId: folder.folderId,
          path: relPath,
          writable,
          pendingVersions,
          truncated: false,
          entries: [],
        }
      }
      const listing = yield* runtime.spaceFolderManifest(head.value)
      const visible = listing.entries.filter(
        (entry) => !isHiddenEntryPath(entry.path),
      )

      // Synthesize implicit parent directories so every nested file has its dir rows.
      const byPath = new Map<string, ManagedFileTreeEntry>()
      for (const entry of visible) {
        byPath.set(entry.path, entry)
        const parts = entry.path.split("/")
        for (let i = 1; i < parts.length; i += 1) {
          const dirPath = parts.slice(0, i).join("/")
          if (!byPath.has(dirPath)) {
            byPath.set(dirPath, {
              kind: "directory",
              path: dirPath,
              mode: DEFAULT_DIR_MODE,
            })
          }
        }
      }

      const childCounts = new Map<string, number>()
      for (const entry of byPath.values()) {
        const parent = parentDirOf(entry.path)
        childCounts.set(parent, (childCounts.get(parent) ?? 0) + 1)
      }

      const matched: Array<ManagedFileTreeEntry> = []
      for (const entry of byPath.values()) {
        if (query === "") {
          if (parentDirOf(entry.path) === relPath) matched.push(entry)
        } else {
          if (relPath !== "" && !entry.path.startsWith(`${relPath}/`)) continue
          const name = baseNameOf(entry.path).toLowerCase()
          if (
            name.includes(query) ||
            entry.path.toLowerCase().includes(query)
          ) {
            matched.push(entry)
          }
        }
      }

      matched.sort((left, right) => {
        const leftIsDir = left.kind === "directory"
        const rightIsDir = right.kind === "directory"
        if (leftIsDir !== rightIsDir) return leftIsDir ? -1 : 1
        return left.path.localeCompare(right.path)
      })

      const truncated = matched.length > limit
      const sliced = truncated ? matched.slice(0, limit) : matched
      const targetFilePaths = new Set(
        sliced
          .filter((entry) => entry.kind === "file")
          .map((entry) => entry.path),
      )
      const provenance = yield* resolveManagedProvenance({
        actor: input.actor,
        head: listing,
        targetFilePaths,
      })

      const entries: Array<FolderFileEntry> = sliced.map((entry) => {
        const name = baseNameOf(entry.path)
        if (entry.kind === "directory") {
          return {
            path: entry.path,
            name,
            kind: "dir",
            sizeBytes: 0,
            modifiedAt: listing.version.createdAt,
            itemCount: childCounts.get(entry.path) ?? 0,
          }
        }
        const info = provenance.get(entry.path)
        const mediaType = inferMediaType(name)
        const fileEntry: Types.Mutable<FolderFileEntry> = {
          path: entry.path,
          name,
          kind: "file",
          sizeBytes: entry.kind === "file" ? entry.byteLength : 0,
          modifiedAt: info?.at ?? listing.version.createdAt,
        }
        if (mediaType !== "application/octet-stream")
          fileEntry.mediaType = mediaType
        if (info?.taskId) fileEntry.producerTaskId = info.taskId
        return fileEntry
      })

      return {
        folderId: folder.folderId,
        path: relPath,
        writable,
        waitingForSync,
        conflicts,
        pendingVersions,
        truncated,
        entries,
      }
    }

    // Linked local / Git / Jujutsu folder (read-only browse in v1)
    const location = yield* resolveLocalFolderRoot({
      actor: input.actor,
      folder,
    })
    if (location.kind === "offline") {
      return {
        folderId: folder.folderId,
        path: relPath,
        writable: false,
        offlineComputer: location.computer,
        truncated: false,
        entries: [],
      }
    }

    const dirDiskPath = yield* resolveContainedLocalPath(
      location.rootPath,
      relPath,
      folder.folderId,
    )

    const result = yield* Effect.try({
      try: () => {
        const entries: Array<FolderFileEntry> = []
        let truncated = false

        if (query === "") {
          const dirents = Fs.readdirSync(dirDiskPath, { withFileTypes: true })
          for (const dirent of dirents) {
            if (isVcsSegment(dirent.name) || dirent.isSymbolicLink()) continue
            const childRel = joinRelPath(relPath, dirent.name)
            const childDisk = Path.join(dirDiskPath, dirent.name)
            let stat: Fs.Stats
            try {
              stat = Fs.lstatSync(childDisk)
            } catch {
              continue
            }
            if (stat.isSymbolicLink()) continue
            const isDir = stat.isDirectory()
            if (!isDir && !stat.isFile()) continue
            let itemCount: number | undefined
            if (isDir) {
              try {
                itemCount = Fs.readdirSync(childDisk, {
                  withFileTypes: true,
                }).filter(
                  (child) =>
                    !isVcsSegment(child.name) && !child.isSymbolicLink(),
                ).length
              } catch {
                itemCount = 0
              }
            }
            const mediaType = isDir ? undefined : inferMediaType(dirent.name)
            const localEntry: Types.Mutable<FolderFileEntry> = {
              path: childRel,
              name: dirent.name,
              kind: isDir ? "dir" : "file",
              sizeBytes: isDir ? 0 : stat.size,
              modifiedAt: stat.mtime.toISOString(),
            }
            if (
              mediaType !== undefined &&
              mediaType !== "application/octet-stream"
            )
              localEntry.mediaType = mediaType
            if (itemCount !== undefined) localEntry.itemCount = itemCount
            entries.push(localEntry)
            if (entries.length >= limit) {
              truncated = true
              break
            }
          }
        } else {
          const queue: Array<{ readonly rel: string; readonly disk: string }> =
            [{ rel: relPath, disk: dirDiskPath }]
          const visitedDirs = new Set<string>()
          try {
            const rootStat = Fs.lstatSync(dirDiskPath)
            visitedDirs.add(`${rootStat.dev}:${rootStat.ino}`)
          } catch {
            // ignore
          }
          let visited = 0
          while (queue.length > 0 && entries.length < limit) {
            const current = queue.shift()
            if (current === undefined) break
            let dirents: Array<Fs.Dirent>
            try {
              dirents = Fs.readdirSync(current.disk, { withFileTypes: true })
            } catch {
              continue
            }
            for (const dirent of dirents) {
              visited += 1
              if (visited > MAX_LOCAL_SEARCH_VISITS) {
                truncated = true
                break
              }
              if (
                isVcsSegment(dirent.name) ||
                dirent.name === "node_modules" ||
                dirent.isSymbolicLink()
              )
                continue
              const childRel = joinRelPath(current.rel, dirent.name)
              const childDisk = Path.join(current.disk, dirent.name)
              let stat: Fs.Stats
              try {
                stat = Fs.lstatSync(childDisk)
              } catch {
                continue
              }
              if (stat.isSymbolicLink()) continue
              const isDir = stat.isDirectory()
              if (isDir) {
                const dirKey = `${stat.dev}:${stat.ino}`
                if (!visitedDirs.has(dirKey)) {
                  visitedDirs.add(dirKey)
                  queue.push({ rel: childRel, disk: childDisk })
                }
              }
              if (!isDir && !stat.isFile()) continue
              if (
                dirent.name.toLowerCase().includes(query) ||
                childRel.toLowerCase().includes(query)
              ) {
                const mediaType = isDir
                  ? undefined
                  : inferMediaType(dirent.name)
                const matchedEntry: Types.Mutable<FolderFileEntry> = {
                  path: childRel,
                  name: dirent.name,
                  kind: isDir ? "dir" : "file",
                  sizeBytes: isDir ? 0 : stat.size,
                  modifiedAt: stat.mtime.toISOString(),
                }
                if (
                  mediaType !== undefined &&
                  mediaType !== "application/octet-stream"
                )
                  matchedEntry.mediaType = mediaType
                entries.push(matchedEntry)
                if (entries.length >= limit) {
                  truncated = true
                  break
                }
              }
            }
          }
        }

        entries.sort((left, right) => {
          if (left.kind !== right.kind) return left.kind === "dir" ? -1 : 1
          return left.name.localeCompare(right.name)
        })
        return { entries, truncated }
      },
      catch: (cause) =>
        new SpaceFolderError({
          code: "provider_unavailable",
          message: "Could not read folder contents from disk.",
          folderId: folder.folderId,
          cause,
        }),
    })

    return {
      folderId: folder.folderId,
      path: relPath,
      writable: false,
      truncated: result.truncated,
      entries: result.entries,
    }
  })
}

export function readFolderFileContent(
  input: FolderRead &
    VolumeExplorerRequest & {
      readonly path: string
      readonly revision?: string | undefined
      readonly range?: string | undefined
    },
) {
  return Effect.gen(function* () {
    if (!input.folderId.startsWith("volume:"))
      return yield* readVersionedFolderFileContent(input)
    const name = baseNameOf(input.path)
    const content = yield* readExplorerVolume(input)
    return { ...content, name, mediaType: inferMediaType(name) }
  })
}

function readVersionedFolderFileContent(
  input: FolderRead & {
    readonly path: string
  },
): Effect.Effect<
  {
    readonly name: string
    readonly mediaType: string
    readonly bytes: Uint8Array
  },
  SpaceFolderError,
  | SpaceFolderService
  | SpaceFolderRepository
  | SpaceFolderRuntimeService
  | FolderMirrors
  | LocalComputerIdentity
  | SqliteGatewayDatabase
> {
  return Effect.gen(function* () {
    const service = yield* SpaceFolderService
    const runtime = yield* SpaceFolderRuntimeService
    const folder = yield* service.get(input.actor, input.folderId)
    const relPath = yield* normalizeRelativePath(
      input.path,
      false,
      input.folderId,
    )
    const name = baseNameOf(relPath)
    const mediaType = inferMediaType(name)
    const { head } = yield* folderCopies(input, folder, false)

    if (isManagedFolder(folder, Option.getOrNull(head))) {
      if (Option.isNone(head)) {
        return yield* Effect.fail(
          new SpaceFolderError({
            code: "folder_missing",
            message: "This folder has no files yet.",
            folderId: folder.folderId,
          }),
        )
      }
      const listing = yield* runtime.spaceFolderManifest(head.value)
      const entry = listing.entries.find(
        (candidate) => candidate.path === relPath && candidate.kind === "file",
      )
      if (entry === undefined || entry.kind !== "file") {
        return yield* Effect.fail(
          new SpaceFolderError({
            code: "folder_missing",
            message: `File "${relPath}" was not found.`,
            folderId: folder.folderId,
          }),
        )
      }
      if (entry.byteLength > FOLDER_FILE_MAX_READ_BYTES) {
        return yield* Effect.fail(
          new SpaceFolderError({
            code: "manifest_invalid",
            message: `File "${relPath}" exceeds the 64 MB preview limit.`,
            folderId: folder.folderId,
          }),
        )
      }
      const bytes = yield* runtime.spaceFolderBytes(
        entry.blobAddress,
        head.value,
      )
      return { name, mediaType, bytes }
    }

    const location = yield* resolveLocalFolderRoot({
      actor: input.actor,
      folder,
    })
    if (location.kind === "offline") {
      return yield* Effect.fail(
        new SpaceFolderError({
          code: "provider_unavailable",
          message: `${location.computer} is offline.`,
          folderId: folder.folderId,
        }),
      )
    }

    const fileDiskPath = yield* resolveContainedLocalPath(
      location.rootPath,
      relPath,
      folder.folderId,
    )
    const bytes = yield* Effect.tryPromise({
      try: async () => {
        const stat = await Fs.promises.stat(fileDiskPath)
        if (!stat.isFile()) {
          throw new Error("not_a_file")
        }
        if (stat.size > FOLDER_FILE_MAX_READ_BYTES) {
          throw new Error("file_too_large")
        }
        return new Uint8Array(await Fs.promises.readFile(fileDiskPath))
      },
      catch: (cause) =>
        new SpaceFolderError({
          code:
            cause instanceof Error &&
            (cause.message === "not_a_file" ||
              cause.message === "file_too_large")
              ? "manifest_invalid"
              : "managed_path_missing",
          message:
            cause instanceof Error && cause.message === "not_a_file"
              ? `"${relPath}" is not a regular file.`
              : cause instanceof Error && cause.message === "file_too_large"
                ? `File "${relPath}" exceeds the 64 MB preview limit.`
                : `File "${relPath}" could not be read.`,
          folderId: folder.folderId,
          cause,
        }),
    })
    return { name, mediaType, bytes }
  })
}

function uniquePathInMap(
  entries: ReadonlyMap<string, ManagedFileTreeEntry>,
  desiredPath: string,
): string {
  if (!entries.has(desiredPath)) return desiredPath
  const dir = parentDirOf(desiredPath)
  const name = baseNameOf(desiredPath)
  const dot = name.lastIndexOf(".")
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ""
  for (let index = 2; ; index += 1) {
    const candidate = joinRelPath(dir, `${stem} (${index})${ext}`)
    if (!entries.has(candidate)) return candidate
  }
}

function ensureManagedParentDirs(
  entries: Map<string, ManagedFileTreeEntry>,
  path: string,
  folderId: SpaceFolderId,
): Effect.Effect<void, SpaceFolderError> {
  const parts = path.split("/")
  for (let i = 1; i < parts.length; i += 1) {
    const dirPath = parts.slice(0, i).join("/")
    const existing = entries.get(dirPath)
    if (existing !== undefined && existing.kind !== "directory") {
      return Effect.fail(
        new SpaceFolderError({
          code: "manifest_invalid",
          message: `"${dirPath}" is a file, not a directory.`,
          folderId,
        }),
      )
    }
    if (existing === undefined) {
      entries.set(dirPath, {
        kind: "directory",
        path: dirPath,
        mode: DEFAULT_DIR_MODE,
      })
    }
  }
  return Effect.void
}

function sourceMessageFile(
  input: {
    readonly actor: OwnerPrincipalRef
    readonly folderId: SpaceFolderId
    readonly personId: string
    readonly allowedSpaces?: readonly string[] | undefined
  },
  mutation: Extract<FolderFilesMutateInput, { kind: "copy_from_message_file" }>,
) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const visible = yield* viewerVisibleTask({
      queries,
      taskId: mutation.taskId,
      ownerPrincipal: input.actor,
      reader: { kind: "person", personId: input.personId },
    }).pipe(
      Effect.mapError(
        (cause) =>
          new SpaceFolderError({
            code: "provider_unavailable",
            message: "Could not verify access to the source message file.",
            folderId: input.folderId,
            cause,
          }),
      ),
    )
    if (
      Option.isNone(visible) ||
      (input.allowedSpaces &&
        !input.allowedSpaces.includes(visible.value.spaceRef.spaceId))
    ) {
      return yield* Effect.fail(
        new SpaceFolderError({
          code: "folder_authorization_denied",
          message: "Source task or file is unavailable.",
          folderId: input.folderId,
        }),
      )
    }
    const named = yield* taskMessageFileNamed({
      reader: { kind: "person", personId: input.personId },
      task: visible.value,
      sha256: mutation.sha256,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new SpaceFolderError({
            code: "provider_unavailable",
            message: "Could not look up the message file.",
            folderId: input.folderId,
            cause,
          }),
      ),
    )
    if (Option.isNone(named)) {
      return yield* Effect.fail(
        new SpaceFolderError({
          code: "managed_path_missing",
          message: "Source message file was not found.",
          folderId: input.folderId,
        }),
      )
    }
    return named.value.file
  })
}

export function mutateFolderFiles(
  input: VolumeExplorerRequest & {
    readonly personId: string
    readonly allowedSpaces?: readonly string[] | undefined
    readonly mutation:
      | FolderFilesMutateInput
      | {
          readonly kind: "stream"
          readonly generation: number
          readonly upload: VolumeUpload
        }
  },
) {
  return Effect.gen(function* () {
    const { folderId, mutation } = input
    const badMutation = volumeExplorerFailure(folderId)(invalid)
    if (!folderId.startsWith("volume:")) {
      if (
        mutation.kind === "stream" ||
        "generation" in mutation ||
        "operationId" in mutation ||
        "commitId" in mutation ||
        "expected" in mutation ||
        (mutation.kind === "upload" &&
          mutation.files.some(
            (file) => "commitId" in file || "expected" in file,
          ))
      )
        return yield* Effect.fail(badMutation)
      return yield* mutateVersionedFolderFiles({
        actor: input.actor,
        personId: input.personId,
        folderId,
        mutation,
      })
    }
    if (mutation.kind === "delete")
      return yield* changeExplorerVolume(input, mutation.generation, mutation)
    if (mutation.kind === "stream")
      return yield* changeExplorerVolume(input, mutation.generation, {
        kind: "publish",
        uploads: [mutation.upload],
      })
    if (
      mutation.kind !== "upload" &&
      mutation.kind !== "copy_from_message_file"
    )
      return yield* Effect.fail(badMutation)
    if (
      mutation.targetDir !== "" &&
      mutation.targetDir !==
        (yield* normalizeRelativePath(mutation.targetDir, true, folderId))
    )
      return yield* Effect.fail(badMutation)
    const uploads: VolumeUpload[] = []
    if (mutation.kind === "copy_from_message_file") {
      const name = yield* validateSingleName(mutation.name, folderId)
      const source = sourceMessageFile(input, mutation)
      const file = yield* source
      const store = yield* MessageFileStore
      const context = yield* Effect.context<Effect.Services<typeof source>>()
      uploads.push({
        path: joinRelPath(mutation.targetDir, name),
        commitId: mutation.commitId,
        expected: mutation.expected,
        bytes: store.stream(file).pipe(Stream.mapError(() => waitForVolume)),
        verifySource: source.pipe(
          Effect.provide(context),
          Effect.asVoid,
          Effect.mapError(() => inaccessible),
        ),
      })
    } else {
      let totalBytes = 0
      for (const item of mutation.files) {
        const decoded = Base64.decode(item.dataBase64)
        if (Result.isFailure(decoded)) return yield* Effect.fail(badMutation)
        totalBytes += decoded.success.byteLength
        if (totalBytes > MAX_UPLOAD_TOTAL_BYTES)
          return yield* Effect.fail(badMutation)
        uploads.push({
          path: joinRelPath(mutation.targetDir, item.relativePath),
          commitId: item.commitId,
          expected: item.expected,
          bytes: Stream.make(decoded.success),
        })
      }
    }
    return yield* changeExplorerVolume(input, mutation.generation, {
      kind: "publish",
      uploads,
    })
  })
}

function mutateVersionedFolderFiles(input: {
  readonly actor: OwnerPrincipalRef
  readonly personId: string
  readonly folderId: SpaceFolderId
  readonly mutation: FolderFilesMutateInput
}) {
  return Effect.gen(function* () {
    const service = yield* SpaceFolderService
    const runtime = yield* SpaceFolderRuntimeService
    const folder = yield* service.get(input.actor, input.folderId)
    const head = yield* service.head(input.actor, input.folderId)

    if (!isManagedFolder(folder, head)) {
      return yield* Effect.fail(
        new SpaceFolderError({
          code: "folder_action_unavailable",
          message:
            "Only Managed folders can be modified from the File Explorer.",
          folderId: folder.folderId,
        }),
      )
    }
    const editable = yield* canEditFolder({ actor: input.actor, folder })
    if (!editable) {
      return yield* Effect.fail(
        new SpaceFolderError({
          code: "folder_authorization_denied",
          message: "You do not have permission to edit this folder.",
          folderId: folder.folderId,
        }),
      )
    }

    const listing = yield* runtime.spaceFolderManifest(head)
    const entries = new Map<string, ManagedFileTreeEntry>()
    for (const entry of listing.entries) {
      entries.set(entry.path, entry)
    }

    const affectedPaths: Array<string> = []
    const mutation = input.mutation

    if (mutation.kind === "mkdir") {
      const targetPath = yield* normalizeRelativePath(
        mutation.path,
        false,
        folder.folderId,
      )
      if (entries.has(targetPath)) {
        return yield* Effect.fail(
          new SpaceFolderError({
            code: "manifest_invalid",
            message: `"${baseNameOf(targetPath)}" already exists here.`,
            folderId: folder.folderId,
          }),
        )
      }
      yield* ensureManagedParentDirs(entries, targetPath, folder.folderId)
      entries.set(targetPath, {
        kind: "directory",
        path: targetPath,
        mode: DEFAULT_DIR_MODE,
      })
      affectedPaths.push(targetPath)
    } else if (mutation.kind === "rename") {
      const oldPath = yield* normalizeRelativePath(
        mutation.path,
        false,
        folder.folderId,
      )
      const newName = yield* validateSingleName(
        mutation.newName,
        folder.folderId,
      )
      const existing = entries.get(oldPath)
      const prefix = `${oldPath}/`
      const hasChildren = [...entries.keys()].some((key) =>
        key.startsWith(prefix),
      )
      if (existing === undefined && !hasChildren) {
        return yield* Effect.fail(
          new SpaceFolderError({
            code: "managed_path_missing",
            message: `"${oldPath}" was not found.`,
            folderId: folder.folderId,
          }),
        )
      }
      const nextPath = joinRelPath(parentDirOf(oldPath), newName)
      if (nextPath !== oldPath) {
        const nextPrefix = `${nextPath}/`
        if (
          entries.has(nextPath) ||
          [...entries.keys()].some((key) => key.startsWith(nextPrefix))
        ) {
          return yield* Effect.fail(
            new SpaceFolderError({
              code: "manifest_invalid",
              message: `"${newName}" already exists here.`,
              folderId: folder.folderId,
            }),
          )
        }
        const moves: Array<[string, ManagedFileTreeEntry]> = []
        for (const [key, value] of entries) {
          if (key === oldPath) {
            moves.push([nextPath, { ...value, path: nextPath }])
          } else if (key.startsWith(prefix)) {
            const moved = `${nextPath}/${key.slice(prefix.length)}`
            moves.push([moved, { ...value, path: moved }])
          }
        }
        for (const key of entries.keys()) {
          if (key === oldPath || key.startsWith(prefix)) entries.delete(key)
        }
        for (const [key, value] of moves) entries.set(key, value)
      }
      affectedPaths.push(nextPath)
    } else if (mutation.kind === "move") {
      const oldPath = yield* normalizeRelativePath(
        mutation.path,
        false,
        folder.folderId,
      )
      const targetDir = yield* normalizeRelativePath(
        mutation.targetDir,
        true,
        folder.folderId,
      )
      if (targetDir === oldPath || targetDir.startsWith(`${oldPath}/`)) {
        return yield* Effect.fail(
          new SpaceFolderError({
            code: "manifest_invalid",
            message: "Cannot move a folder into itself.",
            folderId: folder.folderId,
          }),
        )
      }
      const existing = entries.get(oldPath)
      const prefix = `${oldPath}/`
      const hasChildren = [...entries.keys()].some((key) =>
        key.startsWith(prefix),
      )
      if (existing === undefined && !hasChildren) {
        return yield* Effect.fail(
          new SpaceFolderError({
            code: "managed_path_missing",
            message: `"${oldPath}" was not found.`,
            folderId: folder.folderId,
          }),
        )
      }
      const nextPath = joinRelPath(targetDir, baseNameOf(oldPath))
      if (nextPath !== oldPath) {
        const nextPrefix = `${nextPath}/`
        if (
          entries.has(nextPath) ||
          [...entries.keys()].some((key) => key.startsWith(nextPrefix))
        ) {
          return yield* Effect.fail(
            new SpaceFolderError({
              code: "manifest_invalid",
              message: `"${baseNameOf(oldPath)}" already exists in the destination.`,
              folderId: folder.folderId,
            }),
          )
        }
        if (targetDir !== "") {
          yield* ensureManagedParentDirs(entries, nextPath, folder.folderId)
        }
        const moves: Array<[string, ManagedFileTreeEntry]> = []
        for (const [key, value] of entries) {
          if (key === oldPath) {
            moves.push([nextPath, { ...value, path: nextPath }])
          } else if (key.startsWith(prefix)) {
            const moved = `${nextPath}/${key.slice(prefix.length)}`
            moves.push([moved, { ...value, path: moved }])
          }
        }
        for (const key of entries.keys()) {
          if (key === oldPath || key.startsWith(prefix)) entries.delete(key)
        }
        for (const [key, value] of moves) entries.set(key, value)
      }
      affectedPaths.push(nextPath)
    } else if (mutation.kind === "delete") {
      const targetPath = yield* normalizeRelativePath(
        mutation.path,
        false,
        folder.folderId,
      )
      const prefix = `${targetPath}/`
      let removed = false
      for (const key of entries.keys()) {
        if (key === targetPath || key.startsWith(prefix)) {
          entries.delete(key)
          removed = true
        }
      }
      if (!removed) {
        return yield* Effect.fail(
          new SpaceFolderError({
            code: "managed_path_missing",
            message: `"${targetPath}" was not found.`,
            folderId: folder.folderId,
          }),
        )
      }
      affectedPaths.push(targetPath)
    } else if (mutation.kind === "upload") {
      const targetDir = yield* normalizeRelativePath(
        mutation.targetDir,
        true,
        folder.folderId,
      )
      let totalBytes = 0
      for (const item of mutation.files) {
        const cleanRel = yield* normalizeRelativePath(
          item.relativePath,
          false,
          folder.folderId,
        )
        const decoded = Base64.decode(item.dataBase64)
        if (Result.isFailure(decoded)) {
          return yield* Effect.fail(
            new SpaceFolderError({
              code: "manifest_invalid",
              message: `Uploaded file "${cleanRel}" could not be decoded.`,
              folderId: folder.folderId,
              cause: decoded.failure,
            }),
          )
        }
        const bytes = decoded.success
        totalBytes += bytes.byteLength
        if (totalBytes > MAX_UPLOAD_TOTAL_BYTES) {
          return yield* Effect.fail(
            new SpaceFolderError({
              code: "manifest_invalid",
              message: "Upload exceeds the 64 MB batch limit.",
              folderId: folder.folderId,
            }),
          )
        }
        const desiredPath =
          targetDir === "" ? cleanRel : `${targetDir}/${cleanRel}`
        const finalPath = uniquePathInMap(entries, desiredPath)
        yield* ensureManagedParentDirs(entries, finalPath, folder.folderId)
        const stored = yield* runtime.content.importBytes(bytes).pipe(
          Effect.mapError(
            (cause) =>
              new SpaceFolderError({
                code: "provider_unavailable",
                message: `Could not store "${finalPath}".`,
                folderId: folder.folderId,
                cause,
              }),
          ),
        )
        entries.set(finalPath, {
          kind: "file",
          path: finalPath,
          blobAddress: stored.contentDigest,
          byteLength: stored.byteLength,
          mode: DEFAULT_FILE_MODE,
        })
        affectedPaths.push(finalPath)
      }
    } else if (mutation.kind === "copy_from_message_file") {
      const targetDir = yield* normalizeRelativePath(
        mutation.targetDir,
        true,
        folder.folderId,
      )
      const fileName = yield* validateSingleName(mutation.name, folder.folderId)
      const file = yield* sourceMessageFile(input, mutation)
      const store = yield* MessageFileStore
      const bytes = yield* store.read(file).pipe(
        Effect.mapError(
          (cause) =>
            new SpaceFolderError({
              code: "provider_unavailable",
              message: "Could not read source message file bytes.",
              folderId: folder.folderId,
              cause,
            }),
        ),
      )
      const desiredPath = joinRelPath(targetDir, fileName)
      const finalPath = uniquePathInMap(entries, desiredPath)
      yield* ensureManagedParentDirs(entries, finalPath, folder.folderId)
      const stored = yield* runtime.content.importBytes(bytes).pipe(
        Effect.mapError(
          (cause) =>
            new SpaceFolderError({
              code: "provider_unavailable",
              message: `Could not store "${finalPath}".`,
              folderId: folder.folderId,
              cause,
            }),
        ),
      )
      entries.set(finalPath, {
        kind: "file",
        path: finalPath,
        blobAddress: stored.contentDigest,
        byteLength: stored.byteLength,
        mode: DEFAULT_FILE_MODE,
      })
      affectedPaths.push(finalPath)
    }

    const nowMillis = yield* Clock.currentTimeMillis
    const at = new Date(nowMillis).toISOString()
    const operationId = `folder-explorer:${folder.folderId}:${mutation.kind}:${nowMillis}:${Math.random().toString(36).slice(2, 10)}`

    const nextVersion = yield* runtime.commitFolderTreeEntries({
      folder,
      head,
      entries: [...entries.values()],
      operationId,
      author: folderStreamAuthor(input.actor),
      at,
    })

    return {
      folderId: folder.folderId,
      versionId: nextVersion.ref.versionId,
      paths: affectedPaths,
    }
  })
}
