import { BunChildProcessSpawner } from "@effect/platform-bun"
import { makeExplicitProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import {
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Schedule,
  Schema,
  Scope,
  Stream,
} from "effect"
import { driverError, type RexControl } from "#environment-driver/contracts"

const READY_WITHIN = Duration.seconds(20)
const COMMAND_WITHIN = Duration.seconds(30)
const STOP_WITHIN = Duration.seconds(10)
const MAC_INSTALL = [
  "Library",
  "Application Support",
  "com.superlogical.rex",
  "RexServer",
  "Versions",
  "Current",
  "Rex Server.app",
  "Contents",
  "MacOS",
  "rex",
]
type Allowed = {
  readonly values: ReadonlyArray<string>
  readonly switches: ReadonlyArray<string>
  readonly positionals: number
  readonly methods?: ReadonlyArray<string>
}

const ALLOWED = new Map<string, Allowed>([
  ["server status", { values: [], switches: ["json"], positionals: 0 }],
  ["ls", { values: [], switches: ["json"], positionals: 0 }],
  ["session inspect", { values: [], switches: ["json"], positionals: 1 }],
  ["block ls", { values: ["session"], switches: ["json"], positionals: 0 }],
  [
    "capture",
    {
      values: ["session", "window", "block"],
      switches: ["trim", "unwrap"],
      positionals: 0,
    },
  ],
  [
    "block call",
    {
      values: ["session", "block"],
      switches: [],
      positionals: 1,
      methods: ["process", "input_mode"],
    },
  ],
  ["send", { values: ["session", "block"], switches: [], positionals: 1 }],
  ["kill", { values: [], switches: [], positionals: 8 }],
])

const SHORT_VALUES = new Map([
  ["s", "session"],
  ["b", "block"],
  ["w", "window"],
])

const refusalOf = (args: ReadonlyArray<string>) => {
  const two = args.slice(0, 2).join(" ")
  const path = ALLOWED.has(two) ? two : (args[0] ?? "")
  const allowed = ALLOWED.get(path)
  if (allowed === undefined)
    return `env.rex runs only ${[...ALLOWED.keys()].join(", ")}, so it does not run rex ${args.slice(0, 2).join(" ")}.`
  const positionals: Array<string> = []
  let index = path.split(" ").length
  while (index < args.length) {
    const arg = args[index] ?? ""
    index += 1
    if (arg === "--") {
      positionals.push(...args.slice(index))
      break
    }
    const long = arg.startsWith("--")
      ? arg.slice(2).split("=")[0]
      : arg.length === 2 && arg.startsWith("-")
        ? (SHORT_VALUES.get(arg.slice(1)) ?? null)
        : arg.startsWith("-") && arg.length > 1
          ? null
          : undefined
    if (long === null)
      return `env.rex takes only the flags it lists, each on its own, so it does not take ${arg}.`
    if (long === undefined) {
      positionals.push(arg)
      continue
    }
    if (allowed.switches.includes(long) && !arg.includes("=")) continue
    if (!allowed.values.includes(long))
      return `env.rex does not take ${arg} for rex ${path}.`
    if (!arg.includes("=")) index += 1
  }
  if (positionals.length > allowed.positionals)
    return `env.rex takes at most ${String(allowed.positionals)} words for rex ${path}.`
  if (
    allowed.methods !== undefined &&
    !allowed.methods.includes(positionals[0] ?? "")
  )
    return `env.rex calls only ${allowed.methods.join(", ")} on a block.`
  return undefined
}

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

type Ran = {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

type Held = {
  readonly scope: Scope.Closeable
  readonly pid: number
  readonly isRunning: Effect.Effect<boolean>
}

export const makeRexServer = (input: { readonly root: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const processes = BunChildProcessSpawner.layer.pipe(
      Layer.provide(Layer.succeed(FileSystem.FileSystem, fs)),
      Layer.provide(Layer.succeed(Path.Path, path)),
    )
    const home = path.join(input.root, "home")
    const state = path.join(input.root, "rex")
    let server: Held | undefined

    const environment = makeExplicitProcessEnvironment({
      purpose: "the environment's Rex server",
      environment: {
        HOME: home,
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        LANG: "C.UTF-8",
        SHELL: "/bin/zsh",
        TMPDIR: path.join(input.root, "tmp"),
        XDG_RUNTIME_DIR: path.join(input.root, "run"),
      },
    })

    const ranIn = (binary: string, args: ReadonlyArray<string>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const environmentProjection = yield* environment
          const handle = yield* spawnProjectedCommand(
            makeProjectedCommand(binary, [...args], {
              environmentProjection,
              stdin: "ignore",
              cwd: home,
            }),
          )
          const [stdout, stderr] = yield* Effect.all(
            [
              Stream.mkString(Stream.decodeText(handle.stdout)),
              Stream.mkString(Stream.decodeText(handle.stderr)),
            ],
            { concurrency: "unbounded" },
          )
          return {
            exitCode: Number(yield* handle.exitCode),
            stdout,
            stderr,
          } satisfies Ran
        }),
      ).pipe(Effect.provide(processes))

    const isRex = (candidate: string) =>
      ranIn(candidate, ["version"]).pipe(
        Effect.map(
          (ran) =>
            ran.exitCode === 0 &&
            /^rex \S+$/mu.test(ran.stdout) &&
            /^api: revision \d+/mu.test(ran.stdout),
        ),
        Effect.orElseSucceed(() => false),
      )

    const binary = Effect.gen(function* () {
      const candidates = [
        ...(process.env.PATH ?? "")
          .split(":")
          .filter((folder) => folder.length > 0)
          .map((folder) => path.join(folder, "rex")),
        ...(process.platform === "darwin" && process.env.HOME !== undefined
          ? [path.join(process.env.HOME, ...MAC_INSTALL)]
          : []),
      ]
      for (const candidate of candidates) {
        const real = yield* fs
          .realPath(candidate)
          .pipe(Effect.orElseSucceed(() => undefined))
        if (real === undefined || real.startsWith(input.root)) continue
        const info = yield* fs
          .stat(real)
          .pipe(Effect.orElseSucceed(() => undefined))
        if (
          info?.type === "File" &&
          (info.mode & 0o111) !== 0 &&
          (yield* isRex(real))
        )
          return real
      }
      return yield* driverError(
        "unavailable",
        "Rex is not installed on this machine: no rex on the driver's PATH or in Rex's install, so the environment cannot play Rex.",
      )
    })

    const rex = (args: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const found = yield* binary
        return yield* ranIn(found, ["--autostart=false", ...args]).pipe(
          Effect.mapError(() =>
            driverError("operation_failed", "rex could not be run."),
          ),
          Effect.timeoutOrElse({
            duration: COMMAND_WITHIN,
            orElse: () =>
              driverError(
                "deadline_exceeded",
                `rex ${args.join(" ")} did not finish within ${Duration.format(COMMAND_WITHIN)}.`,
              ),
          }),
        )
      })

    const status = rex(["--timeout", "2s", "server", "status", "--json"])

    const installed = Effect.gen(function* () {
      if (process.platform !== "darwin") return
      const link = path.join(home, ...MAC_INSTALL)
      if (yield* fs.exists(link)) return
      yield* fs.makeDirectory(path.dirname(link), { recursive: true })
      yield* fs.symlink(yield* binary, link)
    })

    const runningNow = Effect.suspend(() =>
      server === undefined ? Effect.succeed(false) : server.isRunning,
    )

    const start = Effect.gen(function* () {
      if (yield* runningNow) return
      yield* installed
      yield* fs.makeDirectory(state, { recursive: true, mode: 0o700 })
      const found = yield* binary
      const scope = yield* Scope.make()
      const handle = yield* Effect.gen(function* () {
        const environmentProjection = yield* environment
        const spawned = yield* spawnProjectedCommand(
          makeProjectedCommand(
            found,
            [
              "server",
              "run",
              "--state-dir",
              state,
              "--restore=false",
              "--log-level",
              "warn",
            ],
            { environmentProjection, stdin: "ignore", cwd: home },
          ),
        )
        yield* Effect.forkIn(Stream.runDrain(spawned.stdout), scope)
        yield* Effect.forkIn(Stream.runDrain(spawned.stderr), scope)
        return spawned
      }).pipe(
        Scope.provide(scope),
        Effect.provide(processes),
        Effect.tapError(() => Scope.close(scope, Exit.void)),
        Effect.mapError(() =>
          driverError("operation_failed", "The Rex server could not start."),
        ),
      )
      server = {
        scope,
        pid: Number(handle.pid),
        isRunning: handle.isRunning.pipe(Effect.orElseSucceed(() => false)),
      }
      yield* fs.writeFileString(pidFile, String(server.pid)).pipe(Effect.ignore)
      const ready = yield* status.pipe(
        Effect.flatMap((ran) =>
          ran.exitCode === 0 ? Effect.succeed(ran) : Effect.fail(ran),
        ),
        Effect.retry(Schedule.spaced(Duration.millis(100))),
        Effect.timeoutOption(READY_WITHIN),
        Effect.orElseSucceed(() => Option.none()),
      )
      if (Option.isNone(ready))
        yield* driverError(
          "operation_failed",
          `The environment's Rex server, process ${String(server.pid)}, did not answer within ${Duration.format(READY_WITHIN)}.`,
        )
    })

    const pidFile = path.join(state, "server.pid")

    const alive = (pid: number) =>
      Effect.try(() => process.kill(pid, 0)).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )

    const killed = (pid: number) =>
      Effect.try(() => process.kill(pid, "SIGKILL")).pipe(Effect.ignore)

    const gone = (pid: number) =>
      alive(pid).pipe(
        Effect.flatMap((running) =>
          running ? Effect.fail("running") : Effect.void,
        ),
        Effect.retry(Schedule.spaced(Duration.millis(100))),
        Effect.timeoutOption(STOP_WITHIN),
        Effect.map(Option.isSome),
        Effect.orElseSucceed(() => false),
      )

    const ended = (pid: number) =>
      Effect.gen(function* () {
        if (!(yield* gone(pid))) {
          yield* killed(pid)
          yield* gone(pid)
        }
        yield* fs.remove(pidFile).pipe(Effect.ignore)
      })

    const namesThisRoot = (pid: number) =>
      Effect.gen(function* () {
        const wanted = `HOME=${home}`
        if (process.platform === "linux")
          return (yield* fs
            .readFileString(`/proc/${String(pid)}/environ`)
            .pipe(Effect.orElseSucceed(() => "")))
            .split("\u0000")
            .includes(wanted)
        const ran = yield* ranIn("/bin/ps", [
          "-E",
          "-ww",
          "-p",
          String(pid),
          "-o",
          "command=",
        ]).pipe(
          Effect.orElseSucceed(
            (): Ran => ({ exitCode: 1, stdout: "", stderr: "" }),
          ),
        )
        return ran.exitCode === 0 && ran.stdout.includes(` ${wanted} `)
      })

    const leftOver = Effect.gen(function* () {
      const text = yield* fs
        .readFileString(pidFile)
        .pipe(Effect.orElseSucceed(() => ""))
      const pid = Number(text.trim())
      if (!Number.isInteger(pid) || pid <= 1) return
      if ((yield* alive(pid)) && (yield* namesThisRoot(pid))) {
        yield* Effect.try(() => process.kill(pid, "SIGTERM")).pipe(
          Effect.ignore,
        )
        yield* ended(pid)
        return
      }
      yield* fs.remove(pidFile).pipe(Effect.ignore)
    })

    yield* leftOver

    const stop = Effect.suspend(() => {
      const held = server
      server = undefined
      return held === undefined
        ? Effect.void
        : Scope.close(held.scope, Exit.void).pipe(
            Effect.andThen(ended(held.pid)),
          )
    })

    yield* Effect.addFinalizer(() => stop)

    const answer = (ran: Ran) => ({
      exitCode: ran.exitCode,
      stdout: ran.stdout,
      stderr: ran.stderr,
      json: Option.getOrNull(decodeJson(ran.stdout)),
      serverPid: server?.pid ?? null,
    })

    return {
      control: (value: RexControl) =>
        Effect.gen(function* () {
          const refused =
            value.args === undefined ? undefined : refusalOf(value.args)
          if (refused !== undefined)
            return yield* driverError("invalid_input", refused)
          if (value.server === "running") yield* start
          if (value.server === "stopped") yield* stop
          return answer(
            yield* value.args === undefined ? status : rex(value.args),
          )
        }),
    }
  })
