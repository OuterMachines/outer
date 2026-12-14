import {
  heldInside,
  heldNamesIn,
  layerStateAt,
} from "@outermachines/holo/layers"
import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import type { TaskRecord } from "@outer/gate/contracts/task"
import type { CheckoutStart } from "#outer/task/invocation/runtime/checkout-start"
import { checkedCopyRoot } from "@outer/services/folder-kind/copy-tree"
import {
  TASK_FILES_CHECKOUT_ALL,
  TASK_FILES_CHECKOUT_FOLDERS_MAX,
  TASK_FILES_READ_LINES_MAX,
  TASK_FILES_WRITE_BYTES_MAX,
  type TaskFilesInput,
} from "@outer/gate/contracts/task-tools"
import {
  IGNORE_FILE,
  type IgnoreScope,
  ignoreScope,
} from "@outer/gate/contracts/ignore-scope"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { isStagingFileName } from "@outer/services/sandbox"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import { Effect, FileSystem, Option, Path } from "effect"
import * as Base64 from "effect/encoding/Base64"
import { noCommitterSentences } from "#outer/commits/folder-commits"
import { imageMimeType } from "#outer/task/core/reviewer-tools"
import {
  type OwnFileSources,
  skillFoldersInOrder,
} from "#outer/task/invocation/runtime/own-task-files"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import type { EditCopy } from "#outer/folders/copy-on-edit/copies"
import type { FolderBaseApplied } from "#outer/folders/folder-bases"
import type {
  FolderOrigin,
  HeldBranch,
  HeldChange,
} from "#outer/folders/service/held"
import { heldLayerOf, type HeldLayer } from "#outer/task/composition/held-layer"
import { commitPathRefusal } from "@outer/services/folder-kind/commit-files"
import {
  computerName,
  leftBehindSaid,
  type LeftBehindNews,
} from "#outer/folders/copy-on-edit/held-aside"
import type {
  TaskCopyPulled,
  TaskCopyPullLine,
  TaskCopyPullResolution,
} from "#outer/folders/service/pulls"
import type {
  CheckoutFolders,
  CheckoutHolds,
} from "#outer/folders/copy-on-edit/place-holds"
import type {
  PlaceCheckedOut,
  PlaceCheckout,
  PlaceFailure,
} from "#outer/execution-host/task-places"
import {
  folderResolutionsOf,
  taskFolderNamesOf,
} from "#outer/task/composition/task-folder-file"

export type TaskFilesReader = {
  readonly target: (
    invocation: TaskPublishedToolInvocationInput,
    text: string,
  ) => Effect.Effect<FilesTask, Error>
  readonly recordRead: (input: {
    readonly taskId: string
    readonly spaceId: string
    readonly fromTaskId: string
  }) => Effect.Effect<void, Error>
  readonly holderBindings: (
    holderTaskId: string,
  ) => Effect.Effect<FilesTask["folderBindings"], Error>
  readonly originFolder: (
    folderId: string,
  ) => Effect.Effect<FolderOrigin, Error>
  readonly liveCopies: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<EditCopy>, Error>
  readonly heldFiles: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<HeldBranch>, Error>
  readonly recordPathRead: (read: {
    readonly taskId: string
    readonly folderId: string
    readonly path: string
    readonly versionId: string
    readonly content: Uint8Array
  }) => Effect.Effect<void, Error>
  readonly recordOwnPathRead: (read: {
    readonly taskId: string
    readonly folderId: string
    readonly path: string
    readonly baseVersionId: string
  }) => Effect.Effect<void, Error>
  readonly localComputerId: Effect.Effect<string, Error>
  readonly computerName: (computerId: string) => Effect.Effect<string>
  readonly ownFiles: (input: {
    readonly holderTaskId: string
    readonly taskId: string
  }) => Effect.Effect<OwnFilesHeld | null>
  readonly accountFiles: (
    holderTaskId: string,
  ) => Effect.Effect<
    | { readonly root: string; readonly real: string }
    | { readonly copyOf: string }
    | null
  >
}

type FilesTask = Pick<TaskRecord, "taskId" | "folderBindings" | "place">

export type OwnFilesLayer = {
  readonly at: string
  readonly root: string
  readonly real: string
  readonly file: boolean
  readonly from: "store" | "message" | "skill"
}

export type OwnFilesHeld = {
  readonly layers: ReadonlyArray<OwnFilesLayer>
}

type FolderVersionShown = {
  readonly versionId: string
  readonly ordinal: number
}

type FilesRoot = {
  readonly folderName: string
  readonly folderId: string
  readonly root: string
  readonly real: string
  readonly source: "copy" | "origin" | "own" | "account" | "held"
  readonly leftOut: ReadonlyArray<string>
  readonly version?: FolderVersionShown
  readonly rest?: FilesRoot
  readonly held?: HeldLayer
}

type OwnRoot = FilesRoot & {
  readonly at: string
  readonly file: boolean
  readonly from: OwnFilesLayer["from"]
}

type OwnFiles = {
  readonly base: FilesRoot
  readonly layers: ReadonlyArray<OwnRoot>
}

type FilesView = {
  readonly task: FilesTask
  readonly holder: string
  readonly folderBindings: FilesTask["folderBindings"]
  readonly primary: string
  readonly folderNames: ReadonlyArray<string>
  readonly roots: ReadonlyArray<FilesRoot>
  readonly own: OwnFiles | null | undefined
  readonly account?: FilesRoot | string | null
  readonly reader?: string
}

const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([".git", ".jj"])

function skippedFolder(name: string) {
  return SKIPPED_FOLDERS.has(name.normalize("NFC").toLowerCase())
}

function skippedFolderIn(relative: string) {
  return relative === "" ? undefined : relative.split("/").find(skippedFolder)
}

function insideSkipped(at: Located, action: string) {
  const folderPath = skippedFolderIn(at.relative)
  return folderPath === undefined
    ? Effect.void
    : refused(
        `${at.shown} is inside ${folderPath}, which tools.files.task does not ${action}; use the folder's own tool with bash in a checkout.`,
      )
}
const LIST_ENTRIES_MAX = 1000
const SEARCH_MATCHES_MAX = 200
const SEARCH_FILES_MAX = 50_000
const SEARCH_FILE_BYTES_MAX = 1_048_576
const SEARCH_LINE_CHARACTERS = 300
const READ_BYTES_MAX = 262_144
const WALK_CONCURRENCY = 16
const LIST_WALK_MAX = LIST_ENTRIES_MAX * 20
const SEARCH_BATCH_BYTES = 4_194_304
const SEARCH_TIME_MS = 10_000

const searchWorkerSource = `
self.onmessage = (event) => {
  const { pattern, files, room, characters } = event.data
  const expression = new RegExp(pattern)
  const matches = []
  for (const file of files) {
    const lines = file.text.split("\\n")
    for (let index = 0; index < lines.length && matches.length < room; index++) {
      const line = lines[index]
      if (expression.test(line)) matches.push({ path: file.path, line: index + 1, text: line.slice(0, characters) })
    }
    if (matches.length >= room) break
  }
  postMessage(matches)
}
`

function joined(...parts: ReadonlyArray<string>) {
  const kept: Array<string> = []
  for (const part of parts.join("/").split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") kept.pop()
    else kept.push(part)
  }
  return `/${kept.join("/")}`
}

function shownJoin(...parts: ReadonlyArray<string>) {
  return parts.filter((part) => part !== "").join("/")
}

export function refused(message: string) {
  return Effect.fail(new Error(message))
}

export function holderOf(task: FilesTask) {
  return task.place?.parentWorkspace ?? task.taskId
}

function relativeUnder(directory: string, text: string) {
  const area = joined(directory)
  const named = text.startsWith("/") ? undefined : joined(text)
  if (named === undefined) return undefined
  if (named === area) return ""
  return named.startsWith(`${area}/`) ? named.slice(area.length + 1) : undefined
}

function ownFilesRelative(text: string) {
  return relativeUnder(MESSAGE_FILES_DIRECTORY, text)
}

function isRevokedFolderError(cause: unknown): boolean {
  if (cause instanceof SpaceFolderError && cause.code === "folder_revoked")
    return true
  if (cause instanceof Error) {
    if (
      cause.cause instanceof SpaceFolderError &&
      cause.cause.code === "folder_revoked"
    )
      return true
    if (cause.message === "The Space Folder is revoked.") return true
  }
  return false
}

function requestedFolderNames(input: {
  readonly paths: ReadonlyArray<string | undefined> | undefined
  readonly primary: string
  readonly accountFolder: string | undefined
}) {
  if (input.paths === undefined) return null
  const names = new Set<string>()
  for (const requested of input.paths) {
    if (requested === undefined) {
      if (input.primary !== "") names.add(input.primary)
      continue
    }
    if (requested.startsWith("/")) return null
    if (ownFilesRelative(requested) !== undefined) continue
    if (relativeUnder(ACCOUNT_COPY_DIRECTORY, requested) !== undefined) {
      if (input.accountFolder !== undefined) names.add(input.accountFolder)
      continue
    }
    const normalized = joined(requested)
    if (normalized === "/") {
      if (input.primary !== "") names.add(input.primary)
      continue
    }
    const [folderName] = normalized.split("/").filter(Boolean)
    if (folderName !== undefined) names.add(folderName)
  }
  return names
}

function filesView(
  reader: TaskFilesReader,
  invocation: TaskPublishedToolInvocationInput,
  input: Pick<TaskFilesInput, "taskId" | "origin" | "path"> & {
    readonly paths?: ReadonlyArray<string | undefined> | undefined
    readonly allFolders?: boolean | undefined
  },
) {
  return Effect.gen(function* () {
    const task =
      input.taskId === undefined
        ? invocation.task
        : yield* reader.target(invocation, input.taskId)
    if (task.taskId !== invocation.task.taskId)
      yield* reader.recordRead({
        taskId: invocation.task.taskId,
        spaceId: invocation.task.identity.spaceId,
        fromTaskId: task.taskId,
      })
    const holder = holderOf(task)
    const folderBindings =
      holder === task.taskId
        ? task.folderBindings
        : yield* reader.holderBindings(holder)
    const workspaces = folderBindings.bindings.flatMap((binding) =>
      binding.kind === "workspace" && binding.status !== "revoked"
        ? [binding]
        : [],
    )
    const ownAsked =
      input.path !== undefined &&
      (ownFilesRelative(input.path) !== undefined ||
        (input.path.startsWith("/") &&
          `${input.path}/`.includes(`/${MESSAGE_FILES_DIRECTORY}/`)))
    const ownHeld = ownAsked
      ? yield* reader.ownFiles({ holderTaskId: holder, taskId: task.taskId })
      : null
    const own: OwnFiles | null | undefined = !ownAsked
      ? undefined
      : ownHeld === null || ownHeld.layers.length === 0
        ? null
        : ownFilesOf(ownHeld)
    if (workspaces.length === 0 && !ownAsked)
      return yield* refused(
        `Task ${task.taskId} has no folder of the Space's, so it has no files to look at.`,
      )
    const accountHeld =
      input.path !== undefined &&
      relativeUnder(ACCOUNT_COPY_DIRECTORY, input.path) !== undefined
        ? yield* reader.accountFiles(holder)
        : undefined
    const account: FilesRoot | string | null | undefined =
      accountHeld === undefined || accountHeld === null
        ? accountHeld
        : "copyOf" in accountHeld
          ? (workspaces.find(
              (binding) => binding.folderId === accountHeld.copyOf,
            )?.folderName ?? null)
          : {
              folderName: ACCOUNT_COPY_DIRECTORY,
              folderId: "",
              root: accountHeld.root,
              real: accountHeld.real,
              source: "account",
              leftOut: [],
            }
    const primary =
      workspaces.find(
        (binding) => binding.folderId === folderBindings.primaryFolderId,
      ) ?? workspaces[0]
    const primaryName = primary?.folderName ?? ""
    const wantedNames =
      input.allFolders === true
        ? null
        : requestedFolderNames({
            paths: input.paths ?? [input.path],
            primary: primaryName,
            accountFolder: typeof account === "string" ? account : undefined,
          })
    const targetWorkspaces =
      wantedNames === null
        ? workspaces
        : workspaces.filter((binding) => wantedNames.has(binding.folderName))
    const here = yield* reader.localComputerId
    const copies = input.origin === true ? [] : yield* reader.liveCopies(holder)
    const held = input.origin === true ? [] : yield* reader.heldFiles(holder)
    const revokedIds = new Set<string>()
    const resolvedRoots = yield* Effect.forEach(targetWorkspaces, (binding) =>
      Effect.gen(function* () {
        const copy = copies.find(
          (candidate) =>
            candidate.folderId === binding.folderId &&
            candidate.attemptId === null,
        )
        const branch = held.find(
          (candidate) =>
            candidate.folderId === binding.folderId &&
            candidate.paths.length > 0,
        )
        const away = [copy, branch].find(
          (kept) => kept !== undefined && kept.computerId !== here,
        )
        if (away !== undefined)
          return yield* refused(
            `Task ${task.taskId}'s ${away === copy ? "copy of" : "changes to"} ${binding.folderName} ${away === copy ? "is" : "are"} on ${yield* reader.computerName(away.computerId)}, not on this computer, so tools.files.task cannot read ${away === copy ? "it" : "them"} from here. Read the Space's folder with origin true, or create a Task there to look at ${away === copy ? "it" : "them"}.`,
          )
        return yield* folderRoot({
          folderName: binding.folderName,
          folderId: binding.folderId,
          copy: copy ?? null,
          layer: branch === undefined ? null : heldLayerOf(branch),
          origin: reader.originFolder(binding.folderId),
        }).pipe(
          Effect.catch((cause) => {
            if (isRevokedFolderError(cause)) {
              revokedIds.add(binding.folderId)
              return Effect.succeed(null)
            }
            return Effect.fail(cause)
          }),
        )
      }),
    )
    const roots = resolvedRoots.filter(
      (root): root is NonNullable<typeof root> => root !== null,
    )
    const folderNames = workspaces
      .filter((binding) => !revokedIds.has(binding.folderId))
      .map((binding) => binding.folderName)
    return {
      task,
      holder,
      folderBindings,
      primary: primaryName || roots[0]?.folderName || "",
      folderNames,
      roots: [
        ...roots,
        ...(own === null || own === undefined ? [] : own.layers),
        ...(account === null ||
        account === undefined ||
        typeof account === "string"
          ? []
          : [account]),
      ],
      own,
      account,
      reader: invocation.task.taskId,
    } satisfies FilesView
  })
}

function folderRoot(input: {
  readonly folderName: string
  readonly folderId: string
  readonly copy: Pick<EditCopy, "path" | "base"> | null
  readonly layer: HeldLayer | null
  readonly origin: Effect.Effect<FolderOrigin, Error>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const named = {
      folderName: input.folderName,
      folderId: input.folderId,
      leftOut: [] satisfies ReadonlyArray<string>,
    }
    const realOf = (root: string) =>
      fileSystem.realPath(root).pipe(Effect.orElseSucceed(() => root))
    const held =
      input.layer === null
        ? {}
        : { held: { ...input.layer, real: yield* realOf(input.layer.files) } }
    const { copy } = input
    const leftOut = copy?.base.leftOut ?? []
    const originRoot = Effect.gen(function* () {
      const origin = yield* input.origin
      const root: FilesRoot = {
        ...named,
        ...held,
        root: origin.path,
        real: yield* realOf(origin.path),
        source: "origin",
        version: { versionId: origin.versionId, ordinal: origin.ordinal },
      }
      return root
    })
    if (copy === null) return yield* originRoot
    const whole: FilesRoot = {
      ...named,
      root: copy.path,
      real: yield* realOf(copy.path),
      source: "copy",
      leftOut,
      version: {
        versionId: copy.base.version.versionId,
        ordinal: copy.base.version.ordinal,
      },
    }
    return leftOut.length === 0 ? whole : { ...whole, rest: yield* originRoot }
  })
}

function heldRootOf(root: FilesRoot, layer: HeldLayer): FilesRoot {
  const version = (root.rest ?? root).version
  return {
    folderName: root.folderName,
    folderId: root.folderId,
    root: layer.files,
    real: layer.real,
    source: "held",
    leftOut: [],
    ...(version === undefined ? {} : { version }),
  }
}

function shownFrom(root: FilesRoot) {
  const layer = layerOf(root)
  const shows =
    root.source === "copy"
      ? "working_copy"
      : root.source === "held" ||
          (root.source === "origin" && layer !== null && layer.changed.size > 0)
        ? "folder_with_changes"
        : root.source === "origin"
          ? "folder"
          : root.source
  return {
    shows,
    ...(root.version === undefined
      ? {}
      : {
          version: {
            ordinal: root.version.ordinal,
            versionId: root.version.versionId,
          },
        }),
  }
}

function layerOf(root: FilesRoot) {
  return (root.rest ?? root).held ?? null
}

function inCopy(root: FilesRoot, relative: string) {
  return (
    root.source === "copy" &&
    !root.leftOut.some((folderPath) => insideFolder(folderPath, relative))
  )
}

function layered(root: FilesRoot) {
  return root.rest !== undefined || layerOf(root) !== null
}

function layeredAt(root: FilesRoot, relative: string) {
  if (inCopy(root, relative)) return { root, state: "there" as const }
  const base = root.rest ?? root
  const layer = layerOf(root)
  const state = layerStateAt(layer?.changed ?? null, relative)
  return layer !== null && state.kind === "file"
    ? { root: heldRootOf(root, layer), state: "there" as const }
    : {
        root: base,
        state:
          state.kind === "gone"
            ? ("gone" as const)
            : state.kind === "folder"
              ? ("folder" as const)
              : ("there" as const),
      }
}

function rootsHeld(view: FilesView) {
  return view.roots.flatMap((root) => {
    const layer = layerOf(root)
    return [
      root,
      ...(root.rest === undefined ? [] : [root.rest]),
      ...(layer === null ? [] : [heldRootOf(root, layer)]),
    ]
  })
}

function ownFilesOf(held: OwnFilesHeld): OwnFiles {
  const layers = held.layers.map(
    (layer): OwnRoot => ({
      folderName: shownJoin(MESSAGE_FILES_DIRECTORY, layer.at),
      folderId: "",
      root: layer.root,
      real: layer.real,
      source: "own",
      leftOut: [],
      at: layer.at,
      file: layer.file,
      from: layer.from,
    }),
  )
  const store = layers.find((layer) => layer.from === "store")
  return {
    base: {
      folderName: MESSAGE_FILES_DIRECTORY,
      folderId: "",
      root: store?.root ?? "",
      real: store?.real ?? "",
      source: "own",
      leftOut: [],
    },
    layers,
  }
}

function insideLayer(layer: OwnRoot, relative: string) {
  if (layer.file) return relative === layer.at ? "" : undefined
  if (layer.at === "") return relative
  if (relative === layer.at) return ""
  return relative.startsWith(`${layer.at}/`)
    ? relative.slice(layer.at.length + 1)
    : undefined
}

function belowStart(start: string, relative: string) {
  return start === "" || relative.startsWith(`${start}/`)
}

function ownLocated(own: OwnFiles, relative: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const layer of own.layers) {
      const inside = insideLayer(layer, relative)
      if (inside === undefined) continue
      const there = path.join(layer.root, inside)
      const held: Located["root"] = layer
      if (
        Option.isSome(yield* fileSystem.readLink(there).pipe(Effect.option)) ||
        (yield* fileSystem
          .exists(there)
          .pipe(Effect.orElseSucceed(() => false)))
      )
        return { root: held, relative: inside }
    }
    const base: Located["root"] = own.base
    return { root: base, relative }
  })
}

function ownDirectoryAt(own: OwnFiles, relative: string) {
  return own.layers.some(
    (layer) =>
      layer.at !== relative &&
      belowStart(relative, layer.at) &&
      (relative !== "" || layer.at !== ""),
  )
}

function ownWalk(input: {
  readonly own: OwnFiles
  readonly start: string
  readonly recursive: boolean
  readonly most: number
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found = new Map<string, WalkEntry>()
    const take = (entry: WalkEntry) => {
      if (!found.has(entry.relative) && found.size < input.most)
        found.set(entry.relative, entry)
    }
    const listed = (relative: string) =>
      belowStart(input.start, relative) &&
      relative !== input.start &&
      (input.recursive ||
        relative.slice(0, Math.max(0, relative.lastIndexOf("/"))) ===
          input.start)
    const foldersOn = (to: string) => {
      const parts = to.split("/")
      for (let depth = 1; depth < parts.length; depth++) {
        const folderPath = parts.slice(0, depth).join("/")
        if (listed(folderPath))
          take({ relative: folderPath, type: "directory", size: 0 })
      }
    }
    for (const layer of input.own.layers) {
      if (layer.file) {
        foldersOn(layer.at)
        if (!listed(layer.at)) continue
        const info = yield* fileSystem.stat(layer.root).pipe(Effect.option)
        if (Option.isSome(info))
          take({
            relative: layer.at,
            type: "file",
            size: Number(info.value.size),
            absolute: layer.root,
          })
        continue
      }
      const inside = insideLayer(layer, input.start)
      const deeper = inside === undefined && belowStart(input.start, layer.at)
      if (inside === undefined && !deeper) continue
      if (deeper) {
        foldersOn(`${layer.at}/`)
        if (!input.recursive) continue
      }
      const walked = yield* walk({
        root: layer,
        start: inside ?? "",
        scope: ignoreScope(),
        recursive: input.recursive,
        most: input.most,
      })
      for (const entry of walked.found)
        take({
          ...entry,
          relative:
            layer.at === "" ? entry.relative : `${layer.at}/${entry.relative}`,
          absolute: path.join(layer.root, entry.relative),
        })
    }
    const entries = [...found.values()].sort((left, right) =>
      left.relative.localeCompare(right.relative),
    )
    return { found: entries, stopped: found.size >= input.most }
  })
}

function ownFilesWhose(view: FilesView) {
  return view.task.taskId === view.holder
    ? `Task ${view.task.taskId}'s`
    : `Task ${view.holder}'s, whose folder Task ${view.task.taskId} works in,`
}

type Located = {
  readonly root: FilesRoot
  readonly relative: string
  readonly shown: string
  readonly own?: string
  readonly folder?: FilesRoot
  readonly state?: "there" | "gone" | "folder"
}

function located(view: FilesView, requested: string | undefined) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const accountInside =
      requested === undefined
        ? undefined
        : relativeUnder(ACCOUNT_COPY_DIRECTORY, requested)
    const account = view.account
    if (accountInside !== undefined && account === null)
      return yield* refused(
        `${shownJoin(ACCOUNT_COPY_DIRECTORY, accountInside)} is among your person's account files, which this Task has none of on this computer.`,
      )
    if (
      accountInside !== undefined &&
      account !== undefined &&
      account !== null &&
      typeof account !== "string"
    )
      return {
        root: account,
        relative: accountInside,
        shown: shownJoin(ACCOUNT_COPY_DIRECTORY, accountInside),
      } satisfies Located
    const text =
      accountInside !== undefined && typeof account === "string"
        ? shownJoin(account, ACCOUNT_COPY_DIRECTORY, accountInside)
        : (requested ?? ".")
    const ownLayer =
      view.own === null || view.own === undefined || !path.isAbsolute(text)
        ? undefined
        : view.own.layers.find((layer) => {
            const inside = path.relative(layer.root, text)
            return (
              !inside.startsWith("..") &&
              !path.isAbsolute(inside) &&
              (!layer.file || inside === "")
            )
          })
    const ownInside =
      ownLayer === undefined
        ? ownFilesRelative(text)
        : joined(ownLayer.at, path.relative(ownLayer.root, text))
    if (ownInside !== undefined) {
      const shown = shownJoin(MESSAGE_FILES_DIRECTORY, ownInside)
      if (view.own === undefined)
        return yield* refused(
          `${shown} is among this Task's own files, its skills and the files sent to it, which tools.files.task action read, list and search look at and write, edit and remove never change.`,
        )
      if (view.own === null)
        return yield* refused(
          `${ownFilesWhose(view)} own files, its skills and the files sent to it, are not kept on this computer, so tools.files.task cannot look at ${shown} from here.`,
        )
      const held = yield* ownLocated(view.own, ownInside)
      return {
        root: held.root,
        relative: held.relative,
        shown,
        own: ownInside,
      } satisfies Located
    }
    const absolute = path.isAbsolute(text)
      ? view.roots.flatMap((root) => {
          const inside = path.relative(root.root, text)
          return inside.startsWith("..") || path.isAbsolute(inside)
            ? []
            : [joined(root.folderName, inside)]
        })[0]
      : joined(text) === "/"
        ? joined(view.primary)
        : joined(text)
    if (absolute === undefined)
      return yield* refused(
        `${text} is not in this Task's files: give a path relative to your Task folder, where your tools start.`,
      )
    const [folderName = "", ...rest] = absolute.split("/").filter(Boolean)
    const root = view.roots.find(
      (candidate) => candidate.folderName === folderName,
    )
    if (root === undefined)
      return yield* refused(
        `${text} is not in this Task's files: its Folders are ${view.folderNames
          .map((name) => `${name}/`)
          .join(", ")}, in your Task folder.`,
      )
    const relative = rest.join("/")
    const shown = shownJoin(root.folderName, relative)
    if (!layered(root)) return { root, relative, shown } satisfies Located
    const found = layeredAt(root, relative)
    return {
      root: found.root,
      relative,
      shown,
      folder: root,
      state: found.state,
    } satisfies Located
  })
}

function insideFolder(folderPath: string, path: string) {
  return path === folderPath || path.startsWith(`${folderPath}/`)
}

function layersSaid(view: FilesView, at: Located) {
  const { folder } = at
  if (folder === undefined) return []
  const layer = layerOf(folder)
  const below = (path: string) =>
    at.relative === "" || path.startsWith(`${at.relative}/`)
  const shownOf = (path: string) => shownJoin(folder.folderName, path)
  const leftOut = folder.leftOut.filter(below)
  const changed =
    layer === null
      ? []
      : [...layer.changed.values()].filter(
          (held) => below(held.path) && !inCopy(folder, held.path),
        )
  const written = changed.filter((held) => held.kind === "file").length
  const removed = changed.length - written
  return [
    ...(leftOut.length === 0
      ? []
      : [
          `Not in the checkout, so shown as the Space's folder has ${leftOut.length === 1 ? "it" : "them"} now: ${leftOut.map((path) => `${shownOf(path)}/`).join(", ")}.`,
        ]),
    ...(changed.length === 0
      ? []
      : [
          `With ${view.task.taskId === view.holder ? `Task ${view.task.taskId}'s` : `Task ${view.holder}'s`} own changes made without a checkout: ${[...(written === 0 ? [] : [`${written} written`]), ...(removed === 0 ? [] : [`${removed} removed`])].join(", ")}.`,
        ]),
  ]
}

function contained(view: FilesView, absolute: string, shown: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const real = yield* fileSystem.realPath(absolute).pipe(Effect.option)
    if (Option.isNone(real)) return Option.none<string>()
    const root = rootsHeld(view).find((candidate) =>
      insideFolder(candidate.real, real.value),
    )
    if (root === undefined)
      return yield* refused(
        `${shown} leads outside this Task's files through a symbolic link, so tools.files.task does not follow it.`,
      )
    const into = skippedFolderIn(
      real.value === root.real ? "" : real.value.slice(root.real.length + 1),
    )
    if (into !== undefined)
      return yield* refused(
        `${shown} leads into ${into} through a symbolic link, which tools.files.task does not follow.`,
      )
    return Option.some(real.value)
  })
}

function sourceLine(view: FilesView, root: FilesRoot) {
  if (root.source === "own")
    return "from" in root && root.from === "skill"
      ? `From ${ownFilesWhose(view)} skills, as its harness session holds them, in ${MESSAGE_FILES_DIRECTORY}/.`
      : "from" in root && root.from === "message"
        ? `From the files sent to ${ownFilesWhose(view)} messages, in ${MESSAGE_FILES_DIRECTORY}/.`
        : `From ${ownFilesWhose(view)} own files: its skills and the files sent to it, in ${MESSAGE_FILES_DIRECTORY}/.`
  if (root.source === "account")
    return "From your person's account files as they are now."
  const whose =
    view.task.taskId === view.holder
      ? `Task ${view.task.taskId}`
      : `Task ${view.holder}, whose folder Task ${view.task.taskId} works in`
  const at =
    root.version === undefined
      ? ""
      : `, the Folder's version ${root.version.ordinal}`
  if (root.source === "copy")
    return `From ${whose}'s working copy, its checkout of its own branch, based on the folder${at}.`
  if (root.source === "held")
    return `From ${whose}'s own branch: its own change to it, made without a checkout, over the folder as it is now${at}.`
  const folder = view.roots.find(
    (candidate) => candidate.folderId === root.folderId,
  )
  const layer = layerOf(root)
  const changes =
    layer === null || layer.changed.size === 0
      ? ""
      : `, with ${whose}'s own changes made without a checkout laid over it`
  return `From the Space's folder as it is now${at}${changes}${view.task.taskId !== view.holder ? "" : folder?.rest === undefined ? `; Task ${view.task.taskId} has no checkout of it` : `; Task ${view.task.taskId}'s checkout does not hold it`}.`
}

function ignoreRulesIn(root: FilesRoot, file: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const real = yield* fileSystem.realPath(file).pipe(Effect.option)
    if (Option.isNone(real) || !insideFolder(root.real, real.value))
      return Option.none<string>()
    return yield* fileSystem.readFileString(real.value).pipe(Effect.option)
  })
}

function leftOutByIgnores(
  root: FilesRoot,
  relative: string,
  directory: boolean,
) {
  return Effect.gen(function* () {
    const parts = relative.split("/")
    for (let depth = 1; depth <= parts.length; depth++) {
      const here = parts.slice(0, depth).join("/")
      const scope = yield* ignoresUnder(
        root,
        parts.slice(0, depth - 1).join("/"),
      )
      if (scope.ignores(here, depth < parts.length || directory)) return true
    }
    return false
  })
}

function ignoresUnder(root: FilesRoot, relative: string) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    let scope = ignoreScope()
    const parts = relative === "" ? [] : relative.split("/")
    for (let depth = 0; depth <= parts.length; depth++) {
      const prefix = parts.slice(0, depth).join("/")
      const named = shownJoin(prefix, IGNORE_FILE)
      const at = layered(root) ? layeredAt(root, named) : undefined
      const rules =
        at !== undefined && at.state !== "there"
          ? Option.none<string>()
          : yield* ignoreRulesIn(
              at?.root ?? root,
              path.join((at?.root ?? root).root, named),
            )
      if (Option.isSome(rules)) scope = scope.including(prefix, rules.value)
    }
    return scope
  })
}

type WalkEntry = {
  readonly relative: string
  readonly type: "file" | "directory" | "symlink"
  readonly size: number
  readonly absolute?: string
}

function walk(input: {
  readonly root: FilesRoot
  readonly start: string
  readonly scope: IgnoreScope
  readonly recursive: boolean
  readonly most: number
  readonly skipped?: (relative: string) => boolean
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found: Array<WalkEntry> = []
    const enough = () => found.length >= input.most
    const visit = (
      relative: string,
      scope: IgnoreScope,
    ): Effect.Effect<void, never, FileSystem.FileSystem> =>
      Effect.gen(function* () {
        if (enough()) return
        const directory = path.join(input.root.root, relative)
        const real = yield* fileSystem.realPath(directory).pipe(Effect.option)
        if (Option.isNone(real) || !insideFolder(input.root.real, real.value))
          return
        const names = yield* fileSystem
          .readDirectory(real.value)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        const rules = names.includes(IGNORE_FILE)
          ? yield* ignoreRulesIn(input.root, path.join(real.value, IGNORE_FILE))
          : Option.none<string>()
        const here = Option.isSome(rules)
          ? scope.including(relative, rules.value)
          : scope
        const entries = yield* Effect.forEach(
          [...names].sort(),
          (name) =>
            Effect.gen(function* (): Effect.fn.Return<
              Option.Option<WalkEntry>,
              never,
              FileSystem.FileSystem
            > {
              const child = relative === "" ? name : `${relative}/${name}`
              if (input.skipped?.(child) === true)
                return Option.none<WalkEntry>()
              const absolute = path.join(real.value, name)
              const link = yield* fileSystem
                .readLink(absolute)
                .pipe(Effect.option)
              if (Option.isSome(link))
                return isStagingFileName(name)
                  ? Option.none<WalkEntry>()
                  : Option.some({
                      relative: child,
                      type: "symlink" as const,
                      size: 0,
                    })
              const info = yield* fileSystem.stat(absolute).pipe(Effect.option)
              if (Option.isNone(info)) return Option.none<WalkEntry>()
              const type =
                info.value.type === "Directory"
                  ? ("directory" as const)
                  : ("file" as const)
              if (type === "directory" && skippedFolder(name))
                return Option.none<WalkEntry>()
              if (type === "file" && isStagingFileName(name))
                return Option.none<WalkEntry>()
              if (here.ignores(child, type === "directory"))
                return Option.none<WalkEntry>()
              return Option.some({
                relative: child,
                type,
                size: Number(info.value.size),
              })
            }),
          { concurrency: WALK_CONCURRENCY },
        )
        for (const entry of entries) {
          if (Option.isNone(entry)) continue
          if (enough()) return
          found.push(entry.value)
          if (input.recursive && entry.value.type === "directory")
            yield* visit(entry.value.relative, here)
        }
      })
    yield* visit(input.start, input.scope)
    return { found, stopped: enough() }
  })
}

function parentFolderOf(relative: string) {
  return relative.slice(0, Math.max(0, relative.lastIndexOf("/")))
}

function layeredWalk(input: {
  readonly root: FilesRoot
  readonly start: string
  readonly recursive: boolean
  readonly most: number
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { root, start } = input
    const layer = layerOf(root)
    const found = new Map<string, WalkEntry>()
    const listed = (relative: string) =>
      relative !== start &&
      belowStart(start, relative) &&
      (input.recursive || parentFolderOf(relative) === start)
    const walked = (walking: {
      readonly root: FilesRoot
      readonly start: string
      readonly skipped: (relative: string) => boolean
    }) =>
      Effect.gen(function* () {
        const seen = yield* walk({
          root: walking.root,
          start: walking.start,
          scope: yield* ignoresUnder(root, walking.start),
          recursive: input.recursive,
          most: input.most,
          skipped: walking.skipped,
        })
        for (const entry of seen.found)
          found.set(entry.relative, {
            ...entry,
            absolute: path.join(walking.root.root, entry.relative),
          })
        return seen.stopped
      })
    const gone = (relative: string) =>
      layerStateAt(layer?.changed ?? null, relative).kind === "gone"
    const base = root.rest ?? root
    const inStart = inCopy(root, start)
    let stopped = yield* walked({
      root: inStart ? root : base,
      start,
      skipped: inStart
        ? (relative) =>
            root.leftOut.some((folderPath) =>
              insideFolder(folderPath, relative),
            )
        : gone,
    })
    if (inStart && root.rest !== undefined)
      for (const folderPath of root.leftOut) {
        if (!belowStart(start, folderPath)) continue
        if (!input.recursive && parentFolderOf(folderPath) !== start) continue
        if (
          gone(folderPath) ||
          !(yield* fileSystem
            .exists(path.join(base.root, folderPath))
            .pipe(Effect.orElseSucceed(() => false)))
        )
          continue
        found.set(folderPath, {
          relative: folderPath,
          type: "directory",
          size: 0,
          absolute: path.join(base.root, folderPath),
        })
        if (input.recursive)
          stopped =
            (yield* walked({ root: base, start: folderPath, skipped: gone })) ||
            stopped
      }
    for (const held of layer === null ? [] : heldInside(layer.changed, start)) {
      const parts = held.path.split("/")
      for (let depth = 1; depth < parts.length; depth++) {
        const folderPath = parts.slice(0, depth).join("/")
        if (listed(folderPath) && found.get(folderPath)?.type !== "directory")
          found.set(folderPath, {
            relative: folderPath,
            type: "directory",
            size: 0,
            absolute: path.join(base.root, folderPath),
          })
      }
      if (!listed(held.path)) continue
      const absolute = path.join(layer?.files ?? "", held.path)
      const info = yield* fileSystem.stat(absolute).pipe(Effect.option)
      found.set(held.path, {
        relative: held.path,
        type: "file",
        size: Option.isSome(info) ? Number(info.value.size) : 0,
        absolute,
      })
    }
    const entries = [...found.values()].toSorted((left, right) =>
      left.relative < right.relative ? -1 : 1,
    )
    return {
      found: entries.slice(0, input.most),
      stopped: stopped || entries.length > input.most,
    }
  })
}

function globScope(glob: string | undefined) {
  return glob === undefined ? undefined : ignoreScope().including("", glob)
}

function missing(view: FilesView, at: Located) {
  return new Error(
    at.root.source === "own"
      ? `${at.shown} is not among ${ownFilesWhose(view)} own files; tools.files.task action list ${MESSAGE_FILES_DIRECTORY} names them.`
      : at.root.source === "account"
        ? `${at.shown} is not among your person's account files; tools.files.task action list ${ACCOUNT_COPY_DIRECTORY} names them.`
        : at.state === "gone"
          ? `${at.shown} is removed in Task ${view.holder}'s own changes, made without a checkout; the Space's folder may still have it, which origin true shows.`
          : `${at.shown} does not exist in ${at.root.source === "copy" ? `Task ${view.holder}'s copy` : "the Space's folder"}.`,
  )
}

const IMAGE_SHOWN_BYTES_MAX = 5 * 1_048_576

const UNSHOWN_SENTENCE = "In a checkout a command can open it."

function recordedRead(
  reader: TaskFilesReader,
  view: FilesView,
  at: Located,
  content: Uint8Array,
) {
  if (view.reader === undefined || at.relative === "") return Effect.void
  const read = {
    taskId: view.reader,
    folderId: at.root.folderId,
    path: at.relative,
  }
  const held =
    at.folder === undefined
      ? undefined
      : layerOf(at.folder)?.changed.get(at.relative)
  return at.root.source === "origin" && at.root.version !== undefined
    ? reader.recordPathRead({
        ...read,
        versionId: at.root.version.versionId,
        content,
      })
    : at.root.source === "held" && held !== undefined
      ? reader.recordOwnPathRead({
          ...read,
          baseVersionId: held.baseVersionId,
        })
      : Effect.void
}

function readFile(
  reader: TaskFilesReader,
  view: FilesView,
  args: TaskFilesInput,
) {
  return Effect.gen(function* () {
    if (args.path === undefined)
      return yield* refused(
        "tools.files.task action read takes path, the file to read.",
      )
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const at = yield* located(view, args.path)
    yield* insideSkipped(at, "read")
    if (
      at.own !== undefined &&
      view.own !== null &&
      view.own !== undefined &&
      at.root === view.own.base &&
      ownDirectoryAt(view.own, at.own)
    )
      return yield* refused(
        `${at.shown} is a folder; list it with tools.files.task action list.`,
      )
    if (at.state === "gone") return yield* Effect.fail(missing(view, at))
    if (at.state === "folder")
      return yield* refused(
        `${at.shown} is a folder; list it with tools.files.task action list.`,
      )
    const absolute = path.join(at.root.root, at.relative)
    const real = yield* contained(view, absolute, at.shown)
    if (Option.isNone(real)) return yield* Effect.fail(missing(view, at))
    const info = yield* fileSystem
      .stat(real.value)
      .pipe(Effect.mapError(() => missing(view, at)))
    if (info.type === "Directory")
      return yield* refused(
        `${at.shown} is a folder; list it with tools.files.task action list.`,
      )
    const READ_FILE_BYTES_MAX = 32 * 1024 * 1024
    if (Number(info.size) > READ_FILE_BYTES_MAX)
      return yield* refused(
        `${at.shown} is ${Number(info.size)} bytes, above the ${READ_FILE_BYTES_MAX}-byte read limit.`,
      )
    const bytes = yield* fileSystem
      .readFile(real.value)
      .pipe(Effect.mapError((cause) => new Error(cause.message)))
    const after = yield* contained(view, absolute, at.shown)
    if (Option.isNone(after) || after.value !== real.value)
      return yield* refused(
        `${at.shown} changed while it was read, so tools.files.task does not show it; read it again.`,
      )
    yield* recordedRead(reader, view, at, bytes)
    const image = imageMimeType(bytes)
    if (image !== undefined && bytes.byteLength <= IMAGE_SHOWN_BYTES_MAX)
      return {
        summary: `${at.shown} is a ${image.slice("image/".length).toUpperCase()} image of ${bytes.byteLength} bytes, shown with this answer. ${sourceLine(view, at.root)}`,
        output: {
          taskId: view.task.taskId,
          path: at.shown,
          source: at.root.source,
          ...shownFrom(at.root),
          image,
          size: bytes.byteLength,
          content: [
            { type: "image", data: Base64.encode(bytes), mimeType: image },
          ],
        },
      }
    if (image !== undefined)
      return {
        summary: `${at.shown} is a ${image.slice("image/".length).toUpperCase()} image of ${bytes.byteLength} bytes, more than the ${IMAGE_SHOWN_BYTES_MAX / 1_048_576} MiB tools.files.task shows. ${UNSHOWN_SENTENCE} ${sourceLine(view, at.root)}`,
        output: {
          taskId: view.task.taskId,
          path: at.shown,
          source: at.root.source,
          ...shownFrom(at.root),
          image,
          size: bytes.byteLength,
        },
      }
    if (bytes.subarray(0, 8192).includes(0))
      return {
        summary: `${at.shown} is a binary file of ${bytes.byteLength} bytes; it is not shown as text. ${UNSHOWN_SENTENCE} ${sourceLine(view, at.root)}`,
        output: {
          taskId: view.task.taskId,
          path: at.shown,
          source: at.root.source,
          ...shownFrom(at.root),
          binary: true,
          size: bytes.byteLength,
        },
      }
    const lines = new TextDecoder().decode(bytes).split("\n")
    const first = args.offset ?? 1
    if (first > lines.length)
      return {
        summary: `${at.shown} has ${lines.length} ${lines.length === 1 ? "line" : "lines"}, so there is nothing from line ${first}. ${sourceLine(view, at.root)}`,
        output: {
          taskId: view.task.taskId,
          path: at.shown,
          source: at.root.source,
          ...shownFrom(at.root),
          firstLine: first,
          lastLine: first - 1,
          text: "",
          lines: lines.length,
        },
      }
    const count = Math.min(
      args.limit ?? TASK_FILES_READ_LINES_MAX,
      TASK_FILES_READ_LINES_MAX,
    )
    let countShown = 0
    let used = 0
    for (
      let index = first - 1;
      index < lines.length && countShown < count;
      index++
    ) {
      const line = `${index + 1}\t${lines[index] ?? ""}`
      const cost = Buffer.byteLength(line) + 1
      if (used + cost > READ_BYTES_MAX) break
      countShown++
      used += cost
    }
    if (countShown === 0)
      return yield* refused(
        "This line is too long to display. Use a bounded range read or a permitted command in the Place.",
      )
    const last = first - 1 + countShown
    return {
      summary: [
        `${at.shown}, lines ${first} to ${last} of ${lines.length}. ${sourceLine(view, at.root)}`,
        ...(last < lines.length ? [`Read on with offset ${last + 1}.`] : []),
      ].join("\n"),
      output: {
        taskId: view.task.taskId,
        path: at.shown,
        source: at.root.source,
        ...shownFrom(at.root),
        firstLine: first,
        lastLine: last,
        text:
          lines.slice(first - 1, last).join("\n") +
          (last < lines.length ? "\n" : ""),
        lines: lines.length,
      },
    }
  })
}

function startOf(view: FilesView, at: Located) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    if (at.state === "gone") return yield* Effect.fail(missing(view, at))
    if (at.state === "folder") return at.root.real
    const real = yield* contained(
      view,
      path.join(at.root.root, at.relative),
      at.shown,
    )
    if (Option.isNone(real))
      return yield* Effect.fail(
        new Error(`${at.shown} does not exist in this Task's files.`),
      )
    return real.value
  })
}

function ownStart(view: FilesView, at: Located) {
  if (at.own === undefined || view.own === null || view.own === undefined)
    return undefined
  return {
    files: view.own,
    at: {
      root: view.own.base,
      relative: at.own,
      shown: at.shown,
    } satisfies Located,
  }
}

function ownStartOf(view: FilesView, at: Located) {
  return view.own !== null &&
    view.own !== undefined &&
    at.own !== undefined &&
    at.root === view.own.base &&
    (at.own === "" || ownDirectoryAt(view.own, at.own))
    ? Effect.succeed(at.root.real)
    : startOf(view, at)
}

function listFolder(view: FilesView, args: TaskFilesInput) {
  return Effect.gen(function* () {
    const where = yield* located(view, args.path)
    yield* insideSkipped(where, "list")
    const own = ownStart(view, where)
    if (own === undefined) yield* startOf(view, where)
    else yield* ownStartOf(view, where)
    const at: Located = own?.at ?? where
    const matching = globScope(args.glob)
    const walked =
      own === undefined
        ? at.folder !== undefined
          ? yield* layeredWalk({
              root: at.folder,
              start: at.relative,
              recursive: matching !== undefined,
              most: LIST_WALK_MAX,
            })
          : yield* walk({
              root: at.root,
              start: at.relative,
              scope: yield* ignoresUnder(at.root, at.relative),
              recursive: matching !== undefined,
              most: LIST_WALK_MAX,
            })
        : yield* ownWalk({
            own: own.files,
            start: at.relative,
            recursive: matching !== undefined,
            most: LIST_WALK_MAX,
          })
    const shownOf = (relative: string) =>
      at.shown === "."
        ? relative
        : `${at.shown.replace(/\/$/, "")}/${relative.slice(at.relative.length + (at.relative === "" ? 0 : 1))}`
    const listed = walked.found.filter(
      (entry) =>
        matching === undefined ||
        matching.ignores(
          entry.relative.slice(
            at.relative.length + (at.relative === "" ? 0 : 1),
          ),
          entry.type === "directory",
        ),
    )
    const kept = listed.slice(0, LIST_ENTRIES_MAX)
    return {
      summary: [
        `${at.shown}: ${listed.length}${walked.stopped ? " or more" : ""} ${listed.length === 1 ? "entry" : "entries"}${listed.length > kept.length ? `, the first ${kept.length} shown` : ""}${walked.stopped ? `; the walk stopped after ${LIST_WALK_MAX} entries, so narrow path or glob` : ""}; what the folder ignores is left out. ${sourceLine(view, where.root)}`,
        ...kept.map(
          (entry) =>
            `${shownOf(entry.relative)}${entry.type === "directory" ? "/" : entry.type === "symlink" ? " (link)" : ` (${entry.size} bytes)`}`,
        ),
        ...layersSaid(view, at),
      ].join("\n"),
      output: {
        taskId: view.task.taskId,
        path: at.shown,
        source: at.root.source,
        ...shownFrom(where.root),
        entries: kept.map((entry) => ({
          path: shownOf(entry.relative),
          type: entry.type,
          ...(entry.type === "file" ? { size: entry.size } : {}),
        })),
        truncated: listed.length > kept.length || walked.stopped,
      },
    }
  })
}

type SearchMatch = {
  readonly path: string
  readonly line: number
  readonly text: string
}

type SearchBatch = ReadonlyArray<{
  readonly path: string
  readonly text: string
}>

const searchWorker = Effect.acquireRelease(
  Effect.sync(() => {
    const source = URL.createObjectURL(
      new Blob([searchWorkerSource], { type: "application/javascript" }),
    )
    return { source, worker: new Worker(source) }
  }),
  ({ source, worker }) =>
    Effect.sync(() => {
      worker.terminate()
      URL.revokeObjectURL(source)
    }),
).pipe(Effect.map(({ worker }) => worker))

function matchedOffThread(
  worker: Worker,
  pattern: string,
  files: SearchBatch,
  room: number,
) {
  return Effect.callback<ReadonlyArray<SearchMatch>, Error>((resume) => {
    worker.onmessage = (event: MessageEvent<ReadonlyArray<SearchMatch>>) =>
      resume(Effect.succeed(event.data))
    worker.onerror = (event) =>
      resume(Effect.fail(new Error(`The search failed: ${event.message}`)))
    worker.postMessage({
      pattern,
      files,
      room,
      characters: SEARCH_LINE_CHARACTERS,
    })
  })
}

function searchFolder(view: FilesView, args: TaskFilesInput) {
  return Effect.gen(function* () {
    if (args.pattern === undefined)
      return yield* refused(
        "tools.files.task action search takes pattern, a regular expression to find.",
      )
    const pattern = args.pattern
    yield* Effect.try({
      try: () => new RegExp(pattern),
      catch: (cause) =>
        new Error(
          `${pattern} is not a regular expression: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
    })
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const where = yield* located(view, args.path)
    yield* insideSkipped(where, "search")
    const matching = globScope(args.glob)
    const own = ownStart(view, where)
    const startPath =
      own === undefined
        ? yield* startOf(view, where)
        : yield* ownStartOf(view, where)
    const start =
      where.state === "folder" ||
      (own !== undefined && where.root === own.files.base)
        ? { type: "Directory" as const }
        : yield* fileSystem
            .stat(startPath)
            .pipe(
              Effect.mapError(
                () =>
                  new Error(
                    `${where.shown} does not exist in this Task's files.`,
                  ),
              ),
            )
    const at: Located = own?.at ?? where
    const walked =
      start.type !== "Directory"
        ? {
            found: [
              {
                relative: at.relative,
                type: "file" as const,
                size: Number(start.size),
                absolute: path.join(where.root.root, where.relative),
              },
            ],
            stopped: false,
          }
        : own === undefined
          ? at.folder !== undefined
            ? yield* layeredWalk({
                root: at.folder,
                start: at.relative,
                recursive: true,
                most: SEARCH_FILES_MAX,
              })
            : yield* walk({
                root: at.root,
                start: at.relative,
                scope: yield* ignoresUnder(at.root, at.relative),
                recursive: true,
                most: SEARCH_FILES_MAX,
              })
          : yield* ownWalk({
              own: own.files,
              start: at.relative,
              recursive: true,
              most: SEARCH_FILES_MAX,
            })
    const files = walked.found.filter(
      (entry) =>
        entry.type === "file" &&
        entry.size <= SEARCH_FILE_BYTES_MAX &&
        (start.type !== "Directory" ||
          matching === undefined ||
          matching.ignores(
            entry.relative.slice(
              at.relative.length + (at.relative === "" ? 0 : 1),
            ),
            false,
          )),
    )
    const shownOf = (relative: string) =>
      shownJoin(at.root.folderName, relative)
    const matches: Array<SearchMatch> = []
    let searched = 0
    const searchedAll = yield* Effect.scoped(
      Effect.gen(function* () {
        const worker = yield* searchWorker
        let batch: Array<{ readonly path: string; readonly text: string }> = []
        let batchBytes = 0
        const sendBatch = Effect.gen(function* () {
          if (batch.length === 0) return
          const found = yield* matchedOffThread(
            worker,
            pattern,
            batch,
            SEARCH_MATCHES_MAX - matches.length,
          )
          matches.push(...found)
          batch = []
          batchBytes = 0
        })
        for (const file of files) {
          if (matches.length >= SEARCH_MATCHES_MAX) break
          const real = yield* contained(
            view,
            file.absolute ?? path.join(at.root.root, file.relative),
            shownOf(file.relative),
          ).pipe(Effect.orElseSucceed(() => Option.none<string>()))
          if (Option.isNone(real)) continue
          const bytes = yield* fileSystem
            .readFile(real.value)
            .pipe(Effect.option)
          const after = yield* contained(
            view,
            file.absolute ?? path.join(at.root.root, file.relative),
            shownOf(file.relative),
          ).pipe(Effect.orElseSucceed(() => Option.none<string>()))
          if (Option.isNone(after) || after.value !== real.value) continue
          if (
            Option.isNone(bytes) ||
            bytes.value.byteLength > SEARCH_FILE_BYTES_MAX ||
            bytes.value.subarray(0, 8192).includes(0)
          )
            continue
          searched++
          batch.push({
            path: shownOf(file.relative),
            text: new TextDecoder().decode(bytes.value),
          })
          batchBytes += bytes.value.byteLength
          if (batchBytes >= SEARCH_BATCH_BYTES) yield* sendBatch
        }
        yield* sendBatch
      }).pipe(Effect.timeoutOption(SEARCH_TIME_MS)),
    )
    const timedOut = Option.isNone(searchedAll)
    const full = matches.length >= SEARCH_MATCHES_MAX
    const truncated = full || timedOut || walked.stopped
    return {
      summary: [
        `${matches.length}${truncated ? " or more" : ""} ${matches.length === 1 ? "line matches" : "lines match"} ${pattern} in ${searched} ${searched === 1 ? "file" : "files"} under ${at.shown}${full ? `; the first ${SEARCH_MATCHES_MAX} are shown, so narrow path, glob or pattern` : ""}${timedOut ? `; the search stopped after ${SEARCH_TIME_MS / 1000} seconds, so narrow path or glob, or simplify the pattern` : ""}${walked.stopped && !timedOut ? `; it stopped after ${SEARCH_FILES_MAX} files, so narrow path or glob` : ""}; what the folder ignores is left out. ${sourceLine(view, where.root)}`,
        ...matches.map((match) => `${match.path}:${match.line}: ${match.text}`),
        ...layersSaid(view, at),
      ].join("\n"),
      output: {
        taskId: view.task.taskId,
        path: at.shown,
        source: at.root.source,
        ...shownFrom(where.root),
        matches,
        filesSearched: searched,
        truncated,
      },
    }
  })
}

export function taskFileStartBytes(input: {
  readonly task: FilesTask
  readonly path: string
  readonly length: number
  readonly originFolder: TaskFilesReader["originFolder"]
  readonly liveCopies: TaskFilesReader["liveCopies"]
  readonly heldFiles: TaskFilesReader["heldFiles"]
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const holder = holderOf(input.task)
    const workspaces = input.task.folderBindings.bindings.flatMap((binding) =>
      binding.kind === "workspace" && binding.status !== "revoked"
        ? [binding]
        : [],
    )
    const primary =
      workspaces.find(
        (binding) =>
          binding.folderId === input.task.folderBindings.primaryFolderId,
      ) ?? workspaces[0]
    const primaryName = primary?.folderName ?? ""
    const wantedNames = requestedFolderNames({
      paths: [input.path],
      primary: primaryName,
      accountFolder: undefined,
    })
    const targetWorkspaces =
      wantedNames === null
        ? workspaces
        : workspaces.filter((binding) => wantedNames.has(binding.folderName))
    const copies = yield* input.liveCopies(holder)
    const held = yield* input.heldFiles(holder)
    const revokedIds = new Set<string>()
    const resolvedRoots = yield* Effect.forEach(targetWorkspaces, (binding) =>
      Effect.gen(function* () {
        const copy = copies.find(
          (candidate) =>
            candidate.folderId === binding.folderId &&
            candidate.attemptId === null,
        )
        const here = copy !== undefined && (yield* fileSystem.exists(copy.path))
        const branch = held.find(
          (candidate) => candidate.folderId === binding.folderId,
        )
        return yield* folderRoot({
          folderName: binding.folderName,
          folderId: binding.folderId,
          copy: here ? copy : null,
          layer: branch === undefined ? null : heldLayerOf(branch),
          origin: input.originFolder(binding.folderId),
        }).pipe(
          Effect.catch((cause) => {
            if (isRevokedFolderError(cause)) {
              revokedIds.add(binding.folderId)
              return Effect.succeed(null)
            }
            return Effect.fail(cause)
          }),
        )
      }),
    )
    const roots = resolvedRoots.filter(
      (root): root is NonNullable<typeof root> => root !== null,
    )
    const view: FilesView = {
      task: input.task,
      holder,
      folderBindings: input.task.folderBindings,
      primary: primaryName,
      folderNames: workspaces
        .filter((binding) => !revokedIds.has(binding.folderId))
        .map((binding) => binding.folderName),
      roots,
      own: undefined,
    }
    const at = yield* located(view, input.path)
    const real = yield* contained(
      view,
      joined(at.root.root, at.relative),
      at.shown,
    )
    if (Option.isNone(real)) return null
    const info = yield* fileSystem.stat(real.value)
    const size = Number(info.size)
    const want = Math.max(0, Math.min(input.length, size))
    if (want === 0) {
      return { content: new Uint8Array(0), size }
    }
    const content = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* fileSystem.open(real.value, { flag: "r" })
        const buffer = new Uint8Array(want)
        let offset = 0
        while (offset < want) {
          const read = yield* handle.read(buffer.subarray(offset, want))
          if (read <= 0) break
          offset += read
        }
        return offset === want ? buffer : buffer.subarray(0, offset)
      }),
    )
    return {
      content,
      size,
    }
  }).pipe(Effect.provide(BunFileSystem.layer), Effect.provide(BunPath.layer))
}

export function ownFilesLayers(input: {
  readonly ownFilesRoot: string
  readonly inTaskFolder: boolean
  readonly sources: OwnFileSources
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const layers: Array<OwnFilesLayer> = []
    const realFolder = yield* fileSystem
      .realPath(input.ownFilesRoot)
      .pipe(Effect.option)
    if (Option.isSome(realFolder)) {
      const root = path.join(input.ownFilesRoot, MESSAGE_FILES_DIRECTORY)
      const real = path.join(realFolder.value, MESSAGE_FILES_DIRECTORY)
      const resolved = yield* fileSystem.realPath(root).pipe(Effect.option)
      if (Option.isNone(resolved) || resolved.value === real)
        layers.push({ at: "", root, real, file: false, from: "store" })
    }
    if (input.inTaskFolder) return { layers }
    for (const message of input.sources.messages) {
      const real = yield* fileSystem
        .realPath(message.source)
        .pipe(Effect.option)
      if (Option.isSome(real))
        layers.push({
          at: message.name,
          root: message.source,
          real: real.value,
          file: true,
          from: "message",
        })
    }
    for (const skill of skillFoldersInOrder(input.sources.skills)) {
      const real = yield* fileSystem.realPath(skill.folder).pipe(Effect.option)
      if (Option.isSome(real))
        layers.push({
          at: skill.at,
          root: skill.folder,
          real: real.value,
          file: false,
          from: "skill",
        })
    }
    return { layers }
  }).pipe(
    Effect.orElseSucceed((): OwnFilesHeld => ({ layers: [] })),
    Effect.provide(BunFileSystem.layer),
    Effect.provide(BunPath.layer),
  )
}

export function accountFilesIn(view: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const real = path.join(
      yield* fileSystem.realPath(path.dirname(view)),
      path.basename(view),
    )
    return (yield* fileSystem.realPath(view)) === real
      ? { root: view, real }
      : null
  }).pipe(
    Effect.orElseSucceed(() => null),
    Effect.provide(BunFileSystem.layer),
    Effect.provide(BunPath.layer),
  )
}

export function lookAtTaskFiles(
  reader: TaskFilesReader,
  invocation: TaskPublishedToolInvocationInput,
  args: TaskFilesInput & { readonly action: "read" | "list" | "search" },
) {
  return Effect.gen(function* () {
    const view = yield* filesView(reader, invocation, args)
    const looked =
      args.action === "read"
        ? yield* readFile(reader, view, args)
        : args.action === "list"
          ? yield* listFolder(view, args)
          : yield* searchFolder(view, args)
    return {
      summary: looked.summary,
      evidenceRefs: [],
      output: looked.output,
    }
  }).pipe(Effect.provide(BunFileSystem.layer), Effect.provide(BunPath.layer))
}

export type TaskCheckedOut = {
  readonly holderTaskId: string
  readonly folderId: string
  readonly folderName: string
  readonly primary: boolean
  readonly readOnly: boolean
  readonly link: string
  readonly made: boolean
  readonly leftOut: ReadonlyArray<string>
  readonly keptWhole: boolean
  readonly broughtIn: ReadonlyArray<string>
  readonly leftBehind: LeftBehindNews | null
  readonly startedFrom?: string
  readonly prewarmed?: FolderBaseApplied
}

export type TaskFilesCheckout = (input: {
  readonly attemptId: string
  readonly taskId: string
  readonly folders: CheckoutFolders
  readonly start?: CheckoutStart | undefined
}) => Effect.Effect<ReadonlyArray<TaskCheckedOut>, Error>

type TaskFilesCheckoutIn = (
  input: PlaceCheckout,
) => Effect.Effect<PlaceCheckedOut, PlaceFailure | Error>

const NEVER_LEFT_OUT: ReadonlySet<string> = new Set([".git", ".jj", ".outer"])
const LOCKFILES = [
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]

function outermost(folderPaths: ReadonlyArray<string>) {
  return [...new Set(folderPaths)]
    .filter(
      (folderPath) =>
        !folderPaths.some(
          (other) => other !== folderPath && insideFolder(other, folderPath),
        ),
    )
    .sort()
}

function foldersBeside(
  root: FilesRoot,
  area: string,
  kept: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const out: Array<string> = []
    const visit = (
      folderPath: string,
    ): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function* () {
        const walked = yield* walk({
          root,
          start: folderPath,
          scope: yield* ignoresUnder(root, folderPath),
          recursive: false,
          most: LIST_WALK_MAX,
        })
        for (const entry of walked.found) {
          if (entry.type !== "directory") continue
          if (NEVER_LEFT_OUT.has(entry.relative.split("/").at(-1) ?? ""))
            continue
          if (kept.includes(entry.relative)) continue
          if (kept.some((path) => path.startsWith(`${entry.relative}/`)))
            yield* visit(entry.relative)
          else out.push(entry.relative)
        }
      })
    yield* visit(area)
    return out
  })
}

type AskedFolder = {
  readonly parts: ReadonlyArray<string>
  readonly leaveOut: ReadonlyArray<string>
}

function checkoutHoldsOf(root: FilesRoot, asked: AskedFolder): CheckoutHolds {
  const whole = asked.parts.includes("")
  return (held) =>
    Effect.gen(function* () {
      if (held === null)
        return outermost([
          ...(whole ? [] : yield* foldersBeside(root, "", asked.parts)),
          ...asked.leaveOut,
        ])
      const still = yield* Effect.forEach(held, (kept) =>
        Effect.gen(function* () {
          if (
            asked.leaveOut.some((folderPath) => insideFolder(folderPath, kept))
          )
            return [kept]
          const covered =
            whole || asked.parts.some((part) => insideFolder(part, kept))
          const within = asked.parts.filter((part) => insideFolder(kept, part))
          if (!covered && within.length === 0) return [kept]
          return [
            ...(covered ? [] : yield* foldersBeside(root, kept, within)),
            ...asked.leaveOut.filter((folderPath) =>
              insideFolder(kept, folderPath),
            ),
          ]
        }),
      )
      return outermost(still.flat())
    }).pipe(Effect.provide(BunFileSystem.layer), Effect.provide(BunPath.layer))
}

function folderNamesOf(folders: ReadonlyArray<string>) {
  return folders.length === 0
    ? "this Task has no Folder"
    : `this Task's ${folders.length === 1 ? "Folder is" : "Folders are"} ${folders.map((name) => `${name}/`).join(", ")}`
}

const NOTHING_CHECKED_OUT = "Nothing was checked out."

function askedFolderPath(view: FilesView, text: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const at = yield* located(view, text)
    if (at.relative === "") return at
    const parts = at.relative.split("/")
    const shownParts = at.shown.split("/")
    const shownThrough = (count: number) =>
      shownJoin(
        ...shownParts.slice(0, shownParts.length - parts.length),
        ...parts.slice(0, count),
      )
    const kept = parts.find((part) => NEVER_LEFT_OUT.has(part))
    if (kept !== undefined)
      return yield* refused(
        `${at.shown} is inside ${kept}, which a checkout always brings. ${NOTHING_CHECKED_OUT}`,
      )
    let walked = at.root.root
    for (const [index, part] of parts.entries()) {
      const names = yield* fileSystem
        .readDirectory(walked)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      if (!names.includes(part)) {
        const folded = part.normalize("NFC").toLowerCase()
        const held = names.find(
          (name) => name.normalize("NFC").toLowerCase() === folded,
        )
        return yield* refused(
          held === undefined
            ? `${at.shown} is not a folder in the Space's folder; folders and leaveOut take folders. ${NOTHING_CHECKED_OUT}`
            : `${shownThrough(index + 1)} is not the folder's name: the Space's folder has ${shownJoin(shownThrough(index), held)}, which differs in letter case or Unicode form; give that exact name. ${NOTHING_CHECKED_OUT}`,
        )
      }
      walked = path.join(walked, part)
      const link = yield* fileSystem.readLink(walked).pipe(Effect.option)
      if (Option.isSome(link))
        return yield* refused(
          `${shownThrough(index + 1)} is a symbolic link in the Space's folder; folders and leaveOut take folders reached without a link. ${NOTHING_CHECKED_OUT}`,
        )
    }
    const real = yield* contained(
      view,
      path.join(at.root.root, at.relative),
      at.shown,
    )
    const info = Option.isNone(real)
      ? Option.none<FileSystem.File.Info>()
      : yield* fileSystem.stat(real.value).pipe(Effect.option)
    if (Option.isNone(info) || info.value.type !== "Directory")
      return yield* refused(
        `${at.shown} is a file; folders and leaveOut take folders. ${NOTHING_CHECKED_OUT}`,
      )
    return at
  })
}

type CheckoutAsked = {
  readonly folders: CheckoutFolders
  readonly leaveOut: ReadonlyMap<string, ReadonlyArray<string>>
}

export function checkoutAsked(
  reader: TaskFilesReader,
  invocation: TaskPublishedToolInvocationInput,
  args: Pick<TaskFilesInput, "folders" | "leaveOut">,
) {
  return Effect.gen(function* () {
    const bound = taskFolderNamesOf(invocation.task.folderBindings).map(
      (folder) => folder.folderName,
    )
    const { folders } = args
    if (folders === undefined)
      return yield* refused(
        `tools.files.task action checkout takes folders, what to check out: ["${bound[0] ?? "folder"}"] names Folders and folders inside them, "${TASK_FILES_CHECKOUT_ALL}" takes every Folder, and [] brings only ${MESSAGE_FILES_DIRECTORY}. ${folderNamesOf(bound).replace(/^t/u, "T")}. ${NOTHING_CHECKED_OUT}`,
      )
    const none: CheckoutAsked = { folders: new Map(), leaveOut: new Map() }
    if (
      (args.leaveOut ?? []).length === 0 &&
      (folders.length === 0 ||
        (folders === TASK_FILES_CHECKOUT_ALL && bound.length === 0))
    )
      return none
    const view = yield* filesView(reader, invocation, {
      origin: true,
      ...(folders === TASK_FILES_CHECKOUT_ALL
        ? { allFolders: true }
        : { paths: [...folders, ...(args.leaveOut ?? [])] }),
    })
    const named = new Map<string, { parts: string[]; leaveOut: string[] }>()
    const namedFolder = (folderId: string) => {
      const known = named.get(folderId)
      if (known !== undefined) return known
      const made = { parts: [], leaveOut: [] }
      named.set(folderId, made)
      return made
    }
    if (folders === TASK_FILES_CHECKOUT_ALL)
      for (const root of view.roots) namedFolder(root.folderId).parts.push("")
    else
      for (const text of folders) {
        if (joined(text) === "/")
          return yield* refused(
            `${text} is your Task folder; ${folderNamesOf(bound)}, and "${TASK_FILES_CHECKOUT_ALL}" takes every one. ${NOTHING_CHECKED_OUT}`,
          )
        const at = yield* askedFolderPath(view, text)
        namedFolder(at.root.folderId).parts.push(at.relative)
      }
    for (const text of args.leaveOut ?? []) {
      const at = yield* askedFolderPath(view, text)
      if (at.relative === "")
        return yield* refused(
          `${at.shown} is the whole Folder; leaveOut names folders inside it, and folders leaves out the ones it does not name. ${NOTHING_CHECKED_OUT}`,
        )
      const asked = named.get(at.root.folderId)
      if (
        asked === undefined ||
        !asked.parts.some(
          (part) => part === "" || insideFolder(part, at.relative),
        )
      )
        return yield* refused(
          `${at.shown} is not in what folders names, so it is left out already; leaveOut takes folders inside that. ${NOTHING_CHECKED_OUT}`,
        )
      asked.leaveOut.push(at.relative)
    }
    const copies = yield* reader.liveCopies(view.holder)
    const holds = new Map<string, CheckoutHolds>()
    for (const root of view.roots) {
      const asked = named.get(root.folderId)
      if (asked === undefined) continue
      const next = checkoutHoldsOf(root, asked)
      const copy = copies.find(
        (candidate) =>
          candidate.folderId === root.folderId && candidate.attemptId === null,
      )
      const out = yield* next(
        copy === undefined ? null : (copy.base.leftOut ?? []),
      )
      if (out.length > TASK_FILES_CHECKOUT_FOLDERS_MAX)
        return yield* refused(
          `That leaves ${out.length} folders of ${root.folderName}/ out, more than the ${TASK_FILES_CHECKOUT_FOLDERS_MAX} a checkout holds; name a folder further up, or ${root.folderName} whole with leaveOut. ${NOTHING_CHECKED_OUT}`,
        )
      holds.set(root.folderId, next)
    }
    return {
      folders: holds,
      leaveOut: new Map(
        [...named].map(([folderId, asked]) => [folderId, asked.leaveOut]),
      ),
    } satisfies CheckoutAsked
  }).pipe(Effect.provide(BunFileSystem.layer), Effect.provide(BunPath.layer))
}

type CheckedOutEntry = {
  folder: string
  path?: string
  made: boolean
  readOnly?: true
  leftOut: ReadonlyArray<string>
  broughtIn: ReadonlyArray<string>
}

function checkedOutEntry(
  folderPath: TaskCheckedOut,
  at: string | undefined,
  leftOut: ReadonlyArray<string>,
) {
  const entry: CheckedOutEntry = {
    folder: `${folderPath.folderName}/`,
    made: folderPath.made,
    leftOut,
    broughtIn: folderPath.broughtIn,
  }
  if (at !== undefined) entry.path = at
  if (folderPath.readOnly) entry.readOnly = true
  return entry
}

const PREWARMED_PATHS_NAMED = 6

function prewarmedSaid(shown: string, prewarmed: FolderBaseApplied) {
  const built = `${prewarmed.builtAt.slice(0, 16).replace("T", " ")} UTC`
  const named = prewarmed.paths.slice(0, PREWARMED_PATHS_NAMED).join(", ")
  const more =
    prewarmed.paths.length > PREWARMED_PATHS_NAMED
      ? ` and ${prewarmed.paths.length - PREWARMED_PATHS_NAMED} more`
      : ""
  return `${shown} came with the ignored build outputs that the Folder's prewarm built from its ${prewarmed.shownAs} on ${built}: ${named}${more}. They are your copy's own; a build or install there redoes only what changed since that version, so run it as usual rather than starting from nothing.`
}

export function checkoutTaskFiles(
  checkout: TaskFilesCheckout,
  checkoutIn: TaskFilesCheckoutIn,
  invocation: TaskPublishedToolInvocationInput,
  args: Pick<TaskFilesInput, "place" | "directory">,
  asked: CheckoutAsked,
  start?: CheckoutStart,
) {
  return Effect.gen(function* () {
    const attemptId = invocation.caller.attemptId
    if (attemptId === undefined)
      return yield* refused(
        "tools.files.task action checkout runs only from a Task's own turn, and this call came from none.",
      )
    let checked: ReadonlyArray<TaskCheckedOut> = []
    const placed = yield* checkoutIn({
      taskId: invocation.task.taskId,
      placeId: args.place,
      directory: args.directory,
      folders: asked.folders,
      make: checkout({
        attemptId,
        taskId: invocation.task.taskId,
        folders: asked.folders,
        start,
      }).pipe(
        Effect.tap((made) =>
          Effect.sync(() => {
            checked = made
          }),
        ),
      ),
    }).pipe(Effect.mapError((cause) => new Error(cause.message)))
    const shown = (folderPath: TaskCheckedOut) => `${folderPath.folderName}/`
    const placedAt = (folderPath: TaskCheckedOut) =>
      placed.folders.find((folder) => folder.folderId === folderPath.folderId)
    const pathOf = (folderPath: TaskCheckedOut) =>
      placedAt(folderPath)?.path ??
      (placed.kind === "same_disk" ? folderPath.link : undefined)
    const leftOutOf = (folderPath: TaskCheckedOut) =>
      placedAt(folderPath)?.leftOut ?? folderPath.leftOut
    const staysOf = (folderPath: TaskCheckedOut) =>
      (asked.leaveOut.get(folderPath.folderId) ?? []).filter(
        (named) =>
          !folderPath.keptWhole &&
          !leftOutOf(folderPath).some((leftOut) =>
            insideFolder(leftOut, named),
          ),
      )
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const locked = yield* Effect.filter(
      checked.filter(
        (folderPath) => !folderPath.readOnly && folderPath.leftOut.length > 0,
      ),
      (folderPath) =>
        Effect.forEach(LOCKFILES, (name) =>
          fileSystem
            .exists(path.join(folderPath.link, name))
            .pipe(Effect.orElseSucceed(() => false)),
        ).pipe(Effect.map((found) => found.includes(true))),
    )
    const readOnly = checked.filter((folderPath) => folderPath.readOnly)
    const made = checked.filter(
      (folderPath) =>
        !folderPath.readOnly &&
        folderPath.made &&
        folderPath.startedFrom === undefined,
    )
    const held = checked.filter(
      (folderPath) => !folderPath.readOnly && !folderPath.made,
    )
    const holder = checked[0]?.holderTaskId ?? invocation.task.taskId
    const whose =
      holder === invocation.task.taskId ? "your" : `Task ${holder}'s`
    const whoseAlone =
      holder === invocation.task.taskId ? "yours" : `Task ${holder}'s`
    const computer = yield* computerName
    const toldOf = yield* Effect.forEach(checked, (folderPath) =>
      folderPath.leftBehind === null
        ? Effect.succeed("")
        : folderPath.leftBehind.told.pipe(
            Effect.map(({ claimed }) =>
              claimed.length === 0
                ? ""
                : leftBehindSaid({
                    computer,
                    folder: folderPath.folderName,
                    leftBehind: claimed,
                    broughtIn: folderPath.broughtIn,
                  }),
            ),
          ),
    )
    if (checked.length === 0)
      return {
        summary: `No Folder was checked out in ${placed.placeId}${invocation.task.folderBindings.bindings.some((binding) => binding.kind === "workspace" && binding.status === "active") ? "" : ": this Task has none"}. Its own files are in ${MESSAGE_FILES_DIRECTORY}/ there.`,
        evidenceRefs: [],
        output: { taskId: holder, place: placed.placeId, folders: [] },
      }
    return {
      summary: [
        ...checked.flatMap((folderPath) =>
          folderPath.startedFrom === undefined || !folderPath.made
            ? []
            : [
                `Checked out ${shown(folderPath)} in ${placed.placeId}: ${whose} own branch of ${folderPath.startedFrom}, at its latest. A merge goes back there unless it says {"to": "folder"}, and a pull brings what changed there.`,
              ],
        ),
        made.length === 0
          ? ""
          : `Checked out ${made.map(shown).join(" and ")} in ${placed.placeId}: a working copy of ${whose} own branch of the Space's folder as it is now.`,
        held.length === 0
          ? ""
          : `${held.map(shown).join(" and ")} ${held.length === 1 ? "was" : "were"} already on ${whose} own branch, and ${held.length === 1 ? "it is" : "they are"} checked out in ${placed.placeId} now.`,
        readOnly.length === 0
          ? ""
          : `Checked out ${readOnly.map(shown).join(" and ")} in ${placed.placeId} read-only: the Space's folder as it is now, which nothing there can change and nothing merges; check out again to bring ${readOnly.length === 1 ? "it" : "them"} up to date.`,
        placed.kind === "copied_in"
          ? `${placed.placeId} is not on the disk your working copy is kept on, so it holds a copy of its own, kept in step with yours: ${placed.sent === 0 ? "nothing new was sent there" : `${placed.sent} ${placed.sent === 1 ? "entry was" : "entries were"} sent there`}, file-tool edits there reach your working copy as they are made, and what a command changes there reaches it once the command ends, before anything reads your working copy.`
          : "",
        placed.linkedAt === null
          ? ""
          : `It is also at ${placed.linkedAt} in ${placed.placeId}: the same files, not another copy.`,
        placed.movedAside.length === 0
          ? ""
          : `What was where a Folder now is before this checkout is now at ${placed.movedAside.join(" and ")} in ${placed.placeId}; nothing was deleted.`,
        ...checked.flatMap((folderPath) =>
          leftOutOf(folderPath).length === 0
            ? []
            : [
                `Left out of ${shown(folderPath)}: ${leftOutOf(folderPath).join(", ")}; they are not there, and the Space's folder keeps them as they are. tools.files.task action read, list and search with origin true look at them, and a checkout that names them brings them in.`,
              ],
        ),
        ...checked.flatMap((folderPath) => {
          const stays = staysOf(folderPath)
          return stays.length === 0
            ? []
            : [
                `${stays.join(", ")} of ${shown(folderPath)} ${stays.length === 1 ? "was" : "were"} checked out there already and ${stays.length === 1 ? "stays" : "stay"}: a later checkout never removes any.`,
              ]
        }),
        ...checked.flatMap((folderPath) =>
          folderPath.keptWhole
            ? [
                `${shown(folderPath)} was checked out whole: its kind of folder cannot leave folders out of a working copy, so every folder is in it.`,
              ]
            : [],
        ),
        ...checked.flatMap((folderPath) => {
          const prewarmed =
            placed.kind === "copied_in"
              ? placedAt(folderPath)?.prewarmed
              : folderPath.prewarmed
          return prewarmed === undefined
            ? []
            : [prewarmedSaid(shown(folderPath), prewarmed)]
        }),
        ...locked.map(
          (folderPath) =>
            `${shown(folderPath)} holds a lockfile that names every workspace, the left-out ones too: install with it frozen, such as bun install --frozen-lockfile or npm ci, since an install that rewrites it without them would merge that change.`,
        ),
        ...checked.flatMap((folderPath) =>
          folderPath.broughtIn.length === 0
            ? []
            : [
                `Brought into ${shown(folderPath)}: ${folderPath.broughtIn.join(", ")}, as they were when you checked out; whatever your working copy held there before, such as files a command wrote under a left-out folder, was replaced, since it was never part of your working copy and never merges.`,
              ],
        ),
        ...toldOf,
        ...noCommitterSentences(
          placed.noCommitter.filter(({ folderId }) =>
            checked.some((folderPath) => folderPath.folderId === folderId),
          ),
        ),
        made.length + held.length === 0
          ? ""
          : `Your shell and file tools in ${placed.placeId} work in it from now on; what you change there stays ${whoseAlone} until tools.files.task action merge lands it.`,
      ]
        .filter((line) => line.length > 0)
        .join(" "),
      evidenceRefs: [],
      output: {
        taskId: holder,
        place: placed.placeId,
        ...(placed.linkedAt === null ? {} : { directory: placed.linkedAt }),
        folders: checked.map((folderPath) =>
          checkedOutEntry(
            folderPath,
            pathOf(folderPath),
            leftOutOf(folderPath),
          ),
        ),
      },
    }
  }).pipe(Effect.provide(BunFileSystem.layer), Effect.provide(BunPath.layer))
}

export type TaskFolderPulled = TaskCopyPulled & {
  readonly folderName: string
  readonly primary: boolean
}

export type TaskFilesPull = (input: {
  readonly taskId: string
  readonly folderIds?: ReadonlyArray<string> | undefined
  readonly resolutions: ReadonlyArray<TaskCopyPullResolution>
  readonly line?: TaskCopyPullLine | undefined
}) => Effect.Effect<
  {
    readonly holderTaskId: string
    readonly folders: ReadonlyArray<TaskFolderPulled>
  },
  Error
>

const PULL_PATHS_NAMED = 20
const CLASH_DETAILS_NAMED = 5

function pulledPaths(paths: ReadonlyArray<string>) {
  return paths.length <= PULL_PATHS_NAMED
    ? paths.join(", ")
    : `${paths.slice(0, PULL_PATHS_NAMED).join(", ")} and ${paths.length - PULL_PATHS_NAMED} more`
}

const SIDE_WORDS = {
  added: "added",
  changed: "changed",
  removed: "removed",
} as const

function clashDetail(clash: TaskFolderPulled["clashes"][number]) {
  const shown = (entries: ReadonlyArray<string>, between: string) =>
    `${entries.slice(0, CLASH_DETAILS_NAMED).join(between)}${entries.length > CLASH_DETAILS_NAMED ? ` and ${entries.length - CLASH_DETAILS_NAMED} more` : ""}`
  if (clash.inside !== undefined)
    return `; a folder in the working copy with files of its own, which taking the folder's would remove: ${shown(clash.inside, ", ")}`
  if (clash.rows !== undefined)
    return `; rows changed differently on both sides: ${shown(clash.rows, " | ")}`
  return ""
}

function clashNames(folderPath: TaskFolderPulled, side: string) {
  return `${folderPath.clashes
    .slice(0, PULL_PATHS_NAMED)
    .map(
      (clash) =>
        `${folderPath.folderName}/${clash.path} (${SIDE_WORDS[clash.task]} in the working copy, ${SIDE_WORDS[clash.folder]} ${side}${clashDetail(clash)})`,
    )
    .join(
      ", ",
    )}${folderPath.clashes.length > PULL_PATHS_NAMED ? ` and ${folderPath.clashes.length - PULL_PATHS_NAMED} more` : ""}`
}

function pulledFromLineLines(input: {
  readonly folderPath: TaskFolderPulled
  readonly line: NonNullable<TaskFolderPulled["line"]>
  readonly shown: string
  readonly opening: string
}) {
  const { folderPath, line, shown, opening } = input
  if (folderPath.refused !== null)
    return [`${folderPath.refused} Nothing was pulled into ${shown}.`]
  const named = `the ${line.name} ${line.key}`
  const at = line.revision === null ? "" : ` (at ${line.revision.slice(0, 12)})`
  if (folderPath.current)
    return [
      `${opening} already has everything ${named}${at} changed since it forked from the version the working copy was taken from.`,
    ]
  const unsettled = unsettledLines({
    folderPath,
    both: `both in the working copy and on ${named}`,
    side: `on the ${line.key}`,
    again: `pull again from ${named} with resolve naming every one, taking "task" to keep yours or "folder" for the ${line.key}'s`,
  })
  if (unsettled.length > 0)
    return [
      `Nothing was pulled into ${shown}, which is as it was.`,
      ...unsettled,
    ]
  return [
    folderPath.taken.length === 0 &&
    folderPath.rowsMerged.length + folderPath.linesMerged.length > 0
      ? ""
      : folderPath.taken.length === 0
        ? `Nothing ${named}${at} changed since it forked from the version ${shown} was taken from needed writing into it.`
        : `${opening} now has what ${named}${at} changed since it forked from the version the working copy was taken from: ${pulledPaths(folderPath.taken)}.`,
    folderPath.rowsMerged.length === 0
      ? ""
      : `These changed both in the working copy and on ${named}, in different rows, so the working copy now holds both sides' rows: ${pulledPaths(folderPath.rowsMerged)}.`,
    folderPath.linesMerged.length === 0
      ? ""
      : `These changed both in the working copy and on ${named}, in different lines, so the working copy now holds both sides' lines: ${pulledPaths(folderPath.linesMerged)}.`,
    folderPath.alreadyHeld.length === 0
      ? ""
      : `It already held the ${line.key}'s version of ${pulledPaths(folderPath.alreadyHeld)}.`,
    folderPath.kept.length === 0
      ? ""
      : `It keeps its own version of ${pulledPaths(folderPath.kept.map((kept) => `${folderPath.folderName}/${kept}`))}, as resolve asked.`,
    folderPath.taken.length === 0 &&
    folderPath.rowsMerged.length === 0 &&
    folderPath.linesMerged.length === 0
      ? ""
      : `The working copy stays based on the version it was taken from, so merging it into the folder carries what it took from ${named} too.`,
  ].filter((text) => text.length > 0)
}

function unsettledLines(input: {
  readonly folderPath: TaskFolderPulled
  readonly both: string
  readonly side: string
  readonly again: string
}) {
  const { folderPath } = input
  return [
    folderPath.clashes.length === 0
      ? ""
      : `These changed ${input.both}: ${clashNames(folderPath, input.side)}. To settle them, ${input.again}.`,
    folderPath.blocked.length === 0
      ? ""
      : `A link or a file in the working copy stands where the folder of these would be: ${pulledPaths(folderPath.blocked)}. Move it away, or pull again with resolve taking "task" for each to go without them.`,
    folderPath.unreadable.length === 0
      ? ""
      : `These could not be read in the working copy: ${folderPath.unreadable
          .slice(0, PULL_PATHS_NAMED)
          .map((unread) => `${unread.path} (${unread.reason})`)
          .join(
            ", ",
          )}${folderPath.unreadable.length > PULL_PATHS_NAMED ? ` and ${folderPath.unreadable.length - PULL_PATHS_NAMED} more` : ""}. Make them readable or remove them, then pull again.`,
  ].filter((line) => line.length > 0)
}

function fetchedSaid(fetched: TaskFolderPulled["fetched"]) {
  return fetched === null
    ? ""
    : `The folder's latest commit is in the working copy as ${fetched.named} (${fetched.revision.slice(0, 12)}).`
}

function ownCommitsLines(folderPath: TaskFolderPulled, shown: string) {
  const changed = folderPath.changedThere
  return [
    `Nothing was written into ${shown}: it has commits of its own that do not sit on the folder's latest commit, so the pull stopped after the fetch.`,
    folderPath.fetched === null
      ? `The folder's latest commit could not be brought into the working copy under a name: ${folderPath.keptBecause ?? ""}`.trim()
      : `${fetchedSaid(folderPath.fetched)} Rebase or merge your commits onto ${folderPath.fetched.named} with the tool you made them with. You need not pull again: your next merge sees that they sit on it.`,
    changed === null || changed.length === 0
      ? ""
      : `Changed there since the working copy's base: ${pulledPaths(changed)}.`,
  ].filter((line) => line.length > 0)
}

function pulledLines(folderPath: TaskFolderPulled, whose: string) {
  const shown = `${whose} working copy of ${folderPath.folderName}/`
  const opening = `${shown.charAt(0).toUpperCase()}${shown.slice(1)}`
  if (folderPath.failed !== null)
    return [`The pull into ${shown} failed: ${folderPath.failed}`]
  const arrived =
    folderPath.arrivedFrom === undefined
      ? []
      : [
          `${opening} now has what ${folderPath.arrivedFrom.map((taskId) => `Task ${taskId}`).join(" and ")} merged into your branch; it is part of your own unmerged changes now.`,
        ]
  return [...arrived, ...pulledFromFolderLines(folderPath, shown, opening)]
}

function pulledFromFolderLines(
  folderPath: TaskFolderPulled,
  shown: string,
  opening: string,
) {
  const from = folderPath.source ?? "the Space's folder"
  const there =
    folderPath.source === undefined
      ? "in the folder"
      : `on ${folderPath.source}`
  if (folderPath.line !== null)
    return pulledFromLineLines({
      folderPath,
      line: folderPath.line,
      shown,
      opening,
    })
  if (folderPath.refused !== null)
    return [`${folderPath.refused} Nothing was pulled into ${shown}.`]
  if (folderPath.current)
    return [
      `${opening} is already current: ${from} is still at the version it was checked out or last pulled at.`,
    ]
  if (folderPath.based === "own_commits")
    return ownCommitsLines(folderPath, shown)
  if (folderPath.based === "commits_sit_on_it")
    return [
      `${opening} already has the folder's latest commit under its own commits, so nothing was written and it is now based on that commit.`,
    ]
  const unsettled = unsettledLines({
    folderPath,
    both: "both in the working copy and in the folder",
    side: "in the folder",
    again:
      'read the folder\'s with tools.files.task action read and origin true, then pull again with resolve naming every one, taking "task" to keep yours or "folder" for the folder\'s',
  })
  if (unsettled.length > 0)
    return [
      `Nothing was pulled into ${shown}, which is as it was.`,
      ...unsettled,
      fetchedSaid(folderPath.fetched),
    ].filter((line) => line.length > 0)
  return [
    folderPath.taken.length === 0 &&
    folderPath.rowsMerged.length + folderPath.linesMerged.length > 0
      ? ""
      : folderPath.taken.length === 0
        ? `Nothing ${from} changed since ${shown} was taken needed writing into it.`
        : `${opening} now has what ${from} changed since it was taken: ${pulledPaths(folderPath.taken)}.`,
    folderPath.rowsMerged.length === 0
      ? ""
      : `These changed both in the working copy and ${there}, in different rows, so the working copy now holds both sides' rows: ${pulledPaths(folderPath.rowsMerged)}.`,
    folderPath.linesMerged.length === 0
      ? ""
      : `These changed both in the working copy and ${there}, in different lines, so the working copy now holds both sides' lines: ${pulledPaths(folderPath.linesMerged)}.`,
    folderPath.alreadyHeld.length === 0
      ? ""
      : `It already held the same version of ${pulledPaths(folderPath.alreadyHeld)}.`,
    folderPath.kept.length === 0
      ? ""
      : `It keeps its own version of ${pulledPaths(folderPath.kept.map((kept) => `${folderPath.folderName}/${kept}`))}, as resolve asked.`,
    folderPath.clashes.length === 0
      ? ""
      : `These changed both in the working copy and ${there}, so the working copy keeps its own version and nothing from there was written over it: ${clashNames(folderPath, there)}. ${folderPath.source === undefined ? "Read the folder's with tools.files.task action read and origin true, then pull again" : "Pull again"} with resolve, taking "task" or "folder" for each.`,
    folderPath.blocked.length === 0
      ? ""
      : `These were not written because a link or a file in the working copy stands where their folder would be: ${pulledPaths(folderPath.blocked)}.`,
    folderPath.based === "moved"
      ? `The working copy is now based on ${folderPath.source === undefined ? "the folder's current version" : `${from} as it is now`}, so a merge lands only its own changes.`
      : `${folderPath.keptBecause ?? ""} A merge still compares with the version the working copy was taken from; what was pulled is in the folder too, so it merges without a clash.`.trim(),
  ].filter((line) => line.length > 0)
}

type PulledOutput = Pick<
  TaskFolderPulled,
  | "current"
  | "from"
  | "to"
  | "taken"
  | "rowsMerged"
  | "linesMerged"
  | "alreadyHeld"
  | "kept"
  | "clashes"
  | "blocked"
  | "unreadable"
  | "based"
> & {
  readonly folder: string
  fetched?: NonNullable<TaskFolderPulled["fetched"]>
  failed?: string
  line?: NonNullable<TaskFolderPulled["line"]>
  refused?: TaskFolderPulled["refused"]
}

function pulledOutput(folderPath: TaskFolderPulled) {
  const output: PulledOutput = {
    folder: `${folderPath.folderName}/`,
    current: folderPath.current,
    from: folderPath.from,
    to: folderPath.to,
    taken: folderPath.taken,
    rowsMerged: folderPath.rowsMerged,
    linesMerged: folderPath.linesMerged,
    alreadyHeld: folderPath.alreadyHeld,
    kept: folderPath.kept,
    clashes: folderPath.clashes,
    blocked: folderPath.blocked,
    unreadable: folderPath.unreadable,
    based: folderPath.based,
  }
  if (folderPath.fetched !== null) output.fetched = folderPath.fetched
  if (folderPath.failed !== null) output.failed = folderPath.failed
  if (folderPath.line !== null) {
    output.line = folderPath.line
    output.refused = folderPath.refused
  }
  return output
}

export function pullTaskFiles(
  pull: TaskFilesPull,
  invocation: TaskPublishedToolInvocationInput,
  resolutions: ReadonlyArray<TaskCopyPullResolution>,
  line: TaskCopyPullLine | undefined,
  folderIds?: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const settled = folderResolutionsOf(
      resolutions,
      taskFolderNamesOf(invocation.task.folderBindings).map(
        (folder) => folder.folderName,
      ),
    )
    if (typeof settled === "string") return yield* refused(settled)
    const pulled = yield* pull({
      taskId: invocation.task.taskId,
      folderIds,
      resolutions: settled,
      line,
    })
    const holder = pulled.holderTaskId
    const whose =
      holder === invocation.task.taskId ? "your" : `Task ${holder}'s`
    const readOnly = invocation.task.folderBindings.bindings.flatMap(
      (binding) =>
        binding.kind === "workspace" &&
        binding.status === "active" &&
        binding.access === "read_only"
          ? [`${binding.folderName}/`]
          : [],
    )
    const readOnlyLine =
      readOnly.length === 0
        ? []
        : [
            `${readOnly.join(" and ")} ${readOnly.length === 1 ? "is" : "are"} read-only and pulls nothing: check out again to refresh ${readOnly.length === 1 ? "it" : "them"}.`,
          ]
    if (pulled.folders.length === 0)
      return {
        summary: [
          `${holder === invocation.task.taskId ? "You have" : `Task ${holder}, whose files you work in, has`} no working copy to pull into: tools.files.task action read, list and search already show the Space's folder as it is now with your changes, and checkout makes a working copy of your branch.`,
          ...readOnlyLine,
        ].join(" "),
        evidenceRefs: [],
        output: { taskId: holder, folders: [] },
      }
    if (
      pulled.folders.every(
        (folderPath) =>
          folderPath.refused !== null || folderPath.failed !== null,
      )
    )
      return yield* Effect.fail(
        new Error(
          pulled.folders
            .flatMap((folderPath) => pulledLines(folderPath, whose))
            .join(" "),
        ),
      )
    const computer = yield* computerName
    const toldOf = yield* Effect.forEach(pulled.folders, (folderPath) =>
      folderPath.leftBehind === null
        ? Effect.succeed("")
        : folderPath.leftBehind.told.pipe(
            Effect.map(({ claimed }) =>
              claimed.length === 0
                ? ""
                : leftBehindSaid({
                    computer,
                    folder: folderPath.folder,
                    leftBehind: claimed,
                  }),
            ),
          ),
    )
    return {
      summary: [
        ...pulled.folders.flatMap((folderPath, index) => [
          ...pulledLines(folderPath, whose),
          ...(toldOf[index] === "" ? [] : [toldOf[index]]),
        ]),
        ...readOnlyLine,
      ].join(" "),
      evidenceRefs: [],
      output: {
        taskId: holder,
        folders: pulled.folders.map(pulledOutput),
      },
    }
  })
}

export type TaskFilesEditor = {
  readonly heldAside: string
  readonly taskFolderOf: (holderTaskId: string) => Effect.Effect<string, Error>
  readonly originNow: TaskFilesReader["originFolder"]
  readonly hold: (held: {
    readonly taskId: string
    readonly readerTaskId: string
    readonly folderId: string
    readonly origin: FolderOrigin
    readonly changes: ReadonlyArray<HeldChange>
  }) => Effect.Effect<void, Error>
  readonly store: (input: {
    readonly holderTaskId: string
    readonly folderId: string
    readonly path: string
    readonly content: Uint8Array | null
    readonly mode: number
  }) => Effect.Effect<void, Error>
  readonly placesHolding: (
    holderTaskId: string,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly mayEdit: (input: {
    readonly attemptId: string
    readonly folderId: string
  }) => Effect.Effect<string | null, Error>
}

type EditAction = "write" | "edit" | "remove"

function megabytes(bytes: number) {
  return `${bytes / 1_048_576} MiB`
}

function editTarget(view: FilesView, at: Located, action: EditAction) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (at.relative === "")
      return yield* refused(
        `${at.shown} is the whole folder; tools.files.task ${action} changes one file${action === "remove" ? " or folder in it" : ""}.`,
      )
    const parts = at.relative.split("/")
    yield* insideSkipped(at, "change")
    if (parts.some(isStagingFileName))
      return yield* refused(
        `${at.shown} has the name Outer gives a file while it is being written, so tools.files.task does not ${action} it; choose another name.`,
      )
    let folderPath = at.root.root
    for (const [index, part] of parts.entries()) {
      const names = yield* fileSystem
        .readDirectory(folderPath)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      if (names.includes(part)) {
        folderPath = path.join(folderPath, part)
        const real = yield* fileSystem.realPath(folderPath).pipe(Effect.option)
        if (Option.isSome(real) && !insideFolder(at.root.real, real.value))
          break
        continue
      }
      const folded = part.normalize("NFC").toLowerCase()
      const held = names.find(
        (name) => name.normalize("NFC").toLowerCase() === folded,
      )
      if (held !== undefined)
        return yield* refused(
          `${at.shown} differs only in letter case or Unicode form from ${shownJoin(...at.shown.split("/").slice(0, at.shown.split("/").length - parts.length), ...parts.slice(0, index), held)}, which is already there, so nothing was changed; give that exact name.`,
        )
      break
    }
    const absolute = path.join(at.root.root, at.relative)
    for (let depth = parts.length - 1; depth >= 0; depth--) {
      const ancestor = path.join(at.root.root, ...parts.slice(0, depth))
      const real = yield* fileSystem.realPath(ancestor).pipe(Effect.option)
      if (Option.isNone(real)) continue
      if (!insideFolder(at.root.real, real.value))
        return yield* refused(
          `${at.shown} leads outside this Task's files through a symbolic link, so nothing was changed.`,
        )
      const into = skippedFolderIn(
        real.value === at.root.real
          ? ""
          : real.value.slice(at.root.real.length + 1),
      )
      if (into !== undefined)
        return yield* refused(
          `${at.shown} leads into ${into} through a symbolic link, so nothing was changed.`,
        )
      const info = yield* fileSystem.stat(real.value).pipe(Effect.option)
      if (Option.isSome(info) && info.value.type !== "Directory")
        return yield* refused(
          `${shownJoin(...at.shown.split("/").slice(0, at.shown.split("/").length - (parts.length - depth)))} is a file, so ${at.shown} cannot be in it; nothing was changed.`,
        )
      break
    }
    const link = yield* fileSystem.readLink(absolute).pipe(Effect.option)
    if (Option.isSome(link) && action !== "remove")
      return yield* refused(
        `${at.shown} is a symbolic link, so tools.files.task does not ${action} through it; nothing was changed.`,
      )
    const info = Option.isSome(link)
      ? Option.none<FileSystem.File.Info>()
      : yield* fileSystem.stat(absolute).pipe(Effect.option)
    return { absolute, link: Option.isSome(link), info }
  })
}

function replacedText(shown: string, bytes: Uint8Array, args: TaskFilesInput) {
  return Effect.gen(function* () {
    if (args.old === undefined || args.new === undefined)
      return yield* refused(
        "tools.files.task action edit takes old, the exact text to replace, and new, the text to put in its place.",
      )
    if (bytes.subarray(0, 8192).includes(0))
      return yield* refused(
        `${shown} is a binary file; tools.files.task action edit changes text, so nothing was changed.`,
      )
    const text = yield* Effect.try({
      try: () =>
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          bytes,
        ),
      catch: () =>
        new Error(
          `${shown} is not UTF-8 text, so tools.files.task action edit would damage it and nothing was changed; check out and change it with a tool that keeps its encoding.`,
        ),
    })
    const pieces = text.split(args.old)
    const matches = pieces.length - 1
    if (matches === 0)
      return yield* refused(
        `old does not appear in ${shown}, so nothing was changed; read it with tools.files.task action read and give its exact text, whitespace included.`,
      )
    if (matches > 1 && args.all !== true)
      return yield* refused(
        `old appears ${matches} times in ${shown}, so nothing was changed; give more of the text around the one to replace, or all true to replace every one.`,
      )
    const changed =
      args.all === true
        ? pieces.join(args.new)
        : `${pieces[0] ?? ""}${args.new}${pieces.slice(1).join(args.old)}`
    return { text: changed, replaced: args.all === true ? matches : 1 }
  })
}

function editedText(input: {
  readonly view: FilesView
  readonly at: Located
  readonly absolute: string
  readonly info: Option.Option<FileSystem.File.Info>
  readonly args: TaskFilesInput
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const shown = input.at.shown
    const absent = `${shown} does not exist in ${input.at.root.source === "copy" ? "your working copy" : "your files"}; make it with tools.files.task action write.`
    if (Option.isNone(input.info)) return yield* refused(absent)
    if (input.info.value.type === "Directory")
      return yield* refused(`${shown} is a folder; edit changes a file.`)
    if (Number(input.info.value.size) > TASK_FILES_WRITE_BYTES_MAX)
      return yield* refused(
        `${shown} is ${input.info.value.size} bytes, more than the ${megabytes(TASK_FILES_WRITE_BYTES_MAX)} tools.files.task action edit changes; check out and change it in a place.`,
      )
    const real = yield* contained(input.view, input.absolute, shown)
    if (Option.isNone(real)) return yield* refused(absent)
    const bytes = yield* fileSystem
      .readFile(real.value)
      .pipe(Effect.mapError((cause) => new Error(cause.message)))
    const after = yield* contained(input.view, input.absolute, shown)
    if (Option.isNone(after) || after.value !== real.value)
      return yield* refused(
        `${shown} changed while it was read, so nothing was changed; edit it again.`,
      )
    return yield* replacedText(shown, bytes, input.args)
  })
}

function newContentOf(input: {
  readonly at: Located
  readonly args: TaskFilesInput
  readonly edited: string | undefined
}) {
  const content = new TextEncoder().encode(
    input.edited ?? input.args.text ?? "",
  )
  return content.byteLength > TASK_FILES_WRITE_BYTES_MAX
    ? refused(
        `The new ${input.at.shown} would be ${content.byteLength} bytes, more than the ${megabytes(TASK_FILES_WRITE_BYTES_MAX)} tools.files.task ${input.args.action} writes; check out and make it in a place.`,
      )
    : Effect.succeed(content)
}

function heldTarget(
  view: FilesView,
  folder: FilesRoot,
  at: Located,
  action: EditAction,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { relative, shown } = at
    if (relative === "")
      return yield* refused(
        `${shown} is the whole folder; tools.files.task ${action} changes one file${action === "remove" ? " or folder in it" : ""}.`,
      )
    yield* insideSkipped(at, "change")
    const never = commitPathRefusal(relative, "anywhere")
    if (never !== undefined)
      return yield* refused(`${never} Nothing was changed.`)
    const parts = relative.split("/")
    if (parts.some(isStagingFileName))
      return yield* refused(
        `${shown} has the name Outer gives a file while it is being written, so tools.files.task does not ${action} it; choose another name.`,
      )
    const base = folder.rest ?? folder
    const layer = layerOf(folder)
    const shownTo = (depth: number) =>
      shownJoin(folder.folderName, ...parts.slice(0, depth))
    for (let depth = 0; depth < parts.length; depth++) {
      const above = parts.slice(0, depth).join("/")
      const part = parts[depth] ?? ""
      const here = shownJoin(above, part)
      const names = yield* fileSystem
        .readDirectory(path.join(base.root, above))
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      const there = [
        ...names.filter(
          (name) =>
            layerStateAt(layer?.changed ?? null, shownJoin(above, name))
              .kind !== "gone",
        ),
        ...heldNamesIn(layer?.changed ?? null, above),
      ]
      const twin = there.find(
        (name) =>
          name !== part &&
          name.normalize("NFC").toLowerCase() ===
            part.normalize("NFC").toLowerCase(),
      )
      if (twin !== undefined && !there.includes(part))
        return yield* refused(
          `${shown} differs only in letter case or Unicode form from ${shownJoin(shownTo(depth), twin)}, which is already there, so nothing was changed; give that exact name.`,
        )
      const last = depth === parts.length - 1
      const state = layerStateAt(layer?.changed ?? null, here)
      if (last) continue
      if (state.kind === "file")
        return yield* refused(
          `${shownTo(depth + 1)} is a file, so ${shown} cannot be in it; nothing was changed.`,
        )
      if (state.kind !== "beneath") continue
      const absolute = path.join(base.root, here)
      if (
        Option.isSome(yield* fileSystem.readLink(absolute).pipe(Effect.option))
      )
        return yield* refused(
          `${shown} leads through ${shownTo(depth + 1)}, a symbolic link, which a change without a checkout does not follow; nothing was changed.`,
        )
      const info = yield* fileSystem.stat(absolute).pipe(Effect.option)
      if (Option.isSome(info) && info.value.type !== "Directory")
        return yield* refused(
          `${shownTo(depth + 1)} is a file, so ${shown} cannot be in it; nothing was changed.`,
        )
      if (
        Option.isSome(info) &&
        (yield* fileSystem
          .exists(path.join(absolute, ".git"))
          .pipe(Effect.orElseSucceed(() => false)))
      )
        return yield* refused(
          `${shown} is inside ${shownTo(depth + 1)}, a repository of its own, so tools.files.task does not ${action} it; nothing was changed.`,
        )
    }
    const modules = yield* fileSystem
      .readFileString(path.join(base.root, ".gitmodules"))
      .pipe(Effect.orElseSucceed(() => ""))
    const module = modules
      .split("\n")
      .flatMap((line) => /^\s*path\s*=\s*(.+?)\s*$/u.exec(line)?.[1] ?? [])
      .find((folderPath) => insideFolder(folderPath, relative))
    if (module !== undefined)
      return yield* refused(
        `${shown} is inside ${shownJoin(folder.folderName, module)}, a repository of its own, so tools.files.task does not ${action} it; nothing was changed.`,
      )
    const state = layerStateAt(layer?.changed ?? null, relative)
    const absolute = path.join(at.root.root, relative)
    const link =
      state.kind === "beneath" &&
      Option.isSome(yield* fileSystem.readLink(absolute).pipe(Effect.option))
    if (link && action !== "remove")
      return yield* refused(
        `${shown} is a symbolic link, so tools.files.task does not ${action} through it; nothing was changed.`,
      )
    const info =
      link || state.kind === "gone" || state.kind === "folder"
        ? Option.none<FileSystem.File.Info>()
        : yield* fileSystem.stat(absolute).pipe(Effect.option)
    const kind: "absent" | "file" | "folder" | "link" =
      state.kind === "folder"
        ? "folder"
        : link
          ? "link"
          : Option.isNone(info)
            ? "absent"
            : info.value.type === "Directory"
              ? "folder"
              : "file"
    if (yield* leftOutByIgnores(folder, relative, kind === "folder"))
      return yield* refused(
        `The folder ignores ${shown}, so a change to it without a checkout could never be merged and no command would see it; check ${folder.folderName}/ out and change it there. Nothing was changed.`,
      )
    return { absolute, kind, info, held: state.kind === "file" }
  })
}

function heldChanges(input: {
  readonly view: FilesView
  readonly folder: FilesRoot
  readonly at: Located
  readonly args: TaskFilesInput & { readonly action: EditAction }
}) {
  return Effect.gen(function* () {
    const { args, at, folder, view } = input
    const target = yield* heldTarget(view, folder, at, args.action)
    const none = { replaced: null, folder: false }
    const modeOf = (info: Option.Option<FileSystem.File.Info>) =>
      Option.isSome(info) && (info.value.mode & 0o111) !== 0 ? 0o755 : 0o644
    if (args.action === "remove") {
      if (target.kind === "absent")
        return yield* refused(
          `${at.shown} does not exist in your files, so nothing was removed.`,
        )
      const removal = (path: string): HeldChange => ({
        path,
        content: null,
        mode: 0,
        from: "reads",
      })
      if (target.kind !== "folder")
        return {
          ...none,
          existed: true,
          changes: [removal(at.relative)],
          bytes: null,
        }
      const walked = yield* layeredWalk({
        root: folder,
        start: at.relative,
        recursive: true,
        most: LIST_WALK_MAX,
      })
      if (walked.stopped)
        return yield* refused(
          `${at.shown} holds more than ${LIST_WALK_MAX} entries, so tools.files.task action remove does not take it away without a checkout; check it out and remove it there. Nothing was changed.`,
        )
      return {
        replaced: null,
        folder: true,
        existed: true,
        changes: [
          ...walked.found.map((entry) => removal(entry.relative)),
          removal(at.relative),
        ],
        bytes: null,
      }
    }
    if (args.action === "write" && args.text === undefined)
      return yield* refused(
        "tools.files.task action write takes text, the file's whole new text.",
      )
    if (target.kind === "folder")
      return yield* refused(
        args.action === "write"
          ? `${at.shown} is a folder; write makes or replaces a file.`
          : `${at.shown} is a folder; edit changes a file.`,
      )
    const edited =
      args.action === "edit"
        ? yield* editedText({
            view,
            at,
            absolute: target.absolute,
            info: target.info,
            args,
          })
        : undefined
    const content = yield* newContentOf({ at, args, edited: edited?.text })
    const layer = layerOf(folder)
    const change: HeldChange = {
      path: at.relative,
      content,
      mode: target.held
        ? (layer?.changed.get(at.relative)?.mode ?? 0o644)
        : modeOf(target.info),
      from: args.action === "write" ? "reads" : target.held ? "held" : "origin",
    }
    return {
      replaced: edited?.replaced ?? null,
      folder: false,
      existed: target.kind === "file",
      changes: [change],
      bytes: content.byteLength,
    }
  })
}

export function editTaskFiles(
  reader: TaskFilesReader,
  editor: TaskFilesEditor,
  invocation: TaskPublishedToolInvocationInput,
  args: TaskFilesInput & { readonly action: EditAction },
) {
  return Effect.gen(function* () {
    const action = args.action
    const attemptId = invocation.caller.attemptId
    if (attemptId === undefined)
      return yield* refused(
        `tools.files.task ${action} runs only from a Task's own turn, and this call came from none.`,
      )
    if (args.path === undefined)
      return yield* refused(
        `tools.files.task ${action} takes path, the file${action === "remove" ? " or folder" : ""} to ${action === "write" ? "write" : action === "edit" ? "change" : "remove"}.`,
      )
    if (invocation.task.place?.readOnly === true)
      return yield* refused(
        `This Task runs read-only, so tools.files.task ${action} changes nothing.`,
      )
    const targetPath = args.path
    const view = yield* filesView(reader, invocation, { path: targetPath })
    const inactiveTarget = view.folderBindings.bindings.find(
      (candidate) =>
        candidate.kind === "workspace" &&
        candidate.status === "revoked" &&
        relativeUnder(candidate.folderName, targetPath) !== undefined,
    )
    if (inactiveTarget !== undefined && inactiveTarget.kind === "workspace")
      return yield* refused(
        `${inactiveTarget.folderName} is no longer one of this Task's folders (it was ${inactiveTarget.status}), so nothing was changed.`,
      )
    const at = yield* located(view, targetPath)
    const binding = view.folderBindings.bindings.find(
      (candidate) =>
        candidate.kind === "workspace" &&
        candidate.folderId === at.root.folderId,
    )
    if (
      invocation.task.place?.readOnly === true ||
      binding?.kind !== "workspace" ||
      binding.access !== "read_write"
    )
      return yield* refused(
        `${at.shown} is in ${at.root.folderName}, which this Task may only read, so nothing was changed.`,
      )
    if (binding.status !== "active")
      return yield* refused(
        `${at.root.folderName} is no longer one of this Task's folders (it was ${binding.status}), so nothing was changed.`,
      )
    const notGranted = yield* editor.mayEdit({
      attemptId,
      folderId: binding.folderId,
    })
    if (notGranted !== null)
      return yield* refused(`${notGranted} Nothing was changed.`)
    const folder = at.folder ?? at.root
    const whose = (kept: string) =>
      view.holder === invocation.task.taskId
        ? `your own ${kept}`
        : `Task ${view.holder}'s ${kept}, which you work in`
    if (!inCopy(folder, at.relative)) {
      const origin = yield* editor.originNow(binding.folderId)
      const held = yield* heldChanges({ view, folder, at, args })
      yield* editor.hold({
        taskId: view.holder,
        readerTaskId: invocation.task.taskId,
        folderId: binding.folderId,
        origin,
        changes: held.changes,
      })
      const branch = whose(`branch of ${binding.folderName}/`)
      return {
        summary: [
          action === "write"
            ? `${held.existed ? "Replaced" : "Made"} ${at.shown} on ${branch}: ${held.bytes ?? 0} bytes.`
            : action === "edit"
              ? `Replaced ${held.replaced ?? 0} ${held.replaced === 1 ? "match" : "matches"} of old in ${at.shown} on ${branch}.`
              : `Removed ${at.shown}${held.folder ? " and everything in it" : ""} from ${branch}.`,
          `No file was copied: tools.files.task and tools.tasks.sendMessage see the change, commands only once ${binding.folderName}/ is checked out.`,
          "It stays yours until tools.files.task action merge lands it.",
        ].join(" "),
        evidenceRefs: [],
        output: {
          taskId: view.holder,
          path: at.shown,
          action,
          branch: { taskId: view.holder, folder: binding.folderName },
          checkedOut: false,
          bytes: held.bytes,
          replaced: held.replaced,
        },
      }
    }
    if (
      (yield* checkedCopyRoot({
        heldAside: editor.heldAside,
        copyRoot: at.root.root,
        taskFolder: yield* editor.taskFolderOf(view.holder),
      })) === null
    )
      return yield* refused(
        `Your working copy of ${at.root.folderName} is not where Outer made it, at ${at.root.root}: it or a folder on the way to it was replaced by a symbolic link, so tools.files.task ${action} changed nothing. Put the folder back where it was; Outer does not write through such a link.`,
      )
    const target = yield* editTarget(view, at, action)
    const exists = target.link || Option.isSome(target.info)
    if (action === "write" && args.text === undefined)
      return yield* refused(
        "tools.files.task action write takes text, the file's whole new text.",
      )
    if (
      action === "write" &&
      Option.isSome(target.info) &&
      target.info.value.type === "Directory"
    )
      return yield* refused(
        `${at.shown} is a folder; write makes or replaces a file.`,
      )
    if (action === "remove" && !exists)
      return yield* refused(
        `${at.shown} does not exist in your working copy, so nothing was removed.`,
      )
    const edited =
      action === "edit"
        ? yield* editedText({
            view,
            at,
            absolute: target.absolute,
            info: target.info,
            args,
          })
        : undefined
    const content =
      action === "remove"
        ? null
        : yield* newContentOf({ at, args, edited: edited?.text })
    const mode =
      Option.isSome(target.info) && target.info.value.type === "File"
        ? target.info.value.mode & 0o777
        : 0o644
    const holding = yield* editor.placesHolding(view.holder)
    yield* editor.store({
      holderTaskId: view.holder,
      folderId: at.root.folderId,
      path: at.relative,
      content,
      mode,
    })
    const folderPath =
      action === "remove" &&
      Option.isSome(target.info) &&
      target.info.value.type === "Directory"
    const done =
      action === "write"
        ? `${exists ? "Replaced" : "Made"} ${at.shown} in ${whose(`working copy of ${at.root.folderName}/`)} (${view.holder === invocation.task.taskId ? "your own branch of it" : `Task ${view.holder}'s branch of it`}): ${content?.byteLength ?? 0} bytes.`
        : action === "edit"
          ? `Replaced ${edited?.replaced ?? 0} ${edited?.replaced === 1 ? "match" : "matches"} of old in ${at.shown} in ${whose(`working copy of ${at.root.folderName}/`)} (${view.holder === invocation.task.taskId ? "your own branch of it" : `Task ${view.holder}'s branch of it`}).`
          : `Removed ${at.shown}${folderPath ? " and everything in it" : ""} from ${whose(`working copy of ${at.root.folderName}/`)} (${view.holder === invocation.task.taskId ? "your own branch of it" : `Task ${view.holder}'s branch of it`}).`
    const places = [...new Set(holding)]
    return {
      summary: [
        done,
        places.length === 0
          ? ""
          : `${places.join(" and ")} ${places.length === 1 ? "holds" : "hold"} a checkout of your files and ${places.length === 1 ? "gets" : "get"} this change before ${places.length === 1 ? "its" : "their"} next call; a change ${places.length === 1 ? "it" : "one"} made there to the same file since ${places.length === 1 ? "its" : "their"} last sync stays there and is named then.`,
        "It stays yours until tools.files.task action merge lands it.",
      ]
        .filter((line) => line.length > 0)
        .join(" "),
      evidenceRefs: [],
      output: {
        taskId: view.holder,
        path: at.shown,
        action,
        branch: { taskId: view.holder, folder: at.root.folderName },
        checkedOut: true,
        bytes: content?.byteLength ?? null,
        replaced: edited?.replaced ?? null,
      },
    }
  }).pipe(Effect.provide(BunFileSystem.layer), Effect.provide(BunPath.layer))
}
