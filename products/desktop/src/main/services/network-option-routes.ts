import type { AuthInfo, ProxyConfig, Session } from "electron"
import { Cause, Deferred, Effect, Schema } from "effect"
import type { LogMetadata } from "@main/services/log"
import type { RemoteOuter } from "@main/services/server-core"

const READ_EVERY = "3 seconds"
const FIRST_READ_WITHIN = "3 seconds"
const PROXY_USERNAME = "outer"
const BEARER = /^Bearer (\S+)$/u

export const NetworkOptionProxySchema = Schema.Struct({
  optionId: Schema.String,
  url: Schema.String,
  authorization: Schema.String,
})
type NetworkOptionProxy = typeof NetworkOptionProxySchema.Type

type NetworkOptionRoute = {
  readonly origin: string
  readonly optionId: string
}

export type ProxyLogin = {
  readonly username: string
  readonly password: string
}

type Routed = {
  readonly origin: string
  readonly proxy: NetworkOptionProxy
}

const SYSTEM_PROXY: ProxyConfig = { mode: "system" }

const originOf = (url: string) =>
  URL.canParse(url) ? new URL(url).origin : null

const proxyEndpoint = (proxy: NetworkOptionProxy) => {
  if (!URL.canParse(proxy.url)) return null
  const url = new URL(proxy.url)
  if (url.protocol !== "http:") return null
  return {
    hostname: url.hostname.replace(/^\[|\]$/gu, ""),
    port: Number(url.port || 80),
    host: url.host,
  }
}

const pacScriptOf = (routed: ReadonlyArray<Routed>) => {
  const table = Object.fromEntries(
    routed.flatMap((route) => {
      const endpoint = proxyEndpoint(route.proxy)
      return endpoint === null ? [] : [[route.origin, `PROXY ${endpoint.host}`]]
    }),
  )
  const script = `function FindProxyForURL(url, host) {
  var routes = ${JSON.stringify(table)};
  var match = /^([a-z]+):\\/\\/([^\\/?#]+)/.exec(url);
  if (!match) return "DIRECT";
  var scheme = match[1] === "wss" ? "https" : match[1] === "ws" ? "http" : match[1];
  var origin = scheme + "://" + match[2].toLowerCase();
  return Object.prototype.hasOwnProperty.call(routes, origin) ? routes[origin] : "DIRECT";
}`
  return `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(script).toString("base64")}`
}

export const makeNetworkOptionRoutes = (dependencies: {
  readonly readProxies: Effect.Effect<ReadonlyArray<NetworkOptionProxy> | null>
  readonly outers: () => ReadonlyArray<RemoteOuter>
  readonly sessions: () => ReadonlyArray<Session>
  readonly routesChanged: Effect.Effect<void>
  readonly logInfo: (message: string, data: LogMetadata) => void
  readonly logWarn: (message: string, data: LogMetadata) => void
}) =>
  Effect.sync(() => {
    let proxies: ReadonlyMap<string, NetworkOptionProxy> = new Map()
    let pending: ReadonlyArray<NetworkOptionRoute> = []
    const applied = new WeakMap<Session, string>()
    const firstRead = Deferred.makeUnsafe<void>()

    const candidates = (): ReadonlyArray<NetworkOptionRoute> => {
      const saved = dependencies
        .outers()
        .flatMap((outer) =>
          outer.addresses.flatMap((address) =>
            address.optionId === undefined
              ? []
              : [{ origin: address.url, optionId: address.optionId }],
          ),
        )
      return [...pending, ...saved].flatMap((route) => {
        const origin = originOf(route.origin)
        return origin === null ? [] : [{ origin, optionId: route.optionId }]
      })
    }

    const routed = (): ReadonlyArray<Routed> => {
      const seen = new Set<string>()
      return candidates().flatMap((route) => {
        const proxy = proxies.get(route.optionId)
        if (
          proxy === undefined ||
          proxyEndpoint(proxy) === null ||
          seen.has(route.origin)
        )
          return []
        seen.add(route.origin)
        return [{ origin: route.origin, proxy }]
      })
    }

    const configOf = (): ProxyConfig => {
      const routes = routed()
      return routes.length === 0
        ? SYSTEM_PROXY
        : { mode: "pac_script", pacScript: pacScriptOf(routes) }
    }

    const sync = Effect.promise(() => {
      const config = configOf()
      const key = JSON.stringify(config)
      return Promise.all(
        dependencies.sessions().map(async (session) => {
          const previous = applied.get(session)
          if (previous === key) return
          if (previous === undefined && config === SYSTEM_PROXY) return
          applied.set(session, key)
          await session.setProxy(config)
        }),
      )
    }).pipe(Effect.asVoid)

    const routeKey = () =>
      routed()
        .map((route) => `${route.origin} ${route.proxy.url}`)
        .join("\n")

    const take = (next: ReadonlyArray<NetworkOptionProxy>) =>
      Effect.gen(function* () {
        const before = routeKey()
        const keyed = new Map(next.map((proxy) => [proxy.optionId, proxy]))
        const changed =
          keyed.size !== proxies.size ||
          [...keyed].some(([optionId, proxy]) => {
            const held = proxies.get(optionId)
            return (
              held === undefined ||
              held.url !== proxy.url ||
              held.authorization !== proxy.authorization
            )
          })
        if (!changed) return
        proxies = keyed
        dependencies.logInfo(
          "This computer's network options connect out through these proxies",
          {
            proxies: [...keyed.values()].map(
              (proxy) =>
                `${proxy.optionId} ${proxyEndpoint(proxy)?.host ?? "?"}`,
            ),
          },
        )
        yield* sync
        if (routeKey() !== before) yield* dependencies.routesChanged
      })

    const watch = Effect.gen(function* () {
      while (true) {
        const read = yield* dependencies.readProxies
        if (read !== null) yield* take(read)
        yield* Deferred.succeed(firstRead, undefined)
        yield* Effect.sleep(READ_EVERY)
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.sync(() =>
              dependencies.logWarn(
                "The app stopped reading this computer's network option proxies",
                { cause: String(cause).slice(0, 400) },
              ),
            ),
      ),
    )

    const routedProxy = (url: string) => {
      const origin = originOf(url)
      return origin === null
        ? undefined
        : routed().find((route) => route.origin === origin)?.proxy
    }

    const login = (authInfo: AuthInfo): ProxyLogin | undefined => {
      if (!authInfo.isProxy || authInfo.scheme.toLowerCase() !== "basic")
        return undefined
      const host = authInfo.host.replace(/^\[|\]$/gu, "")
      for (const proxy of proxies.values()) {
        const endpoint = proxyEndpoint(proxy)
        const token = BEARER.exec(proxy.authorization)?.[1]
        if (
          endpoint !== null &&
          token !== undefined &&
          endpoint.hostname === host &&
          endpoint.port === authInfo.port
        )
          return { username: PROXY_USERNAME, password: token }
      }
      return undefined
    }

    const withRoute = <A, E, R>(
      route: NetworkOptionRoute,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          pending = [...pending, route]
        }).pipe(Effect.andThen(sync)),
        () => effect,
        () =>
          Effect.sync(() => {
            pending = pending.filter((held) => held !== route)
          }).pipe(Effect.andThen(sync)),
      )

    return {
      sync,
      watch,
      login,
      withRoute,
      routed: (url: string) => {
        const origin = originOf(url)
        if (
          origin === null ||
          !candidates().some((route) => route.origin === origin)
        )
          return Promise.resolve(false)
        return Effect.runPromise(
          Deferred.await(firstRead).pipe(
            Effect.timeoutOrElse({
              duration: FIRST_READ_WITHIN,
              orElse: () => Effect.void,
            }),
            Effect.andThen(sync),
          ),
        ).then(() => routedProxy(url) !== undefined)
      },
      proxyOptions: () => [...proxies.keys()],
    }
  })
