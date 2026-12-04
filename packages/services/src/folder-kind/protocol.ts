import { Protocol } from "#services/protocol/index"
import { RuntimeFolderKindProviderService } from "#services/folder-kind/service"
import {
  DeleteFolderLineRequestSchema,
  DeleteFolderLineResponseSchema,
  ReadFolderLineVersionRequestSchema,
  ReadFolderLineVersionResponseSchema,
} from "#services/folder-kind/lines"
import {
  CaptureFolderRequestSchema,
  CaptureFolderResponseSchema,
  CheckFolderMergeOptionsRequestSchema,
  CheckFolderMergeOptionsResponseSchema,
  CommitFolderFilesRequestSchema,
  ExportFolderVersionRequestSchema,
  ExportFolderVersionResponseSchema,
  ImportFolderVersionRequestSchema,
  ImportFolderVersionResponseSchema,
  InspectFolderRequestSchema,
  InspectFolderResponseSchema,
  PublishFolderRequestSchema,
  PublishFolderResponseSchema,
  MergeFolderOntoRequestSchema,
  MergeFolderOntoResponseSchema,
  ReadFolderChangeSetRequestSchema,
  ReadFolderChangeSetResponseSchema,
  LayOutFolderCopyChangesRequestSchema,
  LayOutFolderCopyChangesResponseSchema,
  ListFolderChangedPathsRequestSchema,
  ListFolderChangedPathsResponseSchema,
  ReadFolderEditsRequestSchema,
  ReadFolderEditsResponseSchema,
  ComputeFolderLiveDiffRequestSchema,
  ComputeFolderLiveDiffResponseSchema,
  ConfigureFolderCloneAdapterRequestSchema,
  ConfigureFolderCloneAdapterResponseSchema,
  FetchFolderCloneAdapterRequestSchema,
  FetchFolderCloneAdapterResponseSchema,
  FinalizeFolderRegistrationRequestSchema,
  FinalizeFolderRegistrationResponseSchema,
  FinalizeFolderSettlementRequestSchema,
  FinalizeFolderSettlementResponseSchema,
  MakeFolderEditCopyRequestSchema,
  MakeFolderEditCopyResponseSchema,
  PopulateFolderBaseRequestSchema,
  PopulateFolderBaseResponseSchema,
  PrepareFolderRegistrationRequestSchema,
  PrepareFolderRegistrationResponseSchema,
  PrepareFolderIntegrationRequestSchema,
  PrepareFolderIntegrationResponseSchema,
  FOLDER_KIND_PROVIDER_PROTOCOL_ID,
  FOLDER_KIND_PROVIDER_PROTOCOL_VERSION,
  RecoverFolderSettlementRequestSchema,
  RefreshFolderBaseRequestSchema,
  ReadFolderViewRequestSchema,
  ReadFolderViewResponseSchema,
  ReleaseFolderEditCopyRequestSchema,
  ResumeFolderEditCopyRequestSchema,
  ResumeFolderEditCopyResponseSchema,
  WidenFolderEditCopyRequestSchema,
  WidenFolderEditCopyResponseSchema,
  ReleaseFolderEditCopyResponseSchema,
  RebaseFolderEditCopyRequestSchema,
  RebaseFolderEditCopyResponseSchema,
  PullFolderLineChangesRequestSchema,
  PullFolderLineChangesResponseSchema,
  FetchIntoFolderEditCopyRequestSchema,
  FetchIntoFolderEditCopyResponseSchema,
  ReleaseFolderReadViewsRequestSchema,
  ReleaseFolderReadViewsResponseSchema,
  ReadFolderEditCopyNotesRequestSchema,
  ReadFolderEditCopyNotesResponseSchema,
  SealFolderEditCopyRequestSchema,
  SealFolderEditCopyResponseSchema,
  ReleaseFolderProviderStagingRequestSchema,
  ReleaseFolderProviderStagingResponseSchema,
  RemoveFolderCloneAdapterRequestSchema,
  RemoveFolderCloneAdapterResponseSchema,
  ResetFolderEditCopyRequestSchema,
  ResetFolderEditCopyResponseSchema,
  RestoreFolderVersionRequestSchema,
  RestoreFolderVersionResponseSchema,
  ServeFolderFetchRequestSchema,
  ServeFolderFetchResponseSchema,
  ValidateFolderDescriptorRequestSchema,
  ValidateFolderDescriptorResponseSchema,
} from "#services/folder-kind/types"

export const FolderKindProviderProtocol = Protocol.make({
  id: FOLDER_KIND_PROVIDER_PROTOCOL_ID,
  version: FOLDER_KIND_PROVIDER_PROTOCOL_VERSION,
  summary:
    "Implements trusted Folder kind semantics while Outer retains authority, workspace isolation, version ordering, and settlement CAS.",
  operations: {
    prepareIntegration: {
      summary:
        "Prepare an exact three-way Folder candidate in custody without advancing any head or user checkout.",
      request: PrepareFolderIntegrationRequestSchema,
      response: PrepareFolderIntegrationResponseSchema,
    },
    validateDescriptor: {
      summary: "Validate and normalize one kind-owned Folder descriptor.",
      request: ValidateFolderDescriptorRequestSchema,
      response: ValidateFolderDescriptorResponseSchema,
    },
    prepareRegistration: {
      summary:
        "Prepare immutable custody and the baseline provider version without publishing canonical state.",
      request: PrepareFolderRegistrationRequestSchema,
      response: PrepareFolderRegistrationResponseSchema,
    },
    finalizeRegistration: {
      summary: "Idempotently finalize custody after core registration commit.",
      request: FinalizeFolderRegistrationRequestSchema,
      response: FinalizeFolderRegistrationResponseSchema,
    },
    populateBase: {
      summary: "Populate an immutable source base for one exact version.",
      request: PopulateFolderBaseRequestSchema,
      response: PopulateFolderBaseResponseSchema,
    },
    refreshBase: {
      summary:
        "Populate a new immutable source base using a sealed prior base as an optimization.",
      request: RefreshFolderBaseRequestSchema,
      response: PopulateFolderBaseResponseSchema,
    },
    finalizeSettlement: {
      summary:
        "Idempotently publish derived provider refs after the core version/head CAS.",
      request: FinalizeFolderSettlementRequestSchema,
      response: FinalizeFolderSettlementResponseSchema,
    },
    recoverSettlement: {
      summary: "Resume an interrupted post-CAS provider finalization.",
      request: RecoverFolderSettlementRequestSchema,
      response: FinalizeFolderSettlementResponseSchema,
    },
    computeLiveDiff: {
      summary:
        "Compute bounded provisional workspace changes against the pinned base.",
      request: ComputeFolderLiveDiffRequestSchema,
      response: ComputeFolderLiveDiffResponseSchema,
    },
    restoreVersion: {
      summary: "Prepare restoration of one exact Folder version.",
      request: RestoreFolderVersionRequestSchema,
      response: RestoreFolderVersionResponseSchema,
    },

    serveFetch: {
      summary:
        "Serve one core-authorized fetch-only custody protocol operation.",
      request: ServeFolderFetchRequestSchema,
      response: ServeFolderFetchResponseSchema,
    },
    configureClone: {
      summary:
        "Configure one consented fetch-only remote in a clone selected by an opaque computer-local path handle.",
      request: ConfigureFolderCloneAdapterRequestSchema,
      response: ConfigureFolderCloneAdapterResponseSchema,
    },
    fetchClone: {
      summary:
        "Fetch settled versions without changing the clone working copy, checkout, index, or local branches.",
      request: FetchFolderCloneAdapterRequestSchema,
      response: FetchFolderCloneAdapterResponseSchema,
    },
    removeClone: {
      summary:
        "Remove only an exact previously consented remote and leave collisions untouched.",
      request: RemoveFolderCloneAdapterRequestSchema,
      response: RemoveFolderCloneAdapterResponseSchema,
    },

    releaseStaging: {
      summary:
        "Idempotently release provider staging after completion or abort.",
      request: ReleaseFolderProviderStagingRequestSchema,
      response: ReleaseFolderProviderStagingResponseSchema,
    },
    readView: {
      summary:
        "Show the Folder's version on disk now, read where it already is, and name the paths its edit copies share and write.",
      request: ReadFolderViewRequestSchema,
      response: ReadFolderViewResponseSchema,
    },
    editCopy: {
      summary:
        "Make a Task's own edit copy of the version on disk now, in a staging place renamed into its target, and report the version it was taken from and the folders its checkout left out of it.",
      request: MakeFolderEditCopyRequestSchema,
      response: MakeFolderEditCopyResponseSchema,
    },
    resumeEditCopy: {
      summary:
        "Optionally make a Task's edit copy on another computer from the version it is based on and the version that sealed it, with the same base and the same changes, the Task's own commits as commits and the rest as uncommitted; a provider without it answers unsupported, and the Task goes there without its copy.",
      request: ResumeFolderEditCopyRequestSchema,
      response: ResumeFolderEditCopyResponseSchema,
    },
    widenEditCopy: {
      summary:
        "Optionally bring folders a Task's checkout left out into its edit copy from the copy's own base, the baseVersion its provider answered for it.",
      request: WidenFolderEditCopyRequestSchema,
      response: WidenFolderEditCopyResponseSchema,
    },
    releaseEditCopy: {
      summary:
        "Optionally remove what records an edit copy the Task no longer holds, such as a worktree registration or a kept base, before Outer removes its files.",
      request: ReleaseFolderEditCopyRequestSchema,
      response: ReleaseFolderEditCopyResponseSchema,
    },
    rebaseEditCopy: {
      summary:
        "Optionally make a newer version the base of a Task's edit copy whose files Outer brought up to it, leaving the files as they are, or with probe answer whether it could, changing nothing; a provider without it keeps the copy's base, so a later merge compares with the version the copy was made from.",
      request: RebaseFolderEditCopyRequestSchema,
      response: RebaseFolderEditCopyResponseSchema,
    },
    pullLineChanges: {
      summary:
        "Optionally lay out what a named line in the owner's folder, such as a Git branch or a Jujutsu bookmark, changed since it forked from a Task's edit copy's base, each changed path as it is at the fork and at the line's tip, so Outer brings those changes into the copy and keeps the copy's own changes and its base; a provider without it answers unsupported.",
      request: PullFolderLineChangesRequestSchema,
      response: PullFolderLineChangesResponseSchema,
    },
    readLineVersion: {
      summary:
        "Optionally bring the latest commit of a named line in the owner's folder, such as a Git branch or a Jujutsu bookmark, into custody and answer it as a version, changing nothing in the folder.",
      request: ReadFolderLineVersionRequestSchema,
      response: ReadFolderLineVersionResponseSchema,
    },
    deleteLine: {
      summary:
        "Optionally delete a named line from the owner's folder, never one that is checked out there or the folder's own, and one that holds work the folder's own line does not only at the revision its person confirmed.",
      request: DeleteFolderLineRequestSchema,
      response: DeleteFolderLineResponseSchema,
    },
    fetchIntoCopy: {
      summary:
        "Optionally bring a version's commit, or the commit of a named line in the owner's folder, into a Task's edit copy under a name its own tools use, changing no file, and list the paths it changed since it forked from the copy's base; a provider without it answers unsupported.",
      request: FetchIntoFolderEditCopyRequestSchema,
      response: FetchIntoFolderEditCopyResponseSchema,
    },
    releaseReadViews: {
      summary:
        "Optionally remove the versions shown on disk for read views that no Task on this computer holds, keeping the newest; Outer names every read view it still holds.",
      request: ReleaseFolderReadViewsRequestSchema,
      response: ReleaseFolderReadViewsResponseSchema,
    },
    readEditCopyNotes: {
      summary:
        "Optionally say what the Task should know about its edit copy before it merges, such as new files the kind leaves out of the seal; a provider without it says nothing.",
      request: ReadFolderEditCopyNotesRequestSchema,
      response: ReadFolderEditCopyNotesResponseSchema,
    },
    seal: {
      summary:
        "Seal a Task's edit copy as it is now into an immutable version and report whether it differs from the version it was copied from.",
      request: SealFolderEditCopyRequestSchema,
      response: SealFolderEditCopyResponseSchema,
    },
    commitFiles: {
      summary:
        "Optionally make an immutable version from a base version and a set of files, with no working copy, as a seal of an edit copy holding those files would be.",
      request: CommitFolderFilesRequestSchema,
      response: SealFolderEditCopyResponseSchema,
    },
    checkMergeOptions: {
      summary:
        "Optionally say whether a merge of this kind takes the options it was called with, so options go only to the Folders whose kind takes them.",
      request: CheckFolderMergeOptionsRequestSchema,
      response: CheckFolderMergeOptionsResponseSchema,
    },
    layOutCopyChanges: {
      summary:
        "Optionally lay out what an edit copy changed since its base, as it was and as it is, so Outer can merge or take back some of it.",
      request: LayOutFolderCopyChangesRequestSchema,
      response: LayOutFolderCopyChangesResponseSchema,
    },
    resetEditCopy: {
      summary:
        "Optionally put an edit copy's own repository back on its base once its files are back there.",
      request: ResetFolderEditCopyRequestSchema,
      response: ResetFolderEditCopyResponseSchema,
    },
    inspectFolder: {
      summary:
        "Optionally recognize an owner's folder on this computer as this kind and return the descriptor that registers it.",
      request: InspectFolderRequestSchema,
      response: InspectFolderResponseSchema,
    },
    captureFolder: {
      summary:
        "Optionally record the owner's folder as a new version after the given head without changing the folder: the folder's changes since the version it last matched, merged onto the head, keeping the folder's content on paths both changed and naming them.",
      request: CaptureFolderRequestSchema,
      response: CaptureFolderResponseSchema,
    },
    publishFolder: {
      summary:
        "Optionally write a merged version into the owner's folder, keeping unrelated edits and reporting a conflict when the folder moved in a way that touches the change; idempotent, so a rerun completes an interrupted write.",
      request: PublishFolderRequestSchema,
      response: PublishFolderResponseSchema,
    },
    mergeOnto: {
      summary:
        "Optionally put a Task's change onto a named line in the owner's folder, such as a Git branch or a Jujutsu bookmark, when the merge options name one, without moving the folder's own line; answer not_onto when they name none, so the change merges into the folder as usual, moved when the line moved while the merge was prepared, so it is merged again, and gone when only an existing line was asked for and it is not there.",
      request: MergeFolderOntoRequestSchema,
      response: MergeFolderOntoResponseSchema,
    },
    readChangeSet: {
      summary:
        "Optionally read what changed between two versions, for a kind whose seal and integration answer no change set so the merge lands first.",
      request: ReadFolderChangeSetRequestSchema,
      response: ReadFolderChangeSetResponseSchema,
    },
    listChangedPaths: {
      summary:
        "Optionally list the paths that differ between two versions, names only, with no limit on how many and without reading their content.",
      request: ListFolderChangedPathsRequestSchema,
      response: ListFolderChangedPathsResponseSchema,
    },
    readFolderEdits: {
      summary:
        "Optionally name the files that moving the owner's folder between two versions changes and that hold an edit its person has not committed; it changes nothing in the folder.",
      request: ReadFolderEditsRequestSchema,
      response: ReadFolderEditsResponseSchema,
    },
    exportVersion: {
      summary:
        "Optionally write one version's objects that a computer holding the given version lacks into a bundle file, so another of the person's computers can rebuild custody from it.",
      request: ExportFolderVersionRequestSchema,
      response: ExportFolderVersionResponseSchema,
    },
    importVersion: {
      summary:
        "Optionally report whether custody on this computer holds a version, and with a bundle add its objects to custody, creating custody when this computer has none.",
      request: ImportFolderVersionRequestSchema,
      response: ImportFolderVersionResponseSchema,
    },
  },
  runtimeService: RuntimeFolderKindProviderService,
  authority: [
    {
      kind: "fs",
      access: "read_write",
      path: { kind: "parameter", parameter: "folderProviderMountGrants" },
    },
    {
      kind: "provider_right",
      protocol: FOLDER_KIND_PROVIDER_PROTOCOL_ID,
    },
  ],
})
