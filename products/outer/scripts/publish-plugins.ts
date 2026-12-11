import { BunRuntime } from "@effect/platform-bun"
import {
  currentMarketplaceRuntimeBinding,
  decodeMarketplaceListing,
  encodeMarketplaceListing,
  MARKETPLACE_LISTING_MAXIMUM_BYTES,
  type MarketplaceListing,
  marketplaceArchiveName,
  marketplaceArchivesNamed,
  marketplaceImage,
  marketplacePluginEntry,
  mergeMarketplaceListing,
  PLUGIN_MARKETPLACE_FILE,
} from "@outer/distro/hosted-marketplace"
import {
  loadProductDistributionFile,
  type ProductDistributionPlugin,
  readProductMarketplaceCatalog,
  resolveProductMarketplacePlugins,
} from "@outer/distro/product-distribution"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { Effect, FileSystem, Option, Path, Schema, Stream } from "effect"
import * as BunServices from "@outer/utils/bun-services"

const IntegrityFingerprintSchema = Schema.fromJsonString(
  Schema.Struct({
    artifactFingerprint: Schema.String.check(
      Schema.isPattern(/^[a-f0-9]{64}$/u),
    ),
  }),
)

const USAGE =
  "Usage: publish-plugins.ts --root <release folder> [--catalog <marketplace.json of a plugin repo>] [--display-name <name>] [--skip-prepare] [--exclude <plugin id>]..."

const parseArguments = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const values = new Map<string, string>()
    const excluded = new Set<string>()
    let skipPrepare = false
    for (let index = 0; index < argv.length; index += 1) {
      const name = argv[index]!
      if (name === "--") continue
      if (name === "--skip-prepare") {
        skipPrepare = true
        continue
      }
      const value = argv[index + 1]?.trim()
      if (name === "--exclude" && value && !value.startsWith("--")) {
        excluded.add(value)
        index += 1
        continue
      }
      if (
        !["--root", "--catalog", "--display-name"].includes(name) ||
        values.has(name) ||
        !value ||
        value.startsWith("--")
      )
        return yield* Effect.fail(new Error(USAGE))
      values.set(name, value)
      index += 1
    }
    const root = values.get("--root")
    if (root === undefined) return yield* Effect.fail(new Error(USAGE))
    return {
      root,
      catalog: values.get("--catalog"),
      displayName: values.get("--display-name"),
      skipPrepare,
      excluded,
    }
  })

const run = (input: {
  readonly label: string
  readonly command?: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly capture?: boolean
}) =>
  Effect.gen(function* () {
    const command = input.command ?? "bun"
    yield* Effect.log(`${input.label}: ${command} ${input.args.join(" ")}`)
    const child = yield* spawnProjectedCommand(
      makeProjectedCommand(command, input.args, {
        environmentProjection: yield* makeHostProcessEnvironment({
          purpose: "artifact_builder",
          managedPlatform: process.env,
        }),
        cwd: input.cwd,
        stdout: input.capture ? "pipe" : "inherit",
        stderr: "inherit",
      }),
    )
    const [output, exitCode] = yield* Effect.all(
      [
        input.capture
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

const productPlugins = (input: {
  readonly repositoryRoot: string
  readonly skipPrepare: boolean
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    if (!input.skipPrepare)
      yield* run({
        label: "Preparing plugins",
        args: ["run", "--cwd", "products/outer", "prepare:plugins"],
        cwd: input.repositoryRoot,
      })
    const distribution = yield* loadProductDistributionFile({
      filePath: path.join(
        input.repositoryRoot,
        ".cache/outer/prepared-products/products/outer/distribution.json",
      ),
      productRoot: input.repositoryRoot,
    })
    return {
      displayName: distribution.identity.name,
      plugins: distribution.plugins.filter((plugin) => !plugin.isDefault),
    }
  })

const repositoryPlugins = (input: {
  readonly repositoryRoot: string
  readonly catalogFile: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const catalogFile = path.resolve(input.catalogFile)
    const catalogRoot = path.dirname(catalogFile)
    const { catalog } = yield* readProductMarketplaceCatalog({
      productRoot: catalogRoot,
      relativePath: path.basename(catalogFile),
    })
    const entries = yield* Effect.forEach(catalog.bundles, (bundle) =>
      Effect.gen(function* () {
        const output = yield* run({
          label: `Preparing ${bundle.path}`,
          args: [
            "--conditions=development",
            "packages/authoring/scripts/prepare-plugin.ts",
            path.resolve(catalogRoot, bundle.path),
          ],
          cwd: input.repositoryRoot,
          capture: true,
        })
        const artifactRoot = output.trim().split("\n").at(-1)?.trim() ?? ""
        if (!artifactRoot || !path.isAbsolute(artifactRoot)) {
          return yield* Effect.fail(
            new Error(
              `Preparing ${bundle.path} returned no absolute artifact root.`,
            ),
          )
        }
        const { artifactFingerprint } = yield* Schema.decodeUnknownEffect(
          IntegrityFingerprintSchema,
        )(yield* fs.readFileString(path.join(artifactRoot, "integrity.json")))
        return {
          artifactRoot,
          checksum: `sha256:${artifactFingerprint}`,
        }
      }),
    )
    const isInside = (root: string, candidate: string) => {
      const rel = path.relative(root, candidate)
      return (
        rel !== "" &&
        rel !== ".." &&
        !rel.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(rel)
      )
    }
    const productRoot = entries.every((entry) =>
      isInside(input.repositoryRoot, entry.artifactRoot),
    )
      ? input.repositoryRoot
      : catalogRoot
    return {
      displayName: catalog.displayName,
      plugins: yield* resolveProductMarketplacePlugins({
        productRoot,
        entries: entries.map((entry) => ({
          path: path.relative(productRoot, entry.artifactRoot),
          checksum: entry.checksum,
        })),
        defaultPluginIds: [],
      }),
    }
  })

const validGzipArchive = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const bytes = yield* fs.readFile(file).pipe(Effect.option)
    if (Option.isNone(bytes) || bytes.value.byteLength < 10) return false
    return bytes.value[0] === 0x1f && bytes.value[1] === 0x8b
  })

const writeArchive = (plugin: ProductDistributionPlugin, folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const name = marketplaceArchiveName(plugin.integrity.artifactFingerprint)
    const target = path.join(folder, name)
    if ((yield* fs.exists(target)) && (yield* validGzipArchive(target)))
      return false
    const staged = path.join(
      folder,
      `.${name}.${String(process.pid)}.${globalThis.crypto.randomUUID()}.staged`,
    )
    yield* Effect.gen(function* () {
      yield* run({
        label: `Packing ${plugin.pluginJson.id}`,
        command: "tar",
        args: [
          "--format=ustar",
          "--owner=0",
          "--group=0",
          "--numeric-owner",
          "-czf",
          staged,
          "-C",
          plugin.sourceRoot,
          "--",
          ...Object.keys(plugin.integrity.files).sort(),
          "integrity.json",
        ],
        cwd: plugin.sourceRoot,
      })
      yield* fs.rename(staged, target)
    }).pipe(
      Effect.onError(() =>
        fs.remove(staged, { force: true }).pipe(Effect.ignore),
      ),
    )
    return true
  })

const writeImage = (plugin: ProductDistributionPlugin, folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const image = Option.getOrUndefined(marketplaceImage(plugin))
    if (image === undefined) return false
    const target = path.join(folder, image.name)
    const sourceFile = path.join(plugin.sourceRoot, image.relative)
    if (yield* fs.exists(target)) {
      const [existingStat, sourceStat] = yield* Effect.all([
        fs.stat(target).pipe(Effect.option),
        fs.stat(sourceFile).pipe(Effect.option),
      ])
      if (
        Option.isSome(existingStat) &&
        Option.isSome(sourceStat) &&
        existingStat.value.size === sourceStat.value.size &&
        existingStat.value.size > 0n
      ) {
        return false
      }
    }
    const staged = path.join(
      folder,
      `.${image.name}.${String(process.pid)}.${globalThis.crypto.randomUUID()}.staged`,
    )
    yield* Effect.gen(function* () {
      yield* fs.copyFile(sourceFile, staged)
      yield* fs.rename(staged, target)
    }).pipe(
      Effect.onError(() =>
        fs.remove(staged, { force: true }).pipe(Effect.ignore),
      ),
    )
    return true
  })

const mebibytes = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1)

const largestBuilds = (listing: MarketplaceListing) =>
  listing.plugins
    .map((entry) => ({
      id: entry.pluginJson.id,
      bytes: new TextEncoder().encode(JSON.stringify(entry)).byteLength,
    }))
    .sort((left, right) => right.bytes - left.bytes)
    .slice(0, 3)
    .map((build) => `${build.id} (${mebibytes(build.bytes)} MiB)`)
    .join(", ")

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repositoryRoot = path.resolve(import.meta.dirname, "../../..")
  const options = yield* parseArguments(process.argv.slice(2))
  const folder = path.join(path.resolve(options.root), "plugins")
  const source =
    options.catalog === undefined
      ? yield* productPlugins({
          repositoryRoot,
          skipPrepare: options.skipPrepare,
        })
      : yield* repositoryPlugins({
          repositoryRoot,
          catalogFile: options.catalog,
        })
  const unknown = [...options.excluded].filter(
    (id) => !source.plugins.some((plugin) => plugin.pluginJson.id === id),
  )
  if (unknown.length > 0)
    yield* Effect.fail(
      new Error(
        `--exclude names no plugin this marketplace publishes: ${unknown.join(", ")}. It publishes ${source.plugins
          .map((plugin) => plugin.pluginJson.id)
          .sort()
          .join(", ")}.`,
      ),
    )
  const plugins = source.plugins.filter(
    (plugin) => !options.excluded.has(plugin.pluginJson.id),
  )
  if (options.excluded.size > 0)
    yield* Effect.log(
      `Leaving ${[...options.excluded].sort().join(", ")} out of the marketplace.`,
    )
  yield* fs.makeDirectory(folder, { recursive: true })
  const binding = currentMarketplaceRuntimeBinding()
  const publishedAt = new Date().toISOString()
  const listingFile = path.join(folder, PLUGIN_MARKETPLACE_FILE)
  const existing = (yield* fs.exists(listingFile))
    ? yield* decodeMarketplaceListing(yield* fs.readFileString(listingFile))
    : null
  const listing = mergeMarketplaceListing({
    existing,
    displayName:
      options.displayName ?? existing?.displayName ?? source.displayName,
    source: source.displayName,
    binding,
    published: plugins.map((plugin) =>
      marketplacePluginEntry({ plugin, binding, publishedAt }),
    ),
  })
  const encoded = encodeMarketplaceListing(listing)
  if (encoded.byteLength > MARKETPLACE_LISTING_MAXIMUM_BYTES)
    yield* Effect.fail(
      new Error(
        `Nothing was published: the marketplace's listing would be ${mebibytes(encoded.byteLength)} MiB, and apps read at most ${mebibytes(MARKETPLACE_LISTING_MAXIMUM_BYTES)} MiB. Its largest builds are ${largestBuilds(listing)}.`,
      ),
    )
  let packed = 0
  let images = 0
  for (const plugin of plugins) {
    if (yield* writeArchive(plugin, folder)) packed += 1
    if (yield* writeImage(plugin, folder)) images += 1
  }
  const staged = path.join(
    folder,
    `.${PLUGIN_MARKETPLACE_FILE}.${String(process.pid)}.${globalThis.crypto.randomUUID()}.staged`,
  )
  yield* Effect.gen(function* () {
    yield* fs.writeFile(staged, encoded)
    yield* fs.rename(staged, listingFile)
  }).pipe(
    Effect.onError(() =>
      fs.remove(staged, { force: true }).pipe(Effect.ignore),
    ),
  )
  const named = marketplaceArchivesNamed(listing)
  let pruned = 0
  for (const name of yield* fs.readDirectory(folder)) {
    if (
      name === PLUGIN_MARKETPLACE_FILE ||
      named.has(name) ||
      name.endsWith(".staged")
    )
      continue
    yield* fs.remove(path.join(folder, name), { recursive: true })
    pruned += 1
  }
  yield* Effect.log(
    `Published ${plugins.length} plugin build${plugins.length === 1 ? "" : "s"} for contract revision ${binding.gatewayContractRevision} (${packed} new archive${packed === 1 ? "" : "s"}, ${images} new image${images === 1 ? "" : "s"}, ${pruned} file${pruned === 1 ? "" : "s"} pruned); ${listing.plugins.length} build${listing.plugins.length === 1 ? "" : "s"} listed in ${listingFile}.`,
  )
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
