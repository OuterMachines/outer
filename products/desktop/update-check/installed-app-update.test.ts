import { createHash } from "node:crypto"
import { createServer } from "node:net"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { AppSettingsResultSchema } from "@outer/client/desktop-shell-contract"
import { describe, expect, it } from "@effect/vitest"
import {
  Config,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schedule,
  Schema,
  Stream,
} from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import * as BunServices from "@outer/utils/bun-services"

const INSTALLED_VERSION = "0.0.1"
const CANDIDATE_VERSION = "0.0.2"
const RUN_MARKER = "OUTER_DESKTOP_UPDATE_ACCEPTANCE_RUN"

const appSettings = (command: string) =>
  `window.outerDesktopShell.appSettings(${command})`
const READ_SETTINGS = appSettings(`{ kind: "read" }`)
const CHECK_FOR_UPDATES = appSettings(`{ kind: "check-for-updates" }`)
const INSTALL_UPDATE = appSettings(`{ kind: "install-update" }`)
const DevToolsTargetsSchema = Schema.Array(
  Schema.Struct({
    type: Schema.String,
    webSocketDebuggerUrl: Schema.String,
  }),
)
const DevToolsReplySchema = Schema.Struct({
  id: Schema.Number,
  result: Schema.optional(
    Schema.Struct({
      result: Schema.Struct({ value: Schema.optional(Schema.Unknown) }),
      exceptionDetails: Schema.optional(Schema.Unknown),
    }),
  ),
  error: Schema.optional(Schema.Unknown),
})

const ListeningAddressSchema = Schema.Struct({ port: Schema.Number })

const checkpoint = (name: string) =>
  Effect.log(`checkpoint_reached ${name}`).pipe(
    Effect.annotateLogs("scenario", "installed-app-update"),
  )

const within = <A, E, R>(
  name: string,
  duration: `${number} seconds` | `${number} minutes`,
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.retry(Schedule.spaced("500 millis")),
    Effect.timeoutOrElse({
      duration,
      orElse: () =>
        Effect.fail(
          new Error(
            `checkpoint_failed ${name}: not reached within ${duration}`,
          ),
        ),
    }),
  )

const freePort = Effect.callback<number, Error>((resume) => {
  const server = createServer()
  server.once("error", (cause) => resume(Effect.fail(cause)))
  server.listen(0, "127.0.0.1", () => {
    const address = Schema.decodeUnknownOption(ListeningAddressSchema)(
      server.address(),
    )
    server.close(() =>
      Option.isSome(address)
        ? resume(Effect.succeed(address.value.port))
        : resume(Effect.fail(new Error("No free loopback port was found."))),
    )
  })
})

const sha256File = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const hash = createHash("sha256")
    yield* fs
      .stream(file)
      .pipe(Stream.runForEach((chunk) => Effect.sync(() => hash.update(chunk))))
    return hash.digest("hex")
  })

const processesWithEnvironment = (entry: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const entries = yield* fs.readDirectory("/proc")
    const matches = yield* Effect.forEach(
      entries.filter((entry) => /^\d+$/u.test(entry)),
      (pid) =>
        fs.readFileString(`/proc/${pid}/environ`).pipe(
          Effect.map((environ) =>
            environ.split("\0").includes(entry)
              ? Option.some(Number(pid))
              : Option.none(),
          ),
          Effect.orElseSucceed(() => Option.none<number>()),
        ),
      { concurrency: 16 },
    )
    return matches.flatMap((match) => Option.toArray(match))
  })

const acceptanceProcesses = (run: string) =>
  processesWithEnvironment(`${RUN_MARKER}=${run}`)

const processExecutables = (pids: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const links = yield* Effect.forEach(pids, (pid) =>
      fs.readLink(`/proc/${pid}/exe`).pipe(Effect.option),
    )
    return links.flatMap((link) => Option.toArray(link))
  })

const signalProcesses = (pids: ReadonlyArray<number>, signal: NodeJS.Signals) =>
  Effect.forEach(
    pids,
    (pid) => Effect.try(() => process.kill(pid, signal)).pipe(Effect.ignore),
    { discard: true },
  )

const stopProcesses = <E, R>(
  find: Effect.Effect<ReadonlyArray<number>, E, R>,
) =>
  Effect.gen(function* () {
    yield* signalProcesses(yield* find, "SIGTERM")
    const stopped = yield* within(
      "processes stopped",
      "30 seconds",
      find.pipe(
        Effect.filterOrFail(
          (pids) => pids.length === 0,
          () => new Error("processes are still running"),
        ),
      ),
    ).pipe(Effect.option)
    if (Option.isNone(stopped)) yield* signalProcesses(yield* find, "SIGKILL")
  })

const stopAcceptanceProcesses = (run: string) =>
  stopProcesses(acceptanceProcesses(run))

const buildCandidate = (input: {
  readonly desktopRoot: string
  readonly gatewayReleaseRoot: string
  readonly workRoot: string
  readonly arch: string
  readonly version: string
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const outputDir = path.join(input.workRoot, `build-${input.version}`)
    const environment = yield* makeHostProcessEnvironment({
      purpose: "desktop_builder",
      managedPlatform: process.env,
      launchDeclaration: {
        OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT: input.gatewayReleaseRoot,
        OUTER_DESKTOP_LINUX_TARGETS: "AppImage",
        OUTER_DESKTOP_RELEASE_ROOT: path.join(
          input.workRoot,
          `release-${input.version}`,
        ),
      },
    })
    const build = yield* spawnProjectedCommand(
      makeProjectedCommand(
        "bun",
        [
          "./scripts/build-artifact.mjs",
          "--platform",
          "linux",
          "--arch",
          input.arch,
          "--version",
          input.version,
          "--output-dir",
          outputDir,
        ],
        {
          environmentProjection: environment,
          cwd: input.desktopRoot,
          stdout: "inherit",
          stderr: "inherit",
        },
      ),
    )
    expect(yield* build.exitCode).toBe(0)
    return outputDir
  })

const appImageIn = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const images = (yield* fs.readDirectory(directory)).filter((entry) =>
      entry.endsWith(".AppImage"),
    )
    expect(images).toHaveLength(1)
    return path.join(directory, images[0])
  })

const openRenderer = (debuggingPort: number) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const pageUrl = yield* within(
      "renderer page listed",
      "2 minutes",
      client.get(`http://127.0.0.1:${debuggingPort}/json/list`).pipe(
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(DevToolsTargetsSchema)),
        Effect.map((targets) =>
          targets.find((target) => target.type === "page"),
        ),
        Effect.flatMap((target) =>
          target
            ? Effect.succeed(target.webSocketDebuggerUrl)
            : Effect.fail(new Error("no page target yet")),
        ),
      ),
    )
    const socket = yield* Effect.acquireRelease(
      Effect.callback<WebSocket, Error>((resume) => {
        const opening = new WebSocket(pageUrl)
        opening.addEventListener(
          "open",
          () => resume(Effect.succeed(opening)),
          {
            once: true,
          },
        )
        opening.addEventListener(
          "error",
          () => resume(Effect.fail(new Error("renderer socket failed"))),
          { once: true },
        )
      }),
      (open) => Effect.sync(() => open.close()),
    )
    const nextId = yield* Ref.make(0)
    const evaluate = (expression: string) =>
      Effect.gen(function* () {
        const id = yield* Ref.updateAndGet(nextId, (value) => value + 1)
        return yield* Effect.callback<unknown, Error>((resume) => {
          const onMessage = (event: MessageEvent) => {
            const reply = Schema.decodeUnknownOption(DevToolsReplySchema)(
              JSON.parse(String(event.data)),
            )
            if (Option.isNone(reply) || reply.value.id !== id) return
            socket.removeEventListener("message", onMessage)
            const outcome = reply.value.result
            resume(
              outcome && outcome.exceptionDetails === undefined
                ? Effect.succeed(outcome.result.value)
                : Effect.fail(
                    new Error(
                      `renderer evaluation failed: ${JSON.stringify(reply.value)}`,
                    ),
                  ),
            )
          }
          const onClose = () =>
            resume(Effect.fail(new Error("renderer socket closed")))
          socket.addEventListener("message", onMessage)
          socket.addEventListener("close", onClose, { once: true })
          socket.send(
            JSON.stringify({
              id,
              method: "Runtime.evaluate",
              params: { expression, awaitPromise: true, returnByValue: true },
            }),
          )
          return Effect.sync(() => {
            socket.removeEventListener("message", onMessage)
            socket.removeEventListener("close", onClose)
          })
        }).pipe(
          Effect.timeoutOrElse({
            duration: "5 minutes",
            orElse: () =>
              Effect.fail(new Error(`renderer did not answer ${expression}`)),
          }),
        )
      })
    const runSettingsCommand = (command: string) =>
      evaluate(command).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(AppSettingsResultSchema)),
      )
    const readUpdates = runSettingsCommand(READ_SETTINGS).pipe(
      Effect.flatMap((result) =>
        result.kind === "success" && result.record.updates !== undefined
          ? Effect.succeed(result.record.updates)
          : Effect.fail(new Error("the desktop app reported no update state")),
      ),
    )
    yield* within("desktop bridge ready", "2 minutes", readUpdates)
    return { readUpdates, runSettingsCommand }
  })

const launchInstalledApp = (input: {
  readonly appImage: string
  readonly home: string
  readonly feedUrl: string
  readonly run: string
}) =>
  Effect.gen(function* () {
    const debuggingPort = yield* freePort
    const environment = yield* makeHostProcessEnvironment({
      purpose: "desktop_update_acceptance",
      managedPlatform: process.env,
      launchDeclaration: {
        HOME: input.home,
        OUTER_DESKTOP_UPDATE_URL: input.feedUrl,
        [RUN_MARKER]: input.run,
      },
    })
    const app = yield* spawnProjectedCommand(
      makeProjectedCommand(
        input.appImage,
        [`--remote-debugging-port=${debuggingPort}`],
        {
          environmentProjection: environment,
          stdout: "ignore",
          stderr: "ignore",
        },
      ),
    )
    const renderer = yield* openRenderer(debuggingPort)
    return { app, ...renderer }
  })

const startFeed = (input: {
  readonly repositoryRoot: string
  readonly feedRoot: string
  readonly manifest: string
}) =>
  Effect.gen(function* () {
    const port = yield* freePort
    const environment = yield* makeHostProcessEnvironment({
      purpose: "desktop_update_acceptance",
      managedPlatform: process.env,
      launchDeclaration: {
        OUTER_DESKTOP_MOCK_UPDATE_SERVER_ROOT: input.feedRoot,
        OUTER_DESKTOP_MOCK_UPDATE_SERVER_PORT: String(port),
      },
    })
    yield* spawnProjectedCommand(
      makeProjectedCommand("bun", ["run", "start:mock-update-server"], {
        environmentProjection: environment,
        cwd: input.repositoryRoot,
        stdout: "inherit",
        stderr: "inherit",
      }),
    )
    const url = `http://127.0.0.1:${port}/`
    const client = yield* HttpClient.HttpClient
    yield* within(
      "update feed serves its manifest",
      "1 minutes",
      client.get(`${url}${input.manifest}`).pipe(
        Effect.filterOrFail(
          (response) => response.status === 200,
          () => new Error("update feed is not serving its manifest"),
        ),
      ),
    )
    return url
  })

describe("desktop update", () => {
  it.live(
    "an installed app finds, downloads and installs a newer build from the local feed, then comes back up as that build",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        if (process.platform !== "linux")
          yield* Effect.fail(
            new Error(
              "The desktop update check runs only on Linux, where an unsigned AppImage can install its update.",
            ),
          )
        const gatewayReleaseRoot = yield* Config.String(
          "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
        )
        const configuredRoot = yield* Config.option(
          Config.String("OUTER_DESKTOP_UPDATE_CHECK_ROOT"),
        )
        const workRoot = Option.isSome(configuredRoot)
          ? configuredRoot.value
          : yield* fs.makeTempDirectoryScoped({
              prefix: "outer-update-check-",
            })
        yield* fs.makeDirectory(workRoot, { recursive: true })
        const desktopRoot = path.resolve(import.meta.dirname, "..")
        const repositoryRoot = path.resolve(desktopRoot, "../..")
        const arch = process.arch
        const manifest =
          arch === "x64" ? "latest-linux.yml" : `latest-linux-${arch}.yml`
        const run = `${process.pid}-${Date.now()}`
        const home = path.join(workRoot, "home")
        yield* Effect.addFinalizer(() =>
          stopAcceptanceProcesses(run).pipe(
            Effect.andThen(
              stopProcesses(processesWithEnvironment(`HOME=${home}`)),
            ),
            Effect.ignore,
          ),
        )
        yield* Effect.log("scenario_started installed-app-update")

        const installedBuild = yield* buildCandidate({
          desktopRoot,
          gatewayReleaseRoot,
          workRoot,
          arch,
          version: INSTALLED_VERSION,
        })
        const feedRoot = yield* buildCandidate({
          desktopRoot,
          gatewayReleaseRoot,
          workRoot,
          arch,
          version: CANDIDATE_VERSION,
        })
        expect(yield* fs.exists(path.join(feedRoot, manifest))).toBe(true)
        const candidateSha256 = yield* sha256File(yield* appImageIn(feedRoot))
        yield* checkpoint("candidates_built")

        const applications = path.join(workRoot, "Applications")
        const installedApp = path.join(applications, "Outer.AppImage")
        yield* fs.makeDirectory(applications, { recursive: true })
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.copyFile(yield* appImageIn(installedBuild), installedApp)
        yield* fs.chmod(installedApp, 0o755)
        expect(yield* sha256File(installedApp)).not.toBe(candidateSha256)
        yield* checkpoint("old_build_installed")

        const feedUrl = yield* startFeed({ repositoryRoot, feedRoot, manifest })
        yield* checkpoint("feed_serving")

        const installed = yield* launchInstalledApp({
          appImage: installedApp,
          home,
          feedUrl,
          run,
        })
        expect((yield* installed.readUpdates).currentVersion).toBe(
          INSTALLED_VERSION,
        )
        yield* checkpoint("old_build_running")

        const check = yield* installed.runSettingsCommand(CHECK_FOR_UPDATES)
        expect(check.kind).toBe("success")
        const found = yield* within(
          "update found",
          "2 minutes",
          installed.readUpdates.pipe(
            Effect.filterOrFail(
              (updates) => updates.availableVersion === CANDIDATE_VERSION,
              () => new Error("the newer build is not reported yet"),
            ),
          ),
        )
        expect(found.currentVersion).toBe(INSTALLED_VERSION)
        expect(["available", "downloading", "downloaded"]).toContain(
          found.status,
        )
        yield* checkpoint("update_found")

        if (found.status === "available") {
          const download = yield* installed.runSettingsCommand(INSTALL_UPDATE)
          expect(download.kind).toBe("success")
        }
        const downloaded = yield* within(
          "update downloaded",
          "5 minutes",
          installed.readUpdates.pipe(
            Effect.filterOrFail(
              (updates) => updates.status === "downloaded",
              () => new Error("the newer build is not downloaded yet"),
            ),
          ),
        )
        expect(downloaded.availableVersion).toBe(CANDIDATE_VERSION)
        yield* checkpoint("update_downloaded")

        const runningBeforeInstall = yield* acceptanceProcesses(run)
        const oldExecutables = yield* processExecutables(runningBeforeInstall)
        expect(oldExecutables.length).toBeGreaterThan(0)
        const install = yield* installed
          .runSettingsCommand(INSTALL_UPDATE)
          .pipe(Effect.option)
        if (Option.isSome(install)) expect(install.value.kind).toBe("success")
        yield* installed.app.exitCode.pipe(
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () =>
              Effect.fail(
                new Error(
                  "checkpoint_failed old_build_exited: the old build kept running after install",
                ),
              ),
          }),
        )
        yield* checkpoint("old_build_exited")

        expect(yield* sha256File(installedApp)).toBe(candidateSha256)
        yield* checkpoint("installed_file_replaced")

        const relaunched = yield* within(
          "app relaunched itself",
          "2 minutes",
          acceptanceProcesses(run).pipe(
            Effect.flatMap((pids) =>
              Effect.filter(
                pids.filter((pid) => !runningBeforeInstall.includes(pid)),
                (pid) =>
                  processExecutables([pid]).pipe(
                    Effect.map(
                      (executables) =>
                        executables.length === 1 &&
                        !oldExecutables.includes(executables[0]),
                    ),
                  ),
              ),
            ),
            Effect.filterOrFail(
              (pids) => pids.length > 0,
              () => new Error("no relaunched app process yet"),
            ),
          ),
        )
        yield* Effect.sleep("5 seconds")
        const stillRunning = yield* acceptanceProcesses(run)
        expect(relaunched.some((pid) => stillRunning.includes(pid))).toBe(true)
        yield* checkpoint("app_relaunched")

        yield* stopAcceptanceProcesses(run)
        const updated = yield* launchInstalledApp({
          appImage: installedApp,
          home,
          feedUrl,
          run,
        })
        expect((yield* updated.readUpdates).currentVersion).toBe(
          CANDIDATE_VERSION,
        )
        const recheck = yield* updated.runSettingsCommand(CHECK_FOR_UPDATES)
        expect(recheck.kind).toBe("success")
        const upToDate = yield* within(
          "no newer build",
          "2 minutes",
          updated.readUpdates.pipe(
            Effect.filterOrFail(
              (updates) => updates.status === "up-to-date",
              () => new Error("the recheck has not settled yet"),
            ),
          ),
        )
        expect(upToDate.currentVersion).toBe(CANDIDATE_VERSION)
        expect(upToDate.availableVersion).toBeUndefined()
        yield* checkpoint("new_build_running")
        yield* Effect.log("scenario_completed installed-app-update")
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.merge(BunServices.layer, FetchHttpClient.layer)),
      ),
  )
})
