import { BunRuntime } from "@effect/platform-bun"
import { Effect, Option } from "effect"
import { LOCAL_RELEASE_FEED_PORT } from "#outer-desktop-local-update-feed"
import {
  findTailnetAddress,
  resolveLocalReleaseRoot,
} from "#outer-local-releases"
import {
  type LatestLink,
  startMockUpdateServer,
} from "#outer-mock-update-server"
import * as BunServices from "@outer/utils/bun-services"

const LATEST_LINKS: ReadonlyArray<LatestLink & { readonly label: string }> = [
  {
    label: "Mac (Apple silicon) disk image",
    paths: ["/Outer-latest-arm64.dmg", "/Outer-latest.dmg"],
    manifest: "local-mac.yml",
    extension: ".dmg",
  },
  {
    label: "Linux x64 AppImage",
    paths: ["/Outer-latest.AppImage", "/Outer-latest-x64.AppImage"],
    manifest: "local-linux.yml",
    extension: ".AppImage",
  },
  {
    label: "Linux arm64 AppImage",
    paths: ["/Outer-latest-arm64.AppImage"],
    manifest: "local-linux-arm64.yml",
    extension: ".AppImage",
  },
  {
    label: "Linux x64 .deb",
    paths: ["/Outer-latest-amd64.deb", "/Outer-latest-x64.deb"],
    manifest: "local-linux.yml",
    extension: ".deb",
  },
  {
    label: "Linux arm64 .deb",
    paths: ["/Outer-latest-arm64.deb"],
    manifest: "local-linux-arm64.yml",
    extension: ".deb",
  },
]

const latestLinkLines = (url: string) =>
  LATEST_LINKS.map((link) => {
    const [primary, ...others] = link.paths.map(
      (linkPath) => `${url}${linkPath.slice(1)}`,
    )
    return `Latest ${link.label}: ${primary}${others.length === 0 ? "" : ` (also ${others.join(", ")})`}`
  })

const tailscaleAddress = findTailnetAddress.pipe(
  Effect.flatMap(
    Option.match({
      onNone: () =>
        Effect.fail(
          new Error(
            "This computer has no Tailscale address (100.64.0.0/10). Start Tailscale, or run without --tailscale.",
          ),
        ),
      onSome: Effect.succeed,
    }),
  ),
)

BunRuntime.runMain(
  Effect.gen(function* () {
    const root = yield* resolveLocalReleaseRoot
    const server = yield* startMockUpdateServer({
      root,
      port: LOCAL_RELEASE_FEED_PORT,
      latestLinks: LATEST_LINKS,
    })
    const urls = [server.url]
    if (process.argv.slice(2).includes("--tailscale")) {
      const tailnet = yield* startMockUpdateServer({
        root,
        port: LOCAL_RELEASE_FEED_PORT,
        hostname: yield* tailscaleAddress,
        latestLinks: LATEST_LINKS,
      })
      urls.push(tailnet.url)
    }
    yield* Effect.log(
      [
        `Serving local Outer releases from ${server.root} at ${urls.join(" and ")}. Builds on the Local channel update from here while this runs.`,
        ...urls.flatMap((url) => [
          `Plugin marketplace: ${url}plugins/marketplace.json`,
          ...latestLinkLines(url),
        ]),
      ].join("\n"),
    )
    return yield* Effect.never
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
)
