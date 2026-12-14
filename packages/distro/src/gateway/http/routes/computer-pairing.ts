import {
  isPersonalDevice,
  deviceRequestedScopes,
} from "#outer/gateway/http/paired-device-operations"
import { requiredAppRouteAllowed } from "#outer/gateway/http/routes/public-apps/access"
import { OFFLINE_ACCESS_DEVICE_SCOPES } from "@outer/gate/contracts/app-management"
import { personRef } from "@outer/gate/contracts/context-identity"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import { and, count, eq, ne } from "drizzle-orm"
import { LeadChannelEndpoint } from "#outer/lead/lead-channel-end"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadRecordSender } from "#outer/lead/lead-record-sender"
import { outerRecords } from "#outer/lead/records-schema"
import { NO_TASK_CONTENT } from "#outer/task/projections/content"
import { TaskQueryService } from "#outer/task/queries/service"
import { taskContinuitySummary } from "#outer/execution-host/task-continuity"
import {
  ComputerLeadOrderInputSchema,
  ComputerLeadTakeOverInputSchema,
  ComputerOfflineInputSchema,
} from "@outer/gate/contracts/computer-lead"
import { offlineChoices } from "#outer/computers/offline-choices"
import {
  leadOverviewFor,
  setLeadOrder,
  takeOverLead,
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
  forbidden,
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

const readTaskContinuity = (taskId: string, personId: string) =>
  Effect.gen(function* () {
    const owner = personRef(personId)
    const queries = yield* TaskQueryService
    const task = yield* queries
      .getTaskForOwner({
        taskId,
        ownerPrincipal: owner,
        reader: { kind: "person", personId },
        window: NO_TASK_CONTENT,
      })
      .pipe(
        Effect.catchTag("TaskTenancyOwnerFailure", () =>
          Effect.succeed(Option.none()),
        ),
      )
    if (Option.isNone(task)) return undefined
    const spaceId = task.value.spaceRef.spaceId
    const ownerId = leadOwnerId(owner)
    const database = yield* SqliteGatewayDatabase
    const counts = yield* database.db
      .select({ state: outerRecords.state, total: count() })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.owner, ownerId),
          eq(outerRecords.scopeKind, "space"),
          eq(outerRecords.scopeIdentityId, spaceId),
          eq(outerRecords.recordRef, taskId),
          eq(outerRecords.stream, "task"),
          ne(outerRecords.state, "confirmed"),
        ),
      )
      .groupBy(outerRecords.state)
      .all()
      .pipe(Effect.option)
    if (Option.isNone(counts)) return undefined
    const attempt = task.value.attempts.at(-1)
    const host = attempt?.placeHost ?? attempt?.place?.host
    return {
      id: taskId,
      placeId: attempt?.place?.placeId,
      computerId: host?.computerId,
      waitingFor: attempt?.waiting?.statement,
      ...(yield* taskContinuitySummary({ ownerId, taskId, spaceId })),
      waiting:
        counts.value.find((entry) => entry.state === "pending")?.total ?? 0,
      setAside:
        counts.value.find((entry) => entry.state === "set_aside")?.total ?? 0,
    }
  })

export function computerOfflineAccess(personId: string) {
  return Effect.gen(function* () {
    const owner = personRef(personId)
    const endpoints = yield* LeadChannelEndpoint
    return {
      offline: yield* endpoints.offline.view(owner),
      offlineChoices: yield* offlineChoices(owner),
    }
  })
}

export const computerPairingOperations = {
  "computers.continuity": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      if (
        !isPerson(context) &&
        !(isPersonalDevice(context.auth) && requiredAppRouteAllowed(context))
      )
        return unauthorized(
          context.request,
          context.options,
          "Sign in to see your connections.",
        )
      const service = yield* ComputerPairingService
      const { personId } = yield* service.whoAsks
      const owner = personRef(personId)
      const endpoints = yield* LeadChannelEndpoint
      const records = yield* LeadRecordSender
      const connections = yield* LeadConnections
      const taskId = context.url.searchParams.get("taskId")
      const task = taskId
        ? yield* readTaskContinuity(taskId, personId)
        : undefined
      const blocked = yield* records.blocked(owner)
      return ok(context.request, context.options, {
        connection: {
          ...(yield* connections.view(owner)),
          waitingRecords: yield* records.waiting(owner),
          ...(blocked === undefined ? {} : { blocked }),
          channels: endpoints.snapshots(owner),
          routeDecisions: endpoints.decisions(owner),
        },
        offline: yield* endpoints.offline.view(owner),
        ...(task === undefined ? {} : { task }),
      })
    }),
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
                  routeDecisions: endpoints.decisions(personRef(who.personId)),
                },
              }
            : overview
          const result = Option.isSome(lead)
            ? { ...view, lead: lead.value }
            : view
          if (!isPerson(context)) return result
          return {
            ...result,
            ...(yield* computerOfflineAccess(who.personId)),
          }
        }),
      )
    }),
  "computers.offline.set": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      if (!isPerson(context)) {
        if (!context.auth || !requiredAppRouteAllowed(context))
          return unauthorized(
            context.request,
            context.options,
            "Sign in to change offline access.",
          )
        if (
          !(yield* deviceRequestedScopes(
            context.auth,
            OFFLINE_ACCESS_DEVICE_SCOPES,
          ))
        )
          return forbidden(
            context.request,
            context.options,
            "Pair this phone again on this computer to change offline access.",
          )
      }
      const request = yield* decodeBody(context, ComputerOfflineInputSchema)
      const who = yield* (yield* ComputerPairingService).whoAsks
      const owner = personRef(who.personId)
      const refused = (message: string) =>
        jsonResponse(
          context.request,
          context.options,
          { code: "refused", message },
          409,
        )
      if (request.enabled) {
        const space = (yield* offlineChoices(owner)).find(
          (option) => option.spaceId === request.spaceId,
        )
        if (
          !space ||
          (!request.folderIds.length && !request.placeIds.length) ||
          request.folderIds.some(
            (id) => !space.folders.some((folder) => folder.id === id),
          ) ||
          request.placeIds.some(
            (id) => !space.places.some((place) => place.id === id),
          )
        )
          return refused(
            "Choose an accessible Folder or an isolated Place on this computer.",
          )
      }
      const error = yield* (yield* LeadChannelEndpoint).offline.configure(
        owner,
        request,
      )
      return error
        ? refused(error)
        : ok(context.request, context.options, { saved: true })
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
  "computers.lead.takeOver": (context: ComputerPairingRouteContext) =>
    Effect.gen(function* () {
      const service = yield* ComputerPairingService
      if (!isPerson(context))
        return unauthorized(
          context.request,
          context.options,
          "Taking over as lead needs you signed in.",
        )
      const input = yield* decodeBody(context, ComputerLeadTakeOverInputSchema)
      return yield* answerPairing(
        context,
        service.whoAsks.pipe(Effect.flatMap((who) => takeOverLead(who, input))),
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
