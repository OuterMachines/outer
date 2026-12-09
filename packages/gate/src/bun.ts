import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type {
  GatewayHostLifetime,
  GatewayHostReleaseIdentity,
  GatewayPointerDocument,
} from "@outer/gate/host"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Exit, Fiber, Layer, Option, Result, Scope } from "effect"
import {
  GATEWAY_FRONT_ENTRANCES_ENV,
  GATEWAY_FRONT_TOKEN_ENV,
  decodeStaticFrontEntrances,
} from "#http/entrance.js"
import { GatewayFrontDoor } from "#http/front-door.js"
import {
  type GatewayHttpServer,
  type GatewayHttpServerOptions,
  normalizeRuntimePort,
  openGatewayFrontListener,
  startGatewayHttpServer,
} from "./http.js"
import {
  prepareGatewayModulesToStop,
  runtimeLayerForPlan,
  startGatewayRuntimeInContext,
  stopGatewayRuntimeInContext,
} from "#runtime.js"
import {
  gatewayPointerError,
  gatewayPointerUrlForServer,
  invalidateGatewayPointer,
  publishGatewayPointer,
  SubstrateLeaseService,
} from "./substrate/index.js"
import type { GatewayInstance } from "./types.js"

export type RunGatewayOptions = GatewayHttpServerOptions & {
  readonly shutdownSignal?: AbortSignal
  readonly substrateRoot?: string
  readonly gatewayHostRegistration?: {
    readonly identity: GatewayHostReleaseIdentity
    readonly instanceId: string
    readonly lifetime: GatewayHostLifetime
  }
  readonly onGatewayPointerPublished?: (
    pointer: GatewayPointerDocument,
  ) => Effect.Effect<void, GatewayUnknownValue>
  readonly shutdownStarted?: Effect.Effect<void>
  readonly beforeShutdown?: Effect.Effect<void>
  readonly openRequests?: Effect.Effect<unknown>
}

const BEFORE_SHUTDOWN_BOUND = "8 seconds"
const STOPPING_POINTER_BOUND = "5 seconds"
const SERVER_CLOSE_BOUND = "5 seconds"

const pointerPlatformLayer = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

const DEFAULT_GATEWAY_HOST = "127.0.0.1"
const LOOPBACK_GATEWAY_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
])

function resolvedGatewayHost(options: RunGatewayOptions): string {
  return (
    options.host ??
    process.env.OUTER_WEB_DEV_GATEWAY_HOST ??
    process.env.OUTER_GATEWAY_HOST ??
    DEFAULT_GATEWAY_HOST
  )
}

function isLoopbackBindHost(host: string): boolean {
  return LOOPBACK_GATEWAY_HOSTS.has(host.trim().toLowerCase())
}

function envList(name: string): ReadonlyArray<string> | undefined {
  const values = process.env[name]
    ?.split(",")
    .map((value) => value.trim())
    .filter(Boolean)
  return values && values.length > 0 ? values : undefined
}

function requirePinnedInternalTokenForHost(host: string) {
  return Effect.gen(function* () {
    const pinnedToken = process.env.OUTER_GATEWAY_INTERNAL_TOKEN?.trim()
    if (!isLoopbackBindHost(host) && !pinnedToken) {
      return yield* Effect.fail(
        new Error(
          `OUTER_GATEWAY_INTERNAL_TOKEN must be set before binding Outer Gateway to non-loopback host ${host}. This token is a root key for the owner's account.`,
        ),
      )
    }
    return yield* Effect.void
  })
}

function staticFrontEntrances(options: RunGatewayOptions) {
  if (options.frontEntrances !== undefined)
    return Effect.succeed(options.frontEntrances)
  const decoded = decodeStaticFrontEntrances({
    entrances: process.env[GATEWAY_FRONT_ENTRANCES_ENV],
    token: process.env[GATEWAY_FRONT_TOKEN_ENV],
  })
  return Result.isSuccess(decoded)
    ? Effect.succeed(decoded.success)
    : Effect.fail(decoded.failure)
}

export function runGateway(
  gateway: GatewayInstance,
  options: RunGatewayOptions = {},
): Effect.Effect<void, GatewayUnknownValue, Scope.Scope> {
  const runtime = gateway.runtime.create()
  const host = resolvedGatewayHost(options)
  const runtimeLayer = runtimeLayerForPlan(runtime.plan)
  const program = Effect.gen(function* () {
    const lifecycleScope = yield* Scope.make("sequential")
    let runtimeStartAttempted = false
    let server: GatewayHttpServer | undefined
    let closeFrontDoor: Effect.Effect<void> = Effect.void
    return yield* Effect.gen(function* () {
      const lease = yield* Effect.serviceOption(SubstrateLeaseService)
      if (options.substrateRoot && Option.isNone(lease)) {
        return yield* Effect.fail(
          gatewayPointerError(
            "gateway_pointer_lease_missing",
            "A gateway pointer requires the substrate lease; configure the runtime's substrate lease layer.",
            { substrateRoot: options.substrateRoot },
          ),
        )
      }
      if (options.substrateRoot && !options.gatewayHostRegistration) {
        return yield* Effect.fail(
          gatewayPointerError(
            "gateway_pointer_registration_missing",
            "A gateway pointer requires an explicit release identity, runtime instance, and redacted lifetime registration.",
            { substrateRoot: options.substrateRoot },
          ),
        )
      }
      const frontEntrances = yield* staticFrontEntrances(options)
      runtimeStartAttempted = true
      yield* Scope.provide(lifecycleScope)(
        startGatewayRuntimeInContext(runtime),
      )
      const serverOptions: GatewayHttpServerOptions = {
        host,
        webhookPort: options.webhookPort,
        port:
          options.port ??
          normalizeRuntimePort(
            process.env.OUTER_WEB_DEV_GATEWAY_PORT ??
              process.env.OUTER_GATEWAY_PORT,
          ),
        corsOrigins:
          options.corsOrigins ??
          process.env.OUTER_GATEWAY_CORS_ORIGINS?.split(",")
            .map((origin) => origin.trim())
            .filter(Boolean),
        allowedHosts:
          options.allowedHosts ?? envList("OUTER_GATEWAY_ALLOWED_HOSTS"),
        allowedOrigins:
          options.allowedOrigins ?? envList("OUTER_GATEWAY_ALLOWED_ORIGINS"),
        addresses: options.addresses,
        webShellMode:
          options.webShellMode ??
          (process.env.OUTER_WEB_SHELL_MODE === "attached"
            ? "attached"
            : "detached"),
        httpLogs: options.httpLogs,
        frontEntrances,
        substrate: Option.isSome(lease)
          ? { epoch: lease.value.hold.epoch }
          : options.substrate,
        shutdown: options.shutdown,
      }
      server = yield* startGatewayHttpServer(gateway, runtime, serverOptions)
      const serverContext = yield* Effect.context<GatewayUnknownValue>()
      closeFrontDoor = yield* (yield* GatewayFrontDoor).install({
        main: { host, port: server.port },
        open: (listener) =>
          openGatewayFrontListener(
            gateway,
            runtime,
            serverOptions,
            listener,
          ).pipe(Effect.provideContext(serverContext)),
      })
      yield* Effect.logInfo(`Outer gateway listening at ${server.url}`)

      if (options.substrateRoot) {
        if (Option.isNone(lease)) {
          return yield* Effect.die(
            new Error(
              "Substrate lease invariant violated after gateway pointer preflight.",
            ),
          )
        }
        if (!options.gatewayHostRegistration) {
          return yield* Effect.die(
            new Error(
              "Gateway host registration invariant violated after pointer preflight.",
            ),
          )
        }
        const pointer = yield* publishGatewayPointer({
          substrateRoot: options.substrateRoot,
          url: gatewayPointerUrlForServer(server),
          registration: options.gatewayHostRegistration,
          hold: lease.value.hold,
        }).pipe(Effect.provide(pointerPlatformLayer))
        yield* Effect.logInfo(
          `Gateway host registration published: ${pointer.url} (epoch ${pointer.epoch}, instance ${pointer.instanceId})`,
        )
        if (options.onGatewayPointerPublished) {
          yield* options.onGatewayPointerPublished(pointer)
        }
      }

      if (options.shutdownSignal) {
        yield* Effect.callback<void>((resume) => {
          const onAbort = () => {
            options.shutdownSignal?.removeEventListener("abort", onAbort)
            resume(Effect.void)
          }
          if (options.shutdownSignal?.aborted) {
            resume(Effect.void)
            return
          }
          options.shutdownSignal?.addEventListener("abort", onAbort, {
            once: true,
          })
        })
        return yield* Effect.void
      }

      return yield* Effect.never
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Effect.logInfo("Gateway shutdown started")
          if (options.shutdownStarted) yield* options.shutdownStarted
          if (runtimeStartAttempted)
            yield* prepareGatewayModulesToStop(gateway, runtime.plan)
          if (server && options.beforeShutdown)
            yield* options.beforeShutdown.pipe(
              Effect.timeout(BEFORE_SHUTDOWN_BOUND),
              Effect.ignore,
            )
          if (options.substrateRoot && options.gatewayHostRegistration) {
            const invalidated = yield* invalidateGatewayPointer({
              substrateRoot: options.substrateRoot,
              instanceId: options.gatewayHostRegistration.instanceId,
            }).pipe(Effect.provide(pointerPlatformLayer), Effect.option)
            if (
              Option.isSome(invalidated) &&
              options.onGatewayPointerPublished
            ) {
              yield* options
                .onGatewayPointerPublished(invalidated.value)
                .pipe(Effect.timeout(STOPPING_POINTER_BOUND), Effect.ignore)
            }
          }
          yield* closeFrontDoor
          if (server) {
            const closing = yield* Effect.forkDetach(server.close())
            const closed = yield* Effect.interruptible(
              Fiber.await(closing),
            ).pipe(Effect.timeoutOption(SERVER_CLOSE_BOUND))
            if (Option.isSome(closed))
              yield* Effect.logInfo("Gateway HTTP server stopped")
            else
              yield* Effect.logWarning(
                `The Gateway HTTP server did not stop within ${SERVER_CLOSE_BOUND}, so shutdown goes on and leaves the requests still open to end on their own.`,
                {
                  openRequests:
                    options.openRequests === undefined
                      ? null
                      : yield* options.openRequests,
                },
              )
          }
          yield* Scope.close(lifecycleScope, Exit.void)
          yield* Effect.logInfo("Gateway runtime lifecycle scope stopped")
          if (runtimeStartAttempted) {
            yield* stopGatewayRuntimeInContext(runtime)
            yield* Effect.logInfo("Gateway runtime stop completed")
          }
        }).pipe(Effect.orDie),
      ),
    )
  })
  return requirePinnedInternalTokenForHost(host).pipe(
    Effect.andThen(Effect.provide(program, runtimeLayer)),
    Effect.tap(() =>
      Effect.logInfo("Gateway runtime layer shutdown completed"),
    ),
  )
}
