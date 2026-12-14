import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { BunHttpServer, BunRuntime } from "@effect/platform-bun"
import {
  Config,
  Context,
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
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import * as NetAddress from "effect/net/NetAddress"
import * as BunServices from "@outer/utils/bun-services"
import { SANDBOX_DOWNLOAD_HOSTS } from "#outer-product-scenario/sandbox-download-hosts"

const MARKER = "marketplace-update-check-newer-build"
const PLUGIN = "tailscale-for-agents"
const CHANGED_SKILL = `capabilities/plugins/${PLUGIN}/skills/${PLUGIN}/SKILL.md`
const UNITS = [
  "plugin-installs-from-the-marketplace-template",
  "plugin-updates-from-the-marketplace-template",
  "plugins-start-offline-template",
] as const

const RunResultSchema = Schema.Struct({
  status: Schema.Literals(["passed", "failed"]),
  completed: Schema.Array(Schema.String),
  failed: Schema.NullOr(
    Schema.Struct({
      scenarioId: Schema.String,
      checkpoint: Schema.String,
      message: Schema.String,
    }),
  ),
})
const HarnessSchema = Schema.Struct({
  environment: Schema.Struct({
    models: Schema.Array(Schema.String),
    modelOrigins: Schema.Array(Schema.String),
  }),
  bindings: Schema.Json,
})

const run = (input: {
  readonly label: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly capture?: boolean
}) =>
  Effect.gen(function* () {
    yield* Effect.log(
      `${input.label}: ${input.command} ${input.args.join(" ")}`,
    )
    const child = yield* spawnProjectedCommand(
      makeProjectedCommand(input.command, input.args, {
        environmentProjection: yield* makeHostProcessEnvironment({
          purpose: "artifact_builder",
          managedPlatform: process.env,
        }),
        cwd: input.cwd,
        stdout: input.capture === true ? "pipe" : "inherit",
        stderr: "inherit",
      }),
    )
    const [output, exitCode] = yield* Effect.all(
      [
        input.capture === true
          ? Stream.mkString(Stream.decodeText(child.stdout))
          : Effect.succeed(""),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    )
    if (exitCode !== 0)
      return yield* Effect.fail(
        new Error(`${input.label} exited with code ${exitCode}.`),
      )
    return output
  }).pipe(Effect.scoped)

const driver = (input: {
  readonly label: string
  readonly cwd: string
  readonly args: ReadonlyArray<string>
  readonly environment: Readonly<Record<string, string>>
  readonly allowNonZero?: boolean
}) =>
  Effect.gen(function* () {
    yield* Effect.log(
      `${input.label}: outer ${input.args.slice(0, 2).join(" ")}`,
    )
    const child = yield* spawnProjectedCommand(
      makeProjectedCommand(
        "bun",
        [
          "--conditions=development",
          "products/outer/src/entrypoint.ts",
          ...input.args,
        ],
        {
          environmentProjection: yield* makeHostProcessEnvironment({
            purpose: "outer_cli_acceptance",
            managedPlatform: process.env,
            launchDeclaration: input.environment,
          }),
          cwd: input.cwd,
          stdout: "pipe",
          stderr: "inherit",
        },
      ),
    )
    const [output, exitCode] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
      { concurrency: "unbounded" },
    )
    if (input.allowNonZero !== true && exitCode !== 0) {
      return yield* Effect.fail(
        new Error(`${input.label} exited with code ${exitCode}.`),
      )
    }
    return output
  }).pipe(Effect.scoped)

const serveFolder = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const realRoot = yield* fs.realPath(root)
    const scope = yield* Scope.make()
    yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void))
    const handler = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const pathname = yield* Effect.try(() =>
        decodeURIComponent(request.url.split("?", 1)[0] ?? "/"),
      )
      const file = path.resolve(realRoot, `.${pathname}`)
      if (!file.startsWith(`${realRoot}${path.sep}`))
        return HttpServerResponse.empty({ status: 404 })
      const realFile = yield* fs.realPath(file)
      if (!realFile.startsWith(`${realRoot}${path.sep}`))
        return HttpServerResponse.empty({ status: 404 })
      if ((yield* fs.stat(realFile)).type !== "File")
        return HttpServerResponse.empty({ status: 404 })
      return yield* HttpServerResponse.file(realFile, {
        headers: { "cache-control": "no-store" },
      })
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(HttpServerResponse.empty({ status: 404 })),
      ),
    )
    const context = yield* Layer.buildWithScope(
      HttpRouter.serve(HttpRouter.add("GET", "/*", handler), {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(
        Layer.provideMerge(
          BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 }),
        ),
      ),
      scope,
    )
    const address = Context.get(context, HttpServer.HttpServer).address
    if (!NetAddress.isInetAddress(address))
      return yield* Effect.fail(new Error("The feed server has no address."))
    return {
      marketplace: `http://127.0.0.1:${address.port}/plugins/marketplace.json`,
      stop: Scope.close(scope, Exit.void),
    }
  })

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repositoryRoot = path.resolve(import.meta.dirname, "../../..")
  const noBuild = process.argv.slice(2).includes("--no-build")
  const configuredRoot = yield* Config.option(
    Config.String("OUTER_MARKETPLACE_CHECK_ROOT"),
  )
  const checkRoot = Option.isSome(configuredRoot)
    ? path.resolve(configuredRoot.value)
    : yield* fs.makeTempDirectory({ prefix: "marketplace-update-check-" })
  const feedRoot = path.join(checkRoot, "feed")
  const newerRoot = path.join(checkRoot, "newer")
  const unitsRoot = path.join(checkRoot, "units")
  const evidenceRoot = path.join(checkRoot, "evidence")
  const environmentRoot = path.join(checkRoot, "environment")
  for (const folder of [feedRoot, newerRoot, environmentRoot])
    if (yield* fs.exists(folder))
      return yield* Effect.fail(
        new Error(`${folder} already exists; give the check an empty root.`),
      )
  yield* fs.makeDirectory(unitsRoot, { recursive: true })
  yield* fs.makeDirectory(evidenceRoot, { recursive: true })

  yield* run({
    label: "publish this checkout's plugins",
    command: "bun",
    args: [
      "run",
      "--cwd",
      "products/outer",
      "publish:plugins",
      "--",
      "--root",
      feedRoot,
      ...(noBuild ? ["--skip-prepare"] : []),
    ],
    cwd: repositoryRoot,
  })

  const releaseRoot =
    (yield* run({
      label: "runtime release",
      command: "bun",
      args: ["products/outer/scripts/host-runtime-release.mjs"],
      cwd: repositoryRoot,
      capture: true,
    }))
      .trim()
      .split("\n")
      .at(-1) ?? ""
  const archive = path.join(checkRoot, "newer.tar")
  yield* Effect.addFinalizer(() =>
    fs.remove(archive, { force: true }).pipe(Effect.ignore),
  )
  yield* Effect.addFinalizer(() =>
    fs.remove(newerRoot, { recursive: true, force: true }).pipe(Effect.ignore),
  )
  yield* run({
    label: "newer source",
    command: "git",
    args: ["archive", "--format=tar", `--output=${archive}`, "HEAD"],
    cwd: repositoryRoot,
  })
  yield* fs.makeDirectory(newerRoot)
  yield* run({
    label: "newer checkout",
    command: "tar",
    args: ["-xf", archive, "-C", newerRoot],
    cwd: repositoryRoot,
  })
  const skill = path.join(newerRoot, CHANGED_SKILL)
  yield* fs.writeFileString(
    skill,
    `${yield* fs.readFileString(skill)}\n${MARKER}\n`,
  )
  yield* run({
    label: "install the newer checkout",
    command: "bun",
    args: ["install"],
    cwd: newerRoot,
  })
  yield* run({
    label: "build the newer checkout",
    command: "bunx",
    args: [
      "--bun",
      "turbo",
      "run",
      "build",
      "--filter=@outer/product-outer...",
    ],
    cwd: newerRoot,
  })

  const feed = yield* serveFolder(feedRoot)
  const harness = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(HarnessSchema),
  )(
    yield* fs.readFileString(
      path.join(
        repositoryRoot,
        "capabilities/plugins/pi/scenarios/harness.json",
      ),
    ),
  )
  const outer = (
    label: string,
    args: ReadonlyArray<string>,
    handle?: string,
    allowNonZero?: boolean,
  ) =>
    driver({
      label,
      cwd: repositoryRoot,
      args,
      allowNonZero,
      environment:
        handle === undefined
          ? { OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT: releaseRoot }
          : {
              OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT: releaseRoot,
              OUTER_ENV_HANDLE: handle,
            },
    })
  const startFile = path.join(unitsRoot, "start.json")
  yield* fs.writeFileString(
    startFile,
    JSON.stringify({
      root: environmentRoot,
      output: path.join(evidenceRoot, "recording.jsonl"),
      models: harness.environment.models,
      modelOrigins: harness.environment.modelOrigins,
      onboarded: "pi",
      outsideHosts: SANDBOX_DOWNLOAD_HOSTS,
      marketplace: feed.marketplace,
    }),
  )
  const handle =
    (yield* outer("start the environment", [
      "env",
      "start",
      "--input",
      `@${startFile}`,
    ]))
      .trim()
      .split("\n")
      .at(-1) ?? ""
  const failed: Array<string> = []
  yield* Effect.gen(function* () {
    const space = (yield* outer(
      "the Space",
      ["api", "invoke", "spaces.list", "--select", "/data/spaces/0/id"],
      handle,
    ))
      .trim()
      .replace(/^"|"$/gu, "")
    for (const [index, unit] of UNITS.entries()) {
      if (index === 1)
        yield* run({
          label: "publish the newer build",
          command: "bun",
          args: [
            "run",
            "--cwd",
            "products/outer",
            "publish:plugins",
            "--",
            "--root",
            feedRoot,
          ],
          cwd: newerRoot,
        })
      if (index === 2) yield* feed.stop
      const template = yield* fs.readFileString(
        path.join(
          repositoryRoot,
          `products/outer/scenarios/plugin-marketplace/${unit}.json`,
        ),
      )
      const scenario = template
        .replaceAll("%{marker}", MARKER)
        .replaceAll("%{marketplace}", feed.marketplace)
      const document = path.join(unitsRoot, `${unit}.run.json`)
      yield* fs.writeFileString(
        document,
        `${JSON.stringify({
          report: path.join(evidenceRoot, `${unit}.report.json`),
          bindings: { space, harness: harness.bindings },
          scenarios: [JSON.parse(scenario)],
        })}\n`,
      )
      const output = yield* outer(
        unit,
        ["scenario", "run", "--input", `@${document}`],
        handle,
        true,
      )
      const result = output
        .trim()
        .split("\n")
        .flatMap((line) => {
          const decoded = Schema.decodeUnknownOption(
            Schema.fromJsonString(RunResultSchema),
          )(line)
          return decoded._tag === "Some" ? [decoded.value] : []
        })[0]
      yield* Effect.log(
        `${unit}: ${result?.status ?? "no result"}${result?.failed ? ` at ${result.failed.checkpoint}: ${result.failed.message}` : ""}`,
      )
      if (result?.status !== "passed") {
        failed.push(unit)
        break
      }
    }
  }).pipe(
    Effect.ensuring(
      outer(
        "stop the environment",
        [
          "env",
          "stop",
          "--input",
          JSON.stringify({
            report: path.join(evidenceRoot, "stop.report.json"),
          }),
        ],
        handle,
      ).pipe(Effect.ignore),
    ),
  )
  yield* Effect.log(`Evidence: ${evidenceRoot}`)
  if (failed.length > 0)
    return yield* Effect.fail(
      new Error(`${failed.join(" and ")} did not pass.`),
    )
  return yield* Effect.void
})

BunRuntime.runMain(main.pipe(Effect.scoped, Effect.provide(BunServices.layer)))
