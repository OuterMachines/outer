import { CONTRACT_PLUGIN_REVISION } from "@outer/gate/contracts/contract-revision"
import { INVOCATION_RUNTIME_PROTOCOL_VERSION } from "@outer/invocation-runtime-protocol"
import { Option, Schema } from "effect"
import type { ProductDistributionPlugin } from "#outer/distribution/product-distribution"
import {
  BundleManifestSchema,
  PluginArtifactManifestSchema,
  PluginContributionsSchema,
  PluginIntegritySchema,
} from "#outer/plugins/artifact-schemas"

export const PLUGIN_MARKETPLACE_SCHEMA_VERSION =
  "outer.plugin-marketplace.v1" as const
export const PLUGIN_MARKETPLACE_FILE = "marketplace.json" as const
export const MARKETPLACE_LISTING_MAXIMUM_BYTES = 16 * 1024 * 1024
const PLUGIN_ARTIFACT_VALIDATOR_VERSION =
  "outer.plugin-artifact-validator.v2" as const
const PLUGIN_ARTIFACT_POLICY_VERSION =
  "outer.plugin-artifact-policy.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const MarketplaceRuntimeBindingSchema = Schema.Struct({
  validatorVersion: NonEmptyStringSchema,
  policyVersion: NonEmptyStringSchema,
  invocationRuntimeProtocolVersion: Schema.Number,
  gatewayContractRevision: Schema.Number,
})
export type MarketplaceRuntimeBinding =
  typeof MarketplaceRuntimeBindingSchema.Type

export const MarketplacePluginSchema = Schema.Struct({
  packageName: NonEmptyStringSchema,
  pluginJson: PluginArtifactManifestSchema,
  contributions: PluginContributionsSchema,
  integrity: PluginIntegritySchema,
  bundleManifest: BundleManifestSchema,
  downloadUrl: NonEmptyStringSchema,
  binding: MarketplaceRuntimeBindingSchema,
  publishedAt: NonEmptyStringSchema,
})
export type MarketplacePlugin = typeof MarketplacePluginSchema.Type

const MarketplaceListedEntrySchema = Schema.StructWithRest(
  Schema.Struct({
    pluginJson: Schema.StructWithRest(
      Schema.Struct({ id: NonEmptyStringSchema }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
    integrity: Schema.StructWithRest(
      Schema.Struct({ artifactFingerprint: NonEmptyStringSchema }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
    downloadUrl: NonEmptyStringSchema,
    binding: MarketplaceRuntimeBindingSchema,
    publishedAt: NonEmptyStringSchema,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)
export type MarketplaceListedEntry = typeof MarketplaceListedEntrySchema.Type

export const MarketplaceListingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PLUGIN_MARKETPLACE_SCHEMA_VERSION),
  displayName: NonEmptyStringSchema,
  sources: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Array(NonEmptyStringSchema)),
  ),
  plugins: Schema.Array(MarketplaceListedEntrySchema),
})
export type MarketplaceListing = typeof MarketplaceListingSchema.Type

export const decodeMarketplaceListing = Schema.decodeUnknownEffect(
  Schema.fromJsonString(MarketplaceListingSchema),
)

const decodeEntry = Schema.decodeUnknownOption(MarketplacePluginSchema, {
  onExcessProperty: "error",
})
const encodeEntry = Schema.encodeSync(MarketplacePluginSchema)
const decodeListedEntry = Schema.decodeUnknownSync(MarketplaceListedEntrySchema)

export function sameRuntimeBinding(
  left: MarketplaceRuntimeBinding,
  right: MarketplaceRuntimeBinding,
) {
  return (
    left.validatorVersion === right.validatorVersion &&
    left.policyVersion === right.policyVersion &&
    left.invocationRuntimeProtocolVersion ===
      right.invocationRuntimeProtocolVersion &&
    left.gatewayContractRevision === right.gatewayContractRevision
  )
}

export function currentMarketplaceRuntimeBinding(): MarketplaceRuntimeBinding {
  return {
    validatorVersion: PLUGIN_ARTIFACT_VALIDATOR_VERSION,
    policyVersion: PLUGIN_ARTIFACT_POLICY_VERSION,
    invocationRuntimeProtocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
    gatewayContractRevision: CONTRACT_PLUGIN_REVISION,
  }
}

export function marketplaceArchiveName(artifactFingerprint: string) {
  return `plugin-${artifactFingerprint}.tar.gz`
}

export function marketplacePluginEntry(input: {
  readonly plugin: ProductDistributionPlugin
  readonly binding: MarketplaceRuntimeBinding
  readonly publishedAt: string
}): MarketplacePlugin {
  return {
    packageName: input.plugin.packageName,
    pluginJson: input.plugin.pluginJson,
    contributions: input.plugin.contributions,
    integrity: input.plugin.integrity,
    bundleManifest: input.plugin.bundleManifest,
    downloadUrl: marketplaceArchiveName(
      input.plugin.integrity.artifactFingerprint,
    ),
    binding: input.binding,
    publishedAt: input.publishedAt,
  }
}

function previouslyPublishedBinding(
  entries: ReadonlyArray<MarketplaceListedEntry>,
  binding: MarketplaceRuntimeBinding,
) {
  return entries
    .filter((entry) => !sameRuntimeBinding(entry.binding, binding))
    .reduce<MarketplaceListedEntry | undefined>(
      (newest, entry) =>
        newest === undefined || newest.publishedAt < entry.publishedAt
          ? entry
          : newest,
      undefined,
    )?.binding
}

export function mergeMarketplaceListing(input: {
  readonly existing: MarketplaceListing | null
  readonly displayName: string
  readonly source: string
  readonly binding: MarketplaceRuntimeBinding
  readonly published: ReadonlyArray<MarketplacePlugin>
}): MarketplaceListing {
  const key = (entry: MarketplaceListedEntry) =>
    `${entry.pluginJson.id}\u0000${JSON.stringify(entry.binding)}`
  const publishedIds = new Set(
    input.published.map((plugin) => plugin.pluginJson.id),
  )
  const retired = new Set(
    (input.existing?.sources?.[input.source] ?? []).filter(
      (id) => !publishedIds.has(id),
    ),
  )
  const listed = input.existing?.plugins ?? []
  const previousBinding = previouslyPublishedBinding(listed, input.binding)
  const kept = new Map<string, MarketplaceListedEntry>()
  for (const entry of listed)
    if (
      sameRuntimeBinding(entry.binding, input.binding)
        ? !retired.has(entry.pluginJson.id)
        : previousBinding !== undefined &&
          sameRuntimeBinding(entry.binding, previousBinding)
    )
      kept.set(key(entry), entry)
  for (const plugin of input.published) {
    const entry = decodeListedEntry(encodeEntry(plugin))
    if (
      kept.get(key(entry))?.integrity.artifactFingerprint ===
      entry.integrity.artifactFingerprint
    )
      continue
    kept.set(key(entry), entry)
  }
  return {
    schemaVersion: PLUGIN_MARKETPLACE_SCHEMA_VERSION,
    displayName: input.displayName,
    sources: {
      ...input.existing?.sources,
      [input.source]: [...publishedIds].sort(),
    },
    plugins: [...kept.values()].sort((left, right) =>
      `${left.pluginJson.id}\u0000${left.publishedAt}` <
      `${right.pluginJson.id}\u0000${right.publishedAt}`
        ? -1
        : 1,
    ),
  }
}

export function encodeMarketplaceListing(listing: MarketplaceListing) {
  return new TextEncoder().encode(`${JSON.stringify(listing)}\n`)
}

const MARKETPLACE_IMAGE_EXTENSIONS = new Set([
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".ico",
])
export const MARKETPLACE_IMAGE_MAXIMUM_BYTES = 512 * 1024

const decodeListedImage = Schema.decodeUnknownOption(
  Schema.Struct({
    pluginJson: Schema.Struct({ image: NonEmptyStringSchema }),
    integrity: Schema.Struct({
      files: Schema.Record(
        Schema.String,
        Schema.Struct({
          sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
          bytes: Schema.Number,
        }),
      ),
    }),
  }),
)

export function marketplaceImage(
  entry: Pick<MarketplaceListedEntry, "pluginJson" | "integrity">,
) {
  return Option.flatMap(
    decodeListedImage(entry),
    ({ pluginJson, integrity }) => {
      const relative = pluginJson.image.replace(/^\.\//u, "")
      const extension = /\.[a-z]+$/u.exec(relative.toLowerCase())?.[0]
      const file = integrity.files[relative]
      return file === undefined ||
        extension === undefined ||
        !MARKETPLACE_IMAGE_EXTENSIONS.has(extension) ||
        file.bytes > MARKETPLACE_IMAGE_MAXIMUM_BYTES
        ? Option.none()
        : Option.some({
            relative,
            sha256: file.sha256,
            bytes: file.bytes,
            name: `image-${file.sha256}${extension}`,
          })
    },
  )
}

export function marketplaceArchivesNamed(listing: MarketplaceListing) {
  return new Set(
    listing.plugins.flatMap((entry) => [
      entry.downloadUrl,
      ...Option.toArray(
        Option.map(marketplaceImage(entry), (image) => image.name),
      ),
    ]),
  )
}

export function compatibleMarketplacePlugins(
  listing: MarketplaceListing,
  binding: MarketplaceRuntimeBinding = currentMarketplaceRuntimeBinding(),
) {
  const newest = new Map<string, MarketplacePlugin>()
  const unreadable: Array<string> = []
  for (const listed of listing.plugins) {
    if (!sameRuntimeBinding(listed.binding, binding)) continue
    const entry = Option.getOrUndefined(decodeEntry(listed))
    if (entry === undefined) {
      unreadable.push(listed.pluginJson.id)
      continue
    }
    const held = newest.get(entry.pluginJson.id)
    if (held === undefined || held.publishedAt < entry.publishedAt)
      newest.set(entry.pluginJson.id, entry)
  }
  return { plugins: [...newest.values()], unreadable }
}

export const RELEASE_SERVER_RUNTIME_PACKS_SCHEMA_VERSION =
  "outer.release-server-runtime-packs.v1" as const

const RELEASE_FOLDER_CATALOG_SUFFIX = "/plugins/marketplace.json"
export const RUNTIME_PACK_PROVISIONS_INDEX = "provisions.json"

export function releaseFeedOf(catalog: string) {
  const address = new URL(catalog)
  const inReleaseFolder = address.pathname.endsWith(
    RELEASE_FOLDER_CATALOG_SUFFIX,
  )
  const packs = new URL(inReleaseFolder ? "../runtime-packs/" : "./", address)
  return {
    releaseFolder: inReleaseFolder ? new URL("../", address).href : undefined,
    packs,
    provisions: new URL(RUNTIME_PACK_PROVISIONS_INDEX, packs),
  }
}

export const MARKETPLACE_CATALOG_URL_ENV =
  "OUTER_MARKETPLACE_CATALOG_URL" as const

const PRIVATE_HTTP_ADDRESS_ISSUE =
  "A plain http:// marketplace address is allowed only on this computer's loopback or on a Tailscale address (100.64.0.0/10 or a *.ts.net name); use https:// anywhere else."

export function tailscaleIpv4(hostname: string) {
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u
    .exec(hostname)
    ?.slice(1)
    .map(Number)
  return (
    octets !== undefined &&
    octets.every((octet) => octet <= 255) &&
    octets[0] === 100 &&
    octets[1]! >= 64 &&
    octets[1]! <= 127
  )
}

export function privateMarketplaceHost(hostname: string) {
  const host = hostname.toLowerCase()
  return (
    host === "localhost" ||
    host === "[::1]" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(host) ||
    tailscaleIpv4(host) ||
    /^(?:[a-z0-9-]+\.)+ts\.net$/u.test(host)
  )
}

export function marketplaceAddressIssue(
  address: URL,
  options: { readonly allowFolder?: boolean } = {},
) {
  if (address.username || address.password)
    return "A marketplace address carries no user name or password."
  if (address.protocol === "https:") return undefined
  if (address.protocol === "http:")
    return privateMarketplaceHost(address.hostname)
      ? undefined
      : PRIVATE_HTTP_ADDRESS_ISSUE
  if (address.protocol === "file:" && options.allowFolder === true)
    return undefined
  return `${address.protocol} is not a marketplace address; use https://.`
}

export function pluginDownloadAddressIssue(catalog: URL, download: URL) {
  if (download.username || download.password)
    return "A plugin address carries no user name or password."
  if (download.protocol === "https:") return undefined
  if (download.protocol === "http:")
    return catalog.protocol === "http:" &&
      catalog.host === download.host &&
      privateMarketplaceHost(download.hostname)
      ? undefined
      : "A plain http:// plugin address must be on the same loopback or Tailscale host as its marketplace."
  if (download.protocol === "file:")
    return catalog.protocol === "file:" &&
      download.pathname.startsWith(
        catalog.pathname.slice(0, catalog.pathname.lastIndexOf("/") + 1),
      )
      ? undefined
      : "A plugin file must sit in its marketplace's folder."
  return `${download.protocol} is not a plugin address; use https://.`
}
