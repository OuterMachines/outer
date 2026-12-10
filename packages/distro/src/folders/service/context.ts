import { NO_COMMITS } from "#outer/commits/commits-made"
import { FolderMergeRefused } from "#outer/folders/folder-merge-types"
import { GatewayEventBus } from "@outer/gate"
import type { SpaceFolder } from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { ObjectStoreServiceApi } from "@outer/services/object-store"
import type {
  FolderContentError,
  FolderContentStore,
} from "@outer/services/folder-content"
import { Effect, Ref } from "effect"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { FileSystem } from "effect/FileSystem"
import {
  removeSetAsideStaging,
  setStagingAside,
  stagingFolderOf,
} from "#outer/folders/staging-folders"
import { Path } from "effect/Path"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { FolderKindRegistry } from "#outer/folders/kind-registry"
import { NativeManagedFolderProvider } from "#outer/folders/native-managed-folder-provider"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { RepositoryRemoteRelays } from "#outer/folders/remote-relays"
import {
  LoadedPlugins,
  withSpacePlugins,
} from "#outer/plugins/loaded-plugins-service"
import { FolderContentSources } from "#outer/folders/folder-content-sources"
import {
  type FolderSettlementFaultPoint,
  FolderSettlementFaultProbe,
  runtimeError,
} from "#outer/folders/service/shared"
import { TASK_BRANCHES_UNAVAILABLE } from "#outer/folders/branches/branch-plumbing"
import type { FolderMergePlumbing } from "#outer/folders/service"
import * as Crypto from "@outer/utils/crypto"

export function makeFolderRuntimeContext(input: {
  readonly objects: ObjectStoreServiceApi
  readonly content: FolderContentStore
  readonly root: string
  readonly workspaceRoot?: string
  readonly computerRoots?: Readonly<Record<string, string>>
}) {
  return Effect.gen(function* () {
    const digestCrypto = yield* Crypto.Crypto

    const repository = yield* SpaceFolderRepository

    const database = yield* SqliteGatewayDatabase

    const registry = yield* FolderKindRegistry

    const fileSystem = yield* FileSystem

    const path = yield* Path

    const background = yield* Effect.scope

    const workspaceRoot =
      input.workspaceRoot ?? path.join(input.root, "workspaces")

    const stagingFolder = stagingFolderOf(path, input.root)

    yield* removeSetAsideStaging(
      yield* setStagingAside([input.root, workspaceRoot]),
    ).pipe(Effect.forkIn(background))

    const localComputerIdentity = yield* LocalComputerIdentity

    const localComputer = yield* localComputerIdentity.current()

    const eventBus = yield* Effect.serviceOption(GatewayEventBus)

    const settlementFaultProbe = yield* FolderSettlementFaultProbe

    const folderMergePlumbing = yield* Ref.make<FolderMergePlumbing>({
      ask: () => Effect.succeed(false),
      accountCopy: () => Effect.void,
      accountRevision: () => Effect.succeed(null),
      messageFileSources: () => Effect.succeed([]),
      merge: () =>
        Effect.fail(
          new FolderMergeRefused({
            code: "unsupported",
            message: "This computer does not merge folder changes.",
          }),
        ),
      taskMerges: null,
      ownerFolderPin: (folder) =>
        Effect.succeed({
          descriptor: folder.descriptor,
          next: 1,
          pending: null,
        }),
      askOwnerFolderPin: () => Effect.succeed(false),
      closeOwnerFolderPin: () => Effect.void,
      taskCommits: () => Effect.succeed(NO_COMMITS),
      ownerCommits: () => Effect.succeed(NO_COMMITS),
      taskBranches: TASK_BRANCHES_UNAVAILABLE,
    })

    const settlementCheckpoint = (input: {
      readonly point: FolderSettlementFaultPoint
      readonly operationId: string
      readonly taskId: string
      readonly folderId?: SpaceFolder["folderId"]
    }) =>
      settlementFaultProbe.checkpoint({
        ...input,
        folderId: input.folderId ?? null,
      })

    const assertFetchComputerAuthorized = (computerId: string) =>
      computerId === localComputer.computerId
        ? Effect.void
        : Effect.fail(
            runtimeError(
              "custody_fetch_unauthorized",
              "Only the computer that runs an Attempt fetches its Folder content.",
            ),
          )

    const nativeProvider = yield* NativeManagedFolderProvider
    const nativeManagedProvider = nativeProvider.call
    const holdNativeViews = nativeProvider.holdViews

    const contentSources = yield* Effect.serviceOption(FolderContentSources)

    const remoteRelays = yield* RepositoryRemoteRelays

    const loadedPlugins = yield* Effect.serviceOption(LoadedPlugins)

    const inSpacePlugins = (spaceId: string) =>
      withSpacePlugins(loadedPlugins, spaceId)

    const contentFailure = (cause: FolderContentError) =>
      runtimeError(
        cause.code === "storage_insufficient"
          ? "storage_insufficient"
          : "provider_unavailable",
        cause.message,
        undefined,
        cause,
      )

    const availability = yield* Effect.serviceOption(ComputerAvailability)
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    const computerKey = yield* Effect.serviceOption(ComputerKeyService)
    return {
      input,
      digestCrypto,
      repository,
      database,
      registry,
      fileSystem,
      path,
      background,
      workspaceRoot,
      stagingFolder,
      localComputerIdentity,
      localComputer,
      eventBus,
      settlementFaultProbe,
      folderMergePlumbing,
      settlementCheckpoint,
      assertFetchComputerAuthorized,
      nativeManagedProvider,
      holdNativeViews,
      contentSources,
      remoteRelays,
      loadedPlugins,
      inSpacePlugins,
      contentFailure,
      availability,
      pairings,
      computerKey,
    }
  })
}

export type FolderRuntimeContextScope = Effect.Success<
  ReturnType<typeof makeFolderRuntimeContext>
>
