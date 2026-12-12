import {
  channelMigration,
  type ChannelMigration,
} from "#outer/lead/channel-migration"
import type { SignedComputerAddresses } from "@outer/gate/contracts/computer-addresses"
import {
  makeOfflineAccess,
  type OfflineScope,
} from "#outer/lead/offline-access"
import {
  makeEgress,
  trafficOf,
  type ChannelEgress,
  type Traffic,
} from "#outer/lead/channel-traffic"
import {
  makeChannelQuality,
  type ChannelQuality,
  type LinkQuality,
  type RouteDecision,
} from "#outer/lead/channel-quality"
import {
  leadDigest,
  leadOwnerId,
  leadSignedText,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import {
  LEAD_CHANNEL_ACK,
  LEAD_CHANNEL_CLOSE,
  LEAD_CHANNEL_DATA,
  LEAD_CHANNEL_END,
  LEAD_CHANNEL_HELLO,
  LEAD_CHANNEL_HELLO_DOMAIN,
  LEAD_CHANNEL_HELLO_WITHIN_MILLIS,
  LEAD_CHANNEL_JOIN_WITHIN_MILLIS,
  LEAD_CHANNEL_MESSAGE_BYTES,
  LEAD_CHANNEL_PATH,
  LEAD_CHANNEL_PING,
  LEAD_CHANNEL_PING_EVERY_MILLIS,
  LEAD_CHANNEL_REJECT,
  LEAD_CHANNEL_REJECTS,
  LEAD_CHANNEL_RESUME,
  LEAD_CHANNEL_RESUME_WITHIN_MILLIS,
  LEAD_CHANNEL_SEAL_TAG_BYTES,
  LEAD_CHANNEL_STREAM_VERSION,
  LEAD_CHANNEL_SILENT_AFTER_MILLIS,
  LEAD_CHANNEL_SUITE,
  LEAD_CHANNEL_SYNC,
  LEAD_CHANNEL_TOKEN_BYTES,
  LEAD_CHANNEL_WELCOME,
  LEAD_CHANNEL_WINDOW_BYTES,
  LeadChannelPeerHelloSchema,
  type LeadDirect,
  LEAD_CHANNELS_PER_COMPUTER,
  LEAD_PORT_CHANNELS_EACH_WAY,
  LEAD_PORT_CHANNELS_PER_COMPUTER,
  type LeadChannelInvite,
  type LeadChannelOffer,
  type LeadChannelPeerHello,
} from "@outer/gate/contracts/lead-channel"
import type {
  LeadChannelAddress,
  LeadOpen,
  LeadOpenAnswer,
} from "@outer/gate/contracts/lead-verbs"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  PEER_PROTOCOL_OLDEST,
  PEER_PROTOCOL_VERSION,
} from "@outer/gate/contracts/computer-pairing"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
} from "node:crypto"
import {
  Cause,
  Clock,
  Config,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  PubSub,
  Queue,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import * as Base64Url from "effect/encoding/Base64Url"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  PeerDial,
  type PeerDialApi,
  type PeerProxy,
  type PeerTarget,
  type PeerTls,
  PeerTransportFailed,
  peerConnectOptions,
} from "#outer/fleet/peer-dial"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  noteChannelGap,
  confirmedChannelProtocol,
} from "#outer/fleet/peer-protocol"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import { LeadChannelInvites } from "#outer/lead/lead-channel-invites"
import {
  LeadChannels,
  type LeadChannelClose,
  type LeadChannelLeg,
} from "#outer/lead/lead-channels"
import { LeadClients } from "#outer/lead/lead-client"
import {
  LeadConnections,
  type LeadLinkLost,
} from "#outer/lead/lead-connections"
import { recordsChangedHubOf } from "#outer/journal/records-admitted"
import { leadFeedMoved } from "#outer/lead/lead-feed-moved"
import {
  directNetwork,
  type ChannelSnapshot,
  type DirectReceiver,
} from "#outer/lead/direct-channel"
import { LeadMembers } from "#outer/lead/lead-members"

export class LeadChannelLost extends Data.TaggedError("LeadChannelLost")<{
  readonly message: string
  readonly reached: "no" | "unknown"
  readonly gap?: true
  readonly terminal?: true
}> {}

export type LeadChannel = {
  readonly offline?: OfflineScope
  readonly channel: string
  readonly owner: LeadOwner
  readonly peer: string
  readonly protocol: number
  readonly peerAhead: number
  readonly offer: LeadChannelOffer
  readonly canImprove: Effect.Effect<boolean>
  readonly stillMember: Effect.Effect<boolean>
  readonly mayStart: Effect.Effect<boolean>
  readonly send: (
    frame: Uint8Array,
    traffic?: Traffic,
  ) => Effect.Effect<void, LeadChannelLost>
  readonly sendStamped: (
    build: (heldAt: number, ahead: number) => Effect.Effect<Uint8Array>,
  ) => Effect.Effect<void, LeadChannelLost>
  readonly receive: Effect.Effect<Uint8Array | null, LeadChannelLost>
  readonly progress: () => {
    readonly acked: number
    readonly unacked: number
  }
  readonly end: Effect.Effect<void, LeadChannelLost>
  readonly abort: Effect.Effect<void, LeadChannelLost>
  readonly closed: Deferred.Deferred<void, LeadChannelLost>
  readonly joined: () => boolean
  readonly acknowledged: () => number
  readonly snapshot: () => ChannelSnapshot
}

export type Wire = {
  readonly open?: () => boolean
  readonly directRoute?: string
  readonly send: (message: Uint8Array<ArrayBuffer>) => Effect.Effect<void>
  readonly take: Effect.Effect<Uint8Array>
  readonly rest: Effect.Effect<ReadonlyArray<Uint8Array>>
  readonly ended: Deferred.Deferred<LeadChannelClose>
  readonly close: (close: LeadChannelClose) => Effect.Effect<void>
}

type Dial = (
  first: Uint8Array,
  viaRelay?: boolean,
) => Effect.Effect<Wire, LeadChannelLost, Scope.Scope>

type Handler = (channel: LeadChannel) => Effect.Effect<void, never, Scope.Scope>

type ThroughLead = {
  readonly owner: LeadOwner
  readonly lead: string
  readonly losses: number
  readonly channel: string
  readonly peer: string
  readonly cut: (why: string) => Effect.Effect<void>
}

type LeadChannelEndpointApi = {
  readonly offline: Effect.Success<typeof makeOfflineAccess>
  readonly claim: (token: string) => Effect.Effect<DirectReceiver | undefined>
  readonly snapshots: (owner: LeadOwner) => ReadonlyArray<ChannelSnapshot>
  readonly networkRevision: () => number
  readonly rank: (channel: LeadChannel) => number
  readonly probe: (
    channel: LeadChannel,
    now: number,
  ) => (() => void) | undefined
  readonly quality: (
    owner: LeadOwner,
    computer: string,
  ) => LinkQuality | undefined
  readonly decisions: (owner: LeadOwner) => ReadonlyArray<RouteDecision>
  readonly open: (
    owner: LeadOwner,
    address: LeadChannelAddress,
    use: LeadOpen["use"],
    directOnly?: boolean,
    noticesOnly?: boolean,
    pendingFolderId?: string,
  ) => Effect.Effect<LeadChannel, LeadChannelLost, Scope.Scope>
  readonly serve: (
    offer: LeadChannelOffer,
    handler: Handler,
  ) => Effect.Effect<void, never, Scope.Scope>
}

export class LeadChannelEndpoint extends Context.Service<
  LeadChannelEndpoint,
  LeadChannelEndpointApi
>()("@outer/distro/LeadChannelEndpoint") {}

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

const decodeHello = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadChannelPeerHelloSchema),
)

const counted = (kind: number, value: number) => {
  const message = new Uint8Array(9)
  message[0] = kind
  new DataView(message.buffer).setBigUint64(1, BigInt(value), true)
  return message
}

const countOf = (message: Uint8Array) =>
  message.byteLength < 9
    ? -1
    : Number(
        new DataView(
          message.buffer,
          message.byteOffset,
          message.byteLength,
        ).getBigUint64(1, true),
      )

const dataOf = (payload: Uint8Array) => {
  const message = new Uint8Array(payload.byteLength + 1)
  message[0] = LEAD_CHANNEL_DATA
  message.set(payload, 1)
  return message
}

const opening = (kind: number, key: string) => {
  const bytes = Base64Url.decode(key)
  const message = new Uint8Array(2 + LEAD_CHANNEL_TOKEN_BYTES)
  message[0] = kind
  message[1] = LEAD_CHANNEL_STREAM_VERSION
  if (bytes._tag === "Success") message.set(bytes.success, 2)
  return message
}

const PEER_HELLO_WITHIN_MILLIS = 10_000
const PEER_HELLO_BYTES_MOST = 8 * 1024
const ACK_WITHIN_MILLIS = 1_000
const DRAIN_POLL_MILLIS = 50
const LEAD_CHANNEL_FRAME_BYTES_MOST = 16 * 1024 * 1024
const SYNC_WITHIN_MILLIS = 10_000
const ABORT_DELIVERED_WITHIN = Duration.seconds(2)
const LEVEL_FOR_OPEN_WITHIN = Duration.seconds(10)

const REJECTED: ReadonlyMap<number, string> = new Map(
  Object.entries(LEAD_CHANNEL_REJECTS).map(([name, code]) => [code, name]),
)

const lostNo = (message: string) =>
  new LeadChannelLost({ message, reached: "no" })

const lostUnknown = (message: string) =>
  new LeadChannelLost({ message, reached: "unknown" })

const socketWire = (
  socket: WebSocket,
  incoming: Queue.Queue<Uint8Array>,
  ended: Deferred.Deferred<LeadChannelClose>,
): Wire => ({
  open: () => socket.readyState === WebSocket.OPEN,
  send: (message) =>
    Effect.sync(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send(message.slice())
    }),
  take: Queue.take(incoming),
  rest: Queue.clear(incoming),
  ended,
  close: (close) =>
    Effect.sync(() => {
      if (
        socket.readyState === WebSocket.OPEN ||
        socket.readyState === WebSocket.CONNECTING
      )
        socket.close(close.code, close.reason)
    }).pipe(Effect.andThen(Deferred.succeed(ended, close)), Effect.asVoid),
})
const remoteDial =
  (
    services: {
      readonly peerDial: PeerDialApi
      readonly keys: ComputerKeyService["Service"]
    },
    pair: GatewayPairedComputer,
  ): Dial =>
  (first) =>
    Effect.gen(function* () {
      const { peerDial, keys } = services
      const authorization = yield* keys
        .authorization(pair)
        .pipe(
          Effect.mapError(() =>
            lostNo("This computer could not sign its channel to its lead."),
          ),
        )
      const incoming = yield* Queue.unbounded<Uint8Array>()
      const ended = yield* Deferred.make<LeadChannelClose>()
      const socket = yield* Effect.acquireRelease(
        peerDial
          .attemptToLead(pair, (target) =>
            openChannelSocket({
              target,
              authorization,
              incoming,
              ended,
              first,
            }),
          )
          .pipe(Effect.mapError((failure) => lostNo(failure.message))),
        (opened) =>
          Effect.sync(() => {
            if (
              opened.readyState === WebSocket.OPEN ||
              opened.readyState === WebSocket.CONNECTING
            )
              opened.close(LEAD_CHANNEL_CLOSE.resume.code)
          }),
      )
      return socketWire(socket, incoming, ended)
    })

const openChannelSocket = (input: {
  readonly direct?: boolean
  readonly target: PeerTarget
  readonly authorization: string
  readonly incoming: Queue.Queue<Uint8Array>
  readonly ended: Deferred.Deferred<LeadChannelClose>
  readonly first: Uint8Array
}) =>
  Effect.callback<WebSocket, PeerTransportFailed>((resume) => {
    const url = new URL(
      input.direct ? "/gateway/v1/lead/direct" : LEAD_CHANNEL_PATH,
      input.target.origin,
    )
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
      headers: input.direct
        ? { "x-outer-direct": input.authorization }
        : { authorization: input.authorization },
      ...peerConnectOptions(input.target),
    })
    socket.binaryType = "arraybuffer"
    let decided = false
    let failure: string | undefined
    const timer = setTimeout(() => {
      if (decided) return
      decided = true
      socket.close()
      resume(
        Effect.fail(
          new PeerTransportFailed({
            reason: `${input.target.origin}: no answer in ${LEAD_CHANNEL_HELLO_WITHIN_MILLIS / 1000} s`,
          }),
        ),
      )
    }, LEAD_CHANNEL_HELLO_WITHIN_MILLIS)
    socket.addEventListener("open", () => {
      if (decided) return
      decided = true
      clearTimeout(timer)
      if (!input.direct) socket.send(input.first.slice())
      resume(Effect.succeed(socket))
    })
    socket.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer)
        Queue.offerUnsafe(input.incoming, new Uint8Array(event.data))
    })
    socket.addEventListener("error", (event) => {
      if (event instanceof ErrorEvent) failure = event.message
    })
    socket.addEventListener("close", (event) => {
      Deferred.doneUnsafe(
        input.ended,
        Effect.succeed({ code: event.code, reason: event.reason }),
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

const dialDirect = (target: PeerTarget, token: string) =>
  Effect.gen(function* () {
    const incoming = yield* Queue.unbounded<Uint8Array>()
    const ended = yield* Deferred.make<LeadChannelClose>()
    const socket = yield* openChannelSocket({
      direct: true,
      target,
      authorization: token,
      incoming,
      ended,
      first: new Uint8Array(),
    })
    return socketWire(socket, incoming, ended)
  })
const localDial =
  (channels: LeadChannels["Service"], computer: string): Dial =>
  (first) =>
    Effect.gen(function* () {
      const incoming = yield* Queue.unbounded<Uint8Array>()
      const ended = yield* Deferred.make<LeadChannelClose>()
      const held = { bytes: 0 }
      const leg: LeadChannelLeg = {
        send: (message) =>
          Effect.sync(() => {
            held.bytes += message.byteLength
            Queue.offerUnsafe(incoming, message)
          }),
        buffered: () => held.bytes,
        close: (close) => Deferred.succeed(ended, close).pipe(Effect.asVoid),
      }
      const arrival = yield* channels.arrive({ computer, first, leg })
      const close = (how: LeadChannelClose) =>
        Effect.gen(function* () {
          if (arrival !== null && !(yield* Deferred.isDone(ended)))
            yield* channels.left(arrival, how)
          yield* Deferred.succeed(ended, how)
        })
      yield* Effect.addFinalizer(() => close(LEAD_CHANNEL_CLOSE.resume))
      return {
        send: (message) =>
          arrival === null ? Effect.void : channels.forward(arrival, message),
        take: Queue.take(incoming).pipe(
          Effect.tap((message) =>
            Effect.sync(() => {
              held.bytes -= message.byteLength
            }),
          ),
        ),
        rest: Queue.clear(incoming).pipe(
          Effect.tap((messages) =>
            Effect.sync(() => {
              for (const message of messages) held.bytes -= message.byteLength
            }),
          ),
        ),
        ended,
        close,
      } satisfies Wire
    })

type Piece = {
  readonly offset: number
  readonly bytes: Uint8Array
  readonly release?: () => void
}

type Outcome =
  | { readonly kind: "synced_then_dropped"; readonly why: string }
  | { readonly kind: "relay"; readonly why: string }
  | { readonly kind: "dropped"; readonly why: string }
  | { readonly kind: "ended"; readonly why: string }
  | { readonly kind: "gone"; readonly why: string }

type StreamState = {
  sent: number
  acked: number
  buffer: Array<Piece>
  wireSent: number
  received: number
  consumed: number
  ackedOut: number
  ackedOutAt: number
  sentEnd: boolean
  endOnWire: boolean
  gotEnd: boolean
  wire: Wire | null
  synced: boolean
  token: string | null
  lastSent: number
  lastHeard: number
  everSynced: boolean
  resumeWithin: number
}

type Ending = {
  sent: boolean
  heard: "end" | "abort" | null
}

type LastWords = {
  end: Effect.Effect<Uint8Array | null, LeadChannelLost> | null
  abort: Effect.Effect<Uint8Array | null, LeadChannelLost> | null
  sending: Semaphore.Semaphore | null
  aborted: boolean
}

const runStream = (input: {
  readonly owner: LeadOwner
  readonly offer: LeadChannelOffer
  readonly quality: ChannelQuality
  readonly egress: ChannelEgress
  readonly migration: ChannelMigration | undefined
  readonly revision: () => number
  readonly dial: Dial
  readonly ticket: string
  readonly channel: string
  readonly peer: string
  readonly background: Scope.Scope
  readonly direct: LeadDirect | undefined
  readonly lastWords: LastWords
}) =>
  Effect.gen(function* () {
    const state: StreamState = {
      sent: 0,
      acked: 0,
      buffer: [],
      wireSent: 0,
      received: 0,
      consumed: 0,
      ackedOut: 0,
      ackedOutAt: 0,
      sentEnd: false,
      endOnWire: false,
      gotEnd: false,
      wire: null,
      synced: false,
      token: null,
      lastSent: 0,
      lastHeard: 0,
      everSynced: false,
      resumeWithin: LEAD_CHANNEL_RESUME_WITHIN_MILLIS,
    }
    let resumes = 0
    let peerReceived = 0
    const peerKey = leadOwnerId(input.owner) + "|" + input.peer
    const quality = input.quality
    let traffic: Traffic = trafficOf(input.offer, 0)
    let queueMs = 0
    let retransmitted = 0
    let highWater = 0
    let stalls = 0
    let consecutiveStalls = 0
    let rttMs: number | null = null
    let jitterMs = 0
    let goodputBps: number | null = null
    let samplingAt = 0
    let acknowledgedAt = 0
    let receivedAt = 0
    let lastTraffic = 0
    let ping: number | null = null
    let measurements = 0
    let incomingBulk = false
    const observe = (wire: Wire, now: number) => {
      const elapsed = now - samplingAt
      const delivered = Math.max(
        state.acked - acknowledgedAt,
        state.received - receivedAt,
      )
      if (elapsed >= 500) {
        const rate = Math.round((delivered * 1000) / elapsed)
        incomingBulk = state.received - receivedAt > 8192
        if (delivered > 0)
          goodputBps =
            goodputBps === null ? rate : Math.round((goodputBps * 3 + rate) / 4)
        else if (now - lastTraffic > 5000) goodputBps = null
        if (state.sent > state.acked && state.acked === acknowledgedAt) {
          stalls++
          consecutiveStalls++
        } else consecutiveStalls = 0
        if (delivered > 0) lastTraffic = now
        acknowledgedAt = state.acked
        receivedAt = state.received
        samplingAt = now
        quality.record(
          input.owner,
          input.peer,
          wire.directRoute ?? "lead",
          input.revision(),
          now,
          {
            rttMs,
            jitterMs,
            goodputBps,
            queuedBytes: state.sent - state.acked,
            queueMs,
          },
        )
      }
    }
    const note = (route: string, reason: string, now: number) =>
      quality.note(input.owner, input.peer, route, reason, now)
    let latencyMs: number | null = null
    const windowBytes = Math.min(
      LEAD_CHANNEL_WINDOW_BYTES,
      input.direct?.stream?.receiveWindowBytes ?? LEAD_CHANNEL_WINDOW_BYTES,
    )
    const messageBytes = Math.min(
      LEAD_CHANNEL_MESSAGE_BYTES,
      input.direct?.stream?.maxMessageBytes ?? LEAD_CHANNEL_MESSAGE_BYTES,
    )
    const inbound = yield* Queue.unbounded<Uint8Array | null>()
    const closed = yield* Deferred.make<void, LeadChannelLost>()
    const firstSync = yield* Deferred.make<void, LeadChannelLost>()
    const lock = yield* Semaphore.make(1)
    const room = { waiter: yield* Deferred.make<void>() }
    const wakeWriters = Effect.gen(function* () {
      const waiting = room.waiter
      room.waiter = yield* Deferred.make<void>()
      yield* Deferred.succeed(waiting, undefined)
    })
    const trim = (upTo: number) => {
      while (true) {
        const first = state.buffer[0]
        if (first === undefined || first.offset + first.bytes.byteLength > upTo)
          return
        state.buffer.shift()
        first.release?.()
      }
    }
    const flush = lock.withPermits(1)(
      Effect.gen(function* () {
        const wire = state.wire
        if (wire === null || !state.synced) return
        for (const piece of state.buffer.slice()) {
          const until = piece.offset + piece.bytes.byteLength
          if (until <= state.wireSent) continue
          const from = Math.max(0, state.wireSent - piece.offset)
          retransmitted += Math.max(
            0,
            Math.min(until, highWater) - (piece.offset + from),
          )
          highWater = Math.max(highWater, until)
          yield* wire.send(dataOf(piece.bytes.subarray(from)))
          state.wireSent = until
          state.lastSent = yield* Clock.currentTimeMillis
        }
        if (
          state.sentEnd &&
          !state.endOnWire &&
          state.wireSent === state.sent
        ) {
          state.ackedOut = state.consumed
          yield* wire.send(counted(LEAD_CHANNEL_ACK, state.consumed))
          yield* wire.send(Uint8Array.of(LEAD_CHANNEL_END))
          state.endOnWire = true
          state.lastSent = yield* Clock.currentTimeMillis
        }
      }),
    )
    const settle = (cause: LeadChannelLost | null) =>
      Effect.gen(function* () {
        trim(Infinity)
        if (cause === null) yield* Deferred.succeed(closed, undefined)
        else yield* Deferred.fail(closed, cause)
        yield* Deferred.fail(
          firstSync,
          cause ?? lostUnknown("The channel ended before it was joined."),
        )
        yield* Queue.offer(inbound, null)
        yield* wakeWriters
      })
    const takeBefore = (wire: Wire, millis: number) =>
      Effect.raceFirst(
        wire.take.pipe(Effect.map(Option.some)),
        Deferred.await(wire.ended).pipe(Effect.as(Option.none<Uint8Array>())),
      ).pipe(
        Effect.timeoutOption(Duration.millis(millis)),
        Effect.map(Option.flatten),
      )
    const handle = (wire: Wire, message: Uint8Array) =>
      Effect.gen(function* () {
        state.lastHeard = yield* Clock.currentTimeMillis
        const kind = message[0]
        if (kind === LEAD_CHANNEL_DATA) {
          const payload = message.subarray(1)
          if (
            state.received - state.consumed + payload.byteLength >
            windowBytes + messageBytes
          ) {
            yield* wire.close(LEAD_CHANNEL_CLOSE.window)
            return
          }
          yield* Effect.sync(() => {
            state.received += payload.byteLength
            Queue.offerUnsafe(inbound, payload)
          })
          return
        }
        if (kind === LEAD_CHANNEL_ACK) {
          const upTo = countOf(message)
          if (upTo < 0 || upTo > state.sent) {
            yield* wire.close(LEAD_CHANNEL_CLOSE.protocol)
            return
          }
          if (upTo > state.acked) {
            state.acked = upTo
            trim(upTo)
            yield* wakeWriters
          }
          return
        }
        if (kind === LEAD_CHANNEL_END) {
          if (state.gotEnd) return
          state.gotEnd = true
          yield* Queue.offer(inbound, null)
          return
        }
        if (kind === LEAD_CHANNEL_PING) {
          if (message.length === 39) input.migration?.receive(message)
          if (input.direct?.stream?.probes && message.length === 10) {
            const stamp = countOf(message)
            if (message[9] === 0) {
              const reply = message.slice()
              reply[9] = 1
              yield* wire.send(reply)
            } else if (message[9] === 1 && ping === stamp) {
              const lag = Math.max(0, state.lastHeard - stamp)
              jitterMs =
                rttMs === null
                  ? 0
                  : Math.round((3 * jitterMs + Math.abs(lag - rttMs)) / 4)
              rttMs = rttMs === null ? lag : Math.round((3 * rttMs + lag) / 4)
              ping = null
              measurements++
              observe(wire, state.lastHeard)
            }
          }
          return
        }
        yield* wire.close(LEAD_CHANNEL_CLOSE.protocol)
      })
    const readLoop = (wire: Wire) =>
      Effect.forever(
        Effect.uninterruptibleMask((restore) =>
          restore(wire.take).pipe(
            Effect.flatMap((message) => handle(wire, message)),
          ),
        ),
      )
    const keepAlive = (wire: Wire) =>
      Effect.forever(
        Effect.gen(function* () {
          yield* Effect.sleep(
            Duration.millis(
              wire.directRoute || input.direct?.stream?.probes
                ? 1000
                : LEAD_CHANNEL_PING_EVERY_MILLIS,
            ),
          )
          const now = yield* Clock.currentTimeMillis
          if (
            now - state.lastHeard >
            (wire.directRoute && state.sent > state.acked
              ? 5000
              : LEAD_CHANNEL_SILENT_AFTER_MILLIS)
          ) {
            yield* wire.close(LEAD_CHANNEL_CLOSE.silent)
            return
          }
          if (state.consumed > state.ackedOut) {
            state.ackedOut = state.consumed
            yield* wire.send(counted(LEAD_CHANNEL_ACK, state.consumed))
          }
          observe(wire, now)
          if (
            input.direct?.stream?.probes &&
            (now - lastTraffic < 10000 || measurements < 3) &&
            (ping === null || now - ping >= 4000)
          ) {
            const probe = new Uint8Array(10)
            probe.set(counted(LEAD_CHANNEL_PING, now))
            ping = now
            state.lastSent = now
            yield* wire.send(probe)
          }
          if (
            now - state.lastSent >=
            (wire.directRoute ? 2000 : LEAD_CHANNEL_PING_EVERY_MILLIS)
          ) {
            state.lastSent = now
            yield* wire.send(Uint8Array.of(LEAD_CHANNEL_PING))
          }
        }),
      )
    const clock = yield* Clock.Clock
    let viaRelay = false
    const connectOnce = (first: Uint8Array) =>
      Effect.scoped(
        Effect.gen(function* () {
          let wire = yield* input.dial(first, viaRelay)
          if (!wire.directRoute) {
            const welcome = yield* takeBefore(
              wire,
              LEAD_CHANNEL_JOIN_WITHIN_MILLIS +
                LEAD_CHANNEL_HELLO_WITHIN_MILLIS,
            )
            if (Option.isNone(welcome))
              return {
                kind: "dropped",
                why: "the lead did not join the channel",
              } satisfies Outcome
            const opened = welcome.value
            if (
              opened[0] === LEAD_CHANNEL_REJECT &&
              opened[1] === LEAD_CHANNEL_REJECTS.unknown &&
              state.everSynced &&
              input.migration &&
              first[0] === LEAD_CHANNEL_RESUME
            ) {
              state.token = null
              viaRelay = false
              yield* input.migration.restore
              return {
                kind: "dropped",
                why: "The current lead no longer has this relay.",
              } satisfies Outcome
            }
            if (opened[0] === LEAD_CHANNEL_REJECT)
              return {
                kind: "gone",
                why: `the lead refused the channel (${REJECTED.get(opened[1] ?? 0) ?? "failed"})`,
              } satisfies Outcome
            if (
              opened[0] !== LEAD_CHANNEL_WELCOME ||
              opened.byteLength < 2 + LEAD_CHANNEL_TOKEN_BYTES + 4
            )
              return {
                kind: "gone",
                why: "the lead answered with something that is not a welcome",
              } satisfies Outcome
            if (opened[1] !== LEAD_CHANNEL_STREAM_VERSION)
              return {
                kind: "gone",
                why: `the lead speaks channel stream version ${opened[1] ?? 0} and this computer ${LEAD_CHANNEL_STREAM_VERSION}`,
              } satisfies Outcome
            state.token = Base64Url.encode(
              opened.subarray(2, 2 + LEAD_CHANNEL_TOKEN_BYTES),
            )
            state.resumeWithin = Math.min(
              new DataView(
                opened.buffer,
                opened.byteOffset,
                opened.byteLength,
              ).getUint32(2 + LEAD_CHANNEL_TOKEN_BYTES, true),
              LEAD_CHANNEL_RESUME_WITHIN_MILLIS,
            )
          }
          let previous: Wire | undefined
          for (;;) {
            const now = yield* Clock.currentTimeMillis
            state.lastHeard = now
            state.lastSent = now
            yield* wire.send(counted(LEAD_CHANNEL_SYNC, state.received))
            const theirs = yield* takeBefore(
              wire,
              wire.directRoute ? 2000 : SYNC_WITHIN_MILLIS,
            )
            if (Option.isNone(theirs) || theirs.value[0] !== LEAD_CHANNEL_SYNC)
              return {
                kind:
                  wire.directRoute && (state.everSynced || !input.direct?.only)
                    ? "relay"
                    : "dropped",
                why: "the other computer did not say how far it had read",
              } satisfies Outcome
            const upTo = countOf(theirs.value)
            if (upTo < Math.max(state.acked, peerReceived) || upTo > state.sent)
              return {
                kind: "gone",
                why: `the other computer said it had read ${upTo} bytes of ${state.sent}`,
              } satisfies Outcome
            if (previous) {
              yield* previous.close(LEAD_CHANNEL_CLOSE.ended)
              previous = undefined
            }
            latencyMs = Math.max(0, (yield* Clock.currentTimeMillis) - now)
            samplingAt = now
            receivedAt = state.received
            acknowledgedAt = upTo
            ping = null
            rttMs = null
            goodputBps = null
            jitterMs = 0
            measurements = 0
            consecutiveStalls = 0
            lastTraffic = now
            note(
              wire.directRoute ?? "lead",
              state.everSynced
                ? "Channel resumed"
                : wire.directRoute
                  ? "Direct channel opened"
                  : input.direct
                    ? "Direct route unavailable, using the lead"
                    : "Connected through the lead",
              now,
            )
            if (state.everSynced) {
              resumes++
              yield* Effect.logInfo("A channel resumed.", {
                channel: input.channel,
                peer: input.peer,
                from: upTo,
                sent: state.sent,
                received: state.received,
              })
            }
            peerReceived = upTo
            if (input.direct?.stream?.probes) {
              state.ackedOut = state.consumed
              yield* wire.send(counted(LEAD_CHANNEL_ACK, state.ackedOut))
            } else {
              state.acked = upTo
              state.ackedOut = state.consumed
              trim(upTo)
              yield* wakeWriters
            }
            yield* lock.withPermits(1)(
              Effect.sync(() => {
                state.wire = wire
                state.wireSent = upTo
                state.endOnWire = false
                state.synced = true
                state.everSynced = true
              }),
            )
            const leg = wire
            const outcome = yield* Effect.gen(function* () {
              yield* flush
              yield* Deferred.succeed(firstSync, undefined)
              const transport = Effect.raceFirst(
                Effect.all([readLoop(wire), keepAlive(wire)], {
                  concurrency: "unbounded",
                  discard: true,
                }).pipe(Effect.as(LEAD_CHANNEL_CLOSE.protocol)),
                Deferred.await(wire.ended),
              )
              const moving = input.migration
              const why = moving
                ? yield* Effect.raceFirst(
                    transport,
                    moving.run(leg, () => ({
                      recent:
                        clock.currentTimeMillisUnsafe() - lastTraffic < 3500 &&
                        (input.direct?.use === "port" ||
                          state.received + state.sent > 262144),
                      finished: state.sentEnd || state.gotEnd,
                      samples: measurements,
                      traffic: incomingBulk ? "bulk" : traffic,
                      stalled:
                        consecutiveStalls >= 2 && state.sent > state.acked,
                    })),
                  )
                : yield* transport
              if ("wire" in why) return { kind: "move" as const, move: why }
              for (const message of yield* wire.rest)
                yield* handle(wire, message)
              if (why.code === LEAD_CHANNEL_CLOSE.ended.code)
                return {
                  kind: "ended",
                  why: why.reason,
                } satisfies Outcome
              if (
                why.code === LEAD_CHANNEL_CLOSE.stopping.code &&
                moving &&
                !wire.directRoute
              ) {
                state.token = null
                viaRelay = false
                yield* moving.restore
                return {
                  kind: "synced_then_dropped",
                  why: "Looking for the peer after a lead change.",
                } satisfies Outcome
              }
              if (why.code === LEAD_CHANNEL_CLOSE.stopping.code)
                return {
                  kind: "gone",
                  why: "the lead stopped, so the channel through it ended",
                } satisfies Outcome
              if (why.code === LEAD_CHANNEL_CLOSE.gone.code)
                return {
                  kind: "gone",
                  why: why.reason === "" ? "the channel ended" : why.reason,
                } satisfies Outcome
              return {
                kind: "synced_then_dropped",
                why:
                  why.reason === ""
                    ? `the link dropped (${why.code})`
                    : why.reason,
              } satisfies Outcome
            }).pipe(
              Effect.ensuring(
                lock.withPermits(1)(
                  Effect.sync(() => {
                    if (state.wire === wire) {
                      state.synced = false
                      state.wire = null
                    }
                  }),
                ),
              ),
            )
            if (outcome.kind !== "move") return outcome
            previous = wire
            wire = outcome.move.wire
            const candidate = wire
            yield* Effect.addFinalizer(() =>
              candidate.close(LEAD_CHANNEL_CLOSE.resume),
            )
            state.token = null
            viaRelay = false
            if (input.migration) yield* input.migration.commit(outcome.move)
          }
        }),
      ).pipe(
        Effect.catch((failure) =>
          Effect.succeed({
            kind: failure.terminal ? "gone" : "dropped",
            why: failure.message,
          } satisfies Outcome),
        ),
      )
    const manager = Effect.gen(function* () {
      let first = opening(LEAD_CHANNEL_HELLO, input.ticket)
      let droppedAt: number | null = null
      let tries = 0
      while (true) {
        const outcome = yield* connectOnce(first)
        if (outcome.kind === "relay") {
          viaRelay = true
          continue
        }
        if (outcome.kind !== "dropped" || tries === 0)
          yield* Effect.logInfo(
            outcome.kind === "synced_then_dropped"
              ? "A channel dropped and this computer is resuming it."
              : outcome.kind === "dropped"
                ? "A channel is still reconnecting."
                : "A channel ended here.",
            {
              channel: input.channel,
              peer: input.peer,
              outcome: outcome.kind,
              why: outcome.why,
              sent: state.sent,
              received: state.received,
            },
          )
        if (outcome.kind === "ended")
          return yield* settle(
            state.gotEnd
              ? null
              : lostUnknown(
                  `the other computer ended the channel: ${outcome.why}`,
                ),
          )
        if (outcome.kind === "gone")
          return yield* settle(
            state.everSynced ? lostUnknown(outcome.why) : lostNo(outcome.why),
          )
        if (state.token === null && input.direct && state.everSynced) {
          const now = yield* Clock.currentTimeMillis
          droppedAt ??= now
          if (outcome.kind === "synced_then_dropped") {
            droppedAt = now
            tries = 0
          } else if (droppedAt !== null && now - droppedAt > state.resumeWithin)
            return yield* settle(lostUnknown(outcome.why))
          else
            yield* Effect.sleep(
              Duration.millis(Math.min(1000, 100 * 2 ** tries++)),
            )
          continue
        }
        if (state.token === null) return yield* settle(lostNo(outcome.why))
        if (!state.everSynced)
          return yield* settle(
            lostUnknown(`the channel was not joined: ${outcome.why}`),
          )
        const now = yield* Clock.currentTimeMillis
        if (outcome.kind === "synced_then_dropped") {
          droppedAt = now
          tries = 0
        }
        droppedAt ??= now
        if (now - droppedAt > state.resumeWithin)
          return yield* settle(
            lostUnknown(
              `the channel was not resumed within ${state.resumeWithin / 1000} s: ${outcome.why}`,
            ),
          )
        yield* Effect.sleep(Duration.millis(Math.min(2_000, 100 * 2 ** tries)))
        tries += 1
        first = opening(LEAD_CHANNEL_RESUME, state.token)
      }
    })
    const ackStalled = Effect.gen(function* () {
      let seen = state.acked
      let progressedAt = yield* Clock.currentTimeMillis
      for (;;) {
        yield* Effect.sleep(Duration.millis(DRAIN_POLL_MILLIS))
        const now = yield* Clock.currentTimeMillis
        if (state.acked !== seen) {
          seen = state.acked
          progressedAt = now
        }
        if (now - progressedAt > state.resumeWithin) return
      }
    })
    const write = (bytes: Uint8Array, lane?: Traffic) =>
      Effect.gen(function* () {
        for (let at = 0; at < bytes.byteLength; at += messageBytes) {
          const piece = bytes.subarray(at, at + messageBytes)
          while (state.sent - state.acked + piece.byteLength > windowBytes) {
            if (yield* Deferred.isDone(closed)) break
            yield* Effect.raceFirst(
              Deferred.await(room.waiter),
              Deferred.await(closed).pipe(Effect.ignore),
            )
          }
          if (yield* Deferred.isDone(closed)) {
            yield* Deferred.await(closed)
            yield* lostUnknown("The channel has ended.")
          }
          traffic =
            lane ??
            trafficOf(
              input.offer,
              bytes.byteLength,
              input.offer === "content" && !input.direct,
            )
          const reserved = yield* input.egress.reserve(
            peerKey,
            traffic,
            piece.byteLength,
            closed,
          )
          if (yield* Deferred.isDone(closed)) {
            reserved.release()
            yield* lostUnknown(
              "The channel closed while waiting for bandwidth.",
            )
          }
          queueMs = Math.round((queueMs * 3 + reserved.ms) / 4)
          state.buffer.push({
            offset: state.sent,
            bytes: piece,
            release: reserved.release,
          })
          state.sent += piece.byteLength
          yield* flush
        }
      })
    const writeLast = (bytes: Uint8Array) =>
      Effect.gen(function* () {
        if (yield* Deferred.isDone(closed)) return
        state.buffer.push({ offset: state.sent, bytes })
        state.sent += bytes.byteLength
        yield* flush
      })
    const read = Effect.gen(function* () {
      const taken = yield* Queue.take(inbound)
      if (taken === null) {
        yield* Queue.offer(inbound, null)
        if (state.gotEnd) return null
        yield* Deferred.await(closed)
        return null
      }
      state.consumed += taken.byteLength
      const wire = state.wire
      const now = yield* Clock.currentTimeMillis
      if (
        wire !== null &&
        state.synced &&
        (state.consumed - state.ackedOut >= windowBytes / 8 ||
          now - state.ackedOutAt >= ACK_WITHIN_MILLIS)
      ) {
        state.ackedOut = state.consumed
        state.ackedOutAt = now
        yield* wire.send(counted(LEAD_CHANNEL_ACK, state.consumed))
      }
      return taken
    })
    const end = Effect.gen(function* () {
      state.sentEnd = true
      yield* flush
    })
    const held = () => state.gotEnd && state.acked === state.sent
    const running = yield* Effect.forkIn(manager, input.background)
    const heardEnd = Effect.sync(() => {
      state.gotEnd = true
    })
    const drain = (aborting: boolean) =>
      Effect.gen(function* () {
        while (aborting ? state.acked < state.sent : !held()) {
          const dropped = yield* Queue.clear(inbound)
          const bytes = dropped.reduce(
            (sum, piece) => sum + (piece === null ? 0 : piece.byteLength),
            0,
          )
          const wire = state.wire
          if (bytes > 0) {
            state.consumed += bytes
            if (wire !== null && state.synced) {
              state.ackedOut = state.consumed
              yield* wire.send(counted(LEAD_CHANNEL_ACK, state.consumed))
            }
          }
          yield* Effect.sleep(Duration.millis(DRAIN_POLL_MILLIS))
        }
      }).pipe(
        Effect.raceFirst(
          aborting ? Effect.sleep(ABORT_DELIVERED_WITHIN) : ackStalled,
        ),
      )
    const finish = (aborting: boolean) =>
      Effect.gen(function* () {
        if (!(yield* Deferred.isDone(closed)) && state.everSynced) {
          const writeClosing = Effect.gen(function* () {
            if (yield* Deferred.isDone(closed)) return false
            const lastWords = aborting
              ? input.lastWords.abort
              : input.lastWords.end
            if (lastWords !== null) {
              const last = yield* lastWords.pipe(
                Effect.orElseSucceed(() => null),
              )
              if (last !== null) yield* writeLast(last)
            }
            state.sentEnd = true
            yield* flush
            return true
          })
          const sendingLock = input.lastWords.sending
          const wroteClosing =
            sendingLock === null
              ? yield* writeClosing
              : yield* Effect.raceFirst(
                  sendingLock.withPermits(1)(writeClosing),
                  Effect.raceFirst(
                    aborting
                      ? Effect.sleep(ABORT_DELIVERED_WITHIN)
                      : ackStalled,
                    Deferred.await(closed).pipe(Effect.ignore),
                  ).pipe(Effect.as(false)),
                )
          if (wroteClosing)
            yield* drain(aborting).pipe(
              Effect.raceFirst(Deferred.await(closed).pipe(Effect.ignore)),
            )
        }
        const wire = state.wire
        if (wire !== null) yield* wire.close(LEAD_CHANNEL_CLOSE.ended)
        if (!(yield* Deferred.isDone(closed)))
          yield* settle(
            held()
              ? null
              : lostUnknown(
                  aborting
                    ? "This computer stopped the channel before it finished."
                    : "This computer closed the channel before the other computer held everything it sent.",
                ),
          )
        yield* Fiber.interrupt(running)
      })
    const cut = (why: string) =>
      Effect.gen(function* () {
        if (yield* Deferred.isDone(closed)) return
        yield* settle(lostUnknown(why))
        const wire = state.wire
        if (wire !== null) yield* wire.close(LEAD_CHANNEL_CLOSE.ended)
        yield* Fiber.interrupt(running)
      })
    yield* Effect.addFinalizer((exit) =>
      Effect.asVoid(
        Effect.forkIn(
          Effect.suspend(() =>
            finish(Exit.isFailure(exit) || input.lastWords.aborted),
          ),
          input.background,
        ),
      ),
    )
    yield* Deferred.await(firstSync)
    const joined = () =>
      state.synced &&
      state.wire !== null &&
      !Deferred.isDoneUnsafe(state.wire.ended) &&
      (state.wire.open?.() ?? true) &&
      !Deferred.isDoneUnsafe(closed)
    return {
      write,
      writeLast,
      read,
      end,
      heardEnd,
      closed,
      cut,
      unacked: () => state.sent - state.acked,
      progress: () => ({
        acked: state.acked,
        unacked: state.sent - state.acked,
      }),
      joined,
      acknowledged: () => state.acked,
      snapshot: (offer: LeadChannelOffer): ChannelSnapshot => ({
        peer: input.peer,
        offer,
        transport: !joined()
          ? "reconnecting"
          : state.wire?.directRoute
            ? "direct"
            : "relay",
        route: !joined() ? "unknown" : (state.wire?.directRoute ?? "lead"),
        sent: state.sent,
        received: state.received,
        resumes,
        latencyMs,
        channel: input.channel,
        generation: Math.max(input.migration?.generation() ?? 0, resumes),
        candidate: input.migration?.candidate(),
        traffic,
        rttMs: rttMs ?? undefined,
        jitterMs: rttMs === null ? undefined : jitterMs,
        queueMs,
        acknowledged: state.acked,
        queuedBytes: state.sent - state.acked,
        goodputBps: goodputBps ?? undefined,
        retransmitted,
        stalls,
      }),
    }
  })

const frameOf = (payload: Uint8Array) => {
  const frame = new Uint8Array(payload.byteLength + 4)
  new DataView(frame.buffer).setUint32(0, payload.byteLength, false)
  frame.set(payload, 4)
  return frame
}

type FrameLimit = { most: number }

const framesOf = (
  stream: {
    readonly read: Effect.Effect<Uint8Array | null, LeadChannelLost>
  },
  limit: FrameLimit,
) => {
  const parts: Array<Uint8Array> = []
  const held = { bytes: 0 }
  const take = (count: number) => {
    const first = parts[0]
    if (first !== undefined && first.byteLength >= count) {
      const taken = first.subarray(0, count)
      if (first.byteLength === count) parts.shift()
      else parts[0] = first.subarray(count)
      held.bytes -= count
      return taken
    }
    const taken = new Uint8Array(count)
    let at = 0
    while (at < count) {
      const next = parts[0]
      if (next === undefined) break
      const used = Math.min(next.byteLength, count - at)
      taken.set(next.subarray(0, used), at)
      at += used
      if (used === next.byteLength) parts.shift()
      else parts[0] = next.subarray(used)
    }
    held.bytes -= count
    return taken
  }
  const fill = (count: number): Effect.Effect<boolean, LeadChannelLost> =>
    Effect.gen(function* () {
      while (held.bytes < count) {
        const more = yield* stream.read
        if (more === null) return false
        parts.push(more)
        held.bytes += more.byteLength
      }
      return true
    })
  const peekSize = () => {
    const first = parts[0]
    if (first !== undefined && first.byteLength >= 4)
      return new DataView(
        first.buffer,
        first.byteOffset,
        first.byteLength,
      ).getUint32(0, false)
    const sized = new Uint8Array(4)
    let at = 0
    for (const part of parts) {
      const used = Math.min(part.byteLength, 4 - at)
      sized.set(part.subarray(0, used), at)
      at += used
      if (at === 4) break
    }
    return new DataView(sized.buffer).getUint32(0, false)
  }
  return Effect.gen(function* () {
    if (!(yield* fill(4))) return null
    const size = peekSize()
    if (size > limit.most)
      return yield* lostUnknown(
        `A message on the channel says it is ${size} bytes, more than the ${limit.most} a message may be here.`,
      )
    if (!(yield* fill(4 + size)))
      return yield* lostUnknown("The channel ended inside a message.")
    take(4)
    return take(size)
  })
}

const helloText = (hello: Omit<LeadChannelPeerHello, "signature">) =>
  leadSignedText(
    LEAD_CHANNEL_HELLO_DOMAIN,
    leadDigest(
      canonicalJson({
        channel: hello.channel,
        computer: hello.computer,
        peer: hello.peer,
        owner: hello.owner,
        protocol: hello.protocol,
        offer: hello.offer,
        opener: hello.opener,
        suite: hello.suite,
        ephemeral: hello.ephemeral,
        nonce: hello.nonce,
        at: hello.at,
      }),
    ),
  )

const nonceOf = (counter: number) => {
  const nonce = new Uint8Array(12)
  new DataView(nonce.buffer).setBigUint64(4, BigInt(counter), false)
  return nonce
}

const freshKey = Effect.try({
  try: () => {
    const pair = generateKeyPairSync("x25519")
    return {
      privateKey: pair.privateKey,
      publicRaw: pair.publicKey.export({ format: "jwk" }).x,
    }
  },
  catch: () => lostNo("This computer could not make a key for a channel."),
}).pipe(
  Effect.flatMap(({ privateKey, publicRaw }) =>
    publicRaw === undefined
      ? Effect.fail(lostNo("This computer could not make a key for a channel."))
      : Effect.succeed({ privateKey, publicRaw }),
  ),
)

const SEALED_FRAME = 0
const SEALED_END = 1
const SEALED_ABORT = 2

type Opened = {
  readonly kind: number
  readonly body: Uint8Array
}

const freshNonce = Effect.sync(() =>
  Base64Url.encode(crypto.getRandomValues(new Uint8Array(16))),
)

const sealingOf = (input: {
  readonly channel: string
  readonly offer: string
  readonly opener: string
  readonly computer: string
  readonly peer: string
  readonly ours: { readonly key: string; readonly nonce: string }
  readonly theirs: { readonly key: string; readonly nonce: string }
  readonly privateKey: KeyObject
}) =>
  Effect.try({
    try: () => {
      const secret = diffieHellman({
        privateKey: input.privateKey,
        publicKey: createPublicKey({
          key: { kty: "OKP", crv: "X25519", x: input.theirs.key },
          format: "jwk",
        }),
      })
      const lowFirst = input.computer < input.peer
      const low = lowFirst ? input.ours : input.theirs
      const high = lowFirst ? input.theirs : input.ours
      const info = [
        LEAD_CHANNEL_SUITE,
        input.channel,
        input.offer,
        input.opener,
        lowFirst ? input.computer : input.peer,
        lowFirst ? input.peer : input.computer,
        low.key,
        high.key,
        low.nonce,
        high.nonce,
      ].join("|")
      const salt = createHash("sha256").update(input.channel).digest()
      const keys = new Uint8Array(hkdfSync("sha256", secret, salt, info, 64))
      const lowToHigh = keys.subarray(0, 32)
      const highToLow = keys.subarray(32, 64)
      return {
        resumeKey: Buffer.from(
          hkdfSync(
            "sha256",
            secret,
            salt,
            "outer-direct-resume-v1|" + info,
            32,
          ),
        ).toString("base64url"),
        sending: lowFirst ? lowToHigh : highToLow,
        opening: lowFirst ? highToLow : lowToHigh,
      }
    },
    catch: () =>
      lostNo(
        `This computer and ${input.peer} could not agree a channel's keys.`,
      ),
  }).pipe(
    Effect.map((keys) => {
      const counted = { sealed: 0, opened: 0 }
      const sealFrame = (kind: number, plain: Uint8Array) =>
        Effect.try({
          try: () => {
            const cipher = createCipheriv(
              "aes-256-gcm",
              keys.sending,
              nonceOf(counted.sealed),
            )
            const head = cipher.update(Uint8Array.of(kind))
            const body = cipher.update(plain)
            const last = cipher.final()
            const tag = cipher.getAuthTag()
            counted.sealed += 1
            const size =
              head.byteLength +
              body.byteLength +
              last.byteLength +
              tag.byteLength
            const frame = new Uint8Array(size + 4)
            new DataView(frame.buffer).setUint32(0, size, false)
            frame.set(head, 4)
            frame.set(body, 4 + head.byteLength)
            frame.set(last, 4 + head.byteLength + body.byteLength)
            frame.set(tag, size + 4 - tag.byteLength)
            return frame
          },
          catch: () =>
            lostUnknown(`A message to ${input.peer} could not be sealed.`),
        })
      const unopened = lostUnknown(
        `A message from ${input.peer} on the channel did not open with its key.`,
      )
      const openFrame = (sealed: Uint8Array) =>
        sealed.byteLength <= LEAD_CHANNEL_SEAL_TAG_BYTES
          ? Effect.fail(unopened)
          : Effect.try({
              try: (): Opened => {
                const end = sealed.byteLength - LEAD_CHANNEL_SEAL_TAG_BYTES
                const decipher = createDecipheriv(
                  "aes-256-gcm",
                  keys.opening,
                  nonceOf(counted.opened),
                )
                decipher.setAuthTag(sealed.subarray(end))
                const body = decipher.update(sealed.subarray(0, end))
                const last = decipher.final()
                counted.opened += 1
                const whole =
                  last.byteLength === 0
                    ? new Uint8Array(
                        body.buffer,
                        body.byteOffset,
                        body.byteLength,
                      )
                    : Buffer.concat([body, last])
                return { kind: whole[0] ?? -1, body: whole.subarray(1) }
              },
              catch: () => unopened,
            })
      return { sealFrame, openFrame, resumeKey: keys.resumeKey }
    }),
  )

const makeLeadChannelEndpoint = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const clients = yield* LeadClients
  const connections = yield* LeadConnections
  const pairings = yield* OuterComputerPairingRepository
  const members = yield* LeadMembers
  const verifier = yield* FleetEd25519Verifier
  const crypto = yield* FleetRosterCrypto
  const keys = yield* ComputerKeyService
  const identity = yield* LocalComputerIdentity
  const channels = yield* LeadChannels
  const dialing = { peerDial: yield* PeerDial, keys }
  const adaptive = yield* Config.Boolean("OUTER_ADAPTIVE_ROUTING").pipe(
    Config.withDefault(true),
    Effect.orElseSucceed(() => false),
  )
  const quality = makeChannelQuality(adaptive)
  const egress = yield* makeEgress
  const clock = yield* Clock.Clock
  const network = yield* directNetwork(dialDirect, quality)
  const offline = yield* makeOfflineAccess
  const active = new Map<
    string,
    LeadChannel & { readonly cut: (why: string) => Effect.Effect<void> }
  >()
  const reservations = new Map<
    string,
    { peer: string; use: LeadOpen["use"]; owner: string; outgoing: boolean }
  >()
  const fallbacks = new Map<
    string,
    (
      from: string,
      owner: LeadOwner,
      offer: LeadChannelOffer,
      signal: number | "reverse",
    ) => Effect.Effect<void>
  >()
  const moved = yield* PubSub.subscribe(yield* leadFeedMoved(database))
  const changes = yield* PubSub.subscribe(yield* recordsChangedHubOf(database))
  const revalidate = Effect.gen(function* () {
    const seen = new Set<string>()
    for (const channel of active.values()) {
      if (channel.offline && !(yield* channel.offline.valid)) {
        yield* channel.cut("Offline permission expired or changed.")
        continue
      }
      const owner = leadOwnerId(channel.owner)
      const id = owner + "|" + channel.peer
      if (seen.has(id)) continue
      seen.add(id)
      if (!(yield* channel.stillMember)) {
        for (const other of active.values())
          if (leadOwnerId(other.owner) === owner && other.peer === channel.peer)
            yield* other.cut("Membership of this channel changed.")
      }
    }
  })
  const scope = yield* Effect.scope
  const handlers = new Map<LeadChannelOffer, Handler>()
  const self = identity.current().pipe(
    Effect.map((current) => current.computerId),
    Effect.orDie,
  )
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.raceFirst(
        Effect.raceFirst(PubSub.take(moved), Effect.sleep(Duration.seconds(2))),
        PubSub.take(changes).pipe(
          Effect.repeat({
            until: (batch) =>
              batch.some((entry) => entry.scope === "computers"),
          }),
        ),
      ).pipe(Effect.andThen(revalidate)),
    ),
  )
  const live = new Set<ThroughLead>()
  const leadOf = (owner: LeadOwner) =>
    Effect.map(connections.linkedTo(owner), (lead) => lead ?? null)
  const lostThrough = (entry: ThroughLead, why: string) =>
    Effect.gen(function* () {
      live.delete(entry)
      yield* Effect.logInfo(
        "This computer lost its link to its lead, so a channel it held through that lead ends.",
        { channel: entry.channel, peer: entry.peer, lead: entry.lead, why },
      )
      yield* entry.cut(
        `this computer lost its link to its lead ${entry.lead} (${why}), so its channel to ${entry.peer} through that lead ended`,
      )
    })
  const throughLead = (entry: ThroughLead) =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => live.add(entry)),
        () => Effect.sync(() => live.delete(entry)),
      )
      if ((yield* leadOf(entry.owner)) !== entry.lead)
        return yield* lostThrough(entry, "it no longer follows that lead")
      if ((yield* connections.losses(entry.owner, entry.lead)) !== entry.losses)
        return yield* lostThrough(
          entry,
          "the link ended while the channel opened",
        )
      return yield* Effect.void
    })
  const endThrough = (lost: LeadLinkLost) =>
    Effect.gen(function* () {
      const owner = leadOwnerId(lost.owner)
      for (const entry of Array.from(live))
        if (entry.lead === lost.lead && leadOwnerId(entry.owner) === owner)
          yield* lostThrough(entry, lost.why)
    })
  const linkLost = yield* connections.linkLost
  yield* Effect.forkIn(
    Effect.forever(PubSub.take(linkLost).pipe(Effect.flatMap(endThrough))),
    scope,
  )
  const signed = (hello: Omit<LeadChannelPeerHello, "signature">) =>
    Effect.gen(function* () {
      const current = yield* keys.current()
      const pair = yield* keys.signingKeyPair()
      const signature = yield* crypto.signEd25519({
        payload: new TextEncoder().encode(helloText(hello)),
        privateKeyPkcs8Base64Url: pair.privateKeyPkcs8Base64Url,
      })
      return {
        ...hello,
        signature: { keyId: current.computerKey.keyId, signature },
      } satisfies LeadChannelPeerHello
    }).pipe(
      Effect.mapError(() =>
        lostNo("This computer could not sign its side of a channel."),
      ),
    )
  const meet = (input: {
    readonly firstWire?: Wire
    readonly addresses?: SignedComputerAddresses
    readonly offlineToken?: string
    readonly offline?: OfflineScope
    readonly channel: string
    readonly owner: LeadOwner
    readonly peer: string
    readonly offer: LeadChannelOffer
    readonly opener: string
    readonly dial: Dial
    readonly direct: LeadDirect | undefined
    readonly ticket: string
  }) =>
    Effect.gen(function* () {
      const lastWords: LastWords = {
        end: null,
        abort: null,
        sending: null,
        aborted: false,
      }
      const computer = yield* self
      const plan = input.direct
      const originalKey = yield* members.keyOf({
        owner: input.owner,
        computer: input.peer,
      })
      if (Option.isNone(originalKey) || active.has(input.channel))
        return yield* lostNo(
          "The channel has no active member or is already in use.",
        )
      let authenticated: ((key: string) => void) | undefined
      let migration: ChannelMigration | undefined
      let dial = input.dial
      if (plan) {
        const owner = leadOwnerId(input.owner)
        const limit =
          plan.use === "calls"
            ? LEAD_CHANNELS_PER_COMPUTER
            : LEAD_PORT_CHANNELS_PER_COMPUTER
        const used = [...reservations.values()].filter(
          (x) => x.owner === owner && x.use === plan.use,
        )
        if (
          used.length >= limit ||
          (plan.use === "port" &&
            used.filter(
              (x) =>
                x.peer === input.peer &&
                x.outgoing === (computer === input.opener),
            ).length >= LEAD_PORT_CHANNELS_EACH_WAY) ||
          reservations.has(input.channel)
        )
          return yield* lostNo("Too many direct channels.")
        reservations.set(input.channel, {
          peer: input.peer,
          outgoing: computer === input.opener,
          use: plan.use,
          owner,
        })
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            reservations.delete(input.channel)
            fallbacks.delete(input.channel)
          }),
        )
        const reverse = yield* Deferred.make<void>()
        const direct = network.direct({ ...input, plan, computer, reverse })
        authenticated = direct.authenticated
        let relayDial: Dial | undefined
        let forced = false
        let current: Wire | undefined
        let requested = yield* Deferred.make<void>()
        let generation = 1
        const provider = computer === input.opener ? input.peer : computer
        const relayOffer = () =>
          clients
            .of(input.owner)
            .open({
              address: { computer: provider, offer: input.offer },
              use: plan.use,
              relay: {
                channel: input.channel,
                opener: input.opener,
                generation,
              },
            })
            .pipe(Effect.mapError((cause) => lostNo(cause.message)))
        if (!input.offline && plan.stream?.migration && plan.stream.probes) {
          migration = channelMigration({
            owner: input.owner,
            peer: input.peer,
            network,
            quality,
            opener: computer === input.opener,
            dialer: computer === plan.dialer,
            allowed: Effect.gen(function* () {
              const channel = active.get(input.channel)
              return channel !== undefined && (yield* channel.stillMember)
            }),
            relay: (wire) =>
              Effect.gen(function* () {
                if (plan.only || current !== wire || forced || relayDial)
                  return false
                const link = yield* connections.linkOf(input.owner)
                if (Option.isNone(link) || link.value.welcome.protocol < 7)
                  return false
                const response = yield* relayOffer().pipe(Effect.option)
                if (
                  Option.isNone(response) ||
                  response.value.outcome !== "opened" ||
                  response.value.channel !== input.channel ||
                  response.value.direct ||
                  current !== wire
                )
                  return false
                forced = true
                yield* Deferred.succeed(requested, undefined)
                yield* wire.close(LEAD_CHANNEL_CLOSE.resume)
                return true
              }),
            restore: Effect.gen(function* () {
              current = undefined
              relayDial = undefined
              forced = false
              requested = yield* Deferred.make<void>()
              generation++
            }),
            moved: (wire, sequence, key) =>
              Effect.gen(function* () {
                current = wire
                generation = Math.max(generation + 1, sequence + 1)
                forced = false
                relayDial = undefined
                requested = yield* Deferred.make<void>()
                direct.promoted(key, sequence)
              }),
          })
        }
        fallbacks.set(input.channel, (from, forOwner, offer, signal) =>
          Effect.gen(function* () {
            if (
              from !== input.peer ||
              leadOwnerId(forOwner) !== owner ||
              offer !== input.offer ||
              relayDial
            )
              return
            if (signal === "reverse") {
              if (plan.reverse && plan.dialer === from && !current)
                yield* Deferred.succeed(reverse, undefined)
              return
            }
            if (signal !== generation) return
            forced = true
            yield* Deferred.succeed(requested, undefined)
            if (current) yield* current.close(LEAD_CHANNEL_CLOSE.resume)
          }),
        )
        dial = (first, viaRelay) =>
          Effect.gen(function* () {
            const valid = yield* members.keyOf({
              owner: input.owner,
              computer: input.peer,
            })
            if (
              Option.isNone(valid) ||
              valid.value.keyId !== originalKey.value.keyId ||
              valid.value.publicKeyMultibase !==
                originalKey.value.publicKeyMultibase ||
              (yield* members.removed({
                owner: input.owner,
                computer: input.peer,
              })) ||
              (yield* members.removed({ owner: input.owner, computer }))
            )
              return yield* new LeadChannelLost({
                message: "This channel's membership changed.",
                reached: "unknown",
                terminal: true,
              })
            if (input.offline) {
              if (!(yield* input.offline.valid))
                return yield* new LeadChannelLost({
                  message: "Offline permission expired or changed.",
                  reached: "no",
                  terminal: true,
                })
              const wire = yield* direct.open
              if (!wire)
                return yield* lostNo(
                  "No reachable address for this authorized computer.",
                )
              current = wire
              return wire
            }
            if (relayDial && first[0] === LEAD_CHANNEL_RESUME)
              return yield* relayDial(first)
            if (viaRelay) forced = true
            if (!forced) {
              const wire = yield* Effect.raceFirst(
                direct.open,
                Deferred.await(requested).pipe(Effect.as(undefined)),
              )
              if (wire && !forced) {
                current = wire
                return wire
              }
              forced = true
            }
            if (plan.only && !current)
              return yield* lostNo("No better direct route is available.")
            const leading = yield* connections.leads(input.owner)
            const link = yield* connections.linkOf(input.owner)
            if (!leading && Option.isNone(link))
              return yield* lostNo("Waiting for the lead to reconnect.")
            if (
              !leading &&
              Option.isSome(link) &&
              link.value.welcome.protocol < 6
            )
              return yield* new LeadChannelLost({
                message: "Resuming this channel needs a protocol 6 lead.",
                reached: "unknown",
                terminal: true,
              })
            const answer = yield* relayOffer()
            if (
              answer.outcome !== "opened" ||
              answer.channel !== input.channel ||
              answer.direct
            )
              return yield* lostNo("The lead could not resume the channel.")
            relayDial = leading
              ? localDial(channels, computer)
              : remoteDial(dialing, yield* leadPair(input.owner))
            const wire = yield* relayDial(
              opening(LEAD_CHANNEL_HELLO, answer.ticket),
            )
            current = wire
            return wire
          })
      }
      const stream = yield* runStream({
        owner: input.owner,
        offer: input.offer,
        quality,
        egress,
        revision: network.revision,
        migration,
        direct: plan,
        dial,
        ticket: input.ticket,
        channel: input.channel,
        peer: input.peer,
        background: scope,
        lastWords,
      })
      const limit: FrameLimit = { most: PEER_HELLO_BYTES_MOST }
      const receive = framesOf(stream, limit)
      const fresh = yield* freshKey
      const nonce = yield* freshNonce
      const ours = yield* signed({
        channel: input.channel,
        computer,
        peer: input.peer,
        owner: input.owner,
        protocol: {
          oldest: PEER_PROTOCOL_OLDEST,
          newest: PEER_PROTOCOL_VERSION,
        },
        offer: input.offer,
        opener: input.opener,
        suite: LEAD_CHANNEL_SUITE,
        ephemeral: fresh.publicRaw,
        nonce,
        at: yield* Clock.currentTimeMillis,
      })
      yield* stream.write(
        frameOf(new TextEncoder().encode(JSON.stringify(ours))),
      )
      const theirs = yield* receive.pipe(
        Effect.timeoutOption(Duration.millis(PEER_HELLO_WITHIN_MILLIS)),
      )
      const heardAt = yield* Clock.currentTimeMillis
      if (Option.isNone(theirs))
        return yield* lostUnknown(
          `${input.peer} did not say hello on the channel within ${PEER_HELLO_WITHIN_MILLIS / 1000} s.`,
        )
      const hello =
        theirs.value === null
          ? Option.none()
          : decodeHello(new TextDecoder().decode(theirs.value))
      if (Option.isNone(hello))
        return yield* lostNo(`${input.peer} did not say hello on the channel.`)
      const said = hello.value
      limit.most = LEAD_CHANNEL_FRAME_BYTES_MOST
      if (
        said.channel !== input.channel ||
        said.computer !== input.peer ||
        said.peer !== computer ||
        leadOwnerId(said.owner) !== leadOwnerId(input.owner)
      )
        return yield* lostNo(
          `The computer on the channel is not ${input.peer}.`,
        )
      if (said.offer !== input.offer || said.opener !== input.opener)
        return yield* lostNo(
          `${input.peer} was told of another channel than this computer opened.`,
        )
      const key = yield* members.keyOf({
        computer: input.peer,
        owner: input.owner,
      })
      const verified =
        Option.isSome(key) &&
        key.value.keyId === said.signature.keyId &&
        (yield* verifier
          .verifyEd25519({
            payload: new TextEncoder().encode(helloText(said)),
            publicKeyMultibase: key.value.publicKeyMultibase,
            signature: said.signature.signature,
          })
          .pipe(Effect.orElseSucceed(() => false)))
      if (!verified)
        return yield* lostNo(
          `${input.peer}'s hello on the channel is not signed by it.`,
        )
      if (said.suite !== LEAD_CHANNEL_SUITE)
        return yield* lostNo(
          `Update Outer on the older computer: ${input.peer} seals channels with ${said.suite} and this computer with ${LEAD_CHANNEL_SUITE}.`,
        )
      const protocol = Math.min(said.protocol.newest, PEER_PROTOCOL_VERSION)
      if (input.offline && protocol < 105)
        return yield* lostNo(
          "Update both computers to use offline permissions.",
        )
      if (protocol < Math.max(said.protocol.oldest, PEER_PROTOCOL_OLDEST)) {
        yield* noteChannelGap(database, input.peer, said.protocol)
        return yield* new LeadChannelLost({
          message:
            said.protocol.newest < PEER_PROTOCOL_OLDEST
              ? `Update Outer on ${input.peer}: it speaks an older protocol than this computer.`
              : `Update Outer on this computer: ${input.peer} speaks a newer protocol.`,
          reached: "no",
          gap: true,
        })
      }
      const sealing = yield* sealingOf({
        channel: input.channel,
        offer: input.offer,
        opener: input.opener,
        computer,
        peer: input.peer,
        ours: { key: fresh.publicRaw, nonce },
        theirs: { key: said.ephemeral, nonce: said.nonce },
        privateKey: fresh.privateKey,
      })
      authenticated?.(sealing.resumeKey)
      migration?.authenticate(sealing.resumeKey)
      const sending = yield* Semaphore.make(1)
      const receiving = yield* Semaphore.make(1)
      const ending: Ending = {
        sent: false,
        heard: null,
      }
      const sealedLast = (kind: number) =>
        Effect.suspend(() => {
          if (ending.sent) return Effect.succeed(null)
          ending.sent = true
          return sealing.sealFrame(kind, new Uint8Array(0))
        })
      const sealedEnd = sealedLast(SEALED_END)
      lastWords.end = sealedEnd
      lastWords.abort = sealedLast(SEALED_ABORT)
      lastWords.sending = sending
      const cutShort = lostUnknown(
        `The channel from ${input.peer} ended without its sealed last message, so what ${input.peer} sent may be cut short.`,
      )
      const aborted = lostUnknown(
        `${input.peer} stopped the channel before it finished, so what it sent is incomplete.`,
      )
      let confirmed = false
      const sealedSend = (frame: Uint8Array, lane?: Traffic) =>
        Effect.uninterruptible(
          Effect.flatMap(sealing.sealFrame(SEALED_FRAME, frame), (bytes) =>
            stream.write(bytes, lane),
          ),
        )
      const channel = {
        ...(input.offline ? { offline: input.offline } : {}),
        channel: input.channel,
        snapshot: () => stream.snapshot(input.offer),
        offer: input.offer,
        owner: input.owner,
        peer: input.peer,
        protocol,
        peerAhead: said.at - heardAt,
        canImprove: Effect.gen(function* () {
          if (input.offline || migration?.candidate()) return false
          const link = yield* connections.linkOf(input.owner)
          if (
            Option.isNone(link) ||
            link.value.welcome.protocol < 6 ||
            (yield* leadOf(input.owner)) === input.peer
          )
            return false
          const view = stream.snapshot(input.offer)
          if (view.transport === "reconnecting") return false
          if (view.transport === "relay" && !migration) return true
          const routes = yield* network.routes(input.owner, input.peer)
          const now = yield* Clock.currentTimeMillis
          const score = (route: string) =>
            quality.score(
              input.owner,
              input.peer,
              route,
              network.revision(),
              now,
              trafficOf(input.offer, view.queuedBytes ?? 0),
            )
          return routes.some(
            (r) =>
              r.label !== view.route &&
              (view.transport === "relay" ||
                score(r.label) < 0.8 * score(view.route)),
          )
        }),
        mayStart:
          input.offline?.valid ??
          Effect.gen(function* () {
            return (
              (yield* connections.leads(input.owner)) ||
              Option.isSome(yield* connections.linkOf(input.owner))
            )
          }),
        stillMember: Effect.gen(function* () {
          const peer = { owner: input.owner, computer: input.peer }
          const removed = yield* members.removedComputers(input.owner)
          if (removed.includes(computer) || removed.includes(input.peer))
            return false
          const current = yield* members.keyOf(peer)
          return (
            Option.isSome(current) &&
            current.value.keyId === said.signature.keyId &&
            Option.isSome(key) &&
            current.value.publicKeyMultibase === key.value.publicKeyMultibase
          )
        }),
        progress: stream.progress,
        send: (frame, lane) => sending.withPermits(1)(sealedSend(frame, lane)),
        sendStamped: (build) =>
          sending.withPermits(1)(
            Effect.flatMap(Clock.currentTimeMillis, (heldAt) =>
              Effect.flatMap(build(heldAt, stream.unacked()), sealedSend),
            ),
          ),
        receive: receiving.withPermits(1)(
          Effect.gen(function* () {
            if (ending.heard === "end") return null
            if (ending.heard === "abort") return yield* aborted
            const frame = yield* receive
            if (frame === null) return yield* cutShort
            const opened = yield* sealing.openFrame(frame)
            if (!confirmed) {
              yield* confirmedChannelProtocol(
                database,
                input.peer,
                said.protocol,
              )
              confirmed = true
            }
            if (opened.kind === SEALED_FRAME) return opened.body
            if (opened.kind !== SEALED_END && opened.kind !== SEALED_ABORT)
              return yield* lostUnknown(
                `A message from ${input.peer} on the channel is of a kind this computer does not know.`,
              )
            ending.heard = opened.kind === SEALED_END ? "end" : "abort"
            yield* stream.heardEnd
            if (ending.heard === "abort") return yield* aborted
            return null
          }),
        ),
        end: sending.withPermits(1)(
          Effect.uninterruptible(
            Effect.gen(function* () {
              const last = yield* sealedEnd
              if (last !== null) yield* stream.writeLast(last)
              yield* stream.end
            }),
          ),
        ),
        abort: sending.withPermits(1)(
          Effect.uninterruptible(
            Effect.gen(function* () {
              const last = yield* sealedLast(SEALED_ABORT)
              lastWords.aborted = true
              if (last !== null) yield* stream.writeLast(last)
              yield* stream.end
            }),
          ),
        ),
        closed: stream.closed,
        joined: stream.joined,
        acknowledged: stream.acknowledged,
        cut: stream.cut,
      } satisfies LeadChannel & {
        readonly cut: (why: string) => Effect.Effect<void>
      }
      if (!(yield* channel.stillMember))
        return yield* lostNo("The computer left while the channel opened.")
      active.set(input.channel, channel)
      const release = Effect.sync(() => {
        if (active.get(input.channel) !== channel) return
        active.delete(input.channel)
        reservations.delete(input.channel)
        fallbacks.delete(input.channel)
      })
      yield* Effect.addFinalizer(() => release)
      if (input.offline) {
        if (!(yield* input.offline.valid))
          return yield* lostNo(
            "The offline permission changed while the channel opened.",
          )
        const remaining =
          input.offline.expiresAt - (yield* Clock.currentTimeMillis)
        if (remaining <= 0)
          return yield* lostNo(
            "The offline permission expired while the channel opened.",
          )
        yield* Effect.sleep(Duration.millis(remaining)).pipe(
          Effect.andThen(channel.cut("The offline permission expired.")),
          Effect.forkScoped,
        )
      }
      yield* Deferred.await(channel.closed).pipe(
        Effect.ignore,
        Effect.andThen(release),
        Effect.forkScoped,
      )
      return channel
    })
  const leadPair = (owner: LeadOwner) =>
    Effect.gen(function* () {
      if (owner.kind !== "context_identity")
        return yield* lostNo("Channels reach only a person's own computers.")
      const standing = yield* connections.standingOf(owner)
      if (standing.lead === null)
        return yield* lostNo("This computer cannot reach its lead now.")
      const pair = yield* pairings
        .getPairedComputerByPeer({
          personId: owner.contextIdentityId,
          peerComputerId: standing.lead,
        })
        .pipe(Effect.orElseSucceed(() => null))
      if (pair === null || pair.status !== "active" || pair.revokedAt !== null)
        return yield* lostNo(
          `This computer is not paired with its lead ${standing.lead}.`,
        )
      return pair
    })
  const refusedLost = (
    address: LeadChannelAddress,
    answer: Exclude<LeadOpenAnswer, { readonly outcome: "opened" }>,
  ) =>
    answer.reason === "unreachable"
      ? lostNo(answer.message)
      : answer.reason === "not_lead"
        ? lostNo(
            `This computer cannot reach its lead now, so it did not ask ${address.computer}: ${answer.message}`,
          )
        : lostNo(answer.message)
  const offlinePlan = (opener: string): LeadDirect => ({
    version: 1,
    dialer: opener,
    use: "calls",
    only: true,
    reverse: false,
  })
  const noRelay: Dial = () =>
    Effect.fail(lostNo("An offline channel cannot use the relay."))
  const claim: LeadChannelEndpointApi["claim"] = (token) =>
    Effect.gen(function* () {
      const pending = network.claim(token)
      if (pending) return pending
      const accepted = yield* offline.accept(token)
      if (!accepted) return undefined
      const handler = handlers.get(accepted.offer)
      if (!handler) return undefined
      const receive: DirectReceiver = (wire) =>
        Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const channel = yield* meet({
                ...accepted,
                ticket: accepted.channel.slice(3),
                dial: noRelay,
                direct: offlinePlan(accepted.opener),
                firstWire: wire,
              })
              yield* handler(channel)
            }),
          ).pipe(
            Effect.catch(() => wire.close(LEAD_CHANNEL_CLOSE.gone)),
            Effect.forkIn(scope),
          )
          return true
        })
      return receive
    })
  const open: LeadChannelEndpointApi["open"] = (
    owner,
    address,
    use,
    directOnly = false,
    noticesOnly = false,
    pendingFolderId,
  ) =>
    Effect.gen(function* () {
      if (
        use === "calls" &&
        (address.offer === "content" || address.offer === "places") &&
        Option.isNone(yield* connections.linkOf(owner)) &&
        !(yield* connections.leads(owner))
      ) {
        const granted = yield* offline.outgoing(
          owner,
          address.computer,
          address.offer,
          noticesOnly,
          pendingFolderId,
        )
        if (granted)
          return yield* meet({
            ...granted,
            ticket: granted.channel.slice(3),
            offlineToken: granted.ticket,
            dial: noRelay,
            direct: offlinePlan(granted.opener),
          })
      }
      if (pendingFolderId !== undefined)
        return yield* lostNo(
          "A pending Folder version needs current offline access to its writer.",
        )
      const reached =
        address.offer === "history" &&
        Option.isSome(yield* connections.linkOf(owner))
          ? ("reached" as const)
          : yield* connections.leadWithin(owner, LEVEL_FOR_OPEN_WITHIN)
      if (reached !== "reached")
        return yield* lostNo(
          `This computer cannot reach its lead now, so it did not ask ${address.computer}.`,
        )
      const lead = yield* leadOf(owner)
      const losses = lead === null ? 0 : yield* connections.losses(owner, lead)
      const control = yield* connections.linkOf(owner)
      const capable =
        Option.isSome(control) &&
        control.value.welcome.protocol >= 6 &&
        address.computer !== lead
      if (directOnly && !capable)
        return yield* lostNo("No direct channel to this computer.")
      const answer = yield* clients
        .of(owner)
        .open({
          address,
          use,
          ...(capable
            ? { direct: directOnly ? ("only" as const) : ("prefer" as const) }
            : {}),
        })
        .pipe(
          Effect.mapError((failure) =>
            lostNo(
              `This computer cannot reach its lead now, so it did not ask ${address.computer}: ${failure.message}`,
            ),
          ),
        )
      if (answer.outcome !== "opened")
        return yield* refusedLost(address, answer)
      yield* Effect.logDebug(
        "This computer opened a channel through its lead.",
        {
          channel: answer.channel,
          to: address.computer,
          offer: address.offer,
        },
      )
      if (
        (yield* leadOf(owner)) !== lead ||
        (lead !== null && (yield* connections.losses(owner, lead)) !== losses)
      )
        return yield* lostUnknown(
          "This computer lost its link to its lead while it opened a channel; it opens it again once it has a lead.",
        )
      const dial: Dial = (first) =>
        Effect.gen(function* () {
          const relay = (yield* connections.leads(owner))
            ? localDial(channels, yield* self)
            : remoteDial(dialing, yield* leadPair(owner))
          return yield* relay(first)
        })
      const channel = yield* meet({
        channel: answer.channel,
        owner,
        peer: address.computer,
        offer: address.offer,
        opener: yield* self,
        dial,
        ticket: answer.ticket,
        direct: answer.direct,
      })
      if (lead !== null && !answer.direct)
        yield* throughLead({
          owner,
          lead,
          losses,
          channel: channel.channel,
          peer: channel.peer,
          cut: channel.cut,
        })
      return channel
    })
  const invited = (input: {
    readonly owner: LeadOwner
    readonly lead: string
    readonly dial: Dial
    readonly invite: LeadChannelInvite
  }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const signal = input.invite.reverse ? "reverse" : input.invite.resume
        if (signal !== undefined) {
          const fallback = fallbacks.get(input.invite.channel)
          if (fallback)
            yield* fallback(
              input.invite.from,
              input.owner,
              input.invite.offer,
              signal,
            )
          return
        }
        yield* Effect.logInfo(
          "Another computer opened a channel to this computer.",
          {
            channel: input.invite.channel,
            from: input.invite.from,
            offer: input.invite.offer,
          },
        )
        const losses = yield* connections.losses(input.owner, input.lead)
        const channel = yield* meet({
          channel: input.invite.channel,
          owner: input.owner,
          peer: input.invite.from,
          offer: input.invite.offer,
          opener: input.invite.from,
          dial: input.dial,
          ticket: input.invite.ticket,
          direct: input.invite.direct,
        })
        if (!input.invite.direct)
          yield* throughLead({
            owner: input.owner,
            lead: input.lead,
            losses,
            channel: channel.channel,
            peer: channel.peer,
            cut: channel.cut,
          })
        const handler = handlers.get(input.invite.offer)
        if (handler === undefined) {
          yield* Effect.logWarning(
            "A channel was opened to a service this computer does not serve yet.",
            { offer: input.invite.offer, from: input.invite.from },
          )
          return
        }
        yield* handler(channel)
      }),
    ).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logInfo("A channel opened to this computer ended.", {
              channel: input.invite.channel,
              from: input.invite.from,
              cause: Cause.pretty(cause),
            }),
      ),
      Effect.withSpan("lead.channel.served", {
        root: true,
        attributes: {
          offer: input.invite.offer,
          channel: input.invite.channel,
          peer: input.invite.from,
        },
      }),
      Effect.forkIn(scope),
      Effect.asVoid,
    )
  yield* channels.listenHere((owner, invite) =>
    Effect.gen(function* () {
      yield* invited({
        owner,
        lead: yield* self,
        dial: localDial(channels, yield* self),
        invite,
      })
      return true
    }),
  )
  const serve: LeadChannelEndpointApi["serve"] = (offer, handler) =>
    Effect.acquireRelease(
      Effect.sync(() => handlers.set(offer, handler)),
      () => Effect.sync(() => handlers.delete(offer)),
    ).pipe(Effect.asVoid)
  return Context.make(
    LeadChannelEndpoint,
    LeadChannelEndpoint.of({
      open,
      serve,
      claim,
      offline: {
        ...offline,
        configure: (owner, request) =>
          offline
            .configure(owner, request)
            .pipe(
              Effect.tap((error) =>
                error === undefined && !request.enabled
                  ? revalidate
                  : Effect.void,
              ),
            ),
      },
      networkRevision: network.revision,
      probe: (channel, now) =>
        quality.startProbe(channel.owner, channel.peer, now),
      rank: (channel) => {
        const view = channel.snapshot()
        if (view.transport === "reconnecting") return Infinity
        return quality.score(
          channel.owner,
          channel.peer,
          view.route,
          network.revision(),
          clock.currentTimeMillisUnsafe(),
          trafficOf(channel.offer, view.queuedBytes ?? 0),
        )
      },
      decisions: (owner) =>
        quality.decisions(owner, clock.currentTimeMillisUnsafe()),
      quality: (owner, computer) =>
        quality.quality(
          owner,
          computer,
          network.revision(),
          clock.currentTimeMillisUnsafe(),
        ),
      snapshots: (owner) =>
        [...active.values()]
          .filter((c) => leadOwnerId(c.owner) === leadOwnerId(owner))
          .map((c) => c.snapshot()),
    }),
  ).pipe(
    Context.add(
      LeadChannelInvites,
      LeadChannelInvites.of({
        invited: (input) =>
          invited({
            owner: input.owner,
            lead: input.lead.peer.computerId,
            dial: remoteDial(dialing, input.lead),
            invite: input.invite,
          }),
      }),
    ),
  )
})

export const leadChannelEndpointLayer = Layer.effectContext(
  makeLeadChannelEndpoint,
)
