import {
  FLEET_FEED_SOCKET_CALL_PATHS,
  FLEET_FEED_SOCKET_CALL_HEADERS_MAX,
} from "@outer/gate/contracts/fleet-fact-sync"
import { PEER_CALL_UNKNOWN_STATUS } from "@outer/gate/contracts/computer-pairing"
import { decodePeerMessageTextOption } from "@outer/gate/contracts/peer-wire"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { HttpClientResponse } from "effect/http"
import type { HttpClientRequest } from "effect/http"

export type FeedCallPath = (typeof FLEET_FEED_SOCKET_CALL_PATHS)[number]

const decodeCallUnknown = decodePeerMessageTextOption("peer-call.unknown")

const unknownOverSocket = (answer: FeedCallAnswer, call: FeedCall) =>
  answer.status === PEER_CALL_UNKNOWN_STATUS &&
  Option.exists(
    decodeCallUnknown(
      new TextDecoder().decode(answer.body),
      askedPeerProtocol(call.headers),
    ),
    (unknown) => unknown.call === call.path,
  )

export type FeedCall = {
  readonly path: FeedCallPath
  readonly headers: Readonly<Record<string, string>>
  readonly body: Uint8Array
}

export type FeedCallAnswer = {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: Uint8Array
}

export type FeedCaller = (
  call: FeedCall,
) => Effect.Effect<Option.Option<FeedCallAnswer>>

export type FeedCallAnswerer = (
  call: FeedCall & { readonly peerComputerId: string },
) => Effect.Effect<FeedCallAnswer>

const CARRIED_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "content-type",
  "content-encoding",
  "accept-encoding",
  "outer-peer-protocol",
  "outer-peer-protocol-range",
])

const callers = new WeakMap<object, Map<string, FeedCaller>>()
const answerers = new WeakMap<object, FeedCallAnswerer>()

const callersOf = (database: SqliteGatewayDatabaseService) => {
  const known = callers.get(database.db)
  if (known !== undefined) return known
  const made = new Map<string, FeedCaller>()
  callers.set(database.db, made)
  return made
}

export const offerFeedCaller = (
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
  caller: FeedCaller,
) =>
  Effect.sync(() => {
    callersOf(database).set(peerComputerId, caller)
  })

export const withdrawFeedCaller = (
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
  caller: FeedCaller,
) =>
  Effect.sync(() => {
    const held = callersOf(database)
    if (held.get(peerComputerId) === caller) held.delete(peerComputerId)
  })

export const answerFeedCallsWith = (
  database: SqliteGatewayDatabaseService,
  answerer: FeedCallAnswerer,
) =>
  Effect.sync(() => {
    if (!answerers.has(database.db)) answerers.set(database.db, answerer)
  })

export const feedCallAnswererOf = (database: SqliteGatewayDatabaseService) =>
  Option.fromNullishOr(answerers.get(database.db))

export const isFeedCallPath = (path: string): path is FeedCallPath =>
  FLEET_FEED_SOCKET_CALL_PATHS.some((known) => known === path)

export const carriedFeedCallHeaders = (
  headers: Readonly<Record<string, string>>,
) =>
  Object.fromEntries(
    Object.entries(headers)
      .filter(([name]) => CARRIED_HEADERS.has(name.toLowerCase()))
      .slice(0, FLEET_FEED_SOCKET_CALL_HEADERS_MAX),
  )

const callOverFeedSocket = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly peerComputerId: string
  readonly request: HttpClientRequest.HttpClientRequest
}) =>
  Effect.gen(function* () {
    const none = Option.none<HttpClientResponse.HttpClientResponse>()
    const caller = callersOf(input.database).get(input.peerComputerId)
    if (caller === undefined) return none
    const path = new URL(input.request.url, "http://peer.invalid").pathname
    if (input.request.method !== "POST" || !isFeedCallPath(path)) return none
    const body = input.request.body
    const bytes =
      body._tag === "Uint8Array"
        ? body.body
        : body._tag === "Empty"
          ? new Uint8Array(0)
          : undefined
    if (bytes === undefined) return none
    const headers = carriedFeedCallHeaders({
      ...input.request.headers,
      ...(body._tag === "Uint8Array"
        ? { "content-type": body.contentType }
        : {}),
    })
    const call: FeedCall = { path, headers, body: bytes }
    const answer = yield* caller(call)
    if (Option.isNone(answer) || unknownOverSocket(answer.value, call))
      return none
    return Option.some(
      HttpClientResponse.fromWeb(
        input.request,
        new Response(
          answer.value.status === 204 || answer.value.status === 304
            ? null
            : new Uint8Array(answer.value.body),
          {
            status: answer.value.status,
            headers: answer.value.headers,
          },
        ),
      ),
    )
  })

export const overFeedSocketOr = <E, R>(
  input: {
    readonly database: SqliteGatewayDatabaseService
    readonly peerComputerId: string
    readonly request: HttpClientRequest.HttpClientRequest
  },
  overHttp: Effect.Effect<HttpClientResponse.HttpClientResponse, E, R>,
) =>
  callOverFeedSocket(input).pipe(
    Effect.flatMap((answered) =>
      Option.isSome(answered) ? Effect.succeed(answered.value) : overHttp,
    ),
  )
