import { jobGpuPciAttributes } from "#services/host-process/job-gpu"
import { userInfo } from "node:os"
import type { HostProcessLaunchWrapper } from "#services/host-process/launcher"
import { hostDesktopSession } from "#services/host-process/desktop-session"
import { hostPlaceTarget } from "#services/host-process/profile"
import { resolveHostLoginAccount } from "#services/execution-host/host-login-account"
import { openSandboxBridge } from "#services/host-process/sandbox-bridge"
import { spawn } from "@outer/process-environment/native"
import { linuxLandlockAbi } from "#services/host-process/kernel"
import { gatewayPlacesFolders } from "#services/host-process/local-places"
import type {
  HostExecCommandRules,
  HostExecServer,
} from "#services/host-process/exec-server"
import type { RuntimeExecutableApi } from "#services/runtime-executable/service"
import {
  closedSeatbeltGrants,
  SEATBELT_EXECUTABLE,
  seatbeltProfile,
  unwritableWithin,
} from "@outer/process-environment/seatbelt"
import {
  Data,
  Effect,
  FileSystem,
  Option,
  Path,
  Result,
  Schema,
  Scope,
} from "effect"
import type {
  PlaceError,
  PlaceMcpServerStart,
  PlaceReach,
  PlaceServerKeep,
} from "#services/place/service"
import {
  keptSandbox,
  withoutPrivileges,
} from "#services/host-process/sandbox-keeper"
import { PLACE_SERVER_UNKEPT_ENVIRONMENT } from "@outer/gate/contracts/place-server"
import {
  TASK_EXTRA,
  TASK_PROCESSOR,
  TASK_WORKSPACE,
} from "@outer/gate/contracts/space-folders"

export const HostSandboxRulesSchema = Schema.Struct({
  jobRenderMinor: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 128, maximum: 255 })),
  ),
  profile: Schema.Literals(["yours", "sandboxed"]),
  taskFolder: Schema.NonEmptyString,
  laidOutFolders: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  laidOutBelow: Schema.optional(
    Schema.Array(
      Schema.Struct({
        folder: Schema.NonEmptyString,
        inside: Schema.Array(Schema.NonEmptyString),
      }),
    ),
  ),
  readViews: Schema.Array(Schema.NonEmptyString),
  unwritableNamesBelow: Schema.optional(
    Schema.Array(
      Schema.Struct({
        folder: Schema.NonEmptyString,
        names: Schema.Array(Schema.NonEmptyString),
      }),
    ),
  ),
  sharedWritePaths: Schema.Array(Schema.NonEmptyString),
  network: Schema.Literals(["allowed", "denied"]),
  modelEndpointPort: Schema.NullOr(Schema.Int),
  localHttpPorts: Schema.optional(
    Schema.Array(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
    ).check(Schema.isMaxLength(64)),
  ),
  outboundEndpoints: Schema.optional(
    Schema.Array(
      Schema.Struct({
        address: Schema.NonEmptyString,
        port: Schema.Int.check(
          Schema.isBetween({ minimum: 1, maximum: 65535 }),
        ),
      }),
    ),
  ),
  socketPaths: Schema.Array(Schema.NonEmptyString),
  executablePaths: Schema.Array(Schema.NonEmptyString),
  mcpServerPaths: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  readOnly: Schema.optional(
    Schema.Struct({ writablePaths: Schema.Array(Schema.NonEmptyString) }),
  ),
  unlistedFolders: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  boundFrom: Schema.optional(
    Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString),
  ),
}).annotate({
  identifier: "HostSandboxRules",
  description:
    "What one harness process may touch, fixed when it starts: yours allows everything the owner can touch except writes into Folder read views, sandboxed allows only the Task's folder and reads the read views. A read view inside a written folder, such as a read-only checkout in the Task folder, is never written either, and on macOS neither is an entry of unwritableNamesBelow's names inside a folder directly in its folder, as a Space's shared worker holds its Tasks' read-only checkouts. In a sandboxed process's laidOutFolders, the Task folder and its .outer, only Outer makes, removes, renames or replaces an entry: the process writes inside the folders in them, and on macOS makes and removes there only the regular files /bin/bash 3.2 names sh-thd- and digits for its here-documents. laidOutBelow does the same for every folder directly in its folder and the inside paths of each, as a Space's shared worker holds its Tasks' folders. With readOnly, every path either may write is only read, and only readOnly's writablePaths are written. An MCP server the harness starts gets the same rules with mcpServerPaths in place of executablePaths. A sandboxed process may use the entries of an unlisted folder it is granted by name but may not list the folder: a Space's shared worker holds the folders of all the Space's Tasks this way, so a Task cannot read the names of the others.",
})
export type HostSandboxRules = typeof HostSandboxRulesSchema.Type

export type CommandLayout = {
  readonly args: ReadonlyArray<string>
  readonly forLookup?: (
    cwd: string,
    search: string,
  ) =>
    | {
        readonly args: ReadonlyArray<string>
        readonly currentArgs: Effect.Effect<ReadonlyArray<string>>
      }
    | undefined
}

export type SandboxPrefix = {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly currentArgs?: Effect.Effect<ReadonlyArray<string>>
  readonly commandLayout?: Effect.Effect<CommandLayout>
}

export type OwnMcpServerGrants = PlaceMcpServerStart

export type SandboxedCommand = SandboxPrefix & {
  readonly commandRules?: HostExecCommandRules
  readonly mcpServer: SandboxPrefix
  readonly ownMcpServer: (
    grants: OwnMcpServerGrants,
  ) => Effect.Effect<SandboxPrefix, HostSandboxUnavailable>
  readonly readOnly: SandboxPrefix
  readonly hostsCommands: boolean
  readonly leavesSandbox: boolean
  readonly reach?: PlaceReach
}

export class HostSandboxUnavailable extends Data.TaggedError(
  "HostSandboxUnavailable",
)<{
  readonly message: string
  readonly occupiedHostPort?: number | undefined
}> {}

const DARWIN_DEVELOPER_LINK = "/private/var/db/xcode_select_link"

const DARWIN_DEFAULT_DEVELOPER_FOLDERS = [
  "/Applications/Xcode.app/Contents/Developer",
  "/Library/Developer/CommandLineTools",
]

const DARWIN_SYSTEM_READS = [
  "/System",
  "/System/Volumes/Preboot/Cryptexes/OS",
  "/usr/lib",
  "/usr/share",
  "/usr/libexec",
  "/bin",
  "/sbin",
  "/usr/bin",
  "/usr/sbin",
  "/Library/Apple/System",
  "/Library/Preferences",
  "/private/etc",
  DARWIN_DEVELOPER_LINK,
  "/private/var/db/dyld",
  "/private/var/db/timezone",
  "/private/var/select",
  "/dev/fd",
]

const DARWIN_SYSTEM_LINKS = ["/etc", "/tmp", "/var"]

const DARWIN_DEVICES = [
  "/dev",
  "/dev/null",
  "/dev/zero",
  "/dev/random",
  "/dev/urandom",
  "/dev/tty",
  "/dev/stdin",
  "/dev/stdout",
  "/dev/stderr",
  "/dev/dtracehelper",
]

const DARWIN_SYSTEM_MAPS = [
  "/System",
  "/System/Volumes/Preboot/Cryptexes/OS",
  "/usr/lib",
  "/bin",
  "/sbin",
  "/usr/bin",
  "/usr/sbin",
  "/usr/libexec",
]

const DARWIN_SYSTEM_EXECUTABLES = [
  "/bin",
  "/sbin",
  "/usr/bin",
  "/usr/sbin",
  "/usr/libexec",
]

const LINUX_SYSTEM_READS = [
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib64",
  "/etc/alternatives",
  "/etc/ca-certificates",
  "/etc/fonts",
  "/etc/group",
  "/etc/ld.so.cache",
  "/etc/localtime",
  "/etc/passwd",
  "/etc/ssl",
]

const DARWIN_HOMEBREW_PREFIXES = ["/opt/homebrew", "/usr/local"]

const LINUX_HOMEBREW_PREFIXES = ["/home/linuxbrew/.linuxbrew"]

const HOMEBREW_FOLDERS = ["bin", "Cellar", "opt", "lib", "share", "etc"]

const PERSON_BUN_FOLDER = [".bun", "bin"]

const VERSION_MANAGER_INSTALLS: ReadonlyArray<ReadonlyArray<string>> = [
  ["installs"],
  [".nvm", "versions"],
]

const TOOL_AND_VERSION = 2

const SHIMS_FOLDER = "shims"

type SandboxPathFolder = {
  readonly pathEntry: string
  readonly grants: ReadonlyArray<string>
}

const PATH_LOOKUPS_AT_ONCE = 4

const LINUX_NETWORK_READS = [
  "/etc/hosts",
  "/etc/nsswitch.conf",
  "/etc/resolv.conf",
]

const PLACE_SESSION_ENTRIES = [TASK_PROCESSOR, TASK_WORKSPACE, TASK_EXTRA]

const BUBBLEWRAP = "/usr/bin/bwrap"

const OWN_SOCKETS_MODE = "own-sockets"

const LANDLOCK_ABSTRACT_UNIX_SOCKET_ABI = 6

const DIRECT_NETWORK_NEEDS_LANDLOCK =
  "This computer's Linux kernel cannot keep a sandboxed command away from other programs' abstract Unix sockets, which needs Landlock ABI 6 (Linux 6.12 or later), so the sandbox does not run with the Direct network here. Set the place's network back to Open or Locked, or update the kernel."

function pinnedBetween(roots: ReadonlyArray<string>) {
  const pinned = new Set<string>()
  for (const root of roots)
    for (const outer of roots) {
      if (!root.startsWith(`${outer}/`)) continue
      let at = root
      while (at.length > outer.length) {
        pinned.add(at)
        at = at.slice(0, at.lastIndexOf("/"))
      }
    }
  return [...pinned].sort()
}

function gatewayLaidOut(
  rules: HostSandboxRules,
  writes: ReadonlyArray<string>,
) {
  const unlisted = new Set(rules.unlistedFolders ?? [])
  return [
    ...writes.filter((entry) => unlisted.has(entry)),
    ...(rules.laidOutFolders ?? []).filter((folder) =>
      writes.some((root) => folder === root || folder.startsWith(`${root}/`)),
    ),
  ]
}

function laidOutBelowOf(
  rules: HostSandboxRules,
  writes: ReadonlyArray<string>,
) {
  return (rules.laidOutBelow ?? []).filter((below) =>
    writes.some(
      (root) => below.folder === root || below.folder.startsWith(`${root}/`),
    ),
  )
}

function hostSeatbeltProfile(
  rules: HostSandboxRules,
  deniedSocketFolders: ReadonlyArray<string>,
) {
  const writable = [rules.taskFolder, ...rules.sharedWritePaths]
  const readOnly = rules.readOnly
  const network = rules.network === "allowed" ? "allow" : "deny"
  if (rules.profile === "yours")
    return readOnly === undefined
      ? seatbeltProfile({
          kind: "open",
          writes: {
            kind: "except",
            protectedPaths: rules.readViews,
            reopened: writable,
          },
          network: true,
          deniedSocketFolders,
        })
      : seatbeltProfile(
          closedSeatbeltGrants({
            reads: ["/"],
            executableMaps: ["/"],
            executableFolders: ["/"],
            writes: readOnly.writablePaths,
            network,
            childProcesses: true,
            userRecordLookup: true,
            networkServices: rules.network === "allowed",
            outsideUnixSockets: true,
            deniedSocketFolders,
          }),
        )
  return seatbeltProfile(
    closedSeatbeltGrants({
      reads: [
        ...DARWIN_SYSTEM_READS,
        ...rules.executablePaths,
        ...rules.readViews,
        ...writable,
        ...(readOnly?.writablePaths ?? []),
      ],
      executableMaps: [
        ...DARWIN_SYSTEM_MAPS,
        ...rules.executablePaths,
        rules.taskFolder,
      ],
      executableFolders: [
        ...DARWIN_SYSTEM_EXECUTABLES,
        ...rules.executablePaths,
        rules.taskFolder,
      ],
      writes: readOnly?.writablePaths ?? writable,
      unwritable: unwritableWithin(
        rules.readViews,
        readOnly?.writablePaths ?? writable,
      ),
      unwritableNamesBelow: (rules.unwritableNamesBelow ?? []).filter((below) =>
        (readOnly?.writablePaths ?? writable).some(
          (root) =>
            below.folder === root || below.folder.startsWith(`${root}/`),
        ),
      ),
      fixed: [
        ...(readOnly?.writablePaths ?? writable),
        ...pinnedBetween(readOnly?.writablePaths ?? writable),
      ],
      fixedEntriesOf: gatewayLaidOut(
        rules,
        readOnly?.writablePaths ?? writable,
      ),
      fixedNamesBelow: (readOnly?.writablePaths ?? writable)
        .filter((root) => rules.unlistedFolders?.includes(root) === true)
        .map((folder) => ({ folder, names: PLACE_SESSION_ENTRIES })),
      fixedEntriesBelow: laidOutBelowOf(
        rules,
        readOnly?.writablePaths ?? writable,
      ),
      unlisted: rules.unlistedFolders ?? [],
      hereDocumentFiles: true,
      network,
      modelEndpointPort:
        rules.network === "denied" && rules.modelEndpointPort !== null
          ? rules.modelEndpointPort
          : undefined,
      outboundEndpoints: rules.outboundEndpoints ?? [],
      localHttpPorts: rules.localHttpPorts ?? [],
      childProcesses: true,
      unixSockets: rules.socketPaths,
      readLiterals: [...DARWIN_SYSTEM_LINKS, ...DARWIN_DEVICES],
      ownTerminals: readOnly === undefined,
      userRecordLookup: true,
      networkServices: rules.network === "allowed",
      deniedSocketFolders,
    }),
  )
}

function ownMcpServerRules(
  rules: HostSandboxRules,
  grants: OwnMcpServerGrants,
): HostSandboxRules {
  if (grants.within === "task")
    return {
      ...rules,
      readViews: [...rules.readViews, ...grants.readPaths, ...grants.packs],
      sharedWritePaths: [
        ...rules.sharedWritePaths,
        ...(grants.writePaths ?? []),
      ],
      executablePaths: [...rules.executablePaths, ...grants.executablePaths],
      outboundEndpoints: [
        ...(rules.outboundEndpoints ?? []),
        ...(grants.outboundEndpoints ?? []),
      ],
    }
  return {
    profile: "sandboxed",
    taskFolder: grants.folder,
    readViews: [...grants.readPaths, ...grants.packs],
    sharedWritePaths: [],
    network: rules.network,
    modelEndpointPort: null,
    localHttpPorts: [],
    outboundEndpoints: rules.outboundEndpoints ?? [],
    socketPaths: [],
    executablePaths: [...grants.executablePaths],
  }
}

function readOnlyCommandRules(rules: HostSandboxRules): HostSandboxRules {
  return {
    ...rules,
    modelEndpointPort: null,
    localHttpPorts: [],
    socketPaths: [],
    readOnly: { writablePaths: [] },
  }
}

function binds(
  flag: string,
  paths: ReadonlyArray<string>,
  boundFrom: Readonly<Record<string, string>> = {},
) {
  return paths.flatMap((entry) => [flag, boundFrom[entry] ?? entry, entry])
}

function renderNodeBindings(minor: number) {
  const render = "/dev/dri/renderD" + minor
  const device = "/sys/dev/char/226:" + minor + "/device"
  return [
    "--dir",
    "/dev/dri",
    "--dev-bind",
    render,
    render,
    "--dir",
    device + "/drm/renderD" + minor,
    "--symlink",
    "/sys/bus/pci",
    device + "/subsystem",
    ...binds(
      "--ro-bind",
      jobGpuPciAttributes.map((field) => device + "/" + field),
    ),
  ]
}

function bubblewrapArguments(input: {
  readonly hosting: "commands" | "runner"
  readonly rules: HostSandboxRules
  readonly systemReads: ReadonlyArray<string>
  readonly systemSources: Readonly<Record<string, string>>
  readonly shareNetwork: boolean
  readonly mounts: ReadonlyArray<SandboxMount>
  readonly hiddenFolders: ReadonlyArray<string>
}) {
  const rules = input.rules
  const hidden = input.hiddenFolders.flatMap((folder) => ["--tmpfs", folder])
  const writable = [rules.taskFolder, ...rules.sharedWritePaths]
  const readOnly = rules.readOnly
  const inWritten = unwritableWithin(rules.readViews, writable)
  const readViews = rules.readViews.filter((view) => !inWritten.includes(view))
  if (rules.profile === "yours")
    return readOnly === undefined
      ? [
          "--dev-bind",
          "/",
          "/",
          ...binds("--ro-bind", readViews),
          ...binds("--bind", writable),
          ...binds("--ro-bind-try", inWritten),
          ...hidden,
        ]
      : [
          "--ro-bind",
          "/",
          "/",
          "--dev",
          "/dev",
          "--proc",
          "/proc",
          "--die-with-parent",
          "--new-session",
          ...binds("--bind", readOnly.writablePaths),
          ...hidden,
        ]
  const minor = rules.jobRenderMinor
  const render =
    input.hosting === "commands" &&
    rules.network === "denied" &&
    !input.shareNetwork &&
    readOnly === undefined &&
    minor !== undefined &&
    Number.isInteger(minor) &&
    minor >= 128 &&
    minor <= 255
      ? renderNodeBindings(minor)
      : []
  return [
    "--unshare-all",
    ...(input.shareNetwork ? ["--share-net"] : []),
    "--die-with-parent",
    "--new-session",
    "--cap-drop",
    "ALL",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    ...render,
    ...(readOnly === undefined ? ["--tmpfs", "/tmp"] : []),
    ...binds(
      "--ro-bind",
      [
        ...input.systemReads,
        ...rules.executablePaths,
        ...readViews,
        ...(readOnly === undefined ? [] : writable),
      ],
      { ...input.systemSources, ...rules.boundFrom },
    ),
    ...(readOnly === undefined
      ? [
          ...input.mounts.flatMap((mount) =>
            binds(mountFlag(mount), [mount.path], rules.boundFrom),
          ),
          ...binds("--ro-bind-try", inWritten, rules.boundFrom),
        ]
      : binds("--bind", readOnly.writablePaths)),
    ...binds("--bind", rules.socketPaths),
    ...hidden,
    "--remount-ro",
    "/",
    ...(readOnly === undefined ? ["--chdir", rules.taskFolder] : []),
  ]
}

function directoriesIn(folder: string, include?: (entry: string) => boolean) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fileSystem
      .readDirectory(folder)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    const entries = names.map((name) => path.join(folder, name))
    return yield* Effect.filter(
      (include ? entries.filter(include) : entries).sort(),
      (entry) =>
        fileSystem.lstat(entry).pipe(
          Effect.map((info) => info.type === "Directory"),
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: 8 },
    )
  })
}

type SandboxMount = {
  readonly path: string
  readonly writable: boolean
  readonly listed: boolean
}

function mountFlag(mount: SandboxMount) {
  if (mount.listed) return mount.writable ? "--bind-try" : "--ro-bind-try"
  return mount.writable ? "--bind" : "--ro-bind"
}

function lookupEntries(
  path: Path.Path,
  rules: HostSandboxRules,
  cwd: string,
  search: string,
) {
  const roots = rules.unlistedFolders
  if (!roots?.length || !path.isAbsolute(cwd)) return undefined
  const fixed = [
    rules.taskFolder,
    ...rules.sharedWritePaths,
    ...Object.keys(rules.boundFrom ?? {}),
    ...(rules.laidOutFolders ?? []),
    ...(rules.laidOutBelow ?? []).map((below) => below.folder),
  ]
  const required = [
    path.normalize(cwd),
    ...search.split(":").map((entry) => path.resolve(cwd, entry)),
    ...fixed.filter((entry) => !roots.includes(entry)),
  ]
  return (entry: string) => {
    const root = roots.find((folder) => entry.startsWith(folder + "/"))
    if (!root) return true
    const next = entry.indexOf("/", root.length + 1)
    const task = next < 0 ? entry : entry.slice(0, next)
    return required.some(
      (target) =>
        target === root || target === task || target.startsWith(task + "/"),
    )
  }
}

function laidOutMounts(
  rules: HostSandboxRules,
  hosting: "commands" | "runner",
  include?: (entry: string) => boolean,
) {
  return Effect.gen(function* () {
    if (rules.profile !== "sandboxed" || rules.readOnly !== undefined) return []
    const fileSystem = yield* FileSystem.FileSystem
    const writes = [...new Set([rules.taskFolder, ...rules.sharedWritePaths])]
    const unlisted = new Set(rules.unlistedFolders ?? [])
    const named = new Set<string>(PLACE_SESSION_ENTRIES)
    const mounts: Array<SandboxMount> = [
      ...writes,
      ...pinnedBetween(writes),
    ].map((path) => ({ path, writable: true, listed: false }))
    const held = hosting === "runner"
    for (const below of laidOutBelowOf(rules, writes))
      for (const entry of yield* directoriesIn(below.folder, include)) {
        mounts.push({ path: entry, writable: held, listed: true })
        for (const child of yield* directoriesIn(entry)) {
          const laidOut = below.inside.includes(child.slice(entry.length + 1))
          mounts.push({ path: child, writable: held || !laidOut, listed: true })
          if (laidOut)
            for (const grandchild of yield* directoriesIn(child))
              mounts.push({ path: grandchild, writable: true, listed: true })
        }
      }
    for (const root of gatewayLaidOut(rules, writes)) {
      if (
        !(yield* fileSystem
          .exists(root)
          .pipe(Effect.orElseSucceed(() => false)))
      )
        continue
      mounts.push({ path: root, writable: held, listed: false })
      for (const entry of yield* directoriesIn(root, include)) {
        const inside = unlisted.has(root) ? yield* directoriesIn(entry) : []
        const session = inside.some((child) =>
          named.has(child.slice(child.lastIndexOf("/") + 1)),
        )
        mounts.push(
          { path: entry, writable: held || !session, listed: true },
          ...(session
            ? inside.map((child) => ({
                path: child,
                writable: true,
                listed: true,
              }))
            : []),
        )
      }
    }
    const decided = new Map<string, SandboxMount>()
    for (const mount of mounts) {
      const before = decided.get(mount.path)
      decided.set(
        mount.path,
        before === undefined
          ? mount
          : {
              path: mount.path,
              writable: before.writable && mount.writable,
              listed: before.listed && mount.listed,
            },
      )
    }
    return [...decided.values()].sort(
      (left, right) =>
        left.path.split("/").length - right.path.split("/").length,
    )
  })
}

function canonicalPath(target: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (yield* fileSystem.exists(target))
      return yield* fileSystem.realPath(target)
    return path.join(
      yield* fileSystem.realPath(path.dirname(target)),
      path.basename(target),
    )
  })
}

function darwinDeveloperFolder() {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const [developer] = (yield* fileSystem.exists(DARWIN_DEVELOPER_LINK))
      ? [DARWIN_DEVELOPER_LINK]
      : yield* existing(DARWIN_DEFAULT_DEVELOPER_FOLDERS)
    return developer === undefined
      ? Option.none<string>()
      : Option.some(yield* fileSystem.realPath(developer))
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()))
}

function darwinDeveloperTools() {
  return darwinDeveloperFolder().pipe(
    Effect.map(
      Option.match({
        onNone: (): ReadonlyArray<string> => [],
        onSome: (developer) => [
          /^(?<bundle>.+\.app)\/Contents\/Developer$/u.exec(developer)?.groups
            ?.bundle ?? developer,
        ],
      }),
    ),
  )
}

export function darwinDeveloperGitPath() {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const developer = yield* darwinDeveloperFolder()
    if (Option.isNone(developer)) return []
    const gitCore = path.join(developer.value, "usr", "libexec", "git-core")
    return (yield* fileSystem.exists(gitCore)) ? [gitCore] : []
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
}

function existing(paths: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    return yield* Effect.filter(paths, (entry) => fileSystem.exists(entry), {
      concurrency: PATH_LOOKUPS_AT_ONCE,
    })
  })
}

function linkedSources(paths: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const resolved = yield* Effect.forEach(
      paths,
      (entry) =>
        fileSystem.realPath(entry).pipe(
          Effect.map((real) => [entry, real] as const),
          Effect.orElseSucceed(() => [entry, entry] as const),
        ),
      { concurrency: PATH_LOOKUPS_AT_ONCE },
    )
    return Object.fromEntries(
      resolved.filter(([entry, real]) => real !== entry),
    )
  })
}

function writtenRootsOf(rules: HostSandboxRules) {
  return (
    rules.readOnly?.writablePaths ?? [
      rules.taskFolder,
      ...rules.sharedWritePaths,
    ]
  )
}

function boundReadViews(rules: HostSandboxRules) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const inside = new Set(
      unwritableWithin(rules.readViews, writtenRootsOf(rules)),
    )
    const readViews = yield* Effect.filter(rules.readViews, (entry) =>
      inside.has(entry)
        ? fileSystem.lstat(entry).pipe(
            Effect.map((info) => info.type === "Directory"),
            Effect.orElseSucceed(() => false),
          )
        : Effect.succeed(true),
    )
    const bound: HostSandboxRules = { ...rules, readViews }
    return bound
  })
}

function homebrewFolders(prefixes: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const installed = yield* Effect.filter(prefixes, (prefix) =>
      fileSystem.exists(path.join(prefix, "bin", "brew")),
    )
    return yield* existing(
      installed.flatMap((prefix) =>
        HOMEBREW_FOLDERS.map((folder) => path.join(prefix, folder)),
      ),
    )
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
}

function personBunFolder() {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const home = process.env.HOME
    return home === undefined || !path.isAbsolute(home)
      ? []
      : yield* existing([path.join(home, ...PERSON_BUN_FOLDER)])
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
}

function darwinSandboxTools() {
  return Effect.gen(function* () {
    return [
      ...(yield* darwinDeveloperTools()),
      ...(yield* homebrewFolders(DARWIN_HOMEBREW_PREFIXES)),
      ...(yield* personBunFolder()),
    ]
  })
}

function sandboxProgramFolders() {
  return Effect.gen(function* () {
    if (process.platform === "darwin")
      return [...DARWIN_SYSTEM_EXECUTABLES, ...(yield* darwinSandboxTools())]
    return [
      ...LINUX_SYSTEM_READS,
      ...(yield* homebrewFolders(LINUX_HOMEBREW_PREFIXES)),
      ...(yield* personBunFolder()),
    ]
  })
}

function holds(folder: string, entry: string) {
  return entry === folder || entry.startsWith(`${folder}/`)
}

function versionInstallOf(folder: string) {
  const segments = folder.split("/")
  for (const marker of VERSION_MANAGER_INSTALLS) {
    const at = segments.findIndex((_, index) =>
      marker.every((name, offset) => segments[index + offset] === name),
    )
    const end = at + marker.length + TOOL_AND_VERSION
    if (at >= 0 && segments.length >= end)
      return segments.slice(0, end).join("/")
  }
  return folder
}

function linkedFiles(folder: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fileSystem.readDirectory(folder)
    const targets = yield* Effect.forEach(
      names,
      (name) => {
        const entry = path.join(folder, name)
        return fileSystem.readLink(entry).pipe(
          Effect.andThen(fileSystem.realPath(entry)),
          Effect.flatMap((target) =>
            fileSystem
              .stat(target)
              .pipe(
                Effect.map((info) =>
                  info.type === "File" ? Option.some(target) : Option.none(),
                ),
              ),
          ),
          Effect.orElseSucceed(() => Option.none<string>()),
        )
      },
      { concurrency: PATH_LOOKUPS_AT_ONCE },
    )
    return { entries: names.length, targets: targets.flatMap(Option.toArray) }
  })
}

function personProgramFolder(
  entry: string,
  refused: (granted: string) => boolean,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = yield* fileSystem.realPath(entry)
    const install = versionInstallOf(folder)
    if (
      (yield* fileSystem.stat(folder)).type !== "Directory" ||
      path.basename(folder) === SHIMS_FOLDER ||
      refused(install)
    )
      return Option.none<SandboxPathFolder>()
    const linked = yield* linkedFiles(folder)
    const shims =
      linked.entries > 1 &&
      linked.targets.length === linked.entries &&
      new Set(linked.targets).size === 1
    if (shims) return Option.none<SandboxPathFolder>()
    return Option.some<SandboxPathFolder>({
      pathEntry: folder,
      grants: [
        install,
        ...linked.targets.filter(
          (target) => !holds(install, target) && !refused(target),
        ),
      ],
    })
  }).pipe(Effect.orElseSucceed(() => Option.none<SandboxPathFolder>()))
}

export function sandboxCommandPath(input: {
  readonly personPath: ReadonlyArray<string>
  readonly granted: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const runnable = [...(yield* sandboxProgramFolders()), ...input.granted]
    const hidden = yield* gatewayPlacesFolders
    const home = process.env.HOME
    const refused = (granted: string) =>
      home === undefined ||
      !path.isAbsolute(home) ||
      holds(granted, home) ||
      hidden.some((folder) => holds(folder, granted) || holds(granted, folder))
    const found = yield* Effect.forEach(
      input.personPath,
      (entry) =>
        runnable.some((folder) => holds(folder, entry))
          ? Effect.succeed(
              Option.some<SandboxPathFolder>({ pathEntry: entry, grants: [] }),
            )
          : personProgramFolder(entry, refused),
      { concurrency: PATH_LOOKUPS_AT_ONCE },
    )
    const kept = found.flatMap(Option.toArray)
    return {
      entries: [...new Set(kept.map((folder) => folder.pathEntry))],
      grants: [...new Set(kept.flatMap((folder) => folder.grants))],
    }
  })
}

function resolvedRules(rules: HostSandboxRules) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    yield* fileSystem.makeDirectory(rules.taskFolder, { recursive: true })
    const canonical = (entry: string) =>
      rules.boundFrom?.[entry] === undefined
        ? canonicalPath(entry)
        : Effect.succeed(entry)
    const all = (paths: ReadonlyArray<string>) =>
      Effect.forEach(paths, canonical, { concurrency: PATH_LOOKUPS_AT_ONCE })
    const inWritten = new Set(
      unwritableWithin(rules.readViews, writtenRootsOf(rules)),
    )
    const path = yield* Path.Path
    const unfollowed = (entry: string) =>
      rules.boundFrom?.[entry] === undefined
        ? canonicalPath(path.dirname(entry)).pipe(
            Effect.map((parent) => path.join(parent, path.basename(entry))),
          )
        : Effect.succeed(entry)
    const resolved: HostSandboxRules = {
      ...rules,
      taskFolder: yield* canonical(rules.taskFolder),
      laidOutFolders:
        rules.laidOutFolders === undefined
          ? undefined
          : yield* all(rules.laidOutFolders),
      laidOutBelow:
        rules.laidOutBelow === undefined
          ? undefined
          : yield* Effect.forEach(rules.laidOutBelow, (below) =>
              canonical(below.folder).pipe(
                Effect.map((folder) => ({ ...below, folder })),
              ),
            ),
      readViews: yield* Effect.forEach(
        rules.readViews,
        (entry) =>
          inWritten.has(entry) ? unfollowed(entry) : canonical(entry),
        { concurrency: PATH_LOOKUPS_AT_ONCE },
      ),
      unwritableNamesBelow:
        rules.unwritableNamesBelow === undefined
          ? undefined
          : yield* Effect.forEach(rules.unwritableNamesBelow, (below) =>
              canonical(below.folder).pipe(
                Effect.map((folder) => ({ ...below, folder })),
              ),
            ),
      sharedWritePaths: yield* all(rules.sharedWritePaths),
      socketPaths: yield* all(rules.socketPaths),
      executablePaths: yield* all(rules.executablePaths),
      readOnly:
        rules.readOnly === undefined
          ? undefined
          : { writablePaths: yield* all(rules.readOnly.writablePaths) },
      unlistedFolders:
        rules.unlistedFolders === undefined
          ? undefined
          : yield* all(rules.unlistedFolders),
    }
    return resolved
  })
}

function bridgedEndpoints(rules: HostSandboxRules) {
  if (rules.network === "allowed") return { outbound: [], served: [] }
  return {
    outbound: [
      ...(rules.modelEndpointPort === null
        ? []
        : [{ address: "127.0.0.1", port: rules.modelEndpointPort }]),
      ...(rules.outboundEndpoints ?? []),
    ],
    served: rules.localHttpPorts ?? [],
  }
}

function bridgeInto(input: {
  readonly runtimeExecutable: Pick<
    RuntimeExecutableApi,
    "identity" | "environmentProjection" | "internalSpawnSpec"
  >
  readonly execServer: Effect.Effect<HostExecServer, PlaceError, Scope.Scope>
  readonly outbound: ReadonlyArray<{
    readonly address: string
    readonly port: number
  }>
  readonly served: ReadonlyArray<number>
  readonly into?: SandboxPrefix
}) {
  return openSandboxBridge(input).pipe(
    Effect.mapError(
      (cause) =>
        new HostSandboxUnavailable({
          message: `This network-isolated Linux sandbox could not open its bridge to the endpoints it admits: ${cause.message}`,
          occupiedHostPort:
            cause._tag === "SandboxBridgeFailed"
              ? cause.occupiedHostPort
              : undefined,
        }),
    ),
  )
}

function withKeeperInfo(args: ReadonlyArray<string>) {
  return [
    ...args.slice(0, -1),
    "--as-pid-1",
    "--info-fd",
    "3",
    ...args.slice(-1),
  ]
}

function withUnkept(args: ReadonlyArray<string>, reason: string) {
  return [
    ...args.slice(0, -1),
    "--setenv",
    PLACE_SERVER_UNKEPT_ENVIRONMENT,
    reason,
    ...args.slice(-1),
  ]
}

function sorted(values: ReadonlyArray<string> | undefined) {
  return [...new Set(values ?? [])].sort()
}

function keeperBounds(
  rules: HostSandboxRules,
  keptRoots: ReadonlyArray<string>,
  taskOwn: ReadonlyArray<string>,
) {
  const insideKept = (view: string) =>
    keptRoots.some((root) => view !== root && view.startsWith(`${root}/`)) ||
    taskOwn.some((root) => view === root || view.startsWith(`${root}/`))
  return JSON.stringify({
    profile: rules.profile,
    taskFolder: rules.taskFolder,
    readViews: sorted(rules.readViews.filter((view) => !insideKept(view))),
    sharedWritePaths: sorted(
      rules.sharedWritePaths.filter((view) => !insideKept(view)),
    ),
    writable: sorted(rules.readOnly?.writablePaths),
    readOnly: rules.readOnly !== undefined,
    unlistedFolders: sorted(rules.unlistedFolders),
    socketPaths: sorted(rules.socketPaths),
    network: rules.network,
    outbound: sorted(
      (rules.outboundEndpoints ?? [])
        .filter((endpoint) => !LOOPBACK_ADDRESSES.has(endpoint.address))
        .map((endpoint) => `${endpoint.address}:${String(endpoint.port)}`),
    ),
    boundFrom: Object.entries(rules.boundFrom ?? {}).sort(([left], [right]) =>
      left.localeCompare(right),
    ),
  })
}

const bridgedKeepers = new Set<string>()

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "localhost"])

function holdNetworkInside(join: SandboxPrefix, grants: OwnMcpServerGrants) {
  return Effect.forEach(
    (grants.outboundEndpoints ?? []).flatMap((endpoint) =>
      endpoint.inside === undefined ? [] : [endpoint.inside],
    ),
    (inside) =>
      Effect.try({
        try: () =>
          spawn(join.command, [...join.args, ...inside.argv], {
            cwd: "/",
            detached: true,
            stdio: "ignore",
            env: inside.environment,
          }).unref(),
        catch: (cause) =>
          new HostSandboxUnavailable({
            message: `What keeps an endpoint inside this sandbox's network could not start: ${String(cause)}`,
          }),
      }),
    { discard: true },
  )
}

export function sandboxedHostRules(
  input: Parameters<HostProcessLaunchWrapper>[0],
): HostSandboxRules {
  const { sandbox, confinement } = input
  return {
    profile: "sandboxed",
    taskFolder: sandbox.taskFolder,
    jobRenderMinor: sandbox.jobRenderMinor,
    laidOutFolders: sandbox.laidOutFolders,
    laidOutBelow: sandbox.laidOutBelow,
    readViews: [...sandbox.readViews],
    unwritableNamesBelow: sandbox.unwritableNamesBelow,
    sharedWritePaths: [...sandbox.sharedWritePaths, ...confinement.writePaths],
    network: confinement.networkDenied ? "denied" : "allowed",
    modelEndpointPort: confinement.modelEndpointPort,
    localHttpPorts: confinement.localHttpPorts,
    outboundEndpoints: confinement.outboundEndpoints,
    socketPaths: [...confinement.socketPaths],
    executablePaths: [
      ...new Set([...confinement.executablePaths, ...confinement.readPaths]),
    ],
    mcpServerPaths: [...new Set(confinement.mcpServerReadPaths)],
    readOnly: sandbox.readOnly,
    unlistedFolders: sandbox.unlistedFolders,
  }
}

function sandboxedReach(input: {
  readonly rules: HostSandboxRules
  readonly systemReads: ReadonlyArray<string>
}): PlaceReach | undefined {
  const rules = input.rules
  if (rules.profile !== "sandboxed") return undefined
  const folders = [rules.taskFolder, ...rules.sharedWritePaths]
  const writable = [
    ...(rules.readOnly?.writablePaths ?? folders),
    ...rules.socketPaths,
    "/dev",
  ]
  return {
    reads: [
      ...new Set([
        ...input.systemReads,
        ...rules.executablePaths,
        ...rules.readViews,
        ...folders,
        ...writable,
      ]),
    ].sort(),
    writes: [...new Set(writable)].sort(),
  }
}

function reachOf(reach: PlaceReach | undefined) {
  return reach === undefined ? {} : { reach }
}

const SETUID_BIT = 0o4000

const DIRECT_NETWORK_NEEDS_PLAIN_BUBBLEWRAP =
  "This computer's bubblewrap (/usr/bin/bwrap) is installed setuid, and a setuid bubblewrap does not run under the no_new_privs the sandbox sets to keep a command away from other programs' abstract Unix sockets, so the sandbox does not run with the Direct network here. Set the place's network back to Open or Locked, or install bubblewrap without the setuid bit."

export const directNetworkSandboxRefusal = Effect.suspend(() =>
  process.platform !== "linux"
    ? Effect.succeed<string | null>(null)
    : Effect.gen(function* () {
        if ((yield* linuxLandlockAbi) < LANDLOCK_ABSTRACT_UNIX_SOCKET_ABI)
          return DIRECT_NETWORK_NEEDS_LANDLOCK
        const bubblewrap = yield* FileSystem.FileSystem.use((fileSystem) =>
          fileSystem.stat(BUBBLEWRAP),
        ).pipe(Effect.option)
        return Option.isSome(bubblewrap) &&
          (bubblewrap.value.mode & SETUID_BIT) !== 0
          ? DIRECT_NETWORK_NEEDS_PLAIN_BUBBLEWRAP
          : null
      }),
)

function ownSocketsLauncher(
  execServer: Effect.Effect<HostExecServer, PlaceError, Scope.Scope>,
) {
  return Effect.gen(function* () {
    const refusal = yield* directNetworkSandboxRefusal
    if (refusal !== null)
      return yield* new HostSandboxUnavailable({ message: refusal })
    const server = yield* execServer.pipe(
      Effect.mapError(
        (cause) =>
          new HostSandboxUnavailable({
            message: `The exec server that keeps a Direct network sandbox away from other programs' sockets could not be reached: ${cause.message}`,
          }),
      ),
    )
    return {
      command: server.executablePath,
      args: [OWN_SOCKETS_MODE, "--"],
    }
  })
}

export function ownSocketsLaunchOf(
  launch: {
    readonly command: string
    readonly args: ReadonlyArray<string>
  },
  execServerExecutable: string | null,
) {
  const [mode, separator, ...sandbox] = launch.args
  return launch.command === execServerExecutable &&
    mode === OWN_SOCKETS_MODE &&
    separator === "--" &&
    sandbox[0] === BUBBLEWRAP
    ? { sandbox }
    : undefined
}

export const ISOLATED_HOST_SANDBOX_HAS_OWN_LOOPBACK =
  process.platform === "linux"

export function hostSandboxAvailable(
  runtimeExecutable: Pick<RuntimeExecutableApi, "kernelConfinementAvailable">,
) {
  return process.platform === "linux"
    ? FileSystem.FileSystem.use((fileSystem) =>
        Effect.all([
          fileSystem.exists("/usr/bin/bwrap"),
          fileSystem.exists("/usr/bin/nsenter"),
        ]),
      ).pipe(
        Effect.map((present) => present.every(Boolean)),
        Effect.orElseSucceed(() => false),
      )
    : Effect.succeed(runtimeExecutable.kernelConfinementAvailable)
}

export const hostLoginShellRefusal = Effect.try({
  try: () => userInfo(),
  catch: () =>
    "This computer's account could not be read, so it runs Tasks only in its sandbox.",
}).pipe(
  Effect.flatMap((account) =>
    resolveHostLoginAccount({
      username: account.username,
      uid: account.uid,
      gid: account.gid,
      homeDirectory: account.homedir,
      loginShell: account.shell?.trim() ?? "",
    }).pipe(Effect.mapError((refusal) => refusal.message)),
  ),
  Effect.match({
    onFailure: (sentence): string | null => sentence,
    onSuccess: () => null,
  }),
)

export const hostDesktopRunning = Effect.suspend(() =>
  hostPlaceTarget().startsWith("darwin-")
    ? Effect.succeed(true)
    : Effect.sync(() => process.getuid?.()).pipe(
        Effect.flatMap((uid) =>
          uid === undefined
            ? Effect.succeed(false)
            : hostDesktopSession(uid).pipe(Effect.map(Option.isSome)),
        ),
      ),
)

export function hostSandboxPrefix(
  rules: HostSandboxRules,
  runtimeExecutable: Pick<
    RuntimeExecutableApi,
    "identity" | "environmentProjection" | "internalSpawnSpec"
  >,
  execServer: Effect.Effect<HostExecServer, PlaceError, Scope.Scope>,
) {
  return Effect.gen(function* () {
    const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
    const ownRules = (grants: OwnMcpServerGrants) =>
      Effect.gen(function* () {
        const own = ownMcpServerRules(rules, grants)
        return yield* resolvedRules({
          ...own,
          readViews: yield* existing(own.readViews),
          executablePaths: yield* existing(own.executablePaths),
        })
      }).pipe(
        Effect.provide(context),
        Effect.mapError(
          (cause) =>
            new HostSandboxUnavailable({
              message: `The sandbox of an MCP server of its own could not be built: ${cause.message}`,
            }),
        ),
      )
    const resolved = yield* resolvedRules({
      ...rules,
      executablePaths: yield* existing(rules.executablePaths),
    })
    const mcpServerRules: HostSandboxRules | undefined =
      rules.mcpServerPaths === undefined
        ? undefined
        : {
            ...resolved,
            executablePaths: yield* Effect.forEach(
              yield* existing(rules.mcpServerPaths),
              canonicalPath,
              { concurrency: PATH_LOOKUPS_AT_ONCE },
            ),
          }
    if (process.platform === "darwin") {
      const denied = yield* gatewayPlacesFolders
      const tools = yield* darwinSandboxTools()
      const darwin: HostSandboxRules = {
        ...resolved,
        executablePaths: [...resolved.executablePaths, ...tools],
      }
      const profile = hostSeatbeltProfile(darwin, denied)
      const args = ["-p", profile]
      const mcpServer = {
        command: SEATBELT_EXECUTABLE,
        args:
          mcpServerRules === undefined
            ? args
            : [
                "-p",
                hostSeatbeltProfile(
                  {
                    ...mcpServerRules,
                    executablePaths: [
                      ...mcpServerRules.executablePaths,
                      ...tools,
                    ],
                  },
                  denied,
                ),
              ],
      }
      return {
        command: SEATBELT_EXECUTABLE,
        args,
        mcpServer,
        ownMcpServer: (grants) =>
          rules.profile === "yours"
            ? Effect.succeed(mcpServer)
            : ownRules(grants).pipe(
                Effect.map((own) => ({
                  command: SEATBELT_EXECUTABLE,
                  args: [
                    "-p",
                    hostSeatbeltProfile(
                      {
                        ...own,
                        executablePaths: [...own.executablePaths, ...tools],
                      },
                      denied,
                    ),
                  ],
                })),
              ),
        readOnly: {
          command: SEATBELT_EXECUTABLE,
          args: [
            "-p",
            hostSeatbeltProfile(readOnlyCommandRules(darwin), denied),
          ],
        },
        hostsCommands: resolved.profile === "sandboxed",
        leavesSandbox:
          resolved.profile === "yours" && resolved.readOnly === undefined,
        ...reachOf(
          sandboxedReach({
            rules: darwin,
            systemReads: [...DARWIN_SYSTEM_READS, ...DARWIN_SYSTEM_MAPS],
          }),
        ),
        ...(resolved.profile === "yours"
          ? {
              commandRules:
                resolved.readOnly === undefined
                  ? {
                      readViews: resolved.readViews,
                      writablePaths: [
                        resolved.taskFolder,
                        ...resolved.sharedWritePaths,
                      ],
                    }
                  : { profile },
            }
          : {}),
      } satisfies SandboxedCommand
    }
    if (process.platform === "linux") {
      const endpoints = bridgedEndpoints(rules)
      const bridged =
        endpoints.outbound.length > 0 || endpoints.served.length > 0
      const linux: HostSandboxRules = {
        ...resolved,
        sharedWritePaths: yield* existing(resolved.sharedWritePaths),
        socketPaths: yield* existing(resolved.socketPaths),
        readOnly:
          resolved.readOnly === undefined
            ? undefined
            : {
                writablePaths: yield* existing(resolved.readOnly.writablePaths),
              },
      }
      const systemReads = [
        ...(yield* existing([
          ...LINUX_SYSTEM_READS,
          ...(rules.network === "allowed" || bridged
            ? LINUX_NETWORK_READS
            : []),
        ])),
        ...(yield* homebrewFolders(LINUX_HOMEBREW_PREFIXES)),
        ...(yield* personBunFolder()),
      ]
      const systemSources = yield* linkedSources(systemReads)
      const hiddenFolders = yield* existing(yield* gatewayPlacesFolders)
      const argumentsOf = (
        bound: HostSandboxRules,
        mounts: ReadonlyArray<SandboxMount>,
        hosting: "commands" | "runner",
      ) => [
        ...bubblewrapArguments({
          hosting,
          rules: bound,
          systemReads,
          systemSources,
          shareNetwork: rules.network === "allowed" || bridged,
          mounts,
          hiddenFolders,
        }),
        "--",
      ]
      const sandboxOf = (sandboxRules: HostSandboxRules) =>
        Effect.gen(function* () {
          const bound = yield* boundReadViews(sandboxRules)
          const mounts = yield* laidOutMounts(bound, "runner")
          return argumentsOf(bound, mounts, "runner")
        }).pipe(Effect.provide(context))
      const sandbox = yield* sandboxOf(linux)
      const reach = reachOf(
        sandboxedReach({
          rules: linux,
          systemReads: [...systemReads, "/proc"],
        }),
      )
      const path = yield* Path.Path
      const commandPrefix = (
        wrap: (args: ReadonlyArray<string>) => ReadonlyArray<string>,
      ) => {
        const commandLayout = Effect.gen(function* () {
          const bound = yield* boundReadViews(linux)
          const mounts = yield* laidOutMounts(bound, "commands")
          return {
            args: wrap(argumentsOf(bound, mounts, "commands")),
            forLookup: (cwd: string, search: string) => {
              const include = lookupEntries(path, bound, cwd, search)
              if (!include) return undefined
              const visible = mounts.filter(
                (mount) => !mount.listed || include(mount.path),
              )
              return {
                args: wrap(argumentsOf(bound, visible, "commands")),
                currentArgs: Effect.gen(function* () {
                  const current = yield* boundReadViews(linux)
                  const fresh = yield* laidOutMounts(
                    current,
                    "commands",
                    include,
                  )
                  return wrap(argumentsOf(current, fresh, "commands"))
                }).pipe(Effect.provide(context)),
              }
            },
          }
        }).pipe(Effect.provide(context))
        return {
          commandLayout,
          currentArgs: commandLayout.pipe(Effect.map((layout) => layout.args)),
        }
      }
      const readOnlySandbox = yield* sandboxOf(readOnlyCommandRules(linux))
      const mcpServerSandbox =
        mcpServerRules === undefined
          ? sandbox
          : yield* sandboxOf({
              ...linux,
              executablePaths: mcpServerRules.executablePaths,
            })
      const ownSandbox = (grants: OwnMcpServerGrants) =>
        ownRules(grants).pipe(Effect.flatMap((own) => sandboxOf(own)))
      const sessionScope = yield* Scope.Scope
      const launcher =
        linux.profile === "sandboxed" && rules.network === "allowed"
          ? yield* ownSocketsLauncher(execServer)
          : null
      const scoped = (prefix: SandboxPrefix) =>
        launcher === null
          ? prefix
          : {
              command: launcher.command,
              args: [...launcher.args, prefix.command, ...prefix.args],
            }
      const bubblewrap = (args: ReadonlyArray<string>) =>
        scoped({ command: BUBBLEWRAP, args })
      const launchOf = (prefix: SandboxPrefix) => [
        prefix.command,
        ...prefix.args,
      ]
      const canonicalAll = (paths: ReadonlyArray<string>) =>
        Effect.forEach(
          paths,
          (entry) =>
            canonicalPath(entry).pipe(Effect.orElseSucceed(() => entry)),
          { concurrency: PATH_LOOKUPS_AT_ONCE },
        ).pipe(Effect.provide(context))
      const canonicalBounds = (own: HostSandboxRules) =>
        Effect.gen(function* () {
          const [taskFolder] = yield* canonicalAll([own.taskFolder])
          return {
            ...own,
            taskFolder: taskFolder ?? own.taskFolder,
            readViews: yield* canonicalAll(own.readViews),
            sharedWritePaths: yield* canonicalAll(own.sharedWritePaths),
            socketPaths: yield* canonicalAll(own.socketPaths),
            unlistedFolders:
              own.unlistedFolders === undefined
                ? undefined
                : yield* canonicalAll(own.unlistedFolders),
            readOnly:
              own.readOnly === undefined
                ? undefined
                : {
                    writablePaths: yield* canonicalAll(
                      own.readOnly.writablePaths,
                    ),
                  },
          } satisfies HostSandboxRules
        })
      const unprivileged = (join: SandboxPrefix) =>
        execServer.pipe(
          Scope.provide(sessionScope),
          Effect.map((server) =>
            withoutPrivileges(join, server.executablePath),
          ),
          Effect.mapError(
            (cause) =>
              new HostSandboxUnavailable({
                message: `What keeps an endpoint inside this sandbox's network needs this place's exec server to give up its privileges, and it could not be reached: ${cause.message}`,
              }),
          ),
        )
      const plainOwnSandbox = (
        grants: OwnMcpServerGrants,
        via: SandboxPrefix | undefined,
        reason: string,
      ) =>
        Effect.gen(function* () {
          const unkept = withUnkept(yield* ownSandbox(grants), reason)
          if (via === undefined)
            return {
              relay: bubblewrap(unkept),
              network: undefined,
            }
          return {
            relay: {
              command: via.command,
              args: [...via.args, "/usr/bin/bwrap", ...unkept],
            },
            network: yield* unprivileged(via),
          }
        })
      const bridgedBySession = (holder: string) =>
        Effect.gen(function* () {
          if (bridgedKeepers.has(holder)) return
          bridgedKeepers.add(holder)
          yield* Scope.addFinalizer(
            sessionScope,
            Effect.sync(() => bridgedKeepers.delete(holder)),
          )
        })
      const rebridge = (holder: string, network: SandboxPrefix) =>
        Effect.gen(function* () {
          if (bridgedKeepers.has(holder)) return
          bridgedKeepers.add(holder)
          yield* Scope.addFinalizer(
            sessionScope,
            Effect.sync(() => bridgedKeepers.delete(holder)),
          )
          yield* bridgeInto({
            runtimeExecutable,
            execServer,
            outbound: endpoints.outbound,
            served: [],
            into: network,
          }).pipe(
            Effect.provide(context),
            Scope.provide(sessionScope),
            Effect.tapError(() =>
              Effect.sync(() => bridgedKeepers.delete(holder)),
            ),
          )
        })
      const keptOwnSandbox = (
        grants: OwnMcpServerGrants,
        keep: PlaceServerKeep,
        via: SandboxPrefix | undefined,
      ) =>
        Effect.gen(function* () {
          const own = yield* ownRules({
            ...grants,
            readPaths: [...grants.readPaths, ...keep.reads],
          })
          if (keep.init === undefined)
            return yield* plainOwnSandbox(
              grants,
              via,
              "this place's exec server could not hold a sandbox outside the Gateway",
            )
          const args = withKeeperInfo(yield* sandboxOf(own))
          const needs = yield* Effect.forEach(
            keep.needs,
            (entry) =>
              canonicalPath(entry).pipe(Effect.orElseSucceed(() => entry)),
            { concurrency: PATH_LOOKUPS_AT_ONCE },
          ).pipe(Effect.provide(context))
          const kept = yield* keptSandbox({
            folder: keep.folder,
            launch: launchOf(
              via === undefined
                ? bubblewrap(args)
                : {
                    command: via.command,
                    args: [...via.args, BUBBLEWRAP, ...args],
                  },
            ),
            binds: [
              ...new Set([
                own.taskFolder,
                ...own.sharedWritePaths,
                ...own.readViews,
                ...own.executablePaths,
              ]),
            ],
            needs,
            bounds: keeperBounds(
              yield* canonicalBounds(own),
              yield* canonicalAll(keep.reads),
              yield* canonicalAll(keep.taskOwn),
            ),
            init: keep.init,
            compare: keep.compare,
            network: rules.network,
            scoped: launcher !== null && via === undefined,
          }).pipe(Effect.provide(context), Effect.result)
          if (
            Result.isFailure(kept) &&
            kept.failure._tag === "SandboxKeeperNotKnownGone"
          )
            return yield* new HostSandboxUnavailable({
              message: `The sandbox kept outside the Gateway for this place's server is not known to have ended, so nothing was started beside it: ${kept.failure.message}`,
            })
          if (
            Result.isFailure(kept) &&
            kept.failure._tag === "SandboxKeeperUnrecorded"
          )
            return yield* new HostSandboxUnavailable({
              message: `The sandbox kept outside the Gateway for this place's server could not be recorded, so nothing was started in it or beside it: ${kept.failure.message}`,
            })
          if (Result.isFailure(kept)) {
            yield* Effect.logWarning(
              "A held server's sandbox could not be kept outside the Gateway, so it starts in this place's plain sandbox and its terminals end with the Gateway.",
              { folder: keep.folder, cause: kept.failure.message },
            )
            return yield* plainOwnSandbox(
              grants,
              via,
              `its sandbox could not be kept outside the Gateway: ${kept.failure.message}`,
            )
          }
          if (via !== undefined && kept.success.fresh)
            yield* bridgedBySession(kept.success.holder)
          if (via !== undefined && !kept.success.fresh)
            yield* rebridge(kept.success.holder, kept.success.network)
          return kept.success
        })
      if (!bridged) {
        return {
          ...bubblewrap(sandbox),
          ...commandPrefix((args) => bubblewrap(args).args),
          mcpServer: bubblewrap(mcpServerSandbox),
          ownMcpServer: (grants) =>
            rules.profile === "yours"
              ? Effect.succeed(bubblewrap(mcpServerSandbox))
              : grants.keep !== undefined
                ? keptOwnSandbox(grants, grants.keep, undefined).pipe(
                    Effect.map((kept) => kept.relay),
                  )
                : ownSandbox(grants).pipe(Effect.map(bubblewrap)),
          readOnly: bubblewrap(readOnlySandbox),
          hostsCommands: linux.profile === "sandboxed",
          leavesSandbox:
            linux.profile === "yours" && linux.readOnly === undefined,
          ...reach,
        } satisfies SandboxedCommand
      }
      const join = yield* bridgeInto({
        runtimeExecutable,
        execServer,
        ...endpoints,
      })
      return {
        command: join.command,
        args: [...join.args, "/usr/bin/bwrap", ...sandbox],
        ...commandPrefix((args) => [...join.args, "/usr/bin/bwrap", ...args]),
        mcpServer: {
          command: join.command,
          args: [...join.args, "/usr/bin/bwrap", ...mcpServerSandbox],
        },
        ownMcpServer: (grants) =>
          rules.profile !== "yours" && grants.keep !== undefined
            ? keptOwnSandbox(grants, grants.keep, join).pipe(
                Effect.tap((kept) =>
                  kept.network === undefined
                    ? unprivileged(join).pipe(
                        Effect.flatMap((network) =>
                          holdNetworkInside(network, grants),
                        ),
                      )
                    : holdNetworkInside(kept.network, grants),
                ),
                Effect.map((kept) => kept.relay),
              )
            : unprivileged(join).pipe(
                Effect.flatMap((network) => holdNetworkInside(network, grants)),
                Effect.andThen(
                  rules.profile === "yours"
                    ? Effect.succeed(mcpServerSandbox)
                    : ownSandbox(grants),
                ),
                Effect.map((args) => ({
                  command: join.command,
                  args: [...join.args, "/usr/bin/bwrap", ...args],
                })),
              ),
        readOnly: {
          command: join.command,
          args: [...join.args, "/usr/bin/bwrap", ...readOnlySandbox],
        },
        hostsCommands: linux.profile === "sandboxed",
        leavesSandbox:
          linux.profile === "yours" && linux.readOnly === undefined,
        ...reach,
      } satisfies SandboxedCommand
    }
    return yield* new HostSandboxUnavailable({
      message: `This computer's operating system, ${process.platform}, has no sandbox.`,
    })
  })
}
