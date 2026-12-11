import { Effect, FileSystem, Option, Path, Schema, type Types } from "effect"
import {
  currentMarketplaceRuntimeBinding,
  decodeMarketplaceListing,
  encodeMarketplaceListing,
  type MarketplaceListedEntry,
  type MarketplaceListing,
  marketplaceImage,
  PLUGIN_MARKETPLACE_FILE,
  RUNTIME_PACK_PROVISIONS_INDEX,
  sameRuntimeBinding,
} from "#outer-hosted-marketplace"
import {
  APPLE_MACOS_RUNTIME_PACK_VERSION_RANGE,
  APPLE_VIRTUALIZATION_RUNTIME_PACK_ID,
  APPLE_VIRTUALIZATION_RUNTIME_PACK_VERSION_RANGE,
} from "#outer-apple-virtualization-runtime-pack"
import { APPLE_MACOS_TOOLS_PACK_ID } from "#outer-apple-macos-tools-pack"
import {
  FIRECRACKER_FEED_MANIFEST,
  FIRECRACKER_KERNEL_CONFIG_FILE,
  FIRECRACKER_KERNEL_PINS_FILE,
  FIRECRACKER_PLUGIN_ID,
  firecrackerBrokerProtocol,
  RUNTIME_PACK_PROVISIONS_FILE,
  RUNTIME_PACKS_FOLDER,
} from "#outer-local-release-build"
import { THIRD_PARTY_NOTICES_FILE_NAME } from "#outer-third-party-notices"
import { VISOR_KERNEL_PINS } from "#visor-kernel-pins"

export const GITHUB_ASSET_REDIRECT_ORIGINS = [
  "https://release-assets.githubusercontent.com",
  "https://objects.githubusercontent.com",
] as const

export const VM_IMAGES_NOTICE = "VM-IMAGES-NOTICE.md"

const RELEASE_ASSET_MAXIMUM_BYTES = 2 * 1024 * 1024 * 1024 - 1
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u

const OpenRecord = Schema.Record(Schema.String, Schema.Unknown)

const CatalogDocument = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      plugins: Schema.Array(
        Schema.StructWithRest(Schema.Struct({ downloadUrl: Schema.String }), [
          OpenRecord,
        ]),
      ),
    }),
    [OpenRecord],
  ),
)

const PackSource = Schema.StructWithRest(
  Schema.Struct({
    url: Schema.optional(Schema.String),
    redirectOrigins: Schema.optional(Schema.Array(Schema.String)),
    objects: Schema.optional(
      Schema.Array(
        Schema.StructWithRest(Schema.Struct({ url: Schema.String }), [
          OpenRecord,
        ]),
      ),
    ),
  }),
  [OpenRecord],
)

const ProvisionsDocument = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      provisions: Schema.Array(
        Schema.StructWithRest(
          Schema.Struct({
            managedTargets: Schema.Array(
              Schema.StructWithRest(Schema.Struct({ source: PackSource }), [
                OpenRecord,
              ]),
            ),
          }),
          [OpenRecord],
        ),
      ),
    }),
    [OpenRecord],
  ),
)

const FirecrackerDocument = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      architectures: Schema.Record(
        Schema.String,
        Schema.StructWithRest(
          Schema.Struct({
            files: Schema.Array(
              Schema.StructWithRest(
                Schema.Struct({
                  name: Schema.String,
                  path: Schema.String,
                  role: Schema.String,
                }),
                [OpenRecord],
              ),
            ),
          }),
          [OpenRecord],
        ),
      ),
    }),
    [OpenRecord],
  ),
)

export type PreviousPublication = {
  readonly catalogAddress: string | undefined
  readonly catalog: string | undefined
  readonly runtimePacks: string | undefined
  readonly firecracker: string | undefined
}

export type PublicationAsset = {
  readonly name: string
  readonly source: string
  readonly bytes: number
}

export type PluginPublication = {
  readonly blobs: ReadonlyArray<PublicationAsset>
  readonly documents: ReadonlyArray<{
    readonly name: string
    readonly text: string
  }>
  readonly missingImages: ReadonlyArray<string>
  readonly reused: number
}

const isAbsolute = (value: string) => URL.canParse(value)

const lastSegment = (address: string) =>
  new URL(address).pathname.split("/").at(-1) ?? ""

export const flatAssetName = (feedPath: string) =>
  feedPath.split("/").filter(Boolean).join("-")

const previouslyPublished = (previous: PreviousPublication) =>
  Effect.gen(function* () {
    const urls: Array<string> = []
    if (previous.runtimePacks !== undefined) {
      const document = yield* Schema.decodeUnknownEffect(ProvisionsDocument)(
        previous.runtimePacks,
      )
      for (const provision of document.provisions)
        for (const target of provision.managedTargets) {
          if (target.source.url !== undefined) urls.push(target.source.url)
          for (const object of target.source.objects ?? [])
            urls.push(object.url)
        }
    }
    if (previous.firecracker !== undefined) {
      const document = yield* Schema.decodeUnknownEffect(FirecrackerDocument)(
        previous.firecracker,
      )
      for (const architecture of Object.values(document.architectures))
        for (const file of architecture.files) urls.push(file.path)
    }
    return new Map(
      urls
        .filter(isAbsolute)
        .map((address) => [lastSegment(address), address] as const),
    )
  })

type KernelSourceFiles = {
  readonly architecture: string
  readonly config: string
  readonly pins: string
}

const kernelSourceText = (sources: ReadonlyArray<KernelSourceFiles>) =>
  sources.length === 0
    ? "The configuration and pins are in the `kernel` folder of https://github.com/OuterMachines/visor."
    : "Each kernel's configuration and pins are published beside its `vmlinux`: " +
      sources
        .map(
          (source) =>
            `${source.architecture}: \`${source.config}\` and \`${source.pins}\``,
        )
        .join("; ") +
      ". The same files are in the `kernel` folder of https://github.com/OuterMachines/visor."

const noticeText = (input: {
  readonly firecrackerPackageLists: ReadonlyArray<string>
  readonly kernelSources: ReadonlyArray<KernelSourceFiles>
}) =>
  [
    "# Third-party software in Outer's VM runtime packs",
    "",
    "The runtime packs in this release hold software made by others, under its own licences.",
    "",
    `- Firecracker guest kernel (\`vmlinux\`, Linux ${VISOR_KERNEL_PINS.kernel.version} built reproducibly by visor), GPL-2.0. Source: kernel.org's release tarball ${VISOR_KERNEL_PINS.kernel.url} (sha256 ${VISOR_KERNEL_PINS.kernel.sha256}), unpatched. ${kernelSourceText(input.kernelSources)}`,
    "- Firecracker (`firecracker-v*.tgz`), Apache-2.0. Source: https://github.com/firecracker-microvm/firecracker.",
    "- Firecracker guest root filesystems (`rootfs.ext4.gz`), Ubuntu 24.04 packages under their own licences. Each image's exact package list: " +
      (input.firecrackerPackageLists.length === 0
        ? "not in this release."
        : input.firecrackerPackageLists
            .map((name) => `\`${name}\``)
            .join(", ") + "."),
    "- Apple Virtualization Linux disk, Ubuntu 24.04 (noble) packages under their own licences.",
    "",
    "Ubuntu's source packages, at the versions listed, are at https://launchpad.net/ubuntu and https://snapshot.ubuntu.com.",
    "",
  ].join("\n")

export const mapPluginPublication = (input: {
  readonly stagingRoot: string
  readonly previous: PreviousPublication
  readonly assetsBase: string
  readonly redirectOrigins: ReadonlyArray<string>
  readonly stagedPacks: boolean
  readonly thirdPartyNotices: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const pluginsFolder = path.join(input.stagingRoot, "plugins")
    const packsFolder = path.join(input.stagingRoot, RUNTIME_PACKS_FOLDER)
    const blobs = new Map<string, PublicationAsset>()
    const published = yield* previouslyPublished(input.previous)
    let reused = 0
    const resolveContained = (base: string, rel: string) =>
      Effect.gen(function* () {
        const resolvedBase = path.resolve(base)
        const resolved = path.resolve(resolvedBase, rel)
        const within = path.relative(resolvedBase, resolved)
        if (
          within === "" ||
          within === ".." ||
          within.startsWith(`..${path.sep}`) ||
          path.isAbsolute(within)
        ) {
          return yield* Effect.fail(
            new Error(`${rel} escapes its staging folder ${resolvedBase}.`),
          )
        }
        return resolved
      })
    const publish = (name: string, source: string) =>
      Effect.gen(function* () {
        if (!ASSET_NAME.test(name))
          return yield* Effect.fail(
            new Error(`${name} is not a name a release file can have.`),
          )
        const existing = blobs.get(name)
        if (existing !== undefined && existing.source !== source) {
          return yield* Effect.fail(
            new Error(
              `Flat release asset name collision for ${name}: ${existing.source} vs ${source}.`,
            ),
          )
        }
        const bytes = Number((yield* fs.stat(source)).size)
        if (bytes > RELEASE_ASSET_MAXIMUM_BYTES)
          return yield* Effect.fail(
            new Error(
              `${source} is ${bytes} bytes; a GitHub release file must be under 2 GiB.`,
            ),
          )
        blobs.set(name, { name, source, bytes })
        return new URL(name, input.assetsBase).href
      })
    const located = (feedPath: string) =>
      Effect.gen(function* () {
        if (isAbsolute(feedPath)) return feedPath
        const source = yield* resolveContained(packsFolder, feedPath)
        const name = flatAssetName(feedPath)
        const earlier = published.get(name)
        if (earlier !== undefined) {
          reused += 1
          return earlier
        }
        return yield* publish(name, source)
      })

    const catalogText = yield* fs.readFileString(
      path.join(pluginsFolder, PLUGIN_MARKETPLACE_FILE),
    )
    const catalog =
      yield* Schema.decodeUnknownEffect(CatalogDocument)(catalogText)
    const plugins = yield* Effect.forEach(catalog.plugins, (entry) =>
      isAbsolute(entry.downloadUrl)
        ? Effect.succeed(entry)
        : publish(
            entry.downloadUrl,
            path.join(pluginsFolder, entry.downloadUrl),
          ).pipe(Effect.map((downloadUrl) => ({ ...entry, downloadUrl }))),
    )
    const missingImages: Array<string> = []
    for (const entry of (yield* decodeMarketplaceListing(catalogText))
      .plugins) {
      const image = Option.getOrUndefined(marketplaceImage(entry))
      if (image === undefined || blobs.has(image.name)) continue
      const source = path.join(pluginsFolder, image.name)
      if (yield* fs.exists(source)) yield* publish(image.name, source)
      else missingImages.push(image.name)
    }
    const documents: Array<{ readonly name: string; readonly text: string }> = [
      {
        name: PLUGIN_MARKETPLACE_FILE,
        text: `${JSON.stringify({ ...catalog, plugins })}\n`,
      },
      { name: THIRD_PARTY_NOTICES_FILE_NAME, text: input.thirdPartyNotices },
    ]

    const provisionsFile = path.join(packsFolder, RUNTIME_PACK_PROVISIONS_FILE)
    if (input.stagedPacks && (yield* fs.exists(provisionsFile))) {
      const document = yield* Schema.decodeUnknownEffect(ProvisionsDocument)(
        yield* fs.readFileString(provisionsFile),
      )
      const provisions = yield* Effect.forEach(
        document.provisions,
        (provision) =>
          Effect.gen(function* () {
            const managedTargets = yield* Effect.forEach(
              provision.managedTargets,
              (target) =>
                Effect.gen(function* () {
                  const source: Types.Mutable<typeof PackSource.Type> = {
                    ...target.source,
                  }
                  if (target.source.url !== undefined)
                    source.url = yield* located(target.source.url)
                  if (target.source.objects !== undefined)
                    source.objects = yield* Effect.forEach(
                      target.source.objects,
                      (object) =>
                        located(object.url).pipe(
                          Effect.map((url) => ({ ...object, url })),
                        ),
                    )
                  if (input.redirectOrigins.length > 0)
                    source.redirectOrigins = [
                      ...new Set([
                        ...(target.source.redirectOrigins ?? []),
                        ...input.redirectOrigins,
                      ]),
                    ]
                  return { ...target, source }
                }),
            )
            return { ...provision, managedTargets }
          }),
      )
      documents.push({
        name: RUNTIME_PACK_PROVISIONS_INDEX,
        text: `${JSON.stringify({ ...document, provisions }, null, 2)}\n`,
      })
    } else if (input.previous.runtimePacks !== undefined)
      documents.push({
        name: RUNTIME_PACK_PROVISIONS_INDEX,
        text: input.previous.runtimePacks,
      })

    const firecrackerFile = path.join(packsFolder, FIRECRACKER_FEED_MANIFEST)
    const packageLists: Array<string> = []
    const kernelFiles = new Map<string, { config?: string; pins?: string }>()
    if (input.stagedPacks && (yield* fs.exists(firecrackerFile))) {
      const document = yield* Schema.decodeUnknownEffect(FirecrackerDocument)(
        yield* fs.readFileString(firecrackerFile),
      )
      const architectures = Object.fromEntries(
        yield* Effect.forEach(
          Object.entries(document.architectures),
          ([architecture, listed]) =>
            Effect.forEach(listed.files, (file) =>
              located(file.path).pipe(
                Effect.map((address) => {
                  if (file.name === "packages.txt")
                    packageLists.push(lastSegment(address))
                  if (file.name === FIRECRACKER_KERNEL_CONFIG_FILE)
                    kernelFiles.set(architecture, {
                      ...kernelFiles.get(architecture),
                      config: lastSegment(address),
                    })
                  if (file.name === FIRECRACKER_KERNEL_PINS_FILE)
                    kernelFiles.set(architecture, {
                      ...kernelFiles.get(architecture),
                      pins: lastSegment(address),
                    })
                  return { ...file, path: address }
                }),
              ),
            ).pipe(
              Effect.map(
                (files) => [architecture, { ...listed, files }] as const,
              ),
            ),
        ),
      )
      documents.push({
        name: FIRECRACKER_FEED_MANIFEST,
        text: `${JSON.stringify({ ...document, architectures }, null, 2)}\n`,
      })
    } else if (input.previous.firecracker !== undefined) {
      const carried = yield* Schema.decodeUnknownEffect(FirecrackerDocument)(
        input.previous.firecracker,
      ).pipe(Effect.option)
      if (Option.isSome(carried)) {
        for (const [architecture, listed] of Object.entries(
          carried.value.architectures,
        )) {
          for (const file of listed.files) {
            if (file.name === "packages.txt")
              packageLists.push(lastSegment(file.path))
            if (file.name === FIRECRACKER_KERNEL_CONFIG_FILE)
              kernelFiles.set(architecture, {
                ...kernelFiles.get(architecture),
                config: lastSegment(file.path),
              })
            if (file.name === FIRECRACKER_KERNEL_PINS_FILE)
              kernelFiles.set(architecture, {
                ...kernelFiles.get(architecture),
                pins: lastSegment(file.path),
              })
          }
        }
      }
      documents.push({
        name: FIRECRACKER_FEED_MANIFEST,
        text: input.previous.firecracker,
      })
    }

    if (
      documents.some(
        (document) =>
          document.name === RUNTIME_PACK_PROVISIONS_INDEX ||
          document.name === FIRECRACKER_FEED_MANIFEST,
      )
    )
      documents.push({
        name: VM_IMAGES_NOTICE,
        text: noticeText({
          firecrackerPackageLists: [...new Set(packageLists)].sort(),
          kernelSources: [...kernelFiles.entries()]
            .sort(([left], [right]) => left.localeCompare(right))
            .flatMap(([architecture, files]) =>
              files.config === undefined || files.pins === undefined
                ? []
                : [{ architecture, config: files.config, pins: files.pins }],
            ),
        }),
      })

    return {
      blobs: [...blobs.values()],
      documents,
      missingImages,
      reused,
    } satisfies PluginPublication
  })

const newestEntry = (entries: ReadonlyArray<MarketplaceListedEntry>) =>
  entries.reduce<MarketplaceListedEntry | undefined>(
    (newest, entry) =>
      newest === undefined || newest.publishedAt < entry.publishedAt
        ? entry
        : newest,
    undefined,
  )

const listingOrder = (
  left: MarketplaceListedEntry,
  right: MarketplaceListedEntry,
) =>
  `${left.pluginJson.id}\u0000${left.publishedAt}` <
  `${right.pluginJson.id}\u0000${right.publishedAt}`
    ? -1
    : 1

export const catalogImageNames = (catalog: string) =>
  decodeMarketplaceListing(catalog).pipe(
    Effect.map((listing) =>
      [
        ...new Set(
          listing.plugins.flatMap((entry) =>
            Option.toArray(
              Option.map(marketplaceImage(entry), (image) => image.name),
            ),
          ),
        ),
      ].sort(),
    ),
  )

export const promotedCatalog = (input: {
  readonly beta: string
  readonly stable: string | undefined
}) =>
  Effect.gen(function* () {
    const beta = yield* decodeMarketplaceListing(input.beta)
    const binding = newestEntry(beta.plugins)?.binding
    if (binding === undefined)
      return yield* Effect.fail(
        new Error(
          "The beta plugin catalog lists no plugins, so there is nothing to promote.",
        ),
      )
    const promoted = beta.plugins.filter((entry) =>
      sameRuntimeBinding(entry.binding, binding),
    )
    const stable =
      input.stable === undefined
        ? undefined
        : yield* decodeMarketplaceListing(input.stable)
    const older = (stable?.plugins ?? []).filter(
      (entry) => !sameRuntimeBinding(entry.binding, binding),
    )
    const previousBinding = newestEntry(older)?.binding
    const kept =
      previousBinding === undefined
        ? []
        : older.filter((entry) =>
            sameRuntimeBinding(entry.binding, previousBinding),
          )
    const listing: MarketplaceListing = {
      schemaVersion: beta.schemaVersion,
      displayName: beta.displayName,
      sources: { ...stable?.sources, ...beta.sources },
      plugins: [...kept, ...promoted].toSorted(listingOrder),
    }
    return {
      text: new TextDecoder().decode(encodeMarketplaceListing(listing)),
      binding,
      promoted: promoted.length,
      kept: kept.length,
    }
  })

const FirecrackerProtocolDocument = Schema.fromJsonString(
  Schema.Struct({ brokerProtocol: Schema.String }),
)

const PackVersionsDocument = Schema.fromJsonString(
  Schema.Struct({
    provisions: Schema.Array(
      Schema.Struct({ packId: Schema.String, version: Schema.String }),
    ),
  }),
)

export const publishedPluginsThatDoNotFit = (input: {
  readonly repoRoot: string
  readonly where: string
  readonly catalog: string | undefined
  readonly firecracker: string | undefined
  readonly runtimePacks: string | undefined
}) =>
  Effect.gen(function* () {
    const unfit: Array<string> = []
    const binding = currentMarketplaceRuntimeBinding()
    const listed =
      input.catalog === undefined
        ? undefined
        : (yield* decodeMarketplaceListing(input.catalog)).plugins.filter(
            (entry) => sameRuntimeBinding(entry.binding, binding),
          )
    if (listed === undefined)
      unfit.push(`No plugins are published in ${input.where} yet.`)
    else if (listed.length === 0)
      unfit.push(
        `The plugins published in ${input.where} were built for another Gateway contract, so an app at contract revision ${binding.gatewayContractRevision} would list none of them.`,
      )
    if (
      listed?.some((entry) => entry.pluginJson.id === FIRECRACKER_PLUGIN_ID) ===
        true &&
      input.firecracker !== undefined
    ) {
      const published = yield* Schema.decodeUnknownEffect(
        FirecrackerProtocolDocument,
      )(input.firecracker)
      const protocol = yield* firecrackerBrokerProtocol(input.repoRoot)
      if (published.brokerProtocol !== protocol)
        unfit.push(
          `The Firecracker broker published in ${input.where} speaks ${published.brokerProtocol}, and this app speaks ${protocol}.`,
        )
    }
    if (input.runtimePacks !== undefined) {
      const { provisions } = yield* Schema.decodeUnknownEffect(
        PackVersionsDocument,
      )(input.runtimePacks)
      for (const [name, packId, range] of [
        [
          "Apple Virtualization pack",
          APPLE_VIRTUALIZATION_RUNTIME_PACK_ID,
          APPLE_VIRTUALIZATION_RUNTIME_PACK_VERSION_RANGE,
        ],
        [
          "macOS setup tools pack",
          APPLE_MACOS_TOOLS_PACK_ID,
          APPLE_MACOS_RUNTIME_PACK_VERSION_RANGE,
        ],
      ] as const) {
        const published = provisions.find(
          (provision) => provision.packId === packId,
        )
        if (
          published !== undefined &&
          !Bun.semver.satisfies(published.version, range)
        )
          unfit.push(
            `The ${name} published in ${input.where} is ${published.version}, and this app takes ${range}.`,
          )
      }
    }
    return unfit
  })
