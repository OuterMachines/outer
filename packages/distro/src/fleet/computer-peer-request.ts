import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  PEER_CALL_UNKNOWN_STATUS,
  PEER_FIELDS_UNKNOWN_STATUS,
} from "@outer/gate/contracts/computer-pairing"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Data, Duration, Effect, Option, Schema, Stream } from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http"
import {
  askPeerProtocol,
  atAgreedPeerProtocol,
  heardPeerProtocol,
  peerProtocolHeaders,
  peerProtocolRefusalSentence,
  peerProtocolRefusedInCause,
} from "#outer/fleet/peer-protocol"
import {
  PEER_ROUTE_CHECK_PATH,
  PeerDial,
  type PeerDialLimits,
  type PeerDialPair,
  peerUnreachableInCause,
} from "#outer/fleet/peer-dial"
import { askPeerLink } from "#outer/fleet/peer-link"
import {
  makePeerCallProgress,
  PeerCallMoved,
  type PeerCallProgress,
  PeerCallUnanswered,
  peerAnswerBegun,
  peerCallStalledInCause,
  type PeerCallWatch,
  watchPeerCall,
} from "#outer/fleet/peer-call-watch"
import {
  mentionsThisComputer,
  namedIn,
  namingComputer,
} from "#outer/computers/computer-wording"
import {
  decodePeerMessage,
  decodePeerMessageText,
  type PeerAskedReply,
  type PeerRequestAsked,
  type PeerWireMessage,
  peerWireForOlder,
  peerWireNotUnderstood,
  peerWireWithoutFields,
  peerWireTranslates,
} from "@outer/gate/contracts/peer-wire"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"

export class ComputerPeerRequestError extends Data.TaggedError(
  "ComputerPeerRequestError",
)<{
  readonly message: string
  readonly unreached?: true
  readonly callUnknown?: true
  readonly fieldsUnknown?: true
  readonly notUnderstood?: true
  readonly transient?: true
  readonly slow?: true
}> {}

const refused = (message: string) => new ComputerPeerRequestError({ message })
const unreached = (message: string) =>
  new ComputerPeerRequestError({ message, unreached: true })
const lostOnTheWay = (message: string, reached: boolean) =>
  new ComputerPeerRequestError(
    reached
      ? { message, transient: true }
      : { message, unreached: true, transient: true },
  )

const decodeRefusal = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ data: Schema.Struct({ message: Schema.String }) }),
  ),
)

export function pairedComputerOf(input: {
  readonly personId: string
  readonly computerId: string
}) {
  return Effect.gen(function* () {
    const pairs = yield* Effect.serviceOption(OuterComputerPairingRepository)
    if (Option.isNone(pairs)) return Option.none()
    return Option.fromNullishOr(
      (yield* pairs.value.listActivePairedComputers({
        personId: input.personId,
      })).find(
        (pair) =>
          pair.peer.computerId === input.computerId &&
          pair.status === "active" &&
          pair.revokedAt === null,
      ),
    )
  })
}

const decodeReplyText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
)
const decodeReplyJson = Schema.decodeUnknownEffect(Schema.Json)
const decodeFieldsUnknown = decodePeerMessageText("peer-fields.unknown")

const fieldsUnknownSentence = (input: {
  readonly computerName: string
  readonly fields: ReadonlyArray<string>
}) =>
  `Update Outer on ${input.computerName}: it cannot take ${input.fields.join(", ")} yet, so nothing was done there.`

const decodeCallUnknown = decodePeerMessageText("peer-call.unknown")

const encodeBodyJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown),
)

function bodyForOlder(input: {
  readonly request: PeerWireMessage
  readonly agreed: number
  readonly body: string
  readonly computerName: string
}) {
  return Effect.gen(function* () {
    if (!peerWireTranslates(input.request, input.agreed)) return input.body
    const received = yield* decodeReplyText(input.body)
    const parsed = peerWireWithoutFields(input.request, input.agreed, received)
    const notUnderstood = peerWireNotUnderstood(
      input.request,
      input.agreed,
      parsed,
    )
    if (notUnderstood !== undefined)
      return yield* new ComputerPeerRequestError({
        message: `${input.computerName} runs an Outer that would not understand ${notUnderstood.what}, so nothing was sent; update Outer there.`,
        notUnderstood: true,
      })
    const translated = peerWireForOlder(input.request, input.agreed, parsed)
    return translated === received
      ? input.body
      : yield* encodeBodyJson(translated)
  })
}

const answerText = (input: {
  readonly response: HttpClientResponse.HttpClientResponse
  readonly watch: PeerCallWatch
  readonly http: HttpClient.HttpClient
  readonly pair: PeerDialPair
}) =>
  Effect.gen(function* () {
    const { response, watch } = input
    const peerDial = yield* PeerDial
    const told = yield* PeerCallMoved
    yield* moved(watch.progress, 0, told)
    const MAX_PEER_ANSWER_BYTES = 32 * 1024 * 1024
    let receivedBytes = 0
    const read = response.stream.pipe(
      Stream.mapEffect((chunk) => {
        receivedBytes += chunk.byteLength
        if (receivedBytes > MAX_PEER_ANSWER_BYTES)
          return Effect.fail(
            new ComputerPeerRequestError({
              message: "The peer answer exceeded the maximum allowed size.",
            }),
          )
        return moved(watch.progress, chunk.byteLength, told).pipe(
          Effect.as(chunk),
        )
      }),
      Stream.mkUint8Array,
      Effect.map((bytes) => new TextDecoder().decode(bytes)),
    )
    const answers = watch.link.pipe(
      Effect.flatMap((link) =>
        link.kind === "no-link"
          ? peerDial
              .execute(
                input.http,
                input.pair,
                HttpClientRequest.get(PEER_ROUTE_CHECK_PATH),
                { eachRouteWithin: "5 seconds" },
              )
              .pipe(
                Effect.flatMap((answer) => answer.text),
                Effect.timeout("5 seconds"),
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              )
          : Effect.succeed(link.kind === "answered"),
      ),
    )
    return yield* Effect.raceFirst(
      read,
      watchPeerCall(watch, "answering", answers),
    )
  })

const moved = (progress: PeerCallProgress, bytes: number, told: () => void) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      progress.movedAt = now
      progress.answeredBytes += bytes
      if (peerAnswerBegun(progress)) told()
    }),
  )

export function askComputer<
  Q extends PeerRequestAsked,
  N extends PeerAskedReply<Q>,
>(input: {
  readonly person: ContextIdentityRef
  readonly computerId: string
  readonly computerName: string
  readonly path: string
  readonly request: Q
  readonly body: string
  readonly reply: N
  readonly timeout: Duration.Input
  readonly replyTimeout?: Duration.Input
  readonly whileAnswering?: { readonly worksFor: Duration.Input }
}) {
  const exchange = (agreed: number) =>
    Effect.gen(function* () {
      const pair = yield* pairedComputerOf({
        personId: input.person.contextIdentityId,
        computerId: input.computerId,
      })
      if (Option.isNone(pair))
        return yield* unreached(
          `${input.computerName} is not one of your paired computers.`,
        )
      const peerDial = yield* PeerDial
      if (!peerDial.known(pair.value))
        return yield* unreached(
          `This computer knows no address for ${input.computerName}.`,
        )
      const computerKey = yield* Effect.serviceOption(ComputerKeyService)
      if (Option.isNone(computerKey))
        return yield* unreached(
          `This computer cannot sign a request to ${input.computerName}.`,
        )
      const authorization = yield* computerKey.value
        .authorization(pair.value)
        .pipe(
          Effect.mapError(() =>
            refused(
              `This computer could not sign its request to ${input.computerName}.`,
            ),
          ),
        )
      const database = yield* SqliteGatewayDatabase
      const local = yield* (yield* LocalComputerIdentity).current()
      yield* askPeerProtocol({
        database,
        peerComputerId: input.computerId,
        localComputerId: local.computerId,
      })
      const body = yield* bodyForOlder({
        request: input.request,
        agreed,
        body: input.body,
        computerName: input.computerName,
      })
      const http = yield* HttpClient.HttpClient
      const request = HttpClientRequest.post(input.path, {
        headers: {
          ...peerProtocolHeaders(agreed),
          authorization,
          "content-type": "application/json",
          "accept-encoding": "identity",
        },
      }).pipe(HttpClientRequest.bodyText(body, "application/json"))
      const dialed = (limits?: PeerDialLimits) =>
        peerDial.execute(http, pair.value, request, limits).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, {
            redirect: "manual",
            credentials: "omit",
            cache: "no-store",
          }),
        )
      const watch =
        input.whileAnswering === undefined
          ? undefined
          : ({
              progress: yield* makePeerCallProgress,
              link: askPeerLink(database, input.computerId),
              worksForMillis: Duration.toMillis(
                Duration.fromInputUnsafe(input.whileAnswering.worksFor),
              ),
            } satisfies PeerCallWatch)
      const response = yield* watch === undefined
        ? dialed().pipe(Effect.timeout(input.timeout))
        : dialed({ whileAnswering: watch })
      const text = yield* watch === undefined
        ? response.text.pipe(
            Effect.timeout(input.replyTimeout ?? input.timeout),
          )
        : answerText({ response, watch, http, pair: pair.value })
      yield* heardPeerProtocol({
        database,
        peerComputerId: input.computerId,
        status: response.status,
        headers: response.headers,
        body: Effect.succeed(text),
      })
      if (response.status === PEER_CALL_UNKNOWN_STATUS) {
        const unknown = yield* decodeCallUnknown(text, agreed).pipe(
          Effect.option,
        )
        if (Option.isSome(unknown))
          return yield* new ComputerPeerRequestError({
            message: `${input.computerName} runs an Outer that does not know ${unknown.value.call}; update Outer there.`,
            callUnknown: true,
          })
      }
      if (response.status === PEER_FIELDS_UNKNOWN_STATUS) {
        const unknown = yield* decodeFieldsUnknown(text, agreed).pipe(
          Effect.option,
        )
        if (Option.isSome(unknown))
          return yield* new ComputerPeerRequestError({
            message: fieldsUnknownSentence({
              computerName: input.computerName,
              fields: unknown.value.fields,
            }),
            fieldsUnknown: true,
          })
      }
      if (response.status !== 200)
        return yield* (
          response.status >= 400 && response.status < 500
            ? unreached
            : (message: string) => lostOnTheWay(message, true)
        )(
          yield* decodeRefusal(text).pipe(
            Effect.map((refusal) =>
              namingComputer(refusal.data.message, input.computerName),
            ),
            Effect.orElseSucceed(
              () => `${input.computerName} answered ${response.status}.`,
            ),
          ),
        )
      return yield* Effect.gen(function* () {
        const replied = yield* decodeReplyText(text)
        return yield* decodePeerMessage(input.reply)(
          mentionsThisComputer(text)
            ? namedIn(yield* decodeReplyJson(replied), input.computerName)
            : replied,
          agreed,
        )
      }).pipe(
        Effect.mapError(() =>
          refused(
            `${input.computerName} answered with a reply this computer cannot read.`,
          ),
        ),
      )
    })
  return SqliteGatewayDatabase.pipe(
    Effect.flatMap((database) =>
      atAgreedPeerProtocol(database, input.computerId, exchange),
    ),
    Effect.provide(FetchHttpClient.layer),
    Effect.mapError((cause) => {
      if (cause instanceof ComputerPeerRequestError) return cause
      const protocol = peerProtocolRefusedInCause(cause)
      if (Option.isSome(protocol))
        return unreached(
          peerProtocolRefusalSentence(protocol.value, {
            computerId: input.computerId,
            name: input.computerName,
          }),
        )
      const stalled = peerCallStalledInCause(cause)
      if (stalled !== undefined)
        return new ComputerPeerRequestError({
          message: `${input.computerName} answers this computer, but nothing of this call moved for ${Math.round(stalled.quietMillis / 1000)} seconds.`,
          slow: true,
          transient: true,
        })
      if (cause instanceof PeerCallUnanswered)
        return lostOnTheWay(
          `${input.computerName} stopped answering this computer (${cause.message}).`,
          true,
        )
      const unreachable = peerUnreachableInCause(cause)
      return Option.isSome(unreachable)
        ? lostOnTheWay(unreachable.value.message, false)
        : lostOnTheWay(
            input.whileAnswering === undefined
              ? `This computer could not reach ${input.computerName}.`
              : `The connection to ${input.computerName} broke before this call was answered.`,
            true,
          )
    }),
  )
}
