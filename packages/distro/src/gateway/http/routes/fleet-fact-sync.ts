import {
  decodePeerMessage,
  PeerFieldsNotUnderstood,
} from "@outer/gate/contracts/peer-wire"
import { HttpServerResponse } from "effect/http"
import { FleetReplicaBootstrap } from "#outer/fleet/replica-bootstrap"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { ComputerAuthContextSchema } from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type FleetFactSyncRangeRequest,
  type FleetInstancePresence,
  FLEET_FACT_SYNC_PROTOCOL_VERSION,
  FLEET_FACT_SYNC_REQUEST_MAX_BYTES,
} from "@outer/gate/contracts/fleet-fact-sync"
import { Effect, Option, Result, Schema, Stream } from "effect"
import { FleetPeerExchange } from "#outer/fleet/peer-exchange"
import { FleetPeerAuthorityError } from "#outer/fleet/peer-authority"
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
import { readOwnStreamHeads } from "#outer/fleet/own-stream-heads"
import type { ComputerLeadReport } from "@outer/gate/contracts/computer-lead"
import { heardLeadReport, leadReportOf } from "#outer/fleet/computer-lead-state"
import {
  gatewayInstanceWatchOf,
  gatewayStoodDown,
  gatewayTwinsOf,
  heardGatewayInstance,
  ownGatewayInstance,
  toldGatewayTwins,
  watchedByPeer,
} from "#outer/fleet/gateway-instance"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { FleetBlobPeerExchange } from "#outer/fleet/blob-peer-exchange"
import {
  FLEET_PEER_SYNC_BATCHES_PER_STREAM,
  FLEET_PEER_SYNC_STREAMS_PER_PEER,
} from "#outer/fleet/peer-sync-bounds"
import {
  RateLimiterService,
  type RateLimitCheckInput,
  rateLimitExceededResponse,
} from "#outer/gateway/http/rate-limiter"
import {
  badRequest,
  fieldsNotUnderstoodResponse,
  headersFor,
  jsonResponse,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

const BootstrapRefusalKindSchema = Schema.Literals([
  "FleetReplicaBootstrapError",
  "FleetPeerAuthorityError",
  "FleetOwnerPublicAuthorityError",
  "FleetFactRepositoryError",
  "CurrentTaskFleetSeatResolverError",
  "CollectiveIdentityLifecycleError",
  "FleetRosterCryptoError",
  "SpaceRepositoryError",
  "SchemaError",
  "SqlError",
  "TimeoutError",
])

const BootstrapRefusalCodeSchema = Schema.Literals([
  "bootstrap_refused",
  "authority_refused",
  "authentication_refused",
  "pairing_refused",
  "space_refused",
  "policy_refused",
  "family_refused",
  "verification_unavailable",
  "admission_refused",
  "author_sequence_conflict",
  "causal_gap",
  "stream_quarantined",
  "identity_divergence",
  "persistence_failure",
  "projection_ambiguous",
  "projection_missing",
  "input_invalid",
  "custody_missing",
  "identity_conflict",
  "persistence_failed",
])

function fleetBootstrapRefusalKinds(error: Error) {
  const kinds: {
    readonly kind: string
    readonly code: string | null
  }[] = []
  let cause: unknown = error
  while (cause instanceof Error && kinds.length < 8) {
    const kind = Schema.decodeUnknownOption(BootstrapRefusalKindSchema)(
      cause.name,
    )
    const code = Schema.decodeUnknownOption(BootstrapRefusalCodeSchema)(
      "code" in cause ? cause.code : undefined,
    )
    kinds.push({
      kind: Option.getOrElse(kind, () => "unknown_error"),
      code: Option.isSome(kind) ? Option.getOrNull(code) : null,
    })
    cause = cause.cause
  }
  return kinds
}

const logFleetBootstrapRefusal = (error: Error) =>
  Effect.logWarning("Fleet public bootstrap refused").pipe(
    Effect.annotateLogs({ kinds: fleetBootstrapRefusalKinds(error) }),
  )

const FLEET_FACT_SYNC_PEER_REQUESTS_PER_MINUTE = 12_000
const FLEET_FACT_SYNC_GLOBAL_REQUESTS_PER_MINUTE = 48_000
const FLEET_FACT_SYNC_FAMILY_RANGES_PER_MINUTE =
  FLEET_PEER_SYNC_STREAMS_PER_PEER * FLEET_PEER_SYNC_BATCHES_PER_STREAM * 60

function fleetFactSyncRangeLimit(input: {
  readonly computerPairId: string
  readonly request: Pick<FleetFactSyncRangeRequest, "space" | "family">
}): RateLimitCheckInput {
  return {
    bucket: "fleet_fact_sync_family",
    clientKey: `${input.computerPairId}:${input.request.space.spaceId}:${input.request.family.recordFamily}:${input.request.family.recordSchemaVersion}`,
    policy: {
      windowMs: 60_000,
      maxRequests: FLEET_FACT_SYNC_FAMILY_RANGES_PER_MINUTE,
      maxEntriesPerBucket: 4096,
    },
  }
}

type FleetFactSyncRouteContext = Pick<
  GatewayRouteContext,
  "request" | "options" | "pathname" | "auth"
>

const fleetFactSyncPolicyRevisionRefusal = (error: Error) => {
  let cause: unknown = error
  for (let depth = 0; depth < 8 && cause instanceof Error; depth += 1) {
    if (
      cause instanceof FleetPeerAuthorityError &&
      cause.code === "policy_refused" &&
      cause.currentPolicyRevision !== undefined
    )
      return {
        code: "policy_revision_changed" as const,
        currentPolicyRevision: cause.currentPolicyRevision,
      }
    cause = cause.cause
  }
  return null
}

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
        () => new Uint8Array(0),
        (prior, chunk) => {
          if (
            prior.byteLength + chunk.byteLength >
            FLEET_FACT_SYNC_REQUEST_MAX_BYTES
          )
            return Effect.fail(
              "Fact synchronization request exceeds its route wire limit.",
            )
          const bytes = new Uint8Array(prior.byteLength + chunk.byteLength)
          bytes.set(prior)
          bytes.set(chunk, prior.byteLength)
          return Effect.succeed(bytes)
        },
      ),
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
  const hint =
    error instanceof Error ? fleetFactSyncPolicyRevisionRefusal(error) : null
  return jsonResponse(
    context.request,
    context.options,
    hint === null
      ? error.code === "space_deleted"
        ? peerReplyForOlder(
            "fact-sync.streams.space-deleted-refusal",
            { code: error.code, message: error.message },
            context.request.headers,
          )
        : { code: error.code, message: error.message }
      : peerReplyForOlder(
          "fact-sync.policy-revision-refusal",
          hint,
          context.request.headers,
        ),
    409,
  )
}

const bootstrap = factSyncRoute((context, prepared) =>
  Effect.gen(function* () {
    const { request, options } = context
    const query = yield* decodePeerMessage("fact-sync.bootstrap.request")(
      prepared.decoded,
      prepared.agreed,
    ).pipe(Effect.result)
    if (Result.isFailure(query))
      return query.failure instanceof PeerFieldsNotUnderstood
        ? fieldsNotUnderstoodResponse(request, options, query.failure)
        : badRequest(
            request,
            options,
            "Public bootstrap requires exact owner, computer, pairing, Space and policy identities.",
          )
    return yield* (yield* FleetReplicaBootstrap)
      .issue({ auth: prepared.auth, request: query.success })
      .pipe(
        Effect.flatMap((bundle) =>
          peerOk(
            context.request,
            context.options,
            peerReplyForOlder(
              "fact-sync.bootstrap.response",
              bundle,
              context.request.headers,
            ),
          ),
        ),
        Effect.tapError(logFleetBootstrapRefusal),
        Effect.catch((error) => Effect.succeed(conflict(context, error))),
      )
  }),
)

const folderStream = factSyncRoute((context, prepared) =>
  Effect.gen(function* () {
    const { request, options } = context
    const { auth } = prepared
    const content = yield* decodePeerMessage("fact-sync.stream.request")(
      prepared.decoded,
      prepared.agreed,
    ).pipe(Effect.option)
    if (Option.isNone(content))
      return badRequest(
        request,
        options,
        "A content stream requires an exact admitted Folder entry and what it wants of it.",
      )
    const decision = yield* (yield* RateLimiterService).check({
      bucket: "fleet_fact_sync_blob_family",
      clientKey: `${auth.computerPairId}:${content.value.space.spaceId}:${content.value.family.recordFamily}:${content.value.family.recordSchemaVersion}`,
      policy: {
        windowMs: 60_000,
        maxRequests: 1_200,
        maxEntriesPerBucket: 4096,
      },
    })
    if (!decision.allowed)
      return rateLimitExceededResponse({ request, options, decision })
    return yield* (yield* FleetBlobPeerExchange)
      .streamFolderContent({
        auth,
        request: content.value,
      })
      .pipe(
        Effect.tapError((error) =>
          Effect.logInfo(
            "A paired computer's Folder content stream was refused.",
            { code: error.code, message: error.message },
          ),
        ),
        Effect.map((bytes) =>
          HttpServerResponse.stream(bytes, {
            status: 200,
            headers: {
              ...headersFor(request, options),
              "cache-control": "no-store",
              "content-type": "application/octet-stream",
            },
          }),
        ),
        Effect.catch((error) => Effect.succeed(conflict(context, error))),
      )
  }),
)

const blob = factSyncRoute((context, prepared) =>
  Effect.gen(function* () {
    const { request, options } = context
    const { auth } = prepared
    const limiter = yield* RateLimiterService
    const pluginBuild = yield* decodePeerMessage(
      "fact-sync.blob.plugin-build.request",
    )(prepared.decoded, prepared.agreed).pipe(Effect.option)
    if (Option.isSome(pluginBuild)) {
      const decision = yield* limiter.check({
        bucket: "fleet_fact_sync_blob_family",
        clientKey: `${auth.computerPairId}:plugin_build`,
        policy: {
          windowMs: 60_000,
          maxRequests: 6_000,
          maxEntriesPerBucket: 4096,
        },
      })
      if (!decision.allowed)
        return rateLimitExceededResponse({ request, options, decision })
      return yield* (yield* FleetBlobPeerExchange)
        .readPluginBuildFile({ auth, request: pluginBuild.value })
        .pipe(
          Effect.flatMap((result) =>
            peerOk(
              context.request,
              context.options,
              peerReplyForOlder(
                "fact-sync.blob.plugin-build.response",
                result,
                context.request.headers,
              ),
            ),
          ),
          Effect.catch((error) => Effect.succeed(conflict(context, error))),
        )
    }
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
    const folderBundle = yield* decodePeerMessage(
      "fact-sync.blob.folder-bundle.request",
    )(prepared.decoded, prepared.agreed).pipe(Effect.option)
    if (Option.isSome(folderBundle)) {
      const decision = yield* limiter.check({
        bucket: "fleet_fact_sync_blob_family",
        clientKey: `${auth.computerPairId}:${folderBundle.value.space.spaceId}:${folderBundle.value.family.recordFamily}:${folderBundle.value.family.recordSchemaVersion}`,
        policy: {
          windowMs: 60_000,
          maxRequests: 1_200,
          maxEntriesPerBucket: 4096,
        },
      })
      if (!decision.allowed)
        return rateLimitExceededResponse({ request, options, decision })
      return yield* (yield* FleetBlobPeerExchange)
        .prepareFolderBundle({ auth, request: folderBundle.value })
        .pipe(
          Effect.flatMap((result) =>
            peerOk(
              context.request,
              context.options,
              peerReplyForOlder(
                "fact-sync.blob.folder-bundle.response",
                result,
                context.request.headers,
              ),
            ),
          ),
          Effect.catch((error) => Effect.succeed(conflict(context, error))),
        )
    }
    return badRequest(
      request,
      options,
      "Blob transfer names a message's file or a Folder version to bundle.",
    )
  }),
)

const leadAnswerFor = (
  pair: { readonly personId: string } | null,
  asked: ComputerLeadReport | undefined,
) =>
  pair === null || asked === undefined
    ? Effect.succeed({})
    : leadReportOf(pair.personId).pipe(
        Effect.map((report) =>
          Option.match(report, {
            onNone: () => ({}),
            onSome: (lead) => ({ lead }),
          }),
        ),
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
    const database = yield* SqliteGatewayDatabase
    const pair = yield* (yield* OuterComputerPairingRepository)
      .getPairedComputerByPairId(prepared.auth.computerPairId)
      .pipe(Effect.orElseSucceed(() => null))
    const name = pair?.peer.displayName ?? prepared.auth.computerId
    yield* heardGatewayInstance({
      computerId: prepared.auth.computerId,
      name,
      instance: notice.value.instance,
    })
    yield* toldGatewayTwins(database, {
      pairId: prepared.auth.computerPairId,
      witness: name,
      twins: notice.value.twins,
    })
    yield* watchedByPeer(prepared.auth.computerId, notice.value.watch)
    if (pair !== null && notice.value.lead !== undefined)
      yield* heardLeadReport(
        pair.personId,
        prepared.auth.computerId,
        notice.value.lead,
      )
    const stoodDown = stoodDownAnswer(context)
    if (Option.isSome(stoodDown)) return stoodDown.value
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
            lead: leadAnswerFor(pair, notice.value.lead),
          }).pipe(
            Effect.map(({ lead, ...copies }) => ({ ...copies, ...lead })),
            Effect.flatMap((copies) =>
              peerOk(
                context.request,
                context.options,
                peerReplyForOlder(
                  "fact-sync.instance.response",
                  {
                    ...own,
                    ...copies,
                  } satisfies FleetInstancePresence,
                  context.request.headers,
                ),
              ),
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

const own = factSyncRoute((context, prepared) =>
  Effect.gen(function* () {
    const { request, options } = context
    const query = yield* decodePeerMessage("fact-sync.own.request")(
      prepared.decoded,
      prepared.agreed,
    ).pipe(Effect.option)
    if (Option.isNone(query))
      return badRequest(
        request,
        options,
        "An own stream request names the asking computer, this computer, the time it signed from and the stream it read through.",
      )
    const here = yield* (yield* LocalComputerIdentity).current()
    if (
      query.value.sourceComputer.computerId !== prepared.auth.computerId ||
      query.value.targetComputer.computerId !== here.computerId
    )
      return jsonResponse(
        request,
        options,
        {
          code: "request_refused",
          message:
            "An own stream request names the authenticated asking computer and this computer.",
        },
        409,
      )
    return yield* readOwnStreamHeads(yield* SqliteGatewayDatabase, {
      authorComputerId: prepared.auth.computerId,
      since: query.value.since,
      afterStreamId: query.value.afterStreamId,
    }).pipe(
      Effect.flatMap((page) =>
        peerOk(
          request,
          options,
          peerReplyForOlder(
            "fact-sync.own.response",
            {
              protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
              exchangeId: query.value.exchangeId,
              sourceComputer: { computerId: here.computerId },
              targetComputer: { computerId: prepared.auth.computerId },
              heads: page.heads,
              nextAfterStreamId: page.nextAfterStreamId,
            },
            request.headers,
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
              message:
                "The heads of the asking computer's own streams could not be read.",
            },
            409,
          ),
        ),
      ),
    )
  }),
)

const owner = factSyncRoute((context, prepared) =>
  Effect.gen(function* () {
    const { request, options } = context
    const service = yield* FleetPeerExchange
    const query = yield* decodePeerMessage("fact-sync.owner.request")(
      prepared.decoded,
      prepared.agreed,
    ).pipe(Effect.option)
    if (Option.isNone(query))
      return badRequest(
        request,
        options,
        "The owner stream request does not match the exact fact synchronization contract.",
      )
    return yield* service
      .owner({ auth: prepared.auth, request: query.value })
      .pipe(
        Effect.flatMap((result) =>
          peerOk(
            context.request,
            context.options,
            peerReplyForOlder(
              "fact-sync.owner.response",
              result,
              context.request.headers,
            ),
          ),
        ),
        Effect.catch((error) => Effect.succeed(conflict(context, error))),
      )
  }),
)

const content = factSyncRoute((context, prepared) =>
  Effect.gen(function* () {
    const { request, options } = context
    const service = yield* FleetPeerExchange
    const query = yield* decodePeerMessage("fact-sync.content.request")(
      prepared.decoded,
      prepared.agreed,
    ).pipe(Effect.option)
    if (Option.isNone(query))
      return badRequest(
        request,
        options,
        "The content request does not match the exact fact synchronization contract.",
      )
    return yield* service
      .content({ auth: prepared.auth, request: query.value })
      .pipe(
        Effect.flatMap((result) =>
          peerOk(
            context.request,
            context.options,
            peerReplyForOlder(
              "fact-sync.content.response",
              result,
              context.request.headers,
            ),
          ),
        ),
        Effect.catch((error) => Effect.succeed(conflict(context, error))),
      )
  }),
)

const ranges = factSyncRoute((context, prepared) =>
  Effect.gen(function* () {
    const { request, options } = context
    const service = yield* FleetPeerExchange
    const query = yield* decodePeerMessage("fact-sync.ranges.request")(
      prepared.decoded,
      prepared.agreed,
    ).pipe(Effect.option)
    if (Option.isNone(query))
      return badRequest(
        request,
        options,
        "The ranges request does not match the exact fact synchronization contract.",
      )
    const decision = yield* (yield* RateLimiterService).check(
      fleetFactSyncRangeLimit({
        computerPairId: prepared.auth.computerPairId,
        request: query.value,
      }),
    )
    if (!decision.allowed)
      return rateLimitExceededResponse({ request, options, decision })
    return yield* service
      .ranges({ auth: prepared.auth, request: query.value })
      .pipe(
        Effect.flatMap((result) =>
          peerOk(
            context.request,
            context.options,
            peerReplyForOlder(
              "fact-sync.ranges.response",
              result,
              context.request.headers,
            ),
          ),
        ),
        Effect.catch((error) => Effect.succeed(conflict(context, error))),
      )
  }),
)

const retired = factSyncRoute((context) =>
  Effect.succeed(
    jsonResponse(
      context.request,
      context.options,
      {
        code: "route_retired",
        message:
          "This route was retired at peer protocol 60; records travel over the feed.",
      },
      410,
    ),
  ),
)

export const fleetFactSyncNonApiRoutes = {
  "computers.factSync.bootstrap": bootstrap,
  "computers.factSync.owner": owner,
  "computers.factSync.own": own,
  "computers.factSync.ranges": ranges,
  "computers.factSync.content": content,
  "computers.factSync.blob": blob,
  "computers.factSync.stream": folderStream,
  "computers.factSync.changed": retired,
  "computers.factSync.frontier": retired,
  "computers.factSync.presence": retired,
  "computers.factSync.range": retired,
  "computers.factSync.streams": retired,
  "computers.factSync.instance": instance,
} satisfies GatewayNonApiHandlers
