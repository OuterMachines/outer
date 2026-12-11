import { Schema } from "effect"

const SeatbeltPathsSchema = Schema.Array(Schema.String)

const SeatbeltEndpointSchema = Schema.Struct({
  address: Schema.String,
  port: Schema.Int,
})

const ClosedSeatbeltGrantsSchema = Schema.Struct({
  kind: Schema.Literal("closed"),
  reads: SeatbeltPathsSchema,
  executableMaps: SeatbeltPathsSchema,
  executables: SeatbeltPathsSchema,
  executableFolders: SeatbeltPathsSchema,
  writes: SeatbeltPathsSchema,
  unwritable: SeatbeltPathsSchema,
  unwritableNamesBelow: Schema.Array(
    Schema.Struct({ folder: Schema.String, names: SeatbeltPathsSchema }),
  ),
  fixed: SeatbeltPathsSchema,
  fixedEntriesOf: SeatbeltPathsSchema,
  fixedNamesBelow: Schema.Array(
    Schema.Struct({ folder: Schema.String, names: SeatbeltPathsSchema }),
  ),
  fixedEntriesBelow: Schema.Array(
    Schema.Struct({ folder: Schema.String, inside: SeatbeltPathsSchema }),
  ),
  unlisted: SeatbeltPathsSchema,
  hereDocumentFiles: Schema.Boolean,
  childProcesses: Schema.Boolean,
  network: Schema.Literals(["allow", "deny"]),
  outboundEndpoints: Schema.Array(SeatbeltEndpointSchema),
  loopback: Schema.Boolean,
  modelEndpointPort: Schema.optional(Schema.Int),
  localHttpPorts: Schema.Array(Schema.Int),
  unixSockets: SeatbeltPathsSchema,
  outsideUnixSockets: Schema.Boolean,
  readLiterals: SeatbeltPathsSchema,
  ownTerminals: Schema.Boolean,
  userRecordLookup: Schema.Boolean,
  networkServices: Schema.Boolean,
  deniedSocketFolders: SeatbeltPathsSchema,
}).annotate({
  identifier: "ClosedSeatbeltGrants",
  description:
    "What a process under a deny-by-default Seatbelt profile may do: read, map, run and write only the named paths, never writing into an unwritable path even inside a written one, nor into an entry of unwritableNamesBelow's names inside a folder directly in its folder, reach only the named endpoints and sockets, never a Unix socket inside a folder of deniedSocketFolders even with the network allowed, and use only the named system services. With the network allowed it reaches every IP endpoint, but of Unix sockets only the named ones, the system's name resolver at /private/var/run/mDNSResponder and those inside the paths it writes, so a socket another program of the account listens on, such as a container engine's in the home folder, stays out of its reach; outsideUnixSockets lifts that for the owner's own read-only commands. A fixed path, each entry directly inside a folder of fixedEntriesOf, each entry of fixedNamesBelow's names inside a folder directly in its folder, and each entry directly inside a folder directly in fixedEntriesBelow's folder or inside one of its inside paths, may be written into but never made, removed, renamed or replaced, so a path the Gateway acts on by name cannot become a link to somewhere else. With hereDocumentFiles, a regular file named sh-thd- and digits may still be made and removed directly in a folder of fixedEntriesOf that is not unlisted, and directly in each folder whose entries fixedEntriesBelow fixes: /bin/bash 3.2 makes the temporary file of a here-document or a here-string under that name in its working folder, since it never reads TMPDIR for one and the system temp folders are closed. A granted folder that is also unlisted is granted only below itself: its entries can be used by name, and the folder itself can be looked up and stat'ed but not listed.",
})
export type ClosedSeatbeltGrants = typeof ClosedSeatbeltGrantsSchema.Type

const OpenSeatbeltGrantsSchema = Schema.Struct({
  kind: Schema.Literal("open"),
  writes: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("within"),
      roots: SeatbeltPathsSchema,
    }),
    Schema.Struct({
      kind: Schema.Literal("except"),
      protectedPaths: SeatbeltPathsSchema,
      reopened: SeatbeltPathsSchema,
    }),
  ]),
  network: Schema.Boolean,
  deniedSocketFolders: SeatbeltPathsSchema,
}).annotate({
  identifier: "OpenSeatbeltGrants",
  description:
    "What a process under an allow-by-default Seatbelt profile may not do: with writes within, write anywhere but its roots, the terminal devices and the developer tools' cache; with writes except, write into its protected paths other than the reopened ones, and never into a protected path inside a reopened one; without network, reach anything but Unix sockets; and never reach a Unix socket inside a folder of deniedSocketFolders.",
})
export type OpenSeatbeltGrants = typeof OpenSeatbeltGrantsSchema.Type

export const SeatbeltGrantsSchema = Schema.Union([
  ClosedSeatbeltGrantsSchema,
  OpenSeatbeltGrantsSchema,
])
export type SeatbeltGrants = typeof SeatbeltGrantsSchema.Type

export const SEATBELT_EXECUTABLE = "/usr/bin/sandbox-exec"

const CLOSED_PRIVATE_ALIASES = ["/tmp", "/var"]

const OPEN_PRIVATE_ALIASES = ["/tmp", "/var", "/etc"]

const WRITABLE_DEVICES = [
  "/dev/null",
  "/dev/zero",
  "/dev/random",
  "/dev/urandom",
  "/dev/stdout",
  "/dev/stderr",
  "/dev/tty",
]

const WRITABLE_DEVICE_PREFIXES = ["/dev/fd/", "/dev/ttys"]

const DEVELOPER_TOOL_CACHE =
  '(allow file-write* (regex #"^(/private)?/var/folders/[^/]+/[^/]+/T/xcrun_db(-[^/]+)?$"))'

const OWN_TERMINALS = [
  "(allow pseudo-tty)",
  '(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))',
  '(allow file-read* file-write* file-ioctl (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))',
].join(" ")

const USER_RECORD_LOOKUP =
  '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))'

const PROCESS_INSPECTION =
  "process-info-pidinfo process-info-pidfdinfo process-info-pidfileportinfo process-info-rusage process-info-ledger"

const OWN_PROCESS_INFORMATION = [
  `(deny ${PROCESS_INSPECTION})`,
  `(allow ${PROCESS_INSPECTION} (target same-sandbox))`,
  '(allow process-info-pidinfo (require-all (signing-identifier "com.apple.nohup") (process-attribute is-platform-binary)))',
  '(deny sysctl-read (sysctl-name-prefix "kern.proc.") (sysctl-name-regex #"^kern\\.procargs"))',
].join(" ")

const NETWORK_SERVICE_NAMES = [
  "com.apple.bsd.dirhelper",
  "com.apple.system.opendirectoryd.membership",
  "com.apple.SecurityServer",
  "com.apple.networkd",
  "com.apple.ocspd",
  "com.apple.trustd.agent",
  "com.apple.TrustEvaluationAgent",
  "com.apple.SystemConfiguration.DNSConfiguration",
  "com.apple.SystemConfiguration.configd",
]

const NAME_RESOLVER_SOCKET = "/private/var/run/mDNSResponder"

const OUTSIDE_UNIX_SOCKETS_DENIED =
  "(deny network-outbound (remote unix-socket))"

const PATH_FILTER = /\((literal|subpath|prefix) "((?:[^"\\]|\\.)*)"\)/gu

function topLevelRules(profile: string) {
  const rules: Array<string> = []
  let depth = 0
  let start = 0
  let quoted = false
  for (let index = 0; index < profile.length; index += 1) {
    const character = profile[index]
    if (quoted) {
      if (character === "\\") index += 1
      else if (character === '"') quoted = false
      continue
    }
    if (character === '"') quoted = true
    else if (character === "(") {
      if (depth === 0) start = index
      depth += 1
    } else if (character === ")") {
      depth -= 1
      if (depth === 0) rules.push(profile.slice(start, index + 1))
    }
  }
  return rules
}

function pathFilters(rule: string) {
  return [...rule.matchAll(PATH_FILTER)].map((match) => ({
    kind: match[1],
    path: (match[2] ?? "").replace(/\\(.)/gu, "$1"),
  }))
}

export function seatbeltReachesOnlyItsOwnUnixSockets(profile: string) {
  const rules = topLevelRules(profile)
  const denied = rules.indexOf(OUTSIDE_UNIX_SOCKETS_DENIED)
  if (denied < 0 || rules.lastIndexOf("(allow network*)") > denied) return false
  const written = rules
    .filter((rule) => rule.startsWith("(allow file-write* "))
    .flatMap(pathFilters)
  const writtenCovers = (socket: { kind?: string; path: string }) =>
    written.some((root) =>
      root.kind === "subpath"
        ? socket.path === root.path || socket.path.startsWith(`${root.path}/`)
        : root.kind === "prefix"
          ? socket.path.startsWith(root.path)
          : socket.kind === "literal" && socket.path === root.path,
    )
  return rules
    .slice(denied + 1)
    .filter((rule) => rule.startsWith("(allow network"))
    .every(
      (rule) =>
        rule.startsWith("(allow network-outbound (") &&
        !rule.includes("(remote ") &&
        pathFilters(rule).length > 0 &&
        pathFilters(rule).every(
          (socket) =>
            (socket.kind === "literal" &&
              socket.path === NAME_RESOLVER_SOCKET) ||
            writtenCovers(socket),
        ),
    )
}

const NETWORK_SERVICES = [
  "(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))",
  `(allow mach-lookup ${NETWORK_SERVICE_NAMES.map((service) => `(global-name ${literal(service)})`).join(" ")})`,
].join(" ")

function literal(value: string) {
  return JSON.stringify(value)
}

function privateForm(path: string, aliases: ReadonlyArray<string>) {
  return aliases.some((alias) => path === alias || path.startsWith(`${alias}/`))
    ? `/private${path}`
    : path
}

export function closedSeatbeltPath(path: string) {
  return privateForm(path, CLOSED_PRIVATE_ALIASES)
}

function closedForms(paths: ReadonlyArray<string>) {
  return [
    ...new Set(paths.flatMap((path) => [path, closedSeatbeltPath(path)])),
  ].sort()
}

function openForms(paths: ReadonlyArray<string>) {
  return [
    ...new Set(
      paths.flatMap((path) => {
        const form = privateForm(path, OPEN_PRIVATE_ALIASES)
        return form === path ? [path] : [path, form]
      }),
    ),
  ].sort()
}

function within(paths: ReadonlyArray<string>, unlisted: ReadonlySet<string>) {
  return paths.flatMap((path) =>
    unlisted.has(path)
      ? [`(prefix ${literal(`${path}/`)})`]
      : [`(subpath ${literal(path)})`, `(literal ${literal(path)})`],
  )
}

function subpaths(paths: ReadonlyArray<string>) {
  return paths.map((path) => `(subpath ${literal(path)})`).join(" ")
}

function literals(paths: ReadonlyArray<string>) {
  return paths.map((path) => `(literal ${literal(path)})`).join(" ")
}

export function unwritableWithin(
  paths: ReadonlyArray<string>,
  writable: ReadonlyArray<string>,
) {
  const inside = (path: string, root: string) => path.startsWith(`${root}/`)
  return paths.filter(
    (path) =>
      writable.some((root) => inside(path, root)) &&
      !writable.some((root) => root === path || inside(root, path)),
  )
}

function escapedRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function fixedFilters(grants: ClosedSeatbeltGrants) {
  return [
    ...closedForms(grants.fixed).map((path) => `(literal ${literal(path)})`),
    ...closedForms(grants.fixedEntriesOf).map(
      (path) => `(regex ${literal(`^${escapedRegex(path)}/[^/]+$`)})`,
    ),
    ...grants.fixedNamesBelow.flatMap((below) =>
      closedForms([below.folder]).map(
        (path) =>
          `(regex ${literal(`^${escapedRegex(path)}/[^/]+/(${below.names.map(escapedRegex).join("|")})$`)})`,
      ),
    ),
    ...grants.fixedEntriesBelow.flatMap((below) =>
      closedForms([below.folder]).flatMap((path) =>
        ["", ...below.inside.map((inside) => `/${escapedRegex(inside)}`)].map(
          (inside) =>
            `(regex ${literal(`^${escapedRegex(path)}/[^/]+${inside}/[^/]+$`)})`,
        ),
      ),
    ),
  ]
}

const HERE_DOCUMENT_FILE = "sh-thd-[0-9]+"

function hereDocumentFilters(
  grants: ClosedSeatbeltGrants,
  unlisted: ReadonlySet<string>,
) {
  if (!grants.hereDocumentFiles) return []
  return [
    ...closedForms(grants.fixedEntriesOf)
      .filter((path) => !unlisted.has(path))
      .map(
        (path) =>
          `(regex ${literal(`^${escapedRegex(path)}/${HERE_DOCUMENT_FILE}$`)})`,
      ),
    ...grants.fixedEntriesBelow.flatMap((below) =>
      closedForms([below.folder]).flatMap((path) =>
        ["", ...below.inside.map((inside) => `/${escapedRegex(inside)}`)].map(
          (inside) =>
            `(regex ${literal(`^${escapedRegex(path)}/[^/]+${inside}/${HERE_DOCUMENT_FILE}$`)})`,
        ),
      ),
    ),
  ]
}

function localOutbound(port: number) {
  return `(allow network-outbound (remote tcp4 "localhost:${port}"))`
}

function traversalLiterals(paths: ReadonlyArray<string>) {
  const roots = new Set<string>()
  if (paths.length > 0) roots.add("/")
  for (const path of paths) {
    let parent = path.slice(0, path.lastIndexOf("/")) || "/"
    while (parent !== "/") {
      roots.add(parent)
      parent = parent.slice(0, parent.lastIndexOf("/")) || "/"
    }
  }
  return [...roots].sort()
}

function closedProfile(grants: ClosedSeatbeltGrants) {
  const unlisted = new Set(closedForms(grants.unlisted))
  const readable = [
    ...new Set([
      ...closedForms(grants.reads),
      ...closedForms(grants.executableMaps),
    ]),
  ].sort()
  const named = [...new Set([...grants.reads, ...grants.executableMaps])].sort()
  const traversal = traversalLiterals([...readable, ...named])
  const executables = closedForms(grants.executables)
  const executableFolders = closedForms(grants.executableFolders)
  const executableMaps = within(
    closedForms(grants.executableMaps),
    unlisted,
  ).join(" ")
  const writes = within(closedForms(grants.writes), unlisted).join(" ")
  const listedOnlyByName = [
    ...new Set([
      ...traversal,
      ...readable.filter((path) => unlisted.has(path)),
    ]),
  ].sort()
  const unixSockets = literals(
    [...new Set(grants.unixSockets.map(closedSeatbeltPath))].sort(),
  )
  const denied = grants.network === "deny"
  const fixed = fixedFilters(grants)
  const hereDocuments = hereDocumentFilters(grants, unlisted)
  const unwritable = closedForms(grants.unwritable)
  const unwritableNamesBelow = grants.unwritableNamesBelow.flatMap((below) =>
    below.names.length === 0
      ? []
      : closedForms([below.folder]).map(
          (path) =>
            `(regex ${literal(`^${escapedRegex(path)}/[^/]+/(${below.names.map(escapedRegex).join("|")})(/|$)`)})`,
        ),
  )
  return [
    "(version 1)",
    "(deny default)",
    "(allow sysctl-read)",
    OWN_PROCESS_INFORMATION,
    ...(executables.length > 0
      ? [`(allow process-exec ${literals(executables)})`]
      : []),
    ...(executableFolders.length > 0
      ? [
          `(allow process-exec ${within(executableFolders, unlisted)
            .filter((filter) => !filter.startsWith("(literal "))
            .join(" ")})`,
        ]
      : []),
    ...(executableMaps
      ? [`(allow file-map-executable ${executableMaps})`]
      : []),
    ...(grants.childProcesses
      ? ["(allow process-fork)", "(allow signal (target same-sandbox))"]
      : []),
    ...(denied ? [] : ["(allow network*)"]),
    ...(denied || grants.outsideUnixSockets
      ? []
      : [
          OUTSIDE_UNIX_SOCKETS_DENIED,
          `(allow network-outbound ${[literals([NAME_RESOLVER_SOCKET]), writes].filter(Boolean).join(" ")})`,
        ]),
    ...(denied
      ? grants.outboundEndpoints.map(
          (endpoint) =>
            `(allow network-outbound (remote tcp4 ${literal(`${endpoint.address === "127.0.0.1" ? "localhost" : endpoint.address}:${endpoint.port}`)}))`,
        )
      : []),
    ...(denied && grants.loopback
      ? [
          '(allow network-inbound (local ip "localhost:*"))',
          '(allow network-outbound (remote ip "localhost:*"))',
        ]
      : []),
    ...(denied && grants.modelEndpointPort !== undefined
      ? [localOutbound(grants.modelEndpointPort)]
      : []),
    ...(denied
      ? grants.localHttpPorts.flatMap((port) => [
          `(allow network-inbound (local tcp4 "localhost:${port}"))`,
          localOutbound(port),
        ])
      : []),
    ...(unixSockets ? [`(allow network-outbound ${unixSockets})`] : []),
    "(deny file-write*)",
    '(allow file-write* (literal "/dev/null"))',
    ...(writes ? [`(allow file-write* ${writes})`] : []),
    ...(fixed.length > 0
      ? [`(deny file-write-create file-write-unlink ${fixed.join(" ")})`]
      : []),
    ...(hereDocuments.length > 0
      ? [
          `(allow file-write-create file-write-unlink (require-all (vnode-type REGULAR-FILE) (require-any ${hereDocuments.join(" ")})))`,
        ]
      : []),
    ...(unwritable.length > 0
      ? [`(deny file-write* ${subpaths(unwritable)})`]
      : []),
    ...(unwritableNamesBelow.length > 0
      ? [`(deny file-write* ${unwritableNamesBelow.join(" ")})`]
      : []),
    `(allow file-read* ${[
      ...within(readable, unlisted),
      ...traversal
        .filter((root) => root === "/")
        .map((root) => `(literal ${literal(root)})`),
      '(literal "/dev/null")',
    ].join(" ")})`,
    ...(listedOnlyByName.length > 0
      ? [`(allow file-read-metadata ${literals(listedOnlyByName)})`]
      : []),
    ...(grants.readLiterals.length > 0
      ? [`(allow file-read* ${literals(grants.readLiterals)})`]
      : []),
    ...(grants.ownTerminals ? [OWN_TERMINALS] : []),
    ...(grants.userRecordLookup ? [USER_RECORD_LOOKUP] : []),
    ...(grants.networkServices ? [NETWORK_SERVICES] : []),
    ...deniedSockets(closedForms(grants.deniedSocketFolders)),
  ].join(" ")
}

function deniedSockets(folders: ReadonlyArray<string>) {
  return folders.length === 0
    ? []
    : [`(deny network-outbound ${subpaths(folders)})`]
}

function openProfile(grants: OpenSeatbeltGrants) {
  const writes = grants.writes
  return [
    "(version 1)",
    "(allow default)",
    ...(writes.kind === "within"
      ? [
          "(deny file-write*)",
          ...(writes.roots.length > 0
            ? [`(allow file-write* ${subpaths(openForms(writes.roots))})`]
            : []),
          `(allow file-write* ${literals(WRITABLE_DEVICES)} ${WRITABLE_DEVICE_PREFIXES.map((prefix) => `(prefix ${literal(prefix)})`).join(" ")})`,
          DEVELOPER_TOOL_CACHE,
        ]
      : (() => {
          const protectedPaths = openForms(writes.protectedPaths)
          const reopened = openForms(writes.reopened)
          const reProtected = unwritableWithin(protectedPaths, reopened)
          return [
            ...(protectedPaths.length > 0
              ? [`(deny file-write* ${subpaths(protectedPaths)})`]
              : []),
            ...(reopened.length > 0
              ? [`(allow file-write* ${subpaths(reopened)})`]
              : []),
            ...(reProtected.length > 0
              ? [`(deny file-write* ${subpaths(reProtected)})`]
              : []),
          ]
        })()),
    ...(grants.network
      ? []
      : [
          "(deny network*)",
          "(allow network* (remote unix-socket))",
          "(allow network* (local unix-socket))",
        ]),
    ...deniedSockets(openForms(grants.deniedSocketFolders)),
  ].join(" ")
}

export function seatbeltProfile(grants: SeatbeltGrants) {
  return grants.kind === "closed" ? closedProfile(grants) : openProfile(grants)
}

export function closedSeatbeltGrants(
  grants: Partial<Omit<ClosedSeatbeltGrants, "kind">> &
    Pick<ClosedSeatbeltGrants, "reads" | "writes" | "network">,
): ClosedSeatbeltGrants {
  return {
    kind: "closed",
    executableMaps: [],
    executables: [],
    executableFolders: [],
    unwritable: [],
    unwritableNamesBelow: [],
    fixed: [],
    fixedEntriesOf: [],
    fixedNamesBelow: [],
    fixedEntriesBelow: [],
    unlisted: [],
    hereDocumentFiles: false,
    childProcesses: false,
    outboundEndpoints: [],
    loopback: false,
    localHttpPorts: [],
    unixSockets: [],
    outsideUnixSockets: false,
    readLiterals: [],
    ownTerminals: false,
    userRecordLookup: false,
    networkServices: false,
    deniedSocketFolders: [],
    ...grants,
  }
}
