import {
  HOST_EXEC_COMMAND_HOST,
  type HostExecCommandHost,
  type HostExecHostedLaunch,
  type HostExecLaunch,
  type HostExecProcess,
  type HostExecServer,
} from "#services/host-process/exec-server"
import type {
  CommandLayout,
  OwnMcpServerGrants,
  SandboxPrefix,
} from "#services/host-process/sandbox"
import { unlessStoppingSilently } from "#services/host-process/local-places"
import { readOnlyShellArguments } from "#services/place/read-only"
import { sandboxKeeperJoinOf } from "#services/host-process/sandbox-keeper"
import { keptCopyOf } from "#services/host-process/kept-copies"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import {
  type ExecutableLookup,
  type ExecutableStatus,
  type PlaceError,
  type PlaceProcess,
  type PlaceProcessStart,
  type PlaceReadOnlyProcessStart,
  type PlaceResource,
  OUTSIDE_SANDBOX_REFUSED,
  placeError,
  withDelivery,
} from "#services/place/service"
import {
  Clock,
  Deferred,
  Effect,
  Option,
  Scope,
  Semaphore,
  type Types,
} from "effect"

export function hostReadOnlyProcess(
  server: HostExecServer,
  prefix: SandboxPrefix,
): NonNullable<PlaceResource["startReadOnlyProcess"]> {
  const { start } = hostProcess(server, prefix)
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
const PROCESS_TOOLS_ENVIRONMENT = "OUTER_PROCESS_TOOLS"
const USER_ZDOTDIR_ENVIRONMENT = "OUTER_USER_ZDOTDIR"

export function withProcessToolsEnvironment(
  tools: string | undefined,
  environment: Readonly<Record<string, string>>,
) {
  if (tools === undefined) return environment
  const existing = (environment.PATH ?? PLACE_DEFAULT_PATH)
    .split(":")
    .filter((entry) => entry.length > 0 && entry !== tools)
  const base = {
    ...environment,
    PATH: [tools, ...existing].join(":"),
    [PROCESS_TOOLS_ENVIRONMENT]: tools,
  }
  if (process.platform !== "darwin") return base
  const zshDir = `${tools}/zsh`
  return environment.ZDOTDIR !== undefined &&
    environment.ZDOTDIR !== zshDir &&
    environment[USER_ZDOTDIR_ENVIRONMENT] === undefined
    ? {
        ...base,
        [USER_ZDOTDIR_ENVIRONMENT]: environment.ZDOTDIR,
        ZDOTDIR: zshDir,
      }
    : { ...base, ZDOTDIR: zshDir }
}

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
  return prefix === null
    ? environment
    : withProcessToolsEnvironment(server.processTools, environment)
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
  const currentArgs = prefix.currentArgs ?? Effect.succeed(prefix.args)
  const layout: Effect.Effect<CommandLayout> =
    prefix.commandLayout ?? currentArgs.pipe(Effect.map((args) => ({ args })))
  let serial = 0
  let pending:
    | { id: number; reply: Deferred.Deferred<ExecutableStatus> }
    | undefined
  type Observation = {
    readonly status: "present" | "absent"
    readonly at: number
  }
  let current:
    | {
        readonly observations: Map<string, Observation>
        readonly host: HostExecCommandHost
        readonly ended: Deferred.Deferred<void>
        readonly layout: CommandLayout
      }
    | undefined
  const exchange = (host: HostExecCommandHost, id: number, bytes: Uint8Array) =>
    Effect.gen(function* () {
      const reply = yield* Deferred.make<ExecutableStatus>()
      pending = { id, reply }
      return yield* host.write(bytes).pipe(
        Effect.andThen(Deferred.await(reply)),
        Effect.ensuring(
          Effect.sync(() => {
            if (pending?.id === id) pending = undefined
          }),
        ),
      )
    })
  const ask = (
    question:
      | Parameters<ExecutableLookup>[0]
      | { readonly renderMinor: number },
  ) =>
    permit
      .withPermits(1)(
        Effect.gen(function* () {
          const active = current
          if (active === undefined || (yield* Deferred.isDone(active.ended)))
            return "unknown" as const
          const lookup = "name" in question ? question : undefined
          const path =
            lookup && withProcessTools(server, prefix, lookup.environment).PATH
          if (lookup && !path) return "unknown" as const
          const scoped =
            lookup?.discoveryScope !== undefined && path
              ? active.layout.forLookup?.(lookup.cwd, path)
              : undefined
          const inspect = scoped?.currentArgs ?? currentArgs
          const args = (scoped?.args ?? active.layout.args).join("\0")
          if (args !== (yield* inspect).join("\0")) {
            active.observations.clear()
            return "unknown" as const
          }
          const key =
            lookup?.discoveryScope === undefined
              ? undefined
              : JSON.stringify([
                  lookup.discoveryScope,
                  lookup.name,
                  path,
                  lookup.cwd,
                ])
          const cache = active.observations
          if (key !== undefined) {
            const entry = cache.get(key)
            if (entry) {
              const age = (yield* Clock.currentTimeMillis) - entry.at
              if (age >= 0 && age < (entry.status === "present" ? 3000 : 1000))
                return entry.status
              cache.delete(key)
            }
          }
          const id = ++serial
          const bytes = new TextEncoder().encode(
            JSON.stringify({
              id,
              ...("renderMinor" in question
                ? { renderMinor: question.renderMinor }
                : { path, name: question.name, cwd: question.cwd }),
            }) + "\n",
          )
          if (bytes.length > 49152) return "unknown" as const
          const answer = yield* exchange(active.host, id, bytes)
          if (active !== current || (yield* Deferred.isDone(active.ended)))
            return "unknown" as const
          if (args !== (yield* inspect).join("\0")) {
            active.observations.clear()
            return "unknown" as const
          }
          if (key !== undefined && answer !== "unknown") {
            if (cache.size >= 64) {
              const oldest = cache.keys().next()
              if (!oldest.done) cache.delete(oldest.value)
            }
            cache.set(key, {
              status: answer,
              at: yield* Clock.currentTimeMillis,
            })
          }
          return answer
        }),
      )
      .pipe(
        Effect.timeoutOption(750),
        Effect.map((answer) =>
          Option.getOrElse(answer, () => "unknown" as const),
        ),
        Effect.orElseSucceed(() => "unknown" as const),
      )
  const launch = (cwd: string, next: CommandLayout) =>
    Effect.gen(function* () {
      const { args } = next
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
      let lines = ""
      yield* Effect.gen(function* () {
        while (true) {
          const output = yield* host.output
          if (output.kind === "exit") return
          if (output.kind === "stdout") {
            lines += new TextDecoder().decode(output.payload)
            const rows = lines.split("\n")
            lines = rows.pop() ?? ""
            if (lines.length > 64) lines = ""
            for (const row of rows) {
              const [id, status] = row.split(" ")
              const waiting = pending
              if (
                waiting &&
                id === String(waiting.id) &&
                (status === "present" ||
                  status === "absent" ||
                  status === "unknown")
              )
                yield* Deferred.succeed(waiting.reply, status)
            }
          }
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
      if (prefix.commandLayout !== undefined) {
        const id = ++serial
        const probe = new TextEncoder().encode(
          JSON.stringify({ id, name: "sh", path: "/bin", cwd: "/" }) + "\n",
        )
        const stop = unlessStoppingSilently(host.stop).pipe(Effect.ignore)
        const ready = yield* Effect.raceFirst(
          exchange(host, id, probe).pipe(Effect.isSuccess),
          Deferred.await(ended).pipe(Effect.as(false)),
        ).pipe(
          Effect.timeoutOrElse({
            duration: "60 seconds",
            orElse: () => Effect.succeed(false),
          }),
          Effect.onInterrupt(() => stop),
        )
        if (!ready || (yield* Deferred.isDone(ended))) {
          yield* stop
          return undefined
        }
      }
      return {
        host,
        ended,
        layout: next,
        observations: new Map<string, Observation>(),
      }
    })
  const open = (cwd: string) =>
    permit.withPermits(1)(
      Effect.gen(function* () {
        let next = yield* layout
        for (let retry = 0; ; retry++) {
          const mounts = next.args.join("\u0000")
          if (
            current !== undefined &&
            !(yield* Deferred.isDone(current.ended)) &&
            current.layout.args.join("\u0000") === mounts
          )
            return current.host
          const active = yield* launch(cwd, next)
          if (active !== undefined) {
            current = active
            return active.host
          }
          next = yield* layout
          if (retry >= 2 || next.args.join("\u0000") === mounts)
            return yield* placeError({
              code: "launch_failed",
              delivery: "not_sent",
              message:
                "The sandbox command host could not start. This command did not run.",
            })
          yield* Effect.logInfo(
            "The sandbox mounts changed before its command host was ready. Outer will start a new host with the current mounts.",
            { code: "command_host_mounts_changed" },
          )
        }
      }),
    )
  return {
    open,
    lookup: ask,
    render: (renderMinor: number) => ask({ renderMinor }),
  }
}

export function hostProcess(
  server: HostExecServer,
  prefix: SandboxPrefix | null,
  mcpServers?: HostProcessMcpServers,
  hostScope?: Scope.Scope,
  leavesSandbox = false,
) {
  const host =
    prefix === null || hostScope === undefined
      ? undefined
      : commandHostOf(server, prefix, hostScope)
  const launch: NonNullable<PlaceResource["startProcess"]> = (
    start: PlaceProcessStart,
  ) =>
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
        : host.open(start.cwd).pipe(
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
  const prepare =
    host === undefined
      ? undefined
      : (cwd: string) => host.open(cwd).pipe(Effect.asVoid)
  return { start: launch, lookup: host?.lookup, render: host?.render, prepare }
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
