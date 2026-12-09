import { Effect, Option } from "effect"

import { loopbackHost, tailscaleHost } from "#desktop-network-host"

export const LOCAL_RELEASE_FEED_PORT = 47100
export const LOCAL_RELEASE_FEED_URL = `http://127.0.0.1:${LOCAL_RELEASE_FEED_PORT}/`
export const RELEASE_SERVER_MARKETPLACE_PATH = "plugins/marketplace.json"

export const parseReleaseServerAddress = (value: string) =>
  Effect.gen(function* () {
    const url = yield* Effect.try({
      try: () => new URL(value.trim()),
      catch: () => new Error(`${value} is not a release server address.`),
    })
    const host = url.hostname.toLowerCase()
    if (url.username || url.password || url.search || url.hash)
      return yield* Effect.fail(
        new Error(
          "A release server address carries no user name, password, query or fragment.",
        ),
      )
    if (
      url.protocol !== "https:" &&
      !(url.protocol === "http:" && (loopbackHost(host) || tailscaleHost(host)))
    )
      return yield* Effect.fail(
        new Error(
          "A plain http:// release server must be this computer or a Tailscale address (100.64.0.0/10 or a *.ts.net name); use https:// anywhere else.",
        ),
      )
    url.pathname = `${url.pathname.replace(/\/$/u, "")}/`
    return url.href
  })

export const LOCAL_RELEASE_ROOT_FOLDER = "outer-local-releases"
export const TAILNET_IPV4_PATTERN =
  /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/u

export const tailnetReleaseServerAddress = (address: string) =>
  `http://${address}:${LOCAL_RELEASE_FEED_PORT}/`

export const defaultReleaseServerAddress = (input: {
  readonly builtOnTailnetAddress: string | undefined
  readonly holdsReleaseFeed: boolean
}) =>
  input.holdsReleaseFeed || input.builtOnTailnetAddress === undefined
    ? LOCAL_RELEASE_FEED_URL
    : Option.getOrElse(
        Effect.runSync(
          Effect.option(
            parseReleaseServerAddress(
              tailnetReleaseServerAddress(input.builtOnTailnetAddress),
            ),
          ),
        ),
        () => LOCAL_RELEASE_FEED_URL,
      )

export const releaseServerMarketplaceCatalog = (address: string) =>
  new URL(RELEASE_SERVER_MARKETPLACE_PATH, address).href

export const resolveLocalDesktopUpdateFeed = (
  environment: Readonly<Record<string, string | undefined>>,
) =>
  Effect.gen(function* () {
    const explicitUrl = environment.OUTER_DESKTOP_UPDATE_URL?.trim()
    if (!explicitUrl && environment.OUTER_DESKTOP_MOCK_UPDATES !== "1") {
      return undefined
    }
    const source =
      explicitUrl ||
      `http://127.0.0.1:${environment.OUTER_DESKTOP_MOCK_UPDATE_SERVER_PORT?.trim() || "3000"}/`
    const url = yield* Effect.try({
      try: () => new URL(source),
      catch: () => new Error("The local desktop update feed URL is invalid."),
    })
    if (
      url.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return yield* Effect.fail(
        new Error(
          "The local desktop update feed must be a loopback HTTP URL without credentials, query, or fragment.",
        ),
      )
    }
    url.pathname = `${url.pathname.replace(/\/$/, "")}/`
    return url.href
  })
