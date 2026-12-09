import { GatewayListeners, normalizeRuntimePort } from "@outer/gate/http"
import { Config, Context, Effect, Layer, Option } from "effect"

const IPV6_LOOPBACK_BINDS = new Set(["::1", "[::1]"])
const LOOPBACK_ROUTE_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

export class GatewayOwnApiRoute extends Context.Service<
  GatewayOwnApiRoute,
  { readonly origin: string | undefined }
>()("@outer/distro/GatewayOwnApiRoute") {}

function configuredText(name: string) {
  return Config.String(name).pipe(
    Config.option,
    Effect.map(Option.map((value) => value.trim())),
    Effect.map(Option.filter((value) => value.length > 0)),
    Effect.orElseSucceed(() => Option.none<string>()),
  )
}

function loopbackAddress(bindHost: string) {
  return IPV6_LOOPBACK_BINDS.has(bindHost.trim().toLowerCase())
    ? "[::1]"
    : "127.0.0.1"
}

export const gatewayPortRefusal = (port: number) =>
  `Port ${port} is this computer's Outer Gateway; Tasks reach it through their own Task API.`

export const gatewayListenerPorts = Effect.gen(function* () {
  const listener = normalizeRuntimePort(
    Option.getOrUndefined(
      yield* configuredText("OUTER_WEB_DEV_GATEWAY_PORT"),
    ) ?? Option.getOrUndefined(yield* configuredText("OUTER_GATEWAY_PORT")),
  )
  const webhook = Option.map(
    yield* configuredText("OUTER_GATEWAY_WEBHOOK_PORT"),
    Number,
  )
  const route = Option.flatMap(
    yield* configuredText("OUTER_GATEWAY_PUBLIC_BASE_URL"),
    (origin) => {
      if (!URL.canParse(origin)) return Option.none<number>()
      const url = new URL(origin)
      return LOOPBACK_ROUTE_HOSTS.has(url.hostname)
        ? Option.some(
            Number(url.port || (url.protocol === "https:" ? 443 : 80)),
          )
        : Option.none<number>()
    },
  )
  const front = yield* (yield* GatewayListeners).ports
  return [
    listener,
    ...Option.toArray(webhook),
    ...Option.toArray(route),
    ...front,
  ].filter((port) => Number.isInteger(port) && port > 0)
})

export const gatewayOwnApiRouteLayer = Layer.effect(
  GatewayOwnApiRoute,
  Effect.gen(function* () {
    const publicOrigin = yield* configuredText("OUTER_GATEWAY_PUBLIC_BASE_URL")
    if (Option.isSome(publicOrigin))
      return GatewayOwnApiRoute.of({ origin: publicOrigin.value })
    const port = normalizeRuntimePort(
      Option.getOrUndefined(
        yield* configuredText("OUTER_WEB_DEV_GATEWAY_PORT"),
      ) ?? Option.getOrUndefined(yield* configuredText("OUTER_GATEWAY_PORT")),
    )
    const address = loopbackAddress(
      Option.getOrUndefined(
        yield* configuredText("OUTER_WEB_DEV_GATEWAY_HOST"),
      ) ??
        Option.getOrUndefined(yield* configuredText("OUTER_GATEWAY_HOST")) ??
        "127.0.0.1",
    )
    return GatewayOwnApiRoute.of({
      origin: port === 0 ? undefined : `http://${address}:${port}`,
    })
  }),
)
