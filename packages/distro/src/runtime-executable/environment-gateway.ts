import https from "node:https"
import { Context, Effect, Layer, Option, Schema } from "effect"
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
import { NetworkOptionError } from "@outer/services/network-option"
import { endDescendants } from "@outer/process-environment/process-tree"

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
    const sitesContext = Context.make(
      CellEgressPublicDialer,
      CellEgressPublicDialer.of({
        route: (destination) => {
          const served = site(destination.address)
          return served === undefined || destination.port !== 443
            ? directPublicRoute(destination)
            : {
                host: "127.0.0.1",
                port: served.port,
                observedPeer: (remoteAddress) =>
                  remoteAddress === null ? null : served.address,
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
            return served === undefined
              ? computerDnsResolver(hostname)
              : Effect.succeed([{ address: served.address, family: 6 }])
          },
        }),
      ),
    )
    const machineId = control.machineId
    const machineContext =
      machineId === undefined
        ? sitesContext
        : Context.add(sitesContext, MachineId, {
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
                  child.stdout.resume()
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
    const policyContext = yield* Layer.build(
      defaultPolicyHttpClientLayer.pipe(
        Layer.provide(executionDestinationPolicyServiceLayer),
      ),
    ).pipe(Effect.provideContext(hostedContext))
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
              Date.now() + input.limits.durationMilliseconds,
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
      }).pipe(Effect.provideContext(hostedContext)),
      driver.parentClosed,
    ).pipe(Effect.ensuring(endDescendants))
    return yield* Effect.void
  }).pipe(Effect.scoped)
}
