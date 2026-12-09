import * as BunFileSystem from "@effect/platform-bun/BunFileSystem"
import * as BunPath from "@effect/platform-bun/BunPath"
import * as NodeCrypto from "@outer/utils/node-crypto"
import { Effect, Layer, Option } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  fetchBoundedBytes,
  makePluginDownloader,
} from "#outer/distribution/downloadable-plugin"
import {
  compatibleMarketplacePlugins,
  decodeMarketplaceListing,
  MARKETPLACE_LISTING_MAXIMUM_BYTES,
  marketplaceAddressIssue,
  pluginDownloadAddressIssue,
} from "#outer/distribution/hosted-marketplace"
import {
  configuredProductDistribution,
  type ProductDistribution,
  type ProductDistributionPlugin,
} from "#outer/distribution/product-distribution"
import { isCompiledRuntimeExecutable } from "#outer/runtime-executable/identity"

type AdapterDeclaringPlugin = Pick<ProductDistributionPlugin, "contributions">

const declaresAdapter = (id: string) => (plugin: AdapterDeclaringPlugin) =>
  plugin.contributions.contributes.scriptedModelAdapters?.some(
    (adapter) => adapter.id === id,
  ) === true

const marketplacePluginDeclaring = (input: {
  readonly id: string
  readonly address: string
}) =>
  Effect.gen(function* () {
    if (!URL.canParse(input.address))
      return yield* Effect.fail(
        `${input.address} is not a marketplace address.`,
      )
    const catalog = new URL(input.address)
    const addressIssue = marketplaceAddressIssue(catalog)
    if (addressIssue !== undefined) return yield* Effect.fail(addressIssue)
    const listing = yield* fetchBoundedBytes(
      catalog.href,
      MARKETPLACE_LISTING_MAXIMUM_BYTES,
      { followRedirects: catalog.protocol === "https:" },
    ).pipe(
      Effect.timeout("30 seconds"),
      Effect.flatMap((bytes) =>
        decodeMarketplaceListing(new TextDecoder().decode(bytes)),
      ),
      Effect.mapError(
        () => `The plugin marketplace ${catalog.href} could not be read.`,
      ),
    )
    const entry = compatibleMarketplacePlugins(listing).plugins.find(
      declaresAdapter(input.id),
    )
    if (entry === undefined) return Option.none<ProductDistributionPlugin>()
    if (!URL.canParse(entry.downloadUrl, catalog))
      return yield* Effect.fail(
        `The plugin marketplace lists ${entry.pluginJson.id} at ${entry.downloadUrl}, which is not an address.`,
      )
    const download = new URL(entry.downloadUrl, catalog)
    const downloadIssue = pluginDownloadAddressIssue(catalog, download)
    if (downloadIssue !== undefined) return yield* Effect.fail(downloadIssue)
    return Option.some<ProductDistributionPlugin>({
      packageName: entry.packageName,
      isDefault: false,
      sourceRoot: "",
      pluginJson: entry.pluginJson,
      contributions: entry.contributions,
      integrity: entry.integrity,
      bundleManifest: entry.bundleManifest,
      downloadUrl: download.href,
    })
  })

const productPluginDeclaring = (id: string) =>
  Effect.gen(function* () {
    if (!isCompiledRuntimeExecutable())
      return {
        plugin: Option.none<ProductDistributionPlugin>(),
        marketplaceCatalogUrl: undefined,
      }
    const distribution: ProductDistribution =
      yield* configuredProductDistribution()
    return {
      plugin: Option.fromUndefinedOr(
        distribution.plugins.find(declaresAdapter(id)),
      ),
      marketplaceCatalogUrl: distribution.marketplaceCatalogUrl ?? undefined,
    }
  })

export const scriptedModelAdapterPluginRoot = (input: {
  readonly id: string
  readonly marketplace: string | undefined
  readonly downloads: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const downloader = yield* makePluginDownloader(undefined, input.downloads)
    const product = yield* productPluginDeclaring(input.id)
    if (Option.isSome(product.plugin)) {
      const plugin = product.plugin.value
      if (plugin.downloadUrl !== undefined)
        return Option.some((yield* downloader.resolve(plugin)).sourceRoot)
      if (yield* fs.exists(path.join(plugin.sourceRoot, "contributions.json")))
        return Option.some(plugin.sourceRoot)
    }
    const address = input.marketplace ?? product.marketplaceCatalogUrl
    if (address === undefined) return Option.none<string>()
    const listed = yield* marketplacePluginDeclaring({ id: input.id, address })
    if (Option.isNone(listed)) return Option.none<string>()
    const resolved = yield* downloader.resolve(listed.value)
    return Option.some(resolved.sourceRoot)
  }).pipe(
    Effect.mapError((failure) =>
      typeof failure === "string" ? failure : failure.message,
    ),
    Effect.provide(
      Layer.mergeAll(BunFileSystem.layer, BunPath.layer, NodeCrypto.layer),
    ),
  )
