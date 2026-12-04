import type { GatewayUnknownValue } from "@outer/gate"
import {
  FLEET_FACT_SYNC_FEED_PATH,
  FLEET_FEED_SOCKET_FRAME_KINDS,
  FLEET_FEED_SOCKET_PING_EVERY_MILLIS,
  FleetFeedSocketFrameSchema,
  FleetFeedSocketUnreadFrameSchema,
  type FleetFactSyncFeedRequest,
  type FleetFactSyncFeedResponse,
  type FleetFeedSocketByeReason,
  type FleetFeedSocketFrame,
  type FleetInstancePresence,
  type FleetOwnerCursor,
} from "@outer/gate/contracts/fleet-fact-sync"
import {
  COMPUTER_PROOF_MAXIMUM_LIFETIME_MS,
  PEER_CALL_UNKNOWN,
  PEER_CALL_UNKNOWN_STATUS,
  PEER_PROTOCOL_HEADER,
  type PeerCallUnknown,
} from "@outer/gate/contracts/computer-pairing"
import {
  decodePeerMessage,
  decodePeerMessageText,
  peerWireForOlder,
} from "@outer/gate/contracts/peer-wire"
import {
  carriedFeedCallHeaders,
  isFeedCallPath,
  type FeedCallAnswer,
  type FeedCaller,
  feedCallAnswererOf,
  offerFeedCaller,
  withdrawFeedCaller,
} from "#outer/fleet/feed-socket-calls"
import {
  heardOnPeerLink,
  offerPeerLink,
  type PeerLink,
  withdrawPeerLink,
} from "#outer/fleet/peer-link"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import type { GatewayAuthContext } from "@outer/gate/contracts/users-auth"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  Cause,
  Clock,
  Data,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FiberHandle,
  Option,
  Predicate,
  PubSub,
  Queue,
  Ref,
  Result,
  Schema,
  Semaphore,
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import {
  type FeedSocketContextsHeld,
  pageLeavingOutSentContexts,
  pageWithHeldContexts,
} from "#outer/fleet/feed-socket-contexts"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import {
  feedPresenceOf,
  heardFeedPing,
  heardFeedPong,
} from "#outer/fleet/feed-presence"
import {
  announceFleetChange,
  openFleetChanges,
} from "#outer/fleet/fleet-changes"
import {
  gatewayAwakeMillis,
  gatewayStandsDown,
  ownGatewayInstance,
} from "#outer/fleet/gateway-instance"
import {
  type PeerProxy,
  type PeerTarget,
  type PeerTls,
  PeerDial,
  PeerTransportFailed,
  peerConnectOptions,
  peerRouteKey,
} from "#outer/fleet/peer-dial"
import { FleetPeerExchange } from "#outer/fleet/peer-exchange"
import { type FeedPlanHeld, feedPlanHeld } from "#outer/fleet/peer-feed-serve"
import {
  peerProtocolInUse,
  askedPeerProtocol,
  heardOnHello,
  PEER_PROTOCOL_SPOKEN,
  heardPeerProtocol,
  peerProtocolHeaders,
} from "#outer/fleet/peer-protocol"
import {
  ComputerKeyService,
  refusedPerson,
  checkedComputerProof,
} from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { isStorageFailure } from "#outer/database/storage-failure"
import { gatewayIsStopping } from "#outer/runtime/gateway-started"
import {
  heardFromPairedComputer,
  heardMemberRefused,
  keepStatementAsReceived,
  keepStatementsAsReceived,
  statementAsReceived,
} from "#outer/spaces/member-refusal"
import * as Base64 from "effect/encoding/Base64"

const SOCKET_OPENS_WITHIN_MILLIS = 5_000
const PONG_DUE_WITHIN_MILLIS = 5_000
const SOCKET_SILENT_AFTER_MILLIS =
  FLEET_FEED_SOCKET_PING_EVERY_MILLIS + PONG_DUE_WITHIN_MILLIS
const STALLED_WAKE_MILLIS = 1_000
const PROOF_RENEWED_AFTER_MILLIS = COMPUTER_PROOF_MAXIMUM_LIFETIME_MS / 2
const PRESENCE_WAITED = "1 second"
const PAGE_PROBED_AFTER = "1 second"
const PROBE_ANSWERED_WITHIN = "2 seconds"
const ANSWERED_STATUS = /Expected 101 status code: (\d+)$/u

export class FeedSocketUnavailable extends Data.TaggedError(
  "FeedSocketUnavailable",
)<{
  readonly message: string
  readonly duplicate?: true
  readonly waitMillis?: number
}> {}

type FeedLink = {
  readonly send: (text: string) => Effect.Effect<void>
  readonly close: Effect.Effect<void>
}

type FeedSocketPair = Pick<
  GatewayPairedComputer,
  "pairId" | "personId" | "peer" | "peerGatewayUrl" | "peerAddresses"
>

export type FeedConnection = {
  readonly id: number
  readonly pairId: string
  readonly peerComputerId: string
  readonly dialer: string
  readonly pages: Queue.Queue<FleetFactSyncFeedResponse>
  readonly closed: Deferred.Deferred<FleetFeedSocketByeReason | null>
  readonly follow: (request: FleetFactSyncFeedRequest) => Effect.Effect<void>
  readonly ack: (
    exchangeId: string,
    cursor: FleetOwnerCursor,
    holds?: ReadonlyArray<number>,
  ) => Effect.Effect<void>
  readonly askRun: (ask: {
    readonly taskId: string
    readonly run: string
    readonly withinMillis: number
  }) => Effect.Effect<RunAskAnswer>
  readonly close: Effect.Effect<void>
}

export type RunAskAnswer = "granted" | "refused" | "unanswered" | "unreachable"

export type RunAsk = {
  readonly asker: string
  readonly personId: string
  readonly taskId: string
  readonly run: string
}

type RunAskAnswerer = (ask: RunAsk) => Effect.Effect<boolean>

type Held = FeedConnection & {
  readonly link: FeedLink
  readonly personId: string
  readonly agreed: number
}

type AsideWork = Effect.Effect<
  void,
  unknown,
  | Effect.Services<ReturnType<typeof heardFeedPing>>
  | Effect.Services<ReturnType<typeof heardFeedPong>>
  | Effect.Services<ReturnType<typeof remoteAuthOf>>
  | Effect.Services<ReturnType<typeof refusedPerson>>
>

export type MemberRefusalFrame = Extract<
  FleetFeedSocketFrame,
  { readonly kind: "member-refusal" | "member-refusal-cleared" }
>

type MemberRefusalHearer = (heard: {
  readonly fromComputerId: string
  readonly personId: string
  readonly frame: MemberRefusalFrame
}) => Effect.Effect<void>

const registries = new WeakMap<object, Map<string, Held>>()
const unreadableWaits = new WeakMap<object, Map<string, UnreadableWait>>()
const runAskAnswerers = new WeakMap<object, RunAskAnswerer>()
const memberRefusalHearers = new WeakMap<object, MemberRefusalHearer>()
let runAskIds = 0
const announced = new WeakMap<object, PubSub.PubSub<string>>()
const standIns = new WeakMap<object, Map<string, number>>()
const untaken = new WeakMap<object, Set<string>>()
const unserved = new WeakMap<object, Map<string, number>>()
const UNSERVED_BYE_AFTER_MILLIS = [500, 1_000, 2_000, 5_000, 10_000]
let connectionIds = 0

const registryOf = (database: SqliteGatewayDatabaseService) => {
  const known = registries.get(database.db)
  if (known !== undefined) return known
  const made = new Map<string, Held>()
  registries.set(database.db, made)
  return made
}

const standInsOf = (database: SqliteGatewayDatabaseService) => {
  const known = standIns.get(database.db)
  if (known !== undefined) return known
  const made = new Map<string, number>()
  standIns.set(database.db, made)
  return made
}

const FEED_UNREADABLE_WAIT_MILLIS = [2_000, 10_000, 30_000, 60_000]
const FEED_UNREADABLE_FORGOTTEN_MILLIS = 600_000

type UnreadableWait = { readonly until: number; readonly closes: number }

const unreadableWaitsOf = (database: SqliteGatewayDatabaseService) => {
  const known = unreadableWaits.get(database.db)
  if (known !== undefined) return known
  const made = new Map<string, UnreadableWait>()
  unreadableWaits.set(database.db, made)
  return made
}

const waitAfterUnreadable = (
  database: SqliteGatewayDatabaseService,
  pairId: string,
) =>
  Effect.gen(function* () {
    const waits = unreadableWaitsOf(database)
    const now = yield* Clock.currentTimeMillis
    const prior = waits.get(pairId)
    const closes =
      prior !== undefined &&
      now - prior.until < FEED_UNREADABLE_FORGOTTEN_MILLIS
        ? prior.closes + 1
        : 1
    const wait =
      FEED_UNREADABLE_WAIT_MILLIS[
        Math.min(closes, FEED_UNREADABLE_WAIT_MILLIS.length) - 1
      ] ?? 60_000
    waits.set(pairId, { until: now + wait, closes })
  })

export const feedSocketWaitsUntil = (
  database: SqliteGatewayDatabaseService,
  pairId: string,
) =>
  Effect.gen(function* () {
    const held = unreadableWaitsOf(database).get(pairId)
    return held !== undefined && held.until > (yield* Clock.currentTimeMillis)
      ? Option.some(held.until)
      : Option.none<number>()
  })

const untakenOf = (database: SqliteGatewayDatabaseService) => {
  const known = untaken.get(database.db)
  if (known !== undefined) return known
  const made = new Set<string>()
  untaken.set(database.db, made)
  return made
}

const unservedOf = (database: SqliteGatewayDatabaseService) => {
  const known = unserved.get(database.db)
  if (known !== undefined) return known
  const made = new Map<string, number>()
  unserved.set(database.db, made)
  return made
}

export const recordsUntakenBy = (database: SqliteGatewayDatabaseService) =>
  Effect.sync(() => new Set(untakenOf(database)))

export const unreachedOnDial = (
  database: SqliteGatewayDatabaseService,
  input: { readonly pairId: string; readonly peerComputerId: string },
) =>
  Effect.gen(function* () {
    const marks = untakenOf(database)
    if (marks.has(input.peerComputerId)) return
    marks.add(input.peerComputerId)
    yield* Effect.logInfo(
      "This computer could not open a socket to a paired computer; the computers that follow it take records from another until it is heard again.",
      { peerComputerId: input.peerComputerId },
    )
    yield* PubSub.publish(yield* announcedOf(database), input.pairId)
  })

const announcedOf = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const known = announced.get(database.db)
    if (known !== undefined) return known
    const made = yield* PubSub.unbounded<string>()
    const raced = announced.get(database.db)
    if (raced !== undefined) return raced
    announced.set(database.db, made)
    return made
  })

const encodeFrame = Schema.encodeEffect(FleetFeedSocketFrameSchema)
const parseFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)
const decodeFrame = decodePeerMessage("fact-sync.feed.frame")
const SKIPPED_FRAME_KINDS_NAMED = 8
const decodeUnreadFrame = Schema.decodeUnknownOption(
  FleetFeedSocketUnreadFrameSchema,
)
const decodeMemberRefusal = decodePeerMessageText("fact-sync.member-refusal")

const decodeReceivedJson = Schema.decodeUnknownOption(
  Schema.Struct({
    statement: Schema.optionalKey(Schema.Json),
    statements: Schema.optionalKey(Schema.Array(Schema.Json)),
  }),
)

const encodeJsonText = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown),
)

const frameText = (frame: FleetFeedSocketFrame, agreed: number) => {
  const received =
    frame.kind === "member-refusal"
      ? statementAsReceived(frame.statement)
      : Option.none()
  const encoded: Effect.Effect<GatewayUnknownValue, Schema.SchemaError> =
    Option.isNone(received)
      ? encodeFrame(frame)
      : Effect.succeed({ kind: frame.kind, statement: received.value })
  return encoded.pipe(
    Effect.flatMap((encoded) =>
      encodeJsonText(peerWireForOlder("fact-sync.feed.frame", agreed, encoded)),
    ),
  )
}

const sendFrame = (
  link: FeedLink,
  frame: FleetFeedSocketFrame,
  agreed: number,
) =>
  frameText(frame, agreed).pipe(
    Effect.flatMap(link.send),
    Effect.catch((cause) =>
      Effect.logWarning("A feed socket frame could not be written.", {
        kind: frame.kind,
        cause,
      }),
    ),
  )

export const liveFeedConnection = (
  database: SqliteGatewayDatabaseService,
  pairId: string,
) =>
  Effect.gen(function* () {
    const held = registryOf(database).get(pairId)
    if (held === undefined) return Option.none<FeedConnection>()
    if (yield* Deferred.isDone(held.closed))
      return Option.none<FeedConnection>()
    return Option.some<FeedConnection>(held)
  })

export const followedAsStandIn = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    const followed = new Set<string>()
    for (const [pairId, connectionId] of standInsOf(database)) {
      const held = registryOf(database).get(pairId)
      if (
        held !== undefined &&
        held.id === connectionId &&
        !(yield* Deferred.isDone(held.closed))
      )
        followed.add(pairId)
    }
    return followed
  })

export const hearMemberRefusalsWith = (
  database: SqliteGatewayDatabaseService,
  hearer: MemberRefusalHearer,
) =>
  Effect.sync(() => {
    memberRefusalHearers.set(database.db, hearer)
  })

export const tellPersonsComputers = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly personId: string
    readonly frame: MemberRefusalFrame
    readonly pairId?: string
    readonly exceptComputerId?: string
  },
) =>
  Effect.gen(function* () {
    let told = 0
    for (const held of registryOf(database).values()) {
      if (
        held.personId !== input.personId ||
        held.peerComputerId === input.exceptComputerId ||
        (input.pairId !== undefined && held.pairId !== input.pairId) ||
        (yield* Deferred.isDone(held.closed))
      )
        continue
      yield* sendFrame(held.link, input.frame, held.agreed)
      told += 1
    }
    return told
  })

export const answerRunAsksWith = (
  database: SqliteGatewayDatabaseService,
  answerer: RunAskAnswerer,
) =>
  Effect.sync(() => {
    runAskAnswerers.set(database.db, answerer)
  })

export const askPeerToStartRun = (
  database: SqliteGatewayDatabaseService,
  ask: {
    readonly peerComputerId: string
    readonly taskId: string
    readonly run: string
    readonly withinMillis: number
  },
) =>
  Effect.gen(function* () {
    for (const held of registryOf(database).values())
      if (
        held.peerComputerId === ask.peerComputerId &&
        !(yield* Deferred.isDone(held.closed))
      )
        return yield* held.askRun(ask)
    return "unreachable" as const
  })

export const memberAccessChanged = (input: {
  readonly personId: string
  readonly removed: boolean
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    if (input.removed || (yield* refusedPerson(input.personId)) !== null)
      yield* closeFeedSocketsOfRefusedPerson(database, input.personId)
    yield* announceFleetChange(database, "member-access")
  })

const closeFeedSocketsOfRefusedPerson = (
  database: SqliteGatewayDatabaseService,
  personId: string,
) =>
  Effect.gen(function* () {
    for (const held of registryOf(database).values())
      if (
        held.personId === personId &&
        !(yield* Deferred.isDone(held.closed))
      ) {
        yield* Effect.logInfo(
          "This computer's owner turned off a person's access; it tells that person's computer and closes its socket.",
          { peerComputerId: held.peerComputerId },
        )
        yield* sendFrame(
          held.link,
          { kind: "bye", reason: "refused" },
          held.agreed,
        )
        yield* Deferred.succeed(held.closed, "refused")
        yield* held.link.close
      }
  })

export const feedConnectionAnnounced = (
  database: SqliteGatewayDatabaseService,
) =>
  Effect.gen(function* () {
    return yield* PubSub.subscribe(yield* announcedOf(database))
  })

const register = (
  database: SqliteGatewayDatabaseService,
  local: string,
  held: Held,
) =>
  Effect.gen(function* () {
    const registry = registryOf(database)
    const existing = registry.get(held.pairId)
    const keeper = local < held.peerComputerId ? local : held.peerComputerId
    if (
      existing !== undefined &&
      existing.id !== held.id &&
      !(yield* Deferred.isDone(existing.closed))
    ) {
      if (existing.dialer !== held.dialer && existing.dialer === keeper)
        return false
      yield* sendFrame(
        existing.link,
        { kind: "bye", reason: "duplicate" },
        existing.agreed,
      )
      yield* Deferred.succeed(existing.closed, "duplicate")
      yield* existing.link.close
    }
    registry.set(held.pairId, held)
    yield* PubSub.publish(yield* announcedOf(database), held.pairId)
    return true
  })

const unregister = (database: SqliteGatewayDatabaseService, held: Held) =>
  Effect.gen(function* () {
    const registry = registryOf(database)
    if (registry.get(held.pairId)?.id === held.id) registry.delete(held.pairId)
    const followed = standInsOf(database)
    if (followed.get(held.pairId) === held.id) followed.delete(held.pairId)
    yield* PubSub.publish(yield* announcedOf(database), held.pairId)
  })

const remoteAuthOf = (pair: FeedSocketPair, authorization: string) =>
  Effect.gen(function* () {
    const token = authorization.replace(/^Bearer\s+/u, "").trim()
    const auth = yield* checkedComputerProof(token).pipe(
      Effect.catch((cause) =>
        isStorageFailure(cause) ? Effect.fail(cause) : Effect.succeed(null),
      ),
    )
    if (
      auth === null ||
      auth.computerPairId !== pair.pairId ||
      auth.computerId !== pair.peer.computerId
    )
      return null
    return auth
  })

const runConnection = (input: {
  readonly pair: FeedSocketPair
  readonly local: string
  readonly dialer: string
  readonly route: string | null
  readonly agreed: number
  readonly link: FeedLink
  readonly frames: Queue.Queue<string>
  readonly ended: Deferred.Deferred<void>
  readonly remoteAuth: GatewayAuthContext | null
  readonly ready?: Deferred.Deferred<FeedConnection, FeedSocketUnavailable>
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const exchange = yield* FleetPeerExchange
    const { pair, link } = input
    const peerComputerId = pair.peer.computerId
    const sendToPeer = (frame: FleetFeedSocketFrame) =>
      sendFrame(link, frame, input.agreed)
    const contextsSent = new Map<string, string>()
    const contextsHeld: FeedSocketContextsHeld = new Map()
    const pageSending = yield* Semaphore.make(1)
    const sendPage = (answer: FleetFactSyncFeedResponse) =>
      encodeFrame({ kind: "page", answer }).pipe(
        Effect.flatMap((encoded) =>
          pageSending.withPermits(1)(
            Effect.gen(function* () {
              const left = pageLeavingOutSentContexts(encoded, contextsSent)
              yield* link.send(
                yield* encodeJsonText(
                  peerWireForOlder(
                    "fact-sync.feed.frame",
                    input.agreed,
                    left.frame,
                  ),
                ),
              )
              for (const [digest, author] of left.sent)
                contextsSent.set(digest, author)
            }),
          ),
        ),
        Effect.uninterruptible,
        Effect.catch((cause) =>
          Effect.logWarning("A feed socket frame could not be written.", {
            kind: "page",
            cause,
          }),
        ),
      )
    const id = (connectionIds += 1)
    const closed = yield* Deferred.make<FleetFeedSocketByeReason | null>()
    const pages = yield* Queue.unbounded<FleetFactSyncFeedResponse>()
    type HeardAck = {
      readonly exchangeId: string
      readonly count: number
      readonly holds?: ReadonlyArray<number>
    }
    const acks = yield* PubSub.unbounded<HeardAck>()
    const lastAck = yield* Ref.make<HeardAck>({ exchangeId: "", count: 0 })
    const plans: FeedPlanHeld = feedPlanHeld()
    const serving = yield* FiberHandle.make()
    const probing = yield* FiberHandle.make()
    const lastFrameAt = yield* Ref.make(yield* Clock.currentTimeMillis)
    const pinged = yield* Ref.make({ at: 0, folders: Array<string>() })
    const pingedOnTime = yield* Ref.make(0)
    const pongDueAt = yield* Ref.make(Number.POSITIVE_INFINITY)
    const runAsks = new Map<string, Deferred.Deferred<boolean>>()
    const calls = new Map<string, Deferred.Deferred<FeedCallAnswer>>()
    let callIds = 0
    const aside = yield* Queue.unbounded<AsideWork>()
    const pingNow = yield* Queue.sliding<true>(1)
    const presenceHeld = yield* Ref.make(Option.none<FleetInstancePresence>())
    const connectionScope = yield* Effect.scope
    let presenceFiber: Fiber.Fiber<
      FleetInstancePresence,
      Effect.Error<ReturnType<typeof feedPresenceOf>>
    > | null = null
    const heardBy = yield* Effect.serviceOption(ComputerAvailability)
    const peerDial = yield* PeerDial
    const heardOnSocket = (
      Option.isSome(heardBy)
        ? heardBy.value.heardOnSocketFrame(peerComputerId)
        : Effect.void
    ).pipe(
      Effect.andThen(peerDial.heardOnLink(pair)),
      Effect.andThen(heardOnPeerLink(database, peerComputerId)),
    )
    let remoteAuth = input.remoteAuth
    const proofSentAt = yield* Ref.make(yield* Clock.currentTimeMillis)
    const computerKey = yield* ComputerKeyService
    const sendProof = Effect.gen(function* () {
      const authorization = yield* computerKey
        .authorization(pair)
        .pipe(Effect.orElseSucceed(() => null))
      if (authorization === null) return false
      yield* sendToPeer({
        kind: "hello",
        authorization,
        protocol: PEER_PROTOCOL_SPOKEN,
      })
      yield* Ref.set(proofSentAt, yield* Clock.currentTimeMillis)
      return true
    })
    const held: Held = {
      id,
      pairId: pair.pairId,
      personId: pair.personId,
      peerComputerId,
      dialer: input.dialer,
      agreed: input.agreed,
      link,
      pages,
      closed,
      follow: (request) => sendToPeer({ kind: "follow", request }),
      close: Effect.suspend(() => finish(null)).pipe(
        Effect.andThen(link.close),
      ),
      ack: (exchangeId, cursor, holds) =>
        sendToPeer(
          holds === undefined
            ? { kind: "ack", exchangeId, cursor }
            : { kind: "ack", exchangeId, cursor, holds },
        ),
      askRun: (ask) =>
        Effect.gen(function* () {
          if (remoteAuth === null) return "unreachable" as const
          runAskIds += 1
          const askId = `run-ask-${id}-${runAskIds}`
          const answer = yield* Deferred.make<boolean>()
          runAsks.set(askId, answer)
          yield* sendToPeer({
            kind: "run-ask",
            askId,
            taskId: ask.taskId,
            run: ask.run,
          })
          return yield* Effect.raceFirst(
            Deferred.await(answer).pipe(
              Effect.map(
                (granted): RunAskAnswer => (granted ? "granted" : "refused"),
              ),
            ),
            Effect.raceFirst(
              Deferred.await(closed).pipe(
                Effect.as<RunAskAnswer>("unreachable"),
              ),
              Effect.sleep(Duration.millis(ask.withinMillis)).pipe(
                Effect.as<RunAskAnswer>("unanswered"),
              ),
            ),
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                runAsks.delete(askId)
              }),
            ),
          )
        }),
    }
    const call: FeedCaller = (asked) =>
      Effect.gen(function* () {
        if (remoteAuth === null || (yield* Deferred.isDone(closed)))
          return Option.none<FeedCallAnswer>()
        callIds += 1
        const callId = `call-${id}-${callIds}`
        const answer = yield* Deferred.make<FeedCallAnswer>()
        calls.set(callId, answer)
        yield* sendToPeer({
          kind: "call",
          callId,
          path: asked.path,
          headers: asked.headers,
          body: Base64.encode(asked.body),
        })
        return yield* Effect.raceFirst(
          Deferred.await(answer).pipe(Effect.map(Option.some)),
          Deferred.await(closed).pipe(Effect.as(Option.none<FeedCallAnswer>())),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              calls.delete(callId)
            }),
          ),
        )
      })
    const answerCall = (
      frame: Extract<FleetFeedSocketFrame, { readonly kind: "call" }>,
    ) =>
      Effect.gen(function* () {
        const answerer = feedCallAnswererOf(database)
        const body = Base64.decode(frame.body)
        const answered =
          Option.isNone(answerer) || body._tag === "Failure"
            ? {
                status: 503,
                headers: { "content-type": "application/json" },
                body: new TextEncoder().encode(
                  JSON.stringify({
                    code: "not_ready",
                    message:
                      "This computer cannot answer calls on its feed socket yet.",
                  }),
                ),
              }
            : yield* answerer.value({
                peerComputerId,
                path: frame.path,
                headers: frame.headers,
                body: body.success,
              })
        yield* sendToPeer({
          kind: "reply",
          callId: frame.callId,
          status: answered.status,
          headers: carriedFeedCallHeaders(answered.headers),
          body: Base64.encode(answered.body),
        })
      })
    const skippedKinds = new Set<string>()
    let skippedMoreKinds = false
    const answerUnknownCall = (call: {
      readonly callId: string
      readonly path: string
      readonly headers: Readonly<Record<string, string>>
    }) => {
      const asked = askedPeerProtocol(call.headers)
      const unknown: PeerCallUnknown = {
        code: PEER_CALL_UNKNOWN,
        message: `This computer has no call ${call.path}: it runs an Outer that does not know that call.`,
        call: call.path,
      }
      return encodeJsonText(
        peerWireForOlder("peer-call.unknown", asked, unknown),
      ).pipe(
        Effect.flatMap((text) =>
          sendToPeer({
            kind: "reply",
            callId: call.callId,
            status: PEER_CALL_UNKNOWN_STATUS,
            headers: {
              "content-type": "application/json",
              [PEER_PROTOCOL_HEADER]: String(asked),
            },
            body: Base64.encode(new TextEncoder().encode(text)),
          }),
        ),
        Effect.catch((cause) =>
          Effect.logWarning(
            "This computer could not write its answer to a call it has no handler for.",
            { peerComputerId, path: call.path, cause: cause.message },
          ),
        ),
      )
    }
    let closedReason: string | null = null
    let redialing = false
    const finish = (reason: FleetFeedSocketByeReason | null) =>
      Effect.suspend(() => {
        closedReason ??= reason ?? "closed"
        return Deferred.succeed(closed, reason).pipe(Effect.asVoid)
      })
    const acked = (exchangeId: string) => (pages: number) =>
      Effect.scoped(
        Effect.gen(function* () {
          const heard = yield* PubSub.subscribe(acks)
          const last = yield* Ref.get(lastAck)
          if (last.exchangeId === exchangeId && last.count >= pages)
            return last.holds
          for (;;) {
            const ack = yield* PubSub.take(heard)
            if (ack.exchangeId === exchangeId && ack.count >= pages)
              return ack.holds
          }
        }),
      )
    const serve = (request: FleetFactSyncFeedRequest) =>
      Effect.gen(function* () {
        const auth = remoteAuth
        if (auth === null) return
        yield* exchange
          .feed({
            auth: Effect.sync(() => remoteAuth ?? auth),
            request,
            send: (answer) =>
              sendPage(answer).pipe(
                Effect.tap(() =>
                  Effect.sync(() => unservedOf(database).delete(pair.pairId)),
                ),
                Effect.andThen(Clock.currentTimeMillis),
                Effect.flatMap((sentAt) =>
                  FiberHandle.run(probing, probeUntaken(sentAt)),
                ),
                Effect.asVoid,
              ),
            acked: acked(request.exchangeId),
            plans,
            ackedPages: (exchangeId) =>
              Effect.map(Ref.get(lastAck), (last) =>
                last.exchangeId === exchangeId ? last.count : 0,
              ),
          })
          .pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.gen(function* () {
                    const failures =
                      (unservedOf(database).get(pair.pairId) ?? 0) + 1
                    unservedOf(database).set(pair.pairId, failures)
                    const waitMillis =
                      UNSERVED_BYE_AFTER_MILLIS[
                        Math.min(failures, UNSERVED_BYE_AFTER_MILLIS.length) - 1
                      ] ?? 10_000
                    yield* Effect.logWarning(
                      "This computer could not serve a paired computer's feed; it tells that computer and closes the socket, so that computer connects again and asks from where it stopped.",
                      {
                        peerComputerId,
                        failures,
                        closesInMillis: waitMillis,
                        cause: Cause.pretty(cause),
                      },
                    )
                    yield* Effect.sleep(Duration.millis(waitMillis))
                    yield* sendToPeer({ kind: "bye", reason: "unserved" })
                    yield* finish("unserved")
                  }),
            ),
          )
      })
    const heardSince = (at: number) =>
      Effect.map(Ref.get(lastFrameAt), (heardAt) => heardAt >= at)
    const probeUntaken = (sentAt: number) =>
      Effect.gen(function* () {
        yield* Effect.sleep(PAGE_PROBED_AFTER)
        if (yield* heardSince(sentAt)) return
        yield* probe.pipe(Effect.provide(pingContext))
        const probedAt = yield* Clock.currentTimeMillis
        yield* Effect.sleep(PROBE_ANSWERED_WITHIN)
        if (yield* heardSince(probedAt)) return
        const marks = untakenOf(database)
        if (marks.has(peerComputerId)) return
        marks.add(peerComputerId)
        yield* Effect.logInfo(
          "A paired computer neither took this computer's records nor answered a ping; the computers that follow it take records from another until it is heard again.",
          { peerComputerId, sinceMillis: probedAt - sentAt },
        )
        yield* PubSub.publish(yield* announcedOf(database), pair.pairId)
      })
    let admittedOnFrame = false
    const admittedHere = Effect.gen(function* () {
      if (!heardFromPairedComputer(database, peerComputerId)) return
      const availability = yield* Effect.serviceOption(ComputerAvailability)
      if (Option.isSome(availability))
        yield* availability.value.awayShownAgain(peerComputerId)
    })
    const heardFrame = Effect.gen(function* () {
      yield* Ref.set(lastFrameAt, yield* Clock.currentTimeMillis)
      yield* Ref.set(pongDueAt, Number.POSITIVE_INFINITY)
      if (untakenOf(database).delete(peerComputerId))
        yield* PubSub.publish(yield* announcedOf(database), pair.pairId)
      if (admittedOnFrame) {
        admittedOnFrame = false
        yield* admittedHere
      }
    })
    const opened = (authorized: GatewayAuthContext) =>
      Effect.gen(function* () {
        remoteAuth = authorized
        if (!(yield* register(database, input.local, held))) {
          yield* sendToPeer({ kind: "bye", reason: "duplicate" })
          yield* finish("duplicate")
          return false
        }
        yield* heardOnSocket
        if (input.dialer === input.local) yield* admittedHere
        else admittedOnFrame = true
        if (input.ready !== undefined)
          yield* Deferred.succeed(input.ready, held)
        yield* offerFeedCaller(database, peerComputerId, call)
        yield* offerPeerLink(database, peerComputerId, peerLink)
        yield* Effect.logInfo("A feed socket to a paired computer is open.", {
          peerComputerId,
          dialedHere: input.dialer === input.local,
        })
        yield* Queue.offer(pingNow, true)
        return true
      })
    const presenceNow = Effect.gen(function* () {
      const running =
        presenceFiber === null || presenceFiber.pollUnsafe() !== undefined
          ? yield* feedPresenceOf(database, pair).pipe(
              Effect.tap((presence) =>
                Ref.set(presenceHeld, Option.some(presence)),
              ),
              Effect.forkIn(connectionScope),
            )
          : presenceFiber
      presenceFiber = running
      const held = yield* Ref.get(presenceHeld)
      if (Option.isNone(held)) return yield* Fiber.join(running)
      const fresh = yield* Fiber.join(running).pipe(
        Effect.timeoutOption(PRESENCE_WAITED),
      )
      return Option.getOrElse(fresh, () => held.value)
    })
    const pingArmed = (armed: boolean) =>
      Effect.gen(function* () {
        if (redialing) return
        const shared = peerProtocolInUse(database, peerComputerId)
        if (
          input.dialer === input.local &&
          shared > input.agreed &&
          calls.size === 0 &&
          runAsks.size === 0
        ) {
          yield* Effect.logInfo(
            "This computer now shares a newer peer protocol with a paired computer than the one its feed socket opened at; it opens the socket again at that protocol.",
            { peerComputerId, opened: input.agreed, shared },
          )
          redialing = true
          yield* sendToPeer({ kind: "bye", reason: "duplicate" })
          yield* finish(null)
          return
        }
        const presence = yield* presenceNow
        yield* Ref.set(pinged, {
          at: yield* gatewayAwakeMillis,
          folders: [...presence.foldersNotOnDisk],
        })
        if (armed) {
          yield* Ref.set(pingedOnTime, yield* gatewayAwakeMillis)
          yield* Ref.set(
            pongDueAt,
            (yield* Clock.currentTimeMillis) + PONG_DUE_WITHIN_MILLIS,
          )
        }
        yield* sendToPeer({ kind: "ping", presence })
      })
    const ping = pingArmed(true)
    const probe = pingArmed(false)
    const pingContext = yield* Effect.context<Effect.Services<typeof ping>>()
    const peerLink: PeerLink = {
      route: input.route,
      ping: probe.pipe(
        Effect.provide(pingContext),
        Effect.ignore,
        Effect.forkIn(connectionScope),
        Effect.asVoid,
      ),
      closed: Deferred.await(closed).pipe(Effect.asVoid),
    }
    const proved = (authorization: string) =>
      Effect.gen(function* () {
        const checked = yield* remoteAuthOf(pair, authorization).pipe(
          Effect.result,
        )
        if (Result.isFailure(checked)) {
          if (remoteAuth !== null) {
            yield* Effect.logInfo(
              "A paired computer proved itself again on its feed socket, but this computer could not read its store to check the proof; it keeps the socket on the proof it checked before and checks the next one.",
              {
                peerComputerId,
                cause: Cause.pretty(Cause.fail(checked.failure)),
              },
            )
            return null
          }
          yield* Effect.logWarning(
            "A paired computer's feed socket could not be checked, because this computer could not read its store; this computer closes it and the computer dials again.",
            {
              peerComputerId,
              cause: Cause.pretty(Cause.fail(checked.failure)),
            },
          )
          yield* finish(null)
          return null
        }
        const authorized = checked.success
        if (
          remoteAuth !== null &&
          authorized?.computerId === remoteAuth.computerId
        ) {
          remoteAuth = authorized
          return null
        }
        if (
          authorized === null &&
          (yield* refusedPerson(pair.personId)) !== null
        ) {
          yield* Effect.logInfo(
            "A paired computer's person has no access here any more; this computer tells it so and closes the socket.",
            { peerComputerId },
          )
          yield* sendToPeer({ kind: "bye", reason: "refused" })
          yield* finish("refused")
          return null
        }
        if (authorized === null) {
          yield* Effect.logWarning(
            "A paired computer's feed socket did not prove which computer answered; this computer closes it.",
            { peerComputerId },
          )
          yield* finish(null)
          return null
        }
        if (remoteAuth !== null) {
          yield* finish(null)
          return null
        }
        return authorized
      })
    const handle = (frame: FleetFeedSocketFrame) =>
      Effect.gen(function* () {
        yield* heardFrame
        if (remoteAuth !== null) yield* heardOnSocket
        switch (frame.kind) {
          case "hello": {
            if (remoteAuth !== null) {
              yield* Queue.offer(
                aside,
                proved(frame.authorization).pipe(Effect.asVoid),
              )
              return
            }
            const authorized = yield* proved(frame.authorization)
            if (authorized === null) return
            yield* heardOnHello(database, peerComputerId, frame.protocol)
            yield* opened(authorized)
            return
          }
          case "follow": {
            if (remoteAuth === null) return
            const followed = standInsOf(database)
            const was = followed.get(pair.pairId) === id
            const standIn = frame.request.standIn === true
            if (standIn) followed.set(pair.pairId, id)
            else if (was) followed.delete(pair.pairId)
            if (was !== standIn)
              yield* PubSub.publish(yield* announcedOf(database), pair.pairId)
            yield* FiberHandle.run(serving, serve(frame.request))
            return
          }
          case "ack": {
            const ack = yield* Ref.updateAndGet(
              lastAck,
              (last): HeardAck => ({
                exchangeId: frame.exchangeId,
                count:
                  last.exchangeId === frame.exchangeId ? last.count + 1 : 1,
                ...(frame.holds === undefined ? {} : { holds: frame.holds }),
              }),
            )
            yield* PubSub.publish(acks, ack)
            return
          }
          case "page": {
            if (remoteAuth === null) return
            yield* Queue.offer(pages, frame.answer)
            return
          }
          case "ping": {
            if (remoteAuth === null) return
            yield* sendToPeer({
              kind: "pong",
              instance: yield* ownGatewayInstance,
            })
            yield* Queue.offer(
              aside,
              heardFeedPing(database, { pair, presence: frame.presence }),
            )
            return
          }
          case "pong": {
            const sent = yield* Ref.get(pinged)
            yield* Queue.offer(
              aside,
              heardFeedPong(database, {
                pair,
                instance: frame.instance,
                pingedAt: sent.at,
                sentFolders: sent.folders,
              }),
            )
            return
          }
          case "run-ask": {
            if (remoteAuth === null) return
            const answerer = runAskAnswerers.get(database.db)
            if (answerer === undefined) {
              yield* sendToPeer({
                kind: "run-answer",
                askId: frame.askId,
                granted: false,
              })
              return
            }
            yield* answerer({
              asker: peerComputerId,
              personId: pair.personId,
              taskId: frame.taskId,
              run: frame.run,
            }).pipe(
              Effect.flatMap((granted) =>
                sendToPeer({
                  kind: "run-answer",
                  askId: frame.askId,
                  granted,
                }),
              ),
              Effect.forkIn(connectionScope),
            )
            return
          }
          case "run-answer": {
            const waiting = runAsks.get(frame.askId)
            if (waiting !== undefined)
              yield* Deferred.succeed(waiting, frame.granted)
            return
          }
          case "call": {
            if (remoteAuth === null) return
            yield* answerCall(frame).pipe(Effect.forkIn(connectionScope))
            return
          }
          case "reply": {
            const waiting = calls.get(frame.callId)
            const body = Base64.decode(frame.body)
            if (waiting !== undefined && body._tag === "Success")
              yield* Deferred.succeed(waiting, {
                status: frame.status,
                headers: frame.headers,
                body: body.success,
              })
            return
          }
          case "member-refusal":
          case "member-refusal-cleared": {
            const hearer = memberRefusalHearers.get(database.db)
            if (hearer !== undefined)
              yield* Queue.offer(
                aside,
                hearer({
                  fromComputerId: peerComputerId,
                  personId: pair.personId,
                  frame,
                }),
              )
            return
          }
          case "bye": {
            if (frame.reason === "unserved")
              yield* Effect.logInfo(
                "A paired computer could not serve this computer's feed and closed the socket; this computer connects again and asks from where it stopped.",
                { peerComputerId },
              )
            if (frame.reason === "stopping") {
              const availability =
                yield* Effect.serviceOption(ComputerAvailability)
              if (Option.isSome(availability))
                yield* availability.value.goingAway(peerComputerId)
              yield* Effect.logInfo(
                "A paired computer said it is stopping; it shows as away at once.",
                { peerComputerId },
              )
            }
            yield* finish(frame.reason)
            return
          }
        }
      })
    const reading = Effect.gen(function* () {
      for (;;) {
        const text = yield* Queue.take(input.frames)
        const parsed = parseFrame(text)
        const frame = Option.isSome(parsed)
          ? yield* decodeFrame(
              pageWithHeldContexts(parsed.value, contextsHeld),
              input.agreed,
            ).pipe(Effect.option)
          : Option.none()
        if (Option.isSome(parsed) && Option.isSome(frame)) {
          if (frame.value.kind === "member-refusal") {
            const received = Option.getOrUndefined(
              decodeReceivedJson(parsed.value),
            )?.statement
            if (received !== undefined)
              keepStatementAsReceived(frame.value.statement, received)
          }
          yield* handle(frame.value)
          continue
        }
        const unread = Option.flatMap(parsed, decodeUnreadFrame)
        if (
          remoteAuth !== null &&
          Option.isSome(unread) &&
          !FLEET_FEED_SOCKET_FRAME_KINDS.includes(unread.value.kind)
        ) {
          yield* heardFrame
          if (
            !skippedKinds.has(unread.value.kind) &&
            skippedKinds.size < SKIPPED_FRAME_KINDS_NAMED
          ) {
            skippedKinds.add(unread.value.kind)
            yield* Effect.logInfo(
              "A paired computer sent a kind of feed socket frame this computer does not know, as a newer Outer does; this computer skips it and the socket stays open.",
              { peerComputerId, kind: unread.value.kind },
            )
          } else if (
            !skippedKinds.has(unread.value.kind) &&
            !skippedMoreKinds
          ) {
            skippedMoreKinds = true
            yield* Effect.logInfo(
              "A paired computer sent more kinds of feed socket frame this computer does not know; this computer skips them too without naming each.",
              { peerComputerId, named: SKIPPED_FRAME_KINDS_NAMED },
            )
          }
          continue
        }
        const call = Option.getOrUndefined(unread)
        if (
          remoteAuth !== null &&
          call?.kind === "call" &&
          call.callId !== undefined &&
          call.path !== undefined &&
          !isFeedCallPath(call.path)
        ) {
          yield* heardFrame
          yield* answerUnknownCall({
            callId: call.callId,
            path: call.path,
            headers: call.headers ?? {},
          })
          continue
        }
        yield* Effect.logWarning(
          "A paired computer sent a feed socket frame this computer does not read; it closes the socket and waits longer before the next one.",
          {
            peerComputerId,
            kind: Option.isSome(unread) ? unread.value.kind : null,
            beforeProof: remoteAuth === null,
          },
        )
        yield* waitAfterUnreadable(database, pair.pairId)
        return yield* finish(null)
      }
    })
    const asideWork = Effect.gen(function* () {
      for (;;) {
        const work = yield* Queue.take(aside)
        yield* work.pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning(
                  "What a paired computer said over its feed socket could not be taken in; the socket stays open.",
                  { peerComputerId, cause: Cause.pretty(cause) },
                ),
          ),
        )
      }
    })
    let pingWanted = false
    const watching = Effect.gen(function* () {
      for (;;) {
        const silentIn =
          (yield* Ref.get(lastFrameAt)) +
          SOCKET_SILENT_AFTER_MILLIS +
          1 -
          (yield* Clock.currentTimeMillis)
        const pingIn =
          remoteAuth === null
            ? FLEET_FEED_SOCKET_PING_EVERY_MILLIS
            : (yield* Ref.get(pingedOnTime)) +
              FLEET_FEED_SOCKET_PING_EVERY_MILLIS -
              (yield* gatewayAwakeMillis)
        const pongIn =
          (yield* Ref.get(pongDueAt)) - (yield* Clock.currentTimeMillis)
        const proofIn =
          (yield* Ref.get(proofSentAt)) +
          PROOF_RENEWED_AFTER_MILLIS -
          (yield* Clock.currentTimeMillis)
        const sleepFor = Math.max(
          0,
          Math.min(silentIn, pingIn, pongIn, proofIn),
        )
        const wakeAt = (yield* Clock.currentTimeMillis) + sleepFor
        const woke = yield* Effect.raceFirst(
          Effect.raceFirst(
            Effect.sleep(Duration.millis(sleepFor)).pipe(Effect.as("due")),
            Queue.take(pingNow).pipe(Effect.as("ping")),
          ),
          gatewayStandsDown.pipe(Effect.as("stood-down")),
        )
        if (woke === "stood-down") return yield* finish(null)
        if (woke === "ping") pingWanted = true
        const now = yield* Clock.currentTimeMillis
        const late = now - wakeAt
        if (late > STALLED_WAKE_MILLIS) {
          yield* Ref.update(lastFrameAt, (at) => at + late)
          yield* Ref.update(pongDueAt, (at) => at + late)
          continue
        }
        const silent = now - (yield* Ref.get(lastFrameAt))
        if (
          silent > SOCKET_SILENT_AFTER_MILLIS ||
          now >= (yield* Ref.get(pongDueAt))
        ) {
          yield* Effect.logInfo(
            "A paired computer's feed socket went silent; this computer closes it and connects again.",
            { peerComputerId, silentMillis: silent },
          )
          return yield* finish("silent")
        }
        if (
          remoteAuth !== null &&
          now - (yield* Ref.get(proofSentAt)) >= PROOF_RENEWED_AFTER_MILLIS
        ) {
          yield* Ref.set(proofSentAt, now)
          yield* Queue.offer(aside, sendProof.pipe(Effect.asVoid))
        }
        if (
          remoteAuth !== null &&
          (pingWanted ||
            (yield* gatewayAwakeMillis) - (yield* Ref.get(pingedOnTime)) >=
              FLEET_FEED_SOCKET_PING_EVERY_MILLIS)
        ) {
          pingWanted = false
          yield* ping
        }
      }
    })
    const unpaired = Effect.gen(function* () {
      const pairings = yield* OuterComputerPairingRepository
      const changes = yield* PubSub.subscribe(yield* openFleetChanges(database))
      for (;;) {
        const change = yield* PubSub.take(changes)
        if (change !== "paired") continue
        const current = yield* pairings
          .getPairedComputerByPairId(pair.pairId)
          .pipe(Effect.orElseSucceed(() => null))
        if (
          current === null ||
          current.status !== "active" ||
          current.revokedAt !== null
        ) {
          yield* sendToPeer({ kind: "bye", reason: "unpaired" })
          return yield* finish("unpaired")
        }
      }
    })
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* Effect.logInfo("A feed socket to a paired computer closed.", {
          peerComputerId,
          dialedHere: input.dialer === input.local,
          reason: closedReason,
        })
        if (yield* gatewayIsStopping)
          yield* sendToPeer({ kind: "bye", reason: "stopping" })
        yield* withdrawFeedCaller(database, peerComputerId, call)
        yield* withdrawPeerLink(database, peerComputerId, peerLink)
        yield* unregister(database, held)
        yield* finish(null)
        if (input.ready !== undefined)
          yield* Deferred.fail(
            input.ready,
            new FeedSocketUnavailable({
              message: "The feed socket closed before it opened.",
            }),
          )
        yield* link.close
      }),
    )
    if (remoteAuth !== null) {
      if (!(yield* sendProof)) return
      if (!(yield* opened(remoteAuth))) return
    }
    yield* Effect.raceFirst(
      Effect.raceFirst(reading, Effect.raceFirst(watching, asideWork)),
      Effect.raceFirst(
        unpaired,
        Effect.raceFirst(Deferred.await(closed), Deferred.await(input.ended)),
      ),
    ).pipe(Effect.ignore)
  }).pipe(Effect.scoped)

export const acceptFeedSocket = (input: {
  readonly pair: FeedSocketPair
  readonly auth: GatewayAuthContext
  readonly local: string
  readonly agreed: number
  readonly link: FeedLink
  readonly frames: Queue.Queue<string>
  readonly ended: Deferred.Deferred<void>
}) =>
  runConnection({
    pair: input.pair,
    local: input.local,
    dialer: input.pair.peer.computerId,
    route: null,
    agreed: input.agreed,
    link: input.link,
    frames: input.frames,
    ended: input.ended,
    remoteAuth: input.auth,
  })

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

const openSocket = (input: {
  readonly target: PeerTarget
  readonly authorization: string
  readonly protocol: Readonly<Record<string, string>>
  readonly frames: Queue.Queue<string>
  readonly ended: Deferred.Deferred<void>
}) =>
  Effect.callback<FeedLink, PeerTransportFailed | FeedSocketAnswered>(
    (resume) => {
      const url = new URL(FLEET_FACT_SYNC_FEED_PATH, input.target.origin)
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
      const SignedWebSocket = WebSocket
      if (!takesHeaders(SignedWebSocket))
        return Effect.sync(() =>
          resume(
            Effect.fail(
              new PeerTransportFailed({
                reason: "This runtime opens no signed sockets.",
              }),
            ),
          ),
        )
      const socket = new SignedWebSocket(url, {
        headers: { authorization: input.authorization, ...input.protocol },
        ...peerConnectOptions(input.target),
      })
      let decided = false
      let failure: string | undefined
      const link: FeedLink = {
        send: (text) =>
          Effect.sync(() => {
            if (socket.readyState === WebSocket.OPEN) socket.send(text)
          }),
        close: Effect.sync(() => {
          if (
            socket.readyState === WebSocket.OPEN ||
            socket.readyState === WebSocket.CONNECTING
          )
            socket.close(1000)
        }),
      }
      const timer = setTimeout(() => {
        if (decided) return
        decided = true
        socket.close()
        resume(
          Effect.fail(
            new PeerTransportFailed({
              reason: `${input.target.origin}: no answer in ${SOCKET_OPENS_WITHIN_MILLIS / 1000} s`,
            }),
          ),
        )
      }, SOCKET_OPENS_WITHIN_MILLIS)
      socket.addEventListener("open", () => {
        if (decided) return
        decided = true
        clearTimeout(timer)
        resume(Effect.succeed(link))
      })
      socket.addEventListener("message", (event) => {
        if (typeof event.data === "string")
          Queue.offerUnsafe(input.frames, event.data)
      })
      socket.addEventListener("error", (event) => {
        if (event instanceof ErrorEvent) failure = event.message
      })
      socket.addEventListener("close", () => {
        Deferred.doneUnsafe(input.ended, Effect.void)
        if (decided) return
        decided = true
        clearTimeout(timer)
        const status = ANSWERED_STATUS.exec(failure ?? "")?.[1]
        resume(
          Effect.fail(
            status === undefined
              ? new PeerTransportFailed({
                  reason: `${input.target.origin}: ${failure ?? "the connection closed"}`,
                })
              : new FeedSocketAnswered({ status: Number(status) }),
          ),
        )
      })
      return Effect.sync(() => {
        clearTimeout(timer)
        if (!decided) socket.close()
      })
    },
  )

export const FEED_SOCKET_WAITING = "feed_socket_waiting"
export const FEED_SOCKET_WAITING_STATUS = 503

const FeedSocketWaitingSchema = Schema.Struct({
  code: Schema.Literal(FEED_SOCKET_WAITING),
  message: Schema.String,
})

export const encodeFeedSocketWaiting = Schema.encodeEffect(
  Schema.fromJsonString(FeedSocketWaitingSchema),
)

const decodeFeedSocketWaiting = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ code: Schema.Literal(FEED_SOCKET_WAITING) }),
  ),
)

class FeedSocketAnswered extends Data.TaggedError("FeedSocketAnswered")<{
  readonly status: number
}> {}

const heardRefusal = (pair: FeedSocketPair, status: number) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const peerDial = yield* PeerDial
    const http = yield* HttpClient.HttpClient
    const authorization = yield* (yield* ComputerKeyService).authorization(pair)
    const agreed = peerProtocolInUse(database, pair.peer.computerId)
    const response = yield* peerDial.execute(
      http,
      pair,
      HttpClientRequest.get(FLEET_FACT_SYNC_FEED_PATH, {
        headers: {
          ...peerProtocolHeaders(agreed),
          authorization,
        },
      }),
      { eachRouteWithin: "5 seconds" },
    )
    const text = yield* response.text
    yield* heardPeerProtocol({
      database,
      peerComputerId: pair.peer.computerId,
      status: response.status,
      headers: response.headers,
      body: Effect.succeed(text),
    })
    if (
      response.status === FEED_SOCKET_WAITING_STATUS &&
      Option.isSome(decodeFeedSocketWaiting(text))
    )
      return {
        said: `asks this computer to wait before it opens a new feed socket`,
        waitMillis:
          Math.max(1, Number(response.headers["retry-after"] ?? "") || 1) *
          1000,
      }
    if (response.status !== 403) return { said: `answered ${status}` }
    const member = yield* decodeMemberRefusal(text, agreed).pipe(Effect.option)
    if (Option.isNone(member)) return { said: "answered 403" }
    keepStatementsAsReceived(member.value.statements ?? [], text)
    yield* heardMemberRefused({
      database,
      answeringComputerId: pair.peer.computerId,
      code: member.value.code,
      statements: member.value.statements ?? [],
    })
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    if (Option.isSome(availability))
      yield* availability.value.answeredRefusing(pair.peer.computerId)
    return { said: `refused this person's access (${member.value.code})` }
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.orElseSucceed(() => ({ said: `answered ${status}` })),
  )

export const dialFeedSocket = (input: {
  readonly pair: FeedSocketPair
  readonly local: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const peerDial = yield* PeerDial
    const { pair } = input
    if (!peerDial.known(pair))
      return yield* new FeedSocketUnavailable({
        message: "This computer knows no address for the computer it follows.",
      })
    const authorization = yield* (yield* ComputerKeyService)
      .authorization(pair)
      .pipe(
        Effect.mapError(
          () =>
            new FeedSocketUnavailable({
              message: "This computer could not sign its feed socket.",
            }),
        ),
      )
    const frames = yield* Queue.unbounded<string>()
    const ended = yield* Deferred.make<void>()
    const agreed = peerProtocolInUse(database, pair.peer.computerId)
    const opened = yield* peerDial
      .attempt(pair, (target) =>
        openSocket({
          target,
          authorization,
          protocol: peerProtocolHeaders(agreed),
          frames,
          ended,
        }).pipe(Effect.map((link) => ({ link, route: peerRouteKey(target) }))),
      )
      .pipe(Effect.result)
    if (opened._tag === "Failure") {
      const failure = opened.failure
      if (!(failure instanceof FeedSocketAnswered))
        return yield* new FeedSocketUnavailable({ message: failure.message })
      const heard = yield* heardRefusal(pair, failure.status)
      return yield* new FeedSocketUnavailable({
        message: `The followed computer ${heard.said}.`,
        ...("waitMillis" in heard && heard.waitMillis !== undefined
          ? { waitMillis: heard.waitMillis }
          : {}),
      })
    }
    const ready = yield* Deferred.make<FeedConnection, FeedSocketUnavailable>()
    yield* runConnection({
      pair,
      local: input.local,
      dialer: input.local,
      route: opened.success.route,
      agreed,
      link: opened.success.link,
      frames,
      ended,
      remoteAuth: null,
      ready,
    }).pipe(
      Effect.tapCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("A feed socket this computer opened stopped.", {
              peerComputerId: pair.peer.computerId,
              cause: Cause.pretty(cause),
            }),
      ),
      Effect.forkScoped,
    )
    return yield* Deferred.await(ready).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(SOCKET_OPENS_WITHIN_MILLIS),
        orElse: () =>
          Effect.fail(
            new FeedSocketUnavailable({
              message: "The followed computer did not prove itself in time.",
            }),
          ),
      }),
    )
  })
