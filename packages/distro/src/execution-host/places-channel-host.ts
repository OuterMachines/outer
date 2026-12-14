import {
  LEAD_PORT_CHANNELS_EACH_WAY,
  type LeadChannelOffer,
} from "@outer/gate/contracts/lead-channel"
import {
  decodePeerMessage,
  encodePeerMessage,
  peerCallKindUnknown,
  peerWireFromOlder,
} from "@outer/gate/contracts/peer-wire"
import {
  PLACES_CHANNEL_CALLS_AT_ONCE,
  PlacesChannelCallNameSchema,
  PlacesChannelCallSchema,
  PlacesChannelOpeningSchema,
  type PlacesChannelAnswer,
  type PlacesChannelCallName,
  type PlacesChannelFrame,
  type PlacesChannelOpening,
  type PlacesChannelPortDecision,
} from "@outer/gate/contracts/place-peer"
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Option,
  Predicate,
  Schema,
  Semaphore,
  type Scope,
} from "effect"
import { gatewayListenerPorts } from "#outer/egress/gateway-own-api-route"
import {
  answerPlaceFromPeer,
  answerPlaceNoticeFromPeer,
} from "#outer/execution-host/places-host"
import { TaskPlaces } from "#outer/execution-host/task-places"
import {
  answerComputerServiceCall,
  COMPUTER_SERVICE_CALL_NAMES,
} from "#outer/fleet/computer-services-host"
import {
  LeadChannelEndpoint,
  type LeadChannel,
} from "#outer/lead/lead-channel-end"

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const jsonFrame = (value: PlacesChannelFrame) =>
  encoder.encode(JSON.stringify(value))

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
)
const decodeOpening = Schema.decodeUnknownOption(PlacesChannelOpeningSchema)
const decodeCall = Schema.decodeUnknownOption(PlacesChannelCallSchema)
const decodeHead = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    name: Schema.String,
    before: Schema.optionalKey(Schema.Int),
  }),
)

const CALLER_CLOCK_SLACK_MILLIS = 2_000
const HELLO_TRANSIT_TRUSTED_MILLIS = 1_000
const decodeReplication = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.Literals(["volume-piece.request"]),
    body: Schema.Struct({ operationId: Schema.String }),
  }),
)
const decodeHeld = Schema.decodeUnknownOption(
  Schema.Struct({
    body: Schema.Struct({
      action: Schema.Union([
        Schema.Struct({ kind: Schema.Literals(["await", "plugin_stream"]) }),
        Schema.Struct({
          kind: Schema.Literal("call"),
          operation: Schema.Struct({ kind: Schema.Literal("process.output") }),
        }),
      ]),
    }),
  }),
)

const readJson = (frame: Uint8Array) => decodeJson(decoder.decode(frame))

const CALL_NAMES: ReadonlySet<string> = new Set<string>(
  PlacesChannelCallNameSchema.literals,
)

const OFFER_CALLS = {
  places: new Set<PlacesChannelCallName>([
    "place.request",
    "place-copy.request",
    "place-notice.request",
  ]),
  services: COMPUTER_SERVICE_CALL_NAMES,
  content: new Set<PlacesChannelCallName>(),
  history: new Set<PlacesChannelCallName>(),
} satisfies Readonly<
  Record<LeadChannelOffer, ReadonlySet<PlacesChannelCallName>>
>

const failedAnswer = (
  id: number,
  reason: "unknown_call" | "unreadable" | "failed",
  message: string,
): PlacesChannelAnswer => ({ id, failed: { reason, message } })

const answerCall = (input: {
  readonly channel: LeadChannel
  readonly offer: LeadChannelOffer
  readonly personId: string
  readonly frame: Uint8Array
  readonly id: number
  readonly name: string
}) =>
  Effect.gen(function* () {
    const failed = (
      reason: "unknown_call" | "unreadable" | "failed",
      message: string,
    ) => failedAnswer(input.id, reason, message)
    const call = Option.flatMap(readJson(input.frame), decodeCall)
    if (Option.isNone(call))
      return CALL_NAMES.has(input.name)
        ? failed("unreadable", `${input.name} does not decode here.`)
        : failed(
            "unknown_call",
            `${input.name} is not found on ${input.offer} here.`,
          )
    const { id, name, body } = call.value
    if (!OFFER_CALLS[input.offer].has(name))
      return failed(
        "unknown_call",
        `${name} is not found on ${input.offer} here.`,
      )
    const offline = input.channel.offline
    if (
      !(yield* input.channel.mayStart) ||
      (offline &&
        (input.offer !== "places" ||
          offline.noticesOnly !== (name === "place-notice.request")))
    )
      return failed(
        "failed",
        "The permission to start work on this computer has expired.",
      )
    const agreed = input.channel.protocol
    if (name === "place.request") {
      const unknown = peerCallKindUnknown(
        "place.request",
        peerWireFromOlder("place.request", agreed, body),
      )
      if (unknown !== null)
        return failed("unknown_call", `place ${unknown} is not known here.`)
    }
    const reply = yield* Effect.gen(function* () {
      if (name === "place.request" || name === "place-copy.request") {
        const request = yield* decodePeerMessage(name)(body, agreed)
        const answer = yield* answerPlaceFromPeer({
          personId: input.personId,
          fromComputer: input.channel.peer,
          ...(offline ? { offline } : {}),
          request,
        })
        return yield* encodePeerMessage("place.reply")(answer, agreed)
      }
      if (name === "place-notice.request") {
        const request = yield* decodePeerMessage(name)(body, agreed)
        const answer = yield* answerPlaceNoticeFromPeer({
          fromComputer: input.channel.peer,
          ...(offline ? { offline } : {}),
          personId: input.personId,
          request,
        })
        return yield* encodePeerMessage("place-notice.reply")(answer, agreed)
      }
      return yield* answerComputerServiceCall({
        name,
        body,
        agreed,
        personId: input.personId,
        peer: input.channel.peer,
      })
    }).pipe(Effect.result)
    if (reply._tag === "Success") return { id, body: reply.success }
    const cause = reply.failure
    return Predicate.isTagged(cause, "SchemaError") ||
      Predicate.isTagged(cause, "PeerFieldsNotUnderstood")
      ? failed("unreadable", `${name} does not decode here.`)
      : failed("failed", `${name} failed here.`)
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "A call that came through a channel failed here; its caller is told.",
            {
              from: input.channel.peer,
              name: input.name,
              cause: Cause.pretty(cause),
            },
          ).pipe(
            Effect.as(
              failedAnswer(input.id, "failed", `${input.name} failed here.`),
            ),
          ),
    ),
  )

const CALLS_HELD_MOST = 4 * PLACES_CHANNEL_CALLS_AT_ONCE
const CALL_BYTES_HELD_MOST = 64 * 1024 * 1024

const serveCalls = (input: {
  readonly channel: LeadChannel
  readonly offer: LeadChannelOffer
  readonly personId: string
  readonly callerAhead: number | undefined
}) =>
  Effect.gen(function* () {
    const working = yield* Semaphore.make(PLACES_CHANNEL_CALLS_AT_ONCE)
    const holding = yield* Semaphore.make(PLACES_CHANNEL_CALLS_AT_ONCE)
    const framesRoom = yield* Semaphore.make(CALLS_HELD_MOST)
    const bytesRoom = yield* Semaphore.make(CALL_BYTES_HELD_MOST)
    const callerAhead =
      input.callerAhead === undefined
        ? input.channel.peerAhead
        : Math.max(
            input.channel.peerAhead,
            -input.callerAhead - HELLO_TRANSIT_TRUSTED_MILLIS,
          )
    const late = (before: number | undefined) =>
      Effect.map(
        Clock.currentTimeMillis,
        (now) =>
          before !== undefined &&
          now + callerAhead > before + CALLER_CLOCK_SLACK_MILLIS,
      )
    const refusedLate = (id: number) =>
      input.channel.send(
        jsonFrame({
          id,
          failed: {
            reason: "failed",
            message: `This call reached this computer after ${input.channel.peer} stopped waiting for it, so it did not run here.`,
          },
        }),
      )
    while (true) {
      const frame = yield* input.channel.receive
      if (frame === null) return yield* input.channel.end
      const json = readJson(frame)
      const head = Option.flatMap(json, decodeHead)
      if (Option.isNone(head)) {
        yield* Effect.logWarning(
          "A call came through a channel without an id to answer it by.",
          { from: input.channel.peer, offer: input.offer },
        )
        continue
      }
      const { id, name, before } = head.value
      if (yield* late(before)) {
        yield* refusedLate(id)
        continue
      }
      const budget = Option.isSome(Option.flatMap(json, decodeHeld))
        ? holding
        : working
      const bytes = Math.min(frame.byteLength, CALL_BYTES_HELD_MOST)
      yield* framesRoom.take(1)
      yield* bytesRoom.take(bytes)
      yield* Effect.forkScoped(
        budget
          .withPermits(1)(
            Effect.gen(function* () {
              if (yield* late(before)) {
                yield* refusedLate(id)
                return
              }
              if (!(yield* input.channel.stillMember)) {
                yield* input.channel.abort
                return
              }
              yield* input.channel.send(jsonFrame({ id, taken: true }))
              const answer = yield* answerCall({ ...input, frame, id, name })
              const background =
                name === "volume-piece.request" &&
                Option.isSome(Option.flatMap(json, decodeReplication))
              yield* input.channel.send(
                jsonFrame(answer),
                background ? "background" : undefined,
              )
            }),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.logWarning(
                    "A call that came through a channel could not be answered.",
                    { from: input.channel.peer, cause: Cause.pretty(cause) },
                  ),
            ),
            Effect.ensuring(
              Effect.andThen(framesRoom.release(1), bytesRoom.release(bytes)),
            ),
          ),
      )
    }
  })

const servePort = (input: {
  readonly channel: LeadChannel
  readonly opening: Extract<PlacesChannelOpening, { readonly lane: "port" }>
}) =>
  Effect.gen(function* () {
    const decide = (decision: PlacesChannelPortDecision) =>
      input.channel.send(jsonFrame(decision))
    const places = yield* Effect.serviceOption(TaskPlaces)
    const listeners = yield* gatewayListenerPorts
    if (Option.isNone(places) || listeners.includes(input.opening.port)) {
      yield* decide({
        refused: {
          code: "destination",
          message: Option.isNone(places)
            ? "This computer holds no place sessions."
            : `Port ${input.opening.port} is this computer's own Gateway.`,
        },
      })
      return
    }
    const hosted = yield* places.value.hostedPort({
      taskId: input.opening.taskId,
      placeId: input.opening.placeId,
      port: input.opening.port,
      asking: input.channel.peer,
    })
    yield* Effect.logInfo("A channel to a Task's port", {
      peerComputerId: input.channel.peer,
      taskId: input.opening.taskId,
      placeId: input.opening.placeId,
      port: input.opening.port,
      outcome:
        hosted.kind === "refused"
          ? "refused"
          : hosted.dialed.kind === "open"
            ? "open"
            : hosted.dialed.refusal,
    })
    if (hosted.kind === "refused") {
      yield* decide({
        refused: { code: "destination", message: hosted.message },
      })
      return
    }
    if (hosted.dialed.kind === "refused") {
      yield* decide({
        refused: { code: "destination", message: hosted.dialed.refusal },
      })
      return
    }
    const place = hosted.dialed.connection
    yield* Effect.gen(function* () {
      yield* decide({ open: true })
      const toPlace = Effect.gen(function* () {
        while (true) {
          const bytes = yield* input.channel.receive
          if (bytes === null) return yield* place.end
          yield* place.write(bytes)
        }
      })
      const fromPlace = Effect.gen(function* () {
        while (true) {
          const bytes = yield* place.read
          if (bytes === null) return yield* input.channel.end
          yield* input.channel.send(bytes)
        }
      })
      const whole = yield* Effect.all([toPlace, fromPlace], {
        concurrency: "unbounded",
        discard: true,
      }).pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.succeed(false),
        ),
        Effect.raceFirst(hosted.closed.pipe(Effect.as(false))),
      )
      if (!whole) yield* input.channel.abort.pipe(Effect.ignore)
    }).pipe(Effect.ensuring(place.close))
  })

type PortsServed = { count: number; readonly scope: Scope.Scope }

const serveOffer =
  (offer: LeadChannelOffer, served: PortsServed) => (channel: LeadChannel) =>
    Effect.gen(function* () {
      if (channel.owner.kind !== "context_identity") return
      const personId = channel.owner.contextIdentityId
      const first = yield* channel.receive
      const opening =
        first === null
          ? Option.none<PlacesChannelOpening>()
          : Option.flatMap(readJson(first), decodeOpening)
      if (Option.isNone(opening) || !(yield* channel.stillMember)) return
      if (opening.value.lane === "port") {
        if (offer !== "places" || channel.offline || !(yield* channel.mayStart))
          return
        if (served.count >= LEAD_PORT_CHANNELS_EACH_WAY) {
          yield* Effect.logInfo(
            "This computer already serves as many port connections to other computers as it may, so it refused another.",
            { most: LEAD_PORT_CHANNELS_EACH_WAY, from: channel.peer },
          )
          yield* channel.send(
            jsonFrame({
              refused: {
                code: "destination",
                message: "too_many_connections",
              },
            } satisfies PlacesChannelPortDecision),
          )
          return
        }
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            served.count += 1
            yield* Effect.forkIn(
              Deferred.await(channel.closed).pipe(
                Effect.exit,
                Effect.andThen(
                  Effect.sync(() => {
                    served.count -= 1
                  }),
                ),
              ),
              served.scope,
            )
          }),
        )
        yield* servePort({ channel, opening: opening.value })
        return
      }
      yield* serveCalls({
        channel,
        offer,
        personId,
        callerAhead: opening.value.ahead,
      })
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logInfo("A channel this computer served ended.", {
              from: channel.peer,
              offer,
              cause: Cause.pretty(cause),
            }),
      ),
    )

export const servePlacesChannels = Effect.gen(function* () {
  const endpoint = yield* LeadChannelEndpoint
  const context =
    yield* Effect.context<
      Exclude<
        Effect.Services<ReturnType<ReturnType<typeof serveOffer>>>,
        Scope.Scope
      >
    >()
  const served: PortsServed = { count: 0, scope: yield* Effect.scope }
  const serving =
    (offer: LeadChannelOffer) =>
    (channel: LeadChannel): Effect.Effect<void, never, Scope.Scope> =>
      serveOffer(offer, served)(channel).pipe(Effect.provide(context))
  yield* endpoint.serve("places", serving("places"))
  yield* endpoint.serve("services", serving("services"))
})
