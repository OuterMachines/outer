import type {
  LibraryFolderRef,
  SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import type { JournalAuthorInput } from "#outer/journal/journal-service"
import { Journal } from "#outer/journal/journal"
import { FolderHeads, type FolderHeadInput } from "#outer/folders/folder-heads"
import { recordVersion } from "#outer/folders/folder-stream"
import type { FolderSynced } from "#outer/folders/folder-entry"
import {
  type FolderAuthority,
  type FolderCaptureSource,
  type FolderLeadBundleRef,
  type FolderRemoteRef,
  type PreparedFolderSettlement,
  type FolderCommitOperation,
  type FolderCommitOperationItem,
  type FolderFetchGrant,
  type SpaceFolder,
  type SpaceFolderArtifactId,
  type SpaceFolderAttachmentInput,
  SpaceFolderError,
  type SpaceFolderId,
  type SpaceFolderMentionLookupInput,
  type SpaceFolderMentionLookupResult,
  type SpaceFolderMentionRenameInput,
  type SpaceFolderReceipt,
  type SpaceFolderReceiptListInput,
  type SpaceFolderRestriction,
  type SpaceFolderRestrictionInput,
  type SpaceFolderRevocationInput,
  type SpaceFolderSharing,
  type SpaceFolderSpaceId,
  type SpaceFolderVersion,
  type SpaceFolderVersionId,
  type TaskFolderHead,
  type TaskFolderHeadQuery,
  type TaskFolderBinding,
  type TaskFolderBindingProposal,
  type TaskFolderBindingRequest,
  type TaskFolderBindingSet,
  type TaskFolderExecutionContext,
} from "@outer/gate/contracts/space-folders"
import type { FolderSpaceRegistration } from "@outer/gate/contracts/space"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { TaskRecord } from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Effect, Context as EffectContext, Layer } from "effect"
import {
  SpaceRepository,
  type SpaceRepositoryApi,
  spaceRepositoryLayer,
} from "#outer/spaces/space-repository"
import { makeRepositoryRecords } from "#outer/folders/repository/records"
import { makeRepositoryAccess } from "#outer/folders/repository/access"
import { makeRepositoryVersions } from "#outer/folders/repository/versions"
import { makeRepositoryAuthority } from "#outer/folders/repository/authority"
import { makeRepositoryContent } from "#outer/folders/repository/content"
import { makeRepositoryHeads } from "#outer/folders/repository/heads"
import { makeRepositoryRegistrations } from "#outer/folders/repository/registrations"
import { makeRepositoryBindings } from "#outer/folders/repository/bindings"
import { makeRepositoryFolders } from "#outer/folders/repository/folders"
import { makeRepositoryMerges } from "#outer/folders/repository/merges"
import {
  type AppliedSpaceFolderRestriction,
  freshFolderBindingReads,
  FolderBindingReadsRef,
  failure,
  versionRecord,
  type PreparedFolderRegistration,
  type RecoverableFolderRegistration,
  type RecoverableFolderSettlement,
} from "#outer/folders/repository/shared"
export { type SpaceFolderRole } from "@outer/gate/contracts/space-folders"

export type {
  AppliedSpaceFolderRestriction,
  PreparedFolderRegistration,
  RecoverableFolderRegistration,
  RecoverableFolderSettlement,
} from "#outer/folders/repository/shared"
import * as Crypto from "@outer/utils/crypto"

export type FolderProvisionBindingRead = {
  readonly binding: TaskFolderBinding
  readonly registration: FolderSpaceRegistration
  readonly folder: SpaceFolder
  readonly registeredVersion: SpaceFolderVersion | null
}

export type SpaceFolderRepositoryApi = {
  readonly boundFiles: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
    authorize: () => Effect.Effect<LibraryFolderRef, SpaceResourceFailure>,
  ) => Effect.Effect<
    {
      readonly folder: Pick<
        SpaceFolder,
        "displayName" | "generation" | "kindId"
      >
      readonly resource: LibraryFolderRef
      readonly head: SpaceFolderVersion
    },
    SpaceResourceFailure
  >
  readonly ownerForFolder: (
    folderId: SpaceFolderId,
  ) => Effect.Effect<OwnerPrincipalRef, SpaceFolderError>
  readonly getTaskRecord: (
    taskId: string,
  ) => Effect.Effect<TaskRecord, SpaceFolderError>
  readonly readsOnce: Effect.Effect<
    <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  >
  readonly assertTaskRegistrationsUsable: (
    taskId: string,
  ) => Effect.Effect<void, SpaceFolderError>
  readonly readProvisionBindings: (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly bindings: ReadonlyArray<TaskFolderBinding>
    },
  ) => Effect.Effect<
    ReadonlyArray<FolderProvisionBindingRead>,
    SpaceFolderError
  >
  readonly list: (
    actor: OwnerPrincipalRef,
    input: {
      readonly spaceId: SpaceFolderSpaceId
      readonly includeRevoked?: boolean
    },
  ) => Effect.Effect<ReadonlyArray<SpaceFolder>, SpaceFolderError>
  readonly activeByHandle: (
    actor: OwnerPrincipalRef,
    input: {
      readonly spaceId: SpaceFolderSpaceId
      readonly mentionHandle: string
    },
  ) => Effect.Effect<SpaceFolder | null, SpaceFolderError>
  readonly listAttached: (
    actor: OwnerPrincipalRef,
    spaceId: SpaceFolderSpaceId,
  ) => Effect.Effect<ReadonlyArray<SpaceFolder>, SpaceFolderError>
  readonly get: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly accessible: (
    actor: OwnerPrincipalRef,
  ) => Effect.Effect<ReadonlyArray<SpaceFolder>, SpaceFolderError>
  readonly source: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) => Effect.Effect<FolderCaptureSource | undefined, SpaceFolderError>
  readonly setAuthority: (
    actor: OwnerPrincipalRef,
    input: {
      readonly folderId: SpaceFolderId
      readonly authority: FolderAuthority
      readonly source?: FolderCaptureSource | null
      readonly remotes?: ReadonlyArray<FolderRemoteRef>
    },
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly setRemotes: (
    actor: OwnerPrincipalRef,
    input: {
      readonly folderId: SpaceFolderId
      readonly remotes: ReadonlyArray<FolderRemoteRef>
    },
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly recordVersionLeadBundle: (
    actor: OwnerPrincipalRef,
    input: {
      readonly folderId: SpaceFolderId
      readonly versionId: SpaceFolderVersionId
      readonly leadBundle: FolderLeadBundleRef
    },
  ) => Effect.Effect<void, SpaceFolderError>
  readonly listReceipts: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderReceiptListInput,
  ) => Effect.Effect<ReadonlyArray<SpaceFolderReceipt>, SpaceFolderError>
  readonly recordReceipt: (
    receipt: SpaceFolderReceipt,
  ) => Effect.Effect<SpaceFolderReceipt, SpaceFolderError>
  readonly assertDiffArtifactLinked: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
    artifactId: SpaceFolderArtifactId,
  ) => Effect.Effect<void, SpaceFolderError>
  readonly putFetchGrant: (
    grant: FolderFetchGrant,
    tokenDigest: string,
  ) => Effect.Effect<FolderFetchGrant, SpaceFolderError>
  readonly resolveFetchGrant: (
    tokenDigest: string,
  ) => Effect.Effect<FolderFetchGrant, SpaceFolderError>
  readonly listAvailableReviewRefs: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) => Effect.Effect<ReadonlyArray<string>, SpaceFolderError>
  readonly getReviewRefForVersion: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
    versionId: SpaceFolderVersionId,
  ) => Effect.Effect<string | null, SpaceFolderError>
  readonly getTaskBoundReviewRefForVersion: (
    actor: OwnerPrincipalRef,
    taskId: string,
    folderId: SpaceFolderId,
    versionId: SpaceFolderVersionId,
  ) => Effect.Effect<string | null, SpaceFolderError>
  readonly assertFetchAuthorized: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) => Effect.Effect<void, SpaceFolderError>
  readonly assertNotRestricted: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) => Effect.Effect<void, SpaceFolderError>
  readonly commitPreparedRegistration: (
    actor: OwnerPrincipalRef,
    input: PreparedFolderRegistration,
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly finalizePreparedRegistration: (
    folderId: SpaceFolderId,
    preparationId: string | null,
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly listRecoverableRegistrations: () => Effect.Effect<
    ReadonlyArray<RecoverableFolderRegistration>,
    SpaceFolderError
  >
  readonly abandonPreparedRegistration: (
    actor: OwnerPrincipalRef,
    input: {
      readonly folder: SpaceFolder
      readonly preparationId: string
    },
  ) => Effect.Effect<void, SpaceFolderError>
  readonly revoke: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderRevocationInput,
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly retireOwnerFolder: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderRevocationInput,
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly renameMention: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderMentionRenameInput,
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly rename: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderMentionRenameInput & {
      readonly displayName: string
      readonly expectedNames: {
        readonly displayName: string
        readonly mentionHandle: string
      }
    },
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly restrict: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderRestrictionInput,
  ) => Effect.Effect<AppliedSpaceFolderRestriction, SpaceFolderError>
  readonly liftRestriction: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderRestrictionInput,
  ) => Effect.Effect<SpaceFolderRestriction, SpaceFolderError>
  readonly lookupMentions: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderMentionLookupInput,
  ) => Effect.Effect<SpaceFolderMentionLookupResult, SpaceFolderError>
  readonly head: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) => Effect.Effect<SpaceFolderVersion, SpaceFolderError>
  readonly getTaskRegisteredVersion: (
    actor: OwnerPrincipalRef,
    taskId: string,
    versionId: SpaceFolderVersionId,
  ) => Effect.Effect<SpaceFolderVersion, SpaceFolderError>
  readonly headTaskRegisteredFolder: (
    actor: OwnerPrincipalRef,
    taskId: string,
    folderId: SpaceFolderId,
  ) => Effect.Effect<SpaceFolderVersion, SpaceFolderError>
  readonly getVersion: (
    actor: OwnerPrincipalRef,
    versionId: SpaceFolderVersion["ref"]["versionId"],
  ) => Effect.Effect<SpaceFolderVersion, SpaceFolderError>
  readonly bindTask: (
    actor: OwnerPrincipalRef,
    input: TaskFolderBindingRequest,
  ) => Effect.Effect<TaskFolderBindingSet, SpaceFolderError>
  readonly spaceFolder: (
    spaceId: SpaceFolderSpaceId,
  ) => Effect.Effect<SpaceFolder | null, SpaceFolderError>
  readonly ownerFolder: (
    spaceId: SpaceFolderSpaceId,
  ) => Effect.Effect<SpaceFolder | null, SpaceFolderError>
  readonly folderRecords: (
    spaceId?: SpaceFolderSpaceId,
    onlyFolderId?: string,
  ) => Effect.Effect<
    ReadonlyArray<{
      readonly computerId: string
      readonly folder: SpaceFolder
      readonly source?: FolderCaptureSource
    }>,
    SpaceFolderError
  >
  readonly adoptReplicaCustody: (input: {
    readonly custodyId: string
    readonly folder: SpaceFolder
    readonly providerId: string
    readonly custodyRoot: string
  }) => Effect.Effect<void, SpaceFolderError>
  readonly folderSyncedVersionId: (
    folderId: SpaceFolderId,
  ) => Effect.Effect<SpaceFolderVersionId, SpaceFolderError>
  readonly recordFolderSync: (
    actor: OwnerPrincipalRef,
    sync: FolderSynced,
  ) => Effect.Effect<void, SpaceFolderError>
  readonly folderHead: (
    folderId: SpaceFolderId,
  ) => Effect.Effect<FolderHeadInput, SpaceFolderError>
  readonly ensureSpaceFolderRegistration: (
    actor: OwnerPrincipalRef,
    folderPath: SpaceFolder,
  ) => Effect.Effect<FolderSpaceRegistration, SpaceFolderError>
  readonly bindSpaceFolder: (
    actor: OwnerPrincipalRef,
    taskId: string,
  ) => Effect.Effect<TaskFolderBindingSet | null, SpaceFolderError>
  readonly taskResults: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<SpaceFolderVersion>, SpaceFolderError>
  readonly commitSpaceFolderVersion: (input: {
    readonly folder: SpaceFolder
    readonly version: SpaceFolderVersion
    readonly expectedVersionId: string
    readonly operationId: string
    readonly taskId: string | null
    readonly author: JournalAuthorInput
    readonly rules: {
      readonly digest: string
      readonly text: string
    } | null
    readonly leadBundle?: FolderLeadBundleRef
  }) => Effect.Effect<SpaceFolderVersion, SpaceFolderError>
  readonly taskOperationKeys: (input: {
    readonly taskId: string
    readonly prefix: string
  }) => Effect.Effect<
    ReadonlyArray<{
      readonly idempotencyKey: string
      readonly status: string
      readonly createdAt: string
    }>,
    SpaceFolderError
  >
  readonly sharing: (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
  ) => Effect.Effect<SpaceFolderSharing, SpaceFolderError>
  readonly attach: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderAttachmentInput,
  ) => Effect.Effect<SpaceFolderSharing, SpaceFolderError>
  readonly detach: (
    actor: OwnerPrincipalRef,
    input: SpaceFolderAttachmentInput,
  ) => Effect.Effect<SpaceFolderSharing, SpaceFolderError>
  readonly landingRefusals: (
    taskId: string,
    folderIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<SpaceFolderError>, SpaceFolderError>
  readonly resolveSpaceRegistration: (
    actor: OwnerPrincipalRef,
    input: {
      readonly destinationSpaceId: SpaceFolderSpaceId
      readonly folderId: SpaceFolderId
    },
  ) => Effect.Effect<FolderSpaceRegistration, SpaceFolderError>
  readonly proposeTaskBindings: (
    actor: OwnerPrincipalRef,
    input: TaskFolderBindingProposal,
  ) => Effect.Effect<TaskFolderBindingSet, SpaceFolderError>
  readonly recordTaskExecutionContext: (
    context: TaskFolderExecutionContext,
  ) => Effect.Effect<TaskFolderExecutionContext, SpaceFolderError>
  readonly getBinding: (
    taskId: string,
    bindingId: TaskFolderBinding["bindingId"],
  ) => Effect.Effect<TaskFolderBinding, SpaceFolderError>
  readonly getTaskBoundFolder: (
    actor: OwnerPrincipalRef,
    taskId: string,
    folderId: SpaceFolderId,
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly getTaskRegisteredFolder: (
    actor: OwnerPrincipalRef,
    taskId: string,
    folderId: SpaceFolderId,
  ) => Effect.Effect<SpaceFolder, SpaceFolderError>
  readonly getTaskBoundVersion: (
    actor: OwnerPrincipalRef,
    taskId: string,
    folderId: SpaceFolderId,
    versionId: SpaceFolderVersionId,
  ) => Effect.Effect<SpaceFolderVersion, SpaceFolderError>
  readonly headTaskBoundFolders: (
    actor: OwnerPrincipalRef,
    taskId: string,
    folderIds: ReadonlyArray<SpaceFolderId>,
  ) => Effect.Effect<
    ReadonlyArray<readonly [SpaceFolder, SpaceFolderVersion]>,
    SpaceFolderError
  >
  readonly headTaskBoundTaskFolder: (
    actor: OwnerPrincipalRef,
    taskId: string,
    folderId: SpaceFolderId,
  ) => Effect.Effect<TaskFolderHead, SpaceFolderError>
  readonly taskHead: (
    actor: OwnerPrincipalRef,
    query: TaskFolderHeadQuery,
  ) => Effect.Effect<TaskFolderHead, SpaceFolderError>
  readonly listTaskHeads: (
    actor: OwnerPrincipalRef,
    rootRef: TaskFolderHeadQuery["rootRef"],
  ) => Effect.Effect<ReadonlyArray<TaskFolderHead>, SpaceFolderError>
  readonly releaseSettledFolders: (
    taskId: string,
  ) => Effect.Effect<void, SpaceFolderError>
  readonly releaseTaskBindings: (
    taskId: string,
  ) => Effect.Effect<void, SpaceFolderError>
  readonly releaseTaskBindingRows: (
    taskId: string,
  ) => Effect.Effect<void, SpaceFolderError>
  readonly releaseTaskFolderBindings: (
    taskId: string,
    folderIds: ReadonlyArray<string>,
  ) => Effect.Effect<void, SpaceFolderError>
  readonly rebaseTaskBinding: (
    taskId: string,
    folderId: SpaceFolderId,
  ) => Effect.Effect<TaskFolderBinding, SpaceFolderError>
  readonly putCommitOperation: (
    operation: FolderCommitOperation,
  ) => Effect.Effect<FolderCommitOperation, SpaceFolderError>
  readonly getSettlementByIdempotency: (
    taskId: string,
    idempotencyKey: string,
  ) => Effect.Effect<RecoverableFolderSettlement | null, SpaceFolderError>
  readonly stagePreparedSettlementItem: (
    actor: OwnerPrincipalRef,
    item: FolderCommitOperationItem,
  ) => Effect.Effect<FolderCommitOperationItem, SpaceFolderError>
  readonly failPreparedSettlement: (
    operationId: FolderCommitOperation["operationId"],
  ) => Effect.Effect<void, SpaceFolderError>
  readonly commitPreparedSettlement: (
    actor: OwnerPrincipalRef,
    settlement: PreparedFolderSettlement,
    leadBundles?: ReadonlyMap<string, FolderLeadBundleRef>,
  ) => Effect.Effect<FolderCommitOperation, SpaceFolderError>
  readonly recordDecidedSettlement: (settlement: {
    readonly operation: FolderCommitOperation
    readonly items: ReadonlyArray<FolderCommitOperationItem>
  }) => Effect.Effect<void, SpaceFolderError>
  readonly markSettlementItemsFinalizing: (
    operationId: FolderCommitOperation["operationId"],
  ) => Effect.Effect<void, SpaceFolderError>
  readonly finalizePreparedSettlement: (
    settlement: RecoverableFolderSettlement,
  ) => Effect.Effect<FolderCommitOperation, SpaceFolderError>
  readonly listRecoverableSettlements: () => Effect.Effect<
    ReadonlyArray<RecoverableFolderSettlement>,
    SpaceFolderError
  >
  readonly recordForwardedVersions: (input: {
    readonly rootId: string
    readonly versions: ReadonlyArray<SpaceFolderVersion>
  }) => Effect.Effect<void, SpaceFolderError>
  readonly recordSealedVersion: (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly copyId: string
      readonly version: SpaceFolderVersion
    },
  ) => Effect.Effect<void, SpaceFolderError>
}

export class SpaceFolderRepository extends EffectContext.Service<
  SpaceFolderRepository,
  SpaceFolderRepositoryApi
>()("@outer/distro/SpaceFolderRepository") {}

function makeRepository(
  database: SqliteGatewayDatabaseService,
  spaceRepository: SpaceRepositoryApi,
  digestCrypto: Crypto.Crypto,
  journal: Journal["Service"],
  heads: FolderHeads["Service"],
) {
  const recordsScope = makeRepositoryRecords(
    database,
    spaceRepository,
    digestCrypto,
    journal,
    heads,
  )
  const accessScope = makeRepositoryAccess(recordsScope)
  const versionsScope = makeRepositoryVersions(accessScope)
  const authorityScope = makeRepositoryAuthority(versionsScope)
  const contentScope = makeRepositoryContent(authorityScope)
  const headsScope = makeRepositoryHeads(contentScope)
  const registrationsScope = makeRepositoryRegistrations(headsScope)
  const bindingsScope = makeRepositoryBindings(registrationsScope)
  const foldersScope = makeRepositoryFolders(bindingsScope)
  const {
    recordReceipt,
    getTaskRecord,
    sharing,
    get,
    boundFiles,
    ownerForFolder,
    landingRefusals,
    assertNotRestricted,
    assertFetchAuthorized,
    accessible,
    source,
    getVersion,
    head,
    assertTaskRegistrationsUsable,
    readProvisionBindings,
    getTaskBoundFolder,
    getTaskRegisteredFolder,
    getTaskRegisteredVersion,
    getTaskBoundVersion,
    resolveSpaceRegistration,
    list,
    activeByHandle,
    listAttached,
    listReceipts,
    putFetchGrant,
    resolveFetchGrant,
    listAvailableReviewRefs,
    getReviewRefForVersion,
    getTaskBoundReviewRefForVersion,
    assertDiffArtifactLinked,
    taskHead,
    listTaskHeads,
    headTaskBoundTaskFolder,
    headTaskBoundFolders,
    headTaskRegisteredFolder,
    attach,
    detach,
    commitPreparedRegistration,
    finalizePreparedRegistration,
    listRecoverableRegistrations,
    revoke,
    abandonPreparedRegistration,
    retireOwnerFolder,
    rename,
    renameMention,
    restrict,
    liftRestriction,
    lookupMentions,
    bindTask,
    getBinding,
    proposeTaskBindings,
    releaseSettledFolders,
    releaseTaskBindingRows,
    releaseTaskFolderBindings,
    releaseTaskBindings,
    rebaseTaskBinding,
    recordTaskExecutionContext,
    spaceFolder,
    ownerFolder,
    folderRecords,
    adoptReplicaCustody,
    folderSyncedVersionId,
    recordOwnerFolderSync,
    folderHead,
    ensureSpaceFolderRegistration,
    bindSpaceFolder,
    commitSpaceFolderVersion,
    taskResults,
    taskOperationKeys,
    setAuthority,
    setRemotes,
    recordVersionLeadBundle,
    recordSealedVersion,
    commitPreparedSettlement,
    recordDecidedSettlement,
    stagePreparedSettlementItem,
    failPreparedSettlement,
    markSettlementItemsFinalizing,
    finalizePreparedSettlement,
    listRecoverableSettlements,
    getSettlementByIdempotency,
    putCommitOperation,
  } = makeRepositoryMerges(foldersScope)
  return SpaceFolderRepository.of({
    boundFiles,
    ownerForFolder,
    readsOnce: Effect.sync(() => {
      const reads = freshFolderBindingReads()
      return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.provideService(FolderBindingReadsRef, reads))
    }),
    assertTaskRegistrationsUsable,
    readProvisionBindings,
    assertDiffArtifactLinked,
    assertFetchAuthorized,
    assertNotRestricted,
    bindTask,
    spaceFolder,
    folderHead,
    ensureSpaceFolderRegistration,
    bindSpaceFolder,
    ownerFolder,
    folderRecords,
    adoptReplicaCustody,
    folderSyncedVersionId,
    recordFolderSync: recordOwnerFolderSync,
    taskResults,
    commitSpaceFolderVersion,
    taskOperationKeys,
    setAuthority,
    setRemotes,
    recordVersionLeadBundle,
    sharing,
    attach,
    detach,
    landingRefusals,
    resolveSpaceRegistration,
    commitPreparedRegistration,
    commitPreparedSettlement,
    recordDecidedSettlement,
    recordForwardedVersions: (input) =>
      Effect.forEach(
        input.versions,
        (version) =>
          recordVersion(database, versionRecord(version), input.rootId),
        { discard: true },
      ).pipe(
        Effect.mapError((cause) =>
          failure(
            "provider_unavailable",
            "A version forwarded with a merge could not be recorded here.",
            { cause },
          ),
        ),
      ),
    finalizePreparedRegistration,
    abandonPreparedRegistration,
    finalizePreparedSettlement,
    failPreparedSettlement,
    get,
    getReviewRefForVersion,
    getTaskBoundReviewRefForVersion,
    getBinding,
    getTaskBoundFolder,
    getTaskRegisteredFolder,
    getTaskRegisteredVersion,
    headTaskRegisteredFolder,
    getTaskBoundVersion,
    getSettlementByIdempotency,
    getTaskRecord,
    getVersion,
    head,
    headTaskBoundFolders,
    headTaskBoundTaskFolder,
    taskHead,
    listTaskHeads,
    list,
    activeByHandle,
    listAttached,
    listReceipts,
    listAvailableReviewRefs,
    listRecoverableRegistrations,
    listRecoverableSettlements,

    lookupMentions,
    markSettlementItemsFinalizing,
    putCommitOperation,
    stagePreparedSettlementItem,
    putFetchGrant,
    proposeTaskBindings,
    recordSealedVersion,
    recordReceipt,
    recordTaskExecutionContext,
    releaseSettledFolders,
    releaseTaskBindings,
    releaseTaskBindingRows,
    releaseTaskFolderBindings,
    rebaseTaskBinding,
    renameMention,
    rename,
    accessible,
    source,
    restrict,
    liftRestriction,
    resolveFetchGrant,
    revoke,
    retireOwnerFolder,
  })
}

export const spaceFolderRepositoryLayer = Layer.effect(
  SpaceFolderRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const spaceRepository = yield* SpaceRepository
    const digestCrypto = yield* Crypto.Crypto
    const journal = yield* Journal
    const heads = yield* FolderHeads

    return makeRepository(
      database,
      spaceRepository,
      digestCrypto,
      journal,
      heads,
    )
  }),
).pipe(Layer.provide(spaceRepositoryLayer))
