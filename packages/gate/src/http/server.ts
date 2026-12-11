import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { connect } from "node:net"
import { BunFileSystem, BunHttpServer } from "@effect/platform-bun"
import { Cause, Context, Effect, Exit, Layer, Option, Scope } from "effect"
import { FileSystem } from "effect/FileSystem"
import {
  HttpMiddleware,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  type HttpServerResponse,
} from "effect/http"
import { isTaskInspectionPath } from "@outer/gate/contracts/task-inspection"
import { requestUrl } from "#http/fields.js"
import type { GatewayInstance, GatewayRuntimeApi } from "#types.js"
import { createGatewayRoutes } from "#http/router.js"
import type {
  GatewayHttpServer,
  GatewayHttpServerOptions,
} from "#http/types.js"
import {
  GATEWAY_SOCKET_MAX_MESSAGE_BYTES,
  GatewaySocketUpgrade,
  bunGatewaySocketUpgrade,
  gatewaySocketDrained,
} from "#http/socket-upgrade.js"
import {
  GatewayListeners,
  frontEntranceMiddleware,
  frontListenerAddress,
  type GatewayFrontListener,
} from "#http/entrance.js"
import * as NetAddress from "effect/net/NetAddress"

const gatewayWebSocketEvents: BunHttpServer.WebSocketOptions & {
  readonly drain: (ws: { readonly data: unknown }) => void
  readonly backpressureLimit: number
} = {
  drain: gatewaySocketDrained,
  maxPayloadLength: GATEWAY_SOCKET_MAX_MESSAGE_BYTES,
  backpressureLimit: GATEWAY_SOCKET_MAX_MESSAGE_BYTES,
}

const LOOPBACK_OR_WILDCARD_HOSTS: ReadonlySet<string> = new Set([
  "",
  "0.0.0.0",
  "::",
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
])

const FRONT_UNIX_SOCKET_MODE = 0o600

type GatewayBind =
  | {
      readonly hostname: string
      readonly port: number
      readonly tls?: { readonly cert: string; readonly key: string }
    }
  | { readonly unix: string }

export type GatewayFrontEntrance = {
  readonly port: number | undefined
  readonly close: Effect.Effect<void>
}

function gatewayRequestMiddleware<E, R>(
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  return Effect.provideService(
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
      isTaskInspectionPath(requestUrl(request).pathname)
        ? HttpMiddleware.withLoggerDisabled(effect)
        : effect,
    ),
    GatewaySocketUpgrade,
    bunGatewaySocketUpgrade,
  )
}

function serveGatewayRoutes(
  gateway: GatewayInstance,
  runtime: GatewayRuntimeApi,
  options: GatewayHttpServerOptions,
  bind: GatewayBind,
  front: GatewayFrontListener | undefined,
) {
  return Effect.gen(function* () {
    const routes = createGatewayRoutes(gateway, runtime, options)
    const httpLogs = options.httpLogs === true && options.webhooksOnly !== true
    const serverLayer = BunHttpServer.layer({
      ...bind,
      idleTimeout: 0,
      gracefulShutdownTimeout: "1 second",
      websocket: gatewayWebSocketEvents,
    })
    const frontMiddleware =
      front === undefined ? undefined : frontEntranceMiddleware(front)
    const appLayer = Layer.fresh(
      HttpRouter.serve(routes, {
        disableLogger: !httpLogs,
        disableListenLog: !httpLogs,
        middleware: (effect) =>
          frontMiddleware === undefined
            ? gatewayRequestMiddleware(effect)
            : frontMiddleware(gatewayRequestMiddleware(effect)),
      }).pipe(Layer.provideMerge(serverLayer)),
    )

    const parentScope = yield* Effect.scope
    const serverScope = yield* Scope.fork(parentScope, "sequential")
    const traceDisabledWhen = yield* HttpMiddleware.TracerDisabledWhen
    const context = yield* Layer.buildWithScope(appLayer, serverScope).pipe(
      Effect.provideService(
        HttpMiddleware.TracerDisabledWhen,
        (request) =>
          isTaskInspectionPath(requestUrl(request).pathname) ||
          traceDisabledWhen(request),
      ),
    )
    return {
      server: Context.get(context, HttpServer.HttpServer),
      scope: serverScope,
    }
  })
}

function unixSocketAnswers(socket: string) {
  return Effect.callback<boolean>((resume) => {
    const probe = connect(socket)
    probe.once("connect", () => {
      probe.destroy()
      resume(Effect.succeed(true))
    })
    probe.once("error", () => {
      probe.destroy()
      resume(Effect.succeed(false))
    })
    return Effect.sync(() => {
      probe.destroy()
    })
  })
}

function removeStaleUnixSocket(socket: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const info = yield* fileSystem.stat(socket).pipe(Effect.option)
    if (Option.isNone(info) || info.value.type !== "Socket") return
    if (!(yield* unixSocketAnswers(socket))) yield* fileSystem.remove(socket)
  }).pipe(Effect.provide(BunFileSystem.layer))
}

function frontEntranceOptions(
  options: GatewayHttpServerOptions,
): GatewayHttpServerOptions {
  return {
    ...options,
    webhookPort: undefined,
    webhooksOnly: false,
    frontEntrances: undefined,
  }
}

export function openGatewayFrontListener(
  gateway: GatewayInstance,
  runtime: GatewayRuntimeApi,
  options: GatewayHttpServerOptions,
  listener: GatewayFrontListener,
): Effect.Effect<
  GatewayFrontEntrance,
  GatewayUnknownValue,
  GatewayUnknownValue
> {
  return Effect.gen(function* () {
    if ("token" in listener) {
      const socket = listener.bind.unix
      yield* removeStaleUnixSocket(socket)
      const served = yield* serveGatewayRoutes(
        gateway,
        runtime,
        frontEntranceOptions(options),
        { unix: socket },
        listener,
      )
      const close = Scope.close(served.scope, Exit.void).pipe(
        Effect.ignoreCause,
      )
      yield* Effect.flatMap(FileSystem, (fileSystem) =>
        fileSystem.chmod(socket, FRONT_UNIX_SOCKET_MODE),
      ).pipe(
        Effect.provide(BunFileSystem.layer),
        Effect.tapError(() => close),
      )
      yield* Effect.logInfo(
        `Outer gateway front entrance listening at ${frontListenerAddress(listener)}`,
      )
      return { port: undefined, close }
    }
    const served = yield* serveGatewayRoutes(
      gateway,
      runtime,
      frontEntranceOptions(options),
      {
        hostname: listener.bind.hostname,
        port: listener.bind.port,
        tls: listener.tls,
      },
      listener,
    )
    const close = Scope.close(served.scope, Exit.void).pipe(Effect.ignoreCause)
    const address = served.server.address
    if (!NetAddress.isInetAddress(address)) {
      return yield* Effect.die(
        new Error("An Outer front entrance requires a TCP or unix listener."),
      )
    }
    const listeners = yield* GatewayListeners
    yield* Scope.provide(served.scope)(listeners.hold(address.port))
    yield* Effect.logInfo(
      `Outer gateway front entrance listening at ${frontListenerAddress({
        ...listener,
        bind: { hostname: listener.bind.hostname, port: address.port },
      })}`,
    )
    return { port: address.port, close }
  })
}

export function startGatewayHttpServer(
  gateway: GatewayInstance,
  runtime: GatewayRuntimeApi,
  options: GatewayHttpServerOptions = {},
): Effect.Effect<GatewayHttpServer, GatewayUnknownValue, GatewayUnknownValue> {
  return Effect.gen(function* () {
    const host = options.host ?? "127.0.0.1"
    const port = options.port ?? 4040
    const served = yield* serveGatewayRoutes(
      gateway,
      runtime,
      options,
      { hostname: host, port },
      undefined,
    )
    const server = served.server
    if (!NetAddress.isInetAddress(server.address)) {
      return yield* Effect.die(
        new Error("Outer gateway requires a TCP Bun HTTP listener."),
      )
    }
    const actualPort = server.address.port
    const actualHost = NetAddress.formatIp(server.address.address)

    const webhookServer =
      options.webhookPort === undefined
        ? undefined
        : yield* startGatewayHttpServer(gateway, runtime, {
            ...options,
            host: "0.0.0.0",
            port: options.webhookPort,
            webhookPort: undefined,
            webhooksOnly: true,
            frontEntrances: undefined,
          })

    const loopbackServer =
      options.webhooksOnly === true || LOOPBACK_OR_WILDCARD_HOSTS.has(host)
        ? undefined
        : yield* startGatewayHttpServer(gateway, runtime, {
            ...options,
            host: "127.0.0.1",
            port: actualPort,
            webhookPort: undefined,
            frontEntrances: undefined,
          }).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "The Gateway binds only a non-loopback address and could not also listen on loopback, so its Tasks have no route to the Outer API.",
                    { host, port: actualPort, cause },
                  ).pipe(Effect.as(undefined)),
            ),
          )

    const frontEntrances = yield* Effect.forEach(
      options.frontEntrances ?? [],
      (listener) =>
        openGatewayFrontListener(gateway, runtime, options, listener),
    )

    return {
      host: actualHost,
      port: actualPort,
      url: `http://${host}:${actualPort}`,
      close: () =>
        Effect.gen(function* () {
          for (const entrance of frontEntrances) yield* entrance.close
          if (webhookServer !== undefined) yield* webhookServer.close()
          if (loopbackServer !== undefined) yield* loopbackServer.close()
          yield* Scope.close(served.scope, Exit.void).pipe(Effect.ignore)
        }),
    }
  })
}

export function normalizeRuntimePort(input: string | undefined): number {
  const parsed = Number(input)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 4040
}
