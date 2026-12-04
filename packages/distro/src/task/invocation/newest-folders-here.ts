import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  FOLDER_CAPTURE_PEER_PATH,
  FolderCapturePeerRequestSchema,
  type SpaceFolder,
  SpaceFolderSpaceIdSchema,
  type SpaceFolderVersion,
  FOLDER_CAPTURE_SCHEMA_VERSION,
} from "@outer/gate/contracts/space-folders"
import { and, eq, inArray } from "drizzle-orm"
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  PubSub,
  Schema,
  Stream,
} from "effect"
import {
  outerFolderCommitOperationItems,
  outerFolderCommitOperations,
} from "#outer/database/space-folder-schema"
import { AttemptWakes } from "#outer/execution-host/attempt-wakes"
import { askComputer } from "#outer/fleet/computer-peer-request"
import {
  HEAD_NOTICE_PULL_WAIT_MILLIS,
  noticeInFlight,
  pullSpacesFirst,
} from "#outer/fleet/fleet-changes"
import { PeerDial } from "#outer/fleet/peer-dial"
import { PeerSyncRounds } from "#outer/fleet/peer-sync-rounds"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { folderComputerOf } from "#outer/folders/folder-computer"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerKeyService } from "#outer/computers/computer-key"
import {
  OuterComputerPairingRepository,
  pairedComputerWait,
} from "#outer/computers/pairing-repository"
import {
  SpaceFolderRepository,
  type SpaceFolderRepositoryApi,
} from "#outer/folders/repository"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import { FolderHeadSeat } from "#outer/folders/folder-head-seat"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  dependencyMergeArriving,
  folderVersionNotHere,
} from "#outer/task/invocation/start-refusal"

const HOLDER_HEAD_WAIT_MILLIS = 1_000
const FOLDER_CAPTURE_WAIT_MILLIS = 60_000
const HEAD_ANCESTRY_READ = 64

export type FolderServices = {
  readonly folders: SpaceFolderRepositoryApi
  readonly runtime: Option.Option<SpaceFolderRuntimeService["Service"]>
  readonly syncRounds: Option.Option<PeerSyncRounds["Service"]>
  readonly headSeats: FolderHeadSeat["Service"]
  readonly localComputer: LocalComputerIdentity["Service"]
  readonly pairings: OuterComputerPairingRepository["Service"]
  readonly database: SqliteGatewayDatabaseService
  readonly availability: Option.Option<ComputerAvailability["Service"]>
  readonly computerKey: Option.Option<ComputerKeyService["Service"]>
  readonly wakes: Option.Option<AttemptWakes["Service"]>
}

export const folderServices = Effect.gen(function* () {
  const folders = yield* Effect.serviceOption(SpaceFolderRepository)
  const headSeats = yield* Effect.serviceOption(FolderHeadSeat)
  const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
  const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
  const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
  if (
    Option.isNone(folders) ||
    Option.isNone(headSeats) ||
    Option.isNone(localComputer) ||
    Option.isNone(pairings) ||
    Option.isNone(database)
  )
    return Option.none<FolderServices>()
  return Option.some({
    folders: folders.value,
    runtime: yield* Effect.serviceOption(SpaceFolderRuntimeService),
    syncRounds: yield* Effect.serviceOption(PeerSyncRounds),
    availability: yield* Effect.serviceOption(ComputerAvailability),
    computerKey: yield* Effect.serviceOption(ComputerKeyService),
    wakes: yield* Effect.serviceOption(AttemptWakes),
    headSeats: headSeats.value,
    localComputer: localComputer.value,
    pairings: pairings.value,
    database: database.value,
  })
})

const holderOf = (services: FolderServices, folderPath: SpaceFolder) =>
  services.folders.folderHeadSeat(folderPath.folderId).pipe(
    Effect.flatMap(services.headSeats.current),
    Effect.map((decision) => decision.seat.holderComputer.computerId),
    Effect.orElseSucceed(() => null),
  )

const HOLDER_FAILED_CHECK_MILLIS = 100

const holdersFailedSince = (
  holders: ReadonlyArray<string>,
  since: number,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const peerDial = yield* PeerDial
    for (;;) {
      if (
        holders.length > 0 &&
        holders.every((holder) => peerDial.failedSince(holder, since))
      )
        return false
      yield* Effect.sleep(Duration.millis(HOLDER_FAILED_CHECK_MILLIS))
    }
  })

const noticePulledWithin = (
  services: FolderServices,
  spaceId: string,
  first: Deferred.Deferred<boolean>,
  holders: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const peerDial = yield* PeerDial
    const deadline = startedAt + HEAD_NOTICE_PULL_WAIT_MILLIS
    let waiting = first
    for (;;) {
      const left = deadline - (yield* Clock.currentTimeMillis)
      if (left <= 0) return Option.none<boolean>()
      const pulled = yield* Effect.raceFirst(
        Deferred.await(waiting),
        holdersFailedSince(holders, startedAt),
      ).pipe(Effect.timeoutOption(left))
      if (Option.isNone(pulled) || pulled.value) return pulled
      if (
        holders.length > 0 &&
        holders.every((holder) => peerDial.failedSince(holder, startedAt))
      )
        return Option.some(false)
      const again = yield* noticeInFlight(services.database, spaceId)
      if (Option.isNone(again) || again.value === waiting)
        return Option.some(false)
      waiting = again.value
    }
  })

const headFromItsHolder = (
  services: FolderServices,
  input: {
    readonly taskId: string
    readonly spaceId: string
    readonly folder: SpaceFolder
    readonly folders: ReadonlyArray<SpaceFolder>
    readonly paired: boolean
  },
) =>
  Effect.gen(function* () {
    const here = (yield* services.localComputer.current()).computerId
    const holders = yield* Effect.forEach(input.folders, (folderPath) =>
      holderOf(services, folderPath),
    )
    const seen = { here, answered: true }
    if (Option.isNone(services.syncRounds)) return seen
    const away = [
      ...new Set(
        holders.filter(
          (holder): holder is string => holder !== null && holder !== here,
        ),
      ),
    ]
    const notice = yield* noticeInFlight(services.database, input.spaceId)
    if (Option.isSome(notice)) {
      const pulled = yield* noticePulledWithin(
        services,
        input.spaceId,
        notice.value,
        away,
      ).pipe(
        Effect.withSpan("task.invocation.folder.notice_pull", {
          attributes: { taskId: input.taskId },
        }),
      )
      if (Option.isNone(pulled)) {
        yield* Effect.logInfo(
          `Task ${input.taskId} starts from this computer's newest version of the Space folder: the pull of the head the holder announced did not end within ${HEAD_NOTICE_PULL_WAIT_MILLIS} ms.`,
          { taskId: input.taskId, holderComputerIds: holders },
        )
        return { ...seen, answered: false }
      }
      if (pulled.value || away.length === 0) return seen
      yield* Effect.logInfo(
        `Task ${input.taskId} starts from this computer's newest version of the Space folder: the pull of the head the holder announced did not bring it within ${HEAD_NOTICE_PULL_WAIT_MILLIS} ms.`,
        { taskId: input.taskId, holderComputerIds: holders },
      )
      return { ...seen, answered: false }
    }
    if (holders.every((holder) => holder === here)) return seen
    if (
      holders.every((holder) => holder === here || holder === null) &&
      !input.paired
    )
      return seen
    const rounds = services.syncRounds.value
    if (
      away.length > 0 &&
      (yield* Effect.forEach(away, (holder) =>
        rounds.heardSinceLinkUp(input.spaceId, holder),
      )).every(Boolean)
    )
      return seen
    const since = yield* Clock.currentTimeMillis
    const heard = yield* Effect.forkChild(
      rounds.heard(input.spaceId, since, "folder"),
    )
    yield* Effect.yieldNow
    yield* pullSpacesFirst(services.database, [input.spaceId])
    const answered = yield* Fiber.join(heard).pipe(
      Effect.timeoutOption(HOLDER_HEAD_WAIT_MILLIS),
      Effect.withSpan("task.invocation.folder.holder_head", {
        attributes: { taskId: input.taskId },
      }),
    )
    if (Option.isNone(answered))
      yield* Effect.logInfo(
        `Task ${input.taskId} starts from this computer's newest version of the Space folder: the computer that holds the folder's head did not answer within ${HOLDER_HEAD_WAIT_MILLIS} ms.`,
        { taskId: input.taskId, holderComputerIds: holders },
      )
    return { ...seen, answered: Option.isSome(answered) }
  })

const folderCustodyHere = (
  services: FolderServices,
  input: {
    readonly taskId: string
    readonly folder: SpaceFolder
    readonly startsIn: SpaceFolder | undefined
    readonly seen: Effect.Success<ReturnType<typeof headFromItsHolder>>
    readonly handedIn: boolean
    readonly paired: boolean
  },
) =>
  Effect.gen(function* () {
    if (Option.isNone(services.runtime) || !input.paired) return
    const runtime = services.runtime.value
    const spaceFolders = yield* spaceFoldersOf(services, input.folder)
    const startsIn = input.startsIn
    const needed =
      startsIn === undefined ||
      spaceFolders.some((held) => held.folderId === startsIn.folderId)
        ? spaceFolders
        : [...spaceFolders, startsIn]
    for (const held of needed) {
      const custody = services.folders.folderHeadSeat(held.folderId).pipe(
        Effect.flatMap((seat) =>
          services.folders.head(seat.ownerPrincipal, held.folderId),
        ),
        Effect.flatMap((head) =>
          runtime.ensureVersionHere({
            folderId: held.folderId,
            versionId: head.ref.versionId,
            spaceId: held.spaceId,
            preferPairId: null,
          }),
        ),
      )
      const brought: Exit.Exit<unknown, unknown> = input.handedIn
        ? yield* Effect.exit(custody).pipe(
            Effect.timeoutOption(HOLDER_HEAD_WAIT_MILLIS),
            Effect.map(
              Option.getOrElse(() =>
                Exit.fail("The folder version is still arriving."),
              ),
            ),
          )
        : yield* Effect.exit(custody)
      if (Exit.isSuccess(brought)) continue
      const holder = yield* holderOf(services, held)
      const elsewhere = holder !== null && holder !== input.seen.here
      yield* Effect.logInfo(
        `Task ${input.taskId} waits for the newest version of ${held.displayName}, which has not reached this computer yet.`,
        {
          taskId: input.taskId,
          folderId: held.folderId,
          holderComputerId: holder,
          cause: Cause.pretty(brought.cause),
        },
      )
      yield* folderVersionNotHere({
        folder: held.displayName,
        ...(yield* pairedComputerWait(
          services.pairings,
          services.database,
          elsewhere ? holder : null,
        )),
        away: elsewhere && !input.seen.answered && !input.handedIn,
      })
    }
  })

type FolderCaptureAsks = {
  readonly inFlight: Map<string, Deferred.Deferred<void>>
  readonly joined: Map<string, Deferred.Deferred<void>>
}

const folderCaptureAsks = new WeakMap<object, FolderCaptureAsks>()

const asksOf = (services: FolderServices) => {
  const existing = folderCaptureAsks.get(services.database.db)
  if (existing !== undefined) return existing
  const created: FolderCaptureAsks = {
    inFlight: new Map(),
    joined: new Map(),
  }
  folderCaptureAsks.set(services.database.db, created)
  return created
}

const activePairs = (services: FolderServices) =>
  services.pairings
    .listActivePairedComputers()
    .pipe(
      Effect.map((pairs) => pairs.filter((pair) => pair.revokedAt === null)),
    )

const foldersOnAnotherComputer = (services: FolderServices, spaceId: string) =>
  Effect.gen(function* () {
    if (Option.isNone(services.runtime)) return []
    const runtime = services.runtime.value
    const held = yield* services.folders.folderRecords(
      Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(spaceId),
    )
    return yield* Effect.filter(
      held.map((entry) => entry.folder),
      (folder) =>
        runtime
          .folderOnThisComputer(folder.folderId)
          .pipe(Effect.map((folderPath) => folderPath === null)),
    )
  }).pipe(
    Effect.orElseSucceed((): ReadonlyArray<SpaceFolder> => []),
    Effect.withSpan("task.invocation.folder.elsewhere"),
  )

const headReachesHere = (
  services: FolderServices,
  folderPath: SpaceFolder,
  ordinal: number,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const seat = yield* services.folders.folderHeadSeat(folderPath.folderId)
      const headHere = services.folders
        .head(seat.ownerPrincipal, folderPath.folderId)
        .pipe(Effect.map((head) => head.ref.ordinal >= ordinal))
      if (yield* headHere) return
      const changes = yield* PubSub.subscribe(
        yield* openFolderHeadHub(services.database),
      )
      yield* pullSpacesFirst(services.database, [folderPath.spaceId])
      while (!(yield* headHere)) yield* PubSub.take(changes)
    }),
  )

const capturedByComputer = (
  services: FolderServices,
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
        `A Task starts from this computer's newest version of ${input.folder.displayName}: ${input.computerName} did not record it in time.`,
        { folderId: input.folder.folderId, cause },
      ),
    ),
    Effect.asVoid,
  )

const askComputersToCapture = (
  services: FolderServices,
  folderPath: SpaceFolder,
  computerKey: ComputerKeyService["Service"],
) =>
  Effect.gen(function* () {
    const pairs = yield* activePairs(services)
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
    Effect.provideService(OuterComputerPairingRepository, services.pairings),
  )

const askInFlight = (
  services: FolderServices,
  folderPath: SpaceFolder,
  computerKey: ComputerKeyService["Service"],
) =>
  Effect.gen(function* () {
    const { inFlight } = asksOf(services)
    const existing = inFlight.get(folderPath.folderId)
    if (existing !== undefined) return existing
    const finished = Deferred.makeUnsafe<void>()
    inFlight.set(folderPath.folderId, finished)
    yield* askComputersToCapture(services, folderPath, computerKey).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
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
      Effect.forkDetach,
    )
    return finished
  })

const asksThatWake = new WeakSet<Deferred.Deferred<void>>()

const wakeWhenAskEnds = (
  services: FolderServices,
  ask: Deferred.Deferred<void>,
) =>
  Effect.suspend(() => {
    if (Option.isNone(services.wakes) || asksThatWake.has(ask))
      return Effect.void
    asksThatWake.add(ask)
    return Deferred.await(ask).pipe(
      Effect.andThen(services.wakes.value.wake(["space"])),
      Effect.forkDetach,
      Effect.asVoid,
    )
  })

const folderComputer = (services: FolderServices, folderPath: SpaceFolder) =>
  folderComputerOf({
    folders: services.folders,
    headSeats: services.headSeats,
    localComputer: services.localComputer,
    folderOnThisComputer: (folderId) =>
      Option.isNone(services.runtime)
        ? Effect.succeed(null)
        : services.runtime.value.folderOnThisComputer(folderId),
    folderId: folderPath.folderId,
  })

const capturedAtItsComputer = (
  services: FolderServices,
  input: {
    readonly attemptId: string
    readonly spaceId: string
  },
) =>
  Effect.gen(function* () {
    if (Option.isNone(services.computerKey)) return
    const { joined } = asksOf(services)
    const keyOf = (folderPath: SpaceFolder) =>
      `${input.attemptId}\u0000${folderPath.folderId}`
    const elsewhere = yield* foldersOnAnotherComputer(services, input.spaceId)
    for (const folderPath of elsewhere) {
      const ask =
        joined.get(keyOf(folderPath)) ??
        (yield* askInFlight(services, folderPath, services.computerKey.value))
      joined.set(keyOf(folderPath), ask)
      const finished = yield* Deferred.await(ask).pipe(
        Effect.timeoutOption(HOLDER_HEAD_WAIT_MILLIS),
        Effect.withSpan("task.invocation.folder.capture_wait", {
          attributes: { attemptId: input.attemptId },
        }),
      )
      if (Option.isNone(finished)) {
        yield* wakeWhenAskEnds(services, ask)
        yield* folderVersionNotHere({
          folder: folderPath.displayName,
          ...(yield* pairedComputerWait(
            services.pairings,
            services.database,
            yield* folderComputer(services, folderPath).pipe(
              Effect.orElseSucceed(() => null),
            ),
          )),
          away: false,
        })
      }
    }
    for (const folderPath of elsewhere) joined.delete(keyOf(folderPath))
  })

const spaceFoldersOf = (services: FolderServices, folderPath: SpaceFolder) =>
  services.folders
    .ownerFolder(
      Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(folderPath.spaceId),
    )
    .pipe(
      Effect.map((owners) => [
        folderPath,
        ...(owners === null ? [] : [owners]),
      ]),
    )

export const newestFoldersHere = (
  services: FolderServices,
  input: {
    readonly taskId: string
    readonly attemptId?: string
    readonly folder: SpaceFolder
    readonly startsIn?: SpaceFolder
    readonly handedIn?: boolean
  },
) =>
  Effect.gen(function* () {
    const folderPaths = yield* spaceFoldersOf(services, input.folder)
    const paired = (yield* activePairs(services)).length > 0
    if (paired && input.attemptId !== undefined)
      yield* capturedAtItsComputer(services, {
        attemptId: input.attemptId,
        spaceId: input.folder.spaceId,
      })
    const seen = yield* headFromItsHolder(services, {
      taskId: input.taskId,
      spaceId: input.folder.spaceId,
      folder: input.folder,
      folders: folderPaths,
      paired,
    })
    yield* folderCustodyHere(services, {
      taskId: input.taskId,
      folder: input.folder,
      startsIn: input.startsIn,
      seen,
      handedIn: input.handedIn === true,
      paired,
    })
  })

const dependencyMergeInHead = (
  services: FolderServices,
  input: {
    readonly folder: SpaceFolder
    readonly dependencies: ReadonlyArray<string>
  },
) =>
  Effect.gen(function* () {
    const landed = yield* services.database.db
      .select({
        taskId: outerFolderCommitOperations.taskId,
        versionId: outerFolderCommitOperationItems.preparedVersionId,
      })
      .from(outerFolderCommitOperationItems)
      .innerJoin(
        outerFolderCommitOperations,
        eq(
          outerFolderCommitOperations.operationId,
          outerFolderCommitOperationItems.operationId,
        ),
      )
      .where(
        and(
          inArray(outerFolderCommitOperations.taskId, [...input.dependencies]),
          eq(outerFolderCommitOperations.status, "completed"),
          eq(outerFolderCommitOperationItems.folderId, input.folder.folderId),
          eq(outerFolderCommitOperationItems.status, "finalized"),
        ),
      )
    if (landed.length === 0) return
    const seat = yield* services.folders.folderHeadSeat(input.folder.folderId)
    const held = new Set<string>()
    let cursor: SpaceFolderVersion["ref"]["versionId"] | null =
      (yield* services.folders.head(seat.ownerPrincipal, input.folder.folderId))
        .ref.versionId
    for (
      let read = 0;
      cursor !== null &&
      read < HEAD_ANCESTRY_READ &&
      landed.some((merge) => !held.has(merge.versionId));
      read++
    ) {
      held.add(cursor)
      cursor =
        (yield* services.folders.getVersion(seat.ownerPrincipal, cursor))
          .parentVersionRef?.versionId ?? null
    }
    if (cursor !== null) return
    const arriving = landed.find((merge) => !held.has(merge.versionId))
    if (arriving === undefined) return
    const holder = yield* services.headSeats.holder(seat)
    const here = (yield* services.localComputer.current()).computerId
    yield* dependencyMergeArriving({
      taskId: arriving.taskId,
      folder: input.folder.displayName,
      ...(yield* pairedComputerWait(
        services.pairings,
        services.database,
        holder === here ? null : holder,
      )),
    })
  })

export const computersOfAMerge = (
  services: FolderServices,
  input: {
    readonly folder: SpaceFolder
    readonly heldOn: string | null
  },
) =>
  Effect.gen(function* () {
    const folderPaths = yield* spaceFoldersOf(services, input.folder)
    const computers = yield* Effect.forEach(folderPaths, (folderPath) =>
      folderComputer(services, folderPath),
    )
    const heads = yield* Effect.forEach(folderPaths, (folderPath) =>
      services.folders.folderHeadSeat(folderPath.folderId).pipe(
        Effect.flatMap(services.headSeats.holder),
        Effect.orElseSucceed(() => null),
      ),
    )
    const here = (yield* services.localComputer.current()).computerId
    const all = [
      ...new Set(
        [input.heldOn, ...computers, ...heads].filter(
          (computerId): computerId is string =>
            computerId !== null && computerId !== here,
        ),
      ),
    ]
    const gone = Option.isNone(services.availability)
      ? new Set<string>()
      : yield* services.availability.value.away(all)
    const away = all.find((computerId) => gone.has(computerId)) ?? null
    const named = away ?? all[0] ?? null
    return {
      away,
      computer:
        named === null
          ? null
          : (yield* pairedComputerWait(
              services.pairings,
              services.database,
              named,
            )).computer,
    }
  })

export const dependencyMergesHere = (
  services: FolderServices,
  input: {
    readonly folder: SpaceFolder
    readonly dependencies: ReadonlyArray<string>
  },
) =>
  Effect.gen(function* () {
    if (input.dependencies.length === 0) return
    const owners = yield* services.folders.ownerFolder(
      Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(input.folder.spaceId),
    )
    for (const folderPath of [
      input.folder,
      ...(owners === null ? [] : [owners]),
    ])
      yield* dependencyMergeInHead(services, {
        folder: folderPath,
        dependencies: input.dependencies,
      })
  })
