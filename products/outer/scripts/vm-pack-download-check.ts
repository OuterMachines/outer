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
  Ref,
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

const UNIT = "vm-pack-download-survives-a-cut-template"
const CUT_FRACTION = 0.4
const REFUSED_AFTER_CUT = 2
const MEGABYTE = 1_000_000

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
const ProvisionsSchema = Schema.Struct({
  provisions: Schema.Array(
    Schema.Struct({
      packId: Schema.String,
      version: Schema.optional(Schema.String),
      revoked: Schema.optional(Schema.Boolean),
      managedTargets: Schema.Array(
        Schema.Struct({
          target: Schema.optional(
            Schema.Struct({
              platform: Schema.String,
              architecture: Schema.String,
            }),
          ),
          source: Schema.Struct({
            kind: Schema.optional(Schema.String),
            url: Schema.optional(Schema.String),
            bytes: Schema.optional(Schema.Number),
            objects: Schema.optional(
              Schema.Array(
                Schema.Struct({
                  url: Schema.String,
                  bytes: Schema.Int.check(Schema.isGreaterThan(0)),
                }),
              ),
            ),
          }),
        }),
      ),
    }),
  ),
})

type ServedArchive = {
  readonly at: string
  readonly range: string | null
  readonly status: number
  readonly from: number
  readonly cutAt: number | null
}

const flag = (name: string) => {
  const args = process.argv.slice(2)
  const index = args.indexOf(name)
  const value = index === -1 ? undefined : args[index + 1]
  return value === undefined || value.startsWith("--")
    ? Option.none()
    : Option.some(value)
}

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

const rangeStart = (range: string | undefined) => {
  const match = /^bytes=(\d+)-$/u.exec(range?.trim() ?? "")
  return match?.[1] === undefined ? 0 : Number(match[1])
}

const interruptedDownload = (
  files: ReadonlyArray<{ readonly url: string; readonly bytes: number }>,
) => {
  const total = files.reduce((sum, file) => sum + file.bytes, 0)
  const at = Math.min(
    total - 1,
    Math.floor((total * CUT_FRACTION) / MEGABYTE) * MEGABYTE + 100_000,
  )
  let previous = 0
  for (const file of files) {
    if (previous + file.bytes > at && file.bytes > 1) {
      const cutAt = Math.max(1, at - previous)
      return { url: file.url, cutAt, received: previous + cutAt, total }
    }
    previous += file.bytes
  }
  return undefined
}

const serveFeed = (root: string, cutPath: string, cutAt: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const realRoot = yield* fs.realPath(root)
    const scope = yield* Scope.make()
    yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void))
    const served = yield* Ref.make<ReadonlyArray<ServedArchive>>([])
    const archive = (file: string, range: string | undefined) =>
      Effect.gen(function* () {
        const size = Number((yield* fs.stat(file)).size)
        const from = rangeStart(range)
        if (!Number.isSafeInteger(from) || from < 0 || from >= size) {
          return HttpServerResponse.empty({
            status: 416,
            headers: {
              "cache-control": "no-store",
              "content-range": `bytes */${size}`,
            },
          })
        }
        const earlier = yield* Ref.modify(served, (list) => {
          const index = list.length
          const entry: ServedArchive =
            index === 0
              ? {
                  at: new Date().toISOString(),
                  range: range ?? null,
                  status: 200,
                  from: 0,
                  cutAt,
                }
              : index <= REFUSED_AFTER_CUT
                ? {
                    at: new Date().toISOString(),
                    range: range ?? null,
                    status: 503,
                    from,
                    cutAt: null,
                  }
                : {
                    at: new Date().toISOString(),
                    range: range ?? null,
                    status: from > 0 ? 206 : 200,
                    from,
                    cutAt: null,
                  }
          return [index, [...list, entry]] as const
        })
        if (earlier === 0) {
          return HttpServerResponse.stream(
            fs
              .stream(file, { bytesToRead: cutAt })
              .pipe(
                Stream.concat(
                  Stream.fromEffect(
                    Effect.sleep("2 seconds").pipe(
                      Effect.andThen(
                        Effect.fail(new Error("The feed cut the connection.")),
                      ),
                    ),
                  ),
                ),
              ),
            {
              status: 200,
              contentType: "application/gzip",
              contentLength: size,
              headers: { "cache-control": "no-store" },
            },
          )
        }
        if (earlier <= REFUSED_AFTER_CUT) {
          return HttpServerResponse.empty({ status: 503 })
        }
        return yield* HttpServerResponse.file(file, {
          offset: from,
          status: from > 0 ? 206 : 200,
          contentType: "application/gzip",
          headers:
            from > 0
              ? {
                  "cache-control": "no-store",
                  "content-range": `bytes ${from}-${size - 1}/${size}`,
                }
              : { "cache-control": "no-store" },
        })
      })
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
      if (pathname === cutPath)
        return yield* archive(realFile, request.headers["range"])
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
      served: Ref.get(served),
      stop: Scope.close(scope, Exit.void),
    }
  })

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repositoryRoot = path.resolve(import.meta.dirname, "../../..")
  const noBuild = process.argv.slice(2).includes("--no-build")
  const packs = flag("--packs")
  if (Option.isNone(packs))
    return yield* Effect.fail(
      new Error(
        "--packs names a release root that bun run release:local:plugins published, holding runtime-packs/provisions.json and the Apple Linux VM pack.",
      ),
    )
  const packsRoot = path.join(path.resolve(packs.value), "runtime-packs")
  const configuredRoot = yield* Config.option(
    Config.String("OUTER_VM_PACK_CHECK_ROOT"),
  )
  const checkRoot = Option.isSome(configuredRoot)
    ? path.resolve(configuredRoot.value)
    : yield* fs.makeTempDirectory({ prefix: "vm-pack-download-check-" })
  const feedRoot = path.join(checkRoot, "feed")
  const unitsRoot = path.join(checkRoot, "units")
  const evidenceRoot = path.join(checkRoot, "evidence")
  const environmentRoot = path.join(checkRoot, "environment")
  for (const folder of [feedRoot, environmentRoot])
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
  yield* run({
    label: "the VM runtime packs",
    command: "cp",
    args: ["-R", packsRoot, path.join(feedRoot, "runtime-packs")],
    cwd: repositoryRoot,
  })
  const provisions = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(ProvisionsSchema),
  )(
    yield* fs.readFileString(
      path.join(feedRoot, "runtime-packs/provisions.json"),
    ),
  )
  const sources = provisions.provisions
    .filter(
      (p) =>
        p.packId === "outer.apple-virtualization.linux" && p.revoked !== true,
    )
    .flatMap((p) => p.managedTargets)
    .filter(
      ({ target }) =>
        target === undefined ||
        (target.platform === "darwin" && target.architecture === "arm64"),
    )
    .map(({ source }) => source)
  const objects = sources.find(
    (source) => source.kind === "https-objects",
  )?.objects
  const archive = sources.find(
    (source) =>
      source.kind === "https-archive" ||
      (source.kind === undefined && source.url !== undefined),
  )
  const transfer = interruptedDownload(
    objects ??
      (archive?.bytes !== undefined && archive.url !== undefined
        ? [{ url: archive.url, bytes: archive.bytes }]
        : []),
  )
  if (transfer === undefined)
    return yield* Effect.fail(
      new Error("The packs hold no Apple Linux VM download with a size."),
    )
  const { cutAt, received, total } = transfer
  const dropped = `The connection dropped at ${Math.round(received / MEGABYTE)} MB of ${Math.round(total / MEGABYTE)} MB. Outer keeps trying and goes on from there when it is back.`

  const releaseRoot = Option.isSome(flag("--release-root"))
    ? path.resolve(Option.getOrThrow(flag("--release-root")))
    : ((yield* run({
        label: "runtime release",
        command: "bun",
        args: ["products/outer/scripts/host-runtime-release.mjs"],
        cwd: repositoryRoot,
        capture: true,
      }))
        .trim()
        .split("\n")
        .at(-1) ?? "")

  const normalizedRelative = path
    .normalize(transfer.url.replace(/^\/+/u, ""))
    .replaceAll("\\", "/")
    .replace(/^\.\//u, "")
  const feed = yield* serveFeed(
    feedRoot,
    `/runtime-packs/${normalizedRelative}`,
    cutAt,
  )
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
  const passed = yield* Effect.gen(function* () {
    const space = (yield* outer(
      "the Space",
      ["api", "invoke", "spaces.list", "--select", "/data/spaces/0/id"],
      handle,
    ))
      .trim()
      .replace(/^"|"$/gu, "")
    const template = yield* fs.readFileString(
      path.join(
        repositoryRoot,
        `products/outer/scenarios/vm-pack-download/${UNIT}.json`,
      ),
    )
    const document = path.join(unitsRoot, `${UNIT}.run.json`)
    yield* fs.writeFileString(
      document,
      `${JSON.stringify({
        report: path.join(evidenceRoot, `${UNIT}.report.json`),
        bindings: { space, harness: harness.bindings },
        scenarios: [JSON.parse(template.replaceAll("%{dropped}", dropped))],
      })}\n`,
    )
    const output = yield* outer(
      UNIT,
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
      `${UNIT}: ${result?.status ?? "no result"}${result?.failed ? ` at ${result.failed.checkpoint}: ${result.failed.message}` : ""}`,
    )
    const served = yield* feed.served
    yield* fs.writeFileString(
      path.join(evidenceRoot, "served-archive.json"),
      `${JSON.stringify(served, null, 2)}\n`,
    )
    const resumed = served.find(
      (entry) => entry.status === 206 && entry.from > 0 && entry.from <= cutAt,
    )
    yield* Effect.log(
      resumed === undefined
        ? "The feed never resumed the interrupted download."
        : `The feed served the rest of the file from byte ${resumed.from}, after cutting it at byte ${cutAt}.`,
    )
    return result?.status === "passed" && resumed !== undefined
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
      ).pipe(Effect.ignore, Effect.andThen(feed.stop.pipe(Effect.ignore))),
    ),
  )
  yield* Effect.log(`Evidence: ${evidenceRoot}`)
  if (!passed)
    return yield* Effect.fail(
      new Error(`${UNIT} did not pass, or the download started over.`),
    )
  return yield* Effect.void
})

BunRuntime.runMain(main.pipe(Effect.scoped, Effect.provide(BunServices.layer)))
