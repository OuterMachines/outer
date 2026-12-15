import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import { keepProcessTreeAtExit } from "@outer/process-environment/process-tree"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import {
  PlaceError,
  placeError,
  placeErrorFromVisor,
  placeExecServerError,
  withDelivery,
} from "@outer/services/place"
import { placePortDial } from "#exec-server/place-ports"
import {
  type HostExecCommandHost,
  type HostExecLaunch,
  type HostExecRelay,
  type HostExecProcess,
  HostExecServers,
  type LocalPlaceHubApi,
  localPlaceHub,
  localPlacesStopSilently,
  observeLocalProcessBirth,
  unlessStoppingSilently,
} from "@outer/services/host-process"
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Scope,
  Stream,
  type Types,
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import {
  requireExecProcessResponse,
  type ExecProcessRequest,
} from "@outermachines/visor/agent/process"
import {
  asExecServerError,
  attachExecServerProcess,
  dialExecServerSocket,
  isExecInputRefused,
  exchangeExecServer,
  execServerJsonFrame,
  EXEC_SERVER_FRAME_BYTES,
  UNIX_SOCKET_PATH_BYTES,
  EXEC_SERVER_QUIET_HOLD_MS,
  EXEC_SERVER_QUIET_MS,
} from "@outermachines/visor/agent/socket-client"
import { makeExecPortRelay } from "@outermachines/visor/agent/ports"
import { EXEC_PROCESS_PROTOCOL_VERSION } from "@outermachines/visor/agent/protocol"
import * as Base64 from "effect/encoding/Base64"

const EXEC_SERVER_LOG = "exec-server.log"
const EXEC_SERVER_DISK_FULL = "exec-server:disk_full"
const EXEC_SERVER_INSPECT_TIMEOUT_MS = 5_000
const SHORT_SOCKET_PARENT = "/tmp"
const PROCESS_TOOLS = ["ps", "pgrep", "pkill", "killall"] as const
const PROCESS_TOOLS_FOLDER = "process-tools"
const PROCESS_TOOLS_ZSH_FOLDER = "zsh"
const PROCESS_TOOLS_ZSH_FILES = [
  ".zshenv",
  ".zprofile",
  ".zshrc",
  ".zlogin",
] as const

const shellSingleQuoted = (value: string) =>
  `'${value.replaceAll("'", "'\\''")}'`

const zshShimScript = (processTools: string, file: string) => {
  const quoted = shellSingleQuoted(processTools)
  return [
    '_outer_pt_shim="$ZDOTDIR"',
    'ZDOTDIR="${OUTER_USER_ZDOTDIR:-$HOME}"',
    `if [[ -n "$ZDOTDIR" && "$ZDOTDIR" != "$_outer_pt_shim" && -r "$ZDOTDIR/${file}" ]]; then source "$ZDOTDIR/${file}"; fi`,
    'if [[ -n "$ZDOTDIR" && "$ZDOTDIR" != "$_outer_pt_shim" ]]; then export OUTER_USER_ZDOTDIR="$ZDOTDIR"; fi',
    'ZDOTDIR="$_outer_pt_shim"',
    "unset _outer_pt_shim",
    `path=( ${quoted} \${path:#${quoted}} )`,
    "export PATH",
    "",
  ].join("\n")
}

const ensureProcessTools = (folder: string, executablePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const processTools = path.join(folder, PROCESS_TOOLS_FOLDER)
    yield* fs.makeDirectory(processTools, { recursive: true })
    yield* Effect.forEach(PROCESS_TOOLS, (tool) => {
      const link = path.join(processTools, tool)
      return fs
        .exists(link)
        .pipe(
          Effect.flatMap((present) =>
            present ? Effect.void : fs.symlink(executablePath, link),
          ),
        )
    })
    const zshFolder = path.join(processTools, PROCESS_TOOLS_ZSH_FOLDER)
    yield* fs.makeDirectory(zshFolder, { recursive: true })
    yield* Effect.forEach(PROCESS_TOOLS_ZSH_FILES, (file) =>
      fs.writeFileString(
        path.join(zshFolder, file),
        zshShimScript(processTools, file),
      ),
    )
    return processTools
  })

const failure = (message: string, cause?: unknown) =>
  placeError({ code: "transport_failed", message, cause })

export const hostExecServersLayer = (
  executablePath: Effect.Effect<
    string,
    PlaceError,
    FileSystem.FileSystem | Path.Path
  >,
) =>
  Layer.effect(
    HostExecServers,
    Effect.gen(function* () {
      const context = (yield* Effect.context<
        | FileSystem.FileSystem
        | Path.Path
        | ChildProcessSpawner.ChildProcessSpawner
      >()).pipe(
        Context.pick(
          FileSystem.FileSystem,
          Path.Path,
          ChildProcessSpawner.ChildProcessSpawner,
        ),
      )
      const executable = yield* Effect.cached(
        executablePath.pipe(Effect.provide(context)),
      )
      const launchInstance = (
        hub: LocalPlaceHubApi,
        executablePath: string,
        instanceKey: string | null,
      ) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const fits = (directory: string) =>
            new TextEncoder().encode(path.join(directory, "c")).byteLength <=
            UNIX_SOCKET_PATH_BYTES
          const temporary = yield* fs.realPath(
            yield* fs.makeTempDirectory({ prefix: "es-" }),
          )
          const folder = fits(temporary)
            ? temporary
            : yield* fs.realPath(
                yield* fs.makeTempDirectory({
                  directory: SHORT_SOCKET_PARENT,
                  prefix: "es-",
                }),
              )
          if (folder !== temporary)
            yield* fs.remove(temporary, { recursive: true }).pipe(Effect.ignore)
          if (!fits(folder))
            return yield* failure(
              `The exec server's folder ${folder} is longer than a Unix socket inside it allows.`,
            )
          if (process.platform === "darwin")
            yield* ensureProcessTools(folder, executablePath)
          const minted = yield* hub
            .mint({
              folder,
              executablePath,
              instanceKey,
            })
            .pipe(
              Effect.onError(() =>
                fs.remove(folder, { recursive: true }).pipe(Effect.ignore),
              ),
            )
          const log = path.join(folder, EXEC_SERVER_LOG)
          const spawned = yield* Scope.make()
          let handedOver = false
          return yield* Effect.gen(function* () {
            const handle = yield* spawnProjectedCommand(
              makeProjectedCommand(
                executablePath,
                [
                  "dial",
                  "--socket",
                  hub.socketPath,
                  "--state-path",
                  path.join(folder, "fence.json"),
                  "--max-frame-bytes",
                  String(EXEC_SERVER_FRAME_BYTES),
                  "--log",
                  log,
                ],
                {
                  stdin: "pipe",
                  stdout: "ignore",
                  stderr: "ignore",
                  detached: true,
                  environmentProjection:
                    yield* makeRuntimeExecutableEnvironmentProjection({
                      projectionClass: "confinement_provider_host",
                      launchDeclaration: {
                        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
                        LANG: "C",
                      },
                    }),
                },
              ),
            ).pipe(Scope.provide(spawned))
            yield* Stream.make(
              new TextEncoder().encode(
                `${JSON.stringify({ instanceId: minted.instanceId, credential: minted.credential })}\n`,
              ),
            ).pipe(Stream.run(handle.stdin), Effect.ignore)
            const processId = Number(handle.pid)
            yield* keepProcessTreeAtExit(processId)
            const birthIdentity = yield* observeLocalProcessBirth(processId)
            if (birthIdentity !== null)
              yield* hub.launched({
                instanceId: minted.instanceId,
                processId,
                birthIdentity,
              })
            const connected = yield* Effect.exit(
              birthIdentity === null
                ? failure("The exec server exited as it started.")
                : hub.connected(minted.instanceId),
            )
            if (Exit.isSuccess(connected)) {
              handedOver = true
              yield* handle.unref.pipe(Effect.asVoid)
              yield* Scope.close(spawned, Exit.void)
              return connected.value
            }
            const written = yield* fs
              .readFileString(log)
              .pipe(Effect.orElseSucceed(() => ""))
            yield* hub.end(minted.instanceId, "it did not connect to Outer")
            yield* Scope.close(spawned, Exit.void)
            handedOver = true
            yield* Effect.logWarning("The exec server did not start.", {
              log: written.split("\n").slice(-20).join("\n"),
            })
            return yield* failure(
              "The exec server did not start.",
              written.includes(EXEC_SERVER_DISK_FULL)
                ? { code: "ENOSPC" }
                : undefined,
            )
          }).pipe(
            Effect.onError(() =>
              handedOver
                ? Effect.void
                : hub
                    .end(minted.instanceId, "launch was aborted")
                    .pipe(
                      Effect.ignore,
                      Effect.andThen(
                        Scope.close(spawned, Exit.void).pipe(Effect.ignore),
                      ),
                    ),
            ),
          )
        })
      const openWith = (instanceKey: string | null) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const hub = yield* localPlaceHub
          const executablePath = yield* fs.realPath(yield* executable)
          const instance = yield* Effect.acquireRelease(
            Effect.gen(function* () {
              const adopted =
                instanceKey === null
                  ? Option.none()
                  : yield* hub.takeAdopted(instanceKey)
              return Option.isSome(adopted)
                ? adopted.value
                : yield* launchInstance(hub, executablePath, instanceKey)
            }),
            (acquired) =>
              hub.end(acquired.instanceId, "its place instance ended"),
          )
          const processTools =
            process.platform === "darwin"
              ? yield* ensureProcessTools(instance.folder, executablePath)
              : undefined
          const target = {
            path: `local:${instance.instanceId}`,
            dial: instance.openStream,
          }
          const inspectTarget = {
            ...target,
            answerWithin: {
              ms: EXEC_SERVER_INSPECT_TIMEOUT_MS,
              name: "The exec server",
            },
          }
          const fence = instance.fence
          const processId = instance.processId
          const birthIdentity = instance.birthIdentity
          let commands = 0
          let spawned = 0
          const identity = (id: string) => ({
            protocol: EXEC_PROCESS_PROTOCOL_VERSION,
            commandId: `${id}:${++commands}`,
            ...fence,
            processId: id,
          })
          const fitsFrame = (frame: ExecProcessRequest) =>
            Effect.suspend(() => {
              const bytes = execServerJsonFrame(frame).byteLength
              return bytes <= EXEC_SERVER_FRAME_BYTES
                ? Effect.void
                : placeError({
                    code: "validation_failed",
                    message: `The exec server takes a request of at most ${String(EXEC_SERVER_FRAME_BYTES)} bytes and this one is ${String(bytes)}, so it was not sent.`,
                  })
            })
          const requestWith = (
            socketTarget: typeof target | typeof inspectTarget,
            frame: ExecProcessRequest,
          ) =>
            fitsFrame(frame).pipe(
              Effect.andThen(exchangeExecServer(socketTarget, frame)),
              Effect.flatMap((response) =>
                requireExecProcessResponse(frame, response),
              ),
              Effect.mapError(
                placeExecServerError(
                  `The exec server refused ${frame.action} for ${frame.processId}.`,
                ),
              ),
            )
          const request = (frame: ExecProcessRequest) =>
            requestWith(target, frame)
          const boundedRequest = (frame: ExecProcessRequest) =>
            requestWith(inspectTarget, frame)
          const holdWhileQuiet = {
            forMs: EXEC_SERVER_QUIET_HOLD_MS,
            quiet: hub
              .quietForMs(instance.instanceId)
              .pipe(Effect.map((quietMs) => quietMs >= EXEC_SERVER_QUIET_MS)),
          }
          const processOf = (input: {
            readonly id: string
            readonly pid: number
            readonly spooled: boolean
            readonly input: Uint8Array | undefined
            readonly kept?: true
          }) =>
            Effect.gen(function* () {
              const { id } = input
              const settledExit = (exit: {
                readonly exitCode: number | null
                readonly exitSignal?: string
                readonly jobs?: boolean
              }) =>
                hub.processSettled({
                  instanceId: instance.instanceId,
                  processRef: id,
                  state: exit.jobs === true ? "jobs" : "exited",
                  exit: {
                    exitCode: exit.exitCode,
                    ...(exit.exitSignal === undefined
                      ? {}
                      : { exitSignal: exit.exitSignal }),
                  },
                })
              const stop = request({
                ...identity(id),
                action: "stop",
                stdoutOffset: 0,
                stderrOffset: 0,
              }).pipe(
                Effect.flatMap((reply) =>
                  reply.state === "exited" &&
                  reply.pid === input.pid &&
                  reply.jobs !== true
                    ? settledExit(reply)
                    : hub.processSettled({
                        instanceId: instance.instanceId,
                        processRef: id,
                        state: "ended",
                        reason:
                          "Outer could not confirm the original command stopped.",
                      }),
                ),
              )
              yield* Effect.addFinalizer(() =>
                unlessStoppingSilently(stop).pipe(Effect.ignore),
              )
              const spool = input.spooled
                ? yield* hub.outputSpool({
                    instanceId: instance.instanceId,
                    processRef: id,
                  })
                : undefined
              const attached = yield* attachExecServerProcess(
                dialExecServerSocket(target),
                {
                  ...identity(id),
                  action: "attach",
                  stdoutOffset: 0,
                  stderrOffset: 0,
                  ...(input.kept === true ? { resume: true as const } : {}),
                },
                spool !== undefined
                  ? {
                      keep: (next) =>
                        next.kind === "exit"
                          ? Effect.void
                          : spool.append(next.kind, next.payload),
                      skipped: spool.skipped,
                      holdWhileQuiet,
                      stopsSilently: localPlacesStopSilently,
                    }
                  : input.kept === true
                    ? {
                        adoptInput: true,
                        skipped: () => Effect.void,
                        openingFrom: yield* Clock.currentTimeMillis,
                        holdWhileQuiet,
                        stopsSilently: localPlacesStopSilently,
                      }
                    : {
                        holdWhileQuiet,
                        stopsSilently: localPlacesStopSilently,
                      },
              ).pipe(
                Effect.mapError((cause) =>
                  withDelivery(placeErrorFromVisor(cause), "unanswered"),
                ),
              )
              const write = (payload: Uint8Array) =>
                attached
                  .write(payload)
                  .pipe(Effect.mapError(placeErrorFromVisor))
              const closeInput = attached.closeInput.pipe(
                Effect.mapError(placeErrorFromVisor),
              )
              const written = yield* Deferred.make<void, PlaceError>()
              yield* (
                input.input === undefined
                  ? Effect.void
                  : write(input.input).pipe(Effect.andThen(closeInput))
              ).pipe(
                Effect.catchIf(isExecInputRefused, () => Effect.void),
                Effect.exit,
                Effect.flatMap((done) => Deferred.done(written, done)),
                Effect.onInterrupt(() => Deferred.interrupt(written)),
                Effect.forkScoped,
              )
              const output = attached.output.pipe(
                Effect.mapError(placeErrorFromVisor),
                Effect.tap((next) =>
                  next.kind === "exit"
                    ? Deferred.await(written).pipe(
                        Effect.andThen(settledExit(next)),
                      )
                    : Effect.void,
                ),
              )
              const process: HostExecProcess & { readonly id: string } = {
                id,
                processId: input.pid,
                output,
                write,
                closeInput,
                stop,
                reown: (owner) =>
                  hub.reownProcess({
                    instanceId: instance.instanceId,
                    processRef: id,
                    owner,
                  }),
                jobsRunning: boundedRequest({
                  ...identity(id),
                  action: "inspect",
                }).pipe(Effect.map((inspected) => inspected.jobs === true)),
                sample: boundedRequest({
                  ...identity(id),
                  action: "sample",
                }).pipe(
                  Effect.flatMap((sampled) =>
                    sampled.rssBytes === undefined ||
                    sampled.cpuTimeMs === undefined
                      ? Effect.fail(
                          failure("The exec server sampled no resources."),
                        )
                      : Effect.succeed({
                          rssBytes: sampled.rssBytes,
                          cpuTimeMs: sampled.cpuTimeMs,
                        }),
                  ),
                ),
              }
              return process
            })
          const keptToolServer = (key: string) =>
            Effect.gen(function* () {
              const taken = yield* hub.takeKeptServer({
                instanceId: instance.instanceId,
                key,
              })
              if (Option.isNone(taken)) return Option.none<HostExecProcess>()
              const inspected = yield* boundedRequest({
                ...identity(taken.value),
                action: "inspect",
              }).pipe(Effect.option)
              if (
                Option.isNone(inspected) ||
                inspected.value.state !== "running" ||
                inspected.value.pid === null
              )
                return Option.none<HostExecProcess>()
              const process: HostExecProcess = yield* processOf({
                id: taken.value,
                pid: inspected.value.pid,
                spooled: false,
                input: undefined,
                kept: true,
              })
              return Option.some(process)
            }).pipe(
              Effect.mapError(
                placeExecServerError(
                  "The exec server could not hand over a tool server it kept.",
                ),
              ),
            )
          const spawn = (
            launch: HostExecLaunch,
            placed: { readonly within?: string; readonly hosts?: true } = {},
          ) =>
            Effect.gen(function* () {
              const id = `host-${String(fence.epoch)}-${String(++spawned)}`
              const spawnFrame: Types.Mutable<
                Extract<ExecProcessRequest, { readonly executable: string }>
              > = {
                ...identity(id),
                action: "spawn",
                executable: launch.command,
                arguments: [...launch.args],
                environment: Object.entries(launch.env).map(
                  ([name, value]) => `${name}=${value}`,
                ),
                cwd: launch.cwd,
                admission: Base64.encode(launch.admission),
                timeoutMs: Number.MAX_SAFE_INTEGER,
              }
              if (launch.commandRules !== undefined)
                spawnFrame.commandRules =
                  "profile" in launch.commandRules
                    ? { profile: launch.commandRules.profile }
                    : {
                        readViews: [...launch.commandRules.readViews],
                        writablePaths: [...launch.commandRules.writablePaths],
                      }
              if (launch.backgroundJobs !== undefined)
                spawnFrame.backgroundJobs = launch.backgroundJobs
              if (launch.mcpServers !== undefined)
                spawnFrame.mcpServers = {
                  boundary: [...launch.mcpServers.boundary],
                  packStore: launch.mcpServers.packStore,
                }
              if (placed.hosts === true) spawnFrame.commandHost = true
              const { executable, ...hosted } = spawnFrame
              const started = yield* request(
                placed.within === undefined
                  ? spawnFrame
                  : {
                      ...hosted,
                      within: placed.within,
                      arguments: [executable, ...spawnFrame.arguments],
                    },
              )
              const role =
                placed.within !== undefined
                  ? launch.toolServer === undefined
                    ? "command"
                    : "tool-server"
                  : placed.hosts === true
                    ? "command-host"
                    : (launch.role ??
                      (launch.toolServer !== undefined
                        ? "tool-server"
                        : launch.owner === undefined
                          ? "other"
                          : "command"))
              const readyToDrain =
                started.state === "exited" &&
                (role === "command" || role === "other")
              if (
                started.pid === null ||
                (started.state !== "running" && !readyToDrain)
              )
                return yield* failure(
                  "The exec server did not start a process.",
                )
              yield* hub
                .recordProcess({
                  instanceId: instance.instanceId,
                  processRef: id,
                  role,
                  withinRef: placed.within ?? null,
                  owner: launch.owner,
                  ...(launch.toolServer === undefined
                    ? {}
                    : { serverKey: launch.toolServer.key }),
                })
                .pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning(
                      "Outer could not record which Task holds a process of a place.",
                      { processRef: id, cause: cause.message },
                    ),
                  ),
                )
              return yield* processOf({
                id,
                pid: started.pid,
                spooled: role === "command",
                input: launch.input,
              })
            }).pipe(
              Effect.mapError(
                placeExecServerError(
                  "The exec server could not start a process.",
                ),
              ),
            )
          const spawnCommandHost = (launch: HostExecLaunch) =>
            spawn(launch, { hosts: true }).pipe(
              Effect.map(
                (host): HostExecCommandHost => ({
                  ...host,
                  spawn: (hosted) => {
                    const launch: Types.Mutable<HostExecLaunch> = {
                      command: hosted.argv[0] ?? "/",
                      args: hosted.argv.slice(1),
                      cwd: hosted.cwd,
                      env: hosted.env,
                      admission: hosted.admission,
                    }
                    if (hosted.backgroundJobs !== undefined)
                      launch.backgroundJobs = hosted.backgroundJobs
                    if (hosted.owner !== undefined) launch.owner = hosted.owner
                    if (hosted.toolServer !== undefined)
                      launch.toolServer = hosted.toolServer
                    return spawn(launch, { within: host.id })
                  },
                }),
              ),
            )
          let portCommands = 0
          const ports = yield* makeExecPortRelay({
            fence,
            commandId: () => Effect.sync(() => `port:${++portCommands}`),
            exchange: (frame) =>
              exchangeExecServer(target, frame).pipe(
                Effect.flatMap((answer) =>
                  Schema.decodeUnknownEffect(Schema.Json)(answer).pipe(
                    Effect.mapError(
                      asExecServerError(
                        "The exec server answered a port request in a shape Outer cannot read.",
                      ),
                    ),
                  ),
                ),
              ),
          })
          return {
            processId,
            birthIdentity,
            executablePath: instance.executablePath,
            instanceId: instance.instanceId,
            quietForMs: hub.quietForMs(instance.instanceId),
            keptToolServer,
            ...(processTools === undefined ? {} : { processTools }),
            spawn: (launch: HostExecLaunch) => spawn(launch),
            spawnCommandHost,
            connectPort: placePortDial(ports.connect),
            relay: (relay: HostExecRelay) =>
              hub.relayListen(instance.instanceId, relay),
          }
        }).pipe(
          Effect.provide(context),
          Effect.mapError(
            placeExecServerError("The exec server could not start."),
          ),
        )
      return {
        open: openWith(null),
        openFor: (input: { readonly key: string }) => openWith(input.key),
      }
    }),
  )
