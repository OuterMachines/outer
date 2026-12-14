import {
  Clock,
  Config,
  type Duration,
  Effect,
  Option,
  PubSub,
  Ref,
  Schema,
  Semaphore,
  type Types,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  fetchBoundedBytes,
  makePluginDownloader,
} from "#outer/distribution/downloadable-plugin"
import {
  compatibleMarketplacePlugins,
  currentMarketplaceRuntimeBinding,
  decodeMarketplaceListing,
  MARKETPLACE_CATALOG_URL_ENV,
  MARKETPLACE_IMAGE_MAXIMUM_BYTES,
  MARKETPLACE_LISTING_MAXIMUM_BYTES,
  marketplaceImage,
  marketplaceAddressIssue,
  type MarketplaceListing,
  MarketplaceListingSchema,
  pluginDownloadAddressIssue,
  releaseFeedOf,
  RELEASE_SERVER_RUNTIME_PACKS_SCHEMA_VERSION,
  sameRuntimeBinding,
} from "#outer/distribution/hosted-marketplace"
import { releaseServerRuntimePackProvisionsFile } from "#outer/runtime-packs/provision-sources"
import { validateRuntimePackProvision } from "@outer/services/runtime-executable"
import {
  type ProductDistribution,
  type ProductDistributionPlugin,
  type ProductMarketplace,
  type ProductMarketplaceFeedStatus,
  resolvePluginHostDeclarations,
} from "#outer/distribution/product-distribution"
import { currentRuntimeExecutableIdentity } from "#outer/runtime-executable/identity"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const START_READ_TIMEOUT: Duration.Input = "5 seconds"
const READ_TIMEOUT: Duration.Input = "30 seconds"
const FEED_CACHE_SCHEMA_VERSION = "outer.plugin-marketplace-cache.v1" as const
const MAXIMUM_RUNTIME_PACKS_BYTES = 4 * 1024 * 1024

const OpenRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const ReleaseServerRuntimePacksSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RELEASE_SERVER_RUNTIME_PACKS_SCHEMA_VERSION),
  provisions: Schema.Array(
    Schema.StructWithRest(
      Schema.Struct({
        managedTargets: Schema.Array(
          Schema.StructWithRest(
            Schema.Struct({
              source: Schema.StructWithRest(
                Schema.Struct({
                  url: Schema.optional(Schema.String),
                  objects: Schema.optional(
                    Schema.Array(
                      Schema.StructWithRest(
                        Schema.Struct({ url: Schema.String }),
                        [OpenRecordSchema],
                      ),
                    ),
                  ),
                }),
                [OpenRecordSchema],
              ),
            }),
            [OpenRecordSchema],
          ),
        ),
      }),
      [OpenRecordSchema],
    ),
  ),
})
type ReleaseServerRuntimePackSource =
  (typeof ReleaseServerRuntimePacksSchema.Type)["provisions"][number]["managedTargets"][number]["source"]

const resolvedRuntimePackSource = (
  source: ReleaseServerRuntimePackSource,
  document: URL,
): ReleaseServerRuntimePackSource | null => {
  const resolved: Types.Mutable<ReleaseServerRuntimePackSource> = {
    ...source,
  }
  if (source.url !== undefined) {
    if (!URL.canParse(source.url, document)) return null
    resolved.url = new URL(source.url, document).href
  }
  if (source.objects !== undefined) {
    const objects: Array<(typeof source.objects)[number]> = []
    for (const object of source.objects) {
      if (!URL.canParse(object.url, document)) return null
      objects.push({
        ...object,
        url: new URL(object.url, document).href,
      })
    }
    resolved.objects = objects
  }
  return resolved
}

const decodeReleaseServerRuntimePacks = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ReleaseServerRuntimePacksSchema),
)
const APP_STAMP_FILE = "app-stamp"

const FeedCacheSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FEED_CACHE_SCHEMA_VERSION),
  address: Schema.String,
  readAt: Schema.String,
  listing: MarketplaceListingSchema,
})
const decodeFeedCache = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FeedCacheSchema),
)
const encodeFeedCache = Schema.encodeEffect(
  Schema.fromJsonString(FeedCacheSchema),
)

type FeedSource = {
  readonly id: string
  readonly label: string
  readonly address: string
  readonly personal: boolean
}

type FeedState = {
  readonly source: FeedSource
  readonly listing: MarketplaceListing | null
  readonly readAt: string | null
  readonly reachable: boolean | null
  readonly error: string | null
  readonly readThisRun: boolean
}

type Composition = {
  readonly plugins: ReadonlyArray<ProductDistributionPlugin>
  readonly declarations: Effect.Success<
    ReturnType<typeof resolvePluginHostDeclarations>
  >
}

function feedStatus(state: FeedState): ProductMarketplaceFeedStatus {
  return {
    id: state.source.id,
    label: state.listing?.displayName ?? state.source.label,
    address: state.source.address,
    personal: state.source.personal,
    lastReadAt: state.readAt,
    reachable: state.reachable,
    error: state.error,
  }
}

function addressOf(
  source: FeedSource,
):
  | { readonly _tag: "Located"; readonly address: URL }
  | { readonly _tag: "Refused"; readonly issue: string } {
  if (!URL.canParse(source.address))
    return {
      _tag: "Refused",
      issue: `${source.address} is not a marketplace address.`,
    }
  const address = new URL(source.address)
  const issue = marketplaceAddressIssue(address, {
    allowFolder: source.personal,
  })
  return issue === undefined
    ? { _tag: "Located", address }
    : { _tag: "Refused", issue }
}

function readListing(address: URL, timeout: Duration.Input) {
  return fetchBoundedBytes(address.href, MARKETPLACE_LISTING_MAXIMUM_BYTES, {
    followRedirects: address.protocol === "https:",
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        Effect.fail(new Error(`${address.href} did not answer in time.`)),
    }),
    Effect.flatMap((bytes) =>
      decodeMarketplaceListing(new TextDecoder().decode(bytes)).pipe(
        Effect.mapError(
          () => new Error(`${address.href} is not a plugin marketplace.`),
        ),
      ),
    ),
  )
}

export function withProductMarketplace(distribution: ProductDistribution) {
  return Effect.gen(function* () {
    const configured = (yield* Config.String(MARKETPLACE_CATALOG_URL_ENV).pipe(
      Config.withDefault(""),
    )).trim()
    const address = configured || distribution.marketplaceCatalogUrl || ""
    if (address === "") return distribution
    const fs = yield* FileSystem
    const path = yield* Path
    const crypto = yield* Crypto.Crypto
    const cacheRoot = path.join(
      outerRuntimeRoots(path).storeRoot,
      "marketplace",
    )
    const feedsRoot = path.join(cacheRoot, "feeds")
    const imagesRoot = path.join(cacheRoot, "images")
    const runtimePacksFile = yield* releaseServerRuntimePackProvisionsFile
    const downloader = yield* makePluginDownloader()
    const writes = yield* Semaphore.make(1)

    const shipped = () =>
      distribution.plugins.filter((plugin) => plugin.isDefault)
    const shippedIds = new Set(shipped().map((plugin) => plugin.pluginJson.id))
    const shippedAdapter = (adapter: { readonly pluginId: string }) =>
      shippedIds.has(adapter.pluginId)

    const sha256 = (text: string) =>
      crypto
        .digest("SHA-256", new TextEncoder().encode(text))
        .pipe(Effect.map(Hex.encode), Effect.orDie)
    const identity = currentRuntimeExecutableIdentity()
    const appStamp = yield* sha256(
      JSON.stringify({
        executable: identity.sha256,
        releaseVersion: identity.releaseVersion,
        shipped: shipped()
          .map((plugin) => plugin.integrity.artifactFingerprint)
          .sort(),
      }),
    )
    const stampFile = path.join(cacheRoot, APP_STAMP_FILE)
    const recordedStamp = yield* fs
      .readFileString(stampFile)
      .pipe(Effect.orElseSucceed(() => ""))
    const appChanged = yield* Ref.make(recordedStamp.trim() !== appStamp)

    const imageFile = (name: string) => path.join(imagesRoot, name)

    const keepImages = (listing: MarketplaceListing, catalog: URL) =>
      Effect.forEach(
        compatibleMarketplacePlugins(listing).plugins,
        (entry) =>
          Effect.gen(function* () {
            const image = Option.getOrUndefined(marketplaceImage(entry))
            if (
              image === undefined ||
              (yield* fs.exists(imageFile(image.name)))
            )
              return yield* Effect.void
            const address = new URL(image.name, catalog)
            const issue = pluginDownloadAddressIssue(catalog, address)
            if (issue !== undefined) return yield* Effect.fail(new Error(issue))
            const bytes = yield* fetchBoundedBytes(
              address.href,
              MARKETPLACE_IMAGE_MAXIMUM_BYTES,
              { followRedirects: address.protocol === "https:" },
            )
            const digest = yield* crypto
              .digest("SHA-256", bytes)
              .pipe(Effect.map(Hex.encode))
            if (bytes.byteLength !== image.bytes || digest !== image.sha256)
              return yield* Effect.fail(
                new Error(`${address.href} is not the listed image.`),
              )
            yield* fs.makeDirectory(imagesRoot, { recursive: true })
            const staged = `${imageFile(image.name)}.${yield* crypto.randomUUIDv4}.staged`
            yield* fs.writeFile(staged, bytes)
            return yield* fs.rename(staged, imageFile(image.name))
          }).pipe(
            Effect.catch((cause) =>
              Effect.logDebug(
                "A marketplace plugin's image could not be kept.",
                { pluginId: entry.pluginJson.id },
                cause,
              ),
            ),
          ),
        { concurrency: 8, discard: true },
      )

    const keepRuntimePackProvisions = (catalog: URL) =>
      Effect.gen(function* () {
        const document = releaseFeedOf(catalog.href).provisions
        const issue = pluginDownloadAddressIssue(catalog, document)
        if (issue !== undefined) return yield* Effect.fail(new Error(issue))
        const text = yield* fetchBoundedBytes(
          document.href,
          MAXIMUM_RUNTIME_PACKS_BYTES,
          { followRedirects: document.protocol === "https:" },
        ).pipe(
          Effect.map((bytes) => new TextDecoder().decode(bytes)),
          Effect.catch((cause) =>
            cause.message.includes("HTTP 404")
              ? Effect.succeed(
                  JSON.stringify({
                    schemaVersion: RELEASE_SERVER_RUNTIME_PACKS_SCHEMA_VERSION,
                    provisions: [],
                  }),
                )
              : Effect.fail(cause),
          ),
        )
        const listed = yield* decodeReleaseServerRuntimePacks(text)
        const provisions = yield* Effect.forEach(
          listed.provisions,
          (provision) => {
            const managedTargets = []
            for (const target of provision.managedTargets) {
              const source = resolvedRuntimePackSource(target.source, document)
              if (source === null) return Effect.succeed(Option.none())
              managedTargets.push({ ...target, source })
            }
            return validateRuntimePackProvision({
              ...provision,
              managedTargets,
            }).pipe(Effect.option)
          },
        )
        const file = runtimePacksFile
        yield* fs.makeDirectory(path.dirname(file), { recursive: true })
        const staged = `${file}.${yield* crypto.randomUUIDv4}.staged`
        yield* fs.writeFileString(
          staged,
          JSON.stringify(provisions.flatMap(Option.toArray)),
        )
        return yield* fs.rename(staged, file)
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The release server's runtime packs could not be read; the last ones read stay in use.",
            { address: catalog.href },
            cause,
          ),
        ),
      )

    const cacheFile = (source: FeedSource) =>
      path.join(feedsRoot, `${source.id}.json`)

    const cachedState = (source: FeedSource) =>
      Effect.gen(function* () {
        const cached = yield* fs
          .readFileString(cacheFile(source))
          .pipe(Effect.flatMap(decodeFeedCache), Effect.option)
        const fromCache =
          cached._tag === "Some" && cached.value.address === source.address
            ? cached.value
            : undefined
        return {
          source,
          listing: fromCache?.listing ?? null,
          readAt: fromCache?.readAt ?? null,
          reachable: null,
          error: null,
          readThisRun: false,
        } satisfies FeedState
      })

    const read = (
      state: FeedState,
      timeout: Duration.Input,
    ): Effect.Effect<FeedState> =>
      Effect.gen(function* () {
        const located = addressOf(state.source)
        if (located._tag === "Refused")
          return { ...state, reachable: false, error: located.issue }
        const listing = yield* readListing(located.address, timeout).pipe(
          Effect.result,
        )
        if (listing._tag === "Failure")
          return {
            ...state,
            reachable: false,
            error: listing.failure.message,
          }
        const readAt = new Date(yield* Clock.currentTimeMillis).toISOString()
        const binding = currentMarketplaceRuntimeBinding()
        const retained =
          compatibleMarketplacePlugins(listing.success, binding).plugins
            .length === 0 && state.listing !== null
            ? state.listing.plugins.filter((entry) =>
                sameRuntimeBinding(entry.binding, binding),
              )
            : []
        if (retained.length > 0)
          yield* Effect.logWarning(
            "The plugin marketplace moved past this Gateway's contract revision; keeping its last compatible plugin listings until this computer updates.",
            {
              address: state.source.address,
              retained: retained.length,
              gatewayContractRevision: binding.gatewayContractRevision,
            },
          )
        const keptListing: MarketplaceListing =
          retained.length === 0
            ? listing.success
            : {
                ...listing.success,
                plugins: [...listing.success.plugins, ...retained],
              }
        yield* fs.makeDirectory(feedsRoot, { recursive: true }).pipe(
          Effect.andThen(
            encodeFeedCache({
              schemaVersion: FEED_CACHE_SCHEMA_VERSION,
              address: state.source.address,
              readAt,
              listing: keptListing,
            }),
          ),
          Effect.flatMap((text) =>
            Effect.gen(function* () {
              const staged = `${cacheFile(state.source)}.${yield* crypto.randomUUIDv4}.staged`
              yield* fs.writeFileString(staged, text)
              yield* fs.rename(staged, cacheFile(state.source))
            }),
          ),
          Effect.catch((cause) =>
            Effect.logWarning(
              "The plugin marketplace could not be kept for offline starts.",
              { address: state.source.address },
              cause,
            ),
          ),
          Semaphore.withPermit(writes),
        )
        yield* keepImages(keptListing, located.address)
        if (!state.source.personal)
          yield* keepRuntimePackProvisions(located.address)
        return {
          ...state,
          listing: keptListing,
          readAt,
          reachable: true,
          error: null,
          readThisRun: true,
        }
      })

    const compose = (feeds: ReadonlyArray<FeedState>) =>
      Effect.gen(function* () {
        const plugins: Array<ProductDistributionPlugin> = []
        const taken = new Set(shippedIds)
        const packages = new Set(shipped().map((plugin) => plugin.packageName))
        const productIds = new Set(
          feeds
            .filter((feed) => !feed.source.personal)
            .flatMap(
              (feed) =>
                feed.listing?.plugins.map((entry) => entry.pluginJson.id) ?? [],
            ),
        )
        for (const feed of feeds) {
          if (feed.listing === null) continue
          const catalog = new URL(feed.source.address)
          const { plugins: compatible, unreadable } =
            compatibleMarketplacePlugins(feed.listing)
          if (unreadable.length > 0)
            yield* Effect.logWarning(
              "The plugin marketplace lists builds this Gateway cannot read.",
              { address: feed.source.address, plugins: unreadable },
            )
          for (const entry of compatible) {
            const id = entry.pluginJson.id
            if (
              taken.has(id) ||
              packages.has(entry.packageName) ||
              (feed.source.personal && productIds.has(id)) ||
              !URL.canParse(entry.downloadUrl, catalog)
            )
              continue
            const download = new URL(entry.downloadUrl, catalog)
            const issue = pluginDownloadAddressIssue(catalog, download)
            if (issue !== undefined) {
              yield* Effect.logWarning(
                "The plugin marketplace lists a build at a refused address.",
                { address: feed.source.address, pluginId: id, issue },
              )
              continue
            }
            taken.add(id)
            packages.add(entry.packageName)
            plugins.push({
              packageName: entry.packageName,
              isDefault: false,
              sourceRoot: downloader.sourceRootOf(
                entry.integrity.artifactFingerprint,
              ),
              pluginJson: entry.pluginJson,
              contributions: entry.contributions,
              integrity: entry.integrity,
              bundleManifest: entry.bundleManifest,
              downloadUrl: download.href,
              ...Option.match(marketplaceImage(entry), {
                onNone: () => ({}),
                onSome: (image) => ({
                  marketplaceImageFile: imageFile(image.name),
                }),
              }),
              marketplace: {
                id: feed.source.id,
                personal: feed.source.personal,
              },
            })
          }
        }
        const officialPlugins = plugins.filter(
          (plugin) => plugin.marketplace?.personal !== true,
        )
        const personalPlugins = plugins.filter(
          (plugin) => plugin.marketplace?.personal === true,
        )
        const claimedOperationAdapters = new Set(
          distribution.credentialOperationAdapters
            .filter(shippedAdapter)
            .map((adapter) => adapter.adapterId),
        )
        const claimedHttpAdapters = new Set(
          distribution.credentialHttpAdapters
            .filter(shippedAdapter)
            .map((adapter) => adapter.adapterId),
        )
        const acceptedOperationAdapters: Array<
          Composition["declarations"]["credentialOperationAdapters"][number]
        > = []
        const acceptedHttpAdapters: Array<
          Composition["declarations"]["credentialHttpAdapters"][number]
        > = []
        for (const candidate of [...officialPlugins, ...personalPlugins]) {
          const resolved = yield* resolvePluginHostDeclarations([
            candidate,
          ]).pipe(Effect.option)
          if (Option.isNone(resolved)) {
            yield* Effect.logWarning(
              "A marketplace plugin's credential adapters were refused.",
              { pluginId: candidate.pluginJson.id },
            )
            continue
          }
          const collides =
            resolved.value.credentialOperationAdapters.some((a) =>
              claimedOperationAdapters.has(a.adapterId),
            ) ||
            resolved.value.credentialHttpAdapters.some((a) =>
              claimedHttpAdapters.has(a.adapterId),
            )
          if (collides) {
            yield* Effect.logWarning(
              "A marketplace plugin's credential adapters collided with an existing adapter and were skipped.",
              { pluginId: candidate.pluginJson.id },
            )
            continue
          }
          for (const a of resolved.value.credentialOperationAdapters) {
            claimedOperationAdapters.add(a.adapterId)
            acceptedOperationAdapters.push(a)
          }
          for (const a of resolved.value.credentialHttpAdapters) {
            claimedHttpAdapters.add(a.adapterId)
            acceptedHttpAdapters.push(a)
          }
        }
        const declarations: Composition["declarations"] = {
          credentialOperationAdapters: acceptedOperationAdapters,
          credentialHttpAdapters: acceptedHttpAdapters,
        }
        return { plugins, declarations } satisfies Composition
      })

    const productFeed: FeedSource = {
      id: distribution.identity.id,
      label: distribution.identity.name,
      address,
      personal: false,
    }
    const feeds = yield* Ref.make<ReadonlyArray<FeedState>>([
      yield* cachedState(productFeed),
    ])
    const startFeeds = yield* Ref.get(feeds)
    if (
      (yield* Ref.get(appChanged)) ||
      startFeeds.some((feed) => feed.listing === null)
    )
      yield* Ref.set(
        feeds,
        yield* Effect.forEach(
          startFeeds,
          (feed) => read(feed, START_READ_TIMEOUT),
          {
            concurrency: "unbounded",
          },
        ),
      )
    let composition = yield* compose(yield* Ref.get(feeds))
    const refreshes = yield* Semaphore.make(1)
    const refreshed = yield* PubSub.sliding<void>(1)
    const replaceFeeds = (next: ReadonlyArray<FeedState>) =>
      Effect.gen(function* () {
        const nextComposition = yield* compose(next)
        yield* Ref.set(feeds, next)
        composition = nextComposition
        yield* PubSub.publish(refreshed, undefined)
        return next.map(feedStatus)
      })

    const refresh = Effect.gen(function* () {
      const read_ = yield* Effect.forEach(
        yield* Ref.get(feeds),
        (feed) => read(feed, READ_TIMEOUT),
        { concurrency: "unbounded" },
      )
      return yield* replaceFeeds(read_)
    }).pipe(Semaphore.withPermit(refreshes))

    const personalSource = (address: string) =>
      sha256(address).pipe(
        Effect.map(
          (digest): FeedSource => ({
            id: `personal-${digest.slice(0, 16)}`,
            label: address,
            address,
            personal: true,
          }),
        ),
      )

    const setPersonal = (addresses: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const held = yield* Ref.get(feeds)
        const wanted = yield* Effect.forEach(
          [...new Set(addresses)],
          personalSource,
        )
        const next: Array<FeedState> = held.filter(
          (feed) => !feed.source.personal,
        )
        const added: Array<FeedState> = []
        for (const source of wanted) {
          const kept = held.find((feed) => feed.source.id === source.id)
          if (kept !== undefined) next.push(kept)
          else added.push(yield* cachedState(source))
        }
        const read_ = yield* Effect.forEach(
          added,
          (feed) => read(feed, READ_TIMEOUT),
          { concurrency: "unbounded" },
        )
        return yield* replaceFeeds([...next, ...read_])
      }).pipe(Semaphore.withPermit(refreshes))

    const marketplace: ProductMarketplace = {
      refreshed,
      setPersonal,
      feeds: Ref.get(feeds).pipe(
        Effect.map((states) => states.map(feedStatus)),
      ),
      refresh,
      appUpdateReady: Effect.gen(function* () {
        if (!(yield* Ref.get(appChanged))) return false
        return (yield* Ref.get(feeds)).some(
          (feed) => !feed.source.personal && feed.readThisRun,
        )
      }),
      markAppCurrent: fs.makeDirectory(cacheRoot, { recursive: true }).pipe(
        Effect.andThen(fs.writeFileString(stampFile, appStamp)),
        Effect.andThen(Ref.set(appChanged, false)),
        Effect.catch((cause) =>
          Effect.logWarning(
            "The app's plugin update stamp could not be kept.",
            cause,
          ),
        ),
      ),
    }

    const resolveShipped = distribution.resolvePluginArtifact
    const composed: ProductDistribution = {
      ...distribution,
      plugins: [],
      credentialOperationAdapters: [],
      credentialHttpAdapters: [],
      resolvePluginArtifact: (plugin) =>
        plugin.marketplace !== undefined
          ? downloader.resolve(plugin)
          : resolveShipped === undefined
            ? Effect.succeed(plugin)
            : resolveShipped(plugin),
      marketplace,
    }
    return Object.defineProperties(composed, {
      plugins: {
        enumerable: true,
        get: () => [...shipped(), ...composition.plugins],
      },
      credentialOperationAdapters: {
        enumerable: true,
        get: () => [
          ...distribution.credentialOperationAdapters.filter(shippedAdapter),
          ...composition.declarations.credentialOperationAdapters,
        ],
      },
      credentialHttpAdapters: {
        enumerable: true,
        get: () => [
          ...distribution.credentialHttpAdapters.filter(shippedAdapter),
          ...composition.declarations.credentialHttpAdapters,
        ],
      },
    })
  })
}

const GITHUB_REPOSITORY =
  /^(?:(?:https:\/\/)?(?:www\.)?github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/u

export function resolveMarketplaceAddress(input: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const text = input.trim()
    if (text.startsWith("/") || text.startsWith("file://")) {
      if (text.startsWith("file://") && !URL.canParse(text)) {
        return yield* Effect.fail(
          new Error(`${text} is not a valid file:// marketplace address.`),
        )
      }
      const named = text.startsWith("file://")
        ? yield* path.fromFileUrl(new URL(text))
        : text
      const candidates = named.endsWith(".json")
        ? [named]
        : [
            path.join(named, "plugins", "marketplace.json"),
            path.join(named, "marketplace.json"),
          ]
      for (const candidate of candidates)
        if (yield* fs.exists(candidate))
          return (yield* path.toFileUrl(candidate)).href
      return yield* Effect.fail(
        new Error(
          `${named} has no marketplace.json, in itself or in its plugins folder.`,
        ),
      )
    }
    const repository = GITHUB_REPOSITORY.exec(text)
    if (repository !== null)
      return `https://raw.githubusercontent.com/${repository[1]}/${repository[2]}/HEAD/plugins/marketplace.json`
    if (!URL.canParse(text))
      return yield* Effect.fail(
        new Error(
          `${text} is not a marketplace address: give a URL, a GitHub repository as owner/name, or a folder's full path.`,
        ),
      )
    const named = new URL(text)
    const address = named.pathname.endsWith(".json")
      ? named
      : new URL(
          "plugins/marketplace.json",
          named.href.endsWith("/") ? named : `${named.href}/`,
        )
    const issue = marketplaceAddressIssue(address)
    if (issue !== undefined) return yield* Effect.fail(new Error(issue))
    return address.href
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
    ),
  )
}
