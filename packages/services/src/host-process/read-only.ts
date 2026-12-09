import {
  HOST_EXEC_COMMAND_HOST,
  type HostExecCommandHost,
  type HostExecHostedLaunch,
  type HostExecLaunch,
  type HostExecProcess,
  type HostExecServer,
} from "#services/host-process/exec-server"
import type {
  OwnMcpServerGrants,
  SandboxPrefix,
} from "#services/host-process/sandbox"
import { unlessStoppingSilently } from "#services/host-process/local-places"
import { readOnlyShellArguments } from "#services/place/read-only"
import { sandboxKeeperJoinOf } from "#services/host-process/sandbox-keeper"
import { keptCopyOf } from "#services/host-process/kept-copies"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import {
  type PlaceError,
  type PlaceProcess,
  type PlaceProcessStart,
  type PlaceReadOnlyProcessStart,
  type PlaceResource,
  OUTSIDE_SANDBOX_REFUSED,
  placeError,
  withDelivery,
} from "#services/place/service"
import { Deferred, Effect, Option, Scope, Semaphore, type Types } from "effect"

export function hostReadOnlyProcess(
  server: HostExecServer,
  prefix: SandboxPrefix,
): NonNullable<PlaceResource["startReadOnlyProcess"]> {
  const start = hostProcess(server, prefix)
  return (readOnly: PlaceReadOnlyProcessStart) =>
    start({
      argv: readOnlyShellArguments(readOnly.command),
      cwd: readOnly.cwd,
      environment: readOnly.environment,
    })
}

type HostProcessMcpServers = {
  readonly boundary: (
    grants: OwnMcpServerGrants,
  ) => Effect.Effect<ReadonlyArray<string>, PlaceError>
  readonly packStore: string
}

const MCP_CHANNEL_ON_LAUNCHER_DESCRIPTOR = 'exec 3<&4 4<&- "$@"'

const PLACE_DEFAULT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"

function processToolPaths(
  server: HostExecServer,
  prefix: SandboxPrefix | null,
) {
  return prefix === null || server.processTools === undefined
    ? []
    : [server.processTools, server.executablePath]
}

function withProcessTools(
  server: HostExecServer,
  prefix: SandboxPrefix | null,
  environment: Readonly<Record<string, string>>,
) {
  const tools = prefix === null ? undefined : server.processTools
  return tools === undefined ||
    (environment.PATH ?? "").split(":").includes(tools)
    ? environment
    : {
        ...environment,
        PATH: `${tools}:${environment.PATH ?? PLACE_DEFAULT_PATH}`,
      }
}

function launchOf(
  server: HostExecServer,
  prefix: SandboxPrefix | null,
  mcpServers: HostProcessMcpServers | undefined,
  start: PlaceProcessStart,
) {
  return Effect.gen(function* () {
    const shared: Types.Mutable<
      Pick<
        HostExecLaunch,
        "cwd" | "env" | "admission" | "backgroundJobs" | "toolServer"
      >
    > = {
      cwd: start.cwd,
      env: withProcessTools(server, prefix, start.environment),
      admission: new TextEncoder().encode("{}"),
    }
    if (start.backgroundJobs !== undefined)
      shared.backgroundJobs = start.backgroundJobs
    if (start.toolServer !== undefined) shared.toolServer = start.toolServer
    const own = start.mcpServer
    const owned = start.owner === undefined ? {} : { owner: start.owner }
    if (own === undefined)
      return {
        ...shared,
        ...owned,
        command: prefix?.command ?? start.argv[0]!,
        args:
          prefix === null
            ? start.argv.slice(1)
            : [...prefix.args, ...start.argv],
      }
    if (mcpServers === undefined)
      return yield* placeError({
        code: "policy_refused",
        message:
          "This place starts no MCP server of its own, so the server did not start.",
      })
    const init =
      own.keep === undefined || process.platform !== "linux"
        ? undefined
        : yield* keptCopyOf(server.executablePath, own.keep.copies).pipe(
            Effect.provide([BunFileSystem.layer, BunPath.layer]),
            Effect.option,
            Effect.map(Option.getOrUndefined),
          )
    const boundary = yield* mcpServers.boundary({
      ...own,
      executablePaths: [
        ...own.executablePaths,
        ...processToolPaths(server, prefix),
      ],
      ...(own.keep === undefined
        ? {}
        : { keep: init === undefined ? own.keep : { ...own.keep, init } }),
    })
    const joined = sandboxKeeperJoinOf(boundary)
    const packs = joined ? [] : own.packs
    return {
      ...shared,
      command: "/bin/sh",
      args: [
        "-c",
        MCP_CHANNEL_ON_LAUNCHER_DESCRIPTOR,
        "outer-mcp-server",
        joined && init !== undefined ? init : server.executablePath,
        "mcp-server",
        ...packs.flatMap((pack) => ["--pack", pack]),
        "--",
        ...start.argv,
      ],
      mcpServers: { boundary, packStore: mcpServers.packStore },
    }
  })
}

function commandHostOf(
  server: HostExecServer,
  prefix: SandboxPrefix,
  scope: Scope.Scope,
) {
  const permit = Semaphore.makeUnsafe(1)
  let current:
    | {
        readonly host: HostExecCommandHost
        readonly ended: Deferred.Deferred<void>
        readonly args: ReadonlyArray<string>
      }
    | undefined
  return (cwd: string) =>
    permit.withPermits(1)(
      Effect.gen(function* () {
        const args = yield* prefix.currentArgs ?? Effect.succeed(prefix.args)
        if (
          current !== undefined &&
          !(yield* Deferred.isDone(current.ended)) &&
          current.args.join("\u0000") === args.join("\u0000")
        )
          return current.host
        const host = yield* server
          .spawnCommandHost({
            command: prefix.command,
            args: [...args, server.executablePath, HOST_EXEC_COMMAND_HOST],
            cwd,
            env: {},
            admission: new TextEncoder().encode("{}"),
          })
          .pipe(Scope.provide(scope))
        const ended = yield* Deferred.make<void>()
        yield* Effect.gen(function* () {
          while (true) {
            const output = yield* host.output
            if (output.kind === "exit") return
            if (output.kind === "stderr")
              yield* Effect.logWarning(
                "A place's command host reported a failure.",
                {
                  line: new TextDecoder().decode(output.payload).trim(),
                },
              )
          }
        }).pipe(
          Effect.ignore,
          Effect.ensuring(Deferred.succeed(ended, undefined)),
          Effect.forkIn(scope),
        )
        current = { host, ended, args }
        return host
      }),
    )
}

export function hostProcess(
  server: HostExecServer,
  prefix: SandboxPrefix | null,
  mcpServers?: HostProcessMcpServers,
  hostScope?: Scope.Scope,
  leavesSandbox = false,
): NonNullable<PlaceResource["startProcess"]> {
  const host =
    prefix === null || hostScope === undefined
      ? undefined
      : commandHostOf(server, prefix, hostScope)
  return (start: PlaceProcessStart) =>
    (start.outsideSandbox === true
      ? leavesSandbox && start.mcpServer === undefined
        ? launchOf(server, null, undefined, start).pipe(
            Effect.flatMap(server.spawn),
          )
        : Effect.fail(
            placeError({
              code: "policy_refused",
              message: OUTSIDE_SANDBOX_REFUSED,
            }),
          )
      : host === undefined || start.mcpServer !== undefined
        ? launchOf(server, prefix, mcpServers, start).pipe(
            Effect.flatMap(server.spawn),
          )
        : host(start.cwd).pipe(
            Effect.mapError((cause) =>
              cause.delivery === "unanswered"
                ? withDelivery(cause, "not_sent")
                : cause,
            ),
            Effect.flatMap((within) => {
              const hosted: Types.Mutable<HostExecHostedLaunch> = {
                argv: start.argv,
                cwd: start.cwd,
                env: withProcessTools(server, prefix, start.environment),
                admission: new TextEncoder().encode("{}"),
              }
              if (start.backgroundJobs !== undefined)
                hosted.backgroundJobs = start.backgroundJobs
              if (start.owner !== undefined) hosted.owner = start.owner
              if (start.toolServer !== undefined)
                hosted.toolServer = start.toolServer
              return within.spawn(hosted)
            }),
          )
    ).pipe(
      Effect.tap((spawned) =>
        Effect.addFinalizer(() =>
          unlessStoppingSilently(spawned.stop).pipe(Effect.ignore),
        ),
      ),
      Effect.map(placeProcessOf),
    )
}

const placeProcessOf = (spawned: HostExecProcess): PlaceProcess => ({
  output: spawned.output,
  write: spawned.write,
  closeInput: spawned.closeInput,
  stop: spawned.stop,
  jobsRunning: spawned.jobsRunning,
  processGroup: spawned.processId,
  ...(spawned.reown === undefined ? {} : { reown: spawned.reown }),
})

export function hostKeptToolServer(
  server: HostExecServer,
): PlaceResource["keptToolServer"] {
  const kept = server.keptToolServer
  if (kept === undefined) return undefined
  return (key) =>
    kept(key).pipe(
      Effect.tap((taken) =>
        Option.isNone(taken)
          ? Effect.void
          : Effect.addFinalizer(() =>
              unlessStoppingSilently(taken.value.stop).pipe(Effect.ignore),
            ),
      ),
      Effect.map(Option.map(placeProcessOf)),
    )
}
