import { makeProofStore } from "@outermachines/volume"
import { makeCommittedRanges } from "#outer/folders/committed-ranges"
import { ownerPrewarmGrantedFolders } from "#outer/folders/prewarm"
import { prewarmFolderIdOfTask } from "#outer/folders/prewarm-tasks"
import {
  type FolderOrigin,
  type HeldAdvance,
  type HeldBranch,
  type HeldChange,
  type HeldCheckoutPlan,
  type HeldClashesWithCheckout,
  makeFolderRuntimeHeld,
} from "#outer/folders/service/held"
import { makeFolderRuntimeMerges } from "#outer/folders/service/merges"
import { HELD_ASIDE } from "@outer/services/folder-kind/copy-tree"
import { makeFolderRuntimeVersions } from "#outer/folders/service/versions"
import {
  type MessageFileSource,
  type OwnFileSources,
  type OwnSkillFolder,
  OUTER_SKILLS_HARNESS,
  ownSourceFiles,
  skillFoldersInOrder,
  writeOwnSourceFiles,
} from "#outer/task/invocation/runtime/own-task-files"
import {
  pullsFolderOf,
  settlePullsAtStart,
  settlePullsLeftUndone,
} from "#outer/folders/copy-on-edit/pull-journal"
import {
  makeTaskBranchRuntime,
  type TaskBranchRuntimeApi,
} from "#outer/folders/branches/runtime"
import type { TaskPullHeads } from "#outer/folders/branches/pulls"
import type { TaskBranchesApi } from "#outer/folders/branches/task-branches-api"
import {
  type FolderRuntimeBranchesApi,
  makeFolderRuntimeBranches,
} from "#outer/folders/service/branches"
import {
  makeFolderRuntimePulls,
  type TaskCopyFetched,
  type TaskCopyFetchSource,
  type TaskCopyPulled,
  type TaskCopyPullLine,
  type TaskCopyPullResolution,
} from "#outer/folders/service/pulls"
import type { SealedEditCopy } from "@outer/gate/contracts/task"
import type {
  MergedFolder,
  DroppedBranch,
  RestoredFolder,
  RestoreTarget,
  TaskMergeRequest,
  TaskMergeResult,
  UnmergedChanges,
} from "#outer/folders/task-merge-types"
import type { TaskBranchVersions } from "#outer/folders/task-branch-versions"
import type { WaitingMerge } from "#outer/folders/waiting-merges"
import {
  type FolderMergeOutcome,
  FolderMergeRefused,
  type FolderMergeRequest,
} from "#outer/folders/folder-merge-types"
import type { JournalAuthorInput } from "#outer/journal/journal-service"
import {
  commitFolderTreeEntries,
  commitSpaceFolderFiles,
  commitStagedSpaceFolderFiles,
  stageSpaceFolderFiles,
  manifestAddressOf,
  readSpaceFolderFile,
  readSpaceFolderManifest,
  readSpaceFolderBytes,
  readSpaceFolderText,
  type SpaceFolderFile,
  type SpaceFolderFileChange,
  type SpaceFolderListing,
} from "#outer/folders/space-folder-files"
import {
  realFolderInTaskFolder,
  TASK_TEMPORARY,
  type TaskFolderLink,
} from "#outer/folders/copy-on-edit/task-folder"
import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import {
  type EditCopy,
  liveCopiesOf,
  liveCopy,
} from "#outer/folders/copy-on-edit/copies"
import {
  makeFolderRuntimeCopyChanges,
  type NamedCopyPaths,
} from "#outer/folders/service/copy-changes"
import {
  type LeftBehindNews,
  untoldLeftBehind,
} from "#outer/folders/copy-on-edit/held-aside"
import type { PlaceCopyChanges } from "#outer/folders/copy-on-edit/place-copies"
import type { FolderContentCollectorApi } from "#outer/folders/content-collection"
import type { OwnerFolderSync } from "#outer/folders/owner-folder"
import type {
  OwnerFolderPin,
  FolderUnpinned,
} from "#outer/folders/owner-folder-pin"
import type { FolderVersionCustodyRequest } from "#outer/folders/version-custody"
import {
  MergeFolderOntoRequestSchema,
  MergeFolderOntoResponseSchema,
  PrepareFolderIntegrationRequestSchema,
  PrepareFolderIntegrationResponseSchema,
} from "@outer/services/folder-kind"
import {
  type TaskFolderBinding,
  type IssueFolderFetchGrantInput,
  type IssueFolderFetchGrantResult,
  type FolderCustodyFetchInput,
  type FolderCustodyFetchResult,
  type FolderCustodyFetchSpool,
  type FolderDiffArtifactInput,
  type FolderDiffArtifactResult,
  type FolderLiveDiffChangeSet,
  type FolderSettlementChangeSet,
  type FolderLogicalMaterializationEntry,
  type FolderLogicalMaterializationSet,
  type SpaceFolder,
  SpaceFolderError,
  SpaceFolderIdSchema,
  SpaceFolderSpaceIdSchema,
  type SpaceFolderRegistrationInput,
  type FolderAuthority,
  type FolderCaptureSource,
  type FolderLeadBundleRef,
  type ManagedFileTreeEntry,
  type ManagedFileTreeNodeEntry,
  type SpaceFolderVersion,
  type SpaceFolderVersionId,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type {
  PlaceFolderViews,
  TaskPlaceBinding,
} from "@outer/gate/contracts/place"
import type { FolderProviderOpaqueValue } from "@outer/gate/contracts/folder-kind-provider"
import type { CheckoutHolds } from "#outer/folders/copy-on-edit/place-holds"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import {
  type HostedFolderFill,
  makeHostedFolderFill,
} from "#outer/folders/hosted-fill"
import {
  makeFileObjectStore,
  type ObjectStoreServiceApi,
} from "@outer/services/object-store"
import {
  FolderContentError,
  objectStoreFolderContent,
  type FolderContentRef,
  type FolderContentStore,
} from "@outer/services/folder-content"
import {
  BunChildProcessSpawner,
  BunFileSystem,
  BunPath,
} from "@effect/platform-bun"
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  PubSub,
  Ref,
  Result,
  Schema,
  Scope,
  Stream,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import type { CommitsInFolder } from "#outer/commits/commits-made"
import { startWarming } from "#outer/folders/copy-on-edit/warm-copy"
import {
  applyHostFolderBase,
  captureHostFolderBase,
  folderVersionShown,
  execFolderBaseContents,
  execFolderBaseEntries,
  execFolderBaseLayer,
  type FolderBaseApplied,
  folderBaseClassOf,
  folderBaseDeclared,
  folderBaseDigests,
  folderBaseFresh,
  folderBasePrepared,
  type FolderBaseKey,
  folderBaseKeysIn,
  folderDiskKey,
  type FolderBaseOutputsOf,
  type FolderBaseTaken,
  folderBaseTakers,
  forgetFolderBaseTaker,
  folderBaseVersionsKept,
  holdHostedFolderBases,
  hostedFolderBasesUsed,
  isHostFolderBaseClass,
  isPrewarmTask,
  keepExecFolderBase,
  keepFolderImage,
  keepHostedFolderBase,
  markFolderBaseFresh,
  removeFolderBase,
  removeFolderBases,
  takeFolderBase,
  takenFolderBase,
} from "#outer/folders/folder-bases"
import {
  ignoredBelow,
  ignoredInEntries,
} from "#outer/folders/managed-ignored-paths"
import { stagingFolderOf } from "#outer/folders/staging-folders"
import { Path } from "effect/Path"
import { folderKindRegistryLayer } from "#outer/folders/kind-registry"
import {} from "#outer/folders/managed-file-tree"
import { nodeStreamingHashLayer } from "@outer/services/streaming-hash"
import { spaceFoldersRoot } from "#outer/folders/current-tree-files"
import type {
  PlaceCopyDisk,
  PlaceSparePrewarmRead,
} from "@outer/services/place"
import { nativeManagedFolderProviderLayer } from "#outer/folders/native-managed-folder-provider"
import type {
  PreparedFolderRegistration,
  FolderProvisionBindingRead,
  SpaceFolderRepositoryApi,
  SpaceFolderRole,
} from "#outer/folders/repository"
import type { StoredValuesApi } from "#outer/execution-core/stored-values"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { makeFolderRuntimeContext } from "#outer/folders/service/context"
import { makeFolderRuntimeContent } from "#outer/folders/service/content"
import { makeFolderRuntimeKinds } from "#outer/folders/service/kinds"
import { makeFolderRuntimeCopies } from "#outer/folders/service/copies"
import { makeFolderRuntimeFetch } from "#outer/folders/service/fetch"
import { makeFolderRuntimeRecovery } from "#outer/folders/service/recovery"
import { makeFolderRuntimeTrees } from "#outer/folders/service/trees"
import { makeFolderRuntimeRetirement } from "#outer/folders/service/retirement"
import {
  FolderSettlementFaultProbe,
  mapRuntimeFailure,
} from "#outer/folders/service/shared"
export { CHANGES_PENDING } from "#outer/folders/service/shared"

import * as Crypto from "@outer/utils/crypto"

const FOLDER_BASE_CAPTURE_LIMIT = "10 minutes"
const BASE_CONTENT_CHECKS_AT_ONCE = 32

const heldContentFailure = (cause: FolderContentError | SpaceFolderError) =>
  cause instanceof FolderContentError
    ? cause
    : new FolderContentError({
        code: "content_unavailable",
        message: cause.message,
      })

const RuntimeApiMarkerSchema = Schema.Struct({
  serviceId: Schema.Literal("@outer/distro/SpaceFolderRuntimeService"),
})

type RuntimeApiMarker = Schema.Schema.Type<typeof RuntimeApiMarkerSchema>

export type SpaceFolderTree = {
  readonly root: string
  readonly tree: string
}

export type SealedTaskCopy = {
  readonly copyId: string
  readonly folderId: string
  readonly computerId: string
  readonly baseVersionId: string
  readonly sealedVersionId: string | null
  readonly changeSet: FolderSettlementChangeSet | null
  readonly readChangeSet?: Effect.Effect<
    FolderSettlementChangeSet,
    SpaceFolderError
  >
}

export type MergedOnto =
  | Exclude<
      Schema.Schema.Type<typeof MergeFolderOntoResponseSchema>,
      { readonly outcome: "merged" }
    >
  | (Extract<
      Schema.Schema.Type<typeof MergeFolderOntoResponseSchema>,
      { readonly outcome: "merged" }
    > & { readonly folder: string })

export type SpaceFolderRegistrationOptions = {
  readonly role?: SpaceFolderRole
  readonly folder?: string
  readonly folderId?: SpaceFolder["folderId"]
  readonly source?: FolderCaptureSource
  readonly authority?: FolderAuthority
  readonly author?: OwnerPrincipalRef
}

export type PreparedSpaceFolderRegistration =
  | { readonly kind: "held"; readonly folder: SpaceFolder }
  | {
      readonly kind: "prepared"
      readonly initialMirrorPath?: string
      readonly registration: PreparedFolderRegistration
    }

export type TaskFilesCommit = {
  readonly taskId: string
  readonly copyId: string
  readonly title: string
  readonly base: SpaceFolderVersionRef
  readonly parent: SpaceFolderVersionRef
  readonly parentProvider?: FolderProviderOpaqueValue
  readonly files: string
  readonly written: ReadonlyArray<{
    readonly path: string
    readonly executable: boolean
  }>
  readonly removed: ReadonlyArray<string>
  readonly leftOut?: ReadonlyArray<string>
  readonly heldBases?: ReadonlyArray<HeldPathBase>
}

export type HeldPathBase = {
  readonly path: string
  readonly versionId: string
}

type HostedPrewarmTree = {
  readonly folderId: string
  readonly taskId: string
  readonly placeId: string
  readonly personId: string
  readonly root: Effect.Effect<string, Error>
}

export type SpaceFolderRuntimeServiceApi = RuntimeApiMarker &
  FolderRuntimeBranchesApi & {
    readonly commitTaskFiles: (
      actor: OwnerPrincipalRef,
      input: TaskFilesCommit,
    ) => Effect.Effect<SealedTaskCopy, SpaceFolderError>
    readonly prepareMerge: (
      actor: OwnerPrincipalRef,
      input: Omit<
        Schema.Schema.Type<typeof PrepareFolderIntegrationRequestSchema>,
        "context" | "custody"
      >,
    ) => Effect.Effect<
      Schema.Schema.Type<typeof PrepareFolderIntegrationResponseSchema>,
      SpaceFolderError
    >
    readonly taskBranches: TaskBranchRuntimeApi
    readonly startTaskCopyAt: TaskBranchesApi["start"]
    readonly branchPullHeads: TaskBranchesApi["pullHeads"]
    readonly deleteNamedLine: TaskBranchesApi["deleteLine"]
    readonly answerTaskBranch: TaskBranchesApi["answer"]
    readonly mergeOnto: (
      actor: OwnerPrincipalRef,
      input: Omit<
        Schema.Schema.Type<typeof MergeFolderOntoRequestSchema>,
        "context" | "custody" | "folder"
      >,
    ) => Effect.Effect<MergedOnto, SpaceFolderError>
    readonly discardMerge: (
      actor: OwnerPrincipalRef,
      taskId: string,
      idempotencyKey: string,
    ) => Effect.Effect<void, SpaceFolderError>
    readonly finalizeMerge: (
      taskId: string,
      idempotencyKey: string,
    ) => Effect.Effect<void, SpaceFolderError>
    readonly content: FolderContentStore
    readonly contentByteLength: (
      contentDigest: string,
    ) => Effect.Effect<number | null, SpaceFolderError>
    readonly manifestFiles: (
      folderId: SpaceFolder["folderId"],
      manifestAddress: string,
    ) => Effect.Effect<
      ReadonlyArray<{
        readonly contentDigest: string
        readonly byteLength: number
      }>,
      SpaceFolderError
    >
    readonly manifestChangedPaths: (
      folderId: SpaceFolder["folderId"],
      beforeManifestAddress: string,
      afterManifestAddress: string,
    ) => Effect.Effect<ReadonlyArray<string>, SpaceFolderError>
    readonly versionChangedPaths: (
      folderId: SpaceFolder["folderId"],
      beforeVersionId: SpaceFolderVersion["ref"]["versionId"],
      afterVersionId: SpaceFolderVersion["ref"]["versionId"],
    ) => Effect.Effect<Option.Option<ReadonlyArray<string>>, SpaceFolderError>
    readonly sealedChangedPaths: (
      sealedVersionId: string,
    ) => ReadonlyArray<string> | undefined
    readonly ensureManifestContent: (input: {
      readonly spaceId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly manifestAddress: string
      readonly preferPairId: string | null
    }) => Effect.Effect<void, SpaceFolderError>
    readonly contentArriving: (spaceId: string) => Effect.Effect<void>
    readonly manifestDifference: (
      heldManifestAddress: string,
      manifestAddress: string,
    ) => Effect.Effect<
      {
        readonly listed: ReadonlyArray<string>
        readonly bases: ReadonlyMap<string, string>
      },
      SpaceFolderError
    >
    readonly treeEdits: (
      baseAddress: string,
      treeAddress: string,
    ) => Effect.Effect<Uint8Array, SpaceFolderError>
    readonly manifestBytesHere: (
      manifestAddress: string,
    ) => Effect.Effect<number | null, SpaceFolderError>
    readonly ensureVersionHere: (input: {
      readonly spaceId: string
      readonly folderId: string
      readonly versionId: string
      readonly preferPairId: string | null
    }) => Effect.Effect<void, SpaceFolderError>
    readonly bringVersionHere: (input: {
      readonly spaceId: string
      readonly folderId: string
      readonly versionId: string
    }) => Effect.Effect<void>
    readonly exportVersionBundle: (
      request: FolderVersionCustodyRequest & {
        readonly heldVersionId: string | null
      },
    ) => Effect.Effect<FolderContentRef, SpaceFolderError>
    readonly exportLeadBundle: (input: {
      readonly folder: SpaceFolder
      readonly version: SpaceFolderVersion
      readonly parentVersionId: SpaceFolderVersionId | null
      readonly forceSnapshot?: boolean
    }) => Effect.Effect<FolderLeadBundleRef, SpaceFolderError>
    readonly ensureVersionCustody: (
      request: FolderVersionCustodyRequest & {
        readonly spaceId: string
        readonly preferPairId: string | null
      },
    ) => Effect.Effect<void, SpaceFolderError>
    readonly holdsVersion: (
      request: FolderVersionCustodyRequest,
    ) => Effect.Effect<boolean>
    readonly versionOnThisComputer: (
      request: FolderVersionCustodyRequest,
    ) => Effect.Effect<boolean, SpaceFolderError>
    readonly hasPreparedVersion: (
      request: FolderVersionCustodyRequest & {
        readonly placeId: string
        readonly onDisk: boolean
      },
    ) => Effect.Effect<boolean>
    readonly custodyArrivals: Stream.Stream<void>
    readonly preparedBundles: (
      request: FolderVersionCustodyRequest,
    ) => Effect.Effect<ReadonlyArray<FolderContentRef>, SpaceFolderError>
    readonly bundles: FolderContentStore
    readonly spaceFolderFile: (input: {
      readonly version: SpaceFolderVersion
      readonly path: string
    }) => Effect.Effect<SpaceFolderFile | null, SpaceFolderError>
    readonly versionHoldsFile: (
      actor: OwnerPrincipalRef,
      input: {
        readonly version: SpaceFolderVersion
        readonly path: string
      },
    ) => Effect.Effect<boolean, SpaceFolderError>
    readonly committedDirectory: (
      version: SpaceFolderVersion,
      prefix: string,
    ) => Effect.Effect<
      ReadonlyArray<ManagedFileTreeNodeEntry> | undefined,
      SpaceFolderError
    >
    readonly spaceFolderManifest: (
      version: SpaceFolderVersion,
    ) => Effect.Effect<SpaceFolderListing, SpaceFolderError>
    readonly spaceFolderText: (
      contentDigest: string,
      version?: SpaceFolderVersion,
    ) => Effect.Effect<string, SpaceFolderError>
    readonly committedRanges: ReturnType<typeof makeCommittedRanges>
    readonly spaceFolderBytes: (
      contentDigest: string,
      version?: SpaceFolderVersion,
    ) => Effect.Effect<Uint8Array, SpaceFolderError>
    readonly ensureManifestPaths: (input: {
      readonly spaceId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly manifestAddress: string
      readonly preferPairId: string | null
      readonly paths: ReadonlyArray<string>
    }) => Effect.Effect<void, SpaceFolderError>
    readonly commitFolderTreeEntries: (input: {
      readonly folder: SpaceFolder
      readonly head: SpaceFolderVersion
      readonly entries: ReadonlyArray<ManagedFileTreeEntry>
      readonly operationId: string
      readonly author: JournalAuthorInput
      readonly at: string
    }) => Effect.Effect<SpaceFolderVersion, SpaceFolderError>
    readonly commitSpaceFolderFiles: (input: {
      readonly folder: SpaceFolder
      readonly head: SpaceFolderVersion
      readonly files: ReadonlyArray<SpaceFolderFileChange>
      readonly operationId: string
      readonly taskId: string | null
      readonly author: JournalAuthorInput
      readonly at: string
    }) => Effect.Effect<SpaceFolderVersion, SpaceFolderError>
    readonly stageSpaceFolderFiles: (input: {
      readonly folderId: SpaceFolder["folderId"]
      readonly base: SpaceFolderVersion["ref"]["providerRef"]
      readonly files: ReadonlyArray<SpaceFolderFileChange>
    }) => Effect.Effect<string, SpaceFolderError>
    readonly commitStagedSpaceFolderFiles: (input: {
      readonly folder: SpaceFolder
      readonly head: SpaceFolderVersion
      readonly root: string
      readonly files: ReadonlyArray<SpaceFolderFileChange>
      readonly operationId: string
      readonly taskId: string | null
      readonly author: JournalAuthorInput
      readonly at: string
    }) => Effect.Effect<SpaceFolderVersion, SpaceFolderError>
    readonly writingContent: <A, E, R>(
      write: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | SpaceFolderError, R>
    readonly commitFolderTree: (input: {
      readonly folder: SpaceFolder
      readonly head: SpaceFolderVersion
      readonly root: string
      readonly operationId: string
      readonly author: JournalAuthorInput
      readonly at: string
    }) => Effect.Effect<SpaceFolderVersion, SpaceFolderError>
    readonly materializeVersion: (input: {
      readonly spaceId: string
      readonly version: SpaceFolderVersion
      readonly target: string
    }) => Effect.Effect<void, SpaceFolderError>
    readonly readExactInstructionText: (
      actor: OwnerPrincipalRef,
      input: {
        readonly read: FolderProvisionBindingRead
        readonly relativePath: "AGENTS.md"
      },
    ) => Effect.Effect<
      {
        readonly relativePath: "AGENTS.md"
        readonly content: string
        readonly contentDigest: string
        readonly contentByteLength: number
        readonly encoding: "utf-8"
      },
      SpaceFolderError
    >
    readonly listKinds: () => Effect.Effect<
      {
        readonly kinds: ReadonlyArray<{
          readonly metadata: SpaceFolder["kindId"] extends never
            ? never
            : Schema.Schema.Type<
                typeof import("@outer/gate/contracts/folder-kind-provider").FolderKindMetadataSchema
              >
          readonly availability: Schema.Schema.Type<
            typeof import("@outer/gate/contracts/folder-kind-provider").FolderKindAvailabilitySchema
          >
        }>
      },
      SpaceFolderError
    >
    readonly register: (
      actor: OwnerPrincipalRef,
      input: SpaceFolderRegistrationInput,
      options?: SpaceFolderRegistrationOptions,
    ) => Effect.Effect<SpaceFolder, SpaceFolderError>
    readonly prepareRegistration: (
      actor: OwnerPrincipalRef,
      input: SpaceFolderRegistrationInput,
      options?: SpaceFolderRegistrationOptions,
    ) => Effect.Effect<PreparedSpaceFolderRegistration, SpaceFolderError>
    readonly commitRegistration: (
      actor: OwnerPrincipalRef,
      prepared: PreparedSpaceFolderRegistration,
    ) => Effect.Effect<SpaceFolder, SpaceFolderError>
    readonly discardRegistration: (
      prepared: PreparedSpaceFolderRegistration,
    ) => Effect.Effect<void>
    readonly inspectFolder: (input: {
      readonly kindId: SpaceFolderRegistrationInput["kindId"]
      readonly spaceId: SpaceFolderRegistrationInput["spaceId"]
      readonly source: FolderCaptureSource
    }) => Effect.Effect<
      SpaceFolderRegistrationInput["descriptor"],
      SpaceFolderError
    >
    readonly registerOwnerFolder: (
      actor: OwnerPrincipalRef,
      input: { readonly spaceId: string; readonly folder: string },
    ) => Effect.Effect<SpaceFolder, SpaceFolderError>
    readonly registerWaitingFolders: Effect.Effect<void>
    readonly retireOwnerFolder: (
      actor: OwnerPrincipalRef,
      input: { readonly spaceId: string; readonly reason: string },
    ) => Effect.Effect<void, SpaceFolderError>
    readonly syncOwnerFolder: (
      spaceId: string,
    ) => Effect.Effect<OwnerFolderSync, SpaceFolderError>
    readonly syncFolderById: (
      folderId: string,
    ) => Effect.Effect<OwnerFolderSync, SpaceFolderError>
    readonly captureBeforeMerge: (
      version: SpaceFolderVersion,
      preview: boolean,
    ) => Effect.Effect<OwnerFolderSync, SpaceFolderError>
    readonly captureForAskingComputer: (
      folderId: string,
    ) => Effect.Effect<OwnerFolderSync, SpaceFolderError>
    readonly uncommittedEdits: (input: {
      readonly before: SpaceFolderVersionRef
      readonly after: SpaceFolderVersionRef
    }) => Effect.Effect<ReadonlyArray<string>, SpaceFolderError>
    readonly folderWait: (folderId: string, taskId: string) => string | null
    readonly folderPublished: (
      folderId: string,
      versionId: string,
    ) => string | null
    readonly takeReleasedFolderWaits: () => ReadonlyArray<{
      readonly taskId: string
      readonly reason: string
    }>
    readonly mergedChangeSet: (
      folder: SpaceFolder,
      before: SpaceFolderVersionRef,
      after: SpaceFolderVersionRef,
      copyId: string,
    ) => Effect.Effect<
      Pick<
        FolderSettlementChangeSet,
        "changes" | "textDiffs" | "truncated" | "history"
      >,
      SpaceFolderError
    >
    readonly ownerFolderQuestion: (
      folder: SpaceFolder,
    ) => Effect.Effect<string | null, SpaceFolderError>
    readonly foldersNotOnDisk: Effect.Effect<ReadonlyArray<string>>
    readonly folderOnThisComputer: (
      folderId: string,
    ) => Effect.Effect<string | null, SpaceFolderError>
    readonly publishOwnerFolder: (
      folderId: string,
    ) => Effect.Effect<OwnerFolderSync, SpaceFolderError>
    readonly publishOwnerFolders: Effect.Effect<void, SpaceFolderError>
    readonly registerFolderMergePlumbing: (
      plumbing: FolderMergePlumbing,
    ) => Effect.Effect<void>
    readonly askBeforeSettlement: (
      taskId: string,
      sealed: ReadonlyArray<SealedTaskCopy>,
    ) => Effect.Effect<
      boolean,
      { readonly message: string; readonly refused?: boolean }
    >
    readonly mergeTask: (
      input: FolderMergeRequest,
    ) => Effect.Effect<FolderMergeOutcome, FolderMergeRefused>
    readonly taskMerges: Effect.Effect<TaskMerges, FolderMergeRefused>
    readonly taskTemporaryDirectory: (
      taskId: string,
    ) => Effect.Effect<string, SpaceFolderError>
    readonly taskCopyPath: (input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
    }) => Effect.Effect<string | null, SpaceFolderError>
    readonly originFolder: (
      folderId: SpaceFolder["folderId"],
    ) => Effect.Effect<string, SpaceFolderError>
    readonly folderReads: Pick<
      SpaceFolderRepositoryApi,
      "list" | "listAttached" | "assertFetchAuthorized" | "head" | "getVersion"
    >
    readonly holdTaskSkills: (input: {
      readonly taskId: string
      readonly harness: string
      readonly folders: ReadonlyArray<OwnSkillFolder>
    }) => Effect.Effect<void>
    readonly taskOwnFileSources: (input: {
      readonly taskId: string
      readonly holderTaskId: string
    }) => Effect.Effect<OwnFileSources>
    readonly custodyRoot: string
    readonly taskFolder: (taskId: string) => Effect.Effect<
      {
        readonly computerId: string
        readonly folder: string
        readonly privateFolder: string
        readonly ownFilesRoot: string
        readonly ownFilesInTaskFolder: boolean
        readonly link: (folderName: string) => string
      },
      SpaceFolderError
    >
    readonly placeTaskOwnFiles: (input: {
      readonly taskId: string
      readonly holderTaskId: string
    }) => Effect.Effect<void, SpaceFolderError>
    readonly taskRunnerFolder: (
      taskId: string,
    ) => Effect.Effect<
      { readonly taskFolder: string; readonly ownFiles: string },
      SpaceFolderError
    >
    readonly taskAccountFiles: (
      taskId: string,
    ) => Effect.Effect<
      | { readonly view: string }
      | { readonly copyOf: SpaceFolder["folderId"] }
      | null,
      SpaceFolderError
    >
    readonly adoptTaskFolder: (
      taskId: string,
      folderPath: string,
    ) => Effect.Effect<boolean, SpaceFolderError>
    readonly adoptedTaskFolder: (
      taskId: string,
    ) => Effect.Effect<string | null, SpaceFolderError>
    readonly taskFolderLinks: (
      actor: OwnerPrincipalRef,
      input: {
        readonly taskId: string
        readonly primaryFolderId?: string | null
        readonly bindings: ReadonlyArray<
          Extract<TaskFolderBinding, { readonly kind: "workspace" }>
        >
        readonly folderViews?: PlaceFolderViews
        readonly copiedIn?: boolean
      },
    ) => Effect.Effect<ReadonlyArray<TaskFolderLink>, SpaceFolderError>
    readonly taskViewsAreCopies: (taskId: string) => Effect.Effect<boolean>
    readonly holdTaskCopies: (
      taskId: string,
    ) => Effect.Effect<void, never, Scope.Scope>
    readonly taskCopiesHeld: (taskId: string) => Effect.Effect<boolean>
    readonly taskEditCopy: (
      actor: OwnerPrincipalRef,
      input: {
        readonly taskId: string
        readonly folderId: string
        readonly target: string
        readonly place: TaskPlaceBinding
        readonly leftOut: ReadonlyArray<string>
        readonly version?: SpaceFolderVersionRef
        readonly startAt?: SpaceFolderVersionRef | undefined
      },
    ) => Effect.Effect<
      {
        readonly path: string
        readonly baseVersion: FolderProviderOpaqueValue
        readonly base: SpaceFolderVersionRef
        readonly leftOut: ReadonlyArray<string>
        readonly prewarmed?: FolderBaseApplied
      },
      SpaceFolderError
    >
    readonly keepTaskFolderBases: (input: {
      readonly taskId: string
      readonly attemptId: string
      readonly place: TaskPlaceBinding
      readonly outputsOf?: FolderBaseOutputsOf | undefined
    }) => Effect.Effect<void>
    readonly settleFolderBases: (input: {
      readonly declared: ReadonlySet<string> | null
    }) => Effect.Effect<void>
    readonly execFolderBaseLayer: (input: {
      readonly holderTaskId: string
      readonly folderId: string
      readonly place: { readonly placeId: string; readonly computerId: string }
      readonly given: ReadonlyArray<FolderLogicalMaterializationEntry>
      readonly leftOut: ReadonlyArray<string>
    }) => Effect.Effect<
      Option.Option<{
        readonly entries: ReadonlyArray<FolderLogicalMaterializationEntry>
        readonly applied: FolderBaseApplied
        readonly heldOn?: string
      }>
    >
    readonly hostedFolderBaseGone: (input: {
      readonly folderId: string
      readonly place: { readonly placeId: string; readonly computerId: string }
      readonly versionId: string
    }) => Effect.Effect<void>
    readonly applyHostedFolderBase: (
      tree: HostedPrewarmTree & { readonly leftOut: ReadonlyArray<string> },
    ) => Effect.Effect<FolderBaseApplied | undefined>
    readonly keepHostedFolderBase: <E>(input: {
      readonly tree?: HostedPrewarmTree | undefined
      readonly folderKey: string
      readonly version: string
      readonly keeps: ReadonlyArray<string>
      readonly digests: ReadonlyArray<string>
      readonly fill: Effect.Effect<void, E>
    }) => Effect.Effect<void, E | SpaceFolderError>
    readonly hostedFolderBasesUsed: (input: {
      readonly folderKey: string
      readonly digests: ReadonlySet<string>
    }) => Effect.Effect<void>
    readonly execFolderBaseContents: (input: {
      readonly folderId: string
      readonly place: { readonly placeId: string; readonly computerId: string }
    }) => Effect.Effect<
      Option.Option<{
        readonly versionId: string
        readonly read: PlaceSparePrewarmRead
      }>
    >
    readonly execFolderDisk: (input: {
      readonly holderTaskId: string
      readonly folderId: string
      readonly place: { readonly placeId: string; readonly computerId: string }
    }) => Effect.Effect<Option.Option<PlaceCopyDisk>>
    readonly prewarmFailed: (input: {
      readonly taskId: string
      readonly place: { readonly placeId: string; readonly computerId: string }
    }) => Effect.Effect<void>
    readonly taskReadOnlyCheckout: (
      actor: OwnerPrincipalRef,
      input: {
        readonly taskId: string
        readonly folderId: string
        readonly target: string
        readonly leftOut: CheckoutHolds
      },
    ) => Effect.Effect<
      {
        readonly path: string
        readonly base: SpaceFolderVersionRef
        readonly leftOut: ReadonlyArray<string>
      },
      SpaceFolderError
    >
    readonly taskHeldAside: string
    readonly widenTaskCopy: (input: {
      readonly taskId: string
      readonly copyId: string
      readonly folderId: string
      readonly path: string
      readonly base: SpaceFolderVersionRef
      readonly baseVersion: FolderProviderOpaqueValue
      readonly folders: ReadonlyArray<string>
      readonly leftOut: ReadonlyArray<string>
    }) => Effect.Effect<void, SpaceFolderError>
    readonly sweepRetiredCopies: Effect.Effect<void>
    readonly takeCopySwept: (taskId: string) => Effect.Effect<boolean>
    readonly withdrawReleasedFolders: (
      taskIds: ReadonlyArray<string>,
    ) => Effect.Effect<void, SpaceFolderError>
    readonly leftBehindOfTask: (taskId: string) => Effect.Effect<
      ReadonlyArray<{
        readonly folderId: string
        readonly news: LeftBehindNews
      }>
    >
    readonly editCopyNotes: (
      taskId: string,
    ) => Effect.Effect<ReadonlyArray<string>>
    readonly sealTaskCopies: (
      actor: OwnerPrincipalRef,
      input: {
        readonly taskId: string
        readonly title: string
        readonly which: "all" | "unsealed"
        readonly withheld: ReadonlyArray<string>
        readonly folderIds?: ReadonlyArray<string>
        readonly mergeFollows?: boolean
      },
    ) => Effect.Effect<ReadonlyArray<SealedTaskCopy>, SpaceFolderError>
    readonly versionOfBranch: (input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly title: string
    }) => Effect.Effect<SealedTaskCopy | null, SpaceFolderError>
    readonly takeUpHeldChanges: (input: {
      readonly taskId: string
      readonly folderId: string
      readonly baseVersionId: string
      readonly sealedVersionId: string
      readonly checkedOut: { readonly leftOut: ReadonlyArray<string> } | null
    }) => Effect.Effect<ReadonlyArray<string>, SpaceFolderError>
    readonly letGoOfHeldChanges: (input: {
      readonly taskId: string
      readonly folderId: string
    }) => Effect.Effect<void, SpaceFolderError>
    readonly heldFiles: (
      taskId: string,
    ) => Effect.Effect<ReadonlyArray<HeldBranch>, SpaceFolderError>
    readonly originAt: (
      folderId: SpaceFolder["folderId"],
    ) => Effect.Effect<FolderOrigin, SpaceFolderError>
    readonly originNow: (
      folderId: SpaceFolder["folderId"],
    ) => Effect.Effect<FolderOrigin, SpaceFolderError>
    readonly recordPathRead: (input: {
      readonly taskId: string
      readonly folderId: string
      readonly path: string
      readonly versionId: string
      readonly content: Uint8Array
    }) => Effect.Effect<void, SpaceFolderError>
    readonly recordOwnPathRead: (input: {
      readonly taskId: string
      readonly folderId: string
      readonly path: string
      readonly baseVersionId: string
    }) => Effect.Effect<void, SpaceFolderError>
    readonly holdTaskFiles: (input: {
      readonly taskId: string
      readonly readerTaskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly origin: FolderOrigin
      readonly changes: ReadonlyArray<HeldChange>
    }) => Effect.Effect<void, SpaceFolderError>
    readonly advanceHeldPaths: (
      taskId: string,
    ) => Effect.Effect<
      ReadonlyArray<HeldAdvance & { readonly folderId: string }>,
      SpaceFolderError
    >
    readonly heldClashes: (input: {
      readonly taskId: string
      readonly folderId: string
      readonly version: SpaceFolderVersion
    }) => Effect.Effect<
      {
        readonly onto: string | null
        readonly clashes: ReadonlyArray<string>
        readonly files: ReadonlyArray<string>
      },
      SpaceFolderError
    >
    readonly heldLanded: (input: {
      readonly taskId: string
      readonly folderId: string
      readonly version: SpaceFolderVersion
      readonly headVersionId: string
      readonly exact: boolean
    }) => Effect.Effect<void>
    readonly heldCheckoutStart: (input: {
      readonly taskId: string
      readonly folderId: string
      readonly leftOut: ReadonlyArray<string>
    }) => Effect.Effect<SpaceFolderVersionRef | null, SpaceFolderError>
    readonly heldCheckoutPlan: (input: {
      readonly taskId: string
      readonly folderId: string
      readonly leftOut: ReadonlyArray<string>
      readonly base: SpaceFolderVersionRef
    }) => Effect.Effect<
      HeldCheckoutPlan | null,
      SpaceFolderError | HeldClashesWithCheckout
    >
    readonly copyChangedPaths: (input: {
      readonly copy: Pick<EditCopy, "folderId" | "base">
      readonly versionId: string
    }) => Effect.Effect<Option.Option<ReadonlyArray<string>>, SpaceFolderError>
    readonly mergeOptionsTaken: (input: {
      readonly folderId: string
      readonly options: GatewayJsonObject
    }) => Effect.Effect<
      { readonly takes: boolean; readonly message: string },
      SpaceFolderError
    >
    readonly commitNamedFiles: (input: {
      readonly taskId: string
      readonly title: string
      readonly copyId: string
      readonly folderId: string
      readonly sealedVersionId: string
      readonly paths: ReadonlyArray<string>
      readonly over: SpaceFolderVersionRef | null
    }) => Effect.Effect<
      | {
          readonly outcome: "committed"
          readonly committed: SealedTaskCopy
          readonly paths: ReadonlyArray<string>
        }
      | { readonly outcome: "unchanged"; readonly paths: ReadonlyArray<string> }
      | { readonly outcome: "own_commits" },
      SpaceFolderError
    >
    readonly restoreCopyChanges: (input: {
      readonly taskId: string
      readonly title: string
      readonly copyId: string
      readonly folderId: string
      readonly paths: NamedCopyPaths
      readonly to: RestoreTarget
    }) => Effect.Effect<
      | { readonly outcome: "restored"; readonly paths: ReadonlyArray<string> }
      | { readonly outcome: "unchanged"; readonly paths: ReadonlyArray<string> }
      | { readonly outcome: "own_commits" },
      SpaceFolderError
    >
    readonly commitHeldPaths: (input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly title: string
      readonly names: ReadonlyArray<string>
    }) => Effect.Effect<
      | {
          readonly outcome: "committed"
          readonly committed: SealedTaskCopy
          readonly paths: ReadonlyArray<string>
        }
      | {
          readonly outcome: "unchanged"
          readonly paths: ReadonlyArray<string>
        },
      SpaceFolderError
    >
    readonly restoreHeldToVersion: (input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly versionId: string
      readonly baseVersionId: string
      readonly names: "all" | ReadonlyArray<string>
      readonly within: (path: string) => boolean
    }) => Effect.Effect<
      | { readonly outcome: "restored"; readonly paths: ReadonlyArray<string> }
      | { readonly outcome: "unchanged"; readonly paths: ReadonlyArray<string> }
      | { readonly outcome: "clash"; readonly paths: ReadonlyArray<string> },
      SpaceFolderError
    >
    readonly restoreCopyToVersion: (input: {
      readonly taskId: string
      readonly title: string
      readonly copyId: string
      readonly folderId: string
      readonly versionId: string
      readonly baseVersionId: string
      readonly paths: NamedCopyPaths
    }) => Effect.Effect<
      | { readonly outcome: "restored"; readonly paths: ReadonlyArray<string> }
      | { readonly outcome: "unchanged"; readonly paths: ReadonlyArray<string> }
      | { readonly outcome: "clash"; readonly paths: ReadonlyArray<string> }
      | { readonly outcome: "own_commits" },
      SpaceFolderError
    >
    readonly restoreHeld: (input: {
      readonly taskId: string
      readonly folderId: string
      readonly names: "all" | ReadonlyArray<string>
    }) => Effect.Effect<
      {
        readonly paths: ReadonlyArray<string>
        readonly unchanged: ReadonlyArray<string>
      },
      SpaceFolderError
    >
    readonly copyIntoPlace: (input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly folder: string | null
      readonly logicalTarget: string
      readonly ownCopy: boolean
    }) => Effect.Effect<FolderLogicalMaterializationSet, SpaceFolderError>
    readonly checkoutContents: (
      actor: OwnerPrincipalRef,
      folderId: SpaceFolder["folderId"],
    ) => Effect.Effect<PlaceSparePrewarmRead, SpaceFolderError>
    readonly contentCollector: FolderContentCollectorApi
    readonly hostedFolderFill: HostedFolderFill
    readonly heldContentStore: (
      holder: string,
      content: FolderContentStore,
    ) => FolderContentStore
    readonly pullTaskCopy: (input: {
      readonly taskId: string
      readonly folderIds?: ReadonlyArray<string> | undefined
      readonly resolutions: ReadonlyArray<TaskCopyPullResolution>
      readonly line?: TaskCopyPullLine | undefined
      readonly heads?: TaskPullHeads | undefined
    }) => Effect.Effect<ReadonlyArray<TaskCopyPulled>, SpaceFolderError>
    readonly settlePullsLeftUndone: Effect.Effect<void>
    readonly fetchIntoTaskCopy: (input: {
      readonly taskId: string
      readonly source: TaskCopyFetchSource
    }) => Effect.Effect<ReadonlyArray<TaskCopyFetched>, SpaceFolderError>
    readonly baseCopiesOnMerged: (input: {
      readonly taskId: string
      readonly merged: ReadonlyArray<{
        readonly copyId: string
        readonly version: SpaceFolderVersionRef
      }>
    }) => Effect.Effect<void>
    readonly copyBackFromPlace: (input: {
      readonly taskId: string
      readonly folderId: string
      readonly changes: PlaceCopyChanges
    }) => Effect.Effect<void, SpaceFolderError>
    readonly taskCopyListing: (input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly logicalTarget: string
    }) => Effect.Effect<
      FolderLogicalMaterializationSet | null,
      SpaceFolderError
    >
    readonly taskAccountBase: (input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
    }) => Effect.Effect<string, SpaceFolderError>
    readonly taskAccountCopy: (input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
    }) => Effect.Effect<string | null, SpaceFolderError>
    readonly retireTaskPrivateState: (taskId: string) => Effect.Effect<void>
    readonly sweepTaskFolder: (taskId: string) => Effect.Effect<void>
    readonly taskValues: StoredValuesApi
    readonly currentSpaceFolderTree: (
      actor: OwnerPrincipalRef,
      spaceId: string,
    ) => Effect.Effect<SpaceFolderTree, SpaceFolderError, Scope.Scope>
    readonly folderVersionTree: (
      actor: OwnerPrincipalRef,
      input: {
        readonly folderId: SpaceFolder["folderId"]
        readonly versionId: SpaceFolderVersion["ref"]["versionId"]
        readonly taskId?: string | undefined
      },
    ) => Effect.Effect<string, SpaceFolderError, Scope.Scope>
    readonly spaceFolderRoot: (
      actor: OwnerPrincipalRef,
      spaceId: string,
    ) => Effect.Effect<string, SpaceFolderError>
    readonly assertFoldersAvailable: (
      actor: OwnerPrincipalRef,
      folderIds: ReadonlyArray<SpaceFolder["folderId"]>,
    ) => Effect.Effect<void, SpaceFolderError>
    readonly getDiffArtifact: (
      actor: OwnerPrincipalRef,
      input: FolderDiffArtifactInput,
    ) => Effect.Effect<FolderDiffArtifactResult, SpaceFolderError>
    readonly computeCopyLiveDiff: (
      actor: OwnerPrincipalRef,
      copy: EditCopy,
    ) => Effect.Effect<FolderLiveDiffChangeSet, SpaceFolderError>
    readonly watchCopyLiveDiff: (
      actor: OwnerPrincipalRef,
      copy: EditCopy,
    ) => Stream.Stream<FolderLiveDiffChangeSet, SpaceFolderError>
    readonly editCopyMade: (made: EditCopyMade) => Effect.Effect<void>
    readonly editCopiesMade: Effect.Effect<
      PubSub.Subscription<EditCopyMade>,
      never,
      Scope.Scope
    >
    readonly authorizeFetch: (
      actor: OwnerPrincipalRef,
      input: FolderCustodyFetchInput,
    ) => Effect.Effect<void, SpaceFolderError>
    readonly authorizeComputerFetch: (
      computerId: string,
      input: FolderCustodyFetchInput,
    ) => Effect.Effect<void, SpaceFolderError>
    readonly serveFetch: (
      actor: OwnerPrincipalRef,
      input: FolderCustodyFetchInput,
      spool: FolderCustodyFetchSpool,
    ) => Effect.Effect<FolderCustodyFetchResult, SpaceFolderError>
    readonly serveComputerFetch: (
      computerId: string,
      input: FolderCustodyFetchInput,
      spool: FolderCustodyFetchSpool,
    ) => Effect.Effect<FolderCustodyFetchResult, SpaceFolderError>
    readonly openFetchExchange: Effect.Effect<
      FolderCustodyFetchSpool,
      SpaceFolderError,
      Scope.Scope
    >
    readonly issueFetchGrant: (
      actor: OwnerPrincipalRef,
      input: IssueFolderFetchGrantInput & {
        readonly folderVersionId?: SpaceFolderVersion["ref"]["versionId"]
      },
    ) => Effect.Effect<IssueFolderFetchGrantResult, SpaceFolderError>
  }

export type TaskMerges = {
  readonly mergeNow: (
    input: TaskMergeRequest,
  ) => Effect.Effect<TaskMergeResult, FolderMergeRefused>
  readonly restore: (input: {
    readonly taskId: string
    readonly named: TaskMergeRequest["named"]
    readonly to: RestoreTarget
  }) => Effect.Effect<ReadonlyArray<RestoredFolder>, FolderMergeRefused>
  readonly unmerged: (input: {
    readonly taskId: string
    readonly sealed?: ReadonlyArray<SealedEditCopy> | undefined
  }) => Effect.Effect<UnmergedChanges, FolderMergeRefused>
  readonly landWaiting: (
    waiting: WaitingMerge,
  ) => Effect.Effect<MergedFolder, FolderMergeRefused>
  readonly dropBranch: (input: {
    readonly taskId: string
    readonly folderIds: ReadonlyArray<string> | undefined
    readonly summarize?: boolean | undefined
  }) => Effect.Effect<ReadonlyArray<DroppedBranch>, FolderMergeRefused>
  readonly versions: TaskBranchVersions
}

export type FolderMergePlumbing = {
  readonly ask: (
    taskId: string,
    sealed: ReadonlyArray<SealedTaskCopy>,
  ) => Effect.Effect<
    boolean,
    { readonly message: string; readonly refused?: boolean }
  >
  readonly accountCopy: (input: {
    readonly taskId: string
    readonly folderId: SpaceFolder["folderId"]
    readonly copy: string | null
    readonly base: string
  }) => Effect.Effect<void, { readonly message: string }>
  readonly accountRevision: (input: {
    readonly taskId: string
    readonly folderId: SpaceFolder["folderId"]
  }) => Effect.Effect<
    { readonly personId: string; readonly revision: string } | null,
    { readonly message: string }
  >
  readonly messageFileSources: (input: {
    readonly taskId: string
    readonly holderTaskId: string
  }) => Effect.Effect<ReadonlyArray<MessageFileSource>>
  readonly merge: (
    input: FolderMergeRequest,
  ) => Effect.Effect<FolderMergeOutcome, FolderMergeRefused>
  readonly taskMerges: TaskMerges | null
  readonly ownerFolderPin: (
    folder: SpaceFolder,
  ) => Effect.Effect<OwnerFolderPin, { readonly message: string }>
  readonly askOwnerFolderPin: (input: {
    readonly folder: SpaceFolder
    readonly pin: OwnerFolderPin
    readonly unpinned: FolderUnpinned
  }) => Effect.Effect<boolean, { readonly message: string }>
  readonly closeOwnerFolderPin: (
    pin: OwnerFolderPin,
  ) => Effect.Effect<void, { readonly message: string }>
  readonly taskCommits: (input: {
    readonly taskId: string
    readonly folderId: SpaceFolder["folderId"]
  }) => Effect.Effect<CommitsInFolder>
  readonly ownerCommits: (folder: SpaceFolder) => Effect.Effect<CommitsInFolder>
  readonly taskBranches: TaskBranchesApi
}

export type EditCopyMade = {
  readonly taskId: string
  readonly folderId: string
}

export class SpaceFolderRuntimeService extends EffectContext.Service<
  SpaceFolderRuntimeService,
  SpaceFolderRuntimeServiceApi
>()("@outer/distro/SpaceFolderRuntimeService") {}

function makeRuntime(input: {
  readonly objects: ObjectStoreServiceApi
  readonly content: FolderContentStore
  readonly root: string
  readonly workspaceRoot?: string
  readonly computerRoots?: Readonly<Record<string, string>>
}) {
  return Effect.gen(function* () {
    const contextScope = yield* makeFolderRuntimeContext(input)
    const contentScope = yield* makeFolderRuntimeContent(contextScope)
    const kindsScope = yield* makeFolderRuntimeKinds(contentScope)
    const copiesScope = yield* makeFolderRuntimeCopies(kindsScope)
    yield* settlePullsAtStart(
      pullsFolderOf(
        copiesScope.path,
        copiesScope.path.join(
          copiesScope.workspaceRootForComputer(
            copiesScope.localComputer.computerId,
          ),
          HELD_ASIDE,
        ),
      ),
    ).pipe(
      Effect.provideService(FileSystem, copiesScope.fileSystem),
      Effect.provideService(Path, copiesScope.path),
      Effect.provideService(SqliteGatewayDatabase, copiesScope.database),
    )
    const fetchScope = yield* makeFolderRuntimeFetch(copiesScope)
    const recoveryScope = yield* makeFolderRuntimeRecovery(fetchScope)
    const treesScope = yield* makeFolderRuntimeTrees(recoveryScope)
    const retirementScope = yield* makeFolderRuntimeRetirement(treesScope)
    const mergesScope = makeFolderRuntimeMerges(retirementScope)
    const versionsScope = makeFolderRuntimeVersions(mergesScope)
    const held = makeFolderRuntimeHeld(versionsScope)
    const taskBranches = makeTaskBranchRuntime({
      ...versionsScope,
      versionOfBranch: held.versionOfBranch,
    })
    const { pullTaskCopy, fetchIntoTaskCopy, baseCopiesOnMerged } =
      makeFolderRuntimePulls({ ...versionsScope, taskBranches })
    const branches = makeFolderRuntimeBranches(
      versionsScope,
      held.versionOfBranch,
    )
    const {
      copyChangedPaths,
      mergeOptionsTaken,
      commitNamedFiles,
      restoreCopyToVersion,
      restoreCopyChanges,
    } = makeFolderRuntimeCopyChanges(versionsScope)
    const {
      digestCrypto,
      repository,
      fileSystem,
      path,
      workspaceRootForComputer,
      background,
      localComputer,
      database,
      folderMergePlumbing,
      trees,
      custodyArrivals,
      contentGate,
      heldContent,
      contentCollection,
      manifestBytesHere,
      ensureManifestContent,
      contentArriving,
      ensureManifestPaths,
      committedDirectory,
      ensureVersionTrees,
      ensureVersionPaths,
      ensureVersionBlob,
      openFetchExchange,
      listKinds,
      assertFoldersAvailable,
      register,
      prepareRegistration,
      commitRegistration,
      discardRegistration,
      inspectFolder,
      ensureVersionHere,
      versionOnThisComputer,
      taskAccountBasePath,
      ownerFolders,
      taskFolders,
      sealedPaths,
      changeSetBetween,
      commitTaskFiles,
      editCopyNotes,
      bundles,
      versionCustody,
      copyIntoPlace,
      checkoutContents,
      hostedCheckoutContents,
      copyBackFromPlace,
      taskCopyListing,
      getDiffArtifact,
      computeCopyLiveDiff,
      watchCopyLiveDiff,
      readExactInstructionText,
      issueFetchGrant,
      authorizeFetch,
      authorizeComputerFetch,
      serveFetch,
      serveComputerFetch,
      localCopyPath,
      settlementsRecovered,
      copyAccountFilesInto,
      folderVersionTree,
      currentSpaceFolderTree,
      spaceFolderRoot,
      taskValues,
      sweepTaskFolder,
      retireTaskPrivateState,
      prepareMerge,
      mergeOnto,
      discardMerge,
      finalizeMerge,
      contentByteLength,
      bringVersionHere,
      manifestFiles,
      commitFolderTree,
      materializeVersion,
      versionChangedPaths,
      taskFolderLinks,
      taskAccountFiles,
      custodyRoot,
    } = versionsScope

    yield* Ref.set(copiesScope.copyVersionTree, (asked) =>
      Effect.gen(function* () {
        const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
          asked.folderId,
        )
        const versionId =
          asked.versionId ??
          (asked.taskId === undefined
            ? null
            : ((yield* liveCopy({
                taskId: asked.taskId,
                folderId,
                attemptId: null,
              }).pipe(Effect.provideService(SqliteGatewayDatabase, database)))
                ?.base.version.versionId ?? null))
        if (versionId === null) return Option.none<string>()
        const tree = yield* folderVersionTree(
          yield* repository.ownerForFolder(folderId),
          { folderId, versionId },
        )
        return Option.some(tree)
      }).pipe(Effect.orElseSucceed(() => Option.none<string>())),
    )

    const hostedFolderFill = makeHostedFolderFill({
      reads: repository,
      folderOnThisComputer: ownerFolders.folderOnThisComputer,
      versionOnThisComputer,
      checkoutContents: hostedCheckoutContents,
      held: heldContent,
      background,
    })

    yield* ownerFolders.captureHeldFolders.pipe(
      afterGatewayStarted,
      Effect.forkIn(background),
    )
    const editCopiesMade = yield* PubSub.unbounded<EditCopyMade>()

    type FolderBasePlace = Pick<
      TaskPlaceBinding,
      "placeId" | "workspaceIsolationOwner"
    >

    const baseClassHere = (place: FolderBasePlace) =>
      folderBaseClassOf({
        placeId: place.placeId,
        computerId: localComputer.computerId,
        onDisk: place.workspaceIsolationOwner === "folder_owned",
      })

    const folderBaseInto = (copy: {
      readonly place: FolderBasePlace
      readonly folderId: string
      readonly copy: string
      readonly leftOut: ReadonlyArray<string>
    }) => {
      const baseClass = baseClassHere(copy.place)
      return isHostFolderBaseClass(baseClass)
        ? applyHostFolderBase({
            key: {
              foldersRoot: input.root,
              folderId: copy.folderId,
              baseClass,
            },
            copy: copy.copy,
            leftOut: copy.leftOut,
          }).pipe(
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(Path, path),
          )
        : Effect.succeed(Option.none<FolderBaseApplied>())
    }

    const baseHolder = (key: FolderBaseKey) =>
      `folder-base:${key.folderId}\u0000${key.baseClass}`

    const spareHolder = (key: FolderBaseKey) => `prewarm-${baseHolder(key)}`

    const holdFolderBase = (key: FolderBaseKey) =>
      folderBaseDigests(key).pipe(
        Effect.flatMap((digests) =>
          heldContent.replaceFor(baseHolder(key), digests),
        ),
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
      )

    const baseKept = (input: {
      readonly folderId: string
      readonly versionId: string
      readonly paths: number
      readonly taskId: string
      readonly baseClass: string
      readonly heldOn?: string
    }) =>
      Effect.logInfo(
        "A Folder's prewarmed build was kept, so the next Tasks in its place start from it.",
        { code: "folder_base_kept", ...input },
      )

    type PickedFolderBase = {
      readonly key: FolderBaseKey
      readonly paths: ReadonlyArray<string>
      readonly entries: ReadonlyArray<FolderLogicalMaterializationEntry>
    }

    const keepPlaceFolderBase = (kept: {
      readonly taskId: string
      readonly attemptId: string
      readonly outputsOf: FolderBaseOutputsOf
      readonly copy: EditCopy
    }) =>
      Effect.gen(function* () {
        const copy = kept.copy
        const chosen = yield* Ref.make(Option.none<PickedFolderBase>())
        const builtAt = new Date(yield* Clock.currentTimeMillis).toISOString()
        const shownAs = folderVersionShown(copy.base.version)
        const folderKeyOf = (place: {
          readonly placeId: string
          readonly computerId: string
        }) =>
          folderDiskKey({
            folderId: copy.folderId,
            baseClass: folderBaseClassOf({ ...place, onDisk: false }),
          }).pipe(Effect.provideService(Crypto.Crypto, digestCrypto))
        const brought = yield* kept
          .outputsOf({
            taskId: kept.taskId,
            folderId: copy.folderId,
            host: {
              folderKeyOf,
              version: copy.base.version.versionId,
              versionsKept: (place) =>
                folderBaseVersionsKept({
                  foldersRoot: input.root,
                  folderId: copy.folderId,
                  baseClass: folderBaseClassOf({ ...place, onDisk: false }),
                }).pipe(
                  Effect.provideService(FileSystem, fileSystem),
                  Effect.provideService(Path, path),
                ),
            },
            image: {
              folderKeyOf,
              label: (paths) =>
                JSON.stringify({
                  versionId: copy.base.version.versionId,
                  shownAs,
                  builtAt,
                  paths,
                }),
            },
            keep: (place) =>
              Effect.gen(function* () {
                const key: FolderBaseKey = {
                  foldersRoot: input.root,
                  folderId: copy.folderId,
                  baseClass: folderBaseClassOf({
                    placeId: place.placeId,
                    computerId: place.computerId,
                    onDisk: false,
                  }),
                }
                const selected = yield* execFolderBaseEntries({
                  entries: place.entries,
                  ignored: ignoredBelow(copy.path),
                  leftOut: copy.base.leftOut ?? [],
                  linkedIn: place.linkedIn,
                })
                if (selected.linked.length > 0)
                  yield* Effect.logInfo(
                    "A Folder's prewarmed build leaves out these ignored paths whole: files in them also have a name outside the Folder, such as those a package manager links from its cache, a copy from that place cannot carry them, and a base never holds part of one, so Tasks there build them themselves.",
                    {
                      code: "folder_base_left_out_linked",
                      folderId: copy.folderId,
                      taskId: kept.taskId,
                      baseClass: key.baseClass,
                      paths: selected.linked,
                    },
                  )
                yield* Ref.set(
                  chosen,
                  Option.some({
                    key,
                    paths: selected.paths,
                    entries: selected.entries,
                  }),
                )
                yield* heldContent.holdFor(
                  baseHolder(key),
                  selected.entries.flatMap((entry) =>
                    entry.kind === "file" ? [entry.contentDigest] : [],
                  ),
                )
                return selected.entries
              }).pipe(Effect.provideService(Path, path)),
          })
          .pipe(
            Effect.timeoutOrElse({
              duration: FOLDER_BASE_CAPTURE_LIMIT,
              orElse: () =>
                Effect.fail(
                  new Error(
                    "it was still being brought back after ten minutes",
                  ),
                ),
            }),
            Effect.onError(() =>
              Ref.get(chosen).pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => Effect.void,
                    onSome: (picked) =>
                      holdFolderBase(picked.key).pipe(Effect.ignore),
                  }),
                ),
              ),
            ),
            Effect.result,
          )
        if (Result.isFailure(brought)) {
          yield* Effect.logInfo(
            "A Folder's prewarmed build was not kept: bringing it back from the place it was built in failed, so the next Tasks start from the one kept before, if any.",
            {
              code: "folder_base_capture_failed",
              folderId: copy.folderId,
              taskId: kept.taskId,
              reason: brought.failure.message,
            },
          )
          return "failed" as const
        }
        const saved = brought.success
        if (typeof saved === "object" && saved.kind === "image") {
          const key: FolderBaseKey = {
            foldersRoot: input.root,
            folderId: copy.folderId,
            baseClass: folderBaseClassOf({ ...saved.place, onDisk: false }),
          }
          const manifest = yield* keepFolderImage({
            key,
            versionId: copy.base.version.versionId,
            shownAs,
            taskId: kept.taskId,
            attemptId: kept.attemptId,
            paths: saved.paths,
            image: {
              imageId: saved.imageId,
              allocatedBytes: saved.allocatedBytes,
            },
          }).pipe(Effect.ensuring(holdFolderBase(key).pipe(Effect.ignore)))
          if (Option.isSome(manifest))
            yield* Effect.logInfo(
              "A Folder's prewarmed build was kept as a disk image on the place's computer, so the next Tasks in its place start from a clone of it.",
              {
                code: "folder_image_kept",
                folderId: copy.folderId,
                versionId: manifest.value.versionId,
                imageId: saved.imageId,
                allocatedBytes: saved.allocatedBytes,
                paths: saved.paths.length,
                taskId: kept.taskId,
                baseClass: key.baseClass,
              },
            )
          return "kept" as const
        }
        const chose = yield* Ref.get(chosen)
        if (!saved || Option.isNone(chose)) return "absent" as const
        const picked = chose.value
        const heldOn = saved === true ? undefined : saved.computerId
        const manifest = yield* keepExecFolderBase({
          key: picked.key,
          versionId: copy.base.version.versionId,
          shownAs: folderVersionShown(copy.base.version),
          taskId: kept.taskId,
          attemptId: kept.attemptId,
          paths: picked.paths,
          entries: picked.entries,
          heldOn,
        }).pipe(Effect.ensuring(holdFolderBase(picked.key).pipe(Effect.ignore)))
        if (Option.isSome(manifest))
          yield* baseKept({
            folderId: copy.folderId,
            versionId: manifest.value.versionId,
            paths: manifest.value.paths.length,
            taskId: kept.taskId,
            baseClass: picked.key.baseClass,
            ...(heldOn === undefined ? {} : { heldOn }),
          })
        return "kept" as const
      })

    const keepTree = (request: Parameters<typeof captureHostFolderBase>[0]) =>
      captureHostFolderBase(request).pipe(
        Effect.tap((manifest) =>
          Option.isSome(manifest)
            ? baseKept({
                folderId: request.key.folderId,
                versionId: manifest.value.versionId,
                paths: manifest.value.paths.length,
                taskId: request.taskId,
                baseClass: request.key.baseClass,
              })
            : Effect.void,
        ),
        Effect.asVoid,
      )

    const keepTaskFolderBases: SpaceFolderRuntimeServiceApi["keepTaskFolderBases"] =
      (kept) =>
        Effect.gen(function* () {
          const baseClass = baseClassHere(kept.place)
          const host = isHostFolderBaseClass(baseClass)
          const outputsOf = kept.outputsOf
          const copies = (yield* liveCopiesOf(kept.taskId).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
          )).filter((copy) => copy.computerId === localComputer.computerId)
          yield* Effect.forEach(
            copies,
            (copy) =>
              Effect.gen(function* () {
                const placed =
                  outputsOf === undefined
                    ? "absent"
                    : yield* keepPlaceFolderBase({
                        taskId: kept.taskId,
                        attemptId: kept.attemptId,
                        outputsOf,
                        copy,
                      })
                if (placed !== "absent") return
                if (!host) {
                  yield* Effect.logInfo(
                    "A Folder's prewarmed build was not kept: the place it was built in no longer holds the Task's copy, so the next Tasks start from the one kept before, if any.",
                    {
                      code: "folder_base_place_gone",
                      folderId: copy.folderId,
                      taskId: kept.taskId,
                    },
                  )
                  return
                }
                yield* keepTree({
                  key: {
                    foldersRoot: input.root,
                    folderId: copy.folderId,
                    baseClass,
                  },
                  copy: copy.path,
                  leftOut: copy.base.leftOut ?? [],
                  versionId: copy.base.version.versionId,
                  shownAs: folderVersionShown(copy.base.version),
                  taskId: kept.taskId,
                  attemptId: kept.attemptId,
                })
              }),
            { discard: true },
          )
        }).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.provideService(Crypto.Crypto, digestCrypto),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A Folder's prewarmed build could not be kept, so the next Tasks start from the one kept before, if any.",
                  {
                    code: "folder_base_not_kept",
                    taskId: kept.taskId,
                    cause: Cause.pretty(cause),
                  },
                ),
          ),
        )

    const execBaseKey = (asked: {
      readonly folderId: string
      readonly place: { readonly placeId: string; readonly computerId: string }
    }): FolderBaseKey => ({
      foldersRoot: input.root,
      folderId: asked.folderId,
      baseClass: folderBaseClassOf({ ...asked.place, onDisk: false }),
    })

    const baseContentsChecked = new Set<string>()
    const baseContentsMissing = new Set<string>()
    const clearBaseContentsCache = (
      key?: FolderBaseKey,
      versionId?: string,
    ) => {
      if (key === undefined) {
        baseContentsChecked.clear()
        baseContentsMissing.clear()
        return
      }
      const prefix =
        versionId === undefined
          ? `${folderBaseDeclared(key)}\u0000`
          : `${folderBaseDeclared(key)}\u0000${versionId}`
      for (const mark of baseContentsChecked) {
        if (versionId === undefined ? mark.startsWith(prefix) : mark === prefix)
          baseContentsChecked.delete(mark)
      }
      for (const mark of baseContentsMissing) {
        if (versionId === undefined ? mark.startsWith(prefix) : mark === prefix)
          baseContentsMissing.delete(mark)
      }
    }
    contentScope.onReclaimed(() => clearBaseContentsCache())

    const baseContentsHere = (
      key: FolderBaseKey,
      applied: FolderBaseApplied,
      entries: ReadonlyArray<FolderLogicalMaterializationEntry>,
    ) =>
      Effect.gen(function* () {
        const mark = `${folderBaseDeclared(key)}\u0000${applied.versionId}`
        if (baseContentsChecked.has(mark)) return true
        const digests = [
          ...new Set(
            entries.flatMap((entry) =>
              entry.kind === "file" && entry.byteLength > 0
                ? [entry.contentDigest]
                : [],
            ),
          ),
        ]
        const held = yield* Effect.forEach(
          digests,
          (digest) =>
            input.content.has(digest).pipe(Effect.orElseSucceed(() => false)),
          { concurrency: BASE_CONTENT_CHECKS_AT_ONCE },
        )
        if (held.every(Boolean)) {
          baseContentsChecked.add(mark)
          return true
        }
        if (!baseContentsMissing.has(mark)) {
          baseContentsMissing.add(mark)
          yield* Effect.logInfo(
            "A Folder's prewarmed build was left out of a Task's place: some of its files are no longer on this computer, so the Task builds what it needs itself until the next prewarm keeps a new one.",
            {
              code: "folder_base_contents_missing",
              folderId: key.folderId,
              baseClass: key.baseClass,
              versionId: applied.versionId,
              missing: held.filter((found) => !found).length,
            },
          )
        }
        return false
      })

    const execFolderBaseLayerOf: SpaceFolderRuntimeServiceApi["execFolderBaseLayer"] =
      (asked) =>
        Effect.gen(function* () {
          const key = execBaseKey(asked)
          const copy = yield* liveCopy({
            taskId: asked.holderTaskId,
            folderId: asked.folderId,
            attemptId: null,
          }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
          if (copy === null) return Option.none()
          const prewarm = yield* isPrewarmTask(database, asked.holderTaskId)
          const taken = prewarm
            ? Option.none<FolderBaseTaken>()
            : Option.filter(
                yield* takenFolderBase(key, asked.holderTaskId),
                (held) => held.copyId === copy.copyId,
              )
          if (Option.isSome(taken) && taken.value.versionId === null)
            return Option.none()
          const layer = yield* execFolderBaseLayer({
            key,
            versionId: Option.isSome(taken) ? taken.value.versionId : null,
            given: asked.given,
            leftOut: asked.leftOut,
            ignored: ignoredInEntries({
              entries: asked.given,
              read: (file) =>
                input.content.readChunk({
                  contentDigest: file.contentDigest,
                  offset: 0,
                  maxBytes: file.byteLength,
                }),
            }),
          })
          if (!prewarm && Option.isNone(taken))
            yield* takeFolderBase(key, {
              holderTaskId: asked.holderTaskId,
              copyId: copy.copyId,
              versionId: Option.isSome(layer)
                ? layer.value.applied.versionId
                : null,
            })
          if (Option.isNone(layer)) return Option.none()
          const heldOn = layer.value.heldOn
          if (heldOn !== undefined)
            return heldOn === asked.place.computerId ? layer : Option.none()
          if (
            !(yield* baseContentsHere(
              key,
              layer.value.applied,
              layer.value.entries,
            ))
          )
            return Option.none()
          yield* heldContent.holdFor(
            asked.holderTaskId,
            layer.value.entries.flatMap((entry) =>
              entry.kind === "file" ? [entry.contentDigest] : [],
            ),
          )
          return layer
        }).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.provideService(Crypto.Crypto, digestCrypto),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A Task's copy was sent to its place without the Folder's prewarmed build, which could not be read; the Task builds what it needs itself.",
                  {
                    code: "folder_base_not_applied",
                    folderId: asked.folderId,
                    taskId: asked.holderTaskId,
                    cause: Cause.pretty(cause),
                  },
                ).pipe(Effect.as(Option.none())),
          ),
        )

    const hostedFolderBaseGoneOf: SpaceFolderRuntimeServiceApi["hostedFolderBaseGone"] =
      (gone) =>
        Effect.gen(function* () {
          const key = execBaseKey(gone)
          yield* removeFolderBase(key, gone.versionId)
          clearBaseContentsCache(key, gone.versionId)
          yield* Effect.logInfo(
            "A Folder's prewarmed build kept on its place's computer is no longer there, so this computer forgot it and the Task's copy was sent without it; the next prewarm keeps a new one.",
            {
              code: "folder_base_hosted_gone",
              folderId: gone.folderId,
              baseClass: key.baseClass,
              versionId: gone.versionId,
            },
          )
        }).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "A Folder's prewarmed build that its place's computer no longer keeps could not be forgotten here.",
                  { folderId: gone.folderId, cause: Cause.pretty(cause) },
                ),
          ),
        )

    const hostedBaseHolder = (folderKey: string) => `hosted-base:${folderKey}`

    const holdHostedBase = (folderKey: string, digests: ReadonlySet<string>) =>
      digests.size === 0
        ? heldContent.releaseFor(hostedBaseHolder(folderKey))
        : heldContent.replaceFor(hostedBaseHolder(folderKey), digests)

    const applyHostedFolderBase: SpaceFolderRuntimeServiceApi["applyHostedFolderBase"] =
      (tree) =>
        Effect.gen(function* () {
          const task = yield* repository.getTaskRecord(tree.taskId)
          if (
            task.identity.personId !== tree.personId ||
            task.settlement?.lifecycle === "terminal" ||
            task.place?.readOnly === true
          )
            return undefined
          const folderId = yield* Schema.decodeUnknownEffect(
            SpaceFolderIdSchema,
          )(tree.folderId)
          const owner = {
            kind: "context_identity" as const,
            contextIdentityId: tree.personId,
          }
          const bindings = task.folderBindings.bindings
          if (bindings.length === 0) {
            const spaceId = yield* Schema.decodeUnknownEffect(
              SpaceFolderSpaceIdSchema,
            )(task.identity.spaceId)
            const granted = yield* ownerPrewarmGrantedFolders({
              database,
              reads: repository,
              owner,
              spaceId,
            })
            if (!granted.some((folder) => folder.folderId === folderId))
              return undefined
          } else {
            const writable = bindings.some(
              (item) =>
                item.kind === "workspace" &&
                item.folderId === folderId &&
                item.status === "active" &&
                item.access === "read_write",
            )
            if (!writable) return undefined
            yield* repository.getTaskBoundFolder(owner, tree.taskId, folderId)
            yield* repository.assertFetchAuthorized(owner, folderId)
          }
          const applied = yield* folderBaseInto({
            place: {
              placeId: tree.placeId,
              workspaceIsolationOwner: "folder_owned",
            },
            folderId,
            copy: yield* tree.root,
            leftOut: tree.leftOut,
          })
          if (Option.isSome(applied))
            yield* Effect.logInfo(
              "This computer applied its prewarmed build to the visiting Task's new copy.",
              {
                code: "folder_base_host_applied",
                taskId: tree.taskId,
                folderId,
                versionId: applied.value.versionId,
                paths: applied.value.paths.length,
              },
            )
          return Option.getOrUndefined(applied)
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "The visiting Task opened its Folder without a prewarmed build.",
              {
                code: "folder_base_host_skipped",
                taskId: tree.taskId,
                reason: cause.message,
              },
            ).pipe(Effect.as(undefined)),
          ),
        )

    const keepHostedTree = (tree: HostedPrewarmTree, version: string) =>
      Effect.gen(function* () {
        const task = yield* repository.getTaskRecord(tree.taskId)
        const attempt = task.attempts.at(-1)
        const target = task.declaration?.place
        if (
          attempt === undefined ||
          task.identity.personId !== tree.personId ||
          prewarmFolderIdOfTask(task) !== tree.folderId ||
          target?.computer !== localComputer.computerId ||
          target.placeId !== tree.placeId
        )
          return
        const owner = {
          kind: "context_identity" as const,
          contextIdentityId: tree.personId,
        }
        const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
          tree.folderId,
        )
        yield* repository.assertFetchAuthorized(owner, folderId)
        const { ref } = yield* repository.head(owner, folderId)
        if (ref.versionId !== version) return
        yield* keepTree({
          key: {
            foldersRoot: input.root,
            folderId,
            baseClass: folderBaseClassOf({
              placeId: tree.placeId,
              computerId: localComputer.computerId,
              onDisk: true,
            }),
          },
          copy: yield* tree.root,
          leftOut: [],
          versionId: ref.versionId,
          shownAs: folderVersionShown(ref),
          taskId: tree.taskId,
          attemptId: attempt.execution.attemptRef.attemptId,
        })
      }).pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Effect.provideService(Crypto.Crypto, digestCrypto),
        Effect.catch((cause) =>
          Effect.logWarning(
            "The prewarmed Folder could not be kept for checkouts on this computer.",
            {
              code: "folder_base_host_capture_failed",
              taskId: tree.taskId,
              reason: cause.message,
            },
          ),
        ),
      )

    const keepHostedFolderBaseOf: SpaceFolderRuntimeServiceApi["keepHostedFolderBase"] =
      (keeping) => {
        const keepingHolder = `hosted-base-keeping:${keeping.folderKey}\u0000${keeping.version}`
        return heldContent.holdFor(keepingHolder, keeping.digests).pipe(
          Effect.andThen(keeping.fill),
          Effect.andThen(
            keepHostedFolderBase({
              foldersRoot: input.root,
              folderKey: keeping.folderKey,
              version: keeping.version,
              keeps: keeping.keeps,
              digests: keeping.digests,
              hold: holdHostedBase,
            }).pipe(
              Effect.provideService(FileSystem, fileSystem),
              Effect.provideService(Path, path),
              Effect.provideService(Crypto.Crypto, digestCrypto),
              Effect.mapError((cause) =>
                mapRuntimeFailure(
                  cause,
                  "The prewarmed build could not be recorded on this computer.",
                ),
              ),
            ),
          ),
          Effect.andThen(
            keeping.tree === undefined
              ? Effect.void
              : keepHostedTree(keeping.tree, keeping.version),
          ),
          Effect.ensuring(heldContent.releaseFor(keepingHolder)),
        )
      }

    const hostedFolderBasesUsedOf: SpaceFolderRuntimeServiceApi["hostedFolderBasesUsed"] =
      (used) =>
        hostedFolderBasesUsed({
          foldersRoot: input.root,
          folderKey: used.folderKey,
          digests: used.digests,
        }).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.provideService(Crypto.Crypto, digestCrypto),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "Which of this computer's prewarmed builds an open used could not be noted, so they may be let go sooner.",
                  { folderKey: used.folderKey, cause: Cause.pretty(cause) },
                ),
          ),
        )

    const settleHostedBases = holdHostedFolderBases({
      foldersRoot: input.root,
      hold: holdHostedBase,
    }).pipe(
      Effect.provideService(FileSystem, fileSystem),
      Effect.provideService(Path, path),
      Effect.provideService(Crypto.Crypto, digestCrypto),
    )

    const execFolderDiskOf: SpaceFolderRuntimeServiceApi["execFolderDisk"] = (
      asked,
    ) =>
      Effect.gen(function* () {
        const key = execBaseKey(asked)
        const copy = yield* liveCopy({
          taskId: asked.holderTaskId,
          folderId: yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
            asked.folderId,
          ),
          attemptId: null,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
        if (copy === null) return Option.none<PlaceCopyDisk>()
        const prewarm = yield* isPrewarmTask(database, asked.holderTaskId)
        const folderKey = yield* folderDiskKey(key)
        if (!prewarm) return Option.some({ folderKey, want: "image" as const })
        return Option.some({
          folderKey,
          want: (yield* folderBaseFresh(key))
            ? ("fresh" as const)
            : ("image_or_fresh" as const),
        })
      }).pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Effect.provideService(Crypto.Crypto, digestCrypto),
        Effect.orElseSucceed(() => Option.none<PlaceCopyDisk>()),
      )

    const prewarmFailedOf: SpaceFolderRuntimeServiceApi["prewarmFailed"] = (
      failed,
    ) =>
      Effect.gen(function* () {
        const copies = (yield* liveCopiesOf(failed.taskId).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
        )).filter((copy) => copy.computerId === localComputer.computerId)
        yield* Effect.forEach(
          copies,
          (copy) =>
            markFolderBaseFresh({
              foldersRoot: input.root,
              folderId: copy.folderId,
              baseClass: folderBaseClassOf({
                placeId: failed.place.placeId,
                computerId: failed.place.computerId,
                onDisk: false,
              }),
            }),
          { discard: true },
        )
      }).pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A failed prewarm run's next start on a new disk could not be recorded.",
                { taskId: failed.taskId, cause: Cause.pretty(cause) },
              ),
        ),
      )

    const execFolderBaseContentsOf: SpaceFolderRuntimeServiceApi["execFolderBaseContents"] =
      (asked) => {
        const key = execBaseKey(asked)
        const holder = spareHolder(key)
        return execFolderBaseContents(key).pipe(
          Effect.tap((base) =>
            Option.isNone(base)
              ? heldContent.releaseFor(holder)
              : heldContent.replaceFor(
                  holder,
                  base.value.contents.map((content) => content.contentDigest),
                ),
          ),
          Effect.map(
            Option.map((base) => ({
              versionId: base.versionId,
              read: {
                contents: base.contents,
                workingBytes: base.workingBytes,
              } satisfies PlaceSparePrewarmRead,
            })),
          ),
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.orElseSucceed(() => Option.none()),
        )
      }

    const takerGone = (key: FolderBaseKey, taker: FolderBaseTaken) =>
      Schema.decodeUnknownEffect(SpaceFolderIdSchema)(key.folderId).pipe(
        Effect.flatMap((folderId) =>
          liveCopy({
            taskId: taker.holderTaskId,
            folderId,
            attemptId: null,
          }),
        ),
        Effect.map((copy) => copy === null || copy.copyId !== taker.copyId),
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.orElseSucceed(() => false),
      )

    const settleFolderBases: SpaceFolderRuntimeServiceApi["settleFolderBases"] =
      (asked) =>
        Effect.gen(function* () {
          const keys = yield* folderBaseKeysIn(input.root)
          for (const key of keys) {
            if (
              asked.declared !== null &&
              !asked.declared.has(folderBaseDeclared(key))
            ) {
              yield* removeFolderBases(key)
              clearBaseContentsCache(key)
              yield* heldContent.releaseFor(baseHolder(key))
              yield* heldContent.releaseFor(spareHolder(key))
              yield* Effect.logInfo(
                "A Folder's prewarmed builds were removed from this computer: no Space here prewarms that Folder in that place any more.",
                {
                  code: "folder_base_removed",
                  folderId: key.folderId,
                  baseClass: key.baseClass,
                },
              )
              continue
            }
            for (const taker of yield* folderBaseTakers(key))
              if (yield* takerGone(key, taker))
                yield* forgetFolderBaseTaker(key, taker.holderTaskId)
            if (!isHostFolderBaseClass(key.baseClass))
              yield* holdFolderBase(key)
          }
          yield* settleHostedBases
        }).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "This computer's prewarmed Folder builds could not all be looked over; the next look tries again.",
                  {
                    code: "folder_bases_not_settled",
                    cause: Cause.pretty(cause),
                  },
                ),
          ),
        )

    yield* Stream.fromPubSub(yield* openFolderHeadHub(database)).pipe(
      Stream.filter(
        (change) => change.admittedByComputerId === localComputer.computerId,
      ),
      Stream.runForEach((change) =>
        Schema.decodeUnknownEffect(SpaceFolderIdSchema)(change.folderId).pipe(
          Effect.flatMap((folderId) =>
            taskFolders.readViewAhead({
              folderId,
              versionId: change.versionId,
            }),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logInfo(
                  "The read view of a Folder's new head was not built yet; the next Task's start builds it.",
                  { folderId: change.folderId, cause: Cause.pretty(cause) },
                ),
          ),
          Effect.forkIn(background),
        ),
      ),
      Effect.forkIn(background),
    )

    const heldSkills = new Map<
      string,
      Map<string, ReadonlyArray<OwnSkillFolder>>
    >()
    const skillFoldersOf = (taskId: string) =>
      [...(heldSkills.get(taskId)?.values() ?? [])].flat()
    const holdTaskSkills: SpaceFolderRuntimeServiceApi["holdTaskSkills"] = (
      input,
    ) =>
      Effect.sync(() => {
        const held =
          input.harness === OUTER_SKILLS_HARNESS
            ? new Map<string, ReadonlyArray<OwnSkillFolder>>()
            : (heldSkills.get(input.taskId) ?? new Map())
        held.set(input.harness, input.folders)
        heldSkills.set(input.taskId, held)
      })
    const taskOwnFileSources: SpaceFolderRuntimeServiceApi["taskOwnFileSources"] =
      (input) =>
        Effect.gen(function* () {
          const asked = skillFoldersOf(input.taskId)
          const plumbing = yield* Ref.get(folderMergePlumbing)
          return {
            skills: skillFoldersInOrder(
              asked.length > 0 ? asked : skillFoldersOf(input.holderTaskId),
            ),
            messages: yield* plumbing.messageFileSources(input),
          }
        })
    const placeTaskOwnFiles: SpaceFolderRuntimeServiceApi["placeTaskOwnFiles"] =
      (input) =>
        Effect.gen(function* () {
          yield* taskFolders.placeOwnFiles(input.holderTaskId)
          const taskFolder = yield* taskFolders.folderOf(input.holderTaskId)
          const files = yield* ownSourceFiles(yield* taskOwnFileSources(input))
          yield* writeOwnSourceFiles({ taskFolder, files })
        }).pipe(
          Effect.withSpan("task_folder.own_files.place", {
            attributes: { taskId: input.taskId },
          }),
        )

    return SpaceFolderRuntimeService.of({
      ...branches,
      currentSpaceFolderTree,
      folderVersionTree,
      spaceFolderRoot,
      registerFolderMergePlumbing: (plumbing) =>
        Ref.set(folderMergePlumbing, plumbing),
      askBeforeSettlement: (taskId, sealed) =>
        Ref.get(folderMergePlumbing).pipe(
          Effect.flatMap((plumbing) => plumbing.ask(taskId, sealed)),
        ),
      mergeTask: (input) =>
        Ref.get(folderMergePlumbing).pipe(
          Effect.flatMap((plumbing) => plumbing.merge(input)),
        ),
      taskMerges: Ref.get(folderMergePlumbing).pipe(
        Effect.flatMap((plumbing) =>
          plumbing.taskMerges === null
            ? Effect.fail(
                new FolderMergeRefused({
                  code: "unsupported",
                  message: "This computer does not merge folder changes.",
                }),
              )
            : Effect.succeed(plumbing.taskMerges),
        ),
      ),
      taskCopyPath: taskFolders.taskCopyPath,
      originFolder: taskFolders.originFolder,
      folderReads: repository,
      sweepRetiredCopies: taskFolders.sweepRetired.pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The merged edit copies are removed by the next sweep.",
            { message: cause.message },
          ),
        ),
        Effect.forkIn(background),
        Effect.asVoid,
      ),
      takeCopySwept: taskFolders.takeCopySwept,
      withdrawReleasedFolders: taskFolders.withdrawReleasedFolders,
      commitTaskFiles,
      sealTaskCopies: held.sealTaskCopies,
      versionOfBranch: held.versionOfBranch,
      takeUpHeldChanges: held.takeUpHeldChanges,
      letGoOfHeldChanges: held.letGoOfHeldChanges,
      heldFiles: held.heldFiles,
      originAt: held.originAt,
      originNow: held.originNow,
      recordPathRead: held.recordRead,
      recordOwnPathRead: held.recordOwnRead,
      holdTaskFiles: held.holdTaskFiles,
      advanceHeldPaths: held.advanceHeldPaths,
      heldClashes: held.heldClashes,
      heldLanded: held.heldLanded,
      heldCheckoutStart: held.heldCheckoutStart,
      heldCheckoutPlan: held.heldCheckoutPlan,
      commitHeldPaths: held.commitHeldPaths,
      restoreHeld: held.restoreHeld,
      restoreHeldToVersion: held.restoreHeldToVersion,
      restoreCopyToVersion,
      editCopyNotes,
      leftBehindOfTask: (taskId) =>
        liveCopiesOf(taskId).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.flatMap((held) =>
            Effect.forEach(
              held.filter(
                (copy) =>
                  copy.scope === "task" &&
                  copy.computerId === localComputer.computerId,
              ),
              (copy) =>
                untoldLeftBehind({
                  heldAside: path.join(
                    workspaceRootForComputer(localComputer.computerId),
                    HELD_ASIDE,
                  ),
                  copy,
                }).pipe(
                  Effect.map((news) =>
                    news === null ? [] : [{ folderId: copy.folderId, news }],
                  ),
                ),
            ),
          ),
          Effect.map((found) => found.flat()),
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.orElseSucceed(() => []),
        ),
      copyIntoPlace,
      checkoutContents,
      copyBackFromPlace,
      pullTaskCopy,
      fetchIntoTaskCopy,
      settlePullsLeftUndone: settlePullsLeftUndone.pipe(
        Effect.provideService(FileSystem, fileSystem),
        Effect.provideService(Path, path),
        Effect.provideService(SqliteGatewayDatabase, database),
      ),
      baseCopiesOnMerged,
      copyChangedPaths,
      mergeOptionsTaken,
      commitNamedFiles,
      restoreCopyChanges,
      taskCopyListing,
      contentCollector: { afterErasure: contentCollection.afterErasure },
      hostedFolderFill,
      computeCopyLiveDiff,
      watchCopyLiveDiff,
      editCopyMade: (made) =>
        PubSub.publish(editCopiesMade, made).pipe(Effect.asVoid),
      editCopiesMade: PubSub.subscribe(editCopiesMade),
      holdTaskSkills,
      taskOwnFileSources,
      custodyRoot,
      taskFolder: (taskId) =>
        Effect.all([
          taskFolders.folderOf(taskId),
          taskFolders.privateFolderOf(taskId),
          taskFolders.ownFilesOf(taskId),
        ]).pipe(
          Effect.map(([folderPath, privateFolder, ownFiles]) => ({
            computerId: localComputer.computerId,
            folder: folderPath,
            privateFolder,
            ownFilesRoot: ownFiles.root,
            ownFilesInTaskFolder: ownFiles.inTaskFolder,
            link: (folderName: string) => path.join(folderPath, folderName),
          })),
        ),
      placeTaskOwnFiles,
      taskRunnerFolder: taskFolders.runnerFolderOf,
      taskAccountFiles,
      adoptTaskFolder: taskFolders.adoptFolder,
      adoptedTaskFolder: taskFolders.adoptedFolder,
      taskViewsAreCopies: taskFolders.viewsAreCopies,
      holdTaskCopies: taskFolders.holdCopies,
      taskCopiesHeld: taskFolders.copiesHeld,
      taskFolderLinks,
      taskHeldAside: path.join(
        workspaceRootForComputer(localComputer.computerId),
        HELD_ASIDE,
      ),
      widenTaskCopy: (input) =>
        taskFolders
          .widenCopy(input)
          .pipe(
            Effect.mapError((cause) =>
              mapRuntimeFailure(
                cause,
                "The folders could not be brought into the Task's copy.",
              ),
            ),
          ),
      taskEditCopy: (actor, input) =>
        isPrewarmTask(database, input.taskId).pipe(
          Effect.flatMap((prewarm) =>
            taskFolders
              .editCopy(actor, { ...input, cleanVersion: prewarm })
              .pipe(
                Effect.tap((made) =>
                  prewarm
                    ? Effect.void
                    : copyAccountFilesInto({
                        taskId: input.taskId,
                        folderId: input.folderId,
                        copy: made.path,
                      }),
                ),
              ),
          ),
          Effect.flatMap((made) =>
            folderBaseInto({
              place: input.place,
              folderId: input.folderId,
              copy: made.path,
              leftOut: made.leftOut,
            }).pipe(
              Effect.map((prewarmed) =>
                Option.isNone(prewarmed)
                  ? made
                  : { ...made, prewarmed: prewarmed.value },
              ),
            ),
          ),
          Effect.tap((made) =>
            startWarming(made.path, background).pipe(
              Effect.provideService(FileSystem, fileSystem),
            ),
          ),
          Effect.mapError((cause) =>
            mapRuntimeFailure(cause, "The Task's edit copy could not be made."),
          ),
        ),
      keepTaskFolderBases,
      settleFolderBases,
      execFolderBaseLayer: execFolderBaseLayerOf,
      hostedFolderBaseGone: hostedFolderBaseGoneOf,
      applyHostedFolderBase,
      keepHostedFolderBase: keepHostedFolderBaseOf,
      hostedFolderBasesUsed: hostedFolderBasesUsedOf,
      execFolderBaseContents: execFolderBaseContentsOf,
      execFolderDisk: execFolderDiskOf,
      prewarmFailed: prewarmFailedOf,
      taskReadOnlyCheckout: (actor, input) =>
        taskFolders
          .readOnlyCheckout(actor, input)
          .pipe(
            Effect.mapError((cause) =>
              mapRuntimeFailure(
                cause,
                "The Task's read-only checkout could not be made.",
              ),
            ),
          ),
      taskAccountBase: taskAccountBasePath,
      taskAccountCopy: taskFolders.taskCopyPath,
      taskTemporaryDirectory: (taskId) =>
        Effect.gen(function* () {
          const taskFolder = yield* taskFolders.folderOf(taskId)
          yield* fileSystem.makeDirectory(taskFolder, { recursive: true })
          return yield* realFolderInTaskFolder({
            taskFolder,
            privateFolder: yield* taskFolders.privateFolderOf(taskId),
            relative: TASK_TEMPORARY,
          }).pipe(
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(Path, path),
            Effect.provideService(Crypto.Crypto, digestCrypto),
          )
        }).pipe(
          Effect.mapError((cause) =>
            mapRuntimeFailure(
              cause,
              "The Task temporary directory could not be created.",
            ),
          ),
        ),
      taskValues,
      retireTaskPrivateState: (taskId) =>
        Effect.sync(() => heldSkills.delete(taskId)).pipe(
          Effect.andThen(retireTaskPrivateState(taskId)),
          Effect.asVoid,
        ),
      sweepTaskFolder: (taskId) =>
        sweepTaskFolder(taskId).pipe(Effect.forkIn(background), Effect.asVoid),
      prepareMerge,
      taskBranches,
      startTaskCopyAt: (asked) =>
        Ref.get(folderMergePlumbing).pipe(
          Effect.flatMap((plumbing) => plumbing.taskBranches.start(asked)),
        ),
      branchPullHeads: (taskId, folderIds) =>
        Ref.get(folderMergePlumbing).pipe(
          Effect.flatMap((plumbing) =>
            plumbing.taskBranches.pullHeads(taskId, folderIds),
          ),
        ),
      deleteNamedLine: (asked) =>
        Ref.get(folderMergePlumbing).pipe(
          Effect.flatMap((plumbing) => plumbing.taskBranches.deleteLine(asked)),
        ),
      answerTaskBranch: (asked) =>
        Ref.get(folderMergePlumbing).pipe(
          Effect.flatMap((plumbing) => plumbing.taskBranches.answer(asked)),
        ),
      mergeOnto,
      discardMerge,
      finalizeMerge,
      content: input.content,
      contentByteLength,
      manifestDifference: (heldManifestAddress, manifestAddress) =>
        trees.difference(heldManifestAddress, manifestAddress).pipe(
          Effect.map((changed) => ({
            listed: [...changed.trees, ...changed.files],
            bases: changed.bases,
          })),
        ),
      treeEdits: trees.editsBetween,
      manifestBytesHere,
      ensureVersionHere,
      bringVersionHere,
      manifestFiles,
      manifestChangedPaths: (_folderId, beforeAddress, afterAddress) =>
        trees
          .diff(beforeAddress, afterAddress)
          .pipe(Effect.map((changes) => changes.map((change) => change.path))),
      ensureManifestContent,
      contentArriving,
      exportVersionBundle: versionCustody.exportVersionBundle,
      exportLeadBundle: versionCustody.exportLeadBundle,
      ensureVersionCustody: versionCustody.ensureVersionCustody,
      holdsVersion: versionCustody.holdsVersion,
      versionOnThisComputer,
      hasPreparedVersion: ({ folderId, versionId, placeId, onDisk }) =>
        folderBasePrepared(
          {
            foldersRoot: input.root,
            folderId,
            baseClass: folderBaseClassOf({
              placeId,
              computerId: localComputer.computerId,
              onDisk,
            }),
          },
          versionId,
          localComputer.computerId,
        ).pipe(
          Effect.provideService(FileSystem, fileSystem),
          Effect.provideService(Path, path),
          Effect.orElseSucceed(() => false),
        ),
      custodyArrivals: Stream.fromPubSub(custodyArrivals),
      preparedBundles: versionCustody.preparedBundles,
      bundles,
      spaceFolderFile: (request) =>
        ensureVersionPaths(request.version, [request.path]).pipe(
          Effect.andThen(
            readSpaceFolderFile({ objects: input.objects, ...request }),
          ),
        ),
      versionHoldsFile: (actor, request) =>
        Option.isSome(manifestAddressOf(request.version))
          ? ensureVersionPaths(request.version, [request.path]).pipe(
              Effect.andThen(
                readSpaceFolderFile({ objects: input.objects, ...request }),
              ),
              Effect.map((file) => file !== null),
            )
          : Effect.scoped(
              folderVersionTree(actor, {
                folderId: request.version.ref.folderId,
                versionId: request.version.ref.versionId,
              }).pipe(
                Effect.flatMap((tree) =>
                  fileSystem.exists(path.join(tree, request.path)).pipe(
                    Effect.mapError(
                      (cause) =>
                        new SpaceFolderError({
                          code: "provider_unavailable",
                          message: `${request.path} could not be looked for in the Folder's version.`,
                          folderId: request.version.ref.folderId,
                          cause,
                        }),
                    ),
                  ),
                ),
              ),
            ),
      committedDirectory,
      spaceFolderManifest: (version) =>
        ensureVersionTrees(version).pipe(
          Effect.andThen(
            readSpaceFolderManifest({ objects: input.objects, version }),
          ),
        ),
      spaceFolderText: (contentDigest, version) =>
        (version === undefined
          ? Effect.void
          : ensureVersionBlob(version, contentDigest)
        ).pipe(
          Effect.andThen(
            readSpaceFolderText({ objects: input.objects, contentDigest }),
          ),
        ),
      committedRanges: makeCommittedRanges(
        input.content,
        ensureVersionBlob,
        yield* Effect.cached(
          makeProofStore(path.join(input.root, "verified-ranges")).pipe(
            Effect.provideService(FileSystem, fileSystem),
            Effect.provideService(Path, path),
          ),
        ),
      ),
      spaceFolderBytes: (contentDigest, version) =>
        (version === undefined
          ? Effect.void
          : ensureVersionBlob(version, contentDigest)
        ).pipe(
          Effect.andThen(
            readSpaceFolderBytes({ objects: input.objects, contentDigest }),
          ),
        ),
      ensureManifestPaths,
      commitFolderTreeEntries: (request) =>
        commitFolderTreeEntries({
          objects: input.objects,
          repository,
          ...request,
        }).pipe(
          Effect.provideService(Crypto.Crypto, digestCrypto),
          contentGate.writing,
        ),
      commitSpaceFolderFiles: (request) =>
        commitSpaceFolderFiles({
          objects: input.objects,
          content: input.content,
          repository,
          ...request,
        }).pipe(
          Effect.provideService(Crypto.Crypto, digestCrypto),
          contentGate.writing,
        ),
      stageSpaceFolderFiles: (request) =>
        stageSpaceFolderFiles({
          objects: input.objects,
          content: input.content,
          ...request,
        }).pipe(contentGate.writing),
      commitStagedSpaceFolderFiles: (request) =>
        commitStagedSpaceFolderFiles({
          objects: input.objects,
          repository,
          ...request,
        }).pipe(
          Effect.provideService(Crypto.Crypto, digestCrypto),
          contentGate.writing,
        ),
      writingContent: contentGate.writing,
      commitFolderTree,
      materializeVersion,
      heldContentStore: (holder, content) => ({
        ...content,
        hold: (contentDigest) =>
          content.hold(contentDigest).pipe(
            Effect.tap((held) =>
              held ? heldContent.holdFor(holder, [contentDigest]) : Effect.void,
            ),
            contentGate.writing,
            Effect.mapError(heldContentFailure),
          ),
        importFile: (sourcePath) =>
          content.importFile(sourcePath).pipe(
            Effect.tap((stored) =>
              heldContent.holdFor(holder, [stored.contentDigest]),
            ),
            contentGate.writing,
            Effect.mapError(heldContentFailure),
          ),
        importBytes: (bytes) =>
          content.importBytes(bytes).pipe(
            Effect.tap((stored) =>
              heldContent.holdFor(holder, [stored.contentDigest]),
            ),
            contentGate.writing,
            Effect.mapError(heldContentFailure),
          ),
      }),
      serviceId: "@outer/distro/SpaceFolderRuntimeService",
      registerOwnerFolder: ownerFolders.registerOwnerFolder,
      registerWaitingFolders: ownerFolders.registerWaitingFolders,
      retireOwnerFolder: ownerFolders.retireOwnerFolder,
      syncOwnerFolder: ownerFolders.syncOwnerFolder,
      syncFolderById: ownerFolders.syncFolderById,
      captureBeforeMerge: (version, preview) =>
        ownerFolders.captureBeforeMerge(
          version.ref.folderId,
          sealedPaths.get(version.ref.versionId),
          preview,
        ),
      captureForAskingComputer: ownerFolders.captureForAskingComputer,
      uncommittedEdits: ownerFolders.uncommittedEdits,
      folderWait: ownerFolders.folderWait,
      folderPublished: ownerFolders.folderPublished,
      takeReleasedFolderWaits: ownerFolders.takeReleasedFolderWaits,
      mergedChangeSet: (folder, before, after, copyId) =>
        localCopyPath(copyId).pipe(
          Effect.flatMap((copy) =>
            changeSetBetween({ folder, before, after, copy }),
          ),
        ),
      versionChangedPaths,
      sealedChangedPaths: (sealedVersionId) => sealedPaths.get(sealedVersionId),
      ownerFolderQuestion: ownerFolders.ownerFolderQuestion,
      foldersNotOnDisk: ownerFolders.foldersNotOnDisk,
      folderOnThisComputer: ownerFolders.folderOnThisComputer,
      publishOwnerFolder: ownerFolders.publishOwnerFolder,
      publishOwnerFolders: Deferred.await(settlementsRecovered).pipe(
        Effect.andThen(ownerFolders.publishOwnerFolders),
      ),
      assertFoldersAvailable,
      getDiffArtifact,
      issueFetchGrant,
      listKinds,
      readExactInstructionText,
      register,
      prepareRegistration,
      commitRegistration,
      discardRegistration,
      inspectFolder,
      authorizeFetch,
      authorizeComputerFetch,
      serveFetch,
      serveComputerFetch,
      openFetchExchange,
    })
  })
}

type SpaceFolderRuntimeTestComputerRoots = {
  readonly computerRoot?: string
  readonly computerRoots?: Readonly<Record<string, string>>
}

function spaceFolderRuntimeServiceLayerUnwired(
  options: SpaceFolderRuntimeTestComputerRoots = {},
) {
  const runtime = Layer.effect(
    SpaceFolderRuntimeService,
    Effect.gen(function* () {
      const database = yield* SqliteGatewayDatabase
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const background = yield* Effect.scope
      const root =
        database.path === ":memory:"
          ? yield* fileSystem.makeTempDirectory({
              prefix: "outer-space-folders-",
            })
          : spaceFoldersRoot(path, database.path)
      const workspaceRoot = options.computerRoot
        ? path.join(options.computerRoot, "workspaces")
        : path.join(root, "workspaces")
      const objects = yield* makeFileObjectStore({
        root: path.join(root, "object-store"),
        workspaceRoots: [
          workspaceRoot,
          ...Object.values(options.computerRoots ?? {}).map((computerRoot) =>
            path.join(computerRoot, "workspaces"),
          ),
        ],
      })
      const content = yield* objectStoreFolderContent(objects).pipe(
        Effect.provide(nodeStreamingHashLayer),
      )
      return yield* makeRuntime({
        objects,
        content,
        root,
        computerRoots: options.computerRoots,
        ...(options.computerRoot ? { workspaceRoot } : {}),
      }).pipe(
        Effect.provide(
          nativeManagedFolderProviderLayer({
            background,
            objects,
            content,
            stagingFolder: stagingFolderOf(path, root),
          }).pipe(Layer.provide(nodeStreamingHashLayer)),
        ),
      )
    }),
  )
  return runtime
}

const spaceFolderRuntimeServiceLayerBase =
  spaceFolderRuntimeServiceLayerUnwired().pipe(
    Layer.provide(folderKindRegistryLayer),
  )

/** Configured product-provider layer with explicit selected-computer roots. */

/** Test-only product harness seam for exercising concrete prepared providers. */

const spaceFolderRuntimeServiceLayerWithFaultProbe =
  spaceFolderRuntimeServiceLayerBase.pipe(
    Layer.provide(BunFileSystem.layer),
    Layer.provide(BunPath.layer),
    Layer.provide(BunChildProcessSpawner.layer),
  )

const folderSettlementFaultProbeNoopLayer = Layer.succeed(
  FolderSettlementFaultProbe,
  FolderSettlementFaultProbe.of({ checkpoint: () => Effect.void }),
)

/** Test-only product harness seam with the production no-fault behavior. */

/** Configured product-provider layer with explicit selected-computer roots. */

export const spaceFolderRuntimeServiceLayer =
  spaceFolderRuntimeServiceLayerWithFaultProbe.pipe(
    Layer.provide(folderSettlementFaultProbeNoopLayer),
  )
