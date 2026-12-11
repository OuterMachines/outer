import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import { FileSystem } from "effect/FileSystem"
import {
  ComputerKeyService,
  type ComputerProofPair,
} from "#outer/computers/computer-key"
import {
  FleetFactSyncMessageFileRequestSchema,
  FLEET_FACT_SYNC_PROTOCOL_VERSION,
} from "@outer/gate/contracts/fleet-fact-sync"
import { FLEET_BLOB_MAX_CHUNK_BYTES } from "@outer/gate/contracts/fleet-fact"
import {
  Context,
  Data,
  type Duration,
  Effect,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { PeerDial, type PeerDialPair } from "#outer/fleet/peer-dial"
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
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { ContentObjects } from "#outer/content-objects/content-objects"
import { bytesOfBase64 } from "#outer/shared/base64"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  StreamingHash,
  nodeStreamingHashLayer,
} from "@outer/services/streaming-hash"
import { open as openFile } from "node:fs/promises"
import { constants as fileConstants } from "node:fs"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"
import {
  decodePeerAnswerText,
  type PeerWireMessage,
  peerWireForOlder,
} from "@outer/gate/contracts/peer-wire"

export class FleetBlobPeerClientError extends Data.TaggedError(
  "FleetBlobPeerClientError",
)<{ readonly message: string; readonly cause?: unknown }> {}

const refuse = (message: string) =>
  Effect.fail(new FleetBlobPeerClientError({ message }))

const MESSAGE_FILE_READ_BYTES = 4_194_304
const MESSAGE_FILE_HASH_BYTES = 4_194_304

const FLEET_BLOB_PATH = "/gateway/v1/computers/fact-sync/blob"

const makeFleetBlobPeerClient = Effect.gen(function* () {
  const pairings = yield* OuterComputerPairingRepository
  const local = yield* LocalComputerIdentity
  const computerKey = yield* ComputerKeyService
  const fileSystem = yield* FileSystem
  const crypto = yield* Crypto.Crypto
  const http = yield* HttpClient.HttpClient
  const peerDial = yield* PeerDial
  const database = yield* SqliteGatewayDatabase
  const transfers = yield* makePermitsInTurn(2)
  const objects = yield* ContentObjects
  const streamingHash = yield* StreamingHash.pipe(
    Effect.provide(nodeStreamingHashLayer),
  )
  const receivingFiles = makeKeyedPermits()
  const exchange = <N extends PeerWireMessage>(input: {
    readonly pair: PeerDialPair & ComputerProofPair
    readonly between: {
      readonly computer: { readonly computerId: string }
      readonly peer: { readonly computerId: string }
    }
    readonly requestName: PeerWireMessage
    readonly request: unknown
    readonly response: N
    readonly within: Duration.Input
  }) =>
    atAgreedPeerProtocol(database, input.between.peer.computerId, (agreed) =>
      Effect.gen(function* () {
        yield* askPeerProtocol({
          database,
          peerComputerId: input.between.peer.computerId,
          localComputerId: input.between.computer.computerId,
        })
        const outgoing = yield* HttpClientRequest.bodyJson(
          peerWireForOlder(input.requestName, agreed, input.request),
        )(
          HttpClientRequest.post(FLEET_BLOB_PATH, {
            headers: {
              ...peerProtocolHeaders(agreed),
              authorization: yield* computerKey.authorization(input.pair),
              "accept-encoding": "identity",
            },
          }),
        )
        const response = yield* peerDial
          .execute(http, input.pair, outgoing)
          .pipe(
            Effect.provideService(FetchHttpClient.RequestInit, {
              redirect: "manual",
              credentials: "omit",
              cache: "no-store",
            }),
          )
        yield* heardPeerProtocol({
          database,
          peerComputerId: input.between.peer.computerId,
          status: response.status,
          headers: response.headers,
          body: response.text,
        })
        if (response.status === 429) {
          yield* Stream.runDrain(response.stream).pipe(Effect.ignore)
          return yield* fleetPeerBackpressure(response.headers["retry-after"])
        }
        if (
          response.status !== 200 ||
          (response.headers["content-encoding"] ?? "identity") !== "identity"
        ) {
          yield* Stream.runDrain(response.stream).pipe(Effect.ignore)
          return yield* refuse(
            "The authenticated peer refused the bounded retained-blob exchange.",
          )
        }
        const parts: Array<Uint8Array> = []
        let received = 0
        yield* response.stream.pipe(
          Stream.runForEach((chunk) => {
            received += chunk.byteLength
            parts.push(chunk)
            return received >
              Math.ceil(FLEET_BLOB_MAX_CHUNK_BYTES / 3) * 4 + 65536
              ? refuse(
                  "The retained-blob response exceeded its transport byte allowance.",
                )
              : Effect.void
          }),
        )
        const text = yield* Effect.try(() => {
          const decoder = new TextDecoder("utf-8", { fatal: true })
          return parts
            .map((part, index) =>
              decoder.decode(part, { stream: index < parts.length - 1 }),
            )
            .join("")
        })
        return (yield* decodePeerAnswerText(input.response)(text, agreed)).data
      }),
    ).pipe(Effect.timeout(input.within))
  const messageFilePeer = (input: {
    readonly personId?: string | undefined
    readonly peerComputerId: string
  }) =>
    Effect.gen(function* () {
      const computer = yield* local.current()
      const pair =
        input.personId === undefined
          ? ((yield* pairings.listActivePairedComputers()).find(
              (candidate) => candidate.peer.computerId === input.peerComputerId,
            ) ?? null)
          : yield* pairings.getPairedComputerByPeer({
              personId: input.personId,
              peerComputerId: input.peerComputerId,
            })
      if (
        !pair ||
        pair.status !== "active" ||
        pair.revokedAt !== null ||
        pair.peer.computerId === computer.computerId
      )
        return yield* refuse(
          "A message's file is fetched only from a current paired computer.",
        )
      if (!peerDial.known(pair))
        return yield* refuse(
          "The paired computer has no current transport endpoint.",
        )
      return { computer, pair }
    })
  return {
    fetchMessageFiles: (input: {
      readonly personId?: string | undefined
      readonly peerComputerId: string
      readonly entryId: string
      readonly files: ReadonlyArray<{ readonly sha256: string }>
    }) =>
      transfers
        .withPermits(1)(
          Effect.gen(function* () {
            const peer = yield* messageFilePeer(input)
            const exchangeId = yield* crypto.randomUUIDv4
            const range = (contentDigest: string, offset: number) =>
              Effect.gen(function* () {
                const response = yield* exchange({
                  pair: peer.pair,
                  between: { computer: peer.computer, peer: peer.pair.peer },
                  requestName: "fact-sync.blob.message-file.request",
                  request: yield* Schema.decodeUnknownEffect(
                    FleetFactSyncMessageFileRequestSchema,
                  )({
                    protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
                    exchangeId,
                    sourceComputer: peer.computer,
                    targetComputer: peer.pair.peer,
                    content: "message_file",
                    entryId: input.entryId,
                    objects: [{ contentDigest, offset }],
                    maxBytes: MESSAGE_FILE_READ_BYTES,
                  }),
                  response: "fact-sync.blob.message-file.response",
                  within: "30 seconds",
                })
                const [served] = response.objects
                if (
                  response.exchangeId !== exchangeId ||
                  response.sourceComputer.computerId !==
                    peer.pair.peer.computerId ||
                  response.targetComputer.computerId !==
                    peer.computer.computerId ||
                  response.entryId !== input.entryId ||
                  served === undefined ||
                  served.contentDigest !== contentDigest ||
                  (served.kind === "bytes" && served.offset !== offset)
                )
                  return yield* refuse(
                    "The response differs from the exact requested file range or transfer computers.",
                  )
                return served
              }).pipe(retryFleetPeerBackpressure)
            const heldSize = (sha256: string) =>
              objects
                .stat(sha256)
                .pipe(
                  Effect.map((held) =>
                    Option.map(held, (known) => known.byteLength),
                  ),
                )
            const MESSAGE_FILE_MAX_BYTES = 1_073_741_824
            const receive = (sha256: string) =>
              Effect.scoped(
                Effect.gen(function* () {
                  const partialPath = yield* objects.receiving(sha256)
                  const handle = yield* Effect.acquireRelease(
                    Effect.tryPromise(() =>
                      openFile(
                        partialPath,
                        fileConstants.O_RDWR |
                          fileConstants.O_CREAT |
                          fileConstants.O_NOFOLLOW,
                        0o600,
                      ),
                    ),
                    (opened) =>
                      Effect.promise(() => opened.close()).pipe(
                        Effect.catchCause((cause) =>
                          Effect.logWarning(
                            "A file stream from another computer did not close.",
                            { cause },
                          ),
                        ),
                      ),
                  )
                  const hash = yield* streamingHash.makeSha256
                  let offset = (yield* Effect.tryPromise(() => handle.stat()))
                    .size
                  if (offset > MESSAGE_FILE_MAX_BYTES) {
                    yield* fileSystem
                      .remove(partialPath, { force: true })
                      .pipe(Effect.ignore)
                    return yield* refuse(
                      "The local partial file exceeded the maximum allowed size and was cleared.",
                    )
                  }
                  let seeded = 0
                  while (seeded < offset) {
                    const piece = new Uint8Array(
                      Math.min(MESSAGE_FILE_HASH_BYTES, offset - seeded),
                    )
                    const { bytesRead } = yield* Effect.tryPromise(() =>
                      handle.read(piece, 0, piece.byteLength, seeded),
                    )
                    if (bytesRead === 0) break
                    yield* hash.update(piece.subarray(0, bytesRead))
                    seeded += bytesRead
                  }
                  offset = seeded
                  let totalBytes: number | null = null
                  while (totalBytes === null || offset < totalBytes) {
                    const served = yield* range(sha256, offset).pipe(
                      Effect.tapError((cause) =>
                        offset > 0 && cause instanceof FleetBlobPeerClientError
                          ? fileSystem
                              .remove(partialPath, { force: true })
                              .pipe(Effect.ignore)
                          : Effect.void,
                      ),
                    )
                    if (served.kind === "absent")
                      return yield* refuse(
                        "The paired computer no longer holds the file's bytes.",
                      )
                    if (
                      served.totalBytes > MESSAGE_FILE_MAX_BYTES ||
                      served.totalBytes < offset
                    ) {
                      yield* fileSystem
                        .remove(partialPath, { force: true })
                        .pipe(Effect.ignore)
                      return yield* refuse(
                        "The paired computer reported an invalid or oversized file length.",
                      )
                    }
                    const decoded = bytesOfBase64(served.bytesBase64)
                    if (Option.isNone(decoded))
                      return yield* refuse(
                        "The paired computer sent a file range that is not base64.",
                      )
                    const bytes = decoded.value
                    if (
                      (totalBytes !== null &&
                        served.totalBytes !== totalBytes) ||
                      offset + bytes.byteLength > served.totalBytes ||
                      (bytes.byteLength === 0 && offset < served.totalBytes)
                    ) {
                      yield* fileSystem
                        .remove(partialPath, { force: true })
                        .pipe(Effect.ignore)
                      return yield* refuse(
                        "The paired computer changed the file during its transfer.",
                      )
                    }
                    totalBytes = served.totalBytes
                    let written = 0
                    while (written < bytes.byteLength) {
                      const { bytesWritten } = yield* Effect.tryPromise(() =>
                        handle.write(
                          bytes,
                          written,
                          bytes.byteLength - written,
                          offset + written,
                        ),
                      )
                      if (bytesWritten === 0)
                        return yield* refuse(
                          "The file's arriving bytes could not be kept.",
                        )
                      written += bytesWritten
                    }
                    yield* hash.update(bytes)
                    offset += bytes.byteLength
                  }
                  const digest = `sha256:${Hex.encode(yield* hash.finalize)}`
                  if (digest !== sha256) {
                    yield* fileSystem
                      .remove(partialPath, { force: true })
                      .pipe(Effect.ignore)
                    return yield* refuse(
                      "The paired computer sent bytes that do not match the file's digest.",
                    )
                  }
                  yield* objects.adoptVerified({
                    path: partialPath,
                    mediaType: "application/octet-stream",
                    contentAddress: sha256,
                    byteLength: offset,
                  })
                  return offset
                }),
              ).pipe(
                Effect.timeoutOrElse({
                  duration: "10 minutes",
                  orElse: () =>
                    refuse(
                      "The retained-blob transfer timed out before finishing.",
                    ),
                }),
              )
            const fetched: Array<{
              readonly sha256: string
              readonly sizeBytes: number
            }> = []
            for (const file of input.files) {
              const sizeBytes = yield* receivingFiles.withPermit(
                file.sha256,
                Effect.gen(function* () {
                  const known = yield* heldSize(file.sha256)
                  return Option.isSome(known)
                    ? known.value
                    : yield* receive(file.sha256)
                }),
              )
              fetched.push({ sha256: file.sha256, sizeBytes })
            }
            return fetched
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof FleetBlobPeerClientError
              ? cause
              : new FleetBlobPeerClientError({
                  message:
                    "The message's files could not be fetched from the paired computer.",
                  cause,
                }),
          ),
        ),
  }
})

export class FleetBlobPeerClient extends Context.Service<
  FleetBlobPeerClient,
  Effect.Success<typeof makeFleetBlobPeerClient>
>()("@outer/distro/FleetBlobPeerClient") {}

export const fleetBlobPeerClientLayer = Layer.effect(
  FleetBlobPeerClient,
  makeFleetBlobPeerClient,
).pipe(Layer.provide(FetchHttpClient.layer))
