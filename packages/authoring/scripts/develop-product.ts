import {
  gatewayTraceSettings,
  makeHostProcessEnvironment,
  projectHostProcessEnvironment,
} from "@outer/process-environment/host"
import { BunRuntime } from "@effect/platform-bun"
import { Deferred, Effect, FileSystem, Path, Queue, Schema } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { locateDevelopmentPlugin } from "#outer-authoring-scripts/development-plugins"
import { makeStartupProgressReporter } from "#outer-authoring-scripts/startup-progress-reporter"
import { watchProductPreparationInputs } from "#outer-authoring-scripts/product-development-watch"
import {
  makeDevelopmentGatewayControl,
  waitForDevelopmentGatewayIdle,
} from "#outer-authoring-scripts/development-gateway-activation"
import * as Crypto from "@outer/utils/crypto"
import * as NodeCrypto from "@outer/utils/node-crypto"
import * as BunServices from "@outer/utils/bun-services"

const program = Effect.scoped(
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const crypto = yield* Crypto.Crypto
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const [
      distributionArgument,
      workspaceArgument,
      runtimeArgument,
      gatewayArgument,
      executableArgument,
      purposeArgument,
    ] = process.argv.slice(2)
    if (!distributionArgument || !workspaceArgument || !runtimeArgument)
      return yield* Effect.fail(
        new Error(
          "Usage: develop-product.ts <distribution> <workspace> <runtime-entry> [gateway-entry] [gateway-executable] [desktop|web]",
        ),
      )
    const workspaceRoot = path.resolve(workspaceArgument)
    const distributionPath = path.resolve(workspaceRoot, distributionArgument)
    const runtimeEntry = path.resolve(workspaceRoot, runtimeArgument)
    const shutdownToken = yield* crypto.randomUUIDv4
    const purpose =
      purposeArgument === "desktop"
        ? "desktop_development"
        : "client_acceptance"
    const declared =
      purpose === "desktop_development"
        ? [
            "OUTER_CLI_STATE_DIR",
            "OUTER_DESKTOP_STATE_ROOT",
            "OUTER_GATEWAY_HOST",
            "OUTER_GATEWAY_HOST_LIFETIME",
            "OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET",
            "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
            "OUTER_GATEWAY_PORT",
            "OUTER_LOG_DIR",
            "OUTER_RUNTIME_ROOT",
            "OUTER_COMPUTER_LOCAL_BRIDGE_SOCKET",
            "OUTER_DESKTOP_STARTUP_PROGRESS_SOCKET",
            "OUTER_DESKTOP_STARTUP_RUN_ID",
            "OUTER_RUNTIME_SOURCE_ENTRYPOINT",
            "OUTER_DESKTOP_DEV_APP_BUNDLE_PATH",
            "ELECTRON_EXEC_PATH",
          ]
        : [
            "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
            "OUTER_RUNTIME_ROOT",
            "OUTER_GATEWAY_SQLITE_PATH",
            "OUTER_SHARED_DATA_DIR",
            "OUTER_SHARED_STORE_DIR",
            "OUTER_SHARED_WORKSPACES_DIR",
            "OUTER_SECRET_STORE_BACKEND",
            "OUTER_GATEWAY_CORS_ORIGINS",
            "OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET",
            "OUTER_PROCESS_NAME",
            "OUTER_WEB_DEV_GATEWAY_HOST",
            "OUTER_WEB_DEV_GATEWAY_PORT",
            "OUTER_WEB_DEV_PROXY",
            "OUTER_WEB_SHELL_MODE",
          ]
    const environment = {
      ...(yield* makeHostProcessEnvironment({
        purpose,
        managedPlatform: process.env,
        launchDeclaration: Object.fromEntries(
          declared.map((name) => [name, process.env[name]]),
        ),
      }).pipe(Effect.flatMap(projectHostProcessEnvironment))),
      OUTER_GATEWAY_SHUTDOWN_TOKEN: shutdownToken,
      OUTER_PRODUCT_DISTRIBUTION_FILE: distributionPath,
      OUTER_PRODUCT_DISTRIBUTION_ROOT: workspaceRoot,
      OUTER_GATEWAY_PARENT_PID: String(process.pid),
    }
    const reportStartup = makeStartupProgressReporter({
      socketPath: process.env.OUTER_DESKTOP_STARTUP_PROGRESS_SOCKET,
      runId: process.env.OUTER_DESKTOP_STARTUP_RUN_ID,
    })
    const command = (
      executable: string,
      args: ReadonlyArray<string>,
      env: Record<string, string | undefined> = environment,
    ) =>
      ChildProcess.make(executable, [...args], {
        cwd: workspaceRoot,
        env,
        extendEnv: false,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      })
    const run = (
      executable: string,
      args: ReadonlyArray<string>,
      env: Record<string, string | undefined> = environment,
    ) =>
      spawner
        .exitCode(command(executable, args, env))
        .pipe(
          Effect.flatMap((code) =>
            code === 0
              ? Effect.void
              : Effect.fail(
                  new Error(`${path.basename(executable)} exited ${code}.`),
                ),
          ),
        )
    const watchFile = path.join(
      workspaceRoot,
      ".cache/outer/development-plugin-watches",
      String(process.pid),
    )
    yield* fs.remove(watchFile, { recursive: true, force: true })
    const changes = yield* watchProductPreparationInputs(
      workspaceRoot,
      watchFile,
    )
    const selectedSources = new Set<string>()
    const readCatalog = () =>
      Effect.gen(function* () {
        const documentSource = yield* fs.readFileString(distributionPath)
        const document = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.Struct({ marketplaceCatalog: Schema.NullOr(Schema.String) }),
          ),
        )(documentSource)
        if (document.marketplaceCatalog === null) return documentSource
        const catalogSource = yield* fs.readFileString(
          path.resolve(workspaceRoot, document.marketplaceCatalog),
        )
        const catalog = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.Struct({
              bundles: Schema.Array(Schema.Struct({ path: Schema.String })),
            }),
          ),
        )(catalogSource)
        const prepared = yield* Effect.forEach(
          catalog.bundles,
          (entry) =>
            locateDevelopmentPlugin(
              path.resolve(workspaceRoot, entry.path),
            ).pipe(
              Effect.flatMap((artifactRoot) =>
                artifactRoot === undefined
                  ? Effect.succeed("")
                  : fs.readFileString(
                      path.join(artifactRoot, "integrity.json"),
                    ),
              ),
              Effect.orElseSucceed(() => ""),
            ),
          { concurrency: 8 },
        )
        return JSON.stringify([documentSource, catalogSource, ...prepared])
      })
    let gatewayEnvironment = environment
    const host =
      process.env.OUTER_GATEWAY_HOST ??
      process.env.OUTER_WEB_DEV_GATEWAY_HOST ??
      "127.0.0.1"
    const port =
      process.env.OUTER_GATEWAY_PORT ??
      process.env.OUTER_WEB_DEV_GATEWAY_PORT ??
      "4040"
    const gatewayControl = makeDevelopmentGatewayControl({
      baseUrl: `http://${host}:${port}`,
      shutdownToken,
    })
    while (true) {
      gatewayEnvironment = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* reportStartup({ phase: "starting_gateway" })
          const currentSource = yield* readCatalog()
          const gateway = yield* spawner.spawn(
            command(
              executableArgument || "bun",
              gatewayArgument
                ? [path.resolve(workspaceRoot, gatewayArgument)]
                : ["--conditions=development", runtimeEntry, "run-gateway"],
              { ...gatewayEnvironment, ...gatewayTraceSettings(process.env) },
            ),
          )
          const restartApproved = yield* Deferred.make<void>()
          const update = Effect.gen(function* () {
            while (true) {
              const changed = yield* Queue.take(changes)
              const result = yield* Effect.gen(function* () {
                if (yield* fs.exists(watchFile)) {
                  const files = yield* fs.readDirectory(watchFile)
                  for (const file of files.filter((file) =>
                    file.endsWith(".json"),
                  )) {
                    const root = yield* fs
                      .readFileString(path.join(watchFile, file))
                      .pipe(
                        Effect.flatMap(
                          Schema.decodeUnknownEffect(
                            Schema.fromJsonString(Schema.String),
                          ),
                        ),
                      )
                    selectedSources.add(root)
                  }
                }
                if (
                  selectedSources.size > 0 &&
                  changed.some(
                    (file) =>
                      !file.startsWith(`${watchFile}/`) &&
                      !file.endsWith("/marketplace.json") &&
                      file !== distributionPath,
                  )
                ) {
                  yield* Effect.forEach(
                    [...selectedSources],
                    (root) =>
                      run("bun", [
                        "--conditions=development",
                        path.join(
                          workspaceRoot,
                          "packages/authoring/scripts/prepare-development-plugin.ts",
                        ),
                        root,
                      ]),
                    { concurrency: 2, discard: true },
                  )
                }
                const source = yield* readCatalog()
                if (source === currentSource) return undefined
                return { source, environment }
              }).pipe(Effect.result)
              if (result._tag === "Failure") {
                yield* Effect.logError(
                  "Plugin preparation failed; the current Gateway remains active.",
                  result.failure,
                )
                continue
              }
              if (!result.success) continue
              yield* Effect.logInfo(
                "Plugin update prepared; waiting for active Tasks before restarting the development Gateway.",
              )
              yield* waitForDevelopmentGatewayIdle(gatewayControl)
              yield* Deferred.succeed(restartApproved, undefined)
              yield* gateway.exitCode
              return result.success.environment
            }
          })
          return yield* Effect.raceFirst(
            update,
            gateway.exitCode.pipe(
              Effect.flatMap((code) =>
                Effect.race(
                  Deferred.await(restartApproved).pipe(Effect.as(true)),
                  Effect.sleep("1 second").pipe(Effect.as(false)),
                ).pipe(
                  Effect.flatMap((approved) =>
                    approved
                      ? Effect.never
                      : Effect.fail(
                          new Error(`Development Gateway exited ${code}.`),
                        ),
                  ),
                ),
              ),
            ),
          )
        }),
      )
      yield* Effect.logInfo(
        "Starting the development Gateway with the prepared plugin update.",
      )
    }
  }),
)

BunRuntime.runMain(
  program.pipe(
    Effect.provide(BunServices.layer),
    Effect.provide(NodeCrypto.layer),
  ),
)
