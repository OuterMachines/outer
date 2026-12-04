import { ComputerKeyService } from "#outer/computers/computer-key"
import {
  FLEET_REPLICA_BOOTSTRAP_VERSION,
  FleetReplicaBootstrapRequestSchema,
  type FleetReplicaBootstrapRequest,
  FleetSignedReplicaBootstrapSchema,
  FLEET_REPLICA_BOOTSTRAP_MAX_BYTES,
} from "@outer/gate/contracts/fleet-replica-bootstrap"
import type {
  FleetHeldStream,
  FleetHeldStreamRef,
} from "@outer/gate/contracts/fleet-fact"
import { Context, Data, Effect, Layer, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import {
  OuterComputerPairingRepository,
  pairingAuthority,
} from "#outer/computers/pairing-repository"
import { PeerDial } from "#outer/fleet/peer-dial"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  FleetFactRepository,
  pageFleetClosure,
} from "#outer/fleet/fact-repository"
import { FleetReplicaBootstrap } from "#outer/fleet/replica-bootstrap"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  fleetPeerBackpressure,
  retryFleetPeerBackpressure,
} from "#outer/fleet/peer-backpressure"
import {
  atAgreedPeerProtocol,
  askPeerProtocol,
  heardPeerProtocol,
  peerProtocolHeaders,
} from "#outer/fleet/peer-protocol"
import { peerWireForOlder } from "@outer/gate/contracts/peer-wire"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import * as Crypto from "@outer/utils/crypto"

export class FleetReplicaBootstrapClientError extends Data.TaggedError(
  "FleetReplicaBootstrapClientError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

const refuse = (message: string) =>
  Effect.fail(new FleetReplicaBootstrapClientError({ message }))
const makeFleetReplicaBootstrapClient = Effect.gen(function* () {
  const bootstrap = yield* FleetReplicaBootstrap
  const facts = yield* FleetFactRepository
  const pairings = yield* OuterComputerPairingRepository
  const local = yield* LocalComputerIdentity
  const computerKey = yield* ComputerKeyService
  const crypto = yield* Crypto.Crypto
  const http = yield* HttpClient.HttpClient
  const peerDial = yield* PeerDial
  const database = yield* SqliteGatewayDatabase
  type EnsureInput = Pick<
    FleetReplicaBootstrapRequest,
    "owner" | "space" | "ruleId"
  > & {
    readonly pairId: string
    readonly taskAuthority?: FleetReplicaBootstrapRequest["taskAuthority"]
  }
  const heldFor = (
    input: EnsureInput,
    streams: ReadonlyArray<FleetHeldStreamRef>,
  ) =>
    facts
      .readHeldStreams({
        owner: input.owner,
        spaceFolders: input.space.spaceId,
        streams,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new FleetReplicaBootstrapClientError({
              message:
                "This computer's held owner trust and Space folder history could not be read.",
              cause,
            }),
        ),
      )
  const page = (input: EnsureInput, held: ReadonlyArray<FleetHeldStream>) =>
    Effect.scoped(
      Effect.flatMap(
        pairings.getPairedComputerByPairId(input.pairId),
        (known) =>
          atAgreedPeerProtocol(
            database,
            known?.peer.computerId ?? "",
            (agreed) =>
              Effect.gen(function* () {
                const pair = yield* pairings.getPairedComputerByPairId(
                  input.pairId,
                )
                const computer = yield* local.current()
                if (
                  pair === null ||
                  pair.status !== "active" ||
                  pair.revokedAt !== null ||
                  pair.peer.computerId === computer.computerId
                )
                  return yield* refuse(
                    "Public replica bootstrap requires the actual distinct acknowledged issuer pairing.",
                  )
                if (!peerDial.known(pair))
                  return yield* refuse(
                    "The acknowledged issuer has no current transport endpoint.",
                  )
                yield* askPeerProtocol({
                  database,
                  peerComputerId: pair.peer.computerId,
                  localComputerId: computer.computerId,
                })
                const token = yield* computerKey.authorization(pair)
                const request = yield* Schema.decodeUnknownEffect(
                  FleetReplicaBootstrapRequestSchema,
                )({
                  schemaVersion: FLEET_REPLICA_BOOTSTRAP_VERSION,
                  requestId: yield* crypto.randomUUIDv4,
                  pairId: pair.pairId,
                  sourceComputer: computer,
                  targetComputer: pair.peer,
                  owner: input.owner,
                  space: input.space,
                  ruleId: input.ruleId,
                  ...(input.taskAuthority === undefined
                    ? {}
                    : { taskAuthority: input.taskAuthority }),
                  held,
                })
                const outbound = yield* HttpClientRequest.bodyJson(
                  peerWireForOlder(
                    "fact-sync.bootstrap.request",
                    agreed,
                    request,
                  ),
                )(
                  HttpClientRequest.post(
                    "/gateway/v1/computers/fact-sync/bootstrap",
                    {
                      headers: {
                        ...peerProtocolHeaders(agreed),
                        authorization: token,
                        "content-type": "application/json",
                        "accept-encoding": "identity",
                      },
                    },
                  ),
                )
                const response = yield* peerDial
                  .execute(http, pair, outbound)
                  .pipe(
                    Effect.provideService(FetchHttpClient.RequestInit, {
                      redirect: "manual",
                      credentials: "omit",
                      cache: "no-store",
                    }),
                  )
                yield* heardPeerProtocol({
                  database,
                  peerComputerId: pair.peer.computerId,
                  status: response.status,
                  headers: response.headers,
                  body: response.text,
                })
                if (response.status === 429)
                  return yield* fleetPeerBackpressure(
                    response.headers["retry-after"],
                  )
                if (
                  response.status !== 200 ||
                  (response.headers["content-encoding"] ?? "identity") !==
                    "identity"
                )
                  return yield* refuse(
                    "The issuer refused public bootstrap or returned unsupported response transport.",
                  )
                const bytes = yield* response.stream.pipe(
                  Stream.runFoldEffect(
                    () => new Uint8Array(0),
                    (prior, chunk) => {
                      if (
                        prior.byteLength + chunk.byteLength >
                        FLEET_REPLICA_BOOTSTRAP_MAX_BYTES
                      )
                        return refuse(
                          "Public bootstrap exceeded its wire bound.",
                        )
                      const merged = new Uint8Array(
                        prior.byteLength + chunk.byteLength,
                      )
                      merged.set(prior)
                      merged.set(chunk, prior.byteLength)
                      return Effect.succeed(merged)
                    },
                  ),
                )
                const text = yield* Effect.try(() =>
                  new TextDecoder("utf-8", { fatal: true }).decode(bytes),
                )
                const decoded = yield* Schema.decodeUnknownEffect(
                  Schema.fromJsonString(
                    Schema.Struct({
                      ok: Schema.Literal(true),
                      data: FleetSignedReplicaBootstrapSchema,
                    }),
                  ),
                  { onExcessProperty: "error" },
                )(text)
                const current = yield* pairings.getPairedComputerByPairId(
                  input.pairId,
                )
                if (
                  current === null ||
                  canonicalJson(pairingAuthority(current)) !==
                    canonicalJson(pairingAuthority(pair))
                )
                  return yield* refuse(
                    "The approved pairing changed while bootstrap was in flight.",
                  )
                const accepted = yield* bootstrap.accept({
                  request,
                  expectedPair: pair,
                  bootstrap: decoded.data,
                })
                return { ...accepted, bootstrap: decoded.data }
              }),
          ),
      ),
    ).pipe(
      retryFleetPeerBackpressure,
      Effect.timeout("30 seconds"),
      Effect.mapError((cause) =>
        cause instanceof FleetReplicaBootstrapClientError
          ? cause
          : new FleetReplicaBootstrapClientError({
              message:
                "The bounded authenticated public replica bootstrap did not complete.",
              cause,
            }),
      ),
    )
  return {
    ensure: (input: EnsureInput) =>
      pageFleetClosure({
        held: (streams) => heldFor(input, streams),
        page: (held) =>
          page(input, held).pipe(
            Effect.map((accepted) => ({
              value: accepted,
              complete: accepted.status !== "continued",
              needs: accepted.bootstrap.payload.needs,
            })),
          ),
        stalled: refuse(
          "A continued public bootstrap page admitted nothing new.",
        ),
      }),
  }
})
export class FleetReplicaBootstrapClient extends Context.Service<
  FleetReplicaBootstrapClient,
  Effect.Success<typeof makeFleetReplicaBootstrapClient>
>()("@outer/distro/FleetReplicaBootstrapClient") {}
export const fleetReplicaBootstrapClientLayer = Layer.effect(
  FleetReplicaBootstrapClient,
  makeFleetReplicaBootstrapClient,
).pipe(Layer.provide(FetchHttpClient.layer))
