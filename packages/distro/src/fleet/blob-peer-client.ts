import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  ComputerKeyService,
  type ComputerProofPair,
} from "#outer/computers/computer-key"
import {
  FLEET_FOLDER_OBJECTS_PER_STREAM,
  FLEET_PLUGIN_BUILD_LISTING_PATH,
  FleetFactSyncMessageFileRequestSchema,
  FleetFactSyncPluginBuildRequestSchema,
  FleetFactSyncFolderBundleRequestSchema,
  FleetFactSyncFolderStreamRequestSchema,
  FLEET_FACT_SYNC_PROTOCOL_VERSION,
  type FleetFactSyncFolderStreamRequest,
} from "@outer/gate/contracts/fleet-fact-sync"
import {
  type FleetContentStreamEvent,
  makeFleetContentStreamReader,
} from "@outer/gate/contracts/fleet-content-stream"
import {
  FLEET_BLOB_MAX_CHUNK_BYTES,
  type FleetFactEnvelope,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import type {
  FolderContentReceiver,
  FolderContentStore,
  FolderContentWhole,
} from "@outer/services/folder-content"
import type {
  FolderContentInto,
  FolderTreeRebuild,
} from "#outer/folders/folder-content-sources"
import {
  Clock,
  Context,
  Data,
  type Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import {
  OuterComputerPairingRepository,
  pairingAuthority,
} from "#outer/computers/pairing-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { PeerDial, type PeerDialPair } from "#outer/fleet/peer-dial"
import { pullSpacesFirst } from "#outer/fleet/fleet-changes"
import { SpaceRepository } from "#outer/spaces/space-repository"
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
import * as Base64 from "effect/encoding/Base64"
import * as Hex from "effect/encoding/Hex"
import {
  decodePeerAnswerText,
  decodePeerMessageText,
  type PeerWireMessage,
  peerWireForOlder,
} from "@outer/gate/contracts/peer-wire"

export class FleetBlobPeerClientError extends Data.TaggedError(
  "FleetBlobPeerClientError",
)<{ readonly message: string; readonly cause?: unknown }> {}

const refuse = (message: string) =>
  Effect.fail(new FleetBlobPeerClientError({ message }))

const decodeBuildFileList = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)

class FleetContentStreamDropped extends Data.TaggedError(
  "FleetContentStreamDropped",
)<{ readonly cause: unknown }> {}

const MESSAGE_FILE_READ_BYTES = 4_194_304
const MESSAGE_FILE_HASH_BYTES = 4_194_304
const CONTENT_STREAM_IDLE_MILLIS = 30_000
const CONTENT_STREAM_BYTES_BETWEEN_CHECKS = 4_194_304
const CONTENT_STREAM_OBJECTS_BETWEEN_CHECKS = 128
const PARTIAL_OBJECTS_KEPT = 8
const WHOLE_OBJECT_BYTES = 262_144
const WHOLE_OBJECTS_PER_BATCH = 64
const WHOLE_BATCH_BYTES = 4_194_304
const WHOLE_BATCHES_STORED_AT_ONCE = 4
const HELD_CHECKS_AT_ONCE = 32
const TREE_EDITS_MAX_BYTES = 33_554_432

type PartialObject = {
  readonly receiver: FolderContentReceiver
  readonly scope: Scope.Closeable
  readonly totalBytes: number
  received: number
  busy: boolean
}

type ContentPosition = {
  readonly contentDigest: string
  readonly offset: number
}

const FLEET_BLOB_PATH = "/gateway/v1/computers/fact-sync/blob"
const FLEET_STREAM_PATH = "/gateway/v1/computers/fact-sync/stream"

const makeFleetBlobPeerClient = Effect.gen(function* () {
  const pairings = yield* OuterComputerPairingRepository
  const local = yield* LocalComputerIdentity
  const policies = yield* SpaceRepository
  const computerKey = yield* ComputerKeyService
  const fileSystem = yield* FileSystem
  const path = yield* Path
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
  const partials = new Map<string, PartialObject>()
  const differencePositions = new Map<
    string,
    { readonly held: string; readonly position: ContentPosition }
  >()
  const dropPartial = (contentDigest: string) =>
    Effect.suspend(() => {
      const partial = partials.get(contentDigest)
      partials.delete(contentDigest)
      return partial === undefined
        ? Effect.void
        : Scope.close(partial.scope, Exit.void)
    })
  const closePartial = (contentDigest: string, partial: PartialObject) =>
    Effect.suspend(() => {
      if (partials.get(contentDigest) === partial)
        partials.delete(contentDigest)
      return Scope.close(partial.scope, Exit.void)
    })
  const releasePartial = (contentDigest: string, partial: PartialObject) =>
    Effect.suspend(() => {
      if (partials.get(contentDigest) !== partial)
        return Scope.close(partial.scope, Exit.void)
      partial.busy = false
      return Effect.void
    })
  const resumeOffset = (contentDigest: string) => {
    const partial = partials.get(contentDigest)
    return partial === undefined || partial.busy ? 0 : partial.received
  }
  const openPartial = (
    into: Pick<FolderContentStore, "receive">,
    frame: Extract<FleetContentStreamEvent, { kind: "object" }>,
  ) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const receiver = yield* into
        .receive({
          contentDigest: frame.contentDigest,
          byteLength: frame.totalBytes,
        })
        .pipe(
          Scope.provide(scope),
          Effect.onError(() => Scope.close(scope, Exit.void)),
        )
      const partial: PartialObject = {
        receiver,
        scope,
        totalBytes: frame.totalBytes,
        received: 0,
        busy: true,
      }
      return partial
    })
  const partialFor = (
    into: Pick<FolderContentStore, "receive">,
    frame: Extract<FleetContentStreamEvent, { kind: "object" }>,
  ) =>
    Effect.gen(function* () {
      const known = partials.get(frame.contentDigest)
      if (known?.busy === true)
        return frame.offset === 0
          ? yield* openPartial(into, frame)
          : yield* refuse(
              "The peer resumed a Folder object that another transfer is receiving.",
            )
      if (
        known !== undefined &&
        known.received === frame.offset &&
        known.totalBytes === frame.totalBytes
      ) {
        known.busy = true
        return known
      }
      yield* dropPartial(frame.contentDigest)
      if (frame.offset !== 0)
        return yield* refuse(
          "The peer resumed a Folder object from an offset this computer does not hold.",
        )
      const idle = [...partials].find(([, partial]) => !partial.busy)
      if (partials.size >= PARTIAL_OBJECTS_KEPT && idle !== undefined)
        yield* dropPartial(idle[0])
      const partial = yield* openPartial(into, frame)
      partials.set(frame.contentDigest, partial)
      return partial
    })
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
        if (response.status === 429)
          return yield* fleetPeerBackpressure(response.headers["retry-after"])
        if (
          response.status !== 200 ||
          (response.headers["content-encoding"] ?? "identity") !== "identity"
        )
          return yield* refuse(
            "The authenticated peer refused the bounded retained-blob exchange.",
          )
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
  const folderPeer = (input: {
    readonly pairId: string
    readonly owner: FleetOwnerRef
    readonly entry: FleetFactEnvelope
  }) =>
    Effect.gen(function* () {
      const payload = input.entry.payload
      if (payload.scope.kind !== "space" || payload.recordFamily !== "folder")
        return yield* refuse(
          "Folder object transfer names an admitted Folder entry in one Space.",
        )
      const computer = yield* local.current()
      const pair = yield* pairings.getPairedComputerByPairId(input.pairId)
      if (
        !pair ||
        pair.status !== "active" ||
        pair.revokedAt !== null ||
        pair.peer.computerId === computer.computerId
      )
        return yield* refuse(
          "Folder object transfer requires an exact current acknowledged distinct paired computer.",
        )
      const spaceId = payload.scope.space.spaceId
      const policy = yield* policies.loadCurrentLaw(spaceId)
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      if (policy.replication.length === 0)
        return yield* refuse(
          "Folder object transfer requires current signed Space replication law.",
        )
      const [selfRule, peerRule] = [
        computer.computerId,
        pair.peer.computerId,
      ].map((computerId) =>
        policy.replication.find(
          (rule) =>
            rule.subject.computer.computerId === computerId &&
            canonicalJson(rule.subject.owner) === canonicalJson(input.owner) &&
            rule.recordFamily === payload.recordFamily &&
            rule.recordSchemaVersion === payload.recordSchemaVersion &&
            rule.actions.includes("read") &&
            rule.expiresAt > at,
        ),
      )
      if (!selfRule || !peerRule)
        return yield* refuse(
          "Both transfer computers require current exact Folder read law.",
        )
      if (!peerDial.known(pair))
        return yield* refuse(
          "The acknowledged peer has no current transport endpoint.",
        )
      return {
        computer,
        pair,
        policy,
        selfRule,
        payload,
        spaceId,
        binding: canonicalJson({
          pair: pairingAuthority(pair),
          policy,
          selfRule,
          peerRule,
        }),
      }
    })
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
    fetchPluginBuild: (input: {
      readonly checksum: string
      readonly target: string
    }) =>
      Effect.gen(function* () {
        const computer = yield* local.current()
        for (const pair of yield* pairings.listActivePairedComputers()) {
          if (
            pair.status !== "active" ||
            pair.revokedAt !== null ||
            pair.peer.computerId === computer.computerId ||
            !peerDial.known(pair)
          )
            continue
          const fetched = yield* Effect.gen(function* () {
            const exchangeId = yield* crypto.randomUUIDv4
            const readFile = (filePath: string) =>
              Effect.gen(function* () {
                const chunks: Array<Uint8Array> = []
                let offset = 0
                let total: number | null = null
                let executable = false
                while (total === null || offset < total) {
                  const response = yield* exchange({
                    pair,
                    between: { computer, peer: pair.peer },
                    requestName: "fact-sync.blob.plugin-build.request",
                    request: yield* Schema.decodeUnknownEffect(
                      FleetFactSyncPluginBuildRequestSchema,
                    )({
                      protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
                      exchangeId,
                      sourceComputer: computer,
                      targetComputer: pair.peer,
                      content: "plugin_build",
                      checksum: input.checksum,
                      path: filePath,
                      offset,
                    }),
                    response: "fact-sync.blob.plugin-build.response",
                    within: "30 seconds",
                  })
                  if (response.file.kind === "absent") return null
                  const bytes = yield* Effect.fromResult(
                    Base64.decode(response.file.bytesBase64),
                  )
                  if (
                    bytes.byteLength === 0 &&
                    offset < response.file.totalBytes
                  )
                    return yield* refuse(
                      "The paired computer sent no bytes of a plugin build's file.",
                    )
                  chunks.push(bytes)
                  offset += bytes.byteLength
                  total = response.file.totalBytes
                  executable = response.file.executable
                }
                const whole = new Uint8Array(offset)
                let at = 0
                for (const chunk of chunks) {
                  whole.set(chunk, at)
                  at += chunk.byteLength
                }
                return { bytes: whole, executable }
              })
            const listing = yield* readFile(FLEET_PLUGIN_BUILD_LISTING_PATH)
            if (listing === null) return false
            const listed = yield* decodeBuildFileList(
              new TextDecoder().decode(listing.bytes),
            )
            const write = (
              filePath: string,
              file: {
                readonly bytes: Uint8Array
                readonly executable: boolean
              },
            ) =>
              Effect.gen(function* () {
                const target = path.join(input.target, filePath)
                yield* fileSystem.makeDirectory(path.dirname(target), {
                  recursive: true,
                })
                yield* fileSystem.writeFile(target, file.bytes)
                if (file.executable) yield* fileSystem.chmod(target, 0o755)
              })
            for (const filePath of listed) {
              if (
                filePath
                  .split("/")
                  .some(
                    (segment) =>
                      segment === "" || segment === "." || segment === "..",
                  )
              )
                return yield* refuse(
                  "The paired computer named a file outside a plugin build.",
                )
              const file = yield* readFile(filePath)
              if (file === null) return false
              yield* write(filePath, file)
            }
            return true
          }).pipe(
            Effect.catch((cause) =>
              Effect.logInfo("plugin.build_not_fetched_from_peer", {
                checksum: input.checksum,
                peer: pair.peer.computerId,
                cause: String(cause),
              }).pipe(Effect.as(false)),
            ),
          )
          if (fetched) return true
          yield* fileSystem
            .remove(input.target, { recursive: true, force: true })
            .pipe(Effect.ignore)
        }
        return false
      }).pipe(Effect.orElseSucceed(() => false)),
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
                    const served = yield* range(sha256, offset)
                    if (served.kind === "absent")
                      return yield* refuse(
                        "The paired computer no longer holds the file's bytes.",
                      )
                    const decoded = bytesOfBase64(served.bytesBase64)
                    if (Option.isNone(decoded))
                      return yield* refuse(
                        "The paired computer sent a file range that is not base64.",
                      )
                    const bytes = decoded.value
                    if (
                      (totalBytes !== null &&
                        served.totalBytes !== totalBytes) ||
                      (bytes.byteLength === 0 && offset < served.totalBytes)
                    )
                      return yield* refuse(
                        "The paired computer changed the file during its transfer.",
                      )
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
    openFolderPeer: (input: {
      readonly pairId: string
      readonly owner: FleetOwnerRef
      readonly entry: FleetFactEnvelope
    }) =>
      Effect.gen(function* () {
        const initial = yield* folderPeer(input)
        const assertCurrent = folderPeer(input).pipe(
          Effect.flatMap((latest) =>
            latest.binding === initial.binding
              ? Effect.void
              : refuse(
                  "Paired-computer or Space replication authority changed during Folder object transfer.",
                ),
          ),
        )
        const exchangeId = yield* crypto.randomUUIDv4
        const openStream = (want: FleetFactSyncFolderStreamRequest["want"]) =>
          atAgreedPeerProtocol(
            database,
            initial.pair.peer.computerId,
            (agreed) =>
              Effect.gen(function* () {
                yield* askPeerProtocol({
                  database,
                  peerComputerId: initial.pair.peer.computerId,
                  localComputerId: initial.computer.computerId,
                })
                const body = yield* Schema.decodeUnknownEffect(
                  FleetFactSyncFolderStreamRequestSchema,
                )({
                  protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
                  exchangeId,
                  sourceComputer: initial.computer,
                  targetComputer: initial.pair.peer,
                  owner: input.owner,
                  space: { spaceId: initial.spaceId },
                  ruleId: initial.selfRule.ruleId,
                  expectedPolicyRevision: initial.policy.revision,
                  family: {
                    recordFamily: initial.payload.recordFamily,
                    recordSchemaVersion: initial.payload.recordSchemaVersion,
                  },
                  author: initial.payload.author,
                  streamId: initial.payload.stream.streamId,
                  entryId: input.entry.factId,
                  want,
                })
                const outgoing = yield* HttpClientRequest.bodyJson(
                  peerWireForOlder("fact-sync.stream.request", agreed, body),
                )(
                  HttpClientRequest.post(FLEET_STREAM_PATH, {
                    headers: {
                      ...peerProtocolHeaders(agreed),
                      authorization: yield* computerKey.authorization(
                        initial.pair,
                      ),
                      "accept-encoding": "identity",
                    },
                  }),
                )
                const response = yield* peerDial
                  .execute(http, initial.pair, outgoing)
                  .pipe(
                    Effect.provideService(FetchHttpClient.RequestInit, {
                      redirect: "manual",
                      credentials: "omit",
                      cache: "no-store",
                    }),
                    Effect.timeout("30 seconds"),
                    Effect.mapError(
                      (cause) => new FleetContentStreamDropped({ cause }),
                    ),
                  )
                yield* heardPeerProtocol({
                  database,
                  peerComputerId: initial.pair.peer.computerId,
                  status: response.status,
                  headers: response.headers,
                  body: response.text,
                })
                if (response.status === 429)
                  return yield* fleetPeerBackpressure(
                    response.headers["retry-after"],
                  )
                const newerLaw =
                  response.status === 409
                    ? yield* response.text.pipe(
                        Effect.flatMap((text) =>
                          decodePeerMessageText(
                            "fact-sync.policy-revision-refusal",
                          )(text, agreed),
                        ),
                        Effect.option,
                      )
                    : Option.none()
                if (Option.isSome(newerLaw)) {
                  yield* pullSpacesFirst(database, [initial.spaceId])
                  return yield* refuse(
                    "The paired computer holds a newer law for this Space, so the Space is pulled again before its Folder content.",
                  )
                }
                if (
                  response.status !== 200 ||
                  (response.headers["content-encoding"] ?? "identity") !==
                    "identity"
                )
                  return yield* refuse(
                    "The authenticated peer refused the Folder content stream.",
                  )
                return response.stream
              }),
          )
        const consume = (
          want: (
            done: ReadonlySet<string>,
            reached: ContentPosition | null,
          ) => FleetFactSyncFolderStreamRequest["want"],
          into: FolderContentInto,
          expected: ReadonlyMap<string, number | null>,
          reachedFirst: ContentPosition | null,
          stopped: (reached: ContentPosition | null) => void,
          rebuildTree: FolderTreeRebuild | null,
        ) =>
          Effect.gen(function* () {
            const done = new Set<string>()
            const delivered = new Set<string>()
            const unbuilt = new Set<string>()
            let reached = reachedFirst
            const storing = yield* Semaphore.make(WHOLE_BATCHES_STORED_AT_ONCE)
            const stores = yield* Effect.scope
            const stored: Array<Fiber.Fiber<void, unknown>> = []
            let batch: Array<FolderContentWhole> = []
            let batchBytes = 0
            const storeBatch = Effect.suspend(() => {
              if (batch.length === 0) return Effect.void
              const objects = batch
              batch = []
              batchBytes = 0
              return storing.take(1).pipe(
                Effect.andThen(
                  into
                    .receiveWhole(objects)
                    .pipe(
                      Effect.ensuring(storing.release(1)),
                      Effect.forkIn(stores),
                    ),
                ),
                Effect.flatMap((fiber) =>
                  Effect.sync(() => {
                    stored.push(fiber)
                  }),
                ),
              )
            })
            const storeWhole = (
              contentDigest: string,
              bytes: Uint8Array<ArrayBuffer>,
            ) =>
              Effect.suspend(() => {
                batch.push({ contentDigest, bytes })
                batchBytes += bytes.byteLength
                return batch.length >= WHOLE_OBJECTS_PER_BATCH ||
                  batchBytes >= WHOLE_BATCH_BYTES
                  ? storeBatch
                  : Effect.void
              })
            const rebuildEdited = (
              contentDigest: string,
              baseDigest: string,
              edits: Uint8Array,
            ) =>
              storing.take(1).pipe(
                Effect.andThen(
                  (rebuildTree === null
                    ? Effect.succeed(false)
                    : rebuildTree({ contentDigest, baseDigest, edits })
                  ).pipe(
                    Effect.flatMap((rebuilt) =>
                      Effect.sync(() => {
                        if (rebuilt) delivered.add(contentDigest)
                        else unbuilt.add(contentDigest)
                      }),
                    ),
                    Effect.ensuring(storing.release(1)),
                    Effect.forkIn(stores),
                  ),
                ),
                Effect.flatMap((fiber) =>
                  Effect.sync(() => {
                    stored.push(fiber)
                  }),
                ),
              )
            const allStored = storeBatch.pipe(
              Effect.andThen(
                Effect.suspend(() =>
                  Effect.forEach(stored.splice(0), Fiber.join, {
                    discard: true,
                  }),
                ),
              ),
            )
            let sinceChecked = { bytes: 0, objects: 0 }
            const checked = (bytes: number, objects: number) =>
              Effect.suspend(() => {
                sinceChecked = {
                  bytes: sinceChecked.bytes + bytes,
                  objects: sinceChecked.objects + objects,
                }
                if (
                  sinceChecked.bytes < CONTENT_STREAM_BYTES_BETWEEN_CHECKS &&
                  sinceChecked.objects < CONTENT_STREAM_OBJECTS_BETWEEN_CHECKS
                )
                  return Effect.void
                sinceChecked = { bytes: 0, objects: 0 }
                return assertCurrent
              })
            let current: {
              readonly contentDigest: string
              readonly partial: PartialObject | null
              readonly whole: Uint8Array<ArrayBuffer> | null
              readonly base: string | null
              left: number
            } | null = null
            const release = Effect.suspend(() => {
              const left = current
              current = null
              return left?.partial
                ? releasePartial(left.contentDigest, left.partial)
                : Effect.void
            })
            const attempt = Effect.gen(function* () {
              const read = makeFleetContentStreamReader()
              let ended = false
              const finish = Effect.suspend(() => {
                if (current === null || current.left > 0) return Effect.void
                const { contentDigest, partial, whole, base } = current
                current = null
                done.add(contentDigest)
                if (base !== null && whole !== null)
                  return rebuildEdited(contentDigest, base, whole)
                delivered.add(contentDigest)
                reached = {
                  contentDigest,
                  offset: whole?.byteLength ?? partial?.totalBytes ?? 0,
                }
                if (whole !== null) return storeWhole(contentDigest, whole)
                return partial === null
                  ? Effect.void
                  : partial.receiver.commit.pipe(
                      Effect.ensuring(closePartial(contentDigest, partial)),
                    )
              })
              const handle = (event: FleetContentStreamEvent) =>
                Effect.gen(function* () {
                  if (event.kind === "malformed")
                    return yield* refuse(
                      "The peer sent bytes that are not a Folder content stream.",
                    )
                  if (event.kind === "end") {
                    ended = true
                    return yield* Effect.void
                  }
                  if (event.kind === "absent") {
                    done.add(event.contentDigest)
                    return yield* Effect.void
                  }
                  if (event.kind === "tree-edit") {
                    if (current !== null)
                      return yield* refuse(
                        "The peer began a Folder object before the last one ended.",
                      )
                    if (
                      expected.size > 0 ||
                      event.totalBytes > TREE_EDITS_MAX_BYTES
                    )
                      return yield* refuse(
                        "The peer sent a folder tree's changes this computer did not ask for.",
                      )
                    yield* checked(0, 1)
                    current = {
                      contentDigest: event.contentDigest,
                      partial: null,
                      whole: new Uint8Array(event.totalBytes),
                      base: event.baseDigest,
                      left: event.totalBytes,
                    }
                    return yield* finish
                  }
                  if (event.kind === "object") {
                    if (current !== null)
                      return yield* refuse(
                        "The peer began a Folder object before the last one ended.",
                      )
                    if (expected.size > 0 && !expected.has(event.contentDigest))
                      return yield* refuse(
                        "The peer sent a Folder object this computer did not ask for.",
                      )
                    const declared = expected.get(event.contentDigest)
                    if (
                      declared !== undefined &&
                      declared !== null &&
                      declared !== event.totalBytes
                    )
                      return yield* refuse(
                        "The peer declared a Folder object length that differs from its manifest.",
                      )
                    yield* checked(0, 1)
                    if (
                      event.offset === 0 &&
                      event.totalBytes <= WHOLE_OBJECT_BYTES
                    ) {
                      if (partials.get(event.contentDigest)?.busy === false)
                        yield* dropPartial(event.contentDigest)
                      current = {
                        contentDigest: event.contentDigest,
                        partial: null,
                        whole: new Uint8Array(event.totalBytes),
                        base: null,
                        left: event.totalBytes,
                      }
                      return yield* finish
                    }
                    const held = yield* into.has(event.contentDigest)
                    current = {
                      contentDigest: event.contentDigest,
                      partial: held ? null : yield* partialFor(into, event),
                      whole: null,
                      base: null,
                      left: event.totalBytes - event.offset,
                    }
                    return yield* finish
                  }
                  if (current === null)
                    return yield* refuse(
                      "The peer sent Folder bytes outside any object.",
                    )
                  const receiving = current
                  if (receiving.whole !== null)
                    receiving.whole.set(
                      event.bytes,
                      receiving.whole.byteLength - receiving.left,
                    )
                  if (receiving.partial !== null) {
                    yield* receiving.partial.receiver.append(event.bytes)
                    receiving.partial.received += event.bytes.byteLength
                    reached = {
                      contentDigest: receiving.contentDigest,
                      offset: receiving.partial.received,
                    }
                  }
                  receiving.left -= event.bytes.byteLength
                  yield* checked(event.bytes.byteLength, 0)
                  return yield* finish
                })
              const bytes = yield* openStream(want(done, reached))
              yield* bytes.pipe(
                Stream.mapError(
                  (cause) => new FleetContentStreamDropped({ cause }),
                ),
                Stream.timeout(CONTENT_STREAM_IDLE_MILLIS),
                Stream.runForEach((chunk) =>
                  Effect.forEach(read(chunk), handle, { discard: true }),
                ),
              )
              if (!ended)
                return yield* new FleetContentStreamDropped({
                  cause: "The content stream ended before its last object.",
                })
              return yield* Effect.void
            }).pipe(Effect.ensuring(release), retryFleetPeerBackpressure)
            for (;;) {
              const reachedBefore = reached
              const doneBefore = done.size
              const outcome = yield* Effect.exit(attempt)
              const kept = yield* Effect.exit(allStored)
              if (Exit.isFailure(kept)) {
                stopped(reachedFirst)
                return yield* Effect.failCause(kept.cause)
              }
              if (Exit.isSuccess(outcome))
                return { reached, delivered, unbuilt }
              const dropped = outcome.cause.reasons.some(
                (reason) =>
                  reason._tag === "Fail" &&
                  reason.error instanceof FleetContentStreamDropped,
              )
              if (
                !dropped ||
                (done.size === doneBefore &&
                  reachedBefore?.contentDigest === reached?.contentDigest &&
                  reachedBefore?.offset === reached?.offset)
              ) {
                stopped(reached)
                return yield* Effect.failCause(outcome.cause)
              }
              yield* Effect.logInfo(
                "A Folder content stream dropped; it goes on from the offset it reached.",
                {
                  peerComputerId: initial.pair.peer.computerId,
                  contentDigest: reached?.contentDigest,
                  offset: reached?.offset,
                },
              )
            }
          }).pipe(Effect.scoped)
        const fetchWithin = (
          objects: ReadonlyArray<{
            readonly contentDigest: string
            readonly byteLength: number | null
          }>,
          into: FolderContentInto,
        ) =>
          Effect.gen(function* () {
            const delivered = new Set<string>()
            let pending = yield* Effect.filter(
              objects,
              (object) =>
                into
                  .has(object.contentDigest)
                  .pipe(Effect.map((held) => !held)),
              { concurrency: HELD_CHECKS_AT_ONCE },
            )
            while (pending.length > 0) {
              const group = pending.slice(0, FLEET_FOLDER_OBJECTS_PER_STREAM)
              const received = yield* consume(
                (done) => ({
                  kind: "objects",
                  objects: group
                    .filter((object) => !done.has(object.contentDigest))
                    .map((object) => ({
                      contentDigest: object.contentDigest,
                      offset: resumeOffset(object.contentDigest),
                    })),
                }),
                into,
                new Map(
                  group.map((object) => [
                    object.contentDigest,
                    object.byteLength,
                  ]),
                ),
                null,
                () => {},
                null,
              )
              for (const contentDigest of received.delivered)
                delivered.add(contentDigest)
              pending = pending.slice(group.length)
              yield* assertCurrent
            }
            return delivered
          })
        const fetch = (
          objects: ReadonlyArray<{
            readonly contentDigest: string
            readonly byteLength: number | null
          }>,
          into: FolderContentInto,
        ) =>
          transfers
            .withPermits(1)(fetchWithin(objects, into))
            .pipe(
              Effect.mapError((cause) =>
                cause instanceof FleetBlobPeerClientError
                  ? cause
                  : new FleetBlobPeerClientError({
                      message:
                        "The authenticated Folder content stream could not receive and verify its exact content.",
                      cause,
                    }),
              ),
            )
        const difference = (
          manifestAddress: string,
          heldManifestAddress: string,
          into: FolderContentInto & {
            readonly rebuildTree: FolderTreeRebuild
          },
        ) =>
          transfers
            .withPermits(1)(
              Effect.gen(function* () {
                const earlier = differencePositions.get(manifestAddress)
                const { delivered, unbuilt } = yield* consume(
                  (_done, reached) => ({
                    kind: "difference",
                    heldManifestAddress,
                    resume: reached,
                  }),
                  into,
                  new Map(),
                  earlier?.held === heldManifestAddress
                    ? earlier.position
                    : null,
                  (reached) => {
                    if (reached !== null)
                      differencePositions.set(manifestAddress, {
                        held: heldManifestAddress,
                        position: reached,
                      })
                  },
                  into.rebuildTree,
                )
                differencePositions.delete(manifestAddress)
                yield* assertCurrent
                if (unbuilt.size === 0) return delivered
                yield* Effect.logWarning(
                  "Folder trees rebuilt from the changes a paired computer sent did not match their addresses, so they are fetched whole.",
                  {
                    peerComputerId: initial.pair.peer.computerId,
                    trees: [...unbuilt],
                  },
                )
                const fetched = yield* fetchWithin(
                  [...unbuilt].map((contentDigest) => ({
                    contentDigest,
                    byteLength: null,
                  })),
                  into,
                )
                return new Set([...delivered, ...fetched])
              }),
            )
            .pipe(
              Effect.mapError((cause) =>
                cause instanceof FleetBlobPeerClientError
                  ? cause
                  : new FleetBlobPeerClientError({
                      message:
                        "The authenticated Folder content stream could not send the version's difference.",
                      cause,
                    }),
              ),
            )
        const bundle = (heldVersionId: string | null) =>
          Effect.gen(function* () {
            const response = yield* exchange({
              pair: initial.pair,
              between: { computer: initial.computer, peer: initial.pair.peer },
              requestName: "fact-sync.blob.folder-bundle.request",
              request: yield* Schema.decodeUnknownEffect(
                FleetFactSyncFolderBundleRequestSchema,
              )({
                protocolVersion: FLEET_FACT_SYNC_PROTOCOL_VERSION,
                exchangeId,
                sourceComputer: initial.computer,
                targetComputer: initial.pair.peer,
                owner: input.owner,
                space: { spaceId: initial.spaceId },
                ruleId: initial.selfRule.ruleId,
                expectedPolicyRevision: initial.policy.revision,
                family: {
                  recordFamily: initial.payload.recordFamily,
                  recordSchemaVersion: initial.payload.recordSchemaVersion,
                },
                author: initial.payload.author,
                streamId: initial.payload.stream.streamId,
                entryId: input.entry.factId,
                heldVersionId,
              }),
              response: "fact-sync.blob.folder-bundle.response",
              within: "60 seconds",
            })
            if (
              response.exchangeId !== exchangeId ||
              response.sourceComputer.computerId !==
                initial.pair.peer.computerId ||
              response.targetComputer.computerId !==
                initial.computer.computerId ||
              response.entryId !== input.entry.factId
            )
              return yield* refuse(
                "The bundle response differs from the exact requested Folder version or transfer computers.",
              )
            yield* assertCurrent
            return {
              contentDigest: response.contentDigest,
              byteLength: response.byteLength,
            }
          }).pipe(
            retryFleetPeerBackpressure,
            Effect.mapError((cause) =>
              cause instanceof FleetBlobPeerClientError
                ? cause
                : new FleetBlobPeerClientError({
                    message:
                      "The peer could not bundle the named Folder version.",
                    cause,
                  }),
            ),
          )
        return { fetch, difference, bundle }
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof FleetBlobPeerClientError
            ? cause
            : new FleetBlobPeerClientError({
                message:
                  "The Folder object transfer could not open an authorized exchange with the peer.",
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
