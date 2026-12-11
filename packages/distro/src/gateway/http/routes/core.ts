import { gatewayUpdateProbation } from "#outer/gateway/update-probation"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { ProductPluginLifecycleService } from "#outer/plugins/product-plugins"
import { createHash, timingSafeEqual } from "node:crypto"
import { UsersAuthService } from "@outer/gate"
import { type GatewayUnknownValue } from "@outer/gate/contracts/common"
import { isFrontEntranceRequest } from "@outer/gate/http"
import { SubstrateLeaseService } from "@outer/gate/substrate"
import {
  SqliteGatewayDatabase,
  sqliteGatewaySchema,
} from "@outer/gate-adapters/sqlite"
import { Effect, Option, Schema } from "effect"
import { offsiteBackupHealthFromEnv } from "#outer/database/substrate-backup-offsite"
import { OuterRuntimeLifecycleReadiness } from "#outer/runtime/services/runtime-lifecycle-readiness"
import { gatewayVersion } from "#outer/gateway/version"
import {
  isLoopbackRequest,
  requestShellOrigin,
} from "#outer/gateway/http/fields"
import { webBootstrap } from "#outer/gateway/http/lease"
import { GATEWAY_QUIT_REASON } from "#outer/local-places/quit-reason"
import {
  badRequest,
  forbidden,
  forbiddenWithoutCors,
  jsonResponse,
  jsonResponseWithoutCors,
  notReady,
  ok,
  unauthorized,
  unauthorizedWithoutCors,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"

const LOCAL_BOOTSTRAP_SECRET_ENV = "OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET"
const LOCAL_BOOTSTRAP_SECRET_HEADER = "x-outer-local-bootstrap-secret"

const ReadinessErrorSchema = Schema.Struct({
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
})
type ReadinessError = Schema.Schema.Type<typeof ReadinessErrorSchema>

function configuredShutdownToken(): string | null {
  const token = process.env.OUTER_GATEWAY_SHUTDOWN_TOKEN?.trim()
  return token || null
}

function configuredLocalBootstrapSecret(): string | null {
  const secret = process.env[LOCAL_BOOTSTRAP_SECRET_ENV]?.trim()
  return secret || null
}

function secretDigest(input: string): Buffer {
  return createHash("sha256").update(input).digest()
}

function constantTimeSecretEqual(left: string, right: string): boolean {
  return timingSafeEqual(secretDigest(left), secretDigest(right))
}

function hasValidLocalBootstrapSecret(
  request: GatewayRouteContext["request"],
): boolean {
  const configuredSecret = configuredLocalBootstrapSecret()
  const providedSecret = request.headers[LOCAL_BOOTSTRAP_SECRET_HEADER]?.trim()
  return (
    configuredSecret !== null &&
    providedSecret !== undefined &&
    providedSecret !== "" &&
    constantTimeSecretEqual(configuredSecret, providedSecret)
  )
}

export function localTokenOriginError(
  request: GatewayRouteContext["request"],
): string | null {
  const origin = request.headers.origin?.trim()
  if (!origin) return null
  return origin === requestShellOrigin(request)
    ? null
    : "Origin is not allowed for local token routes"
}

export function localTokenAuthError(
  context: Pick<GatewayRouteContext, "auth" | "request">,
): string | null {
  if (context.auth !== null) return null
  if (!isLoopbackRequest(context.request)) {
    return "Local token routes require loopback or bearer auth"
  }
  if (!hasValidLocalBootstrapSecret(context.request)) {
    return "Local token routes require a valid bootstrap secret"
  }
  return null
}

export function isLocalTokenRoutePath(pathname: string): boolean {
  return (
    pathname === "/__outer/web/bootstrap" ||
    pathname === "/__outer/web/local-token/refresh" ||
    pathname === "/__outer/web/client-live/sessions" ||
    pathname.startsWith("/__outer/web/client-live/sessions/")
  )
}

const READY_PROBE_SNAPSHOT_ID = "gateway.ready.probe"

type GatewayReadiness =
  | {
      readonly ready: true
      readonly substrateEpoch: number
    }
  | {
      readonly ready: false
      readonly message: string
      readonly reason: string
      readonly substrateEpoch: number | null
    }

function readyReadiness(substrateEpoch: number): GatewayReadiness {
  return {
    ready: true,
    substrateEpoch,
  }
}

function notReadyReadiness(input: {
  readonly reason: string
  readonly message: string
  readonly substrateEpoch: number | null
}): GatewayReadiness {
  return {
    ready: false,
    reason: input.reason,
    message: input.message,
    substrateEpoch: input.substrateEpoch,
  }
}

function readinessError(error: GatewayUnknownValue) {
  return Schema.decodeUnknownOption(ReadinessErrorSchema)(error).pipe(
    Option.getOrElse((): ReadinessError => ({})),
  )
}

function captureError<A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<E | undefined, never, R> {
  return effect.pipe(
    Effect.map(() => undefined),
    Effect.catch((error) => Effect.succeed(error)),
  )
}

function gatewayReadiness() {
  return Effect.gen(function* () {
    const lease = yield* Effect.serviceOption(SubstrateLeaseService)
    if (Option.isNone(lease)) {
      return notReadyReadiness({
        reason: "substrate_lease_missing",
        message: "Gateway readiness requires a held substrate lease.",
        substrateEpoch: null,
      })
    }

    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isNone(database)) {
      return notReadyReadiness({
        reason: "database_missing",
        message: "Gateway readiness requires an open SQLite database.",
        substrateEpoch: lease.value.hold.epoch,
      })
    }

    const runtimeReadiness = yield* Effect.serviceOption(
      OuterRuntimeLifecycleReadiness,
    )
    if (
      Option.isSome(runtimeReadiness) &&
      !(yield* gatewayUpdateProbation) &&
      !(yield* runtimeReadiness.value.isAttemptRecoveryReady)
    ) {
      return notReadyReadiness({
        reason: "attempt_recovery_pending",
        message: "Gateway readiness requires completed Attempt recovery.",
        substrateEpoch: lease.value.hold.epoch,
      })
    }

    const savedAt = new Date().toISOString()
    const dbError = yield* captureError(
      database.value.db
        .insert(sqliteGatewaySchema.gatewayStateSnapshots)
        .values({
          id: READY_PROBE_SNAPSHOT_ID,
          version: 1,
          savedAt,
          data: "{}",
        })
        .onConflictDoUpdate({
          target: sqliteGatewaySchema.gatewayStateSnapshots.id,
          set: {
            version: 1,
            savedAt,
            data: "{}",
          },
        })
        .run(),
    )
    if (dbError) {
      const currentError = readinessError(dbError)
      return notReadyReadiness({
        reason: currentError.code ?? "database_unwritable",
        message:
          currentError.message ??
          "The gateway SQLite database refused the readiness write probe.",
        substrateEpoch: lease.value.hold.epoch,
      })
    }

    return readyReadiness(lease.value.hold.epoch)
  }).pipe(
    Effect.catch((error) => {
      const currentError = readinessError(error)
      return Effect.succeed(
        notReadyReadiness({
          reason: currentError.code ?? "readiness_probe_failed",
          message: currentError.message ?? "Gateway readiness probe failed.",
          substrateEpoch: null,
        }),
      )
    }),
  )
}

function requestShutdownAfterResponse(input: {
  readonly requestShutdown: (reason: string) => void
  readonly reason: string
}) {
  const timeout = setTimeout(() => {
    input.requestShutdown(input.reason)
  }, 0)
  timeout.unref?.()
}

function localTokenRefusal(input: GatewayRouteInput) {
  const originError = localTokenOriginError(input.request)
  if (originError) return forbiddenWithoutCors(originError)
  const authError = localTokenAuthError({ ...input, auth: null })
  if (authError) return unauthorizedWithoutCors(authError)
  return undefined
}

function readHealth(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const readiness = yield* gatewayReadiness()
    const offsiteBackup = yield* offsiteBackupHealthFromEnv()
    const health = {
      ...gatewayVersion({
        substrateEpoch:
          readiness.substrateEpoch ?? options.substrate?.epoch ?? null,
      }),
      uptimeSeconds: Math.floor(process.uptime()),
      ready: readiness.ready,
      backup: {
        offsite: offsiteBackup,
      },
    }
    return jsonResponse(
      request,
      options,
      readiness.ready ? health : { ...health, readyReason: readiness.reason },
    )
  })
}

function readReadiness(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    const readiness = yield* gatewayReadiness()
    if (!readiness.ready) {
      return notReady(request, options, {
        message: readiness.message,
        details: {
          reason: readiness.reason,
          substrateEpoch: readiness.substrateEpoch,
        },
      })
    }
    return ok(request, options, {
      status: "ready",
      substrateEpoch: readiness.substrateEpoch,
    })
  })
}

function shutdownGateway(input: GatewayRouteInput) {
  const { options, request } = input
  return Effect.gen(function* () {
    if (isFrontEntranceRequest(request))
      return forbidden(
        request,
        options,
        "The Gateway shuts down only from this computer, not through a network entrance.",
      )
    const configuredToken = configuredShutdownToken()
    const suppliedToken = request.headers["x-outer-shutdown-token"]?.trim()
    if (
      !configuredToken ||
      !suppliedToken ||
      !constantTimeSecretEqual(configuredToken, suppliedToken)
    ) {
      return unauthorized(request, options, "Invalid shutdown token")
    }
    if (!options.shutdown) {
      return badRequest(request, options, "Gateway shutdown is unavailable")
    }
    if (request.headers["x-outer-shutdown-mode"] === "when-idle") {
      const plugins = yield* Effect.serviceOption(ProductPluginLifecycleService)
      if (
        Option.isSome(plugins) &&
        plugins.value.hasActiveDownloads &&
        (yield* plugins.value.hasActiveDownloads)
      )
        return jsonResponse(
          request,
          options,
          { ok: true, data: { queued: false, reason: "installing_plugins" } },
          409,
        )
      const scheduler = yield* Effect.serviceOption(AttemptSchedulerService)
      if (Option.isNone(scheduler) || !scheduler.value.prepareIdleShutdown) {
        return badRequest(request, options, "Idle shutdown is unavailable")
      }
      if (!(yield* scheduler.value.prepareIdleShutdown())) {
        return jsonResponse(
          request,
          options,
          { ok: true, data: { queued: false, reason: "active_task" } },
          409,
        )
      }
    }
    const shutdown = options.shutdown
    yield* Effect.sync(() =>
      requestShutdownAfterResponse({
        requestShutdown: shutdown.request,
        reason:
          request.headers["x-outer-shutdown-mode"] === "when-idle" ||
          request.headers["x-outer-shutdown-intent"] === "restart"
            ? "http_shutdown_restart"
            : GATEWAY_QUIT_REASON,
      }),
    )
    return jsonResponse(
      request,
      options,
      { ok: true, data: { queued: true } },
      200,
      { connection: "close" },
    )
  })
}

export const coreOperations = {
  "gateway.health": readHealth,
  "gateway.ready": readReadiness,
} satisfies GatewayOperationHandlers

export const coreNonApiRoutes = {
  "web.bootstrap": (input) =>
    Effect.gen(function* () {
      const refused = localTokenRefusal(input)
      if (refused) return refused
      const session = yield* (yield* UsersAuthService).currentAuthToken()
      return webBootstrap(
        input.request,
        input.options,
        session.userId,
        session.token,
      )
    }),
  "web.localToken.refresh": (input) =>
    Effect.gen(function* () {
      const refused = localTokenRefusal(input)
      if (refused) return refused
      const session = yield* (yield* UsersAuthService).currentAuthToken()
      return jsonResponseWithoutCors({
        token: session.token,
        authUserId: session.userId,
      })
    }),
  "gateway.version": (input) =>
    Effect.succeed(
      jsonResponse(
        input.request,
        input.options,
        gatewayVersion({
          substrateEpoch: input.options.substrate?.epoch ?? null,
        }),
      ),
    ),
  "server.shutdown": shutdownGateway,
} satisfies GatewayNonApiHandlers
