import type { SpaceFolderId } from "@outer/gate/contracts/space-folders"
import type { PhysicalExecutionReceipt } from "@outer/gate/contracts/execution-host"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { ResourceBindingStamp } from "@outer/gate/contracts/space-resources"
import type {
  FolderFileTargetSchema,
  FolderListRequestSchema,
  FolderFilePageSchema,
  FolderByteRangeSchema,
  FolderCommitRequestSchema,
  FolderCommitResultSchema,
  FolderCommitStatusSchema,
  FolderCallScope,
  LibraryResourceDescriptor,
  LibraryFolderRef,
  ResolvedFolderFile,
  SpaceResourceFailure,
  StagedFolderFile,
  FolderStageHandoff,
  FolderTransferRequest,
  DeclaredJobRequest,
  DeclaredJobReceipt,
  JobReceiptLookup,
} from "@outer/gate/contracts/space-resources"
import type { Effect, Schema } from "effect"

type Result<A> = Effect.Effect<A, SpaceResourceFailure>
type DataOf<S extends Schema.Top> = Schema.Schema.Type<S>

/** In-process adapter over Folder custody. Callers supply authenticated scope. */
export interface ResourceFolderProvider {
  readonly mode: "versioned" | "volume"
  describe(
    scope: FolderCallScope,
    folder: LibraryFolderRef,
  ): Result<LibraryResourceDescriptor>
  list(
    scope: FolderCallScope,
    request: DataOf<typeof FolderListRequestSchema>,
  ): Result<DataOf<typeof FolderFilePageSchema>>
  resolve(
    scope: FolderCallScope,
    target: DataOf<typeof FolderFileTargetSchema>,
  ): Result<ResolvedFolderFile>
  read(
    scope: FolderCallScope,
    file: ResolvedFolderFile,
    range: DataOf<typeof FolderByteRangeSchema>,
  ): Result<Uint8Array>
  commit(
    scope: FolderCallScope,
    request: DataOf<typeof FolderCommitRequestSchema>,
  ): Result<DataOf<typeof FolderCommitResultSchema>>
  getCommit(
    scope: FolderCallScope,
    commitId: string,
  ): Result<DataOf<typeof FolderCommitStatusSchema>>
  releaseStage(
    scope: FolderCallScope,
    release:
      | FolderStageHandoff
      | { readonly commitId: string; readonly staged: StagedFolderFile },
  ): Result<void>
}

/** Acknowledgement transfers custody only after verification and durable storage. */
export interface ResourceFileTransfer {
  transfer(request: FolderTransferRequest): Result<void>
  acceptStage(
    scope: FolderCallScope,
    transferId: string,
    source: StagedFolderFile,
  ): Result<FolderStageHandoff>
}

export interface DeclaredJobExecutor {
  admit(request: DeclaredJobRequest): Result<DeclaredJobReceipt>
  lookup(request: JobReceiptLookup): Result<DeclaredJobReceipt>
  cancel(request: JobReceiptLookup): Result<DeclaredJobReceipt>
}

export type ResourceFolderAction =
  | "list"
  | "read"
  | "stage"
  | "merge"
  | "publish"

export type TaskResourceAdmission = {
  readonly sessionKey?: string
  readonly scope: Extract<FolderCallScope, { kind: "task" }>
  readonly taskActions: readonly ResourceFolderAction[]
  readonly placeActions: readonly ResourceFolderAction[]
  readonly receipt: PhysicalExecutionReceipt
  readonly workspace: "private_staging" | "ambient"
  readonly worker?: {
    readonly request: DeclaredJobRequest
    readonly fromComputer: string
  }
  readonly recovery?: {
    readonly request: DeclaredJobRequest
    readonly lookup: JobReceiptLookup
    readonly fromComputer: string
    readonly action: "transfer" | "commit"
    readonly custodian?: {
      readonly folderId: SpaceFolderId
      readonly outputKey: string
    }
  }
}

export interface SpaceResourceAuthority<R> {
  authorize(input: {
    readonly actor: ContextIdentityRef
    readonly binding: ResourceBindingStamp
    readonly alias: string
    readonly action: ResourceFolderAction
    readonly admission: TaskResourceAdmission | { readonly kind: "person_read" }
  }): Effect.Effect<LibraryFolderRef, SpaceResourceFailure, R>
}
