import { createHash } from "node:crypto"
import { normalizeRuntimePort } from "@outer/gate/http"
import {
  COMPUTER_ADDRESSES_MAXIMUM,
  type ComputerAddressesPayload,
  type ComputerAddressRouteKind,
  type ComputerAddressTrust,
} from "@outer/gate/contracts/computer-addresses"
import { canonicalJson } from "@outer/utils/canonical-json"
import type { PhoneRoute } from "@outer/gate/contracts/computer-pairing"
import {
  type Cause,
  Config,
  Context,
  Effect,
  Option,
  Queue,
  type Scope,
  Stream,
} from "effect"
import {
  isLoopbackHostname,
  isWildcardBind,
} from "#outer/computers/network-address"

export type { ComputerAddressTrust } from "@outer/gate/contracts/computer-addresses"

export type ComputerAddress = {
  readonly url: string
  readonly label: string
  readonly trust: ComputerAddressTrust
  readonly routeKind: ComputerAddressRouteKind | null
  readonly advertised: boolean
  readonly optionId: string | null
  readonly certificateSha256: string | null
}

export type ComputerAddressFeed = {
  readonly set: (
    addresses: ReadonlyArray<ComputerAddress>,
  ) => Effect.Effect<void>
}

type ComputerAddressesApi = {
  readonly current: Effect.Effect<ReadonlyArray<ComputerAddress>>
  readonly snapshot: () => ReadonlyArray<ComputerAddress>
  readonly changes: Stream.Stream<ReadonlyArray<ComputerAddress>>
  readonly feed: Effect.Effect<ComputerAddressFeed, never, Scope.Scope>
}

type AddressWatcher = Queue.Queue<ReadonlyArray<ComputerAddress>, Cause.Done>

function sameAddresses(
  left: ReadonlyArray<ComputerAddress>,
  right: ReadonlyArray<ComputerAddress>,
) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function makeComputerAddresses(): ComputerAddressesApi {
  const feeds = new Map<number, ReadonlyArray<ComputerAddress>>()
  const watchers = new Set<AddressWatcher>()
  let nextFeed = 0
  const snapshot = () => [...feeds.values()].flat()
  const publish = () => {
    const addresses = snapshot()
    for (const watcher of watchers) Queue.offerUnsafe(watcher, addresses)
  }
  const openFeed = Effect.sync(() => {
    const key = nextFeed
    nextFeed += 1
    feeds.set(key, [])
    return key
  })
  const closeFeed = (key: number) =>
    Effect.sync(() => {
      const fed = feeds.get(key)
      feeds.delete(key)
      if (fed !== undefined && fed.length > 0) publish()
    })
  const setFeed = (key: number, addresses: ReadonlyArray<ComputerAddress>) =>
    Effect.sync(() => {
      const fed = feeds.get(key)
      if (fed === undefined || sameAddresses(fed, addresses)) return
      feeds.set(key, addresses)
      publish()
    })
  return {
    current: Effect.sync(snapshot),
    snapshot,
    changes: Stream.callback<ReadonlyArray<ComputerAddress>>(
      (queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            watchers.add(queue)
            Queue.offerUnsafe(queue, snapshot())
          }),
          () =>
            Effect.sync(() => {
              watchers.delete(queue)
            }),
        ),
      { bufferSize: 1, strategy: "sliding" },
    ),
    feed: Effect.acquireRelease(openFeed, closeFeed).pipe(
      Effect.map((key) => ({
        set: (addresses: ReadonlyArray<ComputerAddress>) =>
          setFeed(key, addresses),
      })),
    ),
  }
}

export const ComputerAddresses = Context.Reference<ComputerAddressesApi>(
  "@outer/distro/ComputerAddresses",
  { defaultValue: makeComputerAddresses },
)

type ConfiguredListen =
  | { readonly kind: "none" }
  | { readonly kind: "host"; readonly host: string; readonly port: number }
  | {
      readonly kind: "wildcard"
      readonly port: number
      readonly networkAddress: Option.Option<string>
    }

type ConfiguredAddressSettings = {
  readonly networkName: Option.Option<string>
  readonly listen: ConfiguredListen
  readonly publicBaseUrl: Option.Option<URL>
}

function configuredText(name: string) {
  return Config.String(name).pipe(
    Config.option,
    Effect.map(Option.map((value) => value.trim())),
    Effect.map(Option.filter((value) => value.length > 0)),
    Effect.orElseSucceed(() => Option.none<string>()),
  )
}

function httpUrl(text: string): Option.Option<URL> {
  if (!URL.canParse(text)) return Option.none()
  const url = new URL(text)
  return url.protocol === "http:" || url.protocol === "https:"
    ? Option.some(url)
    : Option.none()
}

function networkNameUrl(name: string) {
  return httpUrl(/^https?:\/\//iu.test(name) ? name : `https://${name}`)
}

function hostForUrl(host: string) {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host
}

const configuredAddressSettings = Effect.gen(function* () {
  const host = Option.getOrElse(
    yield* configuredText("OUTER_GATEWAY_HOST"),
    () => "127.0.0.1",
  ).toLowerCase()
  const port = Option.map(
    yield* configuredText("OUTER_GATEWAY_PORT"),
    normalizeRuntimePort,
  )
  const networkAddress = yield* configuredText("OUTER_NETWORK_ADDRESS")
  const listen: ConfiguredListen =
    Option.isNone(port) || port.value === 0 || isLoopbackHostname(host)
      ? { kind: "none" }
      : isWildcardBind(host)
        ? { kind: "wildcard", port: port.value, networkAddress }
        : { kind: "host", host, port: port.value }
  return {
    networkName: yield* configuredText("OUTER_NETWORK_HOSTNAME"),
    listen,
    publicBaseUrl: Option.flatMap(
      yield* configuredText("OUTER_GATEWAY_PUBLIC_BASE_URL"),
      httpUrl,
    ),
  } satisfies ConfiguredAddressSettings
})

function listenedHosts(listen: ConfiguredListen) {
  if (listen.kind === "none") return []
  if (listen.kind === "host") return [listen.host]
  return Option.toArray(listen.networkAddress)
}

function configuredAddress(
  url: URL,
  label: string,
  routeKind: ComputerAddressRouteKind,
  advertised: boolean,
): ComputerAddress {
  return {
    url: url.origin,
    label,
    trust: url.protocol === "https:" ? "public-certificate" : "none",
    routeKind,
    advertised,
    optionId: null,
    certificateSha256: null,
  }
}

function configuredAddresses(
  settings: ConfiguredAddressSettings,
): ReadonlyArray<ComputerAddress> {
  const port = settings.listen.kind === "none" ? 0 : settings.listen.port
  return [
    ...Option.toArray(settings.networkName).flatMap((name) =>
      Option.toArray(networkNameUrl(name)).map((url) =>
        configuredAddress(url, name, "private-network", true),
      ),
    ),
    ...listenedHosts(settings.listen).flatMap((host) =>
      Option.toArray(httpUrl(`http://${hostForUrl(host)}:${port}`)).map((url) =>
        configuredAddress(url, url.host, "private-network", false),
      ),
    ),
    ...Option.toArray(settings.publicBaseUrl).map((url) =>
      configuredAddress(url, url.host, "public", false),
    ),
  ]
}

export const feedConfiguredComputerAddresses: Effect.Effect<
  void,
  never,
  Scope.Scope
> = Effect.gen(function* () {
  const settings = yield* configuredAddressSettings
  const feed = yield* (yield* ComputerAddresses).feed
  yield* feed.set(configuredAddresses(settings))
})

const CONFIGURED_ADDRESS_OPTION_ID = "core"

export type ComputerAddressEntry = ComputerAddressesPayload["addresses"][number]

function originOf(url: string) {
  return URL.canParse(url) ? new URL(url).origin : undefined
}

export function computerAddressEntries(
  addresses: ReadonlyArray<ComputerAddress>,
): ReadonlyArray<ComputerAddressEntry> {
  const entries = new Map<string, ComputerAddressEntry>()
  for (const address of addresses) {
    const url = originOf(address.url)
    if (!address.advertised || url === undefined || entries.has(url)) continue
    entries.set(url, {
      url,
      optionId: address.optionId ?? CONFIGURED_ADDRESS_OPTION_ID,
      label: address.label,
      trust: address.trust,
      routeKind: address.routeKind ?? "public",
    })
  }
  return [...entries.values()]
    .toSorted(
      (left, right) =>
        left.url.localeCompare(right.url) ||
        left.optionId.localeCompare(right.optionId),
    )
    .slice(0, COMPUTER_ADDRESSES_MAXIMUM)
}

export function computerAddressListDigest(
  entries: ReadonlyArray<ComputerAddressEntry>,
  certificateSha256: string | null,
) {
  return createHash("sha256")
    .update(canonicalJson({ entries, certificateSha256 }))
    .digest("hex")
}

export function computerAddressesDigest(
  addresses: ReadonlyArray<ComputerAddress>,
) {
  const certificateSha256 =
    addresses.find(
      (address) =>
        address.advertised &&
        address.trust === "pinned-certificate" &&
        address.certificateSha256 !== null,
    )?.certificateSha256 ?? null
  return computerAddressListDigest(
    computerAddressEntries(addresses),
    certificateSha256,
  )
}

export function advertisedAddress(addresses: ReadonlyArray<ComputerAddress>) {
  return Option.fromNullishOr(addresses.find((address) => address.advertised))
}

const PHONE_ROUTE_ORDER: ReadonlyArray<ComputerAddressRouteKind> = [
  "tailnet",
  "cloudflare-mesh",
  "private-network",
  "local",
  "public",
]

function bareHostname(hostname: string) {
  return hostname.toLowerCase().replace(/^\[|\]$/gu, "")
}

function requestRoute(
  addresses: ReadonlyArray<ComputerAddress>,
  requestOrigin: string | null,
) {
  if (requestOrigin === null || !URL.canParse(requestOrigin)) return []
  const url = new URL(requestOrigin)
  const hostname = bareHostname(url.hostname)
  const listed = addresses.find(
    (address) =>
      URL.canParse(address.url) &&
      bareHostname(new URL(address.url).hostname) === hostname &&
      address.routeKind !== null,
  )
  return [
    {
      url: url.origin,
      routeKind: listed?.routeKind ?? ("public" as const),
    },
  ]
}

export function phoneRoutes(
  addresses: ReadonlyArray<ComputerAddress>,
  requestOrigin: string | null,
): ReadonlyArray<PhoneRoute> {
  const routes = new Map<string, ComputerAddressRouteKind>()
  for (const { url, routeKind } of [
    ...addresses.filter((address) => address.trust !== "pinned-certificate"),
    ...requestRoute(addresses, requestOrigin),
  ]) {
    if (
      !URL.canParse(url) ||
      isLoopbackHostname(new URL(url).hostname) ||
      routes.has(url)
    )
      continue
    if (routeKind !== null) routes.set(url, routeKind)
  }
  return [...routes]
    .map(([origin, kind]) => ({ kind, origin }))
    .toSorted(
      (left, right) =>
        PHONE_ROUTE_ORDER.indexOf(left.kind) -
        PHONE_ROUTE_ORDER.indexOf(right.kind),
    )
}
