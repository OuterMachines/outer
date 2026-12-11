import https from "node:https"
import { isIP } from "node:net"
import { createInterface } from "node:readline"
import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import {
  ExecutionInternalDestinationGrantSchema,
  EXECUTION_EGRESS_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-egress"
import {
  PolicyHttpClient,
  defaultPolicyHttpClientLayer,
} from "#outer/egress/policy-http-client"
import {
  CellEgressPublicDialer,
  ExecutionDestinationDns,
  directPublicRoute,
  executionDestinationPolicyServiceLayer,
  computerDnsResolver,
} from "#outer/egress/destination-policy"
import {
  AuthorizedModelEgressConnectionPool,
  hostWebSocketFactory,
} from "#outer/model-egress/connection-pool"
import { HostOAuthFetch } from "#outer/credentials/host-oauth-http"
import { HostedUpdates } from "#outer/distribution/product-distribution"
import type { OuterGatewayBoundaries } from "#outer/gateway/gateway"
import { NetworkOptionProcessHost } from "#outer/network-options/sources"
import { MachineId } from "#outer/computers/machine-id"
import { ManagedAppAddresses } from "#outer/runtime/services/plugin-runtime/managed-app-addresses"
import { NetworkOptionError } from "@outer/services/network-option"
import { endDescendants } from "@outer/process-environment/process-tree"

const ADDRESS_IN_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'\\,<>]+/giu
const APPS_ADDRESSED_BY_SETTINGS: ReadonlySet<string> = new Set([
  "linq",
  "slack",
  "discord",
  "telegram",
])
const GATEWAY_SERVERS_WITHIN_THE_ENVIRONMENT: ReadonlySet<string> = new Set([
  "computer-use",
  "rex",
])
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
  "::1",
])

const isLoopback = (host: string) => {
  const bare =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host
  if (bare === "localhost" || bare.endsWith(".localhost")) return true
  if (isIP(bare) === 4) return bare.startsWith("127.")
  return bare === "::1" || bare.startsWith("::ffff:127.")
}

const outsideRefusal = (host: string) =>
  `This test Gateway reaches no outside host: ${host}`

const REDIRECTS_FOLLOWED = 20
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
])
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"]

const redirected = (
  from: URL,
  init: RequestInit | undefined,
  response: Response,
) => {
  const location = response.headers.get("location")
  if (!REDIRECT_STATUSES.has(response.status) || location === null)
    return Option.none()
  const to = new URL(location, from)
  const method = (init?.method ?? "GET").toUpperCase()
  const asGet =
    response.status === 303
      ? method !== "HEAD"
      : (response.status === 301 || response.status === 302) &&
        method === "POST"
  const headers = new Headers(init?.headers)
  if (to.origin !== from.origin)
    for (const name of CREDENTIAL_HEADERS) headers.delete(name)
  return Option.some({
    to,
    init: asGet
      ? { ...init, headers, method: "GET", body: null }
      : { ...init, headers },
  })
}

function siteFetch(port: number, target: URL, init: RequestInit | undefined) {
  return new Promise<Response>((resolve, reject) => {
    const headers = new Headers(init?.headers)
    headers.set("host", target.host)
    headers.set("accept-encoding", "identity")
    const body =
      init?.body === undefined || init.body === null
        ? Promise.resolve(undefined)
        : new Response(init.body).arrayBuffer().then((bytes) => {
            headers.set("content-length", String(bytes.byteLength))
            return new Uint8Array(bytes)
          })
    void body.then((bytes) => {
      const request = https.request({
        hostname: "127.0.0.1",
        port,
        servername: target.hostname,
        path: `${target.pathname}${target.search}`,
        method: init?.method ?? "GET",
        headers: Object.fromEntries(headers.entries()),
        agent: false,
      })
      request.once("error", reject)
      request.once("response", (response) => {
        const chunks: Array<Buffer> = []
        response.on("data", (chunk: Buffer) => chunks.push(chunk))
        response.once("error", reject)
        response.once("end", () => {
          const answered = new Headers()
          for (const [name, value] of Object.entries(response.headers))
            if (value !== undefined)
              answered.set(
                name,
                Array.isArray(value) ? value.join(", ") : value,
              )
          resolve(
            new Response(Buffer.concat(chunks), {
              status: response.statusCode ?? 502,
              statusText: response.statusMessage ?? "",
              headers: answered,
            }),
          )
        })
      })
      request.end(bytes)
    }, reject)
  })
}

export function runEnvironmentGateway<E>(
  run: (boundaries: OuterGatewayBoundaries) => Effect.Effect<void, E>,
  boundaries: OuterGatewayBoundaries,
) {
  return Effect.gen(function* () {
    const driver = yield* Effect.promise(
      () => import("@outer/environment-driver/processes"),
    )
    const text = yield* driver.readControlLine(process.stdin)
    const control = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(driver.GatewayControlSchema),
    )(text)
    const origin = yield* Effect.try(() => new URL(control.scriptedOrigin))
    if (
      origin.protocol !== "http:" ||
      origin.hostname !== "127.0.0.1" ||
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash
    )
      return yield* Effect.fail(
        new Error("The scripted transport requires a loopback origin."),
      )
    const allowedOrigins = new Set(control.modelOrigins)
    const requestHeadersOf = (taskId: string | undefined) => ({
      ...control.modelRequestHeaders,
      ...(control.modelTaskHeader === undefined || taskId === undefined
        ? {}
        : { [control.modelTaskHeader]: taskId }),
    })
    const pool = Layer.succeed(AuthorizedModelEgressConnectionPool, {
      fetch: (request, init, authority) => {
        const target = new URL(request)
        if (!allowedOrigins.has(target.origin))
          return Promise.reject(
            new Error(
              "The model origin was not selected for this investigation.",
            ),
          )
        target.protocol = origin.protocol
        target.host = origin.host
        const headers = new Headers(init?.headers)
        headers.delete("x-api-key")
        headers.delete("cookie")
        for (const [name, value] of Object.entries(
          requestHeadersOf(authority?.taskId),
        ))
          headers.set(name, value)
        return fetch(target, { ...init, headers, redirect: "error" })
      },
      websocketFactory: hostWebSocketFactory((url, headers, taskId) => {
        const target = new URL(url)
        target.protocol = target.protocol === "ws:" ? "http:" : "https:"
        if (!allowedOrigins.has(target.origin))
          throw new Error(
            "The model origin was not selected for this investigation.",
          )
        target.protocol = "ws:"
        target.host = origin.host
        const { "x-api-key": _apiKey, cookie: _cookie, ...kept } = headers
        return {
          url: target.toString(),
          headers: { ...kept, ...requestHeadersOf(taskId) },
        }
      }),
    })
    const sites = control.sites ?? []
    const site = (address: string) =>
      sites.find(
        (candidate) =>
          candidate.address === address || candidate.hostname === address,
      )
    const outsideHosts: ReadonlySet<string> = new Set(
      control.outsideHosts ?? [],
    )
    const lookedUp = new Map<string, Set<string>>()
    const reaches = (host: string) =>
      isLoopback(host) || site(host) !== undefined || outsideHosts.has(host)
    const lookedUpFor = (destination: {
      readonly address: string
      readonly resolvedFrom?: string
    }) =>
      destination.resolvedFrom !== undefined &&
      outsideHosts.has(destination.resolvedFrom) &&
      (lookedUp.get(destination.resolvedFrom)?.has(destination.address) ??
        false)
    type DialOptions =
      | RequestInit
      | ConstructorParameters<typeof WebSocket>[1]
      | undefined
    const proxyMayBeBypassed = () =>
      Boolean(process.env.NO_PROXY || process.env.no_proxy)
    if (control.tailnet !== undefined && proxyMayBeBypassed())
      return yield* Effect.fail(
        new Error("A scripted tailnet cannot run with a proxy bypass list."),
      )
    const scriptedProxies = new Set<string>()
    const proxyOptions = Schema.is(
      Schema.Struct({ proxy: Schema.Struct({ url: Schema.String }) }),
    )
    const throughScriptedTailnet = (url: URL, options: DialOptions) =>
      (url.protocol === "https:" || url.protocol === "wss:") &&
      url.hostname.endsWith(`.${driver.SCRIPTED_TAILNET_DOMAIN}`) &&
      !proxyMayBeBypassed() &&
      proxyOptions(options) &&
      scriptedProxies.has(options.proxy.url)
    const reachable = (target: string | URL | Request, options: DialOptions) =>
      Option.liftThrowable(
        () => new URL(target instanceof Request ? target.url : target),
      )().pipe(
        Option.filter(
          (url) =>
            ["http:", "https:", "ws:", "wss:"].includes(url.protocol) &&
            !reaches(url.hostname) &&
            !throughScriptedTailnet(url, options),
        ),
        Option.map((url) => outsideRefusal(url.hostname)),
      )
    const fetchBefore = globalThis.fetch
    const following = (
      url: URL,
      init: RequestInit | undefined,
      hops: number,
    ): Promise<Response> =>
      Option.match(reachable(url, init), {
        onSome: (refusal) => Promise.reject(new TypeError(refusal)),
        onNone: () =>
          fetchBefore(url, { ...init, redirect: "manual" }).then((response) =>
            Option.match(redirected(url, init, response), {
              onNone: () => response,
              onSome: (next) =>
                hops >= REDIRECTS_FOLLOWED
                  ? Promise.reject(
                      new TypeError(
                        `More than ${REDIRECTS_FOLLOWED} redirects from ${url.hostname}`,
                      ),
                    )
                  : following(next.to, next.init, hops + 1),
            }),
          ),
      })
    globalThis.fetch = Object.assign(
      (input: string | URL | Request, init?: RequestInit) =>
        Option.match(reachable(input, init), {
          onSome: (refusal) => Promise.reject(new TypeError(refusal)),
          onNone: () => {
            const asked =
              init?.redirect ??
              (input instanceof Request ? input.redirect : "follow")
            if (asked !== "follow") return fetchBefore(input, init)
            return input instanceof Request
              ? following(
                  new URL(input.url),
                  {
                    method: input.method,
                    headers: input.headers,
                    body: input.body,
                    signal: input.signal,
                    ...init,
                  },
                  0,
                )
              : following(new URL(input), init, 0)
          },
        }),
      fetchBefore,
    )
    const WebSocketBefore = globalThis.WebSocket
    globalThis.WebSocket = class extends WebSocketBefore {
      constructor(...args: ConstructorParameters<typeof WebSocket>) {
        const refusal = reachable(args[0], args[1])
        if (Option.isSome(refusal)) throw new TypeError(refusal.value)
        super(...args)
      }
    }
    const sitesContext = Context.make(
      CellEgressPublicDialer,
      CellEgressPublicDialer.of({
        route: (destination) => {
          const served = site(destination.address)
          if (served !== undefined && destination.port === 443)
            return {
              host: "127.0.0.1",
              port: served.port,
              observedPeer: (remoteAddress) =>
                remoteAddress === null ? null : served.address,
            }
          return served !== undefined ||
            reaches(destination.address) ||
            lookedUpFor(destination)
            ? directPublicRoute(destination)
            : {
                ...directPublicRoute(destination),
                refused: outsideRefusal(destination.address),
              }
        },
        opensTunnel: (destination) =>
          destination.port === 443 && site(destination.hostname) !== undefined,
      }),
    ).pipe(
      Context.add(HostOAuthFetch, (resource, init) => {
        const target = new URL(
          resource instanceof Request ? resource.url : resource,
        )
        const served =
          target.protocol === "https:" ? site(target.hostname) : undefined
        if (served !== undefined) return siteFetch(served.port, target, init)
        if (!allowedOrigins.has(target.origin))
          return Promise.reject(
            new Error(
              "The sign-in origin was not selected for this investigation.",
            ),
          )
        target.protocol = origin.protocol
        target.host = origin.host
        return fetch(target, { ...init, redirect: "error" })
      }),
      Context.add(
        ExecutionDestinationDns,
        ExecutionDestinationDns.of({
          resolve: (hostname) => {
            const served = site(hostname)
            if (served !== undefined)
              return Effect.succeed([{ address: served.address, family: 6 }])
            if (isLoopback(hostname)) return computerDnsResolver(hostname)
            if (!outsideHosts.has(hostname))
              return Effect.fail(new Error(outsideRefusal(hostname)))
            return computerDnsResolver(hostname).pipe(
              Effect.tap((addresses) =>
                Effect.sync(() => {
                  const kept = lookedUp.get(hostname) ?? new Set<string>()
                  for (const { address } of addresses) kept.add(address)
                  lookedUp.set(hostname, kept)
                }),
              ),
            )
          },
        }),
      ),
    )
    const appsContext = Context.add(sitesContext, ManagedAppAddresses, {
      refusedApp: ({ pluginId, env }) => {
        if (!APPS_ADDRESSED_BY_SETTINGS.has(pluginId))
          return Option.some(
            `This test Gateway does not start the app: ${pluginId} takes addresses this environment cannot check, and a test Gateway calls no outside service.`,
          )
        const outside = [
          ...new Set(
            Object.values(env).flatMap((value) =>
              [...value.matchAll(ADDRESS_IN_TEXT)].flatMap((found) => {
                const host = Option.getOrUndefined(
                  Option.liftThrowable(() => new URL(found[0]))(),
                )?.hostname
                if (host === undefined) return [found[0]]
                return LOOPBACK_HOSTS.has(host) ? [] : [host]
              }),
            ),
          ),
        ]
        return outside.length === 0
          ? Option.none()
          : Option.some(
              `This test Gateway does not start the app: its configuration names ${outside.join(", ")}, which this environment does not serve, and a test Gateway calls no outside service.`,
            )
      },
      refusedServer: ({ pluginId, serverId }) =>
        GATEWAY_SERVERS_WITHIN_THE_ENVIRONMENT.has(pluginId)
          ? Option.none()
          : Option.some(
              `This test Gateway does not run ${pluginId}'s ${serverId} server inside the Gateway: it may reach an address this environment does not serve, and a test Gateway calls no outside service.`,
            ),
    })
    const machineId = control.machineId
    const machineContext =
      machineId === undefined
        ? appsContext
        : Context.add(appsContext, MachineId, {
            read: Effect.succeed(Option.some(machineId)),
          })
    const tailnet = control.tailnet
    const tailnetContext =
      tailnet === undefined
        ? machineContext
        : Context.add(
            machineContext,
            NetworkOptionProcessHost,
            NetworkOptionProcessHost.of({
              spawn: (_executable, args) =>
                Effect.gen(function* () {
                  const child = yield* Effect.acquireRelease(
                    driver.spawnDriverChild(tailnet.helper, args),
                    (spawned) =>
                      driver.terminateChild(spawned).pipe(Effect.ignore),
                  )
                  let proxy: string | undefined
                  const lines = createInterface({ input: child.stdout })
                  lines.on("line", (line) => {
                    const port = /^scripted-proxy ([0-9]{1,5})$/u.exec(
                      line,
                    )?.[1]
                    if (port === undefined) return
                    if (proxy !== undefined) scriptedProxies.delete(proxy)
                    proxy =
                      Number(port) > 0 && Number(port) <= 65535
                        ? `http://127.0.0.1:${port}`
                        : undefined
                    if (proxy !== undefined) scriptedProxies.add(proxy)
                  })
                  lines.once("close", () => {
                    if (proxy !== undefined) scriptedProxies.delete(proxy)
                  })
                  child.stderr.pipe(process.stderr, { end: false })
                  child.stdin.end(
                    `${JSON.stringify({ address: tailnet.address, gateway: tailnet.gateway, token: tailnet.token })}\n`,
                  )
                  return {
                    exited: Effect.callback<string>((resume) => {
                      const ended = (
                        code: number | null,
                        signal: string | null,
                      ) =>
                        resume(
                          Effect.succeed(
                            signal === null
                              ? `exited with code ${code ?? 0}`
                              : `ended by ${signal}`,
                          ),
                        )
                      if (child.exitCode !== null || child.signalCode !== null)
                        ended(child.exitCode, child.signalCode)
                      else child.once("exit", ended)
                      return Effect.sync(() => {
                        child.off("exit", ended)
                      })
                    }),
                  }
                }).pipe(
                  Effect.mapError(
                    () =>
                      new NetworkOptionError({
                        code: "helper",
                        message:
                          "The scripted Tailscale helper could not start.",
                      }),
                  ),
                ),
            }),
          )
    const hostedUpdates = control.hostedUpdates
    const hostedContext =
      hostedUpdates === undefined
        ? tailnetContext
        : Context.add(tailnetContext, HostedUpdates, {
            settings: () => hostedUpdates,
          })
    const clockController =
      control.clockControl === undefined
        ? undefined
        : yield* driver.attachGatewayClockControl(control.clockControl)
    const runtimeContext =
      clockController === undefined
        ? hostedContext
        : Context.add(hostedContext, Clock.Clock, clockController.clock)
    const policyContext = yield* Layer.build(
      defaultPolicyHttpClientLayer.pipe(
        Layer.provide(executionDestinationPolicyServiceLayer),
      ),
    ).pipe(Effect.provideContext(runtimeContext))
    const policyClient = Context.get(policyContext, PolicyHttpClient)
    const policy = Layer.succeed(PolicyHttpClient, {
      request: (input) =>
        Effect.gen(function* () {
          const target = yield* Effect.try(() => new URL(input.url)).pipe(
            Effect.orDie,
          )
          if (
            !allowedOrigins.has(target.origin) ||
            input.method !== "GET" ||
            !target.pathname.endsWith("/models")
          )
            return yield* policyClient.request(input)
          target.protocol = origin.protocol
          target.host = origin.host
          const internalGrant = yield* Schema.decodeUnknownEffect(
            ExecutionInternalDestinationGrantSchema,
          )({
            schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
            grantId: `investigation:${input.egressAttemptId}`,
            attemptId: input.attemptId,
            cellId: input.cellId,
            hostname: origin.hostname,
            port: Number(origin.port),
            scheme: "http",
            method: "GET",
            normalizedPath: target.pathname,
            expiresAt: new Date(
              (yield* Clock.currentTimeMillis) +
                input.limits.durationMilliseconds,
            ).toISOString(),
          }).pipe(Effect.orDie)
          return yield* policyClient.request({
            ...input,
            url: target.href,
            credentialHeaders: Object.fromEntries(
              Object.entries(input.credentialHeaders ?? {}).filter(
                ([name]) => name.toLowerCase() === "authorization",
              ),
            ),
            internalGrant,
            policy: {
              ...input.policy,
              allowedSchemes: ["http"],
              allowedPorts: [Number(origin.port)],
              redirectLimit: 0,
            },
          })
        }),
    })
    yield* Effect.raceFirst(
      run({
        ...boundaries,
        modelEgressConnectionPoolLayer: pool,
        policyHttpClientLayer: policy,
      }).pipe(Effect.provideContext(runtimeContext)),
      driver.parentClosed,
    ).pipe(Effect.ensuring(endDescendants))
    return yield* Effect.void
  }).pipe(Effect.scoped)
}
