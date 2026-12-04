import {
  decodePeerMessageText,
  peerWireForOlder,
} from "@outer/gate/contracts/peer-wire"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { setComputerServiceQuery } from "#outer/private-network/computer-stream"
import {
  COMPUTER_SERVICE_STREAM_PATH,
  COMPUTER_SERVICE_STREAM_WINDOW_BYTES,
} from "@outer/gate/contracts/private-network"
import {
  placeError,
  type PlaceError,
  type PlacePortConnection,
  type PlacePortDialed,
  type PlacePortRefusal,
} from "@outer/services/place"
import { Deferred, Effect, Option, Predicate, Schema } from "effect"
import {
  type PeerProxy,
  type PeerTarget,
  type PeerTls,
  peerConnectOptions,
} from "#outer/fleet/peer-dial"
import {
  computerServiceStreamEnd,
  decodeStreamEnd,
} from "#outer/private-network/computer-stream"

const SEND_CHUNK_BYTES = 262_144
const GRANT_AFTER_BYTES = COMPUTER_SERVICE_STREAM_WINDOW_BYTES / 4
const DECISION_WAIT_MS = 10_000

const decodeWindowText = decodePeerMessageText("computer-service.window")
const encodeFrameValue = Schema.encodeSync(
  Schema.fromJsonString(Schema.Unknown),
)

const decodeWindow = (text: string, agreed: number) =>
  Effect.runSync(Effect.option(decodeWindowText(text, agreed)))

const windowFrame = (window: number, agreed: number) =>
  encodeFrameValue(
    peerWireForOlder("computer-service.window", agreed, { window }),
  )

const decodeDecisionText = decodePeerMessageText("computer-service.decision")

const decodeDecision = (text: string, agreed: number) =>
  Effect.runSync(Effect.option(decodeDecisionText(text, agreed)))

const PORT_REFUSALS: ReadonlySet<string> = new Set([
  "nothing_listens",
  "timed_out",
  "too_many_connections",
])

const isPortRefusal = (value: string): value is PlacePortRefusal =>
  PORT_REFUSALS.has(value)

const streamFailure = (message: string) =>
  placeError({ code: "transport_failed", message })

type WindowedFrames = {
  readonly send: (frame: Uint8Array | string) => Effect.Effect<void>
  readonly close: Effect.Effect<void>
}

type WindowedPortStream = {
  readonly receive: (frame: Uint8Array | string) => void
  readonly ended: () => void
  readonly connection: PlacePortConnection
}

export const makeWindowedPortStream = (
  frames: WindowedFrames,
  agreed: number,
) => {
  let credit = COMPUTER_SERVICE_STREAM_WINDOW_BYTES
  let creditWaiting: Deferred.Deferred<void> | null = null
  let readWaiting: Deferred.Deferred<void> | null = null
  let toGrant = 0
  let peerEnded = false
  let closed = false
  const inbound: Array<Uint8Array> = []
  const wakeWriter = () => {
    const waiting = creditWaiting
    creditWaiting = null
    if (waiting !== null) Deferred.doneUnsafe(waiting, Effect.void)
  }
  const wakeReader = () => {
    const waiting = readWaiting
    readWaiting = null
    if (waiting !== null) Deferred.doneUnsafe(waiting, Effect.void)
  }
  const receive = (frame: Uint8Array | string) => {
    if (typeof frame === "string") {
      const window = decodeWindow(frame, agreed)
      if (Option.isSome(window)) {
        credit += window.value.window
        wakeWriter()
        return
      }
      if (Option.isSome(decodeStreamEnd(frame, agreed))) {
        peerEnded = true
        wakeReader()
      }
      return
    }
    if (frame.byteLength === 0) return
    inbound.push(frame)
    wakeReader()
  }
  const ended = () => {
    closed = true
    peerEnded = true
    wakeReader()
    wakeWriter()
  }
  const write = (bytes: Uint8Array): Effect.Effect<void, PlaceError> =>
    Effect.gen(function* () {
      let offset = 0
      while (offset < bytes.byteLength) {
        if (closed)
          yield* streamFailure(
            "The stream to the Task's port on the other computer closed.",
          )
        if (credit <= 0) {
          const waiting = yield* Deferred.make<void>()
          creditWaiting = waiting
          yield* Deferred.await(waiting)
          continue
        }
        const size = Math.min(
          credit,
          bytes.byteLength - offset,
          SEND_CHUNK_BYTES,
        )
        yield* frames.send(bytes.subarray(offset, offset + size))
        credit -= size
        offset += size
      }
    })
  const read: Effect.Effect<Uint8Array | null, PlaceError> = Effect.gen(
    function* () {
      while (true) {
        const chunk = inbound.shift()
        if (chunk !== undefined) {
          toGrant += chunk.byteLength
          if (toGrant >= GRANT_AFTER_BYTES && !closed) {
            const granted = Math.min(
              toGrant,
              COMPUTER_SERVICE_STREAM_WINDOW_BYTES,
            )
            toGrant -= granted
            yield* frames.send(windowFrame(granted, agreed))
          }
          return chunk
        }
        if (peerEnded) return null
        const waiting = yield* Deferred.make<void>()
        readWaiting = waiting
        yield* Deferred.await(waiting)
      }
    },
  )
  const connection: PlacePortConnection = {
    write,
    end: Effect.suspend(() =>
      closed ? Effect.void : frames.send(computerServiceStreamEnd(agreed)),
    ),
    read,
    close: Effect.suspend(() => {
      ended()
      return frames.close
    }),
  }
  const stream: WindowedPortStream = { receive, ended, connection }
  return stream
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

export const openPlacePortStream = (input: {
  readonly target: PeerTarget
  readonly authorization: string
  readonly protocol: Readonly<Record<string, string>>
  readonly computer: string
  readonly space: string
  readonly task: string
  readonly place: string
  readonly port: number
}) =>
  Effect.callback<PlacePortDialed, PlaceError>((resume) => {
    const url = new URL(COMPUTER_SERVICE_STREAM_PATH, input.target.origin)
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
    setComputerServiceQuery(url, askedPeerProtocol(input.protocol), {
      space: input.space,
      task: input.task,
      place: input.place,
      port: input.port,
    })
    const SignedWebSocket = WebSocket
    if (!takesHeaders(SignedWebSocket))
      return Effect.sync(() =>
        resume(
          Effect.fail(
            streamFailure(`${input.computer} cannot be reached from here.`),
          ),
        ),
      )
    const socket = new SignedWebSocket(url, {
      headers: { authorization: input.authorization, ...input.protocol },
      ...peerConnectOptions(input.target),
    })
    socket.binaryType = "arraybuffer"
    let decided = false
    const stream = makeWindowedPortStream(
      {
        send: (frame) =>
          Effect.sync(() => {
            if (socket.readyState === WebSocket.OPEN)
              socket.send(
                typeof frame === "string" ? frame : Uint8Array.from(frame),
              )
          }),
        close: Effect.sync(() => {
          if (
            socket.readyState === WebSocket.OPEN ||
            socket.readyState === WebSocket.CONNECTING
          )
            socket.close(1000)
        }),
      },
      askedPeerProtocol(input.protocol),
    )
    const timer = setTimeout(() => {
      if (decided) return
      decided = true
      socket.close()
      resume(
        Effect.fail(
          streamFailure(
            `${input.computer} did not answer for the Task's port in 10 s.`,
          ),
        ),
      )
    }, DECISION_WAIT_MS)
    socket.addEventListener("message", (event) => {
      if (!decided) {
        decided = true
        clearTimeout(timer)
        const decision = decodeDecision(
          event.data,
          askedPeerProtocol(input.protocol),
        )
        if (Option.isNone(decision)) {
          socket.close(1000)
          resume(
            Effect.fail(
              streamFailure(
                `${input.computer} answered the stream for the Task's port with something Outer does not read.`,
              ),
            ),
          )
          return
        }
        if ("refused" in decision.value) {
          socket.close(1000)
          const message = decision.value.refused.message
          resume(
            isPortRefusal(message)
              ? Effect.succeed({ kind: "refused" as const, refusal: message })
              : Effect.fail(streamFailure(message)),
          )
          return
        }
        resume(
          Effect.succeed({
            kind: "open" as const,
            connection: stream.connection,
          }),
        )
        return
      }
      if (typeof event.data === "string") stream.receive(event.data)
      else if (event.data instanceof ArrayBuffer)
        stream.receive(new Uint8Array(event.data))
    })
    socket.addEventListener("close", () => {
      if (!decided) {
        decided = true
        clearTimeout(timer)
        resume(
          Effect.fail(
            streamFailure(
              `${input.computer} closed the stream for the Task's port before answering.`,
            ),
          ),
        )
        return
      }
      stream.ended()
    })
    return Effect.sync(() => {
      clearTimeout(timer)
      if (!decided) socket.close()
    })
  })

export const relayWindowedToPlace = (input: {
  readonly stream: WindowedPortStream
  readonly place: PlacePortConnection
}) =>
  Effect.all(
    [
      Effect.gen(function* () {
        while (true) {
          const chunk = yield* input.stream.connection.read
          if (chunk === null) {
            yield* input.place.end
            return
          }
          yield* input.place.write(chunk)
        }
      }),
      Effect.gen(function* () {
        while (true) {
          const chunk = yield* input.place.read
          if (chunk === null) {
            yield* input.stream.connection.end
            return
          }
          yield* input.stream.connection.write(chunk)
        }
      }),
    ],
    { concurrency: 2, discard: true },
  ).pipe(
    Effect.ensuring(
      input.place.close.pipe(Effect.andThen(input.stream.connection.close)),
    ),
    Effect.ignore,
  )
