import { BunRuntime } from "@effect/platform-bun"
import * as BunServices from "@outer/utils/bun-services"
import { semver } from "bun"
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { pipeline } from "node:stream/promises"
import {
  Clock,
  Config,
  Console,
  Effect,
  Exit,
  Option,
  Schema,
  Stream,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { ChildProcess } from "effect/process"

const PACK_ID = "outer.apple-virtualization.linux"
const PLUGIN_FOLDER = "capabilities/plugins/place-apple-virtualization"
const PROVISIONS_FOLDER = [
  "Library",
  "Application Support",
  "Outer",
  "runtime-packs",
  "provisions",
]
const SCRATCH_ROOT = "/private/tmp"
const DEFAULT_PACKS = "/private/tmp/outer-apple-vm-packs"
const LOCAL_RELEASES_FOLDER = "outer-local-releases"
const HOST_TARGET = "bun-darwin-arm64"
const RUNTIME_TARGETS = "bun-darwin-arm64,bun-linux-arm64"
const LOG_TAIL_LINES = 40
const USAGE =
  "Usage: apple-vm-rig --output <empty folder in /private/tmp> [--checkout <Outer checkout>] [--feed <local release feed>] [--packs <folder in /private/tmp>] [--no-build]"
const VALUE_OPTIONS = ["--output", "--checkout", "--feed", "--packs"]
const FLAG_OPTIONS = ["--no-build"]
const OUTPUT_ENTRIES = [
  "logs",
  "home",
  "home-from",
  "install-report.json",
  "release.distribution.json",
  "release",
  "release.prepared-product-plugins",
  "release.prepared-product-plugins.json",
]
const RANGE_PROGRAM = `import { APPLE_VIRTUALIZATION_RUNTIME_PACK_VERSION_RANGE as range } from "@outer/plugin-place-apple-virtualization/shared/runtime-pack"; process.stdout.write(range)`

class AppleVmRigError extends Schema.TaggedError<AppleVmRigError>()(
  "AppleVmRigError",
  { message: Schema.String },
) {}

const refuse = (message: string) => new AppleVmRigError({ message })

const Sha256DigestSchema = Schema.String.check(
  Schema.isPattern(/^(?:sha256:)?[a-f0-9]{64}$/u),
)

const PackFileSchema = Schema.Struct({
  path: Schema.String,
  sha256: Sha256DigestSchema,
  bytes: Schema.Number,
  executable: Schema.Boolean,
})
const FeedProvisionsSchema = Schema.Struct({
  provisions: Schema.Array(Schema.Unknown),
})
const LinuxProvisionSchema = Schema.Struct({
  packId: Schema.Literal(PACK_ID),
  version: Schema.String,
  revoked: Schema.optional(Schema.Boolean),
  managedTargets: Schema.Array(Schema.Unknown),
})
const ArchiveTargetSchema = Schema.Struct({
  source: Schema.Struct({
    kind: Schema.Literal("https-archive"),
    url: Schema.String,
    sha256: Sha256DigestSchema,
    bytes: Schema.Number,
  }),
  target: Schema.Struct({
    platform: Schema.Literal("darwin"),
    architecture: Schema.Literal("arm64"),
  }),
  files: Schema.Array(PackFileSchema),
})
const PackReleaseSchema = Schema.Struct({
  version: Schema.String,
  templateSealFingerprint: Schema.String,
})
const DistributionSchema = Schema.Record(Schema.String, Schema.Json)

type PackFile = typeof PackFileSchema.Type

type FeedPack = {
  readonly version: string
  readonly archive: string
  readonly archiveBytes: number
  readonly archiveSha256: string
  readonly files: ReadonlyArray<PackFile>
}

type ClaimedOutput = {
  readonly root: string
  readonly created: ReadonlyArray<string>
}

function parseArguments(argv: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const values = new Map<string, string>()
    const flags = new Set<string>()
    const args = argv[0] === "--" ? argv.slice(1) : argv
    for (let index = 0; index < args.length; index += 1) {
      const name = args[index] ?? ""
      if (FLAG_OPTIONS.includes(name)) {
        flags.add(name)
        continue
      }
      const value = args[index + 1]
      if (
        !VALUE_OPTIONS.includes(name) ||
        value === undefined ||
        value.startsWith("--") ||
        values.has(name)
      )
        return yield* refuse(USAGE)
      values.set(name, value)
      index += 1
    }
    const output = values.get("--output")
    if (output === undefined) return yield* refuse(USAGE)
    return {
      output,
      checkout: values.get("--checkout"),
      feed: values.get("--feed"),
      packs: values.get("--packs") ?? DEFAULT_PACKS,
      build: !flags.has("--no-build"),
    }
  })
}

function scratchLocation(label: string, target: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const missing: Array<string> = []
    let existing = path.resolve(target)
    while (!(yield* fs.exists(existing))) {
      missing.unshift(path.basename(existing))
      existing = path.dirname(existing)
    }
    const base = yield* fs.realPath(existing)
    const real = path.join(base, ...missing)
    if (!real.startsWith(`${SCRATCH_ROOT}/`))
      return yield* refuse(
        `${label} ${target} is not inside ${SCRATCH_ROOT} (it resolves to ${real}); name a folder inside ${SCRATCH_ROOT}.`,
      )
    return {
      real,
      missing: missing.map((_, index) =>
        path.join(base, ...missing.slice(0, missing.length - index)),
      ),
    }
  })
}

function claimOutput(target: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const location = yield* scratchLocation("The output folder", target)
    if (location.missing.length === 0) {
      const info = yield* fs.stat(location.real)
      if (info.type !== "Directory")
        return yield* refuse(
          `The output folder ${location.real} is not a folder.`,
        )
      const entries = yield* fs.readDirectory(location.real)
      if (entries.length > 0)
        return yield* refuse(
          `The output folder ${location.real} is not empty (it holds ${entries.slice(0, 5).join(", ")}${entries.length > 5 ? ", …" : ""}); name an empty or new folder.`,
        )
    } else yield* fs.makeDirectory(location.real, { recursive: true })
    const claimed: ClaimedOutput = {
      root: location.real,
      created: location.missing,
    }
    return claimed
  })
}

function removeMade(output: ClaimedOutput) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    for (const entry of OUTPUT_ENTRIES)
      yield* fs
        .remove(path.join(output.root, entry), { recursive: true, force: true })
        .pipe(Effect.ignore)
    for (const folder of output.created) {
      const entries = yield* fs
        .readDirectory(folder)
        .pipe(Effect.orElseSucceed(() => ["unreadable"]))
      if (entries.length === 0)
        yield* fs.remove(folder, { recursive: true }).pipe(Effect.ignore)
    }
  })
}

function outerCheckout(target: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const checkout = yield* fs.realPath(path.resolve(target))
    for (const required of [
      "products/outer/scripts/build-runtime-executable.mjs",
      "products/outer/distribution.json",
      `${PLUGIN_FOLDER}/package.json`,
    ])
      if (!(yield* fs.exists(path.join(checkout, required))))
        return yield* refuse(
          `${checkout} is not an Outer checkout this rig can build: it has no ${required}.`,
        )
    return checkout
  })
}

const localReleaseFeed = Effect.gen(function* () {
  const path = yield* Path
  const configured = yield* Config.String("OUTER_LOCAL_RELEASE_ROOT").pipe(
    Config.option,
  )
  if (Option.isSome(configured) && configured.value.trim() !== "")
    return path.resolve(configured.value.trim())
  const dataHome = yield* Config.String("XDG_DATA_HOME").pipe(Config.option)
  if (Option.isSome(dataHome) && path.isAbsolute(dataHome.value.trim()))
    return path.join(dataHome.value.trim(), LOCAL_RELEASES_FOLDER)
  const home = yield* Config.String("HOME")
  return path.join(home, ".local", "share", LOCAL_RELEASES_FOLDER)
})

function logged(input: {
  readonly name: string
  readonly log: string
  readonly cwd: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly environment?: Readonly<Record<string, string>>
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem
      const child = yield* ChildProcess.make(input.command, [...input.args], {
        cwd: input.cwd,
        env: input.environment,
        extendEnv: true,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      })
      const [, exitCode] = yield* Effect.all(
        [Stream.run(child.all, fs.sink(input.log)), child.exitCode],
        { concurrency: "unbounded" },
      )
      if (exitCode !== 0) {
        const text = yield* fs
          .readFileString(input.log)
          .pipe(Effect.orElseSucceed(() => ""))
        yield* refuse(
          `${input.name} failed with exit code ${exitCode}: ${input.command} ${input.args.join(" ")} in ${input.cwd}. The last lines of ${input.log}:\n${text.trimEnd().split("\n").slice(-LOG_TAIL_LINES).join("\n")}`,
        )
      }
    }),
  ).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(
        refuse(
          `${input.name} could not run ${input.command}: ${error.message}`,
        ),
      ),
    ),
  )
}

function timed<A, E, R>(label: string, effect: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const result = yield* effect
    const seconds = ((yield* Clock.currentTimeMillis) - startedAt) / 1000
    yield* Console.log(`${label} in ${seconds.toFixed(1)} s`)
    return result
  })
}

function packRange(checkout: string) {
  return Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path
      const child = yield* ChildProcess.make(
        "bun",
        ["--conditions=development", "-e", RANGE_PROGRAM],
        {
          cwd: path.join(checkout, "products/outer"),
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        },
      )
      const [range, errors, exitCode] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(child.stdout)),
          Stream.mkString(Stream.decodeText(child.stderr)),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      )
      if (exitCode !== 0 || range.trim() === "")
        return yield* refuse(
          `Could not read which ${PACK_ID} versions ${checkout}'s place-apple-virtualization plugin takes: ${errors.trim() || `exit code ${exitCode}`}`,
        )
      return range.trim()
    }),
  ).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(refuse(`Could not run bun: ${error.message}`)),
    ),
  )
}

function feedPack(input: {
  readonly feed: string
  readonly range: string
  readonly checkout: string
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const packsRoot = path.join(input.feed, "runtime-packs")
    const provisionsFile = path.join(packsRoot, "provisions.json")
    if (!(yield* fs.exists(provisionsFile)))
      return yield* refuse(
        `The local release feed ${input.feed} has no runtime-packs/provisions.json. Publish the VM packs to it with bun run release:local:plugins, or name another feed with --feed.`,
      )
    const feed = yield* fs.readFileString(provisionsFile).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.fromJsonString(FeedProvisionsSchema)),
      ),
      Effect.mapError((error) =>
        refuse(`${provisionsFile} could not be read: ${error.message}`),
      ),
    )
    const published = feed.provisions.flatMap((entry) =>
      Option.toArray(Schema.decodeUnknownOption(LinuxProvisionSchema)(entry)),
    )
    const candidates = published
      .filter(
        (provision) =>
          provision.revoked !== true &&
          semver.satisfies(provision.version, input.range),
      )
      .flatMap((provision) =>
        provision.managedTargets
          .flatMap((target) =>
            Option.toArray(
              Schema.decodeUnknownOption(ArchiveTargetSchema)(target),
            ),
          )
          .map((target) => ({ version: provision.version, target })),
      )
      .toSorted((left, right) => semver.order(right.version, left.version))
    const chosen = candidates[0]
    if (chosen === undefined) {
      const held = [
        ...new Set(published.map((provision) => provision.version)),
      ].join(", ")
      return yield* refuse(
        `The local release feed ${input.feed} holds no ${PACK_ID} pack for an Apple silicon Mac in ${input.range}, the range ${input.checkout}'s place-apple-virtualization plugin takes (it holds ${held === "" ? "none" : held}). Build one with bun run release:local:plugins in a checkout whose plugin takes ${input.range}, or name another feed with --feed.`,
      )
    }
    const canonicalPacksRoot = yield* fs.realPath(packsRoot)
    const archive = path.resolve(canonicalPacksRoot, chosen.target.source.url)
    const archiveRel = path.relative(canonicalPacksRoot, archive)
    if (
      !archiveRel ||
      archiveRel === ".." ||
      archiveRel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(archiveRel)
    )
      return yield* refuse(
        `The feed's ${PACK_ID} archive path ${chosen.target.source.url} escapes ${canonicalPacksRoot}.`,
      )
    const canonicalArchive = yield* fs
      .realPath(archive)
      .pipe(Effect.mapError(() => refuse(`${archive} is missing.`)))
    const canonicalArchiveRel = path.relative(
      canonicalPacksRoot,
      canonicalArchive,
    )
    if (
      !canonicalArchiveRel ||
      canonicalArchiveRel === ".." ||
      canonicalArchiveRel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(canonicalArchiveRel)
    )
      return yield* refuse(
        `The feed's ${PACK_ID} archive ${archive} resolves outside ${canonicalPacksRoot}.`,
      )
    const archiveBytes = yield* fs.stat(canonicalArchive).pipe(
      Effect.map((info) => Number(info.size)),
      Effect.orElseSucceed(() => -1),
    )
    if (archiveBytes !== chosen.target.source.bytes)
      return yield* refuse(
        `${canonicalArchive}, the feed's ${PACK_ID} ${chosen.version} archive, is ${archiveBytes < 0 ? "missing" : `${archiveBytes} bytes where provisions.json says ${chosen.target.source.bytes}`}. Publish the VM packs again with bun run release:local:plugins.`,
      )
    const actualArchiveSha = yield* Effect.tryPromise({
      try: async () => {
        const hash = createHash("sha256")
        await pipeline(createReadStream(canonicalArchive), hash)
        return hash.digest("hex")
      },
      catch: () => refuse(`Could not hash ${canonicalArchive}.`),
    })
    const expectedArchiveSha = chosen.target.source.sha256.replace(
      /^sha256:/u,
      "",
    )
    if (actualArchiveSha !== expectedArchiveSha)
      return yield* refuse(
        `${canonicalArchive} sha256 ${actualArchiveSha} does not match provisions.json (${expectedArchiveSha}).`,
      )
    const pack: FeedPack = {
      version: chosen.version,
      archive: canonicalArchive,
      archiveBytes,
      archiveSha256: chosen.target.source.sha256,
      files: chosen.target.files,
    }
    return pack
  })
}

function extractedPack(input: {
  readonly pack: FeedPack
  readonly packs: string
  readonly log: string
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const safeVersion = input.pack.version.replace(/[^A-Za-z0-9._+-]/gu, "_")
    const key = `${safeVersion}-${input.pack.archiveSha256.replace(/^sha256:/u, "")}`
    const packsLink = yield* fs.readLink(input.packs).pipe(Effect.option)
    if (Option.isSome(packsLink))
      return yield* refuse(
        `Packs cache folder ${input.packs} must not be a symbolic link.`,
      )
    yield* fs.makeDirectory(input.packs, { recursive: true, mode: 0o700 })
    const canonicalPacks = yield* fs.realPath(input.packs)
    const root = path.resolve(canonicalPacks, key)
    const rootRel = path.relative(canonicalPacks, root)
    if (
      !rootRel ||
      rootRel === ".." ||
      rootRel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(rootRel)
    )
      return yield* refuse(`Pack cache path ${root} escapes ${canonicalPacks}.`)
    const reused = yield* fs.exists(root)
    if (!reused) {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const staging = yield* fs.makeTempDirectoryScoped({
            directory: canonicalPacks,
            prefix: `.${key}.extracting-`,
          })
          yield* logged({
            name: `Extracting ${input.pack.archive}`,
            log: input.log,
            cwd: canonicalPacks,
            command: "tar",
            args: ["-xzSf", input.pack.archive, "-C", staging],
          })
          const placed = yield* fs.rename(staging, root).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          )
          if (!placed && !(yield* fs.exists(root)))
            yield* refuse(`Could not move ${staging} to ${root}.`)
        }),
      )
    }
    const canonicalRoot = yield* fs.realPath(root)
    for (const file of input.pack.files) {
      const targetPath = path.resolve(canonicalRoot, file.path)
      const rel = path.relative(canonicalRoot, targetPath)
      if (
        !rel ||
        rel === ".." ||
        rel.startsWith(`..${path.sep}`) ||
        path.isAbsolute(rel)
      )
        return yield* refuse(`Pack file ${file.path} escapes ${canonicalRoot}.`)
      const canonicalFile = yield* fs.realPath(targetPath).pipe(Effect.option)
      if (Option.isNone(canonicalFile))
        return yield* refuse(
          `${canonicalRoot} does not hold the pack's ${file.path}.`,
        )
      const canonicalRel = path.relative(canonicalRoot, canonicalFile.value)
      if (
        !canonicalRel ||
        canonicalRel === ".." ||
        canonicalRel.startsWith(`..${path.sep}`) ||
        path.isAbsolute(canonicalRel)
      )
        return yield* refuse(
          `Pack file ${file.path} resolves outside ${canonicalRoot}.`,
        )
      const bytes = yield* fs.stat(canonicalFile.value).pipe(
        Effect.map((info) => Number(info.size)),
        Effect.orElseSucceed(() => -1),
      )
      if (bytes !== file.bytes)
        return yield* refuse(
          `${canonicalRoot} does not hold the pack's ${file.path} at ${file.bytes} bytes; remove ${canonicalRoot} and run again.`,
        )
    }
    return { root: canonicalRoot, reused }
  })
}

function installRelease(input: {
  readonly checkout: string
  readonly output: string
  readonly pack: FeedPack
  readonly packs: string
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const logs = path.join(input.output, "logs")
    const extracted = yield* timed(
      `Pack ${input.pack.version}`,
      extractedPack({
        pack: input.pack,
        packs: input.packs,
        log: path.join(logs, "pack.log"),
      }),
    )
    yield* Console.log(
      `${extracted.reused ? "Reused" : "Extracted"} ${PACK_ID} ${input.pack.version} in ${extracted.root}`,
    )
    const release = yield* fs
      .readFileString(path.join(extracted.root, "release.json"))
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.fromJsonString(PackReleaseSchema)),
        ),
        Effect.mapError((error) =>
          refuse(
            `${extracted.root}/release.json could not be read: ${error.message}`,
          ),
        ),
      )
    if (release.version !== input.pack.version)
      return yield* refuse(
        `${extracted.root}/release.json is release ${release.version}, but the feed published it as ${input.pack.version}.`,
      )
    const report = path.join(input.output, "install-report.json")
    yield* fs.writeFileString(
      report,
      `${JSON.stringify(
        {
          archivePath: input.pack.archive,
          archiveBytes: input.pack.archiveBytes,
          archiveSha256: input.pack.archiveSha256,
          templateSealFingerprint: release.templateSealFingerprint,
          files: input.pack.files,
          releaseReady: true,
          provision: null,
          localProvision: null,
        },
        null,
        2,
      )}\n`,
    )
    const home = path.join(input.output, "home")
    yield* fs.makeDirectory(home)
    yield* timed(
      "Installed the Apple Linux release",
      logged({
        name: "install:local-release",
        log: path.join(logs, "install-release.log"),
        cwd: path.join(input.checkout, PLUGIN_FOLDER),
        command: "bun",
        args: ["run", "install:local-release", extracted.root, report],
        environment: { HOME: home },
      }),
    )
    const provisionFile = `${PACK_ID}.json`
    const homeFrom = path.join(input.output, "home-from")
    const provisions = path.join(homeFrom, ...PROVISIONS_FOLDER)
    yield* fs.makeDirectory(provisions, { recursive: true })
    yield* fs.copyFile(
      path.join(home, ...PROVISIONS_FOLDER, provisionFile),
      path.join(provisions, provisionFile),
    )
    return { homeFrom, extracted }
  })
}

function buildRelease(input: {
  readonly checkout: string
  readonly output: string
  readonly build: boolean
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const logs = path.join(input.output, "logs")
    if (input.build) {
      yield* timed(
        "Built the checkout",
        logged({
          name: "The checkout's build",
          log: path.join(logs, "build.log"),
          cwd: input.checkout,
          command: "bunx",
          args: [
            "--bun",
            "turbo",
            "run",
            "build",
            "--filter=@outer/product-outer...",
            "--filter=@outer/web",
            "--output-logs=errors-only",
          ],
        }),
      )
      yield* timed(
        "Prepared the checkout's plugins",
        logged({
          name: "prepare:plugins",
          log: path.join(logs, "prepare-plugins.log"),
          cwd: input.checkout,
          command: "bun",
          args: ["run", "--cwd", "products/outer", "prepare:plugins"],
        }),
      )
    }
    const distribution = yield* fs
      .readFileString(
        path.join(input.checkout, "products/outer/distribution.json"),
      )
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.fromJsonString(DistributionSchema)),
        ),
        Effect.mapError((error) =>
          refuse(
            `${input.checkout}/products/outer/distribution.json could not be read: ${error.message}`,
          ),
        ),
      )
    const distributionFile = path.join(
      input.output,
      "release.distribution.json",
    )
    yield* fs.writeFileString(
      distributionFile,
      `${JSON.stringify({ ...distribution, marketplaceCatalog: null, defaultPlugins: [] }, null, 2)}\n`,
    )
    const releaseRoot = path.join(input.output, "release")
    const webBuilt = yield* fs.exists(
      path.join(input.checkout, "products/web/dist/index.html"),
    )
    yield* timed(
      "Built the compiled Gateway release",
      logged({
        name: "The compiled Gateway release",
        log: path.join(logs, "release.log"),
        cwd: input.checkout,
        command: "bun",
        args: [
          path.join(
            input.checkout,
            "products/outer/scripts/build-runtime-executable.mjs",
          ),
          "--targets",
          HOST_TARGET,
          "--distribution",
          distributionFile,
          ...(webBuilt ? ["--skip-web-build"] : []),
          "--runtime-packs-only",
          "--runtime-targets",
          RUNTIME_TARGETS,
          "--output-root",
          releaseRoot,
        ],
      }),
    )
    if (
      !(yield* fs.exists(
        path.join(releaseRoot, "manifest/release-catalog.json"),
      ))
    )
      return yield* refuse(
        `The release build finished without ${releaseRoot}/manifest/release-catalog.json.`,
      )
    return releaseRoot
  })
}

const main = Effect.gen(function* () {
  const fs = yield* FileSystem
  const path = yield* Path
  const options = yield* parseArguments(process.argv.slice(2))
  if (process.platform !== "darwin" || process.arch !== "arm64")
    yield* refuse("The Apple Linux VM runs only on an Apple silicon Mac.")
  const checkout = yield* outerCheckout(
    options.checkout ??
      path.resolve(
        path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
        "../../..",
      ),
  )
  const feed =
    options.feed === undefined
      ? yield* localReleaseFeed
      : path.resolve(options.feed)
  const packs = (yield* scratchLocation("The pack folder", options.packs)).real
  const output = yield* claimOutput(options.output)
  const startedAt = yield* Clock.currentTimeMillis
  const made = yield* Effect.gen(function* () {
    yield* fs.makeDirectory(path.join(output.root, "logs"))
    yield* timed(
      "Installed the checkout's packages for every platform",
      logged({
        name: "bun install",
        log: path.join(output.root, "logs/install.log"),
        cwd: checkout,
        command: "bun",
        args: ["install", "--frozen-lockfile", "--os=*", "--cpu=*"],
      }),
    )
    const range = yield* packRange(checkout)
    const pack = yield* feedPack({ feed, range, checkout })
    yield* Console.log(
      `${checkout} takes ${PACK_ID} ${range}; using ${pack.version} from ${feed}`,
    )
    const [installed, releaseRoot] = yield* Effect.all(
      [
        installRelease({ checkout, output: output.root, pack, packs }),
        buildRelease({ checkout, output: output.root, build: options.build }),
      ],
      { concurrency: 2 },
    )
    return { ...installed, releaseRoot, range, pack }
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isSuccess(exit) ? Effect.void : removeMade(output),
    ),
  )
  const seconds = ((yield* Clock.currentTimeMillis) - startedAt) / 1000
  yield* Console.log(
    [
      "",
      `Apple Linux VM rig for ${checkout} made in ${seconds.toFixed(1)} s:`,
      `  release root  ${made.releaseRoot}`,
      `  home-from     ${made.homeFrom} (its provision names the release installed in ${path.join(output.root, "home")})`,
      `  pack          ${PACK_ID} ${made.pack.version} (${made.range}), ${made.extracted.reused ? "reused" : "extracted"} in ${made.extracted.root}`,
      "",
      `bun run --cwd ${path.join(checkout, "products/outer")} scenarios -- --suite places --release-root ${made.releaseRoot} --home-from ${made.homeFrom}`,
    ].join("\n"),
  )
}).pipe(Effect.provide(BunServices.layer))

if (import.meta.main) BunRuntime.runMain(main)
