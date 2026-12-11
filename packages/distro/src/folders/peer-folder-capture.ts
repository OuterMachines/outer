import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  FOLDER_CAPTURE_PEER_PATH,
  FOLDER_CAPTURE_SCHEMA_VERSION,
  FolderCapturePeerRequestSchema,
  type SpaceFolder,
  type SpaceFolderError,
  type SpaceFolderId,
} from "@outer/gate/contracts/space-folders"
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Option,
  PubSub,
  Schema,
  type Scope,
  Stream,
} from "effect"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { askComputer } from "#outer/fleet/computer-peer-request"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"

const HOLDER_HEAD_WAIT_MILLIS = 1_000
const FOLDER_CAPTURE_WAIT_MILLIS = 60_000

export type PeerFolderCaptureServices = {
  readonly folders: SpaceFolderRepositoryApi
  readonly localComputer: LocalComputerIdentity["Service"]
  readonly database: SqliteGatewayDatabaseService
  readonly pairings: Option.Option<OuterComputerPairingRepository["Service"]>
  readonly availability: Option.Option<ComputerAvailability["Service"]>
  readonly computerKey: Option.Option<ComputerKeyService["Service"]>
  readonly folderOnThisComputer: (
    folderId: string,
  ) => Effect.Effect<string | null, SpaceFolderError>
  readonly background?: Scope.Scope
}

const peerCaptureInFlight = new WeakMap<
  object,
  Map<string, Deferred.Deferred<void>>
>()

const inFlightOf = (database: SqliteGatewayDatabaseService) => {
  const existing = peerCaptureInFlight.get(database.db)
  if (existing !== undefined) return existing
  const created = new Map<string, Deferred.Deferred<void>>()
  peerCaptureInFlight.set(database.db, created)
  return created
}

const activePairs = (pairings: OuterComputerPairingRepository["Service"]) =>
  pairings
    .listActivePairedComputers()
    .pipe(
      Effect.map((pairs) => pairs.filter((pair) => pair.revokedAt === null)),
    )

const headReachesHere = (
  services: PeerFolderCaptureServices,
  folderPath: SpaceFolder,
  ordinal: number,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const located = yield* services.folders.folderHead(folderPath.folderId)
      const headHere = services.folders
        .head(located.ownerPrincipal, folderPath.folderId)
        .pipe(Effect.map((head) => head.ref.ordinal >= ordinal))
      if (yield* headHere) return
      const changes = yield* PubSub.subscribe(
        yield* openFolderHeadHub(services.database),
      )
      while (!(yield* headHere)) yield* PubSub.take(changes)
    }),
  )

const capturedByComputer = (
  services: PeerFolderCaptureServices,
  input: {
    readonly folder: SpaceFolder
    readonly personId: string
    readonly computerId: string
    readonly computerName: string
  },
) =>
  Effect.gen(function* () {
    const reply = yield* askComputer({
      person: personRef(input.personId),
      computerId: input.computerId,
      computerName: input.computerName,
      path: FOLDER_CAPTURE_PEER_PATH,
      body: JSON.stringify(
        yield* Schema.encodeEffect(FolderCapturePeerRequestSchema)({
          schemaVersion: FOLDER_CAPTURE_SCHEMA_VERSION,
          folderId: input.folder.folderId,
        }),
      ),
      request: "folder-capture.request",
      reply: "folder-capture.reply",
      timeout: HOLDER_HEAD_WAIT_MILLIS,
      replyTimeout: FOLDER_CAPTURE_WAIT_MILLIS,
    })
    if (reply.kind === "captured")
      yield* headReachesHere(services, input.folder, reply.headOrdinal)
    if (reply.kind === "refused")
      yield* Effect.logInfo(
        `${input.computerName} did not record ${input.folder.displayName} when asked: ${reply.message}`,
        { folderId: input.folder.folderId },
      )
  }).pipe(
    Effect.raceFirst(
      Option.isNone(services.availability)
        ? Effect.never
        : services.availability.value.wentAway.pipe(
            Stream.filter((computerId) => computerId === input.computerId),
            Stream.runHead,
            Effect.asVoid,
          ),
    ),
    Effect.timeoutOption(FOLDER_CAPTURE_WAIT_MILLIS),
    Effect.catch((cause) =>
      Effect.logInfo(
        `Using this computer's newest version of ${input.folder.displayName}: ${input.computerName} did not record it in time.`,
        { folderId: input.folder.folderId, cause },
      ),
    ),
    Effect.asVoid,
  )

const askComputersToCapture = (
  services: PeerFolderCaptureServices,
  folderPath: SpaceFolder,
  pairings: OuterComputerPairingRepository["Service"],
  computerKey: ComputerKeyService["Service"],
) =>
  Effect.gen(function* () {
    const pairs = yield* activePairs(pairings)
    if (pairs.length === 0) return
    const peers = [
      ...new Map(pairs.map((pair) => [pair.peer.computerId, pair])).values(),
    ]
    const gone = Option.isNone(services.availability)
      ? new Set<string>()
      : yield* services.availability.value.away(
          peers.map((pair) => pair.peer.computerId),
        )
    yield* Effect.forEach(
      peers.filter((pair) => !gone.has(pair.peer.computerId)),
      (pair) =>
        capturedByComputer(services, {
          folder: folderPath,
          personId: pair.personId,
          computerId: pair.peer.computerId,
          computerName: pair.peer.displayName,
        }),
      { concurrency: "unbounded", discard: true },
    )
  }).pipe(
    Effect.withSpan("task.invocation.folder.capture_asked", {
      attributes: { folderId: folderPath.folderId },
    }),
    Effect.provideService(ComputerKeyService, computerKey),
    Effect.provideService(SqliteGatewayDatabase, services.database),
    Effect.provideService(LocalComputerIdentity, services.localComputer),
    Effect.provideService(OuterComputerPairingRepository, pairings),
  )

const remoteFolderRecord = (
  services: PeerFolderCaptureServices,
  folderId: SpaceFolderId,
) =>
  Effect.gen(function* () {
    const [entry] = yield* services.folders
      .folderRecords(undefined, folderId)
      .pipe(Effect.orElseSucceed(() => []))
    if (entry === undefined) return null
    const localPath = yield* services
      .folderOnThisComputer(folderId)
      .pipe(Effect.orElseSucceed(() => null))
    return localPath === null ? entry.folder : null
  })

const startAskInFlight = (
  services: PeerFolderCaptureServices,
  folderPath: SpaceFolder,
  pairings: OuterComputerPairingRepository["Service"],
  computerKey: ComputerKeyService["Service"],
) =>
  Effect.gen(function* () {
    const inFlight = inFlightOf(services.database)
    const existing = inFlight.get(folderPath.folderId)
    if (existing !== undefined) return existing
    const finished = Deferred.makeUnsafe<void>()
    inFlight.set(folderPath.folderId, finished)
    const ask = askComputersToCapture(
      services,
      folderPath,
      pairings,
      computerKey,
    ).pipe(
      Effect.timeoutOption(Duration.millis(FOLDER_CAPTURE_WAIT_MILLIS)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "Asking the other computers to record a folder failed.",
              { folderId: folderPath.folderId, cause: Cause.pretty(cause) },
            ),
      ),
      Effect.ensuring(
        Effect.suspend(() => {
          inFlight.delete(folderPath.folderId)
          return Deferred.succeed(finished, undefined)
        }),
      ),
    )
    yield* services.background !== undefined
      ? Effect.forkIn(ask, services.background)
      : Effect.forkDetach(ask)
    return finished
  })

const startPeerFolderCapture = (
  services: PeerFolderCaptureServices,
  folderId: SpaceFolderId,
) =>
  Effect.gen(function* () {
    if (Option.isNone(services.pairings) || Option.isNone(services.computerKey))
      return null
    const pairs = yield* activePairs(services.pairings.value).pipe(
      Effect.orElseSucceed(() => []),
    )
    if (pairs.length === 0) return null
    const remote = yield* remoteFolderRecord(services, folderId)
    if (remote === null) return null
    return yield* startAskInFlight(
      services,
      remote,
      services.pairings.value,
      services.computerKey.value,
    )
  })

export const startCaptureRemoteFolder = (
  services: PeerFolderCaptureServices,
  folderId: SpaceFolderId,
) => startPeerFolderCapture(services, folderId).pipe(Effect.asVoid)

export const captureRemoteFolder = (
  services: PeerFolderCaptureServices,
  folderId: SpaceFolderId,
) =>
  Effect.gen(function* () {
    const ask = yield* startPeerFolderCapture(services, folderId)
    if (ask === null) return
    yield* Deferred.await(ask).pipe(
      Effect.withSpan("task.invocation.folder.capture_wait", {
        attributes: { folderId },
      }),
    )
  })
