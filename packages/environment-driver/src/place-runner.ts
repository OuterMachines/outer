import { BunChildProcessSpawner } from "@effect/platform-bun"
import type { PlatformError } from "effect/PlatformError"
import { makeExplicitProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { endDescendantsOf } from "@outer/process-environment/process-tree"
import {
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Scope,
  Stream,
} from "effect"
import {
  type DriverError,
  driverError,
  type PlaceRunnerControl,
} from "#environment-driver/contracts"

const JOINED_WITHIN = Duration.seconds(20)
const STOP_GRACE = Duration.seconds(5)
const LOG_LINES = 40
const RUNNER_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/u
const JOIN_TOKEN_PREFIX = "outerjoin1_"

const JoinTokenSchema = Schema.Struct({
  v: Schema.Literal(1),
  i: Schema.String,
  a: Schema.Array(Schema.String),
  p: Schema.String,
  s: Schema.String,
})

const ManifestSchema = Schema.Struct({
  releaseIdentity: Schema.Struct({
    sha256: Schema.String,
    releaseVersion: Schema.String,
  }),
  execServer: Schema.Struct({ relativePath: Schema.String }),
})

type Runner = {
  readonly name: string
  readonly scope: Scope.Closeable
  readonly pid: number
  readonly signal: (signal: "SIGTERM" | "SIGKILL") => Effect.Effect<void>
  readonly exit: Deferred.Deferred<number | null>
  readonly stdout: Array<string>
  readonly stderr: Array<string>
  readonly heard: Deferred.Deferred<void>
}

const keepLines = (
  into: Array<string>,
  stream: Stream.Stream<Uint8Array, PlatformError>,
  onLine: () => void,
) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) =>
      Effect.sync(() => {
        into.push(line)
        if (into.length > LOG_LINES) into.shift()
        onLine()
      }),
    ),
    Effect.ignore,
  )

export const makePlaceRunners = (input: {
  readonly root: string
  readonly releaseRoot: string | null
  readonly secrets: Array<string>
  readonly carry:
    | ((device: string, target: string) => Effect.Effect<string, DriverError>)
    | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const runners = new Map<string, Runner>()
    const processes = BunChildProcessSpawner.layer.pipe(
      Layer.provide(Layer.succeed(FileSystem.FileSystem, fs)),
      Layer.provide(Layer.succeed(Path.Path, path)),
    )
    const ended = (runner: Runner) => Deferred.isDoneUnsafe(runner.exit)

    const execServer = Effect.gen(function* () {
      if (input.releaseRoot === null)
        return yield* driverError(
          "unavailable",
          "This environment has no Gateway release root, so it has no exec server for a runner.",
        )
      const direct = path.join(input.releaseRoot, "manifest", "release.json")
      const root = (yield* fs.exists(direct))
        ? input.releaseRoot
        : path.join(
            input.releaseRoot,
            "targets",
            `bun-${process.platform}-${process.arch}`,
          )
      const manifest = yield* fs
        .readFileString(path.join(root, "manifest", "release.json"))
        .pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(Schema.fromJsonString(ManifestSchema)),
          ),
          Effect.mapError(() =>
            driverError(
              "unavailable",
              `The release root ${root} names no exec server.`,
            ),
          ),
        )
      return {
        execServer: path.join(root, manifest.execServer.relativePath),
        runtime: path.join(root, "bin", "outer"),
        digest: manifest.releaseIdentity.sha256,
        version: manifest.releaseIdentity.releaseVersion,
      }
    })

    const linkOrCopy = (from: string, to: string) =>
      fs.link(from, to).pipe(Effect.catch(() => fs.copyFile(from, to)))

    const installPlacePackage = (
      folder: string,
      release: Effect.Success<typeof execServer>,
    ) =>
      Effect.gen(function* () {
        const root = path.join(folder, "place")
        yield* fs.remove(root, { recursive: true, force: true })
        yield* fs.makeDirectory(path.join(root, "bin"), { recursive: true })
        yield* fs.makeDirectory(path.join(root, "runtime"), { recursive: true })
        const binary = path.join(root, "bin", "outer-exec-server")
        yield* linkOrCopy(release.execServer, binary)
        yield* linkOrCopy(
          release.runtime,
          path.join(root, "runtime", release.digest.slice("sha256:".length)),
        )
        yield* fs.writeFileString(
          path.join(root, "manifest.json"),
          `${JSON.stringify({ artifact: "outer-place", version: release.version })}\n`,
        )
        return binary
      }).pipe(
        Effect.mapError(() =>
          driverError(
            "operation_failed",
            "The runner's place package could not be installed.",
          ),
        ),
      )

    const view = (runner: Runner) =>
      Effect.gen(function* () {
        const joined = runner.stdout.find((line) => line.startsWith("joined "))
        const refused = runner.stdout.find((line) =>
          line.startsWith("refused "),
        )
        const exitCode = ended(runner)
          ? yield* Deferred.await(runner.exit)
          : null
        return {
          runner: runner.name,
          pid: runner.pid,
          state: ended(runner) ? ("exited" as const) : ("running" as const),
          exitCode,
          joinedAs: joined === undefined ? null : joined.slice(7),
          refused: refused === undefined ? null : refused.slice(8),
          log: [...runner.stderr],
        }
      })

    const exited = (runner: Runner, within: Duration.Input) =>
      Deferred.await(runner.exit).pipe(
        Effect.timeoutOption(within),
        Effect.map(Option.isSome),
      )

    const throughTailnet = (token: string, device: string) =>
      Effect.gen(function* () {
        const carry = input.carry
        if (carry === undefined)
          return yield* driverError(
            "invalid_input",
            "This environment serves no scripted tailnet for the runner to reach its Gateway through; start it with tailnet.",
          )
        const content = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(JoinTokenSchema),
        )(
          Buffer.from(
            token.trim().slice(JOIN_TOKEN_PREFIX.length),
            "base64url",
          ).toString("utf8"),
        ).pipe(
          Effect.mapError(() =>
            driverError("invalid_input", "The runner's token is not readable."),
          ),
        )
        const addresses = yield* Effect.forEach(content.a, (address) =>
          carry(device, address),
        )
        return `${JOIN_TOKEN_PREFIX}${Buffer.from(JSON.stringify({ ...content, a: addresses })).toString("base64url")}`
      })

    const start = (
      name: string,
      join: NonNullable<PlaceRunnerControl["start"]>,
    ) =>
      Effect.gen(function* () {
        const held = runners.get(name)
        if (held !== undefined && !ended(held))
          return yield* driverError(
            "invalid_input",
            `The runner ${name} is already running.`,
          )
        const release = yield* execServer
        const folder = path.join(input.root, "runners", name)
        const binary =
          join.runtime === "none"
            ? release.execServer
            : yield* installPlacePackage(folder, release)
        const home = path.join(folder, "home")
        const temporary = path.join(folder, "tmp")
        yield* fs.makeDirectory(home, { recursive: true, mode: 0o700 })
        yield* fs.makeDirectory(temporary, { recursive: true, mode: 0o700 })
        input.secrets.push(join.token)
        const token =
          join.via === undefined
            ? join.token
            : yield* throughTailnet(join.token, join.via)
        input.secrets.push(token)
        const args = [
          "join",
          "--state-path",
          path.join(folder, "state", "fence.json"),
          ...(join.untilReleased === false ? [] : ["--until-released"]),
          ...(join.timeout === undefined ? [] : ["--timeout", join.timeout]),
          ...(join.reconnectFor === undefined
            ? []
            : ["--reconnect-for", join.reconnectFor]),
          ...(join.name === undefined ? [] : ["--name", join.name]),
          ...(join.ephemeral === true ? ["--ephemeral"] : []),
          ...(join.noEnv === true ? ["--no-env"] : []),
          ...(join.envOnly === undefined
            ? []
            : ["--env-only", join.envOnly.join(",")]),
        ]
        const scope = yield* Scope.make()
        const exit = yield* Deferred.make<number | null>()
        const heard = yield* Deferred.make<void>()
        const stdout: Array<string> = []
        const stderr: Array<string> = []
        const handle = yield* Effect.gen(function* () {
          const environmentProjection = yield* makeExplicitProcessEnvironment({
            purpose: "a runner that joins the environment's Gateway as a place",
            environment: {
              HOME: home,
              PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
              LANG: "C.UTF-8",
              TMPDIR: temporary,
              ...join.variables,
              OUTER_PLACE_TOKEN: token,
            },
          })
          return yield* spawnProjectedCommand(
            makeProjectedCommand(binary, args, {
              environmentProjection,
              stdin: "ignore",
              cwd: home,
            }),
          )
        }).pipe(
          Scope.provide(scope),
          Effect.provide(processes),
          Effect.tapError(() => Scope.close(scope, Exit.void)),
          Effect.mapError(() =>
            driverError("operation_failed", "The runner could not start."),
          ),
        )
        const tell = () => {
          if (
            stdout.some(
              (line) =>
                line.startsWith("joined ") || line.startsWith("refused "),
            )
          )
            Deferred.doneUnsafe(heard, Exit.void)
        }
        yield* Effect.forkIn(keepLines(stdout, handle.stdout, tell), scope)
        yield* Effect.forkIn(
          keepLines(stderr, handle.stderr, () => undefined),
          scope,
        )
        yield* Effect.forkIn(
          handle.exitCode.pipe(
            Effect.map((code) => Number(code)),
            Effect.orElseSucceed(() => null),
            Effect.flatMap((code) => Deferred.succeed(exit, code)),
            Effect.andThen(Deferred.succeed(heard, undefined)),
          ),
          scope,
        )
        const runner: Runner = {
          name,
          scope,
          pid: Number(handle.pid),
          signal: (signal) =>
            handle.kill({ killSignal: signal }).pipe(Effect.ignore),
          exit,
          stdout,
          stderr,
          heard,
        }
        runners.set(name, runner)
        yield* Deferred.await(heard).pipe(Effect.timeoutOption(JOINED_WITHIN))
        return yield* view(runner)
      })

    const jobEnds = (runner: Runner) =>
      Effect.gen(function* () {
        if (!ended(runner)) {
          yield* runner.signal("SIGTERM")
          yield* exited(runner, STOP_GRACE)
        }
        yield* endDescendantsOf(runner.pid)
        if (!ended(runner)) {
          yield* runner.signal("SIGKILL")
          yield* exited(runner, STOP_GRACE)
        }
        yield* Scope.close(runner.scope, Exit.void)
      })

    yield* Effect.addFinalizer(() =>
      Effect.forEach([...runners.values()], jobEnds, { discard: true }),
    )

    const control = (command: PlaceRunnerControl) =>
      Effect.gen(function* () {
        if (!RUNNER_NAME.test(command.runner))
          return yield* driverError(
            "invalid_input",
            "A runner is named with 1 to 32 lowercase letters, digits and dashes.",
          )
        if (command.start !== undefined)
          return yield* start(command.runner, command.start)
        const runner = runners.get(command.runner)
        if (runner === undefined)
          return yield* driverError(
            "invalid_input",
            `This environment has no runner ${command.runner}.`,
          )
        if (command.stop === "job_ends") yield* jobEnds(runner)
        if (command.waitForExitMs !== undefined)
          yield* exited(runner, Duration.millis(command.waitForExitMs))
        return yield* view(runner)
      })

    return { control }
  })
