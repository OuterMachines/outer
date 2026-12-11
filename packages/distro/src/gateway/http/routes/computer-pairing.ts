import { personRef } from "@outer/gate/contracts/context-identity"
import { LeadChannelEndpoint } from "#outer/lead/lead-channel-end"
import { ComputerLeadOrderInputSchema } from "@outer/gate/contracts/computer-lead"
import {
  leadOverviewFor,
  setLeadOrder,
} from "#outer/computers/computer-lead-order"
import {
  ComputerRemoveInputSchema,
  ComputerResyncInputSchema,
  ComputerJoinInputSchema,
  COMPUTER_PAIR_HANDOVER_BODY_MAXIMUM_BYTES,
  ComputerJoinStatusInputSchema,
  ComputerPairHandoverInputSchema,
  ComputerPairingCodeInputSchema,
  ComputerPairingService,
  ComputerPairRequestInputSchema,
  ComputerPairStatusInputSchema,
  ComputerReleaseReportInputSchema,
  ComputerUpdateOuterInputSchema,
  SignedComputerPairApprovalSchema,
} from "@outer/gate/contracts/computer-pairing"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Result, Schema, Stream } from "effect"
import { heardOnPairing } from "#outer/fleet/peer-protocol"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  createPairingRateLimitState,
  COMPUTER_PAIRING_RATE_LIMIT_CONFIG,
  outstandingPairRequestLimitResponse,
  pairPollLimitResponse,
  trackPairRequest,
} from "#outer/apps/pairing-rate-limit"
import {
  jsonResponse,
  notFound,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { isLoopbackRequest } from "#outer/gateway/http/fields"
import {
  acceptFirstAccountSetupCode,
  FIRST_ACCOUNT_SETUP_CODE_HEADER,
  retireFirstAccountSetupCode,
} from "#outer/gateway/http/first-account-setup-code"
import { localTokenAuthError } from "#outer/gateway/http/routes/core"
import {
  isComputerPairingError,
  ComputerPairHandoverUnauthenticated,
  ComputerPairHandoverUnavailable,
} from "#outer/computers/computer-pairing-service"
import { PairingCodeRefused } from "#outer/pairing/device-pairings"

const computerPairingRateLimitState = createPairingRateLimitState()

const HANDOVER_TOO_LARGE = "The handover is larger than this computer reads."

type ComputerPairingRouteContext = Pick<
  GatewayRouteContext,
  "options" | "request" | "url" | "pathname" | "auth"
>

function isPerson(context: ComputerPairingRouteContext) {
  return (
    context.auth?.authPrincipal === "user_access_token" ||
    context.auth?.authPrincipal === "admin_env"
  )
}

function isComputer(context: ComputerPairingRouteContext) {
  return context.auth?.authPrincipal === "computer_token"
}

function decodeBody<A, I>(
  context: ComputerPairingRouteContext,
  schema: Schema.Codec<A, I>,
) {
  return readJsonBody(context.request).pipe(
    Effect.flatMap((value) =>
      decodeRequest(schema, { onExcessProperty: "error" })(value ?? {}),
    ),
  )
}

function heardJoiner(
  context: ComputerPairingRouteContext,
  joined: { readonly status: string; readonly computerId: string },
) {
  return joined.status === "approved"
    ? Effect.gen(function* () {
        yield* heardOnPairing({
          database: yield* SqliteGatewayDatabase,
          peerComputerId: joined.computerId,
          headers: context.request.headers,
        })
      })
    : Effect.void
}

function requestOrigin(context: ComputerPairingRouteContext) {
  const host = context.request.headers.host?.trim()
  if (host === undefined || host === "") return null
  return `${context.url.protocol}//${host}`
}

function trackedRequest(input: {
  readonly pairId: string
  readonly status: string
  readonly expiresAt: string
}) {
  trackPairRequest({
    state: computerPairingRateLimitState,
    result: {
      request: {
        id: input.pairId,
        status: input.status,
        expiresAt: input.expiresAt,
      },
    },
    nowMs: Date.now(),
  })
}

function answerPairing<A, E, R>(
  context: ComputerPairingRouteContext,
  effect: Effect.Effect<A, E, R>,
  status = 200,
) {
  const { request, options } = context
  return effect.pipe(
    Effect.map((value) => ok(request, options, value, status)),
    Effect.catch((error) =>
      isComputerPairingError(error)
        ? Effect.succeed(
            jsonResponse(
              request,
              options,
              { code: error.code, message: error.message },
              error.code === "not_authorized" ? 403 : 409,
            ),
          )
        : error instanceof PairingCodeRefused
          ? Effect.succeed(
              jsonResponse(
                request,
                options,
                { code: error.code, message: error.message },
                error.code === "pairing_code_invalid" ? 403 : 409,
              ),
            )
          : Effect.fail(error),
    ),
  )
}

export const computerPairingOperations = {
  "computers.pair.overview": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      if (!isPerson(context) && !isComputer(context))
        return unauthorized(
          context.request,
          context.options,
          "Adding a computer needs you signed in.",
        )
      return yield* answerPairing(
        context,
        Effect.gen(function* () {
          const overview = yield* service.overview({
            syncFaultTasksAfter: context.url.searchParams.get(
              "syncFaultTasksAfter",
            ),
            requestOrigin: requestOrigin(context),
          })
          const who = yield* service.whoAsks
          const lead = yield* leadOverviewFor(who, overview.leadConnection)
          const endpoints = yield* LeadChannelEndpoint
          const view = overview.leadConnection
            ? {
                ...overview,
                leadConnection: {
                  ...overview.leadConnection,
                  channels: endpoints.snapshots(personRef(who.personId)),
                },
              }
            : overview
          return Option.isSome(lead) ? { ...view, lead: lead.value } : view
        }),
      )
    }),
  "computers.lead.order.set": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      if (!isPerson(context))
        return unauthorized(
          context.request,
          context.options,
          "Choosing the lead computer needs you signed in.",
        )
      const input = yield* decodeBody(context, ComputerLeadOrderInputSchema)
      return yield* answerPairing(
        context,
        service.whoAsks.pipe(Effect.flatMap((who) => setLeadOrder(who, input))),
      )
    }),
  "computers.pair.info": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      return yield* answerPairing(context, service.info())
    }),
  "computers.pair.infoForCode": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      const input = yield* decodeBody(context, ComputerPairingCodeInputSchema)
      return yield* answerPairing(context, service.infoForCode(input))
    }),
  "computers.pair.remove": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      if (!isPerson(context) && !isComputer(context))
        return unauthorized(
          context.request,
          context.options,
          "Removing a computer needs you signed in.",
        )
      const input = yield* decodeBody(context, ComputerRemoveInputSchema)
      return yield* answerPairing(context, service.remove(input))
    }),
  "computers.pair.update": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      if (!isPerson(context))
        return unauthorized(
          context.request,
          context.options,
          "Updating a computer needs you signed in.",
        )
      const input = yield* decodeBody(context, ComputerUpdateOuterInputSchema)
      return yield* answerPairing(context, service.updateOuter(input))
    }),
  "computers.pair.check": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      if (!isPerson(context))
        return unauthorized(
          context.request,
          context.options,
          "Checking a computer for updates needs you signed in.",
        )
      const input = yield* decodeBody(context, ComputerUpdateOuterInputSchema)
      return yield* answerPairing(context, service.checkOuter(input))
    }),
  "computers.pair.resync": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      if (!isPerson(context))
        return unauthorized(
          context.request,
          context.options,
          "Resyncing a computer needs you signed in.",
        )
      const input = yield* decodeBody(context, ComputerResyncInputSchema)
      return yield* answerPairing(context, service.resync(input))
    }),
} satisfies GatewayOperationHandlers

export const computerPairingNonApiRoutes = {
  "computers.pair.requests": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      const limited = outstandingPairRequestLimitResponse({
        context,
        state: computerPairingRateLimitState,
        config: COMPUTER_PAIRING_RATE_LIMIT_CONFIG,
        nowMs: Date.now(),
      })
      if (limited) return limited
      const input = yield* decodeBody(context, ComputerPairRequestInputSchema)
      return yield* answerPairing(
        context,
        service.createPairRequest(input).pipe(
          Effect.tap((created) => Effect.sync(() => trackedRequest(created))),
          Effect.tap((created) =>
            heardJoiner(context, {
              status: created.status,
              computerId: input.statement.requester.identity.computerId,
            }),
          ),
        ),
        201,
      )
    }),
  "computers.pair.status": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const { request, options } = context
      const service = yield* ComputerPairingService
      const input = yield* decodeBody(context, ComputerPairStatusInputSchema)
      const limited = pairPollLimitResponse({
        context,
        state: computerPairingRateLimitState,
        config: COMPUTER_PAIRING_RATE_LIMIT_CONFIG,
        pairingId: input.statement.pairId,
        nowMs: Date.now(),
      })
      if (limited) return limited
      const status = yield* service.pairRequestStatus(input)
      if (status === null) return notFound(request, options)
      trackedRequest(status)
      yield* heardJoiner(context, {
        status: status.status,
        computerId: input.statement.requester.computerId,
      })
      return ok(request, options, status)
    }),
  "computers.pair.handover": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const { request, options } = context
      const service = yield* ComputerPairingService
      const refusal = (status: number) =>
        jsonResponse(
          request,
          options,
          {
            code: "handover_refused",
            message:
              "This computer takes no handover from this request: it must be a restored computer's own fresh offer of a pairing this computer holds.",
          },
          status,
        )
      const stated = Number(request.headers["content-length"] ?? "0")
      if (
        Number.isFinite(stated) &&
        stated > COMPUTER_PAIR_HANDOVER_BODY_MAXIMUM_BYTES
      )
        return refusal(413)
      const read = yield* request.stream.pipe(
        Stream.runFoldEffect(
          () => new Uint8Array(0),
          (prior, chunk) => {
            if (
              prior.byteLength + chunk.byteLength >
              COMPUTER_PAIR_HANDOVER_BODY_MAXIMUM_BYTES
            )
              return Effect.fail(HANDOVER_TOO_LARGE)
            const bytes = new Uint8Array(prior.byteLength + chunk.byteLength)
            bytes.set(prior)
            bytes.set(chunk, prior.byteLength)
            return Effect.succeed(bytes)
          },
        ),
        Effect.timeout("10 seconds"),
        Effect.map((bytes) => Result.succeed(bytes)),
        Effect.catch((cause) =>
          Effect.succeed(Result.fail(cause === HANDOVER_TOO_LARGE ? 413 : 400)),
        ),
      )
      if (Result.isFailure(read)) return refusal(read.failure)
      const input = yield* decodeRequest(
        Schema.fromJsonString(ComputerPairHandoverInputSchema),
        { onExcessProperty: "error" },
      )(new TextDecoder().decode(read.success))
      return yield* service.takeHandover(input).pipe(
        Effect.map((answered) => ok(request, options, answered)),
        Effect.catchIf(
          (error): error is ComputerPairHandoverUnauthenticated =>
            error instanceof ComputerPairHandoverUnauthenticated,
          () => Effect.succeed(refusal(401)),
        ),
        Effect.catchIf(
          (error): error is ComputerPairHandoverUnavailable =>
            error instanceof ComputerPairHandoverUnavailable,
          (unavailable) =>
            Effect.succeed(
              jsonResponse(
                request,
                options,
                { code: "handover_unavailable", message: unavailable.reason },
                503,
              ),
            ),
        ),
      )
    }),
  "computers.pair.removed": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      if (!isComputer(context))
        return unauthorized(
          context.request,
          context.options,
          "Only a paired computer can say it left the fleet.",
        )
      return yield* answerPairing(context, service.removedByPeer())
    }),
  "computers.pair.release": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      if (localTokenAuthError({ ...context, auth: null }) !== null)
        return unauthorized(
          context.request,
          context.options,
          "Only the desktop app that started this computer's Gateway reports its Outer.",
        )
      const input = yield* decodeBody(context, ComputerReleaseReportInputSchema)
      return yield* answerPairing(context, service.reportRelease(input))
    }),
  "computers.pair.accept": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      const input = yield* decodeBody(context, SignedComputerPairApprovalSchema)
      return yield* answerPairing(context, service.accept(input))
    }),
  "computers.pair.join": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      let usedSetupCode = false
      if (!context.auth && !isLoopbackRequest(context.request)) {
        const setupCodeAccepted = yield* acceptFirstAccountSetupCode(
          context.request.headers[FIRST_ACCOUNT_SETUP_CODE_HEADER],
        )
        if (!setupCodeAccepted)
          return unauthorized(
            context.request,
            context.options,
            "Joining a fleet before setup requires loopback access or the setup code shown where Outer started.",
          )
        usedSetupCode = true
      }
      const input = yield* decodeBody(context, ComputerJoinInputSchema)
      return yield* answerPairing(
        context,
        service
          .join(input)
          .pipe(
            Effect.tap((joined) =>
              usedSetupCode && joined.status === "approved"
                ? retireFirstAccountSetupCode
                : Effect.void,
            ),
          ),
        201,
      )
    }),
  "computers.pair.joinStatus": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      let usedSetupCode = false
      if (!context.auth && !isLoopbackRequest(context.request)) {
        const setupCodeAccepted = yield* acceptFirstAccountSetupCode(
          context.request.headers[FIRST_ACCOUNT_SETUP_CODE_HEADER],
        )
        if (!setupCodeAccepted)
          return unauthorized(
            context.request,
            context.options,
            "Checking join status before setup requires loopback access or the setup code shown where Outer started.",
          )
        usedSetupCode = true
      }
      const input = yield* decodeBody(context, ComputerJoinStatusInputSchema)
      return yield* answerPairing(
        context,
        service
          .joinStatus(input)
          .pipe(
            Effect.tap((status) =>
              usedSetupCode && status.status === "approved"
                ? retireFirstAccountSetupCode
                : Effect.void,
            ),
          ),
      )
    }),
} satisfies GatewayNonApiHandlers
