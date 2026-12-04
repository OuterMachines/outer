import { Duplex } from "node:stream"
import { COMPUTER_SERVICE_STREAM_PATH } from "@outer/gate/contracts/private-network"
import { PrivateNetworkError } from "@outer/services/private-network"
import { Data, Effect, Option, Predicate } from "effect"
import {
  decodePeerMessageText,
  peerWireForOlder,
} from "@outer/gate/contracts/peer-wire"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import {
  type PeerProxy,
  type PeerTarget,
  type PeerTls,
  PeerTransportFailed,
  peerConnectOptions,
} from "#outer/fleet/peer-dial"

const END_FRAME = { end: true }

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

const decodeDecisionText = decodePeerMessageText("computer-service.decision")
const decodeStreamEndText = decodePeerMessageText("computer-service.end")

const decodeDecision = (text: string, agreed: number) =>
  Effect.runSync(Effect.option(decodeDecisionText(text, agreed)))

export class ComputerServiceProtocolRefused extends Data.TaggedError(
  "ComputerServiceProtocolRefused",
)<{ readonly computer: string; readonly hostname: string }> {}

const REFUSED_BY_PROTOCOL = /Expected 101 status code: 426$/u

export const decodeStreamEnd = (text: string, agreed: number) =>
  Effect.runSync(Effect.option(decodeStreamEndText(text, agreed)))

export const computerServiceStreamEnd = (agreed: number) =>
  JSON.stringify(peerWireForOlder("computer-service.end", agreed, END_FRAME))

export const computerServiceUnreachable = (
  hostname: string,
  computer: string,
) =>
  new PrivateNetworkError({
    code: "transport",
    message: `${hostname} is on your computer ${computer}, which is not reachable right now; it answers again once it is on and connected.`,
  })

const transportFailed = (target: PeerTarget, reason: string) =>
  new PeerTransportFailed({ reason: `${target.origin}: ${reason}` })

const ANSWERED_STATUS = /Expected 101 status code: \d+$/u

export function setComputerServiceQuery(
  url: URL,
  agreed: number,
  query: Readonly<Record<string, string | number>>,
) {
  const translated = peerWireForOlder("computer-service.request", agreed, query)
  if (!Predicate.isObject(translated) || Array.isArray(translated)) return
  for (const [key, value] of Object.entries(translated))
    if (Predicate.isString(value) || Predicate.isNumber(value))
      url.searchParams.set(key, String(value))
}

export const openComputerServiceStream = (input: {
  readonly target: PeerTarget
  readonly authorization: string
  readonly protocol: Readonly<Record<string, string>>
  readonly hostname: string
  readonly computer: string
  readonly space: string
  readonly task?: string
  readonly port: number
}) =>
  Effect.callback<
    Duplex,
    PrivateNetworkError | PeerTransportFailed | ComputerServiceProtocolRefused
  >((resume) => {
    const url = new URL(COMPUTER_SERVICE_STREAM_PATH, input.target.origin)
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
    const agreed = askedPeerProtocol(input.protocol)
    setComputerServiceQuery(url, agreed, {
      space: input.space,
      ...(input.task === undefined ? {} : { task: input.task }),
      port: input.port,
    })
    const SignedWebSocket = WebSocket
    if (!takesHeaders(SignedWebSocket))
      return Effect.sync(() =>
        resume(
          Effect.fail(
            computerServiceUnreachable(input.hostname, input.computer),
          ),
        ),
      )
    const socket = new SignedWebSocket(url, {
      headers: {
        authorization: input.authorization,
        ...input.protocol,
      },
      ...peerConnectOptions(input.target),
    })
    socket.binaryType = "arraybuffer"
    let failure: string | undefined
    let decided = false
    let ended = false
    const stream = new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, done) {
        if (socket.readyState === WebSocket.OPEN)
          socket.send(Uint8Array.from(chunk))
        done()
      },
      final(done) {
        if (socket.readyState === WebSocket.OPEN)
          socket.send(computerServiceStreamEnd(agreed))
        done()
      },
      destroy(error, done) {
        if (
          socket.readyState === WebSocket.OPEN ||
          socket.readyState === WebSocket.CONNECTING
        )
          socket.close(1000)
        done(error)
      },
    })
    const timer = setTimeout(() => {
      if (decided) return
      decided = true
      socket.close()
      resume(Effect.fail(transportFailed(input.target, "no answer in 10 s")))
    }, 10_000)
    socket.addEventListener("message", (event) => {
      if (!decided) {
        decided = true
        clearTimeout(timer)
        const decision =
          typeof event.data === "string"
            ? decodeDecision(event.data, agreed)
            : Option.none()
        if (Option.isNone(decision) || "refused" in decision.value) {
          socket.close(1000)
          resume(
            Effect.fail(
              new PrivateNetworkError(
                Option.isSome(decision) && "refused" in decision.value
                  ? decision.value.refused
                  : {
                      code: "transport",
                      message: `${input.computer} answered the stream for ${input.hostname} with something Outer does not read.`,
                    },
              ),
            ),
          )
          return
        }
        resume(Effect.succeed(stream))
        return
      }
      if (typeof event.data === "string") {
        if (Option.isSome(decodeStreamEnd(event.data, agreed)) && !ended) {
          ended = true
          stream.push(null)
        }
        return
      }
      if (event.data instanceof ArrayBuffer)
        stream.push(Buffer.from(event.data))
    })
    socket.addEventListener("close", () => {
      if (!decided) {
        decided = true
        clearTimeout(timer)
        resume(
          Effect.fail(
            failure !== undefined && REFUSED_BY_PROTOCOL.test(failure)
              ? new ComputerServiceProtocolRefused({
                  computer: input.computer,
                  hostname: input.hostname,
                })
              : failure !== undefined && ANSWERED_STATUS.test(failure)
                ? computerServiceUnreachable(input.hostname, input.computer)
                : transportFailed(
                    input.target,
                    failure ?? "the connection closed",
                  ),
          ),
        )
        return
      }
      if (!ended) {
        ended = true
        stream.push(null)
      }
      stream.destroy()
    })
    socket.addEventListener("error", (event) => {
      if (decided) {
        stream.destroy()
        return
      }
      if (event instanceof ErrorEvent) failure = event.message
    })
    return Effect.sync(() => {
      clearTimeout(timer)
      if (!decided) socket.close()
    })
  })
