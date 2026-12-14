import { DEFAULT_RUNNER_TRANSPORT_POLICY } from "@outer/invocation-runtime-protocol"
import {
  RUNTIME_EXECUTABLE_SERVES_ENVIRONMENT,
  RUNTIME_EXECUTABLE_SERVES_PLACE_FILES,
} from "@outer/services/runtime-executable/types"
import {
  type PlacePoolPreparationInput,
  PlaceError,
  placeError,
} from "@outer/services/place"
import {
  darwinDeveloperGitPath,
  type HostProcessPlacePayload,
  HostSandboxUnavailable,
  ISOLATED_HOST_SANDBOX_HAS_OWN_LOOPBACK,
  type HostProcessFolderSandbox,
  hostDesktopSession,
  hostProcessFingerprint,
  localPlaceHub,
  sandboxCommandPath,
} from "@outer/services/host-process"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Cause,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Ref,
  Schema,
  Scope,
  type Types,
} from "effect"
import type {
  PlaceInstance,
  PreparedTaskExecution,
  PreparedTaskPlace,
  SharedInstanceEndpoints,
} from "#outer/place/runtime"
import {
  attachTaskPlaceSession,
  attachTaskHostPlaceEgress,
  type McpServerNetwork,
  type TaskPlaceSessionInstance,
  type TaskPlaceSessionOpen,
  type TaskPlaceSessionServices,
} from "#outer/place/session-attach"
import { type ExecutorWorker, openExecutorWorker } from "#outer/place/worker"
import {
  channelForPhysicalResource,
  decodeHostProcessPhysicalValue,
  folderSandboxOf,
  ownFilesStoreOf,
} from "#outer/execution-host/runner-host"
import { projectRuntimePackPaths } from "#outer/execution-host/runtime-pack-paths"
import { projectAttemptApiClient } from "#outer/execution-host/attempt-api-client"
import { isolatedLaunchDeclaration } from "#outer/execution-host/own-place-launch"
import { listenCellEgressLaunch } from "#outer/execution-host/cell-egress-launch"
import type { CellEgressBrokerApi } from "#outer/egress/cell-egress-broker"
import { MCP_SERVER_NETWORK_ENVIRONMENT_NAMES } from "@outer/services/sandbox"
import { openInstanceModelEndpoint } from "#outer/execution-host/host-model-endpoint"
import {
  isManagerComputerRunnerProfile,
  MANAGER_COMPUTER_RUNNER_PROVIDER_ID,
} from "#outer/execution-host/manager-computer-runner"
import {
  TASK_HTTP_PORT_ENVIRONMENT,
  localHttpPortIsFree,
  reserveInstanceLocalHttpPorts,
  reserveTaskHttpPort,
} from "#outer/execution-host/local-http-ports"
import {
  forwardedServices,
  listenServiceForwarders,
} from "#outer/private-network/service-forwarders"
import * as Crypto from "@outer/utils/crypto"
import { apiClientShim } from "#outer/egress/held-egress-files"
import { warmApiClient } from "#outer/egress/held-egress"
import { TASK_OUTER } from "#outer/folders/copy-on-edit/task-folder"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"

const UNIX_SOCKET_PATH_BYTES = 103

const openInstanceRelay = (input: {
  readonly broker: CellEgressBrokerApi
  readonly egressFolder: string
  readonly fileSystem: FileSystem.FileSystem
  readonly path: Path.Path
}) =>
  Effect.gen(function* () {
    const reserved = yield* reserveInstanceLocalHttpPorts(1).pipe(
      Effect.provideService(FileSystem.FileSystem, input.fileSystem),
    )
    yield* reserved.release
    const port = reserved.ports[0]
    if (port === undefined)
      return yield* placeError({
        code: "launch_failed",
        message: "No port was free for the place's commands to reach Outer.",
      })
    const candidate = input.path.join(input.egressFolder, "api.sock")
    const socketPath =
      Buffer.byteLength(candidate) <= UNIX_SOCKET_PATH_BYTES ? candidate : null
    const listener = yield* input.broker
      .relay({ port, apiSocket: socketPath ?? undefined })
      .pipe(Effect.mapError(hostInstanceFailure))
    const relayId = `pr_${(yield* (yield* Crypto.Crypto).randomUUIDv4.pipe(Effect.orDie)).replaceAll("-", "")}`
    const hub = yield* localPlaceHub
    yield* hub.serveRelays({
      relayId,
      handlers: {
        egress: listener.accept,
        api: listener.acceptApi,
        adopt: (descriptors) =>
          listener
            .adopt(descriptors)
            .pipe(Effect.mapError(hostInstanceFailure)),
        release: listener.release,
      },
    })
    return { listener, relay: { relayId, port, socketPath } }
  })

function slotLaunchPayload(
  payload: HostProcessPlacePayload,
  slot: PlacePoolPreparationInput,
): HostProcessPlacePayload {
  const admission = payload.options.admission
  return {
    ...payload,
    options: {
      ...payload.options,
      admission: {
        ...admission,
        authority: {
          kind: "processor-pool-slot",
          slotId: slot.slotId,
          identity: slot.identity,
          spaceId: slot.spaceId,
          ownerPrincipal: slot.ownerPrincipal,
        },
        grant: { ...admission.grant, grantId: `place:${slot.identity}` },
        cancellation: {
          ...admission.cancellation,
          cancellationId: `place:${slot.identity}`,
        },
      },
    },
  }
}

function within(child: string, parent: string) {
  return child === parent || child.startsWith(`${parent}/`)
}

function readOnlyWritable(input: {
  readonly writablePaths: ReadonlyArray<string>
  readonly workspace: PreparedTaskPlace["workspace"]
  readonly folders: HostInstanceFolders
}) {
  return [
    ...new Set([
      ...input.writablePaths,
      ...INSTANCE_SCRATCH.map((entry) => `${input.folders.instance}/${entry}`),
      input.workspace.processorDir,
      input.workspace.extraDir,
      input.workspace.primaryDir,
    ]),
  ].sort()
}

const INSTANCE_SCRATCH = ["home", "tmp", "egress"]

const PLACE_INSTANCE_KEPT = Duration.zero

type HostInstanceFolders = {
  readonly instance: string
  readonly tasks: string | undefined
  readonly taskRoot: string
  readonly custody: string
}

const FOLDER_READ_VIEWS = "versions"

function folderReadViewsOf(path: string, custody: string) {
  if (!path.startsWith(`${custody}/`)) return path
  const [folder, views, version] = path.slice(custody.length + 1).split("/")
  return folder === undefined ||
    folder === "" ||
    views !== FOLDER_READ_VIEWS ||
    version === undefined ||
    version === ""
    ? path
    : `${custody}/${folder}/${FOLDER_READ_VIEWS}`
}

type HostSessionPaths = {
  readonly hostBinding: Pick<
    TaskPlaceSessionOpen["workspace"]["hostBinding"],
    "allowedReadPaths" | "allowedWritePaths" | "allowedExecutablePaths"
  >
  readonly folderExecutionDirectory: TaskPlaceSessionOpen["workspace"]["init"]["folderExecutionDirectory"]
  readonly exchangeDir: string | undefined
  readonly laidOutFolders?: ReadonlyArray<string>
}

function sessionPathsOf(open: TaskPlaceSessionOpen): HostSessionPaths {
  return {
    hostBinding: open.workspace.hostBinding,
    folderExecutionDirectory: open.workspace.init.folderExecutionDirectory,
    exchangeDir: open.workspace.init.runnerDirectories?.exchangeDir,
  }
}

function confinementOf(input: {
  readonly open: HostSessionPaths
  readonly workspace: PreparedTaskPlace["workspace"]
  readonly folders: HostInstanceFolders
  readonly packPaths: {
    readonly readPaths: ReadonlyArray<string>
    readonly executablePaths: ReadonlyArray<string>
  }
}) {
  const hostBinding = input.open.hostBinding
  const sandbox = folderSandboxOf({
    folderExecutionDirectory: input.open.folderExecutionDirectory,
  })
  const exchange = input.open.exchangeDir
  const tasks = input.folders.tasks
  const taskFolder =
    sandbox !== null &&
    tasks !== undefined &&
    within(sandbox.taskFolder, tasks) &&
    sandbox.taskFolder !== tasks
      ? sandbox.taskFolder
      : undefined
  const ownFiles = ownFilesStoreOf({
    folderExecutionDirectory: input.open.folderExecutionDirectory,
  })
  const ownFilesRoot = ownFiles
    ?.split("/")
    .slice(0, -MESSAGE_FILES_DIRECTORY.split("/").length)
    .join("/")
  const othersOwnFiles =
    taskFolder === undefined || ownFilesRoot === undefined
      ? undefined
      : ownFilesRoot.slice(0, ownFilesRoot.lastIndexOf("/"))
  const general = (path: string) =>
    taskFolder !== undefined && tasks !== undefined && within(path, taskFolder)
      ? tasks
      : othersOwnFiles !== undefined &&
          ownFilesRoot !== undefined &&
          within(path, ownFilesRoot)
        ? othersOwnFiles
        : within(path, input.folders.taskRoot)
          ? input.folders.instance
          : path
  const othersFolders = [
    ...(taskFolder !== undefined && tasks !== undefined ? [tasks] : []),
    ...(othersOwnFiles === undefined ? [] : [othersOwnFiles]),
    ...(input.folders.instance !== input.folders.taskRoot &&
    within(input.folders.taskRoot, input.folders.instance)
      ? [input.folders.instance]
      : []),
  ]
  const unlisted =
    othersFolders.length === 0 ? {} : { unlistedFolders: othersFolders }
  const kept = (paths: ReadonlyArray<string>) =>
    [
      ...new Set(
        paths
          .filter((path) => exchange === undefined || !within(path, exchange))
          .map(general),
      ),
    ].sort()
  const readable = (paths: ReadonlyArray<string>) =>
    kept(paths.map((path) => folderReadViewsOf(path, input.folders.custody)))
  const readViewsOf = (paths: ReadonlyArray<string>) =>
    readable(
      taskFolder === undefined
        ? paths
        : paths.filter((path) => !path.startsWith(`${taskFolder}/`)),
    )
  const readOnlyNames =
    sandbox === null || taskFolder === undefined
      ? []
      : [
          ...new Set(
            sandbox.readViews.flatMap((path) => {
              const name = path.startsWith(`${taskFolder}/`)
                ? path.slice(taskFolder.length + 1)
                : ""
              return name === "" || name.includes("/") ? [] : [name]
            }),
          ),
        ].sort()
  const readOnlyBelow =
    tasks === undefined || readOnlyNames.length === 0
      ? {}
      : { unwritableNamesBelow: [{ folder: tasks, names: readOnlyNames }] }
  const statePaths = [input.workspace.processorDir, input.workspace.extraDir]
  const writable =
    sandbox?.readOnly === undefined
      ? undefined
      : readOnlyWritable({
          writablePaths: sandbox.readOnly.writablePaths,
          workspace: input.workspace,
          folders: input.folders,
        })
  const laidOut = (paths: ReadonlyArray<string> | undefined) => {
    const pinned: Types.Mutable<
      Pick<HostProcessFolderSandbox, "laidOutFolders" | "laidOutBelow">
    > = {}
    if (paths !== undefined)
      pinned.laidOutFolders = paths.filter((path) => general(path) === path)
    if (taskFolder !== undefined && tasks !== undefined)
      pinned.laidOutBelow = [{ folder: tasks, inside: [TASK_OUTER] }]
    return pinned
  }
  const folderSandbox: HostProcessFolderSandbox =
    sandbox === null
      ? {
          taskFolder: input.folders.instance,
          ...laidOut(input.open.laidOutFolders),
          readViews: readable(hostBinding.allowedReadPaths),
          sharedWritePaths: [input.folders.instance],
          ...unlisted,
        }
      : writable !== undefined
        ? {
            ...sandbox,
            readViews: readViewsOf(sandbox.readViews),
            sharedWritePaths: kept(sandbox.sharedWritePaths),
            readOnly: { writablePaths: writable },
          }
        : {
            taskFolder: general(sandbox.taskFolder),
            ...laidOut(sandbox.laidOutFolders),
            readViews: readViewsOf(sandbox.readViews),
            ...readOnlyBelow,
            sharedWritePaths: kept(sandbox.sharedWritePaths),
            ...unlisted,
          }
  return {
    allowedReadPaths: readable([
      ...hostBinding.allowedReadPaths,
      ...statePaths,
      ...input.packPaths.readPaths,
      input.folders.instance,
    ]),
    allowedWritePaths:
      writable ??
      kept([
        ...hostBinding.allowedWritePaths,
        ...statePaths,
        input.folders.instance,
      ]),
    allowedExecutablePaths: readable([
      ...(hostBinding.allowedExecutablePaths ?? []),
      ...input.packPaths.executablePaths,
    ]),
    mcpServerReadPaths: readable([
      ...hostBinding.allowedReadPaths,
      ...statePaths,
      input.folders.instance,
    ]),
    folderSandbox,
  }
}

const HostPathsSchema = Schema.Array(Schema.String)

export const HostConfinementSchema = Schema.Struct({
  allowedReadPaths: HostPathsSchema,
  allowedWritePaths: HostPathsSchema,
  allowedExecutablePaths: HostPathsSchema,
  mcpServerReadPaths: HostPathsSchema,
  folderSandbox: Schema.Struct({
    taskFolder: Schema.String,
    laidOutFolders: Schema.optional(HostPathsSchema),
    laidOutBelow: Schema.optional(
      Schema.Array(
        Schema.Struct({ folder: Schema.String, inside: HostPathsSchema }),
      ),
    ),
    readViews: HostPathsSchema,
    unwritableNamesBelow: Schema.optional(
      Schema.Array(
        Schema.Struct({ folder: Schema.String, names: HostPathsSchema }),
      ),
    ),
    sharedWritePaths: HostPathsSchema,
    readOnly: Schema.optional(
      Schema.Struct({ writablePaths: HostPathsSchema }),
    ),
    unlistedFolders: Schema.optional(HostPathsSchema),
  }),
})

type HostConfinement = typeof HostConfinementSchema.Type

function managerComputerConfinementOf(input: {
  readonly open: TaskPlaceSessionOpen
  readonly workspace: PreparedTaskPlace["workspace"]
  readonly folders: HostInstanceFolders
  readonly packPaths: {
    readonly readPaths: ReadonlyArray<string>
    readonly executablePaths: ReadonlyArray<string>
  }
}): HostConfinement {
  const sandbox = folderSandboxOf({
    folderExecutionDirectory:
      input.open.workspace.init.folderExecutionDirectory,
  })
  const folders =
    sandbox === null
      ? []
      : [sandbox.taskFolder, ...sandbox.readViews, ...sandbox.sharedWritePaths]
  const outsideFolders = (paths: ReadonlyArray<string>) =>
    [
      ...new Set(
        paths
          .filter(
            (path) =>
              !within(path, input.folders.custody) &&
              !folders.some(
                (folder) => within(path, folder) || within(folder, path),
              ),
          )
          .map((path) =>
            within(path, input.folders.instance)
              ? input.folders.instance
              : exchange !== undefined &&
                  exchangeOfSpace !== undefined &&
                  within(path, exchange)
                ? exchangeOfSpace
                : path,
          ),
      ),
    ].sort()
  const hostBinding = input.open.workspace.hostBinding
  const exchange = input.open.workspace.init.runnerDirectories?.exchangeDir
  const exchangeOfSpace = exchange?.slice(0, exchange.lastIndexOf("/"))
  const own = [
    input.folders.instance,
    input.workspace.processorDir,
    input.workspace.extraDir,
  ]
  return {
    allowedReadPaths: outsideFolders([
      ...hostBinding.allowedReadPaths,
      ...own,
      ...input.packPaths.readPaths,
    ]),
    allowedWritePaths: outsideFolders([
      ...hostBinding.allowedWritePaths,
      ...own,
    ]),
    allowedExecutablePaths: outsideFolders([
      ...(hostBinding.allowedExecutablePaths ?? []),
      ...input.packPaths.executablePaths,
    ]),
    mcpServerReadPaths: outsideFolders([
      ...hostBinding.allowedReadPaths,
      ...own,
    ]),
    folderSandbox: {
      taskFolder: input.folders.instance,
      readViews: [],
      sharedWritePaths: [],
    },
  }
}

function ownFolderSandbox(input: {
  readonly open: HostSessionPaths
  readonly workspace: PreparedTaskPlace["workspace"]
  readonly folders: HostInstanceFolders
  readonly readOnlyCheckouts?: ReadonlyArray<string>
}): HostProcessFolderSandbox {
  const sandbox = folderSandboxOf({
    folderExecutionDirectory: input.open.folderExecutionDirectory,
  })
  const sorted = (paths: ReadonlyArray<string> | undefined) =>
    [...new Set(paths ?? [])].sort()
  const readable = (paths: ReadonlyArray<string> | undefined) =>
    sorted(paths?.map((path) => folderReadViewsOf(path, input.folders.custody)))
  if (sandbox?.readOnly !== undefined)
    return {
      ...sandbox,
      readViews: readable(sandbox.readViews),
      readOnly: {
        writablePaths: readOnlyWritable({
          writablePaths: sandbox.readOnly.writablePaths,
          workspace: input.workspace,
          folders: input.folders,
        }),
      },
    }
  return {
    taskFolder: input.folders.instance,
    readViews: readable([
      ...(sandbox?.readViews ?? []),
      ...(input.readOnlyCheckouts ?? []),
    ]),
    sharedWritePaths: sorted(sandbox?.sharedWritePaths),
  }
}

type SessionPortFree = (port: number) => Effect.Effect<boolean>

const portFreeByThePool: SessionPortFree = () => Effect.succeed(true)

function takeFree(free: Set<number>, count: number, portFree: SessionPortFree) {
  return Effect.gen(function* () {
    const taken: Array<number> = []
    for (const port of free) {
      if (taken.length === count) break
      if (yield* portFree(port)) taken.push(port)
    }
    if (taken.length < count) return undefined
    for (const port of taken) free.delete(port)
    return taken
  })
}

function giveBack(free: Set<number>, taken: ReadonlyArray<number>) {
  return Effect.sync(() => {
    for (const port of taken) free.add(port)
  })
}

function takePorts(
  free: Set<number>,
  count: number,
  portFree: SessionPortFree,
) {
  return Effect.acquireRelease(
    Effect.flatMap(takeFree(free, count, portFree), (taken) =>
      taken === undefined
        ? placeError({
            code: "launch_failed",
            message: `This place instance has ${free.size} of the ${count} local HTTP ports a spare needs free; its sessions hold the rest.`,
          })
        : Effect.succeed(taken),
    ),
    (taken) => giveBack(free, taken),
  )
}

function siblingKey(key: string, index: number) {
  return index === 0 ? key : `${key}:${index}`
}

const SESSION_INSTANCES_LAUNCHED_WITHOUT_ROOM = 3

type HostSessionSpare = {
  readonly instance: string | undefined
  readonly worker: ExecutorWorker
  readonly localHttpPorts: ReadonlyArray<number>
  readonly unspare: Effect.Effect<void>
}

const INSTANCE_LOCAL_HTTP_PORTS = 32
const RUNNER_HOST_LOCAL_HTTP_PORTS = 3

const OWN_GIT_CONFIGURATION_NAMES = [
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_KEY_0",
  "GIT_CONFIG_VALUE_0",
]

function ownGitConfiguration(environment: Readonly<Record<string, string>>) {
  return Object.fromEntries(
    OWN_GIT_CONFIGURATION_NAMES.flatMap((name) => {
      const value = environment[name]
      return value === undefined ? [] : [[name, value] as const]
    }),
  )
}

const ownDesktopEnvironment = Effect.gen(function* () {
  const uid = process.getuid?.()
  if (uid === undefined) return {}
  return Option.match(yield* hostDesktopSession(uid), {
    onNone: (): Readonly<Record<string, string>> => ({}),
    onSome: (session) => session.variables,
  })
})

const PLACE_HTTP_PORTS_ENVIRONMENT = "OUTER_PLACE_HTTP_PORTS"
const PLACE_LOCAL_HTTP_PORTS = 8
const PLACE_INSTANCE_LOCAL_HTTP_PORTS = PLACE_LOCAL_HTTP_PORTS + 1

function writePlaceApiClient(input: {
  readonly folder: string
  readonly projected: {
    readonly command: string
    readonly readPaths?: ReadonlyArray<string>
    readonly executablePaths?: ReadonlyArray<string>
  }
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const command = path.join(input.folder, "outer")
    const staged = path.join(
      input.folder,
      `.outer-${(yield* (yield* Crypto.Crypto).randomUUIDv4.pipe(Effect.orDie)).replaceAll("-", "")}`,
    )
    yield* fs.makeDirectory(input.folder, { recursive: true, mode: 0o700 })
    yield* fs
      .writeFileString(staged, apiClientShim(input.projected.command), {
        mode: 0o700,
      })
      .pipe(
        Effect.andThen(fs.rename(staged, command)),
        Effect.onError(() =>
          fs.remove(staged, { force: true }).pipe(Effect.ignore),
        ),
      )
    yield* warmApiClient(input.projected.command).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Outer's API client could not be run once before the place's first call, so that call waits for the computer's first check of it.",
          { cause: Cause.pretty(cause) },
        ),
      ),
    )
    return {
      command,
      readPaths: [
        ...(input.projected.readPaths ?? [input.projected.command]),
        input.folder,
      ],
      executablePaths: [
        ...(input.projected.executablePaths ?? [input.projected.command]),
        command,
      ],
    }
  })
}

const hostInstanceFailure = (cause: unknown) =>
  placeError({
    code: "launch_failed",
    message:
      cause instanceof Error
        ? cause.message
        : "The place instance could not start.",
    cause,
  })

type HostInstanceLaunchSource = {
  readonly provider: TaskPlaceSessionInstance["resolved"]["registration"]["provider"]
  readonly launchPayload: HostProcessPlacePayload
  readonly cellId: string
  readonly spaceId: string
  readonly personId: string
  readonly profile: TaskPlaceSessionInstance["profile"]
  readonly instanceFolder: string
  readonly services: Pick<
    TaskPlaceSessionServices,
    "egressBroker" | "runtimeExecutable" | "fileSystem" | "path" | "personPath"
  >
  readonly developerGitPath: ReadonlyArray<string>
}

function withDeveloperGit(
  entries: ReadonlyArray<string>,
  developerGitPath: ReadonlyArray<string>,
) {
  const system = entries.findIndex(
    (entry) => entry === "/usr/bin" || entry === "/bin",
  )
  return system < 0
    ? [...entries, ...developerGitPath]
    : [
        ...entries.slice(0, system),
        ...developerGitPath,
        ...entries.slice(system),
      ]
}

const servingPlaceFiles = (source: HostInstanceLaunchSource) =>
  Effect.gen(function* () {
    const projection = source.launchPayload.options.environmentProjection
    const environmentProjection =
      yield* source.services.runtimeExecutable.environmentProjection(
        projection.projectionClass,
        {
          ...Object.fromEntries(
            projection.entries.flatMap((entry) =>
              entry.source === "launch_declaration"
                ? [[entry.name, entry.value] as const]
                : [],
            ),
          ),
          [RUNTIME_EXECUTABLE_SERVES_ENVIRONMENT]:
            RUNTIME_EXECUTABLE_SERVES_PLACE_FILES,
        },
      )
    return {
      ...source.launchPayload,
      options: { ...source.launchPayload.options, environmentProjection },
    }
  })

function retryOccupiedBridgePort<A, E, R>(launch: Effect.Effect<A, E, R>) {
  if (!ISOLATED_HOST_SANDBOX_HAS_OWN_LOOPBACK) return launch
  return Effect.gen(function* () {
    const attempt = yield* Scope.fork(yield* Effect.scope)
    return yield* launch.pipe(
      Scope.provide(attempt),
      Effect.onError(() => Scope.close(attempt, Exit.void)),
    )
  }).pipe(
    Effect.retry({
      times: 2,
      while: (error) => {
        const cause = error instanceof PlaceError ? error.cause : undefined
        if (
          !(cause instanceof HostSandboxUnavailable) ||
          cause.occupiedHostPort === undefined
        )
          return false
        return Effect.logInfo(
          "A reserved host port was taken before the sandbox bridge started.",
          { port: cause.occupiedHostPort },
        ).pipe(Effect.as(true))
      },
    }),
  )
}

export const hostInstanceLauncher =
  (source: HostInstanceLaunchSource) =>
  (
    confinement: HostConfinement | null,
    own: HostProcessFolderSandbox | null,
    crypto: Crypto.Crypto,
    sessionPorts: number,
    serves: "sessions" | "place-files" | "job" = "sessions",
  ) =>
  (slot: PlacePoolPreparationInput) =>
    Effect.gen(function* () {
      const fs = source.services.fileSystem
      const path = source.services.path
      const networkDenied = source.profile.claims.network.direct === "denied"
      const prepare = source.provider.prepare
      if (prepare === undefined)
        return yield* placeError({
          code: "profile_unavailable",
          message: "This host provider cannot prepare a place instance.",
        })
      const home = path.join(source.instanceFolder, "home")
      const temporary = path.join(source.instanceFolder, "tmp")
      for (const directory of [
        ...(confinement === null ? [] : [home, temporary]),
        path.join(source.instanceFolder, "egress"),
      ])
        yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
      const modelEndpoint =
        networkDenied && serves === "sessions"
          ? yield* openInstanceModelEndpoint()
          : null
      const relayed = Option.isSome(source.services.egressBroker)
        ? yield* openInstanceRelay({
            broker: source.services.egressBroker.value,
            egressFolder: path.join(source.instanceFolder, "egress"),
            fileSystem: fs,
            path,
          })
        : null
      const egress = relayed?.listener ?? null
      const servers =
        confinement === null ||
        serves === "place-files" ||
        egress === null ||
        Option.isNone(source.services.egressBroker)
          ? null
          : yield* listenCellEgressLaunch({
              broker: source.services.egressBroker.value,
              shared: egress,
              directory: path.join(source.instanceFolder, "egress"),
            }).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
            )
      if (servers !== null) yield* Effect.addFinalizer(() => servers.release)
      const serverNetwork = Object.fromEntries(
        MCP_SERVER_NETWORK_ENVIRONMENT_NAMES.flatMap((name) => {
          const value = servers?.environment[name]
          return value === undefined ? [] : [[name, value] as const]
        }),
      )
      let serversBound = servers === null
      let serverPosture: McpServerNetwork["networkPosture"] = "off"
      let resolveServerPosture: McpServerNetwork["resolveNetworkPosture"]
      const bindServers = (network: McpServerNetwork) =>
        Effect.suspend(() => {
          serverPosture = network.networkPosture
          resolveServerPosture = network.resolveNetworkPosture
          if (serversBound || servers === null) return Effect.void
          serversBound = true
          const identity = `mcp-servers:${slot.identity.slice(7)}`
          return servers
            .bind({
              cellId: source.cellId,
              egressAttemptId: identity,
              attemptId: identity,
              taskId: identity,
              spaceId: source.spaceId,
              personId: source.personId,
              enforcement: network.enforcement,
              networkPosture: network.networkPosture,
              resolveNetworkPosture: Effect.suspend(
                () =>
                  resolveServerPosture ??
                  Effect.succeed(Option.some(serverPosture)),
              ),
              mcpServers: { networkPosture: () => serverPosture },
            })
            .pipe(
              Effect.asVoid,
              Effect.catch((cause) =>
                Effect.logWarning(
                  "The place instance's MCP servers could not be given the network; they start without it.",
                  cause,
                ),
              ),
            )
        })
      const hostPortCount =
        networkDenied &&
        serves === "sessions" &&
        isManagerComputerRunnerProfile(source.profile)
          ? RUNNER_HOST_LOCAL_HTTP_PORTS
          : 0
      const ports = yield* reserveInstanceLocalHttpPorts(
        confinement === null || serves === "job"
          ? 0
          : networkDenied &&
              serves === "place-files" &&
              ISOLATED_HOST_SANDBOX_HAS_OWN_LOOPBACK
            ? PLACE_INSTANCE_LOCAL_HTTP_PORTS
            : !networkDenied && serves === "sessions"
              ? sessionPorts + hostPortCount
              : Math.max(
                  INSTANCE_LOCAL_HTTP_PORTS,
                  sessionPorts + hostPortCount,
                ),
      ).pipe(Effect.provideService(FileSystem.FileSystem, fs))
      const placeFiles =
        serves !== "sessions"
          ? {
              [RUNTIME_EXECUTABLE_SERVES_ENVIRONMENT]:
                RUNTIME_EXECUTABLE_SERVES_PLACE_FILES,
            }
          : {}
      const launchPayload =
        confinement === null && serves === "place-files"
          ? yield* servingPlaceFiles(source)
          : source.launchPayload
      const personPath = yield* source.services.personPath
      const sandboxPath =
        confinement === null
          ? { entries: personPath, grants: [] }
          : yield* sandboxCommandPath({
              personPath,
              granted: [
                ...confinement.allowedExecutablePaths,
                ...confinement.allowedReadPaths,
                confinement.folderSandbox.taskFolder,
              ],
            }).pipe(
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
            )
      const commandPath = (
        confinement === null
          ? sandboxPath.entries
          : withDeveloperGit(sandboxPath.entries, source.developerGitPath)
      ).join(":")
      const unrelayed = slotLaunchPayload(
        confinement === null
          ? own === null
            ? launchPayload
            : { ...launchPayload, folderSandbox: own }
          : {
              ...launchPayload,
              options: {
                ...launchPayload.options,
                cwd: home,
                environmentProjection:
                  yield* source.services.runtimeExecutable.environmentProjection(
                    "isolated_cell",
                    yield* isolatedLaunchDeclaration({
                      HOME: home,
                      TMPDIR: temporary,
                      TMP: temporary,
                      TEMP: temporary,
                      PATH: commandPath,
                      OUTER_EXECUTION_ISOLATION: "isolated",
                      ...placeFiles,
                      ...serverNetwork,
                    }),
                  ),
              },
              allowedReadPaths: confinement.allowedReadPaths,
              allowedWritePaths: confinement.allowedWritePaths,
              allowedExecutablePaths: [
                ...confinement.allowedExecutablePaths,
                ...sandboxPath.grants,
              ],
              mcpServerReadPaths: confinement.mcpServerReadPaths,
              ...(modelEndpoint === null
                ? {}
                : { modelEndpointPort: modelEndpoint.port }),
              localHttpPorts: ports.ports,
              allowedOutboundEndpoints:
                egress === null ? [] : [egress.outboundEndpoint],
              folderSandbox: confinement.folderSandbox,
            },
        slot,
      )
      const payload: HostProcessPlacePayload =
        relayed === null ? unrelayed : { ...unrelayed, relays: [relayed.relay] }
      yield* ports.release
      const physical = yield* Effect.acquireRelease(
        prepare({ preparation: slot, payload }),
        (launched) =>
          launched
            .shutdown(
              placeError({
                code: "shutdown",
                message: "The place instance closed.",
              }),
            )
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "A place instance did not shut down cleanly.",
                  { cause },
                ),
              ),
            ),
      )
      const observed = yield* decodeHostProcessPhysicalValue(physical.value)
      const worker = yield* openExecutorWorker({
        channel: yield* channelForPhysicalResource(
          physical,
          DEFAULT_RUNNER_TRANSPORT_POLICY,
        ),
      })
      yield* Effect.addFinalizer(() =>
        worker.close.pipe(
          Effect.timeout("10 seconds"),
          Effect.catchCauseIf(Cause.hasInterruptsOnly, () => Effect.void),
          Effect.ignore,
        ),
      )
      const endpoints: SharedInstanceEndpoints = {
        modelEndpoint,
        egress,
        relayId: relayed?.relay.relayId ?? null,
        hostPorts: ports.ports.slice(0, hostPortCount),
        free: new Set(ports.ports.slice(hostPortCount)),
        bindServers,
      }
      return {
        physical,
        worker,
        launchPayload: observed.payload ?? payload,
        endpoints,
        commandPath,
      }
    }).pipe(
      Effect.provideService(Crypto.Crypto, crypto),
      retryOccupiedBridgePort,
      Effect.mapError(hostInstanceFailure),
    )

export function makeHostSessions(input: {
  readonly instance: Omit<TaskPlaceSessionInstance, "execution" | "launch">
  readonly workspace: PreparedTaskPlace["workspace"]
  readonly services: TaskPlaceSessionServices
  readonly folders: HostInstanceFolders
  readonly shares: boolean
  readonly instanceOf: (shared: {
    readonly key: string
    readonly generation: string | undefined
    readonly keptFor?: Duration.Duration
    readonly open: (
      slot: PlacePoolPreparationInput,
    ) => Effect.Effect<Omit<PlaceInstance, "slot">, Error, Scope.Scope>
  }) => Effect.Effect<PlaceInstance, Error, Scope.Scope>
  readonly invalidate: Effect.Effect<void, Error>
  readonly spare: HostSessionSpare | undefined
  readonly remember?: (launched: {
    readonly key: string
    readonly confinement: HostConfinement
    readonly sessionPorts: number
  }) => Effect.Effect<void>
}) {
  return Effect.gen(function* () {
    const ownerScope = yield* Effect.scope
    const current = yield* Ref.make<PreparedTaskExecution | null>(null)
    const workersRun = yield* Ref.make<ReadonlyArray<ExecutorWorker>>([])
    const fs = input.services.fileSystem
    const path = input.services.path
    const developerGitPath = yield* darwinDeveloperGitPath().pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    )
    const profile = input.instance.profile
    const confined = profile.confinementClass !== "unconfined"
    const desktopEnvironment = confined
      ? Effect.succeed({})
      : ownDesktopEnvironment.pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        )
    const networkDenied = profile.claims.network.direct === "denied"
    const sandboxHasOwnLoopback =
      confined && networkDenied && ISOLATED_HOST_SANDBOX_HAS_OWN_LOOPBACK
    const keepsServicesOut = sandboxHasOwnLoopback
    const sessionPortFree: SessionPortFree = sandboxHasOwnLoopback
      ? portFreeByThePool
      : localHttpPortIsFree
    const listedServices =
      Option.isSome(input.services.computerServices) &&
      Option.isSome(input.services.egressBroker)
        ? input.services.computerServices.value
            .named(input.instance.spaceId)
            .pipe(Effect.map(forwardedServices))
        : Effect.succeed([])
    const packPaths = yield* Effect.cached(
      projectRuntimePackPaths({
        binding: input.instance.packs.binding,
        place: input.instance.binding,
        broker: input.instance.packs.broker,
      }).pipe(Scope.provide(ownerScope)),
    )
    const placeApiClient = yield* Effect.cached(
      Option.isNone(input.services.apiAuthority) ||
        Option.isNone(input.services.egressBroker)
        ? Effect.succeed(undefined)
        : Effect.acquireRelease(
            projectAttemptApiClient({
              sessionKey: `place:${input.instance.binding.bindingFingerprint}`,
              binding: input.instance.packs.binding,
              place: input.instance.binding,
              broker: input.instance.packs.broker,
            }),
            (projected) =>
              projected === undefined
                ? Effect.void
                : projected.release.pipe(Effect.ignore),
          ).pipe(
            Effect.flatMap((projected) =>
              projected === undefined
                ? Effect.succeed(undefined)
                : writePlaceApiClient({
                    folder: path.join(input.folders.instance, "api-client"),
                    projected,
                  }).pipe(
                    Effect.provideService(FileSystem.FileSystem, fs),
                    Effect.provideService(Path.Path, path),
                  ),
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "The Outer API client could not be made ready for a place, so its shell has no outer command.",
                { placeId: input.instance.binding.placeId, cause },
              ).pipe(Effect.as(undefined)),
            ),
            Scope.provide(ownerScope),
          ),
    )
    const launch = hostInstanceLauncher({
      provider: input.instance.resolved.registration.provider,
      launchPayload: input.instance.launchPayload,
      cellId: input.instance.binding.placeId,
      spaceId: input.instance.spaceId,
      personId: input.instance.personId,
      profile,
      instanceFolder: input.folders.instance,
      services: input.services,
      developerGitPath,
    })
    let opened = false
    let instanceEndpoints: SharedInstanceEndpoints | undefined
    let placedKey: string | undefined
    let portCount = 0
    const openSession = (open: TaskPlaceSessionOpen) =>
      Effect.gen(function* () {
        if (opened)
          return yield* placeError({
            code: "policy_refused",
            message:
              "A Task's session in a place instance holds its runtime-pack grants once. Prepare a new place.",
          })
        opened = true
        yield* Effect.addFinalizer(() =>
          Ref.set(current, null).pipe(
            Effect.andThen(input.invalidate),
            Effect.ignore,
          ),
        )
        const home = path.join(input.workspace.processorDir, "home")
        const temporary = path.join(input.workspace.processorDir, "tmp")
        if (confined)
          for (const directory of [home, temporary])
            yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
        const confinement = !confined
          ? null
          : isManagerComputerRunnerProfile(profile)
            ? managerComputerConfinementOf({
                open,
                workspace: input.workspace,
                folders: input.folders,
                packPaths: yield* packPaths,
              })
            : confinementOf({
                open: sessionPathsOf(open),
                workspace: input.workspace,
                folders: input.folders,
                packPaths: yield* packPaths,
              })
        const own = confined
          ? null
          : ownFolderSandbox({
              open: sessionPathsOf(open),
              workspace: input.workspace,
              folders: input.folders,
            })
        const key = input.shares
          ? `shared:${(yield* hostProcessFingerprint(
              canonicalJson({
                confinement,
                own,
                owner: input.instance.ownerPrincipal,
                personId: input.instance.personId,
                spaceId: input.instance.spaceId,
                placeId: isManagerComputerRunnerProfile(profile)
                  ? MANAGER_COMPUTER_RUNNER_PROVIDER_ID
                  : input.instance.preparation.placeId,
                computerId: input.instance.computerId,
                profileFingerprint: profile.profileFingerprint,
                artifact:
                  input.instance.launchPayload.options.admission
                    .artifactContentAddress,
              }),
            )).slice(7)}`
          : `task:${input.instance.preparation.identity.slice(7)}`
        portCount = open.localHttpPortCount ?? 0
        const pooled = confined && networkDenied
        const listed = isManagerComputerRunnerProfile(profile)
          ? []
          : yield* listedServices
        if (keepsServicesOut && listed.length > 0)
          yield* Effect.logInfo(
            "This Task's sandbox has a loopback of its own, which this computer does not yet carry raw TCP out of, so its session starts with no OUTER_SERVICE_<NAME>_HOST or _PORT for the Space's named services.",
            {
              taskId: input.instance.taskId,
              services: listed.map((service) => service.name),
            },
          )
        const services = keepsServicesOut ? [] : listed
        const ownTaskPort = !pooled && confined
        const taskAndServicePorts = pooled
          ? 1 + services.length
          : ownTaskPort
            ? 1
            : 0
        const spare = input.spare
        const spareSibling =
          spare?.instance !== undefined &&
          (spare.instance === key || spare.instance.startsWith(`${key}:`))
            ? spare.instance
            : undefined
        const crypto = yield* Crypto.Crypto
        const sessionPorts = portCount + taskAndServicePorts
        const launchForSession = launch(confinement, own, crypto, sessionPorts)
        let launchedWithoutRoom = 0
        const placeIn = (candidate: string) =>
          Effect.gen(function* () {
            const holding = yield* Effect.acquireRelease(
              Scope.fork(ownerScope),
              (forked) => Scope.close(forked, Exit.void),
            )
            let launchedHere = false
            const execution = yield* input
              .instanceOf({
                key: candidate,
                generation: key,
                open: (slot) =>
                  launchForSession(slot).pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        launchedHere = true
                      }),
                    ),
                  ),
              })
              .pipe(Scope.provide(holding))
            const endpoints = execution.endpoints
            if (endpoints === undefined)
              return yield* placeError({
                code: "launch_failed",
                message: "The place instance started without its endpoints.",
              })
            const adoptsSpare =
              candidate === spareSibling && execution.worker === spare?.worker
            const harnessPorts = adoptsSpare ? 0 : portCount
            const taken = yield* Effect.acquireRelease(
              takeFree(
                endpoints.free,
                harnessPorts + taskAndServicePorts,
                sessionPortFree,
              ),
              (ports) =>
                ports === undefined
                  ? Effect.void
                  : giveBack(endpoints.free, ports),
            )
            if (taken === undefined) {
              yield* Scope.close(holding, Exit.void)
              if (launchedHere) launchedWithoutRoom += 1
              if (
                launchedWithoutRoom >= SESSION_INSTANCES_LAUNCHED_WITHOUT_ROOM
              )
                return yield* placeError({
                  code: "launch_failed",
                  message: `This Task's session needs ${harnessPorts + taskAndServicePorts} local HTTP ports, and each of the ${launchedWithoutRoom} instances of its place launched for it had fewer than that free, so no further instance is launched for it.`,
                })
              return undefined
            }
            return {
              key: candidate,
              execution,
              endpoints,
              localHttpPorts: adoptsSpare
                ? (spare?.localHttpPorts ?? [])
                : taken.slice(0, harnessPorts),
              taskAndServices: taken.slice(harnessPorts),
              adoptsSpare,
            }
          })
        let placed =
          spareSibling === undefined ? undefined : yield* placeIn(spareSibling)
        for (let index = 0; placed === undefined; index += 1) {
          const candidate = siblingKey(key, index)
          if (candidate !== spareSibling) placed = yield* placeIn(candidate)
        }
        const {
          execution,
          endpoints,
          localHttpPorts,
          taskAndServices,
          adoptsSpare,
        } = placed
        yield* Effect.addFinalizer(() =>
          execution.worker
            .closeTask(input.instance.taskId)
            .pipe(Effect.timeout("10 seconds"), Effect.ignore),
        )
        if (spare !== undefined && !adoptsSpare) yield* spare.unspare
        if (
          input.remember !== undefined &&
          input.shares &&
          confinement !== null &&
          placed.key === key
        )
          yield* input.remember({
            key,
            confinement,
            sessionPorts,
          })
        yield* Ref.set(current, execution)
        yield* Ref.update(workersRun, (workers) =>
          workers.includes(execution.worker)
            ? workers
            : [...workers, execution.worker],
        )
        instanceEndpoints = endpoints
        placedKey = placed.key
        yield* execution.worker.failed.pipe(
          Effect.catch(() => input.invalidate.pipe(Effect.forkIn(ownerScope))),
          Effect.forkScoped,
        )
        const unconfinedTaskPort = confined
          ? undefined
          : yield* Effect.acquireRelease(
              reserveTaskHttpPort().pipe(Effect.orElseSucceed(() => undefined)),
              (reserved) => reserved?.release ?? Effect.void,
            )
        const taskPort =
          pooled || ownTaskPort ? taskAndServices[0] : unconfinedTaskPort?.port
        const forwardPorts = pooled
          ? taskAndServices.slice(1)
          : services.map(() => 0)
        const listened =
          endpoints.egress === null ||
          Option.isNone(input.services.egressBroker)
            ? undefined
            : yield* listenCellEgressLaunch({
                broker: input.services.egressBroker.value,
                shared: endpoints.egress,
                directory: path.join(input.folders.instance, "egress"),
              }).pipe(
                Effect.provideService(FileSystem.FileSystem, fs),
                Effect.provideService(Path.Path, path),
              )
        return yield* attachTaskPlaceSession(
          input.services,
          {
            ...input.instance,
            execution: null,
            launch: ({ egress, mcpServerNetwork }) =>
              Effect.gen(function* () {
                yield* endpoints.bindServers(mcpServerNetwork)
                const forwarded =
                  egress === null
                    ? {}
                    : yield* listenServiceForwarders({
                        services,
                        ports: forwardPorts,
                        proxyUrl: egress.attachment.launch.proxyUrl,
                      })
                const desktop = yield* desktopEnvironment
                return {
                  execution,
                  packs: input.instance.packs.broker,
                  sessionEnvironment: confined
                    ? {
                        ...open.workspace.hostBinding.environment,
                        ...egress?.attachment.environment,
                        ...forwarded,
                        HOME: home,
                        TMPDIR: temporary,
                        TMP: temporary,
                        TEMP: temporary,
                        ...(taskPort === undefined
                          ? {}
                          : {
                              [TASK_HTTP_PORT_ENVIRONMENT]: String(taskPort),
                            }),
                      }
                    : {
                        ...desktop,
                        ...ownGitConfiguration(
                          egress?.attachment.environment ?? {},
                        ),
                        ...forwarded,
                        ...(taskPort === undefined
                          ? {}
                          : {
                              [TASK_HTTP_PORT_ENVIRONMENT]: String(taskPort),
                            }),
                      },
                  endpoints: {
                    modelEndpoint: endpoints.modelEndpoint ?? undefined,
                    localHttpPorts,
                    hostLocalHttpPorts: endpoints.hostPorts,
                  },
                }
              }),
          },
          listened === undefined ? open : { ...open, egress: listened },
        ).pipe(Effect.onError(() => listened?.release ?? Effect.void))
      }).pipe(Effect.mapError(hostInstanceFailure))
    const openPlace = (place: {
      readonly taskId: string
      readonly key: string
      readonly readPaths: ReadonlyArray<string>
      readonly writePaths: ReadonlyArray<string>
      readonly taskFolder?: string
    }) =>
      Effect.gen(function* () {
        if (opened)
          return yield* placeError({
            code: "policy_refused",
            message:
              "This place instance already serves a Task's session, so it cannot also serve the Task as a place.",
          })
        opened = true
        const { runtimePacks, client } = yield* Effect.gen(function* () {
          const runtimePacks = yield* packPaths
          const client = yield* placeApiClient
          return { runtimePacks, client }
        }).pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              opened = false
            }),
          ),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              opened = false
            }),
          ),
        )
        const placePacks =
          client === undefined
            ? runtimePacks
            : {
                readPaths: [...runtimePacks.readPaths, ...client.readPaths],
                executablePaths: [
                  ...runtimePacks.executablePaths,
                  ...client.executablePaths,
                ],
              }
        yield* Effect.addFinalizer(() =>
          Ref.set(current, null).pipe(
            Effect.andThen(input.invalidate),
            Effect.ignore,
          ),
        )
        const startFolders = [
          ...(place.taskFolder === undefined ? [] : [place.taskFolder]),
          input.workspace.primaryDir,
        ]
        const readOnlyCheckouts = place.readPaths.filter((readPath) =>
          startFolders.some((folder) => readPath.startsWith(`${folder}/`)),
        )
        const readPaths = place.readPaths.filter(
          (readPath) => !readOnlyCheckouts.includes(readPath),
        )
        const home = path.join(input.workspace.processorDir, "home")
        const temporary = path.join(input.workspace.processorDir, "tmp")
        if (confined)
          for (const directory of [home, temporary, input.workspace.primaryDir])
            yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
        const paths: HostSessionPaths = {
          hostBinding: {
            allowedReadPaths: [
              input.workspace.primaryDir,
              ...readPaths,
              ...place.writePaths,
            ],
            allowedWritePaths: [
              input.workspace.primaryDir,
              ...place.writePaths,
            ],
            allowedExecutablePaths: [],
          },
          folderExecutionDirectory: undefined,
          exchangeDir: undefined,
          ...(place.taskFolder === undefined
            ? {}
            : {
                laidOutFolders: [
                  place.taskFolder,
                  path.join(place.taskFolder, TASK_OUTER),
                ],
              }),
        }
        const confinedPaths = confined
          ? confinementOf({
              open: paths,
              workspace: input.workspace,
              folders: input.folders,
              packPaths: placePacks,
            })
          : null
        const confinement =
          confinedPaths === null || readOnlyCheckouts.length === 0
            ? confinedPaths
            : {
                ...confinedPaths,
                folderSandbox: {
                  ...confinedPaths.folderSandbox,
                  readViews: [
                    ...confinedPaths.folderSandbox.readViews,
                    ...readOnlyCheckouts,
                  ],
                },
              }
        const own = confined
          ? null
          : ownFolderSandbox({
              open: paths,
              workspace: input.workspace,
              folders: input.folders,
              readOnlyCheckouts,
            })
        const placeKey = `place:${input.instance.preparation.identity.slice(7)}`
        const openPlaceFiles = launch(
          confinement,
          own,
          yield* Crypto.Crypto,
          0,
          "place-files",
        )
        let execution: PlaceInstance | undefined
        let launchedWithoutRoom = 0
        for (let index = 0; execution === undefined; index += 1) {
          const holding = yield* Effect.acquireRelease(
            Scope.fork(ownerScope),
            (forked) => Scope.close(forked, Exit.void),
          )
          let launchedHere = false
          const candidate = yield* input
            .instanceOf({
              key: siblingKey(placeKey, index),
              generation: undefined,
              keptFor: PLACE_INSTANCE_KEPT,
              open: (slot) =>
                openPlaceFiles(slot).pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      launchedHere = true
                    }),
                  ),
                ),
            })
            .pipe(
              Scope.provide(holding),
              Effect.tapError(() =>
                Effect.sync(() => {
                  opened = false
                }),
              ),
            )
          if (
            !confined ||
            candidate.endpoints === undefined ||
            candidate.endpoints.free.size >= PLACE_INSTANCE_LOCAL_HTTP_PORTS
          )
            execution = candidate
          else {
            yield* Scope.close(holding, Exit.void)
            if (launchedHere) launchedWithoutRoom += 1
            if (launchedWithoutRoom >= SESSION_INSTANCES_LAUNCHED_WITHOUT_ROOM)
              return yield* placeError({
                code: "launch_failed",
                message: `This Task's place needs ${PLACE_INSTANCE_LOCAL_HTTP_PORTS} local HTTP ports, and each of the ${launchedWithoutRoom} instances of its place launched for it had fewer than that free, so no further instance is launched for it.`,
              })
          }
        }
        yield* Ref.set(current, execution)
        yield* Effect.addFinalizer(() =>
          execution.worker
            .closeTask(input.instance.taskId)
            .pipe(Effect.timeout("10 seconds"), Effect.ignore),
        )
        const shared = execution.endpoints?.egress ?? null
        const relayId = execution.endpoints?.relayId ?? null
        const openEgress = (to: {
          readonly taskId: string
          readonly key: string
        }) =>
          Effect.gen(function* () {
            if (shared === null || Option.isNone(input.services.egressBroker))
              return undefined
            const attached = yield* attachTaskHostPlaceEgress(
              input.services,
              input.instance,
              {
                taskId: to.taskId,
                key: to.key,
                listened: yield* listenCellEgressLaunch({
                  broker: input.services.egressBroker.value,
                  shared,
                  directory: path.join(input.folders.instance, "egress"),
                }).pipe(
                  Effect.provideService(FileSystem.FileSystem, fs),
                  Effect.provideService(Path.Path, path),
                ),
                apiClient: client !== undefined,
                keep:
                  relayId === null
                    ? undefined
                    : (kept) =>
                        localPlaceHub.pipe(
                          Effect.flatMap((hub) =>
                            hub.keepRelayLaunch({ ...kept, relayId }),
                          ),
                        ),
              },
            )
            if (attached === undefined) return undefined
            const clientConfiguration = attached.environment.OUTER_CLIENT_CONFIG
            const environment = confined
              ? attached.environment
              : ownGitConfiguration(attached.environment)
            return {
              ...attached,
              environment:
                client === undefined || clientConfiguration === undefined
                  ? environment
                  : {
                      ...environment,
                      OUTER_CLIENT_CONFIG: clientConfiguration,
                      OUTER_API_CLIENT: client.command,
                    },
            }
          }).pipe(Effect.mapError(hostInstanceFailure))
        const egress = yield* openEgress({
          taskId: place.taskId,
          key: place.key,
        })
        const [confinedTaskPort, ...placePorts] =
          confined && execution.endpoints !== undefined
            ? yield* takePorts(
                execution.endpoints.free,
                PLACE_INSTANCE_LOCAL_HTTP_PORTS,
                sessionPortFree,
              )
            : []
        const unconfinedTaskPort = confined
          ? undefined
          : yield* Effect.acquireRelease(
              reserveTaskHttpPort().pipe(Effect.orElseSucceed(() => undefined)),
              (reserved) => reserved?.release ?? Effect.void,
            )
        const taskPort = confined ? confinedTaskPort : unconfinedTaskPort?.port
        const environment: Record<string, string> = {}
        if (confined) {
          Object.assign(environment, egress?.environment, {
            HOME: home,
            TMPDIR: temporary,
            TMP: temporary,
            TEMP: temporary,
          })
          if (taskPort !== undefined)
            environment[TASK_HTTP_PORT_ENVIRONMENT] = String(taskPort)
          if (placePorts.length > 0)
            environment[PLACE_HTTP_PORTS_ENVIRONMENT] = placePorts.join(",")
        } else {
          Object.assign(
            environment,
            yield* desktopEnvironment,
            egress?.environment,
          )
          if (taskPort !== undefined)
            environment[TASK_HTTP_PORT_ENVIRONMENT] = String(taskPort)
        }
        return {
          execution,
          environment,
          egressAuthority: egress?.authority,
          openEgress,
          ownShell: !confined,
        }
      }).pipe(Effect.mapError(hostInstanceFailure))
    return {
      execution: Ref.get(current),
      openPlace,
      workerLostDuring: (attemptId: string) =>
        Ref.get(workersRun).pipe(
          Effect.flatMap((workers) =>
            Effect.forEach(workers, (worker) => worker.lostDuring(attemptId)),
          ),
          Effect.map((lost) => lost.find((loss) => loss !== null) ?? null),
        ),
      openSession,
      unreachableServices: keepsServicesOut
        ? listedServices.pipe(
            Effect.map((listed) => listed.map((service) => service.name)),
          )
        : Effect.succeed([]),
      placed: Effect.sync(() => placedKey),
      sparePorts: Effect.suspend(() =>
        instanceEndpoints === undefined || portCount === 0
          ? Effect.succeed(undefined)
          : takePorts(instanceEndpoints.free, portCount, sessionPortFree),
      ),
    }
  })
}
