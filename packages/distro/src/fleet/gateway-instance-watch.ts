import {
  FLEET_FACT_SYNC_REQUEST_MAX_BYTES,
  type FleetInstancePresence,
} from "@outer/gate/contracts/fleet-fact-sync"
import { decodePeerAnswerText } from "@outer/gate/contracts/peer-wire"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { ByteSize, Cause, Clock, Effect, Option } from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpIncomingMessage,
} from "effect/http"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import {
  gatewayInstanceWatchOf,
  gatewayInstanceWatched,
  gatewayStoodDown,
  ownGatewayInstance,
} from "#outer/fleet/gateway-instance"
import { askInstance } from "#outer/fleet/gateway-instance-proof"
import { PeerDial } from "#outer/fleet/peer-dial"
import { makePeerRetries, type PeerRetries } from "#outer/fleet/peer-retry"
import {
  atAgreedPeerProtocol,
  heardPeerProtocol,
  peerProtocolHeaders,
} from "#outer/fleet/peer-protocol"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"

const decode = decodePeerAnswerText("fact-sync.instance.response")

const exchange = (pair: GatewayPairedComputer) =>
  Effect.gen(function* () {
    const dial = yield* PeerDial
    if (!dial.known(pair)) return false
    const database = yield* SqliteGatewayDatabase
    const computer = pair.peer.computerId
    return yield* atAgreedPeerProtocol(database, computer, (agreed) =>
      Effect.gen(function* () {
        const presence: FleetInstancePresence = {
          ...(yield* (yield* ComputerAvailability).presenceFor(computer)),
          instance: yield* ownGatewayInstance,
          twins: null,
          watch: yield* gatewayInstanceWatchOf(computer),
        }
        const proof = yield* askInstance(pair, presence)
        const request = yield* HttpClientRequest.bodyJson(presence)(
          HttpClientRequest.post("/gateway/v1/computers/fact-sync/instance", {
            headers: {
              ...peerProtocolHeaders(agreed),
              ...proof.headers,
              authorization: yield* (yield* ComputerKeyService).authorization(
                pair,
              ),
              "accept-encoding": "identity",
            },
          }),
        )
        const response = yield* dial
          .execute(yield* HttpClient.HttpClient, pair, request, {
            eachRouteWithin: "2 seconds",
          })
          .pipe(
            Effect.provideService(FetchHttpClient.RequestInit, {
              redirect: "manual",
              credentials: "omit",
              cache: "no-store",
            }),
          )
        const text = yield* response.text.pipe(
          Effect.provideService(
            HttpIncomingMessage.MaxBodySize,
            ByteSize.bytes(FLEET_FACT_SYNC_REQUEST_MAX_BYTES),
          ),
        )
        yield* heardPeerProtocol({
          database,
          peerComputerId: computer,
          status: response.status,
          headers: response.headers,
          body: Effect.succeed(text),
        })
        if (response.status !== 200) return false
        const reply = yield* decode(text, agreed)
        const active =
          yield* (yield* OuterComputerPairingRepository).getPairedComputerByPairId(
            pair.pairId,
          )
        if (
          active === null ||
          active.status !== "active" ||
          active.revokedAt !== null ||
          active.peer.computerId !== computer ||
          active.peerKey.keyId !== pair.peerKey.keyId
        )
          return false
        return yield* proof.accept(response.headers, reply.data)
      }),
    )
  }).pipe(
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => false),
  )

const WITNESS_ROTATION_MS = 120_000

const round = (retries: PeerRetries) =>
  Effect.gen(function* () {
    const dial = yield* PeerDial
    const pairs =
      yield* (yield* OuterComputerPairingRepository).listActivePairedComputers()
    const now = yield* Clock.currentTimeMillis
    const window = Math.floor(now / WITNESS_ROTATION_MS)
    const active = pairs.filter(
      (pair) => pair.status === "active" && pair.revokedAt === null,
    )
    retries.keepOnly(new Set(active.map((pair) => pair.pairId)))
    for (const personId of new Set(active.map((pair) => pair.personId))) {
      const peers = active.filter((pair) => pair.personId === personId)
      peers.sort((a, b) =>
        a.peer.computerId < b.peer.computerId
          ? -1
          : a.peer.computerId > b.peer.computerId
            ? 1
            : 0,
      )
      const first = window % peers.length
      for (const pair of [...peers.slice(first), ...peers.slice(0, first)]) {
        if (Option.isSome(gatewayStoodDown())) return
        const checkAt = yield* Clock.currentTimeMillis
        if (
          !retries.due(
            pair.pairId,
            checkAt,
            dial.standing(pair.pairId).answeredAt,
          )
        )
          continue
        if (yield* exchange(pair)) {
          retries.succeeded(pair.pairId)
          break
        }
        retries.failed(pair.pairId, yield* Clock.currentTimeMillis)
      }
    }
  })

export const startGatewayInstanceWatch = Effect.gen(function* () {
  yield* ownGatewayInstance
  const retries = makePeerRetries()
  yield* Effect.gen(function* () {
    while (Option.isNone(gatewayStoodDown())) {
      yield* round(retries).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "This computer could not check for another running copy.",
                { cause: Cause.pretty(cause) },
              ),
        ),
      )
      yield* Effect.sleep(
        (yield* gatewayInstanceWatched) ? "5 seconds" : "15 seconds",
      )
    }
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    afterGatewayStarted,
    Effect.forkScoped,
  )
})
