import { createHash, randomUUID } from "node:crypto"
import {
  closeSync,
  constants,
  copyFileSync,
  fchmodSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  renameSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import { Data, Effect, Predicate } from "effect"

export type TaskCopyEntryKind = "link" | "file" | "directory" | "other"

export type TaskCopyEntry =
  | { readonly state: "missing" }
  | { readonly state: "file" | "directory"; readonly path: string }
  | {
      readonly state: "blocked"
      readonly path: string
      readonly by: Exclude<TaskCopyEntryKind, "directory">
    }

export type HeldTaskCopyEntry = Exclude<
  TaskCopyEntry,
  { readonly state: "missing" }
>

export class TaskCopyEntryError extends Data.TaggedError("TaskCopyEntryError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

type PinnedDirectory = {
  readonly descriptor: number
  readonly at: string
}

type Step =
  | { readonly kind: "missing" }
  | { readonly kind: "directory"; readonly directory: PinnedDirectory }
  | { readonly kind: Exclude<TaskCopyEntryKind, "directory"> }

const OPEN_DIRECTORY =
  constants.O_RDONLY |
  constants.O_DIRECTORY |
  constants.O_NOFOLLOW |
  constants.O_NONBLOCK
const OPEN_TO_READ =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const OPEN_TO_CREATE =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_EXCL |
  constants.O_NOFOLLOW

const LINK_NOT_FOLLOWED = new Set(["ELOOP", "EMLINK"])
const NOT_A_DIRECTORY_HERE = new Set([...LINK_NOT_FOLLOWED, "ENOTDIR"])

const missing: TaskCopyEntry = { state: "missing" }

function codeOf(cause: unknown) {
  return cause instanceof Error &&
    "code" in cause &&
    Predicate.isString(cause.code)
    ? cause.code
    : null
}

function pinned(descriptor: number): PinnedDirectory {
  if (process.platform === "linux")
    return { descriptor, at: `/proc/self/fd/${descriptor}` }
  if (process.platform !== "darwin")
    throw new Error(
      `A Task copy entry cannot be opened by descriptor on ${process.platform}.`,
    )
  const held = fstatSync(descriptor, { bigint: true })
  const at = `/.vol/${held.dev}/${held.ino}`
  if (statSync(at, { bigint: true }).ino !== held.ino)
    throw new Error(
      "This volume does not open a directory by its descriptor, so a Task copy entry on it is left alone.",
    )
  return { descriptor, at }
}

function pinnedOrClosed(descriptor: number) {
  try {
    return pinned(descriptor)
  } catch (cause) {
    closeSync(descriptor)
    throw cause
  }
}

function entryAt(directory: PinnedDirectory, name: string) {
  if (name === "" || name === "." || name === ".." || name.includes("/"))
    throw new Error(`A Task copy entry is named by one path segment: ${name}`)
  return `${directory.at}/${name}`
}

function kindAt(directory: PinnedDirectory, name: string) {
  try {
    const held = lstatSync(entryAt(directory, name))
    if (held.isSymbolicLink()) return "link" as const
    if (held.isDirectory()) return "directory" as const
    return held.isFile() ? ("file" as const) : ("other" as const)
  } catch (cause) {
    if (codeOf(cause) === "ENOENT") return "missing" as const
    throw cause
  }
}

function heldAs(
  path: string,
  kind: TaskCopyEntryKind | "missing",
): TaskCopyEntry {
  if (kind === "missing") return missing
  return kind === "file" || kind === "directory"
    ? { state: kind, path }
    : { state: "blocked", path, by: kind }
}

function stepInto(directory: PinnedDirectory, name: string): Step {
  try {
    return {
      kind: "directory",
      directory: pinnedOrClosed(
        openSync(entryAt(directory, name), OPEN_DIRECTORY),
      ),
    }
  } catch (cause) {
    const code = codeOf(cause)
    if (code === "ENOENT") return { kind: "missing" }
    if (code === null || !NOT_A_DIRECTORY_HERE.has(code)) throw cause
  }
  const kind = kindAt(directory, name)
  return kind === "directory" ? { kind: "other" } : { kind }
}

function openedRoot(root: string) {
  try {
    return pinnedOrClosed(
      openSync(root, constants.O_RDONLY | constants.O_DIRECTORY),
    )
  } catch (cause) {
    if (codeOf(cause) === "ENOENT") return null
    throw cause
  }
}

function removeIn(directory: PinnedDirectory, name: string) {
  const step = stepInto(directory, name)
  if (step.kind === "missing") return
  if (step.kind !== "directory") {
    unlinkSync(entryAt(directory, name))
    return
  }
  try {
    for (const child of readdirSync(step.directory.at))
      removeIn(step.directory, child)
  } finally {
    closeSync(step.directory.descriptor)
  }
  rmdirSync(entryAt(directory, name))
}

function withParent<A>(
  input: {
    readonly root: string
    readonly relative: string
    readonly makeParents?: boolean
  },
  onStopped: (stopped: TaskCopyEntry) => A,
  onParent: (parent: PinnedDirectory, name: string) => A,
): A {
  if (input.makeParents === true) mkdirSync(input.root, { recursive: true })
  const root = openedRoot(input.root)
  if (root === null) return onStopped(missing)
  const segments = input.relative.split("/")
  const opened = [root]
  try {
    let parent = root
    for (const [index, segment] of segments.slice(0, -1).entries()) {
      let step = stepInto(parent, segment)
      if (input.makeParents === true && step.kind !== "directory") {
        if (step.kind !== "missing") unlinkSync(entryAt(parent, segment))
        mkdirSync(entryAt(parent, segment))
        step = stepInto(parent, segment)
      }
      if (step.kind !== "directory")
        return onStopped(
          heldAs(segments.slice(0, index + 1).join("/"), step.kind),
        )
      opened.push(step.directory)
      parent = step.directory
    }
    return onParent(parent, segments.at(-1) ?? "")
  } finally {
    for (const directory of opened) closeSync(directory.descriptor)
  }
}

function attempted<A>(message: string, act: () => A) {
  return Effect.try({
    try: act,
    catch: (cause) => new TaskCopyEntryError({ message, cause }),
  })
}

export function taskCopyEntry(input: {
  readonly root: string
  readonly relative: string
}) {
  return attempted(
    `The entry ${input.relative} of a Task's folder copy could not be read.`,
    () =>
      withParent(
        input,
        (stopped) => stopped,
        (parent, name) => heldAs(input.relative, kindAt(parent, name)),
      ),
  )
}

type TaskCopyText = {
  readonly text: string | null
  readonly inTheWay: HeldTaskCopyEntry | null
}

function noTextBecause(entry: TaskCopyEntry): TaskCopyText {
  return { text: null, inTheWay: entry.state === "missing" ? null : entry }
}

export function readTaskCopyText(input: {
  readonly root: string
  readonly relative: string
}) {
  return attempted(
    `The file ${input.relative} of a Task's folder copy could not be read.`,
    () =>
      withParent(input, noTextBecause, (parent, name): TaskCopyText => {
        let descriptor: number
        try {
          descriptor = openSync(entryAt(parent, name), OPEN_TO_READ)
        } catch (cause) {
          const code = codeOf(cause)
          if (code === "ENOENT") return noTextBecause(missing)
          if (code !== null && LINK_NOT_FOLLOWED.has(code))
            return noTextBecause(heldAs(input.relative, "link"))
          const kind = kindAt(parent, name)
          if (kind === "file" || kind === "directory") throw cause
          return noTextBecause(heldAs(input.relative, kind))
        }
        try {
          const held = fstatSync(descriptor)
          if (held.isFile() && held.nlink > 1)
            return noTextBecause(heldAs(input.relative, "link"))
          if (held.isFile())
            return { text: readFileSync(descriptor, "utf8"), inTheWay: null }
          return noTextBecause(
            heldAs(input.relative, held.isDirectory() ? "directory" : "other"),
          )
        } finally {
          closeSync(descriptor)
        }
      }),
  )
}

export function readTaskCopyBytes(input: {
  readonly root: string
  readonly relative: string
}) {
  return attempted(
    `The file ${input.relative} of a Task's folder copy could not be read.`,
    () =>
      withParent<Uint8Array | null>(
        input,
        () => null,
        (parent, name) => {
          const held = heldBytes(parent, name)
          return held === null ? null : new Uint8Array(held)
        },
      ),
  )
}

export function removeTaskCopyEntry(input: {
  readonly root: string
  readonly relative: string
}) {
  return attempted(
    `The entry ${input.relative} of a Task's folder copy could not be removed.`,
    () =>
      withParent<TaskCopyEntry>(
        input,
        (stopped) =>
          stopped.state === "blocked"
            ? withParent(
                { root: input.root, relative: stopped.path },
                (again) => again,
                (parent, name) => {
                  removeIn(parent, name)
                  return stopped
                },
              )
            : stopped,
        (parent, name) => {
          const held = heldAs(input.relative, kindAt(parent, name))
          removeIn(parent, name)
          return held
        },
      ),
  )
}

export function writeTaskCopyText(input: {
  readonly root: string
  readonly relative: string
  readonly text: string
}) {
  return writeTaskCopyFile({
    root: input.root,
    relative: input.relative,
    content: input.text,
  })
}

export function writeTaskCopyFile(input: {
  readonly root: string
  readonly relative: string
  readonly content: string | Uint8Array
  readonly mode?: number
}) {
  return attempted(
    `The file ${input.relative} of a Task's folder copy could not be written.`,
    () =>
      withParent(
        { ...input, makeParents: true },
        (stopped) => {
          throw new Error(
            `The directory of ${input.relative} could not be made: something ${stopped.state} is in its place.`,
          )
        },
        (parent, name) => {
          removeIn(parent, name)
          const descriptor = openSync(
            entryAt(parent, name),
            OPEN_TO_CREATE,
            input.mode ?? 0o644,
          )
          try {
            if (input.mode !== undefined) fchmodSync(descriptor, input.mode)
            writeFileSync(descriptor, input.content)
          } finally {
            closeSync(descriptor)
          }
        },
      ),
  )
}

export function writeTaskCopyLink(input: {
  readonly root: string
  readonly relative: string
  readonly target: string
}) {
  return attempted(
    `The link ${input.relative} of a Task's folder copy could not be written.`,
    () =>
      withParent(
        { ...input, makeParents: true },
        (stopped) => {
          throw new Error(
            `The directory of ${input.relative} could not be made: something ${stopped.state} is in its place.`,
          )
        },
        (parent, name) => {
          removeIn(parent, name)
          symlinkSync(input.target, entryAt(parent, name))
        },
      ),
  )
}

function asideName(name: string, ordinal: number) {
  const dot = name.lastIndexOf(".")
  return dot <= 0
    ? `${name}-${ordinal}`
    : `${name.slice(0, dot)}-${ordinal}${name.slice(dot)}`
}

function heldBytes(parent: PinnedDirectory, name: string) {
  let descriptor: number
  try {
    descriptor = openSync(entryAt(parent, name), OPEN_TO_READ)
  } catch {
    return null
  }
  try {
    const held = fstatSync(descriptor)
    return held.isFile() && held.nlink === 1 ? readFileSync(descriptor) : null
  } finally {
    closeSync(descriptor)
  }
}

export function placeTaskCopyFile(input: {
  readonly root: string
  readonly relative: string
  readonly bytes: Uint8Array
}) {
  return attempted(
    `The file ${input.relative} of a Task's folder copy could not be placed.`,
    () =>
      withParent<{ readonly movedAside: string | null }>(
        { ...input, makeParents: true },
        (stopped) => {
          throw new Error(
            `The directory of ${input.relative} could not be made: something ${stopped.state} is in its place.`,
          )
        },
        (parent, name) => {
          let movedAside: string | null = null
          const kind = kindAt(parent, name)
          if (kind === "file") {
            const held = heldBytes(parent, name)
            if (held !== null && Buffer.from(input.bytes).equals(held))
              return { movedAside }
            if (held === null) removeIn(parent, name)
            else {
              let ordinal = 2
              while (kindAt(parent, asideName(name, ordinal)) !== "missing")
                ordinal += 1
              movedAside = asideName(name, ordinal)
              renameSync(entryAt(parent, name), entryAt(parent, movedAside))
            }
          } else if (kind !== "missing") removeIn(parent, name)
          const descriptor = openSync(
            entryAt(parent, name),
            OPEN_TO_CREATE,
            0o644,
          )
          try {
            writeFileSync(descriptor, input.bytes)
          } finally {
            closeSync(descriptor)
          }
          return { movedAside }
        },
      ),
  )
}

const COMPARED_BLOCK_BYTES = 1_048_576

function heldSameAs(
  parent: PinnedDirectory,
  name: string,
  source: string,
  sizeBytes: number,
) {
  let held: number
  try {
    held = openSync(entryAt(parent, name), OPEN_TO_READ)
  } catch {
    return null
  }
  try {
    const stat = fstatSync(held)
    if (!stat.isFile() || stat.nlink !== 1) return null
    if (stat.size !== sizeBytes) return false
    const original = openSync(source, OPEN_TO_READ)
    try {
      const heldBlock = Buffer.alloc(COMPARED_BLOCK_BYTES)
      const originalBlock = Buffer.alloc(COMPARED_BLOCK_BYTES)
      let position = 0
      while (position < sizeBytes) {
        const length = Math.min(COMPARED_BLOCK_BYTES, sizeBytes - position)
        const heldRead = readSync(held, heldBlock, 0, length, position)
        const originalRead = readSync(
          original,
          originalBlock,
          0,
          length,
          position,
        )
        if (
          heldRead !== length ||
          originalRead !== length ||
          !heldBlock
            .subarray(0, length)
            .equals(originalBlock.subarray(0, length))
        )
          return false
        position += length
      }
      return true
    } finally {
      closeSync(original)
    }
  } finally {
    closeSync(held)
  }
}

export function taskCopyFileSha256(input: {
  readonly root: string
  readonly relative: string
  readonly sizeBytes: number
}) {
  return attempted(
    `The file ${input.relative} of a Task's folder copy could not be read.`,
    () =>
      withParent<string | null>(
        input,
        () => null,
        (parent, name) => {
          let descriptor: number
          try {
            descriptor = openSync(entryAt(parent, name), OPEN_TO_READ)
          } catch {
            return null
          }
          try {
            const held = fstatSync(descriptor)
            if (
              !held.isFile() ||
              held.nlink !== 1 ||
              held.size !== input.sizeBytes
            )
              return null
            const hash = createHash("sha256")
            const block = Buffer.alloc(COMPARED_BLOCK_BYTES)
            let position = 0
            while (position < input.sizeBytes) {
              const read = readSync(
                descriptor,
                block,
                0,
                Math.min(COMPARED_BLOCK_BYTES, input.sizeBytes - position),
                position,
              )
              if (read === 0) return null
              hash.update(block.subarray(0, read))
              position += read
            }
            return `sha256:${hash.digest("hex")}`
          } finally {
            closeSync(descriptor)
          }
        },
      ),
  )
}

const NOT_LINKABLE_HERE = new Set([
  "EXDEV",
  "EPERM",
  "EMLINK",
  "ENOTSUP",
  "EOPNOTSUPP",
])

function linkedInPlace(source: string, target: string) {
  try {
    linkSync(source, target)
  } catch (cause) {
    if (NOT_LINKABLE_HERE.has(codeOf(cause) ?? "")) return false
    throw cause
  }
  unlinkSync(source)
  return true
}

export function placeTaskCopyFileFrom(input: {
  readonly root: string
  readonly relative: string
  readonly source: string
  readonly sizeBytes: number
  readonly moving?: boolean
}) {
  return attempted(
    `The file ${input.relative} of a Task's folder copy could not be placed.`,
    () =>
      withParent<{ readonly movedAside: string | null }>(
        { ...input, makeParents: true },
        (stopped) => {
          throw new Error(
            `The directory of ${input.relative} could not be made: something ${stopped.state} is in its place.`,
          )
        },
        (parent, name) => {
          let movedAside: string | null = null
          const kind = kindAt(parent, name)
          if (kind === "file") {
            const same = heldSameAs(parent, name, input.source, input.sizeBytes)
            if (same === true) return { movedAside }
            if (same === null) removeIn(parent, name)
            else {
              let ordinal = 2
              while (kindAt(parent, asideName(name, ordinal)) !== "missing")
                ordinal += 1
              movedAside = asideName(name, ordinal)
              renameSync(entryAt(parent, name), entryAt(parent, movedAside))
            }
          } else if (kind !== "missing") removeIn(parent, name)
          if (
            input.moving !== true ||
            !linkedInPlace(input.source, entryAt(parent, name))
          )
            copyFileSync(
              input.source,
              entryAt(parent, name),
              constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
            )
          const placed = openSync(entryAt(parent, name), OPEN_TO_READ)
          try {
            fchmodSync(placed, 0o644)
          } finally {
            closeSync(placed)
          }
          return { movedAside }
        },
      ),
  )
}

export function makeTaskCopyDirectory(input: {
  readonly root: string
  readonly relative: string
}) {
  return attempted(
    `The directory ${input.relative} of a Task's folder copy could not be made.`,
    () =>
      withParent(
        {
          root: input.root,
          relative: `${input.relative}/.`,
          makeParents: true,
        },
        () => undefined,
        () => undefined,
      ),
  )
}

export function replaceTaskCopyFile(input: {
  readonly root: string
  readonly relative: string
  readonly bytes: Uint8Array
  readonly makeParents?: boolean
}) {
  return attempted(
    `The file ${input.relative} of a Task's folder copy could not be replaced.`,
    () =>
      withParent(
        { ...input, makeParents: input.makeParents === true },
        (stopped) => {
          throw new Error(
            `The folder of ${input.relative} is not a folder in the copy itself: something ${stopped.state} is in its place.`,
          )
        },
        (parent, name) => {
          const staged = `.outer-${randomUUID()}`
          const descriptor = openSync(
            entryAt(parent, staged),
            OPEN_TO_CREATE,
            0o644,
          )
          try {
            writeFileSync(descriptor, input.bytes)
          } finally {
            closeSync(descriptor)
          }
          try {
            renameSync(entryAt(parent, staged), entryAt(parent, name))
          } catch (cause) {
            unlinkSync(entryAt(parent, staged))
            throw cause
          }
        },
      ),
  )
}

export type TaskCopyStamp = {
  readonly device: string
  readonly inode: string
  readonly size: string
  readonly modified: string
}

export type TaskCopyContent =
  | { readonly kind: "absent" }
  | { readonly kind: "directory" }
  | { readonly kind: "symlink"; readonly target: string }
  | {
      readonly kind: "file"
      readonly bytes: Uint8Array
      readonly executable: boolean
      readonly stamp: TaskCopyStamp
    }
  | { readonly kind: "blocked"; readonly at: string }

function stampOf(descriptor: number): TaskCopyStamp {
  const held = fstatSync(descriptor, { bigint: true })
  return {
    device: String(held.dev),
    inode: String(held.ino),
    size: String(held.size),
    modified: String(held.mtimeNs),
  }
}

function sameStamp(left: TaskCopyStamp, right: TaskCopyStamp) {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.size === right.size &&
    left.modified === right.modified
  )
}

export function taskCopyContent(input: {
  readonly root: string
  readonly relative: string
}) {
  return attempted(`${input.relative} could not be read.`, () =>
    withParent<TaskCopyContent>(
      input,
      (stopped) =>
        stopped.state === "missing"
          ? { kind: "absent" }
          : { kind: "blocked", at: stopped.path },
      (parent, name) => {
        const kind = kindAt(parent, name)
        if (kind === "missing") return { kind: "absent" }
        if (kind === "directory") return { kind: "directory" }
        if (kind === "link")
          return {
            kind: "symlink",
            target: readlinkSync(entryAt(parent, name)),
          }
        if (kind === "other")
          throw new Error(
            `${input.relative} is not a file, a folder or a link.`,
          )
        const descriptor = openSync(entryAt(parent, name), OPEN_TO_READ)
        try {
          return {
            kind: "file",
            bytes: new Uint8Array(readFileSync(descriptor)),
            executable: (fstatSync(descriptor).mode & 0o111) !== 0,
            stamp: stampOf(descriptor),
          }
        } finally {
          closeSync(descriptor)
        }
      },
    ),
  )
}

export function holdTaskCopyFile(input: {
  readonly root: string
  readonly relative: string
  readonly stamp: TaskCopyStamp
  readonly to: string
}) {
  return attempted(`${input.relative} could not be set aside.`, () =>
    withParent(
      input,
      () => {
        throw new Error(`${input.relative} changed while it was set aside.`)
      },
      (parent, name) => {
        const descriptor = openSync(entryAt(parent, name), OPEN_TO_READ)
        try {
          if (!sameStamp(stampOf(descriptor), input.stamp))
            throw new Error(`${input.relative} changed while it was set aside.`)
          if (linkedOrNot(entryAt(parent, name), input.to)) {
            const linked = lstatSync(input.to, { bigint: true })
            if (
              String(linked.dev) === input.stamp.device &&
              String(linked.ino) === input.stamp.inode
            )
              return
            unlinkSync(input.to)
            throw new Error(`${input.relative} changed while it was set aside.`)
          }
          const held = openSync(
            input.to,
            OPEN_TO_CREATE,
            fstatSync(descriptor).mode & 0o777,
          )
          try {
            writeFileSync(held, readFileSync(descriptor))
          } finally {
            closeSync(held)
          }
        } finally {
          closeSync(descriptor)
        }
      },
    ),
  )
}

function linkedOrNot(source: string, target: string) {
  try {
    linkSync(source, target)
    return true
  } catch (cause) {
    if (NOT_LINKABLE_HERE.has(codeOf(cause) ?? "")) return false
    throw cause
  }
}

export function holdTaskCopyDirectory(input: {
  readonly root: string
  readonly relative: string
  readonly to: string
}) {
  return attempted(`${input.relative} could not be set aside.`, () =>
    withParent(
      input,
      () => {
        throw new Error(`${input.relative} changed while it was set aside.`)
      },
      (parent, name) => {
        if (kindAt(parent, name) !== "directory")
          throw new Error(`${input.relative} changed while it was set aside.`)
        renameSync(entryAt(parent, name), input.to)
      },
    ),
  )
}

export function moveIntoTaskCopy(input: {
  readonly root: string
  readonly relative: string
  readonly from: string
}) {
  return attempted(`${input.relative} could not be put in place.`, () =>
    withParent(
      { ...input, makeParents: true },
      (stopped) => {
        throw new Error(
          `The folder of ${input.relative} could not be made: something ${stopped.state} is in its place.`,
        )
      },
      (parent, name) => {
        const coming = lstatSync(input.from)
        const there = kindAt(parent, name)
        if (
          there === "directory" ||
          (coming.isDirectory() && there !== "missing")
        )
          removeIn(parent, name)
        if (there === "file" && coming.isFile()) {
          const held = lstatSync(entryAt(parent, name))
          if (held.ino === coming.ino && held.dev === coming.dev) {
            unlinkSync(input.from)
            return
          }
        }
        try {
          renameSync(input.from, entryAt(parent, name))
        } catch (cause) {
          if (codeOf(cause) !== "EXDEV" || !coming.isFile()) throw cause
          const staged = `.outer-${randomUUID()}`
          copyFileSync(
            input.from,
            entryAt(parent, staged),
            constants.COPYFILE_EXCL,
          )
          renameSync(entryAt(parent, staged), entryAt(parent, name))
          unlinkSync(input.from)
        }
      },
    ),
  )
}

export function linkInTaskCopy(input: {
  readonly root: string
  readonly relative: string
  readonly target: string
}) {
  return attempted(`${input.relative} could not be put in place.`, () =>
    withParent(
      { ...input, makeParents: true },
      (stopped) => {
        throw new Error(
          `The folder of ${input.relative} could not be made: something ${stopped.state} is in its place.`,
        )
      },
      (parent, name) => {
        removeIn(parent, name)
        symlinkSync(input.target, entryAt(parent, name))
      },
    ),
  )
}

export function removeEmptyTaskCopyDirectory(input: {
  readonly root: string
  readonly relative: string
}) {
  return attempted(
    `The emptied folder ${input.relative} could not be removed.`,
    () =>
      withParent(
        input,
        () => false,
        (parent, name) => {
          if (kindAt(parent, name) !== "directory") return false
          try {
            rmdirSync(entryAt(parent, name))
            return true
          } catch (cause) {
            const code = codeOf(cause)
            if (code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOENT")
              return false
            throw cause
          }
        },
      ),
  )
}

function copyOut(directory: PinnedDirectory, name: string, to: string) {
  const step = stepInto(directory, name)
  if (step.kind === "missing") return
  if (step.kind === "directory") {
    mkdirSync(to)
    try {
      for (const child of readdirSync(step.directory.at))
        copyOut(step.directory, child, `${to}/${child}`)
    } finally {
      closeSync(step.directory.descriptor)
    }
    return
  }
  if (step.kind !== "file") return
  const descriptor = openSync(entryAt(directory, name), OPEN_TO_READ)
  try {
    const held = openSync(
      to,
      OPEN_TO_CREATE,
      fstatSync(descriptor).mode & 0o777,
    )
    try {
      writeFileSync(held, readFileSync(descriptor))
    } finally {
      closeSync(held)
    }
  } finally {
    closeSync(descriptor)
  }
}

export function copyOutOfTaskCopy(input: {
  readonly root: string
  readonly relative: string
  readonly to: string
}) {
  return attempted(`${input.relative} could not be set aside.`, () =>
    withParent(
      input,
      () => undefined,
      (parent, name) => copyOut(parent, name, input.to),
    ),
  )
}

export function removeAccountCopyDirectory(copy: string) {
  return removeTaskCopyEntry({ root: copy, relative: ACCOUNT_COPY_DIRECTORY })
}

export function removeStrayTaskCopyEntries(input: {
  readonly root: string
  readonly under: string
  readonly files: ReadonlyArray<string>
}) {
  const known = new Set(input.files)
  const directories = new Set(
    input.files.flatMap((file) =>
      file
        .split("/")
        .slice(0, -1)
        .map((_, index, parents) => parents.slice(0, index + 1).join("/")),
    ),
  )
  const swept = (
    directory: PinnedDirectory,
    relative: string,
  ): ReadonlyArray<HeldTaskCopyEntry> =>
    readdirSync(directory.at)
      .sort()
      .flatMap((name): ReadonlyArray<HeldTaskCopyEntry> => {
        const path = relative === "" ? name : `${relative}/${name}`
        if (known.has(path)) return []
        if (!directories.has(path)) {
          const held = heldAs(path, kindAt(directory, name))
          removeIn(directory, name)
          return held.state === "missing" ? [] : [held]
        }
        const step = stepInto(directory, name)
        if (step.kind !== "directory") return []
        try {
          return swept(step.directory, path)
        } finally {
          closeSync(step.directory.descriptor)
        }
      })
  return attempted(
    `The entries beside the files under ${input.under} of a Task's folder copy could not be removed.`,
    () =>
      withParent<ReadonlyArray<HeldTaskCopyEntry>>(
        { root: input.root, relative: input.under },
        () => [],
        (parent, name) => {
          const step = stepInto(parent, name)
          if (step.kind !== "directory") return []
          try {
            return swept(step.directory, "")
          } finally {
            closeSync(step.directory.descriptor)
          }
        },
      ),
  )
}

export function readTaskCopyChunk(input: {
  readonly root: string
  readonly relative: string
  readonly offset: number
  readonly length: number
}) {
  return attempted(
    `The file ${input.relative} of a Task's folder copy could not be read.`,
    () =>
      withParent(
        input,
        () => null,
        (parent, name) => {
          const descriptor = openSync(entryAt(parent, name), OPEN_TO_READ)
          try {
            const held = fstatSync(descriptor)
            if (!held.isFile() || held.nlink !== 1) return null
            const revision = [
              held.dev,
              held.ino,
              held.size,
              held.mtimeMs,
              held.ctimeMs,
            ].join(":")
            const bytes = new Uint8Array(
              Math.min(input.length, Math.max(0, held.size - input.offset)),
            )
            const read = readSync(
              descriptor,
              bytes,
              0,
              bytes.length,
              input.offset,
            )
            const after = fstatSync(descriptor)
            if (
              [
                after.dev,
                after.ino,
                after.size,
                after.mtimeMs,
                after.ctimeMs,
              ].join(":") !== revision
            )
              throw new Error(
                `The file ${input.relative} changed while it was being read.`,
              )
            return {
              bytes: bytes.subarray(0, read),
              revision,
              sizeBytes: held.size,
            }
          } finally {
            closeSync(descriptor)
          }
        },
      ),
  )
}
