import {
  encodePeerReply,
  peerReplyForOlder,
} from "#outer/gateway/http/peer-reply"
import {
  PEER_CALL_UNKNOWN,
  PEER_CALL_UNKNOWN_STATUS,
  PEER_FIELDS_UNKNOWN,
  PEER_FIELDS_UNKNOWN_NAMED,
  PEER_FIELDS_UNKNOWN_STATUS,
  type PeerCallUnknown,
  type PeerFieldsUnknown,
} from "@outer/gate/contracts/computer-pairing"
import {
  JournalCommandRelay,
  JournalCommandRelayError,
} from "#outer/fleet/journal-command-relay"
import { ComputerAuthContextSchema } from "@outer/gate/contracts/users-auth"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Effect, Option, Predicate, PubSub, Schema, Stream } from "effect"
import {
  openFleetChanges,
  pullRecordsFirst,
  pullSpacesFirst,
  TASK_RECORD_PREFIX,
} from "#outer/fleet/fleet-changes"
import {
  JOURNAL_COMMAND_DELIVERY_PATH,
  JOURNAL_COMMAND_REQUEST_MAXIMUM_BYTES,
  JournalCommandDeliveryRequestSchema,
  JOURNAL_COMMAND_PROBE_SCHEMA_VERSION,
  JOURNAL_COMMAND_TRUST_SCHEMA_VERSION,
} from "@outer/gate/contracts/journal-command"
import type { GatewayUnknownValue } from "@outer/gate"
import type { PeerWireMessage } from "@outer/gate/contracts/peer-wire"
import { getBearerToken } from "@outer/gate"
import { refusedPersonOfComputerProof } from "#outer/computers/computer-key"
import {
  MEMBER_ACCESS_REVOKED,
  MEMBER_REMOVED,
} from "#outer/spaces/space-member-access"
import { signMemberRefusals } from "#outer/fleet/member-refusal-carry"
import { answerPeerProtocol } from "#outer/fleet/peer-protocol"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  RateLimiterService,
  rateLimitExceededResponse,
} from "#outer/gateway/http/rate-limiter"
import {
  badRequest,
  jsonResponse,
  unauthorized,
} from "#outer/gateway/http/responses"
import { decodePeerBody } from "#outer/fleet/peer-body-encoding"
import {
  peerOk,
  peerRequestEncoding,
} from "#outer/gateway/http/routes/peer-answers"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

const ARRIVAL_WAIT = "5 seconds"

const WAITS_FOR_ITS_TASK = new Set(["seat_absent", "projection_missing"])

function waitsForItsTask(failure: unknown, depth = 0): boolean {
  if (depth > 8 || !Predicate.isObject(failure)) return false
  return "code" in failure &&
    Predicate.isString(failure.code) &&
    WAITS_FOR_ITS_TASK.has(failure.code)
    ? true
    : waitsForItsTask(failure["cause"], depth + 1)
}

const TASK_NOT_HERE =
  "The Task this command is for has not reached this computer yet."

const UNDECIDED_REASONS_KEPT = 1_024

const undecidedReasonSaid = new Map<string, string>()

function sayUndecidedOnce(input: {
  readonly phase: string
  readonly commandId: string
  readonly kind: string
  readonly error: JournalCommandRelayError
}) {
  return Effect.suspend(() => {
    const key = `${input.phase}:${input.commandId}`
    const reason = `${input.error.code ?? "undecided"}:${input.error.message}`
    const said = undecidedReasonSaid.get(key)
    undecidedReasonSaid.delete(key)
    undecidedReasonSaid.set(key, reason)
    if (undecidedReasonSaid.size > UNDECIDED_REASONS_KEPT) {
      const oldest = undecidedReasonSaid.keys().next()
      if (oldest.done !== true) undecidedReasonSaid.delete(oldest.value)
    }
    const fields = {
      commandId: input.commandId,
      kind: input.kind,
      error: input.error,
    }
    if (said === reason)
      return Effect.logDebug(
        `A relayed Journal command's ${input.phase} request is still not answered, for the reason already logged`,
        fields,
      )
    return input.phase === "deliver"
      ? Effect.logWarning("A relayed Journal command was not decided", fields)
      : Effect.logInfo(
          `A relayed Journal command's ${input.phase} request was not answered`,
          fields,
        )
  })
}

function forgetUndecided(input: {
  readonly phase: string
  readonly commandId: string
}) {
  return Effect.sync(() => {
    undecidedReasonSaid.delete(`${input.phase}:${input.commandId}`)
  })
}

function relayErrorsIn(failure: JournalCommandRelayError) {
  const found: Array<JournalCommandRelayError> = []
  const seen = new Set<unknown>()
  let link: unknown = failure
  while (Predicate.isObject(link) && !seen.has(link) && seen.size < 12) {
    seen.add(link)
    if (link instanceof JournalCommandRelayError) found.push(link)
    link = "cause" in link ? link["cause"] : undefined
  }
  return found
}

function undecidedAnswer(failure: JournalCommandRelayError) {
  const errors = relayErrorsIn(failure)
  const final = errors.find((error) => error.code === "refused")
  if (final !== undefined)
    return { kind: "refused" as const, message: final.message }
  if (waitsForItsTask(failure))
    return {
      kind: "unavailable" as const,
      waiting: "task_not_here" as const,
      message: TASK_NOT_HERE,
    }
  const moved = errors.find((error) => error.waiting === "task_moved")
  if (moved !== undefined)
    return {
      kind: "unavailable" as const,
      waiting: "task_moved" as const,
      message: moved.message,
      ...(moved.holderComputerId === undefined
        ? {}
        : { holderComputerId: moved.holderComputerId }),
    }
  return {
    kind: "unavailable" as const,
    waiting: "deciding" as const,
    message:
      errors.at(-1)?.message ??
      "This computer could not decide the command yet.",
  }
}

function onceItsTaskArrives<A, E, R>(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string | null
  readonly subject: string
  readonly receiving: Effect.Effect<A, E, R>
  readonly refusal: E
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const changes = yield* PubSub.subscribe(
        yield* openFleetChanges(input.database),
      )
      if (input.spaceId !== null)
        yield* input.subject.startsWith(TASK_RECORD_PREFIX)
          ? pullRecordsFirst(input.database, input.spaceId, [input.subject])
          : pullSpacesFirst(input.database, [input.spaceId])
      const decidedOnArrival: Effect.Effect<A, E, R> = PubSub.take(
        changes,
      ).pipe(
        Effect.flatMap((change) =>
          change === "pulled" ||
          change === "pulled-by-name" ||
          change === "pulled-owners" ||
          change === "pulled-records" ||
          change === "peer"
            ? input.receiving.pipe(
                Effect.catchIf(waitsForItsTask, () => decidedOnArrival),
              )
            : decidedOnArrival,
        ),
      )
      const decided = yield* decidedOnArrival.pipe(
        Effect.timeoutOption(ARRIVAL_WAIT),
      )
      return Option.isSome(decided)
        ? decided.value
        : yield* Effect.fail(input.refusal)
    }),
  )
}

const decodeReplyVersion = Schema.decodeUnknownOption(
  Schema.Struct({ schemaVersion: Schema.String }),
)

function journalReplyMessage(reply: GatewayUnknownValue): PeerWireMessage {
  const version = Option.getOrUndefined(
    decodeReplyVersion(reply),
  )?.schemaVersion
  return version === JOURNAL_COMMAND_PROBE_SCHEMA_VERSION
    ? "journal-command.probe-reply"
    : version === JOURNAL_COMMAND_TRUST_SCHEMA_VERSION
      ? "journal-command.trust-reply"
      : "journal-command.reply"
}

const FACT_SYNC_PATH_PREFIX = "/gateway/v1/computers/fact-sync/"

export function refusedMemberPeer(input: {
  readonly request: GatewayRouteContext["request"]
  readonly options: GatewayRouteContext["options"]
  readonly pathname: string
}) {
  return Effect.gen(function* () {
    const command = input.pathname === JOURNAL_COMMAND_DELIVERY_PATH
    if (!command && !input.pathname.startsWith(FACT_SYNC_PATH_PREFIX))
      return Option.none<ReturnType<typeof jsonResponse>>()
    const token = getBearerToken(input.request.headers.authorization)?.trim()
    if (token === undefined)
      return Option.none<ReturnType<typeof jsonResponse>>()
    const refused = yield* refusedPersonOfComputerProof(token)
    if (refused === null) return Option.none<ReturnType<typeof jsonResponse>>()
    const message =
      refused.state === "paused" ? MEMBER_ACCESS_REVOKED : MEMBER_REMOVED
    return Option.some(
      jsonResponse(
        input.request,
        input.options,
        command
          ? yield* encodePeerReply(
              "journal-command.refused",
              {
                kind: "refused",
                code:
                  refused.state === "paused"
                    ? "member_access_revoked"
                    : "refused",
                message,
              },
              input.request.headers,
            )
          : yield* encodePeerReply(
              "fact-sync.member-refusal",
              refused.state === "paused"
                ? {
                    code: "member_access_revoked",
                    message,
                    statements: yield* signMemberRefusals(refused.personId),
                  }
                : { code: "member_removed", message },
              input.request.headers,
            ),
        403,
      ),
    )
  })
}

const receiveJournalCommand = (context: GatewayRouteContext) => {
  const { request, options } = context
  return Effect.gen(function* () {
    const auth = yield* Schema.decodeUnknownEffect(ComputerAuthContextSchema)(
      context.auth,
    ).pipe(Effect.option)
    if (Option.isNone(auth))
      return unauthorized(
        request,
        options,
        "Journal command delivery requires authenticated full-computer transport.",
      )
    const local = yield* LocalComputerIdentity
    const refusal = yield* answerPeerProtocol({
      database: yield* SqliteGatewayDatabase,
      headers: request.headers,
      asking: auth.value.computerId,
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
        "Journal command delivery requires bounded identity JSON, or zstd from peer protocol 40.",
      )
    const limiter = yield* RateLimiterService
    for (const limit of [
      {
        bucket: "journal_command_global",
        clientKey: "all",
        maxRequests: 240,
      },
      {
        bucket: "journal_command_peer",
        clientKey: auth.value.computerPairId,
        maxRequests: 240,
      },
    ]) {
      const decision = yield* limiter.check({
        ...limit,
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
            JOURNAL_COMMAND_REQUEST_MAXIMUM_BYTES
          )
            return Effect.fail("Journal command exceeds its fixed wire limit.")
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
          maxBytes: JOURNAL_COMMAND_REQUEST_MAXIMUM_BYTES,
        }),
      ),
      Effect.flatMap((bytes) =>
        Effect.try(() =>
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        ),
      ),
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.fromJsonString(JournalCommandDeliveryRequestSchema),
          { onExcessProperty: "error" },
        ),
      ),
      Effect.timeout("5 seconds"),
      Effect.option,
    )
    if (Option.isNone(decoded))
      return badRequest(
        request,
        options,
        "Journal command delivery is malformed, oversized or expired while reading.",
      )
    const relay = yield* JournalCommandRelay
    const receiving = relay.receive({
      auth: auth.value,
      request: decoded.value,
    })
    const database = yield* SqliteGatewayDatabase
    const trustNeeded = (error: { readonly code?: string }) =>
      error.code === "trust_needed"
    const delivery = yield* receiving.pipe(
      Effect.catchIf(
        (refusal) => !trustNeeded(refusal) && waitsForItsTask(refusal),
        (refusal) =>
          decoded.value.body.phase === "deliver"
            ? onceItsTaskArrives({
                database,
                spaceId: decoded.value.body.sourceSpaceId,
                subject: decoded.value.body.target.subject,
                receiving,
                refusal,
              })
            : Effect.fail(refusal),
      ),
      Effect.tapError((error) =>
        error.code === "not_recorded" ||
        error.code === PEER_CALL_UNKNOWN ||
        error.code === PEER_FIELDS_UNKNOWN
          ? Effect.void
          : sayUndecidedOnce({
              phase: decoded.value.body.phase,
              commandId: decoded.value.body.command.commandId,
              kind: decoded.value.body.command.kind,
              error,
            }),
      ),
      Effect.tap(() =>
        forgetUndecided({
          phase: decoded.value.body.phase,
          commandId: decoded.value.body.command.commandId,
        }),
      ),
      Effect.map((reply) => ({ kind: "replied" as const, reply })),
      Effect.catch((error) =>
        Effect.succeed(
          error.code === "not_recorded" &&
            decoded.value.body.phase === "inspect"
            ? { kind: "not_recorded" as const, message: error.message }
            : error.code === PEER_CALL_UNKNOWN
              ? { kind: "unknown" as const, message: error.message }
              : error.code === PEER_FIELDS_UNKNOWN
                ? {
                    kind: "fields" as const,
                    message: error.message,
                    fields: error.fields ?? [],
                  }
                : error.code === "identity_conflict" || trustNeeded(error)
                  ? {
                      kind: "refused" as const,
                      error: {
                        code: error.code,
                        message: error.message,
                      },
                    }
                  : {
                      kind: "unavailable" as const,
                      error: {
                        code: "command_unavailable" as const,
                        deliveryState: "possibly_started" as const,
                      },
                      answer: undecidedAnswer(error),
                    },
        ),
      ),
    )
    if (delivery.kind === "not_recorded")
      return jsonResponse(
        request,
        options,
        {
          kind: "not_recorded",
          code: "not_recorded",
          message: delivery.message,
        },
        404,
      )
    if (delivery.kind === "fields") {
      const unknown: PeerFieldsUnknown = {
        code: PEER_FIELDS_UNKNOWN,
        message: delivery.message,
        call: decoded.value.body.command.kind,
        fields: delivery.fields.slice(0, PEER_FIELDS_UNKNOWN_NAMED),
      }
      return jsonResponse(
        request,
        options,
        peerReplyForOlder("peer-fields.unknown", unknown, request.headers),
        PEER_FIELDS_UNKNOWN_STATUS,
      )
    }
    if (delivery.kind === "unknown") {
      const unknown: PeerCallUnknown = {
        code: PEER_CALL_UNKNOWN,
        message: delivery.message,
        call: decoded.value.body.command.kind,
      }
      return jsonResponse(
        request,
        options,
        peerReplyForOlder("peer-call.unknown", unknown, request.headers),
        PEER_CALL_UNKNOWN_STATUS,
      )
    }
    if (delivery.kind === "refused")
      return jsonResponse(
        request,
        options,
        {
          kind: "refused",
          code: delivery.error.code,
          message: delivery.error.message,
        },
        409,
      )
    if (delivery.kind === "unavailable") {
      const answer = delivery.answer
      return answer.kind === "refused"
        ? jsonResponse(
            request,
            options,
            yield* encodePeerReply(
              "journal-command.refused",
              {
                kind: "refused",
                code: "refused",
                message: answer.message,
              },
              request.headers,
            ),
            403,
          )
        : jsonResponse(
            request,
            options,
            yield* encodePeerReply(
              "journal-command.unavailable",
              {
                kind: "unavailable",
                code: delivery.error.code,
                deliveryState: delivery.error.deliveryState,
                waiting: answer.waiting,
                message: answer.message,
                ...("holderComputerId" in answer
                  ? { holderComputerId: answer.holderComputerId }
                  : {}),
              },
              request.headers,
            ),
            503,
          )
    }
    return yield* peerOk(
      request,
      options,
      peerReplyForOlder(
        journalReplyMessage(delivery.reply),
        delivery.reply,
        request.headers,
      ),
    )
  })
}

export const fleetJournalCommandNonApiRoutes = {
  "computers.journalCommand": receiveJournalCommand,
} satisfies GatewayNonApiHandlers
