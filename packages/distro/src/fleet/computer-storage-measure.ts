import type { Stats } from "node:fs"
import { lstat, readdir } from "node:fs/promises"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type {
  ComputerStoragePart,
  ComputerStorageSection,
  ComputerStorageSectionId,
} from "@outer/gate/contracts/computer-setup"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  TaskTenancyOwnerQueryService,
} from "@outer/gate/contracts/task-tenancy-owner"
import { makeExplicitProcessEnvironment } from "@outer/process-environment/host"
import { spawn } from "@outer/process-environment/native"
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
const DIR_CONCURRENCY = 16
const DU_CHUNK_BYTES = 128 * 1024
const ROOT_OWNER_BATCH = 500
const LISTED_TASKS = 8
const LISTED_SPACES = 8
const BLOCK_BYTES = 512
const KIB_BYTES = 1024
const DU_LINE = /^(\d+)\t(.+)$/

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

const duChunks = (paths: ReadonlyArray<string>): Array<Array<string>> => {
  const chunks: Array<Array<string>> = []
  let current: Array<string> = []
  let bytes = 0
  for (const at of paths) {
    const size = Buffer.byteLength(at) + 1
    if (current.length > 0 && bytes + size > DU_CHUNK_BYTES) {
      chunks.push(current)
      current = []
      bytes = 0
    }
    current.push(at)
    bytes += size
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

const duChunkBytes = (chunk: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const environment = yield* makeExplicitProcessEnvironment({
      purpose: "measuring Outer's folders with du",
      environment: {
        PATH: "/usr/bin:/bin",
        LC_ALL: "C",
      },
    })
    return yield* Effect.tryPromise({
      try: (signal) =>
        new Promise<ReadonlyMap<string, number>>((resolve) => {
          const requested = new Set(chunk)
          const measured = new Map<string, number>()
          if (signal.aborted) {
            resolve(measured)
            return
          }
          let finished = false
          const finish = () => {
            if (finished) return
            finished = true
            signal.removeEventListener("abort", onAbort)
            resolve(measured)
          }
          const child = spawn("du", ["-Pskx", "--", ...chunk], {
            stdio: ["ignore", "pipe", "pipe"],
            env: environment,
          })
          const onAbort = () => {
            try {
              child.kill("SIGKILL")
            } catch {
              // Ignore already-exited child.
            }
            finish()
          }
          signal.addEventListener("abort", onAbort, { once: true })
          const stdout: Array<Buffer> = []
          child.stdout.on("data", (part: Buffer | string) => {
            stdout.push(typeof part === "string" ? Buffer.from(part) : part)
          })
          child.stderr.resume()
          child.on("error", () => finish())
          child.on("close", () => {
            const text = Buffer.concat(stdout).toString("utf8")
            for (const line of text.split("\n")) {
              const match = DU_LINE.exec(line)
              if (match === null) continue
              const kblocks = Number(match[1])
              const at = match[2]
              if (
                at !== undefined &&
                Number.isSafeInteger(kblocks) &&
                requested.has(at)
              )
                measured.set(at, kblocks * KIB_BYTES)
            }
            finish()
          })
        }),
      catch: () => new Map<string, number>(),
    })
  }).pipe(Effect.orElseSucceed(() => new Map<string, number>()))

const duBytes = (paths: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const measured = new Map<string, number>()
    if (process.platform === "win32" || paths.length === 0) return measured
    for (const chunk of duChunks(paths)) {
      const found = yield* duChunkBytes(chunk)
      for (const [at, bytes] of found) measured.set(at, bytes)
    }
    return measured
  })

const ancestorClaims = (path: Path, claimed: ReadonlySet<string>) => {
  const parents = new Set<string>()
  for (const at of claimed) {
    let cur = path.dirname(at)
    while (cur !== at) {
      if (parents.has(cur)) break
      parents.add(cur)
      const next = path.dirname(cur)
      if (next === cur) break
      cur = next
    }
  }
  return parents
}

function treeBytes(
  path: Path,
  at: string,
  info: Stats,
  walk: Walk,
): Effect.Effect<number> {
  if (!info.isDirectory()) return Effect.sync(() => fileBytes(info, walk))
  return Effect.tryPromise({
    try: async (signal) => {
      let total = allocated(info)
      const pending: Array<{ readonly at: string; readonly dev: number }> = [
        { at, dev: info.dev },
      ]
      const visit = async (current: {
        readonly at: string
        readonly dev: number
      }) => {
        if (signal.aborted) return
        let entries: ReadonlyArray<string>
        try {
          entries = await readdir(current.at)
        } catch {
          return
        }
        const children: Array<string> = []
        for (const name of entries) {
          const childPath = path.join(current.at, name)
          if (!walk.claimed.has(childPath)) children.push(childPath)
        }
        for (let start = 0; start < children.length; start += LSTAT_BATCH) {
          if (signal.aborted) return
          const batch = children.slice(start, start + LSTAT_BATCH)
          const infos = await Promise.all(
            batch.map((child) => lstat(child).catch(() => null)),
          )
          for (const [index, child] of infos.entries()) {
            const childPath = batch[index]
            if (child === null || childPath === undefined) continue
            if (!child.isDirectory()) total += fileBytes(child, walk)
            else if (child.dev === current.dev) {
              total += allocated(child)
              pending.push({ at: childPath, dev: child.dev })
            }
          }
        }
      }
      let active = 0
      await new Promise<void>((resolve) => {
        const pump = () => {
          if (signal.aborted) {
            if (active === 0) resolve()
            return
          }
          while (active < DIR_CONCURRENCY && pending.length > 0) {
            const current = pending.pop()
            if (current === undefined) break
            active += 1
            void visit(current).finally(() => {
              active -= 1
              pump()
            })
          }
          if (active === 0) resolve()
        }
        pump()
      })
      return total
    },
    catch: () => 0,
  }).pipe(Effect.orElseSucceed(() => 0))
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
    const segments = new Map<string, string>()
    if (tasks.length === 0) return segments
    const tenancy = yield* Effect.serviceOption(TaskTenancyOwnerQueryService)
    const owners = new Map<string, OwnerPrincipalRef | null>()
    if (Option.isSome(tenancy)) {
      const rootIds = [...new Set(tasks.map((task) => task.rootId))]
      for (let start = 0; start < rootIds.length; start += ROOT_OWNER_BATCH) {
        const batch = rootIds.slice(start, start + ROOT_OWNER_BATCH)
        const bindings = yield* tenancy.value
          .listByRoots({
            schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
            rootRefs: batch.map((taskId) => ({
              kind: "task" as const,
              taskId,
            })),
          })
          .pipe(Effect.orElseSucceed(() => []))
        for (const binding of bindings)
          owners.set(binding.rootRef.taskId, binding.ownerPrincipal)
      }
    } else {
      const queries = yield* Effect.serviceOption(TaskQueryService)
      if (Option.isNone(queries)) return segments
      for (const task of tasks) {
        if (owners.has(task.rootId)) continue
        const binding = yield* queries.value
          .getTaskOwnerBinding(task.taskId)
          .pipe(Effect.orElseSucceed(() => null))
        owners.set(task.rootId, binding?.ownerPrincipal ?? null)
      }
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
  const configuredLogDir = yield* Config.String("OUTER_LOG_DIR").pipe(
    Config.withDefault(""),
  )
  const configuredLogStream = yield* Config.String("OUTER_LOG_STREAM_REF").pipe(
    Config.withDefault(""),
  )
  const logRoot =
    configuredLogDir.trim() !== ""
      ? configuredLogDir
      : configuredLogStream.trim() !== ""
        ? path.dirname(configuredLogStream)
        : ""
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
  const places = path.join(roots.workspacesRoot, "task-places")
  const taskWorkspaces = path.join(foldersRoot, "workspaces")
  const taskPrivate = path.join(foldersRoot, TASK_PRIVATE_FOLDERS)
  const taskOwnFiles = path.join(foldersRoot, TASK_OWN_FILES_ROOTS)
  const entrySet = (at: string) =>
    namesIn(at).pipe(Effect.map((names): ReadonlySet<string> => new Set(names)))
  const [placeEntries, workspaceEntries, privateEntries, ownFileEntries] =
    yield* Effect.all(
      [
        entrySet(places),
        entrySet(taskWorkspaces),
        entrySet(taskPrivate),
        entrySet(taskOwnFiles),
      ],
      { concurrency: 4 },
    )
  const mayExistUnder = (
    entries: ReadonlySet<string>,
    first: string | undefined,
  ) =>
    first !== undefined &&
    (first === "" || first === "." || first === ".." || entries.has(first))
  const segments =
    placeEntries.size === 0
      ? new Map<string, string>()
      : yield* ownerFingerprints(taskList)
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
    const firstFolder = folderPath[0]
    if (mayExistUnder(workspaceEntries, firstFolder))
      claim(path.join(taskWorkspaces, ...folderPath), bucket)
    if (mayExistUnder(privateEntries, firstFolder))
      claim(path.join(taskPrivate, ...folderPath), bucket)
    if (mayExistUnder(ownFileEntries, firstFolder))
      claim(path.join(taskOwnFiles, ...folderPath), bucket)
    if (adopted !== undefined) {
      const adoptedParts = adopted.split("/")
      if (mayExistUnder(placeEntries, adoptedParts[0]))
        claim(path.join(places, ...adoptedParts), bucket)
      if (adopted.startsWith(`${INSTANCE_TASK_FOLDERS}/`)) {
        const restParts = adopted
          .slice(INSTANCE_TASK_FOLDERS.length + 1)
          .split("/")
        if (mayExistUnder(placeEntries, restParts[0]))
          claim(path.join(places, ...restParts), bucket)
      }
    }
    if (segment !== undefined && placeEntries.has(segment))
      claim(path.join(places, segment), bucket)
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
  const uniqueClaims: Array<Claim> = []
  const walked = new Set<string>()
  for (const entry of layout.claims) {
    if (walked.has(entry.path)) continue
    walked.add(entry.path)
    uniqueClaims.push(entry)
  }
  const hasChildClaim = ancestorClaims(path, claimed)
  const claimStats = new Map<string, Stats>()
  for (let start = 0; start < uniqueClaims.length; start += LSTAT_BATCH) {
    const batch = uniqueClaims.slice(start, start + LSTAT_BATCH)
    const infos = yield* lstatAll(batch.map((entry) => entry.path))
    for (const [index, info] of infos.entries()) {
      const entry = batch[index]
      if (info !== null && entry !== undefined) claimStats.set(entry.path, info)
    }
  }
  const leafDirs: Array<string> = []
  for (const entry of uniqueClaims) {
    const info = claimStats.get(entry.path)
    if (
      info !== undefined &&
      info.isDirectory() &&
      !hasChildClaim.has(entry.path) &&
      !entry.path.includes("\n") &&
      !entry.path.includes("\r")
    )
      leafDirs.push(entry.path)
  }
  const duMeasured = yield* duBytes(leafDirs)
  for (const entry of uniqueClaims) {
    const info = claimStats.get(entry.path)
    if (info === undefined) continue
    const fast = duMeasured.get(entry.path)
    const bytes =
      fast !== undefined ? fast : yield* treeBytes(path, entry.path, info, walk)
    add(entry.bucket, bytes)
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
