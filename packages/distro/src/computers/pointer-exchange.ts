import {
  type ComputerKeyApi,
  ComputerKeyService,
} from "#outer/computers/computer-key"
import type { ComputerPointerPublishRequest } from "@outer/gate/contracts/computer-pairing"
import type { GatewayPointerDocument } from "@outer/gate/host"
import { GATEWAY_POINTER_STALE } from "@outer/gate/substrate"
import { Effect, Context as EffectContext, Layer } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  atAgreedPeerProtocol,
  heardPeerProtocol,
  peerProtocolHeaders,
} from "#outer/fleet/peer-protocol"
import { peerWireForOlder } from "@outer/gate/contracts/peer-wire"
import { PeerDial, type PeerDialApi } from "#outer/fleet/peer-dial"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import {
  OuterComputerPairingRepository,
  type OuterComputerPairingRepositoryApi,
} from "#outer/computers/pairing-repository"

export type OuterGatewayPointerExchangeResult = {
  readonly pairId: string
  readonly peerComputerId: string
  readonly status: "published" | "stale" | "skipped" | "failed"
  readonly statusCode?: number
  readonly message?: string
}

type OuterGatewayPointerExchangeServiceApi = {
  readonly publishLocalPointerToPeers: (
    pointer: GatewayPointerDocument,
    except?: ReadonlySet<string>,
  ) => Effect.Effect<ReadonlyArray<OuterGatewayPointerExchangeResult>>
}

export class OuterGatewayPointerExchangeService extends EffectContext.Service<
  OuterGatewayPointerExchangeService,
  OuterGatewayPointerExchangeServiceApi
>()("@outer/distro/OuterGatewayPointerExchangeService") {}

const POINTER_PATH = "/gateway/v1/computers/pointer"

function publishToPeer(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly peer: GatewayPairedComputer
  readonly pointer: GatewayPointerDocument
  readonly token: string
  readonly http: HttpClient.HttpClient
  readonly peerDial: PeerDialApi
}) {
  return atAgreedPeerProtocol(
    input.database,
    input.peer.peer.computerId,
    (agreed) =>
      Effect.gen(function* () {
        const body: ComputerPointerPublishRequest = { pointer: input.pointer }
        const request = yield* HttpClientRequest.bodyJson(
          peerWireForOlder("computer-pointer.request", agreed, body),
        )(
          HttpClientRequest.put(POINTER_PATH, {
            headers: {
              ...peerProtocolHeaders(agreed),
              authorization: input.token,
              "content-type": "application/json",
            },
          }),
        )
        const response = yield* input.peerDial.execute(
          input.http,
          input.peer,
          request,
        )
        const text = yield* response.text.pipe(
          Effect.catch(() => Effect.succeed("")),
        )
        yield* heardPeerProtocol({
          database: input.database,
          peerComputerId: input.peer.peer.computerId,
          status: response.status,
          headers: response.headers,
          body: Effect.succeed(text),
        })
        if (response.status >= 200 && response.status < 300) {
          return {
            pairId: input.peer.pairId,
            peerComputerId: input.peer.peer.computerId,
            status: "published",
            statusCode: response.status,
          } satisfies OuterGatewayPointerExchangeResult
        }
        if (response.status === 400 && text.includes(GATEWAY_POINTER_STALE)) {
          return {
            pairId: input.peer.pairId,
            peerComputerId: input.peer.peer.computerId,
            status: "stale",
            statusCode: response.status,
            message: text,
          } satisfies OuterGatewayPointerExchangeResult
        }
        return {
          pairId: input.peer.pairId,
          peerComputerId: input.peer.peer.computerId,
          status: "failed",
          statusCode: response.status,
          message: text,
        } satisfies OuterGatewayPointerExchangeResult
      }),
  ).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        pairId: input.peer.pairId,
        peerComputerId: input.peer.peer.computerId,
        status: "failed",
        message: String(error),
      } satisfies OuterGatewayPointerExchangeResult),
    ),
  )
}

function makeOuterGatewayPointerExchangeService(input: {
  readonly repository: Pick<
    OuterComputerPairingRepositoryApi,
    "listActivePairedComputers"
  >
  readonly computerKey: Pick<ComputerKeyApi, "authorization">
  readonly http: HttpClient.HttpClient
  readonly database: SqliteGatewayDatabaseService
  readonly peerDial: PeerDialApi
}): OuterGatewayPointerExchangeServiceApi {
  return OuterGatewayPointerExchangeService.of({
    publishLocalPointerToPeers: (pointer, except) =>
      Effect.gen(function* () {
        const peers =
          (yield* input.repository.listActivePairedComputers()).filter(
            (peer) => except?.has(peer.pairId) !== true,
          )
        return yield* Effect.forEach(
          peers,
          (peer) =>
            Effect.gen(function* () {
              if (!input.peerDial.known(peer)) {
                return {
                  pairId: peer.pairId,
                  peerComputerId: peer.peer.computerId,
                  status: "skipped",
                  message: "paired computer has told this computer no address",
                } satisfies OuterGatewayPointerExchangeResult
              }
              const token = yield* input.computerKey.authorization(peer)
              return yield* publishToPeer({
                database: input.database,
                peer,
                pointer,
                token: token,
                http: input.http,
                peerDial: input.peerDial,
              })
            }).pipe(
              Effect.catch((cause) =>
                Effect.logError(
                  "Pointer connectivity publication failed.",
                  cause,
                ).pipe(
                  Effect.as({
                    pairId: peer.pairId,
                    peerComputerId: peer.peer.computerId,
                    status: "failed",
                    message: "The pointer could not be published to this peer.",
                  } satisfies OuterGatewayPointerExchangeResult),
                ),
              ),
            ),
          { concurrency: 4 },
        )
      }),
  })
}

export const outerGatewayPointerExchangeServiceLayer = Layer.effect(
  OuterGatewayPointerExchangeService,
  Effect.gen(function* () {
    const repository = yield* OuterComputerPairingRepository
    const computerKey = yield* ComputerKeyService
    const http = yield* HttpClient.HttpClient
    const database = yield* SqliteGatewayDatabase
    return makeOuterGatewayPointerExchangeService({
      repository,
      computerKey,
      http,
      database,
      peerDial: yield* PeerDial,
    })
  }),
)
