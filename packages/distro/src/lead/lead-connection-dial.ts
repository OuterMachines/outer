import type { GatewayUnknownValue } from "@outer/gate"
import {
  LEAD_CONNECTION_HELLO_WITHIN_MILLIS,
  LEAD_CONNECTION_PATH,
  LEAD_CONNECTION_PING_EVERY_MILLIS,
  LEAD_CONNECTION_PROOF_EVERY_MILLIS,
  LEAD_CONNECTION_REQUEST_WITHIN_MILLIS,
  LEAD_CONNECTION_REQUESTS_WAITING,
  LEAD_CONNECTION_SILENT_AFTER_MILLIS,
  LEAD_CONNECTION_SLOWEST_BYTES_PER_SECOND,
  LeadConnectionFrameTypeSchema,
  LeadConnectionServerFrameSchema,
  type LeadConnectionClientFrame,
  type LeadConnectionVerb,
} from "@outer/gate/contracts/lead-connection"
import {
  leadConnectionForOlder,
  leadConnectionFromOlder,
} from "@outer/gate/contracts/lead-connection-wire"
import {
  LeadWatchFrameSchema,
  type LeadHello,
  type LeadHelloAnswer,
  type LeadWatchFrame,
} from "@outer/gate/contracts/lead-verbs"
import {
  Clock,
  Config,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Option,
  Predicate,
  Queue,
  Schema,
  Semaphore,
} from "effect"
import {
  decodeLeadConnectionPart,
  leadConnectionFramesOf,
  LeadFolderContent,
  makeLeadConnectionJoin,
  makeLeadConnectionWriter,
} from "#outer/lead/lead-connection-parts"
import type { ComputerPeer } from "@outer/gate/contracts/computer-pairing"
import { ComputerKeyService } from "#outer/computers/computer-key"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import {
  LEAD_CHANNEL_WINDOW_BYTES,
  LEAD_CHANNEL_MESSAGE_BYTES,
} from "@outer/gate/contracts/lead-channel"
import { LeadChannelInvites } from "#outer/lead/lead-channel-invites"
import {
  PeerDial,
  type PeerProxy,
  type PeerTarget,
  type PeerTls,
  PeerTransportFailed,
  peerConnectOptions,
} from "#outer/fleet/peer-dial"

export class LeadLinkClosed extends Data.TaggedError("LeadLinkClosed")<{
  readonly message: string
}> {}

export class LeadLinkRequestFailed extends Data.TaggedError(
  "LeadLinkRequestFailed",
)<{
  readonly code: string
  readonly message: string
}> {}

export class LeadLinkOutcomeUnknown extends Data.TaggedError(
  "LeadLinkOutcomeUnknown",
)<{
  readonly message: string
}> {}

export type LeadWatchEvent = {
  readonly seq: number
  readonly id: string
  readonly frame: LeadWatchFrame
  readonly bytes: number
}

type LeadWelcome = Extract<LeadHelloAnswer, { readonly outcome: "welcome" }>

export type LeadLink = {
  readonly pair: GatewayPairedComputer
  readonly lead: string
  readonly welcome: LeadWelcome
  readonly request: (
    verb: LeadConnectionVerb,
    payload: GatewayUnknownValue,
  ) => Effect.Effect<
    { readonly seq: number; readonly payload: GatewayUnknownValue },
    LeadLinkClosed | LeadLinkRequestFailed | LeadLinkOutcomeUnknown
  >
  readonly events: Queue.Dequeue<LeadWatchEvent>
  readonly handled: (bytes: number) => Effect.Effect<void>
  readonly closed: Deferred.Deferred<string>
  readonly wentSilent: Effect.Effect<boolean>
  readonly closedBy: LeadLinkClosedBy
  readonly close: (why: string, code?: number) => Effect.Effect<void>
  readonly heardAt: Effect.Effect<number>
  readonly probe: (withinMillis: number) => Effect.Effect<boolean>
}

type LeadLinkClosedBy = { code: number | null }

type LeadDialed =
  | { readonly kind: "welcome"; readonly link: LeadLink }
  | {
      readonly kind: "refused"
      readonly answer: Exclude<LeadHelloAnswer, LeadWelcome>
      readonly followed: ComputerPeer | undefined
    }

type HeaderedWebSocketConstructor = new (
  url: URL,
  init: {
    readonly headers: Readonly<Record<string, string>>
    readonly tls?: PeerTls
    readonly proxy?: PeerProxy
  },
) => WebSocket

const takesHeaders = (
  constructor: unknown,
): constructor is HeaderedWebSocketConstructor =>
  Predicate.isFunction(constructor)

type Socket = {
  readonly send: (text: string) => void
  readonly buffered: () => number
  readonly close: (code?: number, reason?: string) => void
}

const decodeType = Schema.decodeUnknownOption(LeadConnectionFrameTypeSchema)
const decodeServerFrame = Schema.decodeUnknownOption(
  LeadConnectionServerFrameSchema,
)
const decodeWatchFrame = Schema.decodeUnknownOption(LeadWatchFrameSchema)

const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

const textBytes = (text: string) => Buffer.byteLength(text, "utf8")

const PARTS_KEEP_A_REQUEST_MILLIS = 10_000
const LATE_ANSWER_WITHIN_MILLIS = 60_000
const FOLDER_CONTENT_BUFFERED_BYTES = 1_048_576
const PROBE_LOOKS_EVERY_MILLIS = 10

const openSocket = (input: {
  readonly target: PeerTarget
  readonly authorization: string
  readonly frames: Queue.Queue<string>
  readonly ended: Deferred.Deferred<string>
  readonly closedBy: LeadLinkClosedBy
}) =>
  Effect.callback<Socket, PeerTransportFailed>((resume) => {
    const url = new URL(LEAD_CONNECTION_PATH, input.target.origin)
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
    const SignedWebSocket = WebSocket
    if (!takesHeaders(SignedWebSocket)) {
      resume(
        Effect.fail(
          new PeerTransportFailed({
            reason: "This runtime opens no signed sockets.",
          }),
        ),
      )
      return Effect.void
    }
    const socket = new SignedWebSocket(url, {
      headers: { authorization: input.authorization },
      ...peerConnectOptions(input.target),
    })
    let decided = false
    let failure: string | undefined
    const held: Socket = {
      send: (text) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(text)
      },
      buffered: () =>
        socket.readyState === WebSocket.OPEN ? socket.bufferedAmount : 0,
      close: (code, reason) => {
        if (
          socket.readyState === WebSocket.OPEN ||
          socket.readyState === WebSocket.CONNECTING
        )
          socket.close(code ?? 1000, reason)
      },
    }
    const timer = setTimeout(() => {
      if (decided) return
      decided = true
      socket.close()
      resume(
        Effect.fail(
          new PeerTransportFailed({
            reason: `${input.target.origin}: no answer in ${LEAD_CONNECTION_HELLO_WITHIN_MILLIS / 1000} s`,
          }),
        ),
      )
    }, LEAD_CONNECTION_HELLO_WITHIN_MILLIS)
    socket.addEventListener("open", () => {
      if (decided) return
      decided = true
      clearTimeout(timer)
      resume(Effect.succeed(held))
    })
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string")
        Queue.offerUnsafe(input.frames, event.data)
    })
    socket.addEventListener("error", (event) => {
      if (event instanceof ErrorEvent) failure = event.message
    })
    socket.addEventListener("close", (event) => {
      input.closedBy.code ??= event.code
      Deferred.doneUnsafe(
        input.ended,
        Effect.succeed(
          event.reason === ""
            ? `the lead closed the connection (${event.code})`
            : `the lead closed the connection: ${event.reason} (${event.code})`,
        ),
      )
      if (decided) return
      decided = true
      clearTimeout(timer)
      resume(
        Effect.fail(
          new PeerTransportFailed({
            reason: `${input.target.origin}: ${failure ?? "the connection closed"}`,
          }),
        ),
      )
    })
    return Effect.sync(() => {
      clearTimeout(timer)
      if (!decided) socket.close()
    })
  })

const roomInSocket = (socket: Socket, bytes: number): Effect.Effect<void> =>
  Effect.suspend(() => {
    const buffered = socket.buffered()
    return buffered === 0 || buffered + bytes <= FOLDER_CONTENT_BUFFERED_BYTES
      ? Effect.void
      : Effect.sleep(Duration.millis(1)).pipe(
          Effect.andThen(roomInSocket(socket, bytes)),
        )
  })

const sendText = (socket: Socket, text: string) =>
  Effect.sync(() => {
    for (const piece of leadConnectionFramesOf(text)) socket.send(piece)
  })

const sendFrame = (socket: Socket, frame: LeadConnectionClientFrame) =>
  sendText(socket, JSON.stringify(frame))

export const dialLead = (input: {
  readonly pair: GatewayPairedComputer
  readonly hello: LeadHello
}) =>
  Effect.gen(function* () {
    const peerDial = yield* PeerDial
    const keys = yield* ComputerKeyService
    const invites = yield* Effect.serviceOption(LeadChannelInvites)
    const migration = yield* Config.Boolean("OUTER_STREAM_MIGRATION").pipe(
      Config.withDefault(true),
      Effect.orElseSucceed(() => false),
    )
    const { pair } = input
    if (!peerDial.known(pair))
      return yield* new LeadLinkClosed({
        message: `This computer knows no address for ${pair.peer.displayName}.`,
      })
    const authorization = yield* keys.authorization(pair).pipe(
      Effect.mapError(
        () =>
          new LeadLinkClosed({
            message: "This computer could not sign its connection to the lead.",
          }),
      ),
    )
    const frames = yield* Queue.unbounded<string>()
    const ended = yield* Deferred.make<string>()
    const closedBy: LeadLinkClosedBy = { code: null }
    const socket = yield* Effect.acquireRelease(
      peerDial
        .attemptToLead(pair, (target) =>
          openSocket({ target, authorization, frames, ended, closedBy }),
        )
        .pipe(
          Effect.mapError(
            (failure) => new LeadLinkClosed({ message: failure.message }),
          ),
          Effect.interruptible,
        ),
      (opened) => Effect.sync(() => opened.close()),
    )
    yield* sendFrame(socket, {
      type: "hello",
      hello: {
        ...input.hello,
        ...(Option.isSome(invites)
          ? {
              direct: {
                version: 1,
                dial: true,
                listen: true,
                stream: {
                  migration,
                  probes: true,
                  receiveWindowBytes: LEAD_CHANNEL_WINDOW_BYTES,
                  maxMessageBytes: LEAD_CHANNEL_MESSAGE_BYTES,
                },
              },
            }
          : {}),
      },
    })
    const first = yield* Effect.raceFirst(
      Queue.take(frames).pipe(Effect.map(Option.some)),
      Deferred.await(ended).pipe(Effect.as(Option.none<string>())),
    ).pipe(
      Effect.timeoutOption(
        Duration.millis(LEAD_CONNECTION_HELLO_WITHIN_MILLIS),
      ),
      Effect.map(Option.flatten),
      Effect.flatMap((answered) =>
        Option.isSome(answered) ? Effect.succeed(answered) : Queue.poll(frames),
      ),
    )
    if (Option.isNone(first))
      return yield* new LeadLinkClosed({
        message: `${pair.peer.displayName} did not answer this computer's hello.`,
      })
    const welcomed = Option.flatMap(parsed(first.value), decodeServerFrame)
    if (Option.isNone(welcomed) || welcomed.value.type !== "welcome")
      return yield* new LeadLinkClosed({
        message: `${pair.peer.displayName} did not answer the hello with a welcome.`,
      })
    yield* peerDial.heardOnLink(pair)
    const answer = welcomed.value.answer
    if (answer.outcome !== "welcome")
      return {
        kind: "refused",
        answer,
        followed: welcomed.value.followed,
      } satisfies LeadDialed
    const agreed = answer.protocol
    if (
      agreed < input.hello.protocol.oldest ||
      agreed > input.hello.protocol.newest
    )
      return yield* new LeadLinkClosed({
        message: `${pair.peer.displayName} agreed lead protocol ${agreed}, which this computer does not speak (${input.hello.protocol.oldest} to ${input.hello.protocol.newest}); update Outer on this computer.`,
      })
    const windowBytes = welcomed.value.limits.windowBytes
    const unanswered = Math.max(
      1,
      Math.floor(
        (welcomed.value.limits.requestsWaiting ??
          LEAD_CONNECTION_REQUESTS_WAITING) / 2,
      ),
    )
    const places = yield* Semaphore.make(unanswered)
    const contentPlacesCount = Math.max(1, Math.floor(unanswered / 2))
    const contentPlaces = yield* Semaphore.make(contentPlacesCount)
    const folderPlaces = yield* Semaphore.make(
      Math.max(1, contentPlacesCount - 1),
    )
    const writer = yield* makeLeadConnectionWriter({
      send: (piece) => Effect.sync(() => socket.send(piece)),
      room: (bytes) => roomInSocket(socket, bytes),
    })
    const releaseAll = (held: ReadonlyArray<Semaphore.Semaphore>) =>
      Effect.forEach(held, (one) => one.release(1), { discard: true })
    const events = yield* Queue.unbounded<LeadWatchEvent>()
    const pending = new Map<
      string,
      {
        readonly verb: LeadConnectionVerb
        readonly held: ReadonlyArray<Semaphore.Semaphore>
        readonly answered: Deferred.Deferred<
          { readonly seq: number; readonly payload: GatewayUnknownValue },
          LeadLinkRequestFailed
        >
      }
    >()
    const settle = (id: string) =>
      Effect.suspend(() => {
        const held = pending.get(id)
        if (held === undefined) return Effect.void
        pending.delete(id)
        return releaseAll(held.held)
      })
    const accounting = {
      handled: textBytes(first.value),
      acked: 0,
      heardAt: yield* Clock.currentTimeMillis,
      partAt: 0,
      requests: 0,
      frames: 0,
      parts: 0,
      lastType: "welcome",
      silent: false,
    }
    const released = (bytes: number, batchBelow: number) =>
      Effect.gen(function* () {
        accounting.handled += bytes
        const unacked = accounting.handled - accounting.acked
        if (unacked <= 0) return
        if (unacked < batchBelow) return
        if (unacked < windowBytes / 4 && (yield* Queue.size(events)) > 0) return
        accounting.acked = accounting.handled
        socket.send(
          JSON.stringify({
            type: "ack",
            received: accounting.handled,
          } satisfies LeadConnectionClientFrame),
        )
      })
    const handled = (bytes: number) => released(bytes, 0)
    const close = (why: string, code?: number) =>
      Effect.gen(function* () {
        if (code !== undefined) closedBy.code ??= code
        yield* Effect.sync(() =>
          code === undefined
            ? socket.close()
            : socket.close(code, why.slice(0, 120)),
        )
        yield* Deferred.succeed(ended, why)
      })
    const join = makeLeadConnectionJoin()
    const read = Effect.forever(
      Effect.gen(function* () {
        const received = yield* Queue.take(frames)
        accounting.heardAt = yield* Clock.currentTimeMillis
        yield* peerDial.heardOnLink(pair)
        accounting.frames += 1
        const heard = parsed(received)
        if (Option.isNone(heard))
          return yield* close("the lead sent a frame that is not JSON")
        const joined = join(received, decodeLeadConnectionPart(heard.value))
        if (joined.kind === "too_large")
          return yield* close(
            "the lead sent a frame larger than the connection allows",
          )
        if (joined.kind === "part") {
          accounting.partAt = accounting.heardAt
          accounting.parts += 1
          return yield* released(joined.bytes, windowBytes / 8)
        }
        const { text, bytes, lastBytes } = joined
        const raw = text === received ? heard : parsed(text)
        const type = Option.flatMap(raw, decodeType)
        if (Option.isNone(raw) || Option.isNone(type))
          return yield* close("the lead sent a frame that is not JSON")
        accounting.lastType = type.value.type
        if (type.value.type === "event") {
          const frame = decodeServerFrame(raw.value)
          if (Option.isNone(frame) || frame.value.type !== "event")
            return yield* close("the lead sent an event that does not read")
          const translated = decodeWatchFrame(
            leadConnectionFromOlder(
              "watch",
              "response",
              agreed,
              frame.value.payload.frame,
            ),
          )
          if (Option.isNone(translated))
            return yield* close(
              "the lead sent a watch frame that does not read",
            )
          accounting.handled -= bytes - lastBytes
          return yield* Queue.offer(events, {
            seq: frame.value.seq,
            id: frame.value.payload.id,
            frame: translated.value,
            bytes,
          }).pipe(Effect.asVoid)
        }
        if (type.value.type === "response") {
          const frame = decodeServerFrame(raw.value)
          if (Option.isNone(frame) || frame.value.type !== "response")
            return yield* close("the lead sent a response that does not read")
          const waiting = pending.get(frame.value.id)
          yield* settle(frame.value.id)
          if (waiting !== undefined) {
            if (frame.value.error !== undefined)
              yield* Deferred.fail(
                waiting.answered,
                new LeadLinkRequestFailed(frame.value.error),
              )
            else
              yield* Deferred.succeed(waiting.answered, {
                seq: frame.value.seq,
                payload: leadConnectionFromOlder(
                  waiting.verb,
                  "response",
                  agreed,
                  frame.value.payload ?? null,
                ),
              })
          }
          return yield* handled(lastBytes)
        }
        if (type.value.type === "channel") {
          const frame = decodeServerFrame(raw.value)
          if (
            Option.isSome(frame) &&
            frame.value.type === "channel" &&
            Option.isSome(invites)
          )
            yield* invites.value.invited({
              owner: input.hello.owner,
              lead: pair,
              invite: frame.value.invite,
            })
          return yield* handled(lastBytes)
        }
        if (type.value.type === "welcome")
          return yield* close("the lead sent a second welcome")
        return yield* handled(lastBytes)
      }),
    )
    const keepAlive = Effect.forever(
      Effect.gen(function* () {
        yield* Effect.sleep(Duration.millis(LEAD_CONNECTION_PING_EVERY_MILLIS))
        const now = yield* Clock.currentTimeMillis
        if (now - accounting.heardAt > LEAD_CONNECTION_SILENT_AFTER_MILLIS) {
          accounting.silent = true
          return yield* close(
            `the lead stopped answering: nothing came for ${Math.round((now - accounting.heardAt) / 1000)} s after ${accounting.frames} frames (${accounting.parts} of them parts), the last a ${accounting.lastType}`,
          )
        }
        return yield* sendFrame(socket, { type: "ping" })
      }),
    )
    const renewProof = Effect.forever(
      Effect.gen(function* () {
        yield* Effect.sleep(Duration.millis(LEAD_CONNECTION_PROOF_EVERY_MILLIS))
        const renewed = yield* keys.authorization(pair).pipe(Effect.option)
        if (Option.isSome(renewed))
          yield* writer.urgent(
            JSON.stringify({
              type: "proof",
              authorization: renewed.value,
            } satisfies LeadConnectionClientFrame),
          )
      }),
    )
    const failPending = Deferred.await(ended).pipe(
      Effect.flatMap((why) =>
        Effect.forEach(
          [...pending.entries()],
          ([id, waiting]) =>
            Deferred.fail(
              waiting.answered,
              new LeadLinkRequestFailed({ code: "ended", message: why }),
            ).pipe(Effect.andThen(settle(id))),
          { discard: true },
        ),
      ),
    )
    yield* Effect.forkScoped(failPending)
    yield* Effect.forkScoped(
      Effect.raceFirst(
        Effect.all([read, keepAlive, renewProof], {
          concurrency: "unbounded",
          discard: true,
        }),
        Deferred.await(ended),
      ),
    )
    const placeOrEnded = (held: Semaphore.Semaphore) =>
      Effect.raceFirst(
        held.take(1).pipe(Effect.as(true)),
        Deferred.await(ended).pipe(Effect.as(false)),
      )
    const request = (
      verb: LeadConnectionVerb,
      payload: GatewayUnknownValue,
    ): Effect.Effect<
      { readonly seq: number; readonly payload: GatewayUnknownValue },
      LeadLinkClosed | LeadLinkRequestFailed | LeadLinkOutcomeUnknown
    > =>
      Effect.gen(function* () {
        const content = verb === "put" || verb === "get" || verb === "backfill"
        const folder = content && (yield* LeadFolderContent)
        const wanted = folder
          ? [folderPlaces, contentPlaces, places]
          : content
            ? [contentPlaces, places]
            : [places]
        const answered = yield* Deferred.make<
          { readonly seq: number; readonly payload: GatewayUnknownValue },
          LeadLinkRequestFailed
        >()
        const sent = yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const taken: Array<Semaphore.Semaphore> = []
            for (const one of wanted) {
              const placed = yield* restore(placeOrEnded(one)).pipe(
                Effect.onInterrupt(() => releaseAll(taken)),
              )
              if (!placed) {
                yield* releaseAll(taken)
                return Option.none<{
                  readonly id: string
                  readonly bytes: number
                }>()
              }
              taken.push(one)
            }
            accounting.requests += 1
            const id = String(accounting.requests)
            pending.set(id, { verb, held: taken, answered })
            if (yield* Deferred.isDone(ended)) {
              yield* settle(id)
              return Option.none<{
                readonly id: string
                readonly bytes: number
              }>()
            }
            const sending = yield* Effect.exit(
              Effect.gen(function* () {
                const text = JSON.stringify({
                  type: "request",
                  id,
                  verb,
                  payload: leadConnectionForOlder(
                    verb,
                    "request",
                    agreed,
                    payload,
                  ),
                } satisfies LeadConnectionClientFrame)
                yield* folder ? writer.bulk(text) : writer.urgent(text)
                return textBytes(text)
              }),
            )
            if (Exit.isFailure(sending)) {
              yield* settle(id)
              return yield* Effect.failCause(sending.cause)
            }
            return Option.some({ id, bytes: sending.value })
          }),
        )
        if (Option.isNone(sent))
          return yield* new LeadLinkClosed({
            message: "The connection to the lead has closed.",
          })
        const sentAt = yield* Clock.currentTimeMillis
        const within =
          LEAD_CONNECTION_REQUEST_WITHIN_MILLIS +
          (sent.value.bytes * 1000) / LEAD_CONNECTION_SLOWEST_BYTES_PER_SECOND
        const answeredOrLate: Effect.Effect<
          Option.Option<{
            readonly seq: number
            readonly payload: GatewayUnknownValue
          }>,
          LeadLinkRequestFailed
        > = Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const left = Math.max(
            sentAt + within - now,
            accounting.partAt + PARTS_KEEP_A_REQUEST_MILLIS - now,
          )
          if (left <= 0) return Option.none()
          const got = yield* Effect.raceFirst(
            Deferred.await(answered),
            Deferred.await(ended).pipe(
              Effect.flatMap((why) =>
                Effect.flatMap(Deferred.isDone(answered), (done) =>
                  done
                    ? Deferred.await(answered)
                    : Effect.fail(
                        new LeadLinkRequestFailed({
                          code: "ended",
                          message: why,
                        }),
                      ),
                ),
              ),
            ),
          ).pipe(Effect.timeoutOption(Duration.millis(left)))
          return Option.isSome(got) ? got : yield* answeredOrLate
        })
        const outcome = yield* answeredOrLate.pipe(
          Effect.catchTag(
            "LeadLinkRequestFailed",
            (
              failure,
            ): Effect.Effect<
              never,
              LeadLinkRequestFailed | LeadLinkOutcomeUnknown
            > =>
              failure.code === "ended"
                ? Effect.fail(
                    new LeadLinkOutcomeUnknown({
                      message: `The connection to the lead ended before it answered (${failure.message}); the lead may have taken the ${verb}.`,
                    }),
                  )
                : Effect.fail(failure),
          ),
        )
        if (Option.isSome(outcome)) return outcome.value
        yield* Effect.forkDetach(
          Effect.raceFirst(
            Deferred.await(answered).pipe(Effect.ignore),
            Deferred.await(ended).pipe(Effect.asVoid),
          ).pipe(
            Effect.timeoutOption(Duration.millis(LATE_ANSWER_WITHIN_MILLIS)),
            Effect.flatMap((got) =>
              Option.isSome(got)
                ? Effect.void
                : close(
                    `the lead did not answer a ${verb} within ${Math.round((within + LATE_ANSWER_WITHIN_MILLIS) / 1000)} s, so the connection is opened again`,
                  ),
            ),
          ),
        )
        return yield* new LeadLinkOutcomeUnknown({
          message: `The lead did not answer the ${verb} within ${Math.round(within / 1000)} s; it may have taken it.`,
        })
      })
    return {
      kind: "welcome",
      link: {
        pair,
        lead: pair.peer.computerId,
        welcome: answer,
        request,
        events,
        handled,
        closed: ended,
        wentSilent: Effect.sync(() => accounting.silent),
        closedBy,
        close,
        heardAt: Effect.sync(() => accounting.heardAt),
        probe: (withinMillis) =>
          Effect.gen(function* () {
            const before = accounting.heardAt
            yield* sendFrame(socket, { type: "ping" })
            const until = (yield* Clock.currentTimeMillis) + withinMillis
            while ((yield* Clock.currentTimeMillis) < until) {
              if (accounting.heardAt > before) return true
              if (Option.isSome(yield* Deferred.poll(ended))) return false
              yield* Effect.sleep(Duration.millis(PROBE_LOOKS_EVERY_MILLIS))
            }
            return accounting.heardAt > before
          }),
      },
    } satisfies LeadDialed
  })
