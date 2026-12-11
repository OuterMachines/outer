import {
  encodePeerReply,
  peerReplyForOlder,
} from "#outer/gateway/http/peer-reply"
import {
  JournalCommandRelay,
  JournalCommandRelayError,
} from "#outer/fleet/journal-command-relay"
import { ComputerAuthContextSchema } from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Predicate, Schema, Stream } from "effect"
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
              {
                code:
                  refused.state === "paused"
                    ? "member_access_revoked"
                    : "member_removed",
                message,
              },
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
        () => {
          const chunks: Array<Uint8Array> = []
          return { chunks, totalBytes: 0 }
        },
        (state, chunk) => {
          const totalBytes = state.totalBytes + chunk.byteLength
          if (totalBytes > JOURNAL_COMMAND_REQUEST_MAXIMUM_BYTES)
            return Effect.fail("Journal command exceeds its fixed wire limit.")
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
    const delivery = yield* relay
      .receive({ transport: { pairId: auth.value.computerPairId } })
      .pipe(
        Effect.tapError((error) =>
          error.code === "not_recorded"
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
              : error.code === "identity_conflict"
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
