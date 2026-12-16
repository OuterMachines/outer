import { programNoBinariesMessage } from "@outer/services/execution-surface/runtime"
import type { CoreToolPlace } from "@outer/tools/core"
import { Effect, FileSystem } from "effect"
import {
  Bash,
  type BashOptions,
  type FileContent,
  type FsStat,
  getCommandNames,
  type IFileSystem,
  MountableFs,
  OverlayFs,
  ReadWriteFs,
} from "just-bash"
import * as BunServices from "@outer/utils/bun-services"

const MACHINE_PROGRAM_DIRECTORIES: ReadonlySet<string> = new Set([
  "/usr/bin",
  "/bin",
])

const BUILT_IN_COMMANDS: ReadonlySet<string> = new Set(getCommandNames())

function builtInCommandFile(command: string) {
  return `#!/bin/bash\n# Built-in command: ${command}\n`
}

function directoryAndName(path: string) {
  const slash = path.lastIndexOf("/")
  return { directory: path.slice(0, slash), name: path.slice(slash + 1) }
}

function builtInCommand(path: string) {
  const { directory, name } = directoryAndName(path)
  return MACHINE_PROGRAM_DIRECTORIES.has(directory) &&
    BUILT_IN_COMMANDS.has(name)
    ? name
    : null
}

function machineCommand(name: string) {
  if (!name.includes("/")) return name
  const program = directoryAndName(name)
  return MACHINE_PROGRAM_DIRECTORIES.has(program.directory) &&
    program.name.length > 0
    ? program.name
    : null
}

function builtInCommandStat(command: string): FsStat {
  return {
    isFile: true,
    isDirectory: false,
    isSymbolicLink: false,
    mode: 0o755,
    size: builtInCommandFile(command).length,
    mtime: new Date(0),
  }
}

export type VirtualShellPlace = Pick<CoreToolPlace, "exec" | "writeStdin"> & {
  readonly readFolderFileBytes: (path: string) => Promise<Uint8Array>
  readonly finish: (beforeWrite: () => Promise<void>) => Promise<void>
  readonly readOnly: (request: {
    readonly command: string
    readonly cwd: string
  }) => Promise<{
    readonly stdout: string
    readonly stderr: string
    readonly exitCode: number
  }>
}

function readOnlyView(fs: IFileSystem): IFileSystem {
  const refuse = (change: string, path: string) =>
    Promise.reject(
      new Error(`EROFS: read-only file system, ${change} '${path}'`),
    )
  return {
    ...fs,
    writeFile: (path) => refuse("write", path),
    appendFile: (path) => refuse("append", path),
    mkdir: (path) => refuse("mkdir", path),
    createExclusive: (path) => refuse("write", path),
    rm: (path) => refuse("rm", path),
    cp: (_source, destination) => refuse("cp", destination),
    mv: (_source, destination) => refuse("mv", destination),
    chmod: (path) => refuse("chmod", path),
    symlink: (_target, linkPath) => refuse("symlink", linkPath),
    link: (_existing, newPath) => refuse("link", newPath),
    utimes: (path) => refuse("utimes", path),
  }
}

type FolderChange = (target: OverlayFs | ReadWriteFs) => Promise<void>

function ownedContent(content: FileContent): FileContent {
  return content instanceof Uint8Array ? content.slice() : content
}

function realPathOf(path: string) {
  return Effect.runPromise(
    FileSystem.FileSystem.pipe(
      Effect.flatMap((fileSystem) => fileSystem.realPath(path)),
      Effect.provide(BunServices.layer),
    ),
  )
}

export type VirtualShellView = {
  readonly mountPoint: string
  readonly root: string
  readonly writable: boolean
}

function makeDirectoryIn(path: string) {
  return Effect.runPromise(
    FileSystem.FileSystem.pipe(
      Effect.flatMap((fileSystem) =>
        fileSystem.makeDirectory(path, { recursive: true }),
      ),
      Effect.provide(BunServices.layer),
    ),
  )
}

function programFolderLayer(root: string, writable = true) {
  let opened: OverlayFs | null = null
  let opening: Promise<void> | null = null
  const open = () =>
    (opening ??= (writable ? makeDirectoryIn(root) : Promise.resolve())
      .then(() => realPathOf(root))
      .then((real) => {
        opened = new OverlayFs({
          root: real,
          mountPoint: "/",
          readOnly: !writable,
        })
      }))
  const current = () => {
    if (opened === null)
      throw new Error("The program's folder was read before it was opened.")
    return opened
  }
  const MAX_RECORDED_CHANGES = 10_000
  const MAX_RECORDED_CHANGE_BYTES = 64 * 1024 * 1024
  let changes: Array<FolderChange> = []
  let recordedBytes = 0
  const contentBytes = (value: FileContent) =>
    value instanceof Uint8Array ? value.byteLength : value.length
  const changing =
    <A extends ReadonlyArray<unknown>>(
      apply: (target: OverlayFs | ReadWriteFs, ...args: A) => Promise<void>,
      bytesOf: (...args: A) => number = () => 0,
    ) =>
    async (...args: A) => {
      const addedBytes = bytesOf(...args)
      if (
        changes.length >= MAX_RECORDED_CHANGES ||
        recordedBytes + addedBytes > MAX_RECORDED_CHANGE_BYTES
      ) {
        throw new Error(
          "The program exceeded the maximum buffered folder changes for one run.",
        )
      }
      await apply(current(), ...args)
      recordedBytes += addedBytes
      changes.push((target) => apply(target, ...args))
    }
  const inLayer = (path: string) => current().exists(path)
  const builtInOnly = async (path: string) => {
    const command = builtInCommand(path)
    return command !== null && !(await inLayer(path)) ? command : null
  }
  const statOf =
    (read: (path: string) => Promise<FsStat>) => async (path: string) => {
      const command = await builtInOnly(path)
      return command === null ? read(path) : builtInCommandStat(command)
    }
  const fs: IFileSystem = {
    readFile: async (path, options) => {
      const command = await builtInOnly(path)
      return command === null
        ? current().readFile(path, options)
        : builtInCommandFile(command)
    },
    readFileBuffer: async (path) => {
      const command = await builtInOnly(path)
      return command === null
        ? current().readFileBuffer(path)
        : new TextEncoder().encode(builtInCommandFile(command))
    },
    writeFile: changing(
      (target, path, content, options) =>
        target.writeFile(path, ownedContent(content), options),
      (_path, content) => contentBytes(content),
    ),
    appendFile: changing(
      (target, path, content, options) =>
        target.appendFile(path, ownedContent(content), options),
      (_path, content) => contentBytes(content),
    ),
    exists: async (path) => builtInCommand(path) !== null || inLayer(path),
    stat: statOf((path) => current().stat(path)),
    lstat: statOf((path) => current().lstat(path)),
    mkdir: changing((target, path, options) => target.mkdir(path, options)),
    createExclusive: changing((target, path, options) =>
      target.createExclusive(path, options),
    ),
    readdir: (path) => current().readdir(path),
    readdirWithFileTypes: (path) => current().readdirWithFileTypes(path),
    rm: changing((target, path, options) => target.rm(path, options)),
    cp: changing((target, from, to, options) => target.cp(from, to, options)),
    mv: changing((target, from, to) => target.mv(from, to)),
    resolvePath: (base, path) => current().resolvePath(base, path),
    getAllPaths: () => current().getAllPaths(),
    chmod: changing((target, path, mode) => target.chmod(path, mode)),
    symlink: changing((target, to, path) => target.symlink(to, path)),
    link: changing((target, from, to) => target.link(from, to)),
    readlink: (path) => current().readlink(path),
    realpath: async (path) =>
      (await builtInOnly(path)) === null ? current().realpath(path) : path,
    utimes: changing((target, path, atime, mtime) =>
      target.utimes(path, atime, mtime),
    ),
  }
  return {
    fs,
    open,
    finish: async (beforeWrite: () => Promise<void>) => {
      const kept = changes
      changes = []
      recordedBytes = 0
      opened = null
      opening = null
      if (kept.length === 0 || !writable) return
      await beforeWrite()
      const folder = new ReadWriteFs({ root: await realPathOf(root) })
      for (const change of kept) await change(folder)
    },
  }
}

function virtualPath(path: string) {
  return path.startsWith("/") ? path : `/${path}`
}

function runIn(input: {
  readonly fs: IFileSystem
  readonly command: string
  readonly cwd: string
  readonly stdin: string
  readonly env: Record<string, string> | undefined
  readonly signal: AbortSignal | undefined
}) {
  const stopped = new AbortController()
  let missing: string | null = null
  const options: BashOptions = {
    fs: input.fs,
    cwd: input.cwd,
    defenseInDepth: false,
    commandNotFound: (name) => {
      const command = machineCommand(name)
      if (command === null) return undefined
      missing ??= command
      stopped.abort()
      return {
        stdout: "",
        stderr: `${programNoBinariesMessage(command)}\n`,
        exitCode: 127,
      }
    },
  }
  if (input.env !== undefined) options.env = input.env
  return new Bash(options)
    .exec(input.command, {
      cwd: input.cwd,
      stdin: input.stdin,
      signal:
        input.signal === undefined
          ? stopped.signal
          : AbortSignal.any([stopped.signal, input.signal]),
    })
    .then((result) =>
      missing === null
        ? {
            stdout: result.stdout,
            stderr: result.stderr,
            exitCode: result.exitCode,
          }
        : {
            stdout: result.stdout,
            stderr: `${programNoBinariesMessage(missing)}\n`,
            exitCode: 127,
          },
    )
}

function viewedFolder(root: string, views: ReadonlyArray<VirtualShellView>) {
  const base = programFolderLayer(root)
  const mounted = views.map((view) => ({
    mountPoint: view.mountPoint,
    layer: programFolderLayer(view.root, view.writable),
  }))
  const within = (outer: string, inner: string) => inner.startsWith(`${outer}/`)
  const topLevel = mounted.filter(
    (view) =>
      !mounted.some((other) => within(other.mountPoint, view.mountPoint)),
  )
  const viewFs = (
    view: (typeof mounted)[number],
    seen: (fs: IFileSystem) => IFileSystem,
  ): IFileSystem => {
    const inner = mounted.filter((other) =>
      within(view.mountPoint, other.mountPoint),
    )
    return inner.length === 0
      ? seen(view.layer.fs)
      : new MountableFs({
          base: seen(view.layer.fs),
          mounts: inner.map((other) => ({
            mountPoint: other.mountPoint.slice(view.mountPoint.length),
            filesystem: seen(other.layer.fs),
          })),
        })
  }
  const mountedOver = (seen: (fs: IFileSystem) => IFileSystem): IFileSystem =>
    topLevel.length === 0
      ? seen(base.fs)
      : new MountableFs({
          base: seen(base.fs),
          mounts: topLevel.map((view) => ({
            mountPoint: view.mountPoint,
            filesystem: viewFs(view, seen),
          })),
        })
  return {
    fs: mountedOver((fs) => fs),
    readOnlyFs: mountedOver(readOnlyView),
    open: () =>
      Promise.all(
        [base, ...mounted.map((view) => view.layer)].map((layer) =>
          layer.open(),
        ),
      ).then(() => undefined),
    finish: async (beforeWrite: () => Promise<void>) => {
      let written = false
      const once = async () => {
        if (written) return
        written = true
        await beforeWrite()
      }
      await base.finish(once)
      for (const view of mounted) await view.layer.finish(once)
    },
  }
}

export function createVirtualShellPlace(input: {
  readonly root: string
  readonly views: ReadonlyArray<VirtualShellView>
}): VirtualShellPlace {
  const folder = viewedFolder(input.root, input.views)
  return {
    exec: async (request, cancellation) => {
      if (request.tty === true)
        throw new Error(
          "This place has only built-in commands and no terminal, so a command cannot run with tty.",
        )
      await folder.open()
      const timeoutMs =
        typeof request.timeoutMs === "number" &&
        Number.isFinite(request.timeoutMs) &&
        request.timeoutMs > 0
          ? Math.trunc(request.timeoutMs)
          : undefined
      let timedOut = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let signal = cancellation?.signal
      if (timeoutMs !== undefined) {
        const timeoutController = new AbortController()
        timer = setTimeout(() => {
          timedOut = true
          timeoutController.abort()
        }, timeoutMs)
        signal =
          signal === undefined
            ? timeoutController.signal
            : AbortSignal.any([signal, timeoutController.signal])
      }
      try {
        const result = await runIn({
          fs: folder.fs,
          command: request.command,
          cwd: "/",
          stdin: request.stdin ?? "",
          env: request.env,
          signal,
        })
        if (timedOut && timeoutMs !== undefined) {
          const notice = `Command timed out after ${String(timeoutMs)}ms.`
          return {
            stdout: result.stdout,
            stderr: result.stderr ? `${result.stderr}\n${notice}` : notice,
            exitCode: null,
            running: false,
            timedOut: true,
          }
        }
        return { ...result, running: false }
      } catch (cause) {
        if (
          timedOut &&
          timeoutMs !== undefined &&
          !cancellation?.signal?.aborted
        )
          return {
            stdout: "",
            stderr: `Command timed out after ${String(timeoutMs)}ms.`,
            exitCode: null,
            running: false,
            timedOut: true,
          }
        throw cause
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    },
    readOnly: async (request) => {
      await folder.open()
      return runIn({
        fs: folder.readOnlyFs,
        command: request.command,
        cwd: request.cwd,
        stdin: "",
        env: undefined,
        signal: undefined,
      }).catch((cause: unknown) => ({
        stdout: "",
        stderr: `${cause instanceof Error ? cause.message : String(cause)}\n`,
        exitCode: 1,
      }))
    },
    writeStdin: async () => {
      throw new Error("The virtual sandbox keeps no running command.")
    },
    readFolderFileBytes: async (path) => {
      await folder.open()
      return folder.fs.readFileBuffer(virtualPath(path))
    },
    finish: folder.finish,
  }
}
