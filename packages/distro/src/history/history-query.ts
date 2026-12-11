import { makeExplicitProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import {
  closedSeatbeltGrants,
  closedSeatbeltPath,
  seatbeltProfile,
} from "@outer/process-environment/seatbelt"
import * as Crypto from "@outer/utils/crypto"
import * as NodeCrypto from "@outer/utils/node-crypto"
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Queue,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import * as Hex from "effect/encoding/Hex"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { HISTORY_RUNNER_BUNDLE } from "#outer/history/history-runner-bundle"
import {
  type HistoryRunnerAnswer,
  HistoryRunnerAnswerSchema,
  type HistoryRunnerRequest,
} from "#outer/history/history-runner-protocol"
import {
  History,
  type HistoryProgress,
  HistoryUnavailable,
} from "#outer/history/history-service"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import {
  DARWIN_CLOSED_RUNTIME_READ_PATHS,
  runtimeExecutableTranslationReadPaths,
} from "#outer/runtime-executable/platform"

const RUNNERS_AT_ONCE = 4
const WARM_RUNNERS = 4
const WARM_IDLE_MS = 120_000
const ANSWER_CHARACTERS = 4 * 1024 * 1024
const PROGRAMS_FOLDER = "history-programs"
const BUBBLEWRAP = "/usr/bin/bwrap"
const SANDBOX_EXEC = "/usr/bin/sandbox-exec"
const LINUX_LIBRARIES = [
  "/usr/lib",
  "/usr/lib64",
  "/lib",
  "/lib64",
  "/etc/ld.so.cache",
]

export type HistoryRunAsk = HistoryRunnerRequest extends infer Request
  ? Request extends HistoryRunnerRequest
    ? Omit<Request, "file">
    : never
  : never

export type HistoryRun = {
  readonly answer: HistoryRunnerAnswer
  readonly progress: HistoryProgress
  readonly elapsedMs: number
}

type HistoryQueryApi = {
  readonly run: (input: {
    readonly personId: string
    readonly ask: HistoryRunAsk
    readonly deadline: Duration.Duration
    readonly waitForFill: boolean
  }) => Effect.Effect<HistoryRun, HistoryUnavailable>
}

type WarmRunner = {
  readonly scope: Scope.Closeable
  readonly inbox: Queue.Queue<Uint8Array>
  readonly answers: Queue.Queue<string>
  readonly gone: Deferred.Deferred<void>
  readonly lock: Semaphore.Semaphore
  usedAt: number
  busy: boolean
}

export class HistoryQuery extends Context.Service<
  HistoryQuery,
  HistoryQueryApi
>()("@outer/distro/HistoryQuery") {}

const decodeAnswer = Schema.decodeUnknownEffect(
  Schema.fromJsonString(HistoryRunnerAnswerSchema),
)

const sourceBundle = Effect.gen(function* () {
  const path = yield* Path.Path
  const entry = yield* path.fromFileUrl(
    new URL("./history-runner.ts", import.meta.url),
  )
  const built = yield* Effect.tryPromise(() =>
    Bun.build({
      entrypoints: [entry],
      target: "bun",
      format: "esm",
      conditions: ["development"],
      minify: true,
    }),
  )
  const [output] = built.outputs
  if (!built.success || output === undefined)
    return yield* Effect.fail(
      new Error("Bun did not bundle the history query runner."),
    )
  return new Uint8Array(yield* Effect.promise(() => output.arrayBuffer()))
})

export const historyQueryLayer = Layer.effect(
  HistoryQuery,
  Effect.gen(function* () {
    const history = yield* History
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const permits = yield* Semaphore.make(RUNNERS_AT_ONCE)

    const program = yield* Effect.cached(
      Effect.gen(function* () {
        const bytes =
          HISTORY_RUNNER_BUNDLE === undefined
            ? yield* sourceBundle
            : yield* fs.readFile(HISTORY_RUNNER_BUNDLE)
        const digest = Hex.encode(
          yield* (yield* Crypto.Crypto).digest("SHA-256", bytes),
        )
        const folder = path.join(
          outerRuntimeRoots(path).dataRoot,
          PROGRAMS_FOLDER,
          digest,
        )
        const file = path.join(folder, "runner.mjs")
        if (!(yield* fs.exists(file))) {
          yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 })
          const staged = `${file}.${digest.slice(0, 8)}.part`
          yield* fs.writeFile(staged, bytes, { mode: 0o600 })
          yield* fs.rename(staged, file)
        }
        return {
          file: yield* fs.realPath(file),
          folder: yield* fs.realPath(folder),
        }
      }).pipe(Effect.provide(NodeCrypto.layer)),
    )

    const confined = (input: {
      readonly executable: string
      readonly program: { readonly file: string; readonly folder: string }
      readonly historyFolder: string
    }) =>
      Effect.gen(function* () {
        if (process.platform === "darwin") {
          const translation = yield* runtimeExecutableTranslationReadPaths({
            platform: "darwin",
            architecture: process.arch === "x64" ? "x64" : "arm64",
          })
          const profile = seatbeltProfile(
            closedSeatbeltGrants({
              reads: [input.program.folder, input.historyFolder],
              executableMaps: [
                ...DARWIN_CLOSED_RUNTIME_READ_PATHS,
                ...translation,
                path.dirname(input.executable),
              ],
              executables: [input.executable],
              writes: [],
              network: "deny",
            }),
          )
          return {
            command: SANDBOX_EXEC,
            args: [
              "-p",
              profile,
              closedSeatbeltPath(input.executable),
              input.program.file,
            ],
          }
        }
        if (process.platform === "linux" && (yield* fs.exists(BUBBLEWRAP)))
          return {
            command: BUBBLEWRAP,
            args: [
              "--unshare-all",
              "--die-with-parent",
              "--new-session",
              "--cap-drop",
              "ALL",
              "--proc",
              "/proc",
              "--dev",
              "/dev",
              ...LINUX_LIBRARIES.flatMap((library) => [
                "--ro-bind-try",
                library,
                library,
              ]),
              "--ro-bind",
              input.executable,
              input.executable,
              "--ro-bind",
              input.program.folder,
              input.program.folder,
              "--ro-bind",
              input.historyFolder,
              input.historyFolder,
              "--remount-ro",
              "/",
              input.executable,
              input.program.file,
            ],
          }
        return yield* new HistoryUnavailable({
          message:
            process.platform === "linux"
              ? "Install bubblewrap on this computer, the package that puts bwrap at /usr/bin/bwrap, to search history: each query runs confined by it to the person's history file."
              : "Searching history is not available on this computer, since it cannot confine a query to the person's history file.",
        })
      })

    const launchFor = (historyFolder: string) =>
      Effect.gen(function* () {
        const executable = yield* fs.realPath(process.execPath)
        const runner = yield* program
        const launch = yield* confined({
          executable,
          program: runner,
          historyFolder,
        })
        const environmentProjection = yield* makeExplicitProcessEnvironment({
          purpose: "a query of a person's history file",
          environment: { BUN_BE_BUN: "1" },
        })
        return {
          ...launch,
          environmentProjection,
          key: `${runner.file}\u0000${historyFolder}`,
        }
      })

    const pastDeadline = (
      deadline: Duration.Duration,
    ): HistoryRunnerAnswer => ({
      ok: false,
      code: "refused",
      reason: `The query ran past its deadline of ${Duration.format(deadline)}, so it was stopped.`,
    })

    const decodeLine = (said: string) =>
      said.length > ANSWER_CHARACTERS
        ? Effect.fail(
            new HistoryUnavailable({
              message: "The query's answer was larger than Outer reads back.",
            }),
          )
        : decodeAnswer(said)

    const runCold = (input: {
      readonly request: HistoryRunnerRequest
      readonly historyFolder: string
      readonly deadline: Duration.Duration
    }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const launch = yield* launchFor(input.historyFolder)
          const child = yield* spawnProjectedCommand(
            makeProjectedCommand(launch.command, launch.args, {
              environmentProjection: launch.environmentProjection,
              stdin: {
                stream: Stream.make(
                  new TextEncoder().encode(JSON.stringify(input.request)),
                ),
              },
              killSignal: "SIGKILL",
            }),
          )
          const said = yield* Stream.decodeText(child.stdout).pipe(
            Stream.runFold(
              () => "",
              (held, chunk) =>
                held.length > ANSWER_CHARACTERS ? held : held + chunk,
            ),
          )
          yield* child.exitCode
          return yield* decodeLine(said)
        }),
      ).pipe(
        Effect.timeoutOption(input.deadline),
        Effect.map(Option.getOrElse(() => pastDeadline(input.deadline))),
      )

    const warm = new Map<string, WarmRunner>()

    const stopWarm = (key: string, runner: WarmRunner) =>
      Effect.gen(function* () {
        if (warm.get(key) === runner) warm.delete(key)
        yield* Scope.close(runner.scope, Exit.void)
      })

    const startWarm = (launch: Effect.Success<ReturnType<typeof launchFor>>) =>
      Effect.gen(function* () {
        const scope = yield* Scope.make()
        return yield* Effect.gen(function* () {
          const inbox = yield* Queue.unbounded<Uint8Array>()
          const answers = yield* Queue.unbounded<string>()
          const gone = yield* Deferred.make<void>()
          const child = yield* spawnProjectedCommand(
            makeProjectedCommand(launch.command, [...launch.args, "serve"], {
              environmentProjection: launch.environmentProjection,
              stdin: { stream: Stream.fromQueue(inbox) },
              killSignal: "SIGKILL",
            }),
          ).pipe(Effect.provideService(Scope.Scope, scope))
          yield* Stream.decodeText(child.stdout).pipe(
            Stream.splitLines,
            Stream.runForEach((line) => Queue.offer(answers, line)),
            Effect.ignore,
            Effect.ensuring(Deferred.succeed(gone, undefined)),
            Effect.forkIn(scope),
          )
          const runner: WarmRunner = {
            scope,
            inbox,
            answers,
            gone,
            lock: yield* Semaphore.make(1),
            usedAt: yield* Clock.currentTimeMillis,
            busy: false,
          }
          const existing = warm.get(launch.key)
          if (existing !== undefined) {
            yield* Scope.close(scope, Exit.void)
            return existing
          }
          const oldest = [...warm]
            .filter(([, candidate]) => !candidate.busy)
            .toSorted(([, left], [, right]) => left.usedAt - right.usedAt)
          for (const [key, stale] of oldest.slice(
            0,
            Math.max(0, warm.size + 1 - WARM_RUNNERS),
          ))
            yield* stopWarm(key, stale)
          warm.set(launch.key, runner)
          return runner
        }).pipe(Effect.onError(() => Scope.close(scope, Exit.void)))
      })

    const askWarm = (input: {
      readonly key: string
      readonly runner: WarmRunner
      readonly request: HistoryRunnerRequest
      readonly deadline: Duration.Duration
    }) =>
      input.runner.lock.withPermitsIfAvailable(1)(
        Effect.gen(function* () {
          input.runner.busy = true
          let consumed = false
          return yield* Effect.gen(function* () {
            input.runner.usedAt = yield* Clock.currentTimeMillis
            yield* Queue.offer(
              input.runner.inbox,
              new TextEncoder().encode(`${JSON.stringify(input.request)}\n`),
            )
            const line = yield* Queue.take(input.runner.answers).pipe(
              Effect.map(Option.some),
              Effect.raceFirst(
                Deferred.await(input.runner.gone).pipe(
                  Effect.as(Option.none()),
                ),
              ),
              Effect.timeoutOption(input.deadline),
            )
            if (Option.isNone(line)) {
              yield* stopWarm(input.key, input.runner)
              return pastDeadline(input.deadline)
            }
            if (Option.isNone(line.value)) {
              yield* stopWarm(input.key, input.runner)
              return yield* new HistoryUnavailable({
                message: "The history query runner stopped before it answered.",
              })
            }
            consumed = true
            return yield* decodeLine(line.value.value)
          }).pipe(
            Effect.onExit((exit) =>
              Effect.sync(() => {
                input.runner.busy = false
              }).pipe(
                Effect.andThen(
                  Exit.isSuccess(exit) && consumed
                    ? Effect.void
                    : stopWarm(input.key, input.runner),
                ),
              ),
            ),
          )
        }),
      )

    const runConfined = (input: {
      readonly request: HistoryRunnerRequest
      readonly historyFolder: string
      readonly deadline: Duration.Duration
    }) =>
      Effect.gen(function* () {
        const launch = yield* launchFor(input.historyFolder)
        const runner =
          warm.get(launch.key) ??
          (yield* startWarm(launch).pipe(Effect.option)).pipe(
            Option.getOrUndefined,
          )
        if (runner !== undefined) {
          const asked = yield* askWarm({
            key: launch.key,
            runner,
            request: input.request,
            deadline: input.deadline,
          })
          if (Option.isSome(asked)) return asked.value
        }
        return yield* runCold(input)
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      )

    yield* Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      for (const [key, runner] of warm)
        if (!runner.busy && now - runner.usedAt > WARM_IDLE_MS)
          yield* stopWarm(key, runner)
    }).pipe(
      Effect.delay(Duration.seconds(30)),
      Effect.forever,
      Effect.forkScoped,
    )
    yield* Effect.addFinalizer(() =>
      Effect.forEach([...warm], ([key, runner]) => stopWarm(key, runner), {
        discard: true,
      }),
    )

    const run: HistoryQueryApi["run"] = (input) =>
      Effect.gen(function* () {
        if (Option.isSome(yield* SqliteTransactionContext))
          return yield* new HistoryUnavailable({
            message:
              "History is not read while the store's transaction is open, since every other write would wait for it.",
          })
        return yield* runOutsideTheStore(input)
      })

    const runOutsideTheStore: HistoryQueryApi["run"] = (input) =>
      permits.withPermits(1)(
        Effect.gen(function* () {
          const ref = yield* history.fileOf(input.personId, input.waitForFill)
          const started = yield* Clock.currentTimeMillis
          const historyFolder = yield* fs.realPath(ref.folder)
          const answer = yield* runConfined({
            request: {
              ...input.ask,
              file: path.join(historyFolder, path.basename(ref.file)),
            },
            historyFolder,
            deadline: input.deadline,
          })
          return {
            answer,
            progress: ref.progress,
            elapsedMs: (yield* Clock.currentTimeMillis) - started,
          }
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof HistoryUnavailable
              ? cause
              : new HistoryUnavailable({
                  message: "The history query could not be run.",
                  cause,
                }),
          ),
        ),
      )

    return HistoryQuery.of({ run })
  }),
)
