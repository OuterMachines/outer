import type { Stats } from "node:fs"
import { lstat, readdir } from "node:fs/promises"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type {
  ComputerStoragePart,
  ComputerStorageSection,
  ComputerStorageSectionId,
} from "@outer/gate/contracts/computer-setup"
import { hostProcessFingerprint } from "@outer/services/host-process"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { isNull } from "drizzle-orm"
import { Config, Effect, Option } from "effect"
import { Path } from "effect/Path"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  INSTANCE_TASK_FOLDERS,
  TASK_OWN_FILES_ROOTS,
  TASK_PRIVATE_FOLDERS,
  taskFolderName,
} from "#outer/folders/copy-on-edit/task-folder"
import {
  folderUses,
  taskFolderAdoptions,
} from "#outer/folders/copy-on-edit/schema"
import { spaceFoldersRoot } from "#outer/folders/current-tree-files"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import { taskCachesRoot } from "#outer/execution-host/task-caches"
import { PROVIDER_STORAGE_FOLDER } from "#outer/task/providers/storage"
import { TaskQueryService } from "#outer/task/queries/service"

const LSTAT_BATCH = 256
const LISTED_TASKS = 8
const LISTED_SPACES = 8
const BLOCK_BYTES = 512

type Bucket =
  | { readonly kind: "task"; readonly taskId: string }
  | { readonly kind: "space"; readonly spaceId: string }
  | {
      readonly kind: "part"
      readonly section: ComputerStorageSectionId
      readonly label: string
    }

type Claim = { readonly path: string; readonly bucket: Bucket }

type Walk = {
  readonly claimed: ReadonlySet<string>
  readonly linked: Set<string>
}

const RUNTIME_PACKS = "VM images and runtime packs"
const OUTER_PROGRAM = "The Outer program"
const PLUGINS = "Plugins"
const AGENT_SETTINGS = "Agents' sign-ins and settings"
const HISTORY = "Conversations and history"
const SHARED_SPACE_FILES = "Files shared across Spaces"
const SHARED_TASK_FILES = "Shared by a Space's Tasks"
const TASK_DOWNLOADS = "Downloads shared by a Space's Tasks"
const LOGS = "Logs"
const TELEMETRY = "Diagnostics"
const EVERYTHING_ELSE = "Everything else"

const part = (section: ComputerStorageSectionId, label: string): Bucket => ({
  kind: "part",
  section,
  label,
})

const bucketKey = (bucket: Bucket) =>
  bucket.kind === "task"
    ? `task:${bucket.taskId}`
    : bucket.kind === "space"
      ? `space:${bucket.spaceId}`
      : `${bucket.section}:${bucket.label}`

const allocated = (info: Stats) =>
  Number.isFinite(info.blocks) && info.blocks >= 0
    ? info.blocks * BLOCK_BYTES
    : info.size

const lstatOrNull = (at: string) =>
  Effect.tryPromise(() => lstat(at)).pipe(Effect.orElseSucceed(() => null))

const lstatAll = (paths: ReadonlyArray<string>) =>
  Effect.tryPromise(() =>
    Promise.all(paths.map((at) => lstat(at).catch(() => null))),
  ).pipe(Effect.orElseSucceed(() => paths.map(() => null)))

const namesIn = (at: string) =>
  Effect.tryPromise(() => readdir(at)).pipe(
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  )

const fileBytes = (info: Stats, walk: Walk) => {
  if (info.nlink > 1) {
    const key = `${info.dev}:${info.ino}`
    if (walk.linked.has(key)) return 0
    walk.linked.add(key)
  }
  return allocated(info)
}

function treeBytes(
  path: Path,
  at: string,
  info: Stats,
  walk: Walk,
): Effect.Effect<number> {
  return Effect.gen(function* () {
    if (!info.isDirectory()) return fileBytes(info, walk)
    let total = allocated(info)
    const names = (yield* namesIn(at))
      .map((name) => path.join(at, name))
      .filter((child) => !walk.claimed.has(child))
    for (let start = 0; start < names.length; start += LSTAT_BATCH) {
      const batch = names.slice(start, start + LSTAT_BATCH)
      const infos = yield* lstatAll(batch)
      for (const [index, child] of infos.entries()) {
        const childPath = batch[index]
        if (child === null || childPath === undefined) continue
        if (!child.isDirectory()) total += fileBytes(child, walk)
        else if (child.dev === info.dev)
          total += yield* Effect.suspend(() =>
            treeBytes(path, childPath, child, walk),
          )
      }
    }
    return total
  })
}

const claimBytes = (path: Path, at: string, walk: Walk) =>
  Effect.gen(function* () {
    const info = yield* lstatOrNull(at)
    return info === null ? 0 : yield* treeBytes(path, at, info, walk)
  })

type TaskRow = {
  readonly taskId: string
  readonly spaceId: string
  readonly rootId: string
  readonly title: string | null
}

const ownerFingerprints = (tasks: ReadonlyArray<TaskRow>) =>
  Effect.gen(function* () {
    const queries = yield* Effect.serviceOption(TaskQueryService)
    const segments = new Map<string, string>()
    if (Option.isNone(queries)) return segments
    const owners = new Map<string, OwnerPrincipalRef | null>()
    for (const task of tasks) {
      if (owners.has(task.rootId)) continue
      const binding = yield* queries.value
        .getTaskOwnerBinding(task.taskId)
        .pipe(Effect.orElseSucceed(() => null))
      owners.set(task.rootId, binding?.ownerPrincipal ?? null)
    }
    for (const task of tasks) {
      const owner = owners.get(task.rootId)
      if (owner === null || owner === undefined) continue
      const digest = yield* hostProcessFingerprint({
        taskId: task.taskId,
        owner,
      }).pipe(Effect.option)
      if (Option.isSome(digest))
        segments.set(task.taskId, digest.value.slice("sha256:".length))
    }
    return segments
  })

const decodedName = (name: string) => {
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

const outermost = (path: Path, folderPaths: ReadonlyArray<string>) => {
  const resolved = [...new Set(folderPaths.map((at) => path.resolve(at)))]
  return resolved.filter(
    (at) =>
      !resolved.some(
        (other) => other !== at && at.startsWith(`${other}${path.sep}`),
      ),
  )
}

type StorageLayout = {
  readonly claims: ReadonlyArray<Claim>
  readonly everythingElse: ReadonlyArray<string>
  readonly tasks: ReadonlyMap<string, TaskRow>
  readonly spaceNames: ReadonlyMap<string, string>
}

const storageLayout = Effect.gen(function* () {
  const path = yield* Path
  const database = yield* SqliteGatewayDatabase
  const roots = yield* resolveOuterRuntimeRoots
  const logRoot = yield* Config.String("OUTER_LOG_DIR").pipe(
    Config.withDefault(""),
  )
  const foldersRoot = spaceFoldersRoot(path, database.path)
  const taskList = yield* database.db
    .select({
      taskId: taskRows.taskId,
      spaceId: taskRows.spaceId,
      rootId: taskRows.rootId,
      title: taskRows.title,
    })
    .from(taskRows)
    .all()
  const adoptions = new Map(
    (yield* database.db.select().from(taskFolderAdoptions).all()).map((row) => [
      row.taskId,
      row.folder,
    ]),
  )
  const copies = yield* database.db
    .select({ taskId: folderUses.taskId, path: folderUses.path })
    .from(folderUses)
    .where(isNull(folderUses.retiredAt))
    .all()
  const folderSpaces = new Map(
    (yield* database.db
      .select({
        folderId: outerSpaceFolders.folderId,
        spaceId: outerSpaceFolders.spaceId,
      })
      .from(outerSpaceFolders)
      .all()).map((row) => [row.folderId, row.spaceId]),
  )
  const spaceNames = new Map(
    (yield* database.db
      .select({
        id: outerUserSpaces.id,
        displayName: outerUserSpaces.displayName,
        slug: outerUserSpaces.slug,
      })
      .from(outerUserSpaces)
      .all()).map((row) => [row.id, row.displayName || row.slug]),
  )
  const segments = yield* ownerFingerprints(taskList)
  const places = path.join(roots.workspacesRoot, "task-places")
  const taskWorkspaces = path.join(foldersRoot, "workspaces")
  const taskPrivate = path.join(foldersRoot, TASK_PRIVATE_FOLDERS)
  const taskOwnFiles = path.join(foldersRoot, TASK_OWN_FILES_ROOTS)
  const claims: Array<Claim> = []
  const claim = (at: string, bucket: Bucket) =>
    claims.push({ path: path.resolve(at), bucket })
  for (const task of taskList) {
    const bucket: Bucket = { kind: "task", taskId: task.taskId }
    const adopted = adoptions.get(task.taskId)
    const segment = segments.get(task.taskId)
    const folderPath =
      adopted === undefined
        ? [yield* taskFolderName(task.taskId)]
        : adopted.split("/").map(encodeURIComponent)
    claim(path.join(taskWorkspaces, ...folderPath), bucket)
    claim(path.join(taskPrivate, ...folderPath), bucket)
    claim(path.join(taskOwnFiles, ...folderPath), bucket)
    if (adopted !== undefined) {
      claim(path.join(places, ...adopted.split("/")), bucket)
      if (adopted.startsWith(`${INSTANCE_TASK_FOLDERS}/`))
        claim(
          path.join(
            places,
            ...adopted.slice(INSTANCE_TASK_FOLDERS.length + 1).split("/"),
          ),
          bucket,
        )
    }
    if (segment !== undefined) claim(path.join(places, segment), bucket)
  }
  for (const copy of copies)
    claim(copy.path, { kind: "task", taskId: copy.taskId })
  for (const folderPath of ["current-trees", "custody", "bases"]) {
    const at = path.join(foldersRoot, folderPath)
    for (const name of yield* namesIn(at)) {
      const spaceId = folderSpaces.get(decodedName(name))
      if (spaceId !== undefined)
        claim(path.join(at, name), { kind: "space", spaceId })
    }
  }
  const named: ReadonlyArray<readonly [string, Bucket]> = [
    [
      path.join(roots.dataRoot, "runtime-packs"),
      part("runtime", RUNTIME_PACKS),
    ],
    [
      path.join(roots.dataRoot, "native-host-brokers"),
      part("runtime", RUNTIME_PACKS),
    ],
    [
      path.join(roots.root, "process-executables"),
      part("runtime", OUTER_PROGRAM),
    ],
    [path.join(roots.dataRoot, "plugins"), part("runtime", PLUGINS)],
    [path.join(roots.dataRoot, "plugin-loads"), part("runtime", PLUGINS)],
    [path.join(roots.root, "marketplace"), part("runtime", PLUGINS)],
    [path.join(roots.storeRoot, "marketplace"), part("runtime", PLUGINS)],
    [path.join(foldersRoot, "plugin-copies"), part("runtime", PLUGINS)],
    [
      path.join(foldersRoot, "plugin-copy-verified-stamps"),
      part("runtime", PLUGINS),
    ],
    [path.join(roots.dataRoot, "users"), part("runtime", AGENT_SETTINGS)],
    [path.join(roots.workspacesRoot, "users"), part("runtime", AGENT_SETTINGS)],
    [
      path.join(roots.dataRoot, "provider-storage"),
      part("runtime", AGENT_SETTINGS),
    ],
    [
      path.join(roots.dataRoot, PROVIDER_STORAGE_FOLDER),
      part("runtime", AGENT_SETTINGS),
    ],
    [
      path.join(roots.dataRoot, "secret-store"),
      part("runtime", AGENT_SETTINGS),
    ],
    [database.path, part("spaces", HISTORY)],
    [`${database.path}-wal`, part("spaces", HISTORY)],
    [`${database.path}-shm`, part("spaces", HISTORY)],
    [path.join(roots.dataRoot, "content-objects"), part("spaces", HISTORY)],
    [path.join(roots.dataRoot, "object-store"), part("spaces", HISTORY)],
    [path.join(roots.dataRoot, "ingress-objects"), part("spaces", HISTORY)],
    [path.join(roots.dataRoot, "task"), part("spaces", HISTORY)],
    [path.join(foldersRoot, "object-store"), part("spaces", HISTORY)],
    [places, part("tasks", SHARED_TASK_FILES)],
    [
      path.join(roots.workspacesRoot, "instances"),
      part("tasks", SHARED_TASK_FILES),
    ],
    [taskWorkspaces, part("tasks", SHARED_TASK_FILES)],
    [foldersRoot, part("spaces", SHARED_SPACE_FILES)],
    [path.join(roots.dataRoot, "telemetry"), part("caches", TELEMETRY)],
    ...(logRoot.trim() === ""
      ? []
      : [[logRoot.trim(), part("caches", LOGS)] as const]),
  ]
  for (const [at, bucket] of named) claim(at, bucket)
  const downloads = yield* taskCachesRoot
  if (Option.isSome(downloads))
    claim(downloads.value, part("caches", TASK_DOWNLOADS))
  return {
    claims,
    everythingElse: outermost(path, [
      roots.root,
      roots.dataRoot,
      roots.storeRoot,
      roots.workspacesRoot,
    ]),
    tasks: new Map(taskList.map((task) => [task.taskId, task])),
    spaceNames,
  } satisfies StorageLayout
})

const SECTION_LABELS = {
  tasks: "Tasks",
  spaces: "Spaces",
  runtime: "Outer and its runtime",
  caches: "Caches and logs",
} satisfies Readonly<Record<ComputerStorageSectionId, string>>

const SECTION_ORDER: ReadonlyArray<ComputerStorageSectionId> = [
  "tasks",
  "spaces",
  "runtime",
  "caches",
]

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`

const listed = (
  parts: ReadonlyArray<ComputerStoragePart>,
  limit: number,
  rest: (count: number) => string,
): ReadonlyArray<ComputerStoragePart> => {
  const sorted = parts
    .filter((entry) => entry.bytes > 0)
    .toSorted((left, right) => right.bytes - left.bytes)
  if (sorted.length <= limit + 1) return sorted
  const left = sorted.slice(limit)
  return [
    ...sorted.slice(0, limit),
    {
      label: rest(left.length),
      bytes: left.reduce((sum, entry) => sum + entry.bytes, 0),
    },
  ]
}

const summaryOf = (
  id: ComputerStorageSectionId,
  counts: { readonly tasks: number; readonly spaces: number },
) => {
  switch (id) {
    case "tasks":
      return counts.tasks === 0
        ? "No Task keeps files on this computer."
        : `${plural(counts.tasks, "Task keeps", "Tasks keep")} files on this computer: their folders, agent sessions and the copies they edit.`
    case "spaces":
      return counts.spaces === 0
        ? "Your conversations and history, and files shared across Spaces."
        : `Files of ${plural(counts.spaces, "Space", "Spaces")}, and your conversations and history.`
    case "runtime":
      return "VM images and runtime packs, the Outer program, plugins and agents' sign-ins."
    case "caches":
      return "Downloads your Tasks share in each Space, logs, diagnostics and anything else Outer keeps here."
    default:
      return id satisfies never
  }
}

export const measureComputerStorage = Effect.gen(function* () {
  const path = yield* Path
  const layout = yield* storageLayout
  const claimed = new Set(layout.claims.map((entry) => entry.path))
  const walk: Walk = { claimed, linked: new Set() }
  const totals = new Map<string, { bucket: Bucket; bytes: number }>()
  const add = (bucket: Bucket, bytes: number) => {
    if (bytes === 0) return
    const key = bucketKey(bucket)
    const held = totals.get(key)
    if (held === undefined) totals.set(key, { bucket, bytes })
    else held.bytes += bytes
  }
  const walked = new Set<string>()
  for (const entry of layout.claims) {
    if (walked.has(entry.path)) continue
    walked.add(entry.path)
    add(entry.bucket, yield* claimBytes(path, entry.path, walk))
  }
  for (const at of layout.everythingElse) {
    if (claimed.has(at)) continue
    add(part("caches", EVERYTHING_ELSE), yield* claimBytes(path, at, walk))
  }
  const sections = new Map<
    ComputerStorageSectionId,
    Array<ComputerStoragePart>
  >(SECTION_ORDER.map((id) => [id, []]))
  let taskCount = 0
  let spaceCount = 0
  for (const { bucket, bytes } of totals.values()) {
    if (bucket.kind === "task") {
      taskCount += 1
      const task = layout.tasks.get(bucket.taskId)
      const space =
        task === undefined ? undefined : layout.spaceNames.get(task.spaceId)
      sections.get("tasks")?.push({
        label: task?.title?.trim() || "Untitled task",
        ...(space === undefined ? {} : { detail: space }),
        bytes,
      })
    } else if (bucket.kind === "space") {
      spaceCount += 1
      sections.get("spaces")?.push({
        label: layout.spaceNames.get(bucket.spaceId) ?? "A removed Space",
        bytes,
      })
    } else sections.get(bucket.section)?.push({ label: bucket.label, bytes })
  }
  const counts = { tasks: taskCount, spaces: spaceCount }
  const result: Array<ComputerStorageSection> = SECTION_ORDER.map((id) => {
    const parts = sections.get(id) ?? []
    const bytes = parts.reduce((sum, entry) => sum + entry.bytes, 0)
    const shown =
      id === "tasks"
        ? listed(parts, LISTED_TASKS, (count) =>
            plural(count, "other Task", "other Tasks"),
          )
        : id === "spaces"
          ? listed(parts, LISTED_SPACES, (count) =>
              plural(count, "other Space", "other Spaces"),
            )
          : listed(parts, parts.length, () => "")
    return {
      id,
      label: SECTION_LABELS[id],
      summary: summaryOf(id, counts),
      bytes,
      parts: shown,
    }
  })
  return {
    totalBytes: result.reduce((sum, section) => sum + section.bytes, 0),
    sections: result,
  }
})
