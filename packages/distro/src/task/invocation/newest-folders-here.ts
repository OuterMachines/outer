import { leadOwnerId, type LeadOwner } from "@outer/gate/contracts/lead"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SPACE_SKILLS_DIRECTORY } from "@outer/gate/contracts/prepared-skill"
import {
  SPACE_INSTRUCTIONS_PATH,
  SPACE_RULES_DIRECTORY,
} from "@outer/gate/contracts/space-rules"
import { manifestAddressOf } from "#outer/folders/space-folder-files"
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
  Deferred,
  Effect,
  Duration,
  Exit,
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
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { LeadClients } from "#outer/lead/lead-client"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { outerRecords } from "#outer/lead/records-schema"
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
  readonly localComputer: LocalComputerIdentity["Service"]
  readonly pairings: OuterComputerPairingRepository["Service"]
  readonly database: SqliteGatewayDatabaseService
  readonly availability: Option.Option<ComputerAvailability["Service"]>
  readonly computerKey: Option.Option<ComputerKeyService["Service"]>
  readonly wakes: Option.Option<AttemptWakes["Service"]>
  readonly leadClients: Option.Option<LeadClients["Service"]>
}

export const folderServices = Effect.gen(function* () {
  const folders = yield* Effect.serviceOption(SpaceFolderRepository)
  const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
  const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
  const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
  if (
    Option.isNone(folders) ||
    Option.isNone(localComputer) ||
    Option.isNone(pairings) ||
    Option.isNone(database)
  )
    return Option.none<FolderServices>()
  return Option.some({
    folders: folders.value,
    runtime: yield* Effect.serviceOption(SpaceFolderRuntimeService),
    availability: yield* Effect.serviceOption(ComputerAvailability),
    computerKey: yield* Effect.serviceOption(ComputerKeyService),
    wakes: yield* Effect.serviceOption(AttemptWakes),
    leadClients: yield* Effect.serviceOption(LeadClients),
    localComputer: localComputer.value,
    pairings: pairings.value,
    database: database.value,
  })
})

const ownerOfPrincipal = (principal: OwnerPrincipalRef): LeadOwner =>
  principal.kind === "context_identity"
    ? {
        kind: "context_identity",
        contextIdentityId: principal.contextIdentityId,
      }
    : { kind: "collective", collectiveContextId: principal.collectiveContextId }

const decodeHeadEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ entry: Schema.String })),
)

const headWriterOf = (
  database: SqliteGatewayDatabaseService,
  ownerId: string,
  folderId: string,
) =>
  Effect.gen(function* () {
    const object = yield* database.db
      .select({ valueJson: outerLeadObjects.valueJson })
      .from(outerLeadObjects)
      .where(
        and(
          eq(outerLeadObjects.owner, ownerId),
          eq(outerLeadObjects.key, `folder/${folderId}/head`),
        ),
      )
      .get()
    if (object === undefined) return null
    const parsed = decodeHeadEntry(object.valueJson)
    if (Option.isNone(parsed)) return null
    const record = yield* database.db
      .select({ computer: outerRecords.authorComputerId })
      .from(outerRecords)
      .where(eq(outerRecords.recordId, parsed.value.entry))
      .get()
    return record?.computer ?? null
  }).pipe(Effect.orElseSucceed(() => null))

const folderCustodyHere = (
  services: FolderServices,
  input: {
    readonly taskId: string
    readonly folder: SpaceFolder
    readonly startsIn: SpaceFolder | undefined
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
      const located = yield* services.folders
        .folderHead(held.folderId)
        .pipe(Effect.option)
      const owner = Option.map(located, (found) =>
        ownerOfPrincipal(found.ownerPrincipal),
      )
      const client =
        Option.isSome(services.leadClients) && Option.isSome(owner)
          ? Option.some(services.leadClients.value.of(owner.value))
          : Option.none()
      const keepsFiles = Option.isNone(client)
        ? true
        : yield* client.value.keepsFiles
      const isLead = Option.isNone(client)
        ? false
        : yield* client.value.inProcess
      if (isLead && !keepsFiles) continue
      const custody = services.folders.folderHead(held.folderId).pipe(
        Effect.flatMap((located) =>
          services.folders.head(located.ownerPrincipal, held.folderId),
        ),
        Effect.flatMap((head) =>
          Option.match(manifestAddressOf(head), {
            onNone: () =>
              runtime.ensureVersionHere({
                folderId: held.folderId,
                versionId: head.ref.versionId,
                spaceId: held.spaceId,
                preferPairId: null,
              }),
            onSome: (manifestAddress) =>
              runtime.ensureManifestPaths({
                spaceId: held.spaceId,
                folderId: held.folderId,
                manifestAddress,
                preferPairId: null,
                paths: [
                  SPACE_INSTRUCTIONS_PATH,
                  SPACE_RULES_DIRECTORY,
                  SPACE_SKILLS_DIRECTORY,
                ],
              }),
          }),
        ),
      )
      const brought = yield* Effect.exit(custody)
      if (Exit.isSuccess(brought)) continue
      yield* askAgainLater(services)
      yield* Effect.logInfo(
        `Task ${input.taskId} waits for the newest version of ${held.displayName}, which has not reached this computer yet.`,
        {
          taskId: input.taskId,
          folderId: held.folderId,
          cause: Cause.pretty(brought.cause),
        },
      )
      const writerId =
        !keepsFiles && Option.isSome(owner)
          ? yield* headWriterOf(
              services.database,
              leadOwnerId(owner.value),
              held.folderId,
            )
          : null
      yield* folderVersionNotHere({
        folder: held.displayName,
        ...(yield* pairedComputerWait(
          services.pairings,
          services.database,
          writerId,
        )),
        away: !keepsFiles && writerId !== null,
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

const FOLDER_ASKED_AGAIN = Duration.seconds(30)

const askingAgain = new WeakSet<object>()

const askAgainLater = (services: FolderServices) =>
  Effect.suspend(() => {
    if (Option.isNone(services.wakes)) return Effect.void
    const wakes = services.wakes.value
    if (askingAgain.has(wakes)) return Effect.void
    askingAgain.add(wakes)
    return Effect.sleep(FOLDER_ASKED_AGAIN).pipe(
      Effect.andThen(Effect.sync(() => askingAgain.delete(wakes))),
      Effect.andThen(wakes.wake(["space"])),
      Effect.forkDetach,
      Effect.asVoid,
    )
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
    localComputer: services.localComputer,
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
  },
) =>
  Effect.gen(function* () {
    const paired = (yield* activePairs(services)).length > 0
    if (paired && input.attemptId !== undefined)
      yield* capturedAtItsComputer(services, {
        attemptId: input.attemptId,
        spaceId: input.folder.spaceId,
      })
    yield* folderCustodyHere(services, {
      taskId: input.taskId,
      folder: input.folder,
      startsIn: input.startsIn,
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
    const located = yield* services.folders.folderHead(input.folder.folderId)
    const held = new Set<string>()
    let cursor: SpaceFolderVersion["ref"]["versionId"] | null =
      (yield* services.folders.head(
        located.ownerPrincipal,
        input.folder.folderId,
      )).ref.versionId
    for (
      let read = 0;
      cursor !== null &&
      read < HEAD_ANCESTRY_READ &&
      landed.some((merge) => !held.has(merge.versionId));
      read++
    ) {
      held.add(cursor)
      cursor =
        (yield* services.folders.getVersion(located.ownerPrincipal, cursor))
          .parentVersionRef?.versionId ?? null
    }
    if (cursor !== null) return
    const arriving = landed.find((merge) => !held.has(merge.versionId))
    if (arriving === undefined) return
    yield* dependencyMergeArriving({
      taskId: arriving.taskId,
      folder: input.folder.displayName,
      ...(yield* pairedComputerWait(
        services.pairings,
        services.database,
        null,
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
    const here = (yield* services.localComputer.current()).computerId
    const all = [
      ...new Set(
        [input.heldOn, ...computers].filter(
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
