import { answerInstance } from "#outer/fleet/gateway-instance-proof"
import { decodePeerMessage } from "@outer/gate/contracts/peer-wire"
import { HttpServerResponse } from "effect/http"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { ComputerAuthContextSchema } from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type FleetInstancePresence,
  FLEET_FACT_SYNC_REQUEST_MAX_BYTES,
} from "@outer/gate/contracts/fleet-fact-sync"
import { Effect, Option, Schema, Stream } from "effect"
import {
  answerPeerProtocol,
  askedPeerProtocol,
} from "#outer/fleet/peer-protocol"
import { peerReplyForOlder } from "#outer/gateway/http/peer-reply"
import { decodePeerBody } from "#outer/fleet/peer-body-encoding"
import {
  peerOk,
  peerRequestEncoding,
} from "#outer/gateway/http/routes/peer-answers"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  gatewayInstanceWatchOf,
  gatewayStoodDown,
  gatewayTwinsOf,
  ownGatewayInstance,
} from "#outer/fleet/gateway-instance"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { FleetBlobPeerExchange } from "#outer/fleet/blob-peer-exchange"
import {
  RateLimiterService,
  rateLimitExceededResponse,
} from "#outer/gateway/http/rate-limiter"
import {
  badRequest,
  jsonResponse,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

const FLEET_FACT_SYNC_PEER_REQUESTS_PER_MINUTE = 12_000
const FLEET_FACT_SYNC_GLOBAL_REQUESTS_PER_MINUTE = 48_000
type FleetFactSyncRouteContext = Pick<
  GatewayRouteContext,
  "request" | "options" | "pathname" | "auth"
>

function readFleetFactSyncRequest(context: FleetFactSyncRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const decodedAuth = yield* Schema.decodeUnknownEffect(
      ComputerAuthContextSchema,
    )(context.auth).pipe(Effect.option)
    if (Option.isNone(decodedAuth))
      return unauthorized(
        request,
        options,
        "Fact synchronization requires authenticated full-computer transport.",
      )
    const auth = decodedAuth.value
    const local = yield* LocalComputerIdentity
    const refusal = yield* answerPeerProtocol({
      database: yield* SqliteGatewayDatabase,
      headers: request.headers,
      asking: auth.computerId,
      answering: local
        .current()
        .pipe(Effect.map((computer) => computer.computerId)),
    })
    if (refusal !== null) return jsonResponse(request, options, refusal, 426)
    const encoding = peerRequestEncoding(request.headers)
    if (encoding === undefined)
      return badRequest(
        request,
        options,
        "Fact synchronization request compression is zstd from peer protocol 40; send bounded identity or zstd JSON.",
      )
    const limiter = yield* RateLimiterService
    for (const limit of [
      {
        bucket: "fleet_fact_sync_global",
        clientKey: "all",
        maxRequests: FLEET_FACT_SYNC_GLOBAL_REQUESTS_PER_MINUTE,
      },
      {
        bucket: "fleet_fact_sync_peer",
        clientKey: auth.computerPairId,
        maxRequests: FLEET_FACT_SYNC_PEER_REQUESTS_PER_MINUTE,
      },
    ]) {
      const decision = yield* limiter.check({
        bucket: limit.bucket,
        clientKey: limit.clientKey,
        policy: {
          windowMs: 60_000,
          maxRequests: limit.maxRequests,
          maxEntriesPerBucket: 4096,
        },
      })
      if (!decision.allowed)
        return rateLimitExceededResponse({ request, options, decision })
    }
    const decoded = yield* request.stream.pipe(
      Stream.runFoldEffect(
        () => {
          const chunks: Array<Uint8Array> = []
          return { chunks, totalBytes: 0 }
        },
        (state, chunk) => {
          const totalBytes = state.totalBytes + chunk.byteLength
          if (totalBytes > FLEET_FACT_SYNC_REQUEST_MAX_BYTES)
            return Effect.fail(
              "Fact synchronization request exceeds its route wire limit.",
            )
          state.chunks.push(chunk)
          state.totalBytes = totalBytes
          return Effect.succeed(state)
        },
      ),
      Effect.map(({ chunks, totalBytes }) => {
        if (chunks.length === 0) return new Uint8Array(0)
        if (chunks.length === 1) return chunks[0]!
        const bytes = new Uint8Array(totalBytes)
        let offset = 0
        for (const chunk of chunks) {
          bytes.set(chunk, offset)
          offset += chunk.byteLength
        }
        return bytes
      }),
      Effect.flatMap((bytes) =>
        decodePeerBody({
          bytes,
          encoding,
          maxBytes: FLEET_FACT_SYNC_REQUEST_MAX_BYTES,
        }),
      ),
      Effect.flatMap((bytes) =>
        Effect.try(() =>
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        ),
      ),
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown)),
      ),
      Effect.timeout("5 seconds"),
      Effect.option,
    )
    if (Option.isNone(decoded))
      return badRequest(
        request,
        options,
        "Fact synchronization requires bounded valid UTF-8 JSON within the request deadline.",
      )
    return {
      auth,
      decoded: decoded.value,
      agreed: askedPeerProtocol(request.headers),
    }
  })
}

type FleetFactSyncPrepared = Exclude<
  Effect.Success<ReturnType<typeof readFleetFactSyncRequest>>,
  HttpServerResponse.HttpServerResponse
>

function factSyncRoute<A, E, R>(
  answer: (
    context: FleetFactSyncRouteContext,
    prepared: FleetFactSyncPrepared,
  ) => Effect.Effect<A, E, R>,
) {
  return (context: FleetFactSyncRouteContext) =>
    Effect.gen(function* () {
      const prepared = yield* readFleetFactSyncRequest(context)
      if (!("decoded" in prepared)) return prepared
      return yield* answer(context, prepared)
    })
}

function conflict(
  context: FleetFactSyncRouteContext,
  error: { readonly code: string; readonly message: string },
) {
  return jsonResponse(
    context.request,
    context.options,
    { code: error.code, message: error.message },
    409,
  )
}

const blob = factSyncRoute((context, prepared) =>
  Effect.gen(function* () {
    const { request, options } = context
    const { auth } = prepared
    const limiter = yield* RateLimiterService
    const messageFile = yield* decodePeerMessage(
      "fact-sync.blob.message-file.request",
    )(prepared.decoded, prepared.agreed).pipe(Effect.option)
    if (Option.isSome(messageFile)) {
      const decision = yield* limiter.check({
        bucket: "fleet_fact_sync_blob_family",
        clientKey: `${auth.computerPairId}:message_file`,
        policy: {
          windowMs: 60_000,
          maxRequests: 1_200,
          maxEntriesPerBucket: 4096,
        },
      })
      if (!decision.allowed)
        return rateLimitExceededResponse({ request, options, decision })
      return yield* (yield* FleetBlobPeerExchange)
        .readMessageFile({ auth, request: messageFile.value })
        .pipe(
          Effect.flatMap((result) =>
            peerOk(
              context.request,
              context.options,
              peerReplyForOlder(
                "fact-sync.blob.message-file.response",
                result,
                context.request.headers,
              ),
            ),
          ),
          Effect.catch((error) => Effect.succeed(conflict(context, error))),
        )
    }
    return badRequest(request, options, "Blob transfer names a message's file.")
  }),
)

const stoodDownAnswer = (context: FleetFactSyncRouteContext) =>
  Option.map(gatewayStoodDown(), (stoodDown) =>
    jsonResponse(
      context.request,
      context.options,
      { code: "copy_stood_down", message: stoodDown.sentence },
      409,
    ),
  )

const instance = factSyncRoute((context, prepared) =>
  Effect.gen(function* () {
    const { request, options } = context
    const refused = stoodDownAnswer(context)
    if (Option.isSome(refused)) return refused.value
    const notice = yield* decodePeerMessage("fact-sync.instance.request")(
      prepared.decoded,
      prepared.agreed,
    ).pipe(Effect.option)
    if (Option.isNone(notice))
      return badRequest(
        request,
        options,
        "An instance presence notice carries the sender's reachable time, the folders not on its disk, which running copy of the sender sent it and the copies of this computer it hears.",
      )
    const pair = yield* (yield* OuterComputerPairingRepository)
      .getPairedComputerByPairId(prepared.auth.computerPairId)
      .pipe(Effect.orElseSucceed(() => null))
    if (
      pair === null ||
      pair.status !== "active" ||
      pair.revokedAt !== null ||
      pair.peer.computerId !== prepared.auth.computerId
    )
      return unauthorized(
        request,
        options,
        "Instance presence requires an active pairing.",
      )
    const sign = yield* answerInstance(pair, request.headers, notice.value)
    const availability = yield* ComputerAvailability
    return yield* availability
      .calledBy(prepared.auth.computerId, {
        reachableMillis: notice.value.reachableMillis,
        foldersNotOnDisk: notice.value.foldersNotOnDisk,
      })
      .pipe(
        Effect.andThen(availability.presenceFor(prepared.auth.computerId)),
        Effect.flatMap((own) =>
          Effect.all({
            instance: ownGatewayInstance,
            twins: gatewayTwinsOf(prepared.auth.computerId),
            watch: gatewayInstanceWatchOf(prepared.auth.computerId),
          }).pipe(
            Effect.flatMap((copies) =>
              Effect.gen(function* () {
                const presence: FleetInstancePresence = {
                  ...own,
                  ...copies,
                  twins: sign === undefined ? null : copies.twins,
                }
                const response = yield* peerOk(
                  request,
                  options,
                  peerReplyForOlder(
                    "fact-sync.instance.response",
                    presence,
                    request.headers,
                  ),
                )
                if (sign === undefined) return response
                return HttpServerResponse.setHeaders(
                  response,
                  yield* sign(presence),
                )
              }),
            ),
          ),
        ),
        Effect.catch(() =>
          Effect.succeed(
            jsonResponse(
              request,
              options,
              {
                code: "storage_failure",
                message: "This computer's reachable time could not be read.",
              },
              409,
            ),
          ),
        ),
      )
  }),
)

export const fleetFactSyncNonApiRoutes = {
  "computers.factSync.blob": blob,
  "computers.factSync.instance": instance,
} satisfies GatewayNonApiHandlers
