import { createInterface } from "node:readline/promises"
import { spawnSync } from "@outer/process-environment/native"
import {
  type HostProcessPurpose,
  makeHostProcessEnvironment,
} from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { Effect, FileSystem, Path, Schema, Stream } from "effect"
import { LOCAL_RELEASE_FEED_URL } from "#outer-desktop-local-update-feed"
import { HOSTED_RELEASE_TARGETS } from "#outer-hosted-release-feed"

export const RUNTIME_PACKS_FOLDER = "runtime-packs"
export const FIRECRACKER_FEED_MANIFEST = "firecracker.json"
export const FIRECRACKER_PLUGIN_ID = "place-firecracker"
export const RUNTIME_PACK_PROVISIONS_FILE = "provisions.json"
const LOCAL_GATEWAY_TARGET_CONCURRENCY = 4

const PackageVersionSchema = Schema.fromJsonString(
  Schema.Struct({ version: Schema.String }),
)

export const packageVersion = (packageFile: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const { version } = yield* Schema.decodeUnknownEffect(PackageVersionSchema)(
      yield* fs.readFileString(packageFile),
    )
    return version
  })

export const localVersion = (repoRoot: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const version = yield* packageVersion(path.join(repoRoot, "package.json"))
    const stamp = new Date().toISOString().replace(/\D/gu, "").slice(0, 14)
    return `${version.replace(/-.*$/u, "")}-local.${stamp}`
  })

export type Captured = {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export const capture = (
  command: string,
  args: ReadonlyArray<string>,
  options: {
    readonly cwd: string
    readonly purpose: HostProcessPurpose
    readonly launchDeclaration?: Readonly<Record<string, string | undefined>>
    readonly input?: string
  },
) =>
  Effect.gen(function* () {
    const env = yield* makeHostProcessEnvironment({
      purpose: options.purpose,
      managedPlatform: process.env,
      launchDeclaration: options.launchDeclaration,
    })
    const result = spawnSync(command, args, {
      cwd: options.cwd,
      env,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      ...(options.input === undefined ? {} : { input: options.input }),
    })
    return {
      status: result.error ? null : result.status,
      stdout: result.stdout ?? "",
      stderr: result.error ? result.error.message : (result.stderr ?? ""),
    } satisfies Captured
  })

export const succeeded = (result: Captured) => result.status === 0

export const confirm = (summary: string) =>
  Effect.gen(function* () {
    yield* Effect.log(summary)
    const answer = yield* Effect.promise(async () => {
      const prompt = createInterface({
        input: process.stdin,
        output: process.stdout,
      })
      const reply = await prompt.question("Publish it? Type yes to continue: ")
      prompt.close()
      return reply.trim()
    })
    if (answer !== "yes")
      yield* Effect.fail(new Error("Publication was not confirmed."))
  })

export const run = (
  title: string,
  command: string,
  args: ReadonlyArray<string>,
  options: {
    readonly cwd: string
    readonly purpose: HostProcessPurpose
    readonly launchDeclaration?: Readonly<Record<string, string | undefined>>
  },
) =>
  Effect.gen(function* () {
    yield* Effect.log(title)
    const env = yield* makeHostProcessEnvironment({
      purpose: options.purpose,
      managedPlatform: process.env,
      launchDeclaration: options.launchDeclaration,
    })
    const result = spawnSync(command, args, {
      cwd: options.cwd,
      env,
      stdio: "inherit",
    })
    if (result.error) yield* Effect.fail(result.error)
    if (result.status !== 0)
      yield* Effect.fail(
        new Error(`${title} failed with exit code ${result.status}.`),
      )
  })

const writeLabelledLines = <E>(
  label: string,
  output: Stream.Stream<Uint8Array, E>,
  sink: NodeJS.WriteStream,
) =>
  output.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) =>
      Effect.sync(() => {
        sink.write(`[${label}] ${line}\n`)
      }),
    ),
  )

export const runAlongside = (
  title: string,
  command: string,
  args: ReadonlyArray<string>,
  options: {
    readonly cwd: string
    readonly purpose: HostProcessPurpose
    readonly launchDeclaration?: Readonly<Record<string, string | undefined>>
    readonly label?: string
  },
) =>
  Effect.gen(function* () {
    const label = options.label
    const startedAt = Date.now()
    yield* Effect.log(label === undefined ? title : `[${label}] ${title}`)
    const child = yield* spawnProjectedCommand(
      makeProjectedCommand(command, args, {
        environmentProjection: yield* makeHostProcessEnvironment({
          purpose: options.purpose,
          managedPlatform: process.env,
          launchDeclaration: options.launchDeclaration,
        }),
        cwd: options.cwd,
        stdin: label === undefined ? "inherit" : "ignore",
        stdout: label === undefined ? "inherit" : "pipe",
        stderr: label === undefined ? "inherit" : "pipe",
      }),
    )
    const exitCode =
      label === undefined
        ? yield* child.exitCode
        : (yield* Effect.all(
            [
              child.exitCode,
              writeLabelledLines(label, child.stdout, process.stdout),
              writeLabelledLines(label, child.stderr, process.stderr),
            ],
            { concurrency: "unbounded" },
          ))[0]
    if (Number(exitCode) !== 0)
      yield* Effect.fail(
        new Error(`${title} failed with exit code ${String(exitCode)}.`),
      )
    if (label !== undefined)
      yield* Effect.log(
        `[${label}] Done in ${Math.round((Date.now() - startedAt) / 1000)} s: ${title}`,
      )
  }).pipe(Effect.scoped)

export const buildWorkspacePackages = (repoRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.remove(path.join(repoRoot, "products", "web", "dist"), {
      recursive: true,
      force: true,
    })
    yield* run(
      "Building workspace packages and the web app",
      "bun",
      [
        "x",
        "--bun",
        "turbo",
        "run",
        "build",
        "--filter=@outer/distro^...",
        "--filter=@outer/web",
      ],
      { cwd: repoRoot, purpose: "artifact_builder" },
    )
  })

export const preparePlugins = (repoRoot: string) =>
  run(
    "Preparing plugins",
    "bun",
    ["run", "--cwd", "products/outer", "prepare:plugins"],
    { cwd: repoRoot, purpose: "artifact_builder" },
  )

export const buildWorkspace = (repoRoot: string) =>
  buildWorkspacePackages(repoRoot).pipe(
    Effect.andThen(preparePlugins(repoRoot)),
  )

export const buildHostedGateways = (input: {
  readonly repoRoot: string
  readonly version: string
  readonly workRoot: string
  readonly archiveDir: string
  readonly marketplaceCatalogUrl?: string
  readonly placeSigningKeySha256?: string
  readonly updates: {
    readonly channel: string
    readonly signingKey: string
    readonly releaseServer: string | undefined
  }
  readonly local?: boolean
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const local = input.local === true
    const buildTarget = (target: (typeof HOSTED_RELEASE_TARGETS)[number]) =>
      Effect.gen(function* () {
        const root = path.join(input.workRoot, target)
        const label = local ? target : undefined
        yield* runAlongside(
          `Building the hosted Gateway for ${target}`,
          "bun",
          [
            "products/outer/scripts/build-hosted-gateway.mjs",
            "--release-version",
            input.version,
            "--target",
            target,
            "--output-root",
            root,
            ...(input.marketplaceCatalogUrl === undefined
              ? []
              : ["--marketplace-catalog-url", input.marketplaceCatalogUrl]),
            "--hosted-update-channel",
            input.updates.channel,
            "--hosted-update-key",
            input.updates.signingKey,
            ...(input.updates.releaseServer === undefined
              ? []
              : ["--hosted-update-server", input.updates.releaseServer]),
            ...(input.placeSigningKeySha256 === undefined
              ? []
              : ["--place-signing-key-sha256", input.placeSigningKeySha256]),
            ...(local ? ["--single-compile"] : []),
          ],
          { cwd: input.repoRoot, purpose: "artifact_builder", label },
        )
        yield* runAlongside(
          `Archiving the hosted Gateway for ${target}`,
          "bun",
          [
            "scripts/build-hosted-gateway-targets.mjs",
            "--release-root",
            root,
            "--output-dir",
            input.archiveDir,
          ],
          { cwd: input.repoRoot, purpose: "artifact_builder", label },
        )
        return root
      })
    return yield* Effect.forEach(HOSTED_RELEASE_TARGETS, buildTarget, {
      concurrency: local ? "unbounded" : 1,
    })
  })

export const buildGatewayRelease = (input: {
  readonly repoRoot: string
  readonly targets: ReadonlyArray<string>
  readonly runtimeTargets?: ReadonlyArray<string>
  readonly hostedReleaseRoots?: ReadonlyArray<string>
  readonly version: string
  readonly outputRoot: string
  readonly placeSigningKeySha256: string
}) =>
  run(
    `Building the Gateway for ${input.targets.join(",")}`,
    "bun",
    [
      "run",
      "--cwd",
      "products/outer",
      "build:runtime-executable",
      "--targets",
      input.targets.join(","),
      ...(input.runtimeTargets === undefined
        ? []
        : ["--runtime-targets", input.runtimeTargets.join(",")]),
      ...(input.hostedReleaseRoots === undefined ||
      input.hostedReleaseRoots.length === 0
        ? []
        : ["--hosted-release-roots", input.hostedReleaseRoots.join(",")]),
      "--hosted-marketplace",
      "--marketplace-catalog-url",
      `${LOCAL_RELEASE_FEED_URL}plugins/marketplace.json`,
      "--place-signing-key-sha256",
      input.placeSigningKeySha256,
      "--skip-web-build",
      "--single-compile",
      "--target-concurrency",
      String(LOCAL_GATEWAY_TARGET_CONCURRENCY),
      "--release-version",
      input.version,
      "--output-root",
      input.outputRoot,
    ],
    { cwd: input.repoRoot, purpose: "artifact_builder" },
  )

export const firecrackerBrokerProtocol = (repoRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const protocol = /FIRECRACKER_BROKER_PROTOCOL =\s*"([^"]+)"/u.exec(
      yield* fs.readFileString(
        path.join(
          repoRoot,
          "capabilities/plugins/place-firecracker/src/privileged-broker-protocol.ts",
        ),
      ),
    )?.[1]
    if (protocol === undefined)
      return yield* Effect.fail(
        new Error("The Firecracker broker protocol could not be read."),
      )
    return protocol
  })
