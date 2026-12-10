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
import {
  type SpaceFolder,
  SpaceFolderSpaceIdSchema,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import { and, eq, inArray } from "drizzle-orm"
import { Cause, Effect, Duration, Exit, Option, Schema } from "effect"
import {
  outerFolderCommitOperationItems,
  outerFolderCommitOperations,
} from "#outer/database/space-folder-schema"
import { AttemptWakes } from "#outer/execution-host/attempt-wakes"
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
import { startCaptureRemoteFolder } from "#outer/folders/peer-folder-capture"
import { folderHeadWriterComputer } from "#outer/folders/folder-head-objects"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { LeadClients } from "#outer/lead/lead-client"
import {
  dependencyMergeArriving,
  folderVersionNotHere,
} from "#outer/task/invocation/start-refusal"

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

const headWriterOf = (
  database: SqliteGatewayDatabaseService,
  ownerId: string,
  folderId: string,
) => folderHeadWriterComputer(database, { owner: ownerId, folderId })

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

const activePairs = (services: FolderServices) =>
  services.pairings
    .listActivePairedComputers()
    .pipe(
      Effect.map((pairs) => pairs.filter((pair) => pair.revokedAt === null)),
    )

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

const folderComputer = (services: FolderServices, folderPath: SpaceFolder) =>
  folderComputerOf({
    folders: services.folders,
    localComputer: services.localComputer,
    folderId: folderPath.folderId,
  })

const neededStartFolders = (
  services: FolderServices,
  folderPath: SpaceFolder,
  startsIn: SpaceFolder | undefined,
) =>
  spaceFoldersOf(services, folderPath).pipe(
    Effect.map((spaceFolders) =>
      startsIn === undefined ||
      spaceFolders.some((held) => held.folderId === startsIn.folderId)
        ? spaceFolders
        : [...spaceFolders, startsIn],
    ),
  )

const refreshStartFoldersAsync = (
  services: FolderServices,
  input: {
    readonly folder: SpaceFolder
    readonly startsIn: SpaceFolder | undefined
  },
) =>
  Effect.gen(function* () {
    if (Option.isNone(services.runtime) || Option.isNone(services.computerKey))
      return
    const runtime = services.runtime.value
    const peerCapture = {
      folders: services.folders,
      localComputer: services.localComputer,
      database: services.database,
      pairings: Option.some(services.pairings),
      availability: services.availability,
      computerKey: services.computerKey,
      folderOnThisComputer: runtime.folderOnThisComputer,
    }
    const needed = yield* neededStartFolders(
      services,
      input.folder,
      input.startsIn,
    )
    for (const held of needed)
      yield* startCaptureRemoteFolder(peerCapture, held.folderId)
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
      yield* refreshStartFoldersAsync(services, {
        folder: input.folder,
        startsIn: input.startsIn,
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
