import {
  makePermitsInTurnUnsafe,
  type PermitsInTurn,
} from "@outer/utils/permits-in-turn"
import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { BunChildProcessSpawner } from "@effect/platform-bun"
import { readdir } from "node:fs/promises"
import {
  Context,
  Effect,
  FileSystem,
  Path,
  PlatformError,
  Stream,
} from "effect"
import * as Latch from "effect/Latch"

const CLONE_NOFOLLOW = 1
const COPYFILE_METADATA = 7
const ENOENT = 2
export const ENTRIES_IN_ONE_CLONE = 4000
const ENTRIES_CLONED_WHOLE = 16000
const ENTRIES_IN_A_SMALL_CLONE = 256
const OWN_FILES_OF_A_SPLIT_FOLDER = 256
const LISTED_ENTRIES_CLONED_IN_TURN = 64
const CLONES_IN_ONE_MESSAGE = 8
const CLONE_WORKERS = 4
const LARGE_CLONE_WORKERS = 2
const ENTRIES_IN_ONE_MESSAGE = 1000
const LINKS_AT_ONCE = 32
const LINKED_FOLDER_MODE = 0o700
const KEPT_TURN_LONGEST = "2 seconds"

const volumesThatCannotClone = new Set<bigint>()
const volumesThatClone = new Set<bigint>()

type VolumeTurns = {
  readonly clones: PermitsInTurn
  readonly noPublishing: Latch.Latch
  publishing: number
}

export type KeptTurn = {
  readonly target: string
  open: boolean
  holding: boolean
  readonly releases: Array<() => void>
}

export const TurnKeptForPublish = Context.Reference<KeptTurn | null>(
  "@outer/services/TurnKeptForPublish",
  { defaultValue: () => null },
)

const volumeTurns = new Map<bigint, VolumeTurns>()

function turnsOn(volume: bigint) {
  const known = volumeTurns.get(volume)
  if (known !== undefined) return known
  const made: VolumeTurns = {
    clones: makePermitsInTurnUnsafe(1),
    noPublishing: Latch.makeUnsafe(true),
    publishing: 0,
  }
  volumeTurns.set(volume, made)
  return made
}

function inside(path: string, root: string) {
  return path === root || path.startsWith(`${root}/`)
}

function keptHere(kept: KeptTurn | null, targets: ReadonlyArray<string>) {
  return (
    kept !== null &&
    kept.open &&
    targets.length > 0 &&
    targets.every((target) => inside(target, kept.target))
  )
}

function releaseKept(kept: KeptTurn) {
  kept.open = false
  for (const release of kept.releases.splice(0)) release()
}

function keepTurn(turns: VolumeTurns, kept: KeptTurn) {
  return Effect.suspend(() => {
    if (!kept.open) return Effect.void
    turns.publishing += 1
    Latch.closeUnsafe(turns.noPublishing)
    kept.holding = true
    kept.releases.push(() => {
      turns.publishing -= 1
      if (turns.publishing === 0) Latch.openUnsafe(turns.noPublishing)
    })
    return Effect.sleep(KEPT_TURN_LONGEST).pipe(
      Effect.andThen(Effect.sync(() => releaseKept(kept))),
      Effect.forkDetach,
      Effect.asVoid,
    )
  })
}

export function turnKeptUntilPublished(target: string) {
  return Effect.acquireRelease(
    Effect.sync(
      (): KeptTurn => ({ target, open: true, holding: false, releases: [] }),
    ),
    (kept) => Effect.sync(() => releaseKept(kept)),
  )
}

function cloningInTurn<A, E, R>(
  volume: bigint | undefined,
  targets: ReadonlyArray<string>,
  cloning: Effect.Effect<A, E, R>,
) {
  if (volume === undefined || process.platform !== "darwin") return cloning
  const turns = turnsOn(volume)
  return Effect.gen(function* () {
    const kept = yield* TurnKeptForPublish
    const ours = keptHere(kept, targets)
    if (ours && kept !== null && kept.holding) return yield* cloning
    return yield* turns.clones.withPermits(1)(
      Latch.whenOpen(
        turns.noPublishing,
        cloning.pipe(
          Effect.tap(() =>
            ours && kept !== null ? keepTurn(turns, kept) : Effect.void,
          ),
        ),
      ),
    )
  })
}

function volumeOfFolder(fileSystem: FileSystem.FileSystem, folder: string) {
  return fileSystem.stat(folder).pipe(
    Effect.map((info) => info.dev),
    Effect.orElseSucceed(() => undefined),
  )
}

export function repointLink(
  fileSystem: FileSystem.FileSystem,
  link: string,
  destination: string,
  swap: string,
) {
  return Effect.gen(function* () {
    yield* fileSystem.remove(swap, { force: true })
    yield* fileSystem.symlink(destination, swap)
    yield* publishingAheadOfClones(
      fileSystem,
      link,
      fileSystem.rename(swap, link),
    ).pipe(
      Effect.onError(() =>
        fileSystem.remove(swap, { force: true }).pipe(Effect.ignore),
      ),
    )
  })
}

export function publishingAndKeepingTurn<A, E, R>(
  fileSystem: FileSystem.FileSystem,
  target: string,
  publishing: Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const kept = yield* TurnKeptForPublish
    const volume =
      process.platform === "darwin" && keptHere(kept, [target])
        ? yield* volumeOfFolder(
            fileSystem,
            target.slice(0, Math.max(target.lastIndexOf("/"), 1)),
          )
        : undefined
    if (volume === undefined || kept === null)
      return yield* publishingAheadOfClones(fileSystem, target, publishing)
    yield* keepTurn(turnsOn(volume), kept)
    return yield* publishing
  })
}

export function publishingTurn(
  fileSystem: FileSystem.FileSystem,
  target: string,
) {
  return Effect.gen(function* () {
    if (process.platform !== "darwin") return
    const volume = yield* volumeOfFolder(
      fileSystem,
      target.slice(0, Math.max(target.lastIndexOf("/"), 1)),
    )
    if (volume === undefined) return
    const turns = turnsOn(volume)
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        turns.publishing += 1
        Latch.closeUnsafe(turns.noPublishing)
      }),
      () =>
        Effect.sync(() => {
          turns.publishing -= 1
          if (turns.publishing === 0) Latch.openUnsafe(turns.noPublishing)
        }),
    )
  })
}

export function publishingAheadOfClones<A, E, R>(
  fileSystem: FileSystem.FileSystem,
  target: string,
  publishing: Effect.Effect<A, E, R>,
) {
  return Effect.scoped(
    publishingTurn(fileSystem, target).pipe(Effect.andThen(publishing)),
  )
}

type CopiedEntry = { readonly from: string; readonly to: string }

export type FolderEntryCount = {
  readonly path: string
  readonly entries: number
}

type ClonePair = readonly [string, string]

type CloneJob = readonly [string, string, boolean]

type FolderCount = readonly [string, number]

type SplitMessage =
  | { readonly clones: ReadonlyArray<CloneJob>; readonly large: boolean }
  | { readonly split: ReadonlyArray<ClonePair> }
  | { readonly failed: string }

type LeftToSplit = {
  readonly left: number
  readonly counted: ReadonlyArray<FolderCount>
}

type CloneMessage =
  | { readonly done: number }
  | LeftToSplit
  | { readonly failed: string }

export type TreeCopy = "cloned" | "copied" | "linked"

export type UncloneableTreeCopy = "copy" | "link"

function runCopy(args: ReadonlyArray<string>) {
  return runTool("cp", args)
}

function runTool(tool: "cp" | "chmod", args: ReadonlyArray<string>) {
  return Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawnProjectedCommand(
        makeProjectedCommand(tool, args, {
          environmentProjection:
            yield* makeRuntimeExecutableEnvironmentProjection({
              projectionClass: "confinement_provider_host",
              launchDeclaration: {
                PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
              },
            }),
        }),
      )
      const [exitCode] = yield* Effect.all(
        [
          child.exitCode,
          Stream.runDrain(child.stdout),
          Stream.runDrain(child.stderr),
        ],
        { concurrency: "unbounded" },
      )
      if (Number(exitCode) !== 0)
        yield* Effect.fail(new Error(`${tool} exited with code ${exitCode}.`))
    }),
  ).pipe(Effect.provide(BunChildProcessSpawner.layer))
}

const splitWorkerSource = `
import { lstatSync, mkdirSync, readdirSync } from "node:fs"
self.onmessage = (event) => {
  const listings = new Map()
  const counted = new Map(event.data.known)
  const split = []
  const waiting = { small: [], large: [] }
  const weighed = { small: 0, large: 0 }
  let handedOut = 0
  const read = (folder) => {
    try {
      return readdirSync(folder, { withFileTypes: true })
    } catch (error) {
      if (error?.code === "ENOENT") return []
      throw error
    }
  }
  const listing = (folder) => {
    const known = listings.get(folder)
    if (known !== undefined) return known
    const children = read(folder).map((child) => ({
      name: child.name,
      folder: child.isDirectory(),
      plain: child.isDirectory() || child.isFile() || child.isSymbolicLink(),
    }))
    listings.set(folder, children)
    return children
  }
  const entriesBelow = (folder, budget) => {
    const known = counted.get(folder)
    if (known !== undefined) return known
    const children = listing(folder)
    let count = children.length
    for (const child of children) {
      if (count > budget) return count
      if (child.folder) count += entriesBelow(folder + "/" + child.name, budget - count)
    }
    if (count > budget) return count
    counted.set(folder, count)
    listings.delete(folder)
    return count
  }
  const heldBelow = (folder, children, files) => {
    let below = 0
    for (const child of children) {
      if (!child.folder) continue
      below += entriesBelow(folder + "/" + child.name, files - below)
      if (below > files) return true
    }
    return false
  }
  const splits = (folder) => {
    if (entriesBelow(folder, ${ENTRIES_IN_ONE_CLONE}) <= ${ENTRIES_IN_ONE_CLONE}) return false
    const children = listing(folder)
    if (children.some((child) => !child.plain)) return false
    const files = children.filter((child) => !child.folder).length
    return files <= ${OWN_FILES_OF_A_SPLIT_FOLDER} || heldBelow(folder, children, files)
  }
  const flush = (size) => {
    if (waiting[size].length === 0) return
    handedOut += weighed[size]
    postMessage({ clones: waiting[size], large: size === "large" || handedOut > ${ENTRIES_CLONED_WHOLE} })
    waiting[size] = []
    weighed[size] = 0
  }
  const clone = (from, to, inside, entries) => {
    const size = entries > ${ENTRIES_IN_A_SMALL_CLONE} ? "large" : "small"
    waiting[size].push([from, to, inside])
    weighed[size] += entries
    if (waiting[size].length === ${CLONES_IN_ONE_MESSAGE} || weighed[size] >= ${ENTRIES_IN_ONE_MESSAGE}) flush(size)
  }
  const place = (from, to, inside) => {
    if (!splits(from)) {
      listings.delete(from)
      clone(from, to, inside, 1 + (counted.get(from) ?? ${ENTRIES_IN_ONE_MESSAGE}))
      return
    }
    mkdirSync(to, { mode: 0o700 })
    split.push([from, to])
    for (const child of listing(from)) {
      if (child.folder) place(from + "/" + child.name, to + "/" + child.name, true)
      else clone(from + "/" + child.name, to + "/" + child.name, true, 1)
    }
    listings.delete(from)
  }
  try {
    for (const entry of event.data.entries) {
      if (lstatSync(entry.from).isDirectory()) place(entry.from, entry.to, false)
      else clone(entry.from, entry.to, false, 1)
    }
    flush("small")
    flush("large")
    postMessage({ split })
  } catch (error) {
    postMessage({ failed: error instanceof Error ? error.message : String(error) })
  }
}
`

const cloneWorkerSource = `
import { dlopen, FFIType, read } from "bun:ffi"
import { lstatSync } from "node:fs"
import { readdir } from "node:fs/promises"
const system = dlopen("/usr/lib/libSystem.B.dylib", {
  clonefile: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  copyfile: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  __error: { args: [], returns: FFIType.ptr },
})
const text = (value) => Buffer.from(value + "\\0")
const cloned = (from, to) => system.symbols.clonefile(text(from), text(to), ${CLONE_NOFOLLOW}) === 0
const gone = (path) => {
  if (read.i32(system.symbols.__error(), 0) !== ${ENOENT}) return false
  try {
    lstatSync(path)
    return false
  } catch (error) {
    return error?.code === "ENOENT"
  }
}
const cloneWhole = async (entries, known) => {
  const counted = []
  let spent = 0
  const below = async (folder, top) => {
    const sure = known.get(folder)
    if (sure !== undefined) {
      spent += sure
      return sure
    }
    if (spent > ${ENTRIES_CLONED_WHOLE}) return undefined
    let children
    try {
      children = await readdir(folder, { withFileTypes: true })
    } catch (error) {
      if (error?.code === "ENOENT" && !top) return 0
      throw error
    }
    spent += children.length
    const inner = await Promise.all(
      children.filter((child) => child.isDirectory()).map((child) => below(folder + "/" + child.name, false)),
    )
    if (inner.includes(undefined)) return undefined
    const entries = inner.reduce((sum, count) => sum + count, children.length)
    counted.push([folder, entries])
    return entries
  }
  for (const [index, [from, to]] of entries.entries()) {
    try {
      const sure = known.get(from)
      if (sure !== undefined) spent += sure
      else if (lstatSync(from).isDirectory()) await below(from, true)
      else spent += 1
    } catch (error) {
      return { failed: from }
    }
    if (spent > ${ENTRIES_CLONED_WHOLE}) return { left: index, counted }
    if (!cloned(from, to)) return { failed: from }
  }
  return { done: entries.length }
}
self.onmessage = async (event) => {
  const { clones, metadata, whole } = event.data
  if (whole !== undefined) return postMessage(await cloneWhole(whole.entries, new Map(whole.known)))
  for (const [from, to, inside] of clones ?? [])
    if (!cloned(from, to) && !(inside && gone(from)))
      return postMessage({ failed: from })
  for (const [from, to] of metadata ?? [])
    if (system.symbols.copyfile(text(from), text(to), null, ${COPYFILE_METADATA}) !== 0 && !gone(from))
      return postMessage({ failed: to })
  postMessage({ done: (clones ?? metadata).length })
}
`

const workerSources = new Map<string, string>()

function startWorker(program: string) {
  const known = workerSources.get(program)
  if (known !== undefined) return new Worker(known)
  const source = URL.createObjectURL(
    new Blob([program], { type: "application/javascript" }),
  )
  workerSources.set(program, source)
  return new Worker(source)
}

function withWorkers<A, E, R>(
  program: string,
  count: number,
  use: (workers: ReadonlyArray<Worker>) => Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() =>
      Array.from({ length: count }, () => startWorker(program)),
    ),
    use,
    (workers) =>
      Effect.sync(() => workers.forEach((worker) => worker.terminate())),
  )
}

function cloneSplitting(
  splitter: Worker,
  cloners: ReadonlyArray<Worker>,
  entries: ReadonlyArray<CopiedEntry>,
  known: ReadonlyArray<FolderCount>,
) {
  return Effect.callback<ReadonlyArray<ClonePair>, Error>((resume) => {
    const waiting = cloners.map(() => 0)
    let split: ReadonlyArray<ClonePair> | undefined
    let settled = false
    const settle = (
      outcome: Effect.Effect<ReadonlyArray<ClonePair>, Error>,
    ) => {
      if (settled) return
      settled = true
      resume(outcome)
    }
    const settleWhenDrained = () => {
      if (split !== undefined && waiting.every((count) => count === 0))
        settle(Effect.succeed(split))
    }
    const stopped = () =>
      settle(Effect.fail(new Error("A clone worker stopped.")))
    cloners.forEach((cloner, index) => {
      cloner.onmessage = (event: MessageEvent<CloneMessage>) => {
        if ("failed" in event.data) {
          settle(
            Effect.fail(new Error(`${event.data.failed} could not be cloned.`)),
          )
          return
        }
        waiting[index] = (waiting[index] ?? 1) - 1
        settleWhenDrained()
      }
      cloner.onerror = stopped
    })
    splitter.onmessage = (event: MessageEvent<SplitMessage>) => {
      const message = event.data
      if ("clones" in message) {
        const open = message.large
          ? waiting.slice(0, LARGE_CLONE_WORKERS)
          : waiting
        const least = open.indexOf(Math.min(...open))
        waiting[least] = (waiting[least] ?? 0) + 1
        cloners[least]?.postMessage({ clones: message.clones })
        return
      }
      if ("failed" in message) {
        settle(Effect.fail(new Error(message.failed)))
        return
      }
      split = message.split
      settleWhenDrained()
    }
    splitter.onerror = stopped
    splitter.postMessage({ entries, known })
  })
}

function copyFolderMetadata(cloner: Worker, split: ReadonlyArray<ClonePair>) {
  return Effect.callback<void, Error>((resume) => {
    cloner.onmessage = (event: MessageEvent<CloneMessage>) =>
      resume(
        "failed" in event.data
          ? Effect.fail(
              new Error(`${event.data.failed} could not take its metadata.`),
            )
          : Effect.void,
      )
    cloner.onerror = () =>
      resume(Effect.fail(new Error("A clone worker stopped.")))
    cloner.postMessage({ metadata: split })
  })
}

function cloneWhole(
  cloner: Worker,
  entries: ReadonlyArray<CopiedEntry>,
  known: ReadonlyArray<FolderCount>,
) {
  return Effect.callback<LeftToSplit | undefined, Error>((resume) => {
    cloner.onmessage = (event: MessageEvent<CloneMessage>) => {
      const message = event.data
      resume(
        "failed" in message
          ? Effect.fail(new Error(`${message.failed} could not be cloned.`))
          : Effect.succeed("left" in message ? message : undefined),
      )
    }
    cloner.onerror = () =>
      resume(Effect.fail(new Error("A clone worker stopped.")))
    cloner.postMessage({
      whole: {
        entries: entries.map((entry) => [entry.from, entry.to]),
        known,
      },
    })
  })
}

function cloneSplit(
  cloner: Worker,
  entries: ReadonlyArray<CopiedEntry>,
  known: ReadonlyArray<FolderCount>,
) {
  return withWorkers(splitWorkerSource, 1, ([splitter]) =>
    withWorkers(cloneWorkerSource, CLONE_WORKERS - 1, (helpers) =>
      splitter === undefined
        ? Effect.fail(new Error("A split worker did not start."))
        : cloneSplitting(splitter, [cloner, ...helpers], entries, known).pipe(
            Effect.flatMap((split) =>
              split.length === 0
                ? Effect.void
                : copyFolderMetadata(cloner, [...split].reverse()),
            ),
          ),
    ),
  )
}

function cloneOnDarwin(
  entries: ReadonlyArray<CopiedEntry>,
  known: ReadonlyArray<FolderCount>,
) {
  return withWorkers(cloneWorkerSource, 1, ([cloner]) =>
    Effect.gen(function* () {
      if (cloner === undefined)
        return yield* Effect.fail(new Error("A clone worker did not start."))
      if (entries.length > LISTED_ENTRIES_CLONED_IN_TURN)
        return yield* cloneSplit(cloner, entries, known)
      const rest = yield* cloneWhole(cloner, entries, known)
      if (rest === undefined) return yield* Effect.void
      return yield* cloneSplit(cloner, entries.slice(rest.left), [
        ...known,
        ...rest.counted,
      ])
    }),
  )
}

function cloneEntries(
  entries: ReadonlyArray<CopiedEntry>,
  known: ReadonlyArray<FolderCount>,
) {
  return process.platform === "darwin"
    ? cloneOnDarwin(entries, known)
    : Effect.forEach(
        entries,
        (entry) =>
          runCopy([
            "--archive",
            "--reflink=always",
            "--",
            entry.from,
            entry.to,
          ]),
        { discard: true },
      )
}

type LeavingOutPlan = {
  readonly entries: ReadonlyArray<CopiedEntry>
  readonly directories: ReadonlyArray<CopiedEntry>
}

function foldersHolding(paths: ReadonlyArray<string>) {
  const folders = new Set<string>()
  for (const path of paths) {
    let end = path.lastIndexOf("/")
    while (end > 0) {
      const folder = path.slice(0, end)
      if (folders.has(folder)) break
      folders.add(folder)
      end = folder.lastIndexOf("/")
    }
  }
  return folders
}

function planLeavingOut(
  source: string,
  target: string,
  left: ReadonlySet<string>,
  holding: ReadonlySet<string>,
  prefix = "",
): Effect.Effect<
  LeavingOutPlan,
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fileSystem.makeDirectory(target, { recursive: true })
    const entries: Array<CopiedEntry> = []
    const directories: Array<CopiedEntry> = []
    for (const name of yield* fileSystem.readDirectory(source)) {
      const relative = prefix === "" ? name : `${prefix}/${name}`
      if (left.has(relative)) continue
      const from = path.join(source, name)
      const to = path.join(target, name)
      if (!holding.has(relative)) {
        entries.push({ from, to })
        continue
      }
      directories.push({ from, to })
      const below = yield* planLeavingOut(from, to, left, holding, relative)
      entries.push(...below.entries)
      directories.push(...below.directories)
    }
    return { entries, directories }
  })
}

function removedTargets(entries: ReadonlyArray<CopiedEntry>) {
  return FileSystem.FileSystem.use((fileSystem) =>
    Effect.forEach(
      entries,
      (entry) =>
        fileSystem
          .remove(entry.to, { recursive: true, force: true })
          .pipe(
            Effect.catch(() =>
              runTool("chmod", ["-R", "u+rwX", "--", entry.to]).pipe(
                Effect.andThen(
                  fileSystem.remove(entry.to, { recursive: true, force: true }),
                ),
              ),
            ),
          ),
      { discard: true },
    ),
  )
}

function volumeOf(entries: ReadonlyArray<CopiedEntry>) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const first = entries[0]
    if (first === undefined) return undefined
    return (yield* fileSystem.stat(path.dirname(first.to))).dev
  }).pipe(Effect.orElseSucceed(() => undefined))
}

function probedClones(entries: ReadonlyArray<CopiedEntry>) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const first = entries[0]
    if (first === undefined) return true
    const probe = path.join(
      path.dirname(first.to),
      `.clone-probe-${crypto.randomUUID()}`,
    )
    const twin = `${probe}-twin`
    yield* fileSystem.writeFile(probe, new Uint8Array())
    const cloned = yield* cloneEntries([{ from: probe, to: twin }], []).pipe(
      Effect.as(true),
      Effect.catch(() => Effect.succeed(false)),
    )
    yield* Effect.forEach(
      [probe, twin],
      (file) => fileSystem.remove(file, { force: true }),
      { discard: true },
    )
    return cloned
  })
}

function volumeClones(entries: ReadonlyArray<CopiedEntry>) {
  return probedClones(entries).pipe(Effect.orElseSucceed(() => true))
}

function volumeCloning(folder: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const volume = (yield* fileSystem.stat(folder)).dev
    if (volumesThatCannotClone.has(volume)) return false
    if (volumesThatClone.has(volume)) return true
    const clones = yield* probedClones([
      { from: folder, to: path.join(folder, "probe") },
    ])
    if (clones) volumesThatClone.add(volume)
    else volumesThatCannotClone.add(volume)
    return clones
  })
}

export function volumeCanClone(folder: string) {
  return volumeCloning(folder).pipe(Effect.orElseSucceed(() => true))
}

export function volumeSurelyClones(folder: string) {
  return volumeCloning(folder).pipe(Effect.orElseSucceed(() => false))
}

function listedFolder(folder: string) {
  return Effect.tryPromise({
    try: () => readdir(folder, { withFileTypes: true }),
    catch: (cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
  })
}

function linkedEntries(entries: ReadonlyArray<CopiedEntry>) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const folders: Array<CopiedEntry> = []
    const files: Array<CopiedEntry> = []
    const symbolicLinks: Array<CopiedEntry> = []
    let waiting: Array<CopiedEntry> = []
    for (const entry of entries) {
      if (
        (yield* fileSystem.readLink(entry.from).pipe(Effect.option))._tag ===
        "Some"
      )
        symbolicLinks.push(entry)
      else if ((yield* fileSystem.stat(entry.from)).type === "Directory")
        waiting.push(entry)
      else files.push(entry)
    }
    while (waiting.length > 0) {
      const below: Array<CopiedEntry> = []
      yield* Effect.forEach(
        waiting,
        (folder) =>
          Effect.gen(function* () {
            yield* fileSystem.makeDirectory(folder.to, {
              mode: LINKED_FOLDER_MODE,
            })
            folders.push(folder)
            for (const child of yield* listedFolder(folder.from)) {
              const pair = {
                from: `${folder.from}/${child.name}`,
                to: `${folder.to}/${child.name}`,
              }
              if (child.isDirectory()) below.push(pair)
              else if (child.isSymbolicLink()) symbolicLinks.push(pair)
              else files.push(pair)
            }
          }),
        { concurrency: LINKS_AT_ONCE, discard: true },
      )
      waiting = below
    }
    yield* Effect.forEach(
      files,
      (file) =>
        fileSystem
          .link(file.from, file.to)
          .pipe(Effect.catch(() => fileSystem.copyFile(file.from, file.to))),
      { concurrency: LINKS_AT_ONCE, discard: true },
    )
    yield* Effect.forEach(
      symbolicLinks,
      (link) =>
        fileSystem
          .readLink(link.from)
          .pipe(
            Effect.flatMap((target) => fileSystem.symlink(target, link.to)),
          ),
      { concurrency: LINKS_AT_ONCE, discard: true },
    )
    yield* Effect.forEach(
      folders.reverse(),
      (folder) =>
        fileSystem
          .stat(folder.from)
          .pipe(
            Effect.flatMap((info) =>
              fileSystem.chmod(folder.to, info.mode & 0o7777),
            ),
          ),
      { concurrency: LINKS_AT_ONCE, discard: true },
    )
  })
}

function copiedEntries(entries: ReadonlyArray<CopiedEntry>) {
  return Effect.forEach(
    entries,
    (entry) =>
      runCopy(
        process.platform === "darwin"
          ? ["-pR", entry.from, entry.to]
          : ["--archive", "--", entry.from, entry.to],
      ),
    { discard: true },
  )
}

function cloneOrCopy(
  entries: ReadonlyArray<CopiedEntry>,
  described: string,
  known: ReadonlyArray<FolderCount>,
  uncloneable: UncloneableTreeCopy,
) {
  return Effect.gen(function* () {
    const volume = yield* volumeOf(entries)
    if (volume === undefined || !volumesThatCannotClone.has(volume)) {
      const cloned = yield* cloningInTurn(
        volume,
        entries.map((entry) => entry.to),
        cloneEntries(entries, known),
      ).pipe(
        Effect.as(true),
        Effect.catch(() => Effect.succeed(false)),
      )
      if (cloned) return "cloned" satisfies TreeCopy
      yield* removedTargets(entries)
      if (volume !== undefined && !(yield* volumeClones(entries)))
        volumesThatCannotClone.add(volume)
      yield* Effect.logWarning(
        uncloneable === "link"
          ? `The filesystem holding ${described} cannot clone files, so Outer links its read-only files instead.`
          : `The filesystem holding ${described} cannot clone files, so Outer copies them in full.`,
      )
    }
    if (uncloneable === "link") {
      yield* linkedEntries(entries)
      return "linked" satisfies TreeCopy
    }
    yield* copiedEntries(entries)
    return "copied" satisfies TreeCopy
  })
}

export function cloneFiles(entries: ReadonlyArray<CopiedEntry>) {
  return cloneOrCopy(entries, entries[0]?.from ?? "a folder", [], "copy")
}

export function cloneFilesOnly(entries: ReadonlyArray<CopiedEntry>) {
  return Effect.gen(function* () {
    const volume = yield* volumeOf(entries)
    const refused = new Error(
      `The filesystem holding ${entries[0]?.from ?? "a folder"} cannot clone files, and these are never copied in full.`,
    )
    if (volume !== undefined && volumesThatCannotClone.has(volume))
      return yield* Effect.fail(refused)
    return yield* cloningInTurn(
      volume,
      entries.map((entry) => entry.to),
      cloneEntries(entries, []),
    ).pipe(
      Effect.catch(() =>
        removedTargets(entries).pipe(
          Effect.ignore,
          Effect.andThen(Effect.fail(refused)),
        ),
      ),
    )
  })
}

export function cloneTree(
  source: string,
  target: string,
  leaveOut: ReadonlyArray<string> = [],
  folderEntries: ReadonlyArray<FolderEntryCount> = [],
  uncloneable: UncloneableTreeCopy = "copy",
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const plan: LeavingOutPlan =
      leaveOut.length === 0
        ? { entries: [{ from: source, to: target }], directories: [] }
        : yield* planLeavingOut(
            source,
            target,
            new Set(leaveOut),
            foldersHolding(leaveOut),
          )
    const copied = yield* cloneOrCopy(
      plan.entries,
      source,
      folderEntries.map(
        (folder) =>
          [
            folder.path === "" ? source : path.join(source, folder.path),
            folder.entries,
          ] as const,
      ),
      uncloneable,
    )
    yield* Effect.forEach(
      [...plan.directories].reverse(),
      (directory) =>
        fileSystem
          .stat(directory.from)
          .pipe(
            Effect.flatMap((info) => fileSystem.chmod(directory.to, info.mode)),
          ),
      { discard: true },
    )
    return copied
  })
}
