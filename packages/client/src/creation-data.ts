import { rememberStreamedBlob } from "#internal/attachment-blobs"
import { installedDesktopShellBridge } from "#internal/desktop-shell-bridge"
import { OuterClientSpaceNavigation } from "#internal/space-navigation"
import {
  type OuterClientSessionCatalogStore,
  sessionSpaceCatalog,
} from "#internal/session-catalog"
import {
  FoldersChangedFactSchema,
  foldersChanged,
  foldersChangedFacts,
} from "#internal/folder-facts"
import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import { FolderKindRegistrationFieldSchema } from "@outer/gate/contracts/folder-kind-provider"
import {
  FOLDER_UPLOAD_SCHEMA_VERSION,
  type FolderUploadAnswer,
  FolderUploadAnswerSchema,
  FolderUploadStepSchema,
  folderMentionHandle,
} from "@outer/gate/contracts/folder-upload"
import {
  folderNameKey,
  renameAccountFolder,
  AccountFolderDefinitionSchema,
  AccountFoldersSchema,
} from "@outer/gate/contracts/account-folders"
import {
  AccountSettingsViewSchema,
  AccountSettingsChangeResultSchema,
  AccountComputersSchema,
  type AccountSettingsView,
} from "@outer/gate/contracts/account-settings"
import {
  SpaceExecutionSetupResponseSchema,
  SpaceExecutionSetupSchema,
} from "@outer/gate/contracts/space-messages"
import {
  SpaceExecutionDefaultsSchema,
  SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-selection"
import {
  SpaceCapabilitiesResultSchema,
  SpaceCreateInputSchema,
} from "@outer/gate/contracts/spaces"
import {
  SpaceResourceViewSchema,
  SpaceResourcePlanSchema,
  SpaceResourceProposalSchema,
} from "@outer/gate/contracts/space-resources"
import {
  VolumeInputSchema,
  VolumeListSchema,
  VolumeResultSchema,
} from "@outer/gate/contracts/volume"
import { ComputerPairingOverviewSchema } from "@outer/gate/contracts/computer-pairing"
import {
  RetentionJobSchema,
  SpaceRetentionPreviewSchema,
  SpaceRetentionStatusSchema,
} from "@outer/gate/contracts/retention"
import {
  FolderAuthoritySchema,
  appendFolderCopy,
  FolderAuthoritySetResultSchema,
  FolderCaptureSourceSchema,
  FolderFilesListResultSchema,
  FolderFilesMutateInputSchema,
  FolderFilesMutateResultSchema,
  FolderLocalMirrorSchema,
  FolderMirrorInspectResultSchema,
  FolderMirrorsListResultSchema,
  SpaceFolderKindListResultSchema,
  SpaceFolderListResultSchema,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import {
  Context,
  Effect,
  Layer,
  Option,
  Queue,
  Result,
  Schema,
  Semaphore,
  Scope,
  type Types,
} from "effect"
import { sendUploadInChunks } from "@outer/sdk/gate/client"
import {
  dataUrlBase64,
  reportFolderUpload,
  folderUploadProgressOf,
  watchFolderUploads,
  whenFolderUploadStopped,
} from "#internal/folder-upload"
import { RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT } from "@outer/gate/contracts/runtime-rpc"
import {
  personRecordsChanged,
  spaceRecordsChanged,
  personComputersChanged,
  watchLiveChanges,
  type SocketReadsSource,
} from "#internal/records-changed"
import * as Hex from "effect/encoding/Hex"

const Text = Schema.Trim.check(Schema.isMinLength(1))
const CreationSpaceSchema = Schema.Struct({
  id: Text,
  slug: Text,
  displayName: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  spaceAvatar: Schema.optional(Schema.NullOr(Schema.String)),
  spaceColor: Schema.optional(Schema.NullOr(Schema.String)),
})
export const CreationCatalogSchema = Schema.Struct({
  spaces: Schema.Array(CreationSpaceSchema),
  computers: Schema.Array(
    Schema.Struct({
      computerId: Text,
      name: Schema.String,
      thisComputer: Schema.Boolean,
    }),
  ),
  folderPicker: Schema.Boolean,
  execution: Schema.optional(SpaceExecutionSetupSchema),
  kinds: Schema.Array(
    Schema.Struct({
      id: Text,
      label: Text,
      description: Schema.String,
      credentialPolicy: Schema.Literals(["required", "optional", "forbidden"]),
      fields: Schema.Array(FolderKindRegistrationFieldSchema),
      supportsFolder: Schema.Boolean,
    }),
  ),
})
export type CreationCatalog = typeof CreationCatalogSchema.Type

const ClientFolderAuthoritySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("lead") }),
  Schema.Struct({ kind: Schema.Literal("computer"), computerId: Text }),
  Schema.Struct({ kind: Schema.Literal("remote") }),
])

export const CreationInputSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("space"),
    displayName: Text,
    description: Schema.String,
    spaceAvatar: Schema.optional(Schema.String),
    spaceColor: Schema.optional(Schema.String),
    executionDefaults: Schema.optional(SpaceExecutionDefaultsSchema),
    agentId: Schema.optional(Text),
    folderIds: Schema.optional(Schema.Array(Text)),
    spacePlugins: Schema.optional(Schema.Array(Text)),
  }),
  Schema.Struct({
    kind: Schema.Literal("folder"),
    spaceIds: Schema.Array(Text),
    source: Schema.optional(FolderCaptureSourceSchema),
    authority: Schema.optional(ClientFolderAuthoritySchema),
    kindId: Text,
    displayName: Text,
    fields: Schema.Record(
      Schema.String,
      Schema.Union([Schema.String, Schema.Boolean]),
    ),
    connectionType: Schema.optional(
      Schema.Literals(["secret_binding", "app_connection", "external_session"]),
    ),
    connectionId: Schema.optional(Schema.String),
  }),
])
export type CreationInput = typeof CreationInputSchema.Type

export const makeFolderMentionHandle = folderMentionHandle
export const AccountFolderPreparationSchema = Schema.Struct({
  state: Schema.Literals(["preparing", "failed"]),
  message: Schema.optional(Schema.String),
})
export type AccountFolderPreparation =
  typeof AccountFolderPreparationSchema.Type

const FolderAccessInputSchema = Schema.Union([
  Schema.Struct({
    phase: Schema.Literal("review"),
    proposal: SpaceResourceProposalSchema,
  }),
  Schema.Struct({
    phase: Schema.Literal("save"),
    plan: SpaceResourcePlanSchema,
  }),
])
const FolderAccessResultSchema = Schema.Union([
  Schema.Struct({
    phase: Schema.Literal("review"),
    plan: SpaceResourcePlanSchema,
  }),
  Schema.Struct({
    phase: Schema.Literal("save"),
    view: SpaceResourceViewSchema,
  }),
])
const FolderAccessLocationSchema = Schema.Struct({
  computerId: Text,
  role: Schema.Literals(["host", "replica", "mount"]),
  displayName: Text,
})

export const AccountFolderEntrySchema = Schema.Struct({
  boundOnly: Schema.optional(Schema.Boolean),
  mentionHandle: Schema.optional(Text),
  mode: Schema.optional(Schema.Literals(["volume", "versioned"])),
  locations: Schema.optional(Schema.Array(FolderAccessLocationSchema)),
  folderId: Text,
  displayName: Text,
  kind: Schema.String,
  kindId: Schema.optional(Schema.String),
  family: Schema.String,
  owned: Schema.Boolean,
  generation: Schema.Int,
  spaceIds: Schema.Array(Text),
  authority: Schema.optional(ClientFolderAuthoritySchema),
  source: Schema.optional(FolderCaptureSourceSchema),
  syncedComputerCount: Schema.optional(Schema.Int),
  preparation: Schema.optional(AccountFolderPreparationSchema),
  localFolder: Schema.optional(Schema.NonEmptyString),
  folder: Schema.optional(Schema.Boolean),
  addedAt: Schema.optional(Schema.NonEmptyString),
})
export type AccountFolderEntry = typeof AccountFolderEntrySchema.Type

export const AccountFolderListSchema = Schema.Struct({
  folders: Schema.Array(AccountFolderEntrySchema),
  access: Schema.optional(Schema.Array(SpaceResourceViewSchema)),
  spaces: Schema.Array(CreationSpaceSchema),
})
export type AccountFolderList = typeof AccountFolderListSchema.Type

export const FolderAttachInputSchema = Schema.Struct({
  folderId: Text,
  attach: Schema.Array(Text),
  detach: Schema.Array(Text),
})
export type FolderAttachInput = typeof FolderAttachInputSchema.Type

export const FolderRemoveInputSchema = Schema.Struct({
  folderId: Text,
  generation: Schema.Int,
})
export type FolderRemoveInput = typeof FolderRemoveInputSchema.Type

export const FolderRenameInputSchema = Schema.Struct({
  folderId: Text,
  displayName: Text,
})
export type FolderRenameInput = typeof FolderRenameInputSchema.Type

export const FolderMirrorsQuerySchema = Schema.Struct({
  folderId: Text,
  refreshKey: Schema.optional(Schema.Int),
})
export type FolderMirrorsQuery = typeof FolderMirrorsQuerySchema.Type

export const FolderMirrorInspectRequestSchema = Schema.Struct({
  folderId: Text,
  computerId: Schema.optional(Text),
  localPath: Text,
})
export type FolderMirrorInspectRequest =
  typeof FolderMirrorInspectRequestSchema.Type

export const FolderMirrorBindRequestSchema = Schema.Struct({
  folderId: Text,
  computerId: Schema.optional(Text),
  localPath: Text,
  vcsDivergencePolicy: Schema.optional(
    Schema.Literals(["smart_rebase", "merge_commit", "ask"]),
  ),
  allowNonEmptyPlain: Schema.optional(Schema.Boolean),
})
export type FolderMirrorBindRequest = typeof FolderMirrorBindRequestSchema.Type

export const FolderMirrorUnbindRequestSchema = Schema.Struct({
  folderId: Text,
  computerId: Schema.optional(Text),
})
export type FolderMirrorUnbindRequest =
  typeof FolderMirrorUnbindRequestSchema.Type

export const FolderMirrorUpdateRequestSchema = Schema.Struct({
  folderId: Text,
  computerId: Schema.optional(Text),
  syncPolicy: Schema.optional(Schema.Literals(["auto", "paused"])),
  vcsDivergencePolicy: Schema.optional(
    Schema.Literals(["smart_rebase", "merge_commit", "ask"]),
  ),
})
export type FolderMirrorUpdateRequest =
  typeof FolderMirrorUpdateRequestSchema.Type

export const FolderMirrorSyncRequestSchema = Schema.Struct({
  folderId: Text,
  computerId: Schema.optional(Text),
  confirmMassDelete: Schema.optional(Schema.Boolean),
})
export type FolderMirrorSyncRequest = typeof FolderMirrorSyncRequestSchema.Type

export const FolderAuthoritySetRequestSchema = Schema.Struct({
  folderId: Text,
  authority: ClientFolderAuthoritySchema,
  localPath: Schema.optional(Text),
})
export type FolderAuthoritySetRequest =
  typeof FolderAuthoritySetRequestSchema.Type

const folderCopyFields = {
  reviewVersion: Schema.optional(Text),
  pendingFrom: Schema.optional(Text),
  pendingVersion: Schema.optional(Text),
}

export const FolderFilesListQuerySchema = Schema.Struct({
  ...folderCopyFields,
  folderId: Text,
  path: Schema.String,
  query: Schema.optional(Schema.String),
  refreshKey: Schema.optional(Schema.Int),
})
export type FolderFilesListQuery = typeof FolderFilesListQuerySchema.Type

export const FolderFileReadRequestSchema = Schema.Struct({
  ...folderCopyFields,
  folderId: Text,
  path: Text,
})
export type FolderFileReadRequest = typeof FolderFileReadRequestSchema.Type

export const FolderFileReadResultSchema = Schema.Struct({
  src: Schema.NonEmptyString,
  mediaType: Schema.String,
})
export type FolderFileReadResult = typeof FolderFileReadResultSchema.Type

export const FolderFilesMutateRequestSchema = Schema.Struct({
  folderId: Text,
  mutation: FolderFilesMutateInputSchema,
})
export type FolderFilesMutateRequest =
  typeof FolderFilesMutateRequestSchema.Type

export const SpaceDeleteInputSchema = Schema.Struct({ slug: Text })
export type SpaceDeleteInput = typeof SpaceDeleteInputSchema.Type

const SpaceFolderInputSchema = Schema.Struct({ slug: Text })

const VolumeRequestSchema = Schema.Struct({
  folderId: Text,
  input: VolumeInputSchema,
})

export const CreationCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("catalog") }),
  Schema.Struct({ kind: Schema.Literal("choose-folder") }),
  Schema.Struct({
    kind: Schema.Literal("account-folders"),
    details: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-access"),
    input: FolderAccessInputSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("volume"),
    ...VolumeRequestSchema.fields,
  }),
  Schema.Struct({ kind: Schema.Literal("spaces") }),
  Schema.Struct({
    kind: Schema.Literal("attach-folder"),
    ...FolderAttachInputSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("remove-folder"),
    ...FolderRemoveInputSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("rename-folder"),
    ...FolderRenameInputSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("list-folder-mirrors"),
    folderId: Text,
  }),
  Schema.Struct({
    kind: Schema.Literal("inspect-folder-mirror"),
    ...FolderMirrorInspectRequestSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("bind-folder-mirror"),
    ...FolderMirrorBindRequestSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("unbind-folder-mirror"),
    ...FolderMirrorUnbindRequestSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("update-folder-mirror"),
    ...FolderMirrorUpdateRequestSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("sync-folder-mirror"),
    ...FolderMirrorSyncRequestSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("set-folder-authority"),
    ...FolderAuthoritySetRequestSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("list-folder-files"),
    ...folderCopyFields,
    folderId: Text,
    path: Schema.String,
    query: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("read-folder-file"),
    ...FolderFileReadRequestSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("mutate-folder-files"),
    ...FolderFilesMutateRequestSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("delete-space"),
    ...SpaceDeleteInputSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("space-folder"),
    ...SpaceFolderInputSchema.fields,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-upload-step"),
    uploadId: Text,
    computer: Text,
    step: FolderUploadStepSchema,
  }),
  CreationInputSchema,
])
export type CreationCommand = typeof CreationCommandSchema.Type

export const CreationFailureSchema = Schema.TaggedStruct("CreationFailure", {
  message: Schema.String,
})
export type CreationFailure = typeof CreationFailureSchema.Type
export const creationFailure = (
  message = "Unable to connect. Please try again.",
): CreationFailure => ({ _tag: "CreationFailure", message })

export const CreationSuccessSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("space"), space: CreationSpaceSchema }),
  Schema.Struct({
    kind: Schema.Literal("folder"),
    folderId: Text,
    displayName: Text,
  }),
])
export type CreationSuccess = typeof CreationSuccessSchema.Type
export const PickedCreationFolderSchema = Schema.Struct({
  kind: Schema.Literal("picked_folder"),
  path: Schema.NullOr(Text),
})

export const CreationResultSchema = Schema.Union([
  PickedCreationFolderSchema,
  Schema.Struct({
    kind: Schema.Literal("catalog"),
    catalog: CreationCatalogSchema,
  }),
  CreationSuccessSchema,
  Schema.Struct({
    kind: Schema.Literal("account-folders"),
    list: AccountFolderListSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-access"),
    result: FolderAccessResultSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("volume"),
    result: VolumeResultSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("spaces"),
    spaces: Schema.Array(CreationSpaceSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-changed"),
    folderId: Text,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-mirrors"),
    result: FolderMirrorsListResultSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-mirror-inspect"),
    result: FolderMirrorInspectResultSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-mirror"),
    mirror: FolderLocalMirrorSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-mirror-unbound"),
    unbound: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-authority-set"),
    result: FolderAuthoritySetResultSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-files-list"),
    result: FolderFilesListResultSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-file-read"),
    result: FolderFileReadResultSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-files-mutated"),
    result: FolderFilesMutateResultSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("space-deleted"),
    slug: Text,
  }),
  Schema.Struct({
    kind: Schema.Literal("space-folder"),
    path: Schema.NullOr(Text),
  }),
  Schema.Struct({
    kind: Schema.Literal("folder-upload"),
    answer: FolderUploadAnswerSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: CreationFailureSchema,
  }),
])
export type CreationResult = typeof CreationResultSchema.Type
export const FolderChangedSchema = Schema.Struct({
  kind: Schema.Literal("folder-changed"),
  folderId: Text,
})
export const SpaceDeletedSchema = Schema.Struct({
  kind: Schema.Literal("space-deleted"),
  slug: Text,
})

export class OuterClientCreation extends Context.Service<
  OuterClientCreation,
  {
    readonly observe: (
      publish: ResourceObserverPublisher<typeof CreationCatalogSchema.Encoded>,
    ) => Effect.Effect<void, CreationFailure, Scope.Scope>
    readonly chooseFolder: () => Effect.Effect<
      typeof PickedCreationFolderSchema.Type,
      CreationFailure
    >
    readonly create: (
      input: CreationInput,
    ) => Effect.Effect<CreationSuccess, CreationFailure>
    readonly folderAccess?: (
      input: typeof FolderAccessInputSchema.Type,
    ) => Effect.Effect<typeof FolderAccessResultSchema.Type, CreationFailure>
    readonly volume?: (
      input: typeof VolumeRequestSchema.Type,
    ) => Effect.Effect<typeof VolumeResultSchema.Type, CreationFailure>
    readonly accountFolders: (
      details?: boolean,
    ) => Effect.Effect<AccountFolderList, CreationFailure>
    readonly preparationChanges?: Effect.Effect<
      Effect.Effect<void>,
      never,
      Scope.Scope
    >
    readonly spaces: () => Effect.Effect<
      AccountFolderList["spaces"],
      CreationFailure
    >
    readonly attachFolder: (
      input: FolderAttachInput,
    ) => Effect.Effect<typeof FolderChangedSchema.Type, CreationFailure>
    readonly removeFolder: (
      input: FolderRemoveInput,
    ) => Effect.Effect<typeof FolderChangedSchema.Type, CreationFailure>
    readonly renameFolder: (
      input: FolderRenameInput,
    ) => Effect.Effect<typeof FolderChangedSchema.Type, CreationFailure>
    readonly listFolderMirrors: (input: {
      readonly folderId: string
    }) => Effect.Effect<
      typeof FolderMirrorsListResultSchema.Type,
      CreationFailure
    >
    readonly inspectFolderMirror: (
      input: FolderMirrorInspectRequest,
    ) => Effect.Effect<
      typeof FolderMirrorInspectResultSchema.Type,
      CreationFailure
    >
    readonly bindFolderMirror: (
      input: FolderMirrorBindRequest,
    ) => Effect.Effect<typeof FolderLocalMirrorSchema.Type, CreationFailure>
    readonly unbindFolderMirror: (
      input: FolderMirrorUnbindRequest,
    ) => Effect.Effect<boolean, CreationFailure>
    readonly updateFolderMirror: (
      input: FolderMirrorUpdateRequest,
    ) => Effect.Effect<typeof FolderLocalMirrorSchema.Type, CreationFailure>
    readonly syncFolderMirror: (
      input: FolderMirrorSyncRequest,
    ) => Effect.Effect<typeof FolderLocalMirrorSchema.Type, CreationFailure>
    readonly setFolderAuthority: (
      input: FolderAuthoritySetRequest,
    ) => Effect.Effect<
      typeof FolderAuthoritySetResultSchema.Type,
      CreationFailure
    >
    readonly listFolderFiles: (
      input: Omit<FolderFilesListQuery, "refreshKey">,
    ) => Effect.Effect<typeof FolderFilesListResultSchema.Type, CreationFailure>
    readonly readFolderFile: (
      input: FolderFileReadRequest,
    ) => Effect.Effect<FolderFileReadResult, CreationFailure>
    readonly mutateFolderFiles: (
      input: FolderFilesMutateRequest,
    ) => Effect.Effect<
      typeof FolderFilesMutateResultSchema.Type,
      CreationFailure
    >
    readonly deleteSpace: (
      input: SpaceDeleteInput,
    ) => Effect.Effect<typeof SpaceDeletedSchema.Type, CreationFailure>
    readonly spaceFolder: (
      input: typeof SpaceFolderInputSchema.Type,
    ) => Effect.Effect<string | null, CreationFailure>
    readonly uploadStep: (input: {
      readonly uploadId: string
      readonly computer: string
      readonly step: typeof FolderUploadStepSchema.Type
    }) => Effect.Effect<FolderUploadAnswer>
  }
>()("@outer/client/OuterClientCreation") {}

const CreationCatalogInputSchema = Schema.Struct({ refreshKey: Schema.String })

export const CreationCatalogResource = Resource.define({
  id: "outer.creation.catalog",
  input: CreationCatalogInputSchema,
  value: CreationCatalogSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation] as const,
  key: {
    codec: Schema.String,
    select: (input) => `creation:${input.refreshKey}`,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: ({
    publish,
  }: {
    readonly input: typeof CreationCatalogInputSchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof CreationCatalogSchema.Encoded
    >
  }): Effect.Effect<void, CreationFailure, OuterClientCreation | Scope.Scope> =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.observe(publish),
    ),
})

export const CreateAction = Action.define({
  id: "workspace.create",
  input: CreationInputSchema,
  success: CreationSuccessSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation, OuterClientSpaceNavigation],
  concurrency: { policy: "serialize" },
  outcomeFacts: {
    codec: FoldersChangedFactSchema,
    map: (result) => (result.kind === "folder" ? foldersChanged : []),
  },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const result = yield* (yield* OuterClientCreation).create(input)
      if (result.kind === "space")
        yield* (yield* OuterClientSpaceNavigation).openSpace(result.space.slug)
      return result
    }),
})

export const ChooseCreationFolderAction = Action.define({
  id: "workspace.choose-folder",
  input: Schema.Struct({}),
  success: PickedCreationFolderSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: () =>
    Effect.flatMap(OuterClientCreation, (creation) => creation.chooseFolder()),
})

const UploadFolderInputSchema = Schema.Struct({
  uploadId: Text,
  computer: Text,
  displayName: Text,
  spaceIds: Schema.Array(Text),
  pack: Schema.instanceOf(Blob),
})
export type UploadFolderInput = typeof UploadFolderInputSchema.Type

export const UploadFolderSuccessSchema = Schema.Struct({
  folderId: Text,
  displayName: Text,
  preparing: Schema.Boolean,
})
export type UploadFolderSuccess = typeof UploadFolderSuccessSchema.Type

const RECONNECT_TRIES = 24
const RECONNECT_SPACING = "5 seconds"

type UploadRefusal = Extract<FolderUploadAnswer, { kind: "refused" }>

const reconnectable = (refusal: UploadRefusal) =>
  refusal.code === "unreachable" ||
  refusal.code === "chunk_conflict" ||
  refusal.code === "storage_failure"

export const uploadFolder = (input: UploadFolderInput) =>
  Effect.gen(function* () {
    const creation = yield* OuterClientCreation
    const sizeBytes = input.pack.size
    const step = (next: typeof FolderUploadStepSchema.Type) =>
      creation.uploadStep({
        uploadId: input.uploadId,
        computer: input.computer,
        step: next,
      })
    const outOfTurn: UploadRefusal = {
      kind: "refused",
      code: "unreachable",
      message: "The computer answered a step of the upload out of turn.",
    }
    const status = (answer: FolderUploadAnswer) =>
      answer.kind === "status"
        ? Effect.succeed(answer.status)
        : Effect.fail(answer.kind === "refused" ? answer : outOfTurn)
    const subtle = globalThis.crypto?.subtle
    let lastSent = 0
    const report = (sentBytes: number, reconnecting: boolean) => {
      lastSent = sentBytes
      reportFolderUpload(input.uploadId, {
        phase: "sending",
        sentBytes,
        sizeBytes,
        reconnecting,
      })
    }
    const send = sendUploadInChunks({
      transport: {
        start: step({ step: "start", sizeBytes }).pipe(Effect.flatMap(status)),
        status: step({ step: "status" }).pipe(Effect.flatMap(status)),
        append: (chunk) =>
          step({ step: "append", chunk }).pipe(Effect.flatMap(status)),
        complete: (completion) =>
          step({
            step: "complete",
            ...(completion.expectedContentSha256 === undefined
              ? {}
              : { expectedContentSha256: completion.expectedContentSha256 }),
          }).pipe(Effect.flatMap(status)),
        retryable: reconnectable,
      },
      source: {
        sizeBytes,
        read: (offset, length) =>
          Effect.tryPromise({
            try: () =>
              input.pack
                .slice(offset, offset + length)
                .arrayBuffer()
                .then((bytes) => new Uint8Array(bytes)),
            catch: (): UploadRefusal => ({
              kind: "refused",
              code: "content_changed",
              message:
                "A file changed or went away while it was being sent. Choose the files again.",
            }),
          }),
      },
      encodeChunk: dataUrlBase64,
      ...(subtle === undefined
        ? {}
        : {
            chunkDigest: (bytes: Uint8Array) =>
              Effect.tryPromise(() =>
                subtle.digest("SHA-256", new Uint8Array(bytes)),
              ).pipe(
                Effect.map(
                  (digest) => `sha256:${Hex.encode(new Uint8Array(digest))}`,
                ),
                Effect.orElseSucceed(() => null),
              ),
          }),
      onProgress: (sentBytes) => report(sentBytes, false),
    })
    const patient = Effect.gen(function* () {
      for (let tries = 0; ; tries += 1) {
        const sent = yield* Effect.result(send)
        if (Result.isSuccess(sent)) return sent.success
        const failure = sent.failure
        if (!("kind" in failure))
          return yield* Effect.fail(creationFailure(failure.message))
        if (!reconnectable(failure) || tries >= RECONNECT_TRIES)
          return yield* Effect.fail(
            creationFailure(
              reconnectable(failure)
                ? `${failure.message} Try again to pick up where it stopped.`
                : failure.message,
            ),
          )
        report(
          (yield* Effect.option(
            step({ step: "status" }).pipe(Effect.flatMap(status)),
          )).pipe(
            Option.map((current) => current.receivedBytes),
            Option.getOrElse(() => lastSent),
          ),
          true,
        )
        yield* Effect.sleep(RECONNECT_SPACING)
      }
    })
    const stopped = Effect.callback<void>((resume) =>
      Effect.sync(
        whenFolderUploadStopped(input.uploadId, () => resume(Effect.void)),
      ),
    )
    report(0, false)
    const reference = yield* Effect.raceFirst(
      patient.pipe(Effect.map(Option.some)),
      stopped.pipe(Effect.as(Option.none())),
    )
    if (Option.isNone(reference)) {
      yield* step({ step: "cancel" })
      return yield* Effect.fail(
        creationFailure("You stopped sending the files. Nothing was kept."),
      )
    }
    reportFolderUpload(input.uploadId, {
      phase: "creating",
      sentBytes: sizeBytes,
      sizeBytes,
      reconnecting: false,
    })
    const created = yield* step({
      step: "create",
      contentSha256: reference.value.contentSha256,
      displayName: input.displayName,
      attachTo: yield* Schema.decodeUnknownEffect(
        Schema.Array(SpaceFolderSpaceIdSchema),
      )(input.spaceIds).pipe(
        Effect.mapError(() =>
          creationFailure("One of the chosen Spaces could not be used."),
        ),
      ),
    })
    if (created.kind === "created")
      return {
        folderId: created.folderId,
        displayName: created.displayName,
        preparing: created.preparing,
      } satisfies UploadFolderSuccess
    return yield* Effect.fail(
      creationFailure(
        created.kind === "refused"
          ? created.message
          : "The files arrived, but the folder was not created.",
      ),
    )
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => reportFolderUpload(input.uploadId, undefined)),
    ),
  )

const FolderUploadProgressInputSchema = Schema.Struct({
  uploadId: Schema.String,
})

const FolderUploadProgressSchema = Schema.NullOr(
  Schema.Struct({
    phase: Schema.Literals(["sending", "creating"]),
    sentBytes: Schema.Number,
    sizeBytes: Schema.Number,
    reconnecting: Schema.Boolean,
  }),
)

export const FolderUploadProgressResource = Resource.define({
  id: "outer.folder-upload.progress",
  input: FolderUploadProgressInputSchema,
  value: FolderUploadProgressSchema,
  failure: CreationFailureSchema,
  requires: [] as const,
  key: {
    codec: Schema.String,
    select: (input: typeof FolderUploadProgressInputSchema.Type) =>
      input.uploadId,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof FolderUploadProgressInputSchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof FolderUploadProgressSchema.Encoded
    >
  }): Effect.Effect<void, CreationFailure, Scope.Scope> =>
    Effect.gen(function* () {
      const changes = yield* Queue.sliding<void>(1)
      const release = watchFolderUploads(() =>
        Queue.offerUnsafe(changes, undefined),
      )
      yield* Effect.addFinalizer(() => Effect.sync(release))
      yield* input.publish.initial(folderUploadProgressOf(input.key) ?? null)
      yield* input.publish.drain
      return yield* Queue.take(changes).pipe(
        Effect.andThen(
          Effect.suspend(() =>
            input.publish.live(folderUploadProgressOf(input.key) ?? null),
          ),
        ),
        Effect.forever,
      )
    }),
})

export const UploadFolderAction = Action.define({
  id: "workspace.upload-folder",
  input: UploadFolderInputSchema,
  success: UploadFolderSuccessSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "parallel" },
  outcomeFacts: {
    codec: FoldersChangedFactSchema,
    map: () => foldersChanged,
  },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) => uploadFolder(input),
})

const RevealPathInputSchema = Schema.Struct({
  path: Schema.NonEmptyString,
})

export const RevealPathAction = Action.define({
  id: "workspace.reveal-path",
  input: RevealPathInputSchema,
  success: Schema.Void,
  failure: CreationFailureSchema,
  requires: [],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.suspend(() => {
      const reveal = installedDesktopShellBridge()?.pathReveal?.reveal
      const failed = creationFailure("That could not be shown.")
      return reveal === undefined
        ? Effect.fail(failed)
        : Effect.tryPromise({
            try: () => reveal(input.path),
            catch: () => failed,
          }).pipe(
            Effect.flatMap((result) =>
              result.kind === "failed"
                ? Effect.fail(creationFailure(result.message))
                : Effect.void,
            ),
          )
    }),
})

const LocalPathInputSchema = Schema.Struct({ path: Schema.NonEmptyString })

export const LocalPathResource = Resource.define({
  id: "outer.local-path",
  input: LocalPathInputSchema,
  value: Schema.Boolean,
  failure: CreationFailureSchema,
  requires: [],
  key: {
    codec: Schema.String,
    select: (input: typeof LocalPathInputSchema.Type) => input.path,
  },
  mode: "request",
  refreshOn: "none",
  acquire: ({
    input,
  }: {
    readonly input: typeof LocalPathInputSchema.Type
    readonly key: string
  }): Effect.Effect<boolean, CreationFailure, Scope.Scope> =>
    Effect.gen(function* () {
      yield* Scope.Scope
      const exists = installedDesktopShellBridge()?.pathReveal?.exists
      return exists === undefined
        ? false
        : yield* Effect.tryPromise({
            try: () => exists(input.path),
            catch: () => creationFailure("The file could not be checked."),
          })
    }),
})

export const SpaceFolderResource = Resource.define({
  id: "outer.space-folder",
  input: SpaceFolderInputSchema,
  value: Schema.NullOr(Text),
  failure: CreationFailureSchema,
  requires: [OuterClientCreation] as const,
  key: {
    codec: Schema.String,
    select: (input: typeof SpaceFolderInputSchema.Type) => input.slug,
  },
  mode: "request",
  refreshOn: "none",
  acquire: ({
    input,
  }: {
    readonly input: typeof SpaceFolderInputSchema.Type
    readonly key: string
  }): Effect.Effect<
    string | null,
    CreationFailure,
    OuterClientCreation | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* Scope.Scope
      const creation = yield* OuterClientCreation
      return yield* creation.spaceFolder(input)
    }),
})

const AccountFoldersInputSchema = Schema.Struct({
  details: Schema.optionalKey(Schema.Boolean),
  hidden: Schema.optionalKey(Schema.Boolean),
  version: Schema.Literal(1),
})

const AccountFolderKeySchema = Schema.Literals([
  "account-folders",
  "account-folder-details",
  "account-folders-hidden",
])

const encodeAccountFolders = Schema.encodeSync(AccountFolderListSchema)
const sameAccountFolders = Schema.toEquivalence(AccountFolderListSchema)

export const AccountFoldersResource = Resource.define({
  id: "outer.account.folders",
  input: AccountFoldersInputSchema,
  value: AccountFolderListSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation] as const,
  key: {
    codec: AccountFolderKeySchema,
    select: (
      input: typeof AccountFoldersInputSchema.Type,
    ): typeof AccountFolderKeySchema.Type =>
      input.hidden
        ? "account-folders-hidden"
        : input.details
          ? "account-folder-details"
          : "account-folders",
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof AccountFoldersInputSchema.Type
    readonly key: typeof AccountFolderKeySchema.Type
    readonly publish: ResourceObserverPublisher<
      typeof AccountFolderListSchema.Encoded
    >
  }): Effect.Effect<void, CreationFailure, OuterClientCreation | Scope.Scope> =>
    Effect.gen(function* () {
      if (input.input.hidden) {
        yield* input.publish.initial({ folders: [], spaces: [] })
        yield* input.publish.drain
        return yield* Effect.never
      }
      const creation = yield* OuterClientCreation
      const changed =
        creation.preparationChanges === undefined
          ? undefined
          : yield* creation.preparationChanges
      let shown = yield* creation.accountFolders(input.input.details)
      yield* input.publish.initial(encodeAccountFolders(shown))
      yield* input.publish.drain
      if (changed === undefined) return yield* Effect.never
      return yield* Effect.forever(
        Effect.gen(function* () {
          yield* changed
          const next = yield* creation
            .accountFolders(input.input.details)
            .pipe(Effect.option)
          if (Option.isNone(next) || sameAccountFolders(shown, next.value))
            return
          shown = next.value
          yield* input.publish.live(encodeAccountFolders(shown))
        }),
      )
    }),
})

export const AccountFolderProgressSchema = Schema.Struct({
  state: Schema.Literals(["preparing", "failed", "ready"]),
  message: Schema.optional(Schema.String),
})
export type AccountFolderProgress = typeof AccountFolderProgressSchema.Type

const AccountFolderPreparationInputSchema = Schema.Struct({
  folderId: Text,
})

const PREPARATION_CHECK_INTERVAL_WITHOUT_EVENTS = "3 seconds"

export const AccountFolderPreparationResource = Resource.define({
  id: "outer.account.folder-preparation",
  input: AccountFolderPreparationInputSchema,
  value: AccountFolderProgressSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation] as const,
  key: {
    codec: Schema.String,
    select: (input: typeof AccountFolderPreparationInputSchema.Type) =>
      input.folderId,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof AccountFolderPreparationInputSchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof AccountFolderProgressSchema.Encoded
    >
  }): Effect.Effect<void, CreationFailure, OuterClientCreation | Scope.Scope> =>
    Effect.gen(function* () {
      const creation = yield* OuterClientCreation
      const progressOf = creation
        .accountFolders()
        .pipe(
          Effect.map(
            (list): AccountFolderProgress =>
              list.folders.find((folder) => folder.folderId === input.key)
                ?.preparation ?? { state: "ready" },
          ),
        )
      const changed =
        creation.preparationChanges === undefined
          ? Effect.sleep(PREPARATION_CHECK_INTERVAL_WITHOUT_EVENTS)
          : yield* creation.preparationChanges
      let progress = yield* progressOf
      yield* input.publish.initial(progress)
      yield* input.publish.drain
      while (progress.state === "preparing") {
        yield* changed
        progress = yield* progressOf
        yield* input.publish.live(progress)
      }
      return yield* Effect.never
    }),
})

export const FolderAccessAction = Action.define({
  id: "workspace.folder.access",
  input: FolderAccessInputSchema,
  success: FolderAccessResultSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(
      OuterClientCreation,
      (creation) =>
        creation.folderAccess?.(input) ??
        Effect.fail(
          creationFailure("Folder access is unavailable on this computer."),
        ),
    ),
})

export const FolderAttachAction = Action.define({
  id: "workspace.folder.attach",
  input: FolderAttachInputSchema,
  success: FolderChangedSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  outcomeFacts: foldersChangedFacts,
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.attachFolder(input),
    ),
})

export const FolderRemoveAction = Action.define({
  id: "workspace.folder.remove",
  input: FolderRemoveInputSchema,
  success: FolderChangedSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  outcomeFacts: foldersChangedFacts,
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.removeFolder(input),
    ),
})

export const FolderRenameAction = Action.define({
  id: "workspace.folder.rename",
  input: FolderRenameInputSchema,
  success: FolderChangedSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  outcomeFacts: foldersChangedFacts,
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.renameFolder(input),
    ),
})

export const FolderMirrorsResource = Resource.define({
  id: "outer.account.folder-mirrors",
  input: FolderMirrorsQuerySchema,
  value: FolderMirrorsListResultSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation] as const,
  key: {
    codec: Schema.String,
    select: (input: FolderMirrorsQuery) =>
      `${input.folderId}:${input.refreshKey ?? 0}`,
  },
  mode: "request",
  refreshOn: "none",
  acquire: ({
    input,
  }: {
    readonly input: FolderMirrorsQuery
    readonly key: string
  }): Effect.Effect<
    typeof FolderMirrorsListResultSchema.Type,
    CreationFailure,
    OuterClientCreation | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* Scope.Scope
      const creation = yield* OuterClientCreation
      return yield* creation.listFolderMirrors({ folderId: input.folderId })
    }),
})

export const FolderMirrorInspectAction = Action.define({
  id: "workspace.folder.mirror.inspect",
  input: FolderMirrorInspectRequestSchema,
  success: FolderMirrorInspectResultSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.inspectFolderMirror(input),
    ),
})

export const FolderMirrorBindAction = Action.define({
  id: "workspace.folder.mirror.bind",
  input: FolderMirrorBindRequestSchema,
  success: FolderLocalMirrorSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  outcomeFacts: foldersChangedFacts,
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.bindFolderMirror(input),
    ),
})

export const FolderMirrorUnbindAction = Action.define({
  id: "workspace.folder.mirror.unbind",
  input: FolderMirrorUnbindRequestSchema,
  success: Schema.Boolean,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  outcomeFacts: foldersChangedFacts,
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.unbindFolderMirror(input),
    ),
})

export const FolderMirrorUpdateAction = Action.define({
  id: "workspace.folder.mirror.update",
  input: FolderMirrorUpdateRequestSchema,
  success: FolderLocalMirrorSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  outcomeFacts: foldersChangedFacts,
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.updateFolderMirror(input),
    ),
})

export const FolderMirrorSyncAction = Action.define({
  id: "workspace.folder.mirror.sync",
  input: FolderMirrorSyncRequestSchema,
  success: FolderLocalMirrorSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  outcomeFacts: foldersChangedFacts,
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.syncFolderMirror(input),
    ),
})

export const FolderAuthoritySetAction = Action.define({
  id: "workspace.folder.authority.set",
  input: FolderAuthoritySetRequestSchema,
  success: FolderAuthoritySetResultSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  outcomeFacts: foldersChangedFacts,
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.setFolderAuthority(input),
    ),
})

export const FolderFilesListResource = Resource.define({
  id: "outer.folder.files.list",
  input: FolderFilesListQuerySchema,
  value: FolderFilesListResultSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation] as const,
  key: {
    codec: Schema.String,
    select: (input: FolderFilesListQuery) =>
      JSON.stringify([
        input.folderId,
        input.path,
        input.query,
        input.refreshKey,
        input.reviewVersion,
        input.pendingFrom,
        input.pendingVersion,
      ]),
  },
  mode: "request",
  refreshOn: "none",
  acquire: ({
    input,
  }: {
    readonly input: FolderFilesListQuery
    readonly key: string
  }): Effect.Effect<
    typeof FolderFilesListResultSchema.Type,
    CreationFailure,
    OuterClientCreation | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* Scope.Scope
      const creation = yield* OuterClientCreation
      return yield* creation.listFolderFiles({
        folderId: input.folderId,
        path: input.path,
        query: input.query,
        reviewVersion: input.reviewVersion,
        pendingFrom: input.pendingFrom,
        pendingVersion: input.pendingVersion,
      })
    }),
})

export const FolderFileReadAction = Action.define({
  id: "workspace.folder.files.read",
  input: FolderFileReadRequestSchema,
  success: FolderFileReadResultSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "parallel" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.readFolderFile(input),
    ),
})

export const FolderFilesMutateAction = Action.define({
  id: "workspace.folder.files.mutate",
  input: FolderFilesMutateRequestSchema,
  success: FolderFilesMutateResultSchema,
  failure: CreationFailureSchema,
  requires: [OuterClientCreation],
  concurrency: { policy: "serialize" },
  outcomeFacts: foldersChangedFacts,
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientCreation, (creation) =>
      creation.mutateFolderFiles(input),
    ),
})

export interface CreationLiveSource extends SocketReadsSource {
  readonly subscribe: (
    listener: (event: {
      readonly type: string
      readonly properties?: unknown
    }) => void,
  ) => () => void
  readonly subscribeResumed?: (listener: () => void) => () => void
}

const UserConfigurationUpdatedSchema = Schema.Struct({
  scope: Schema.Literal("user"),
  areas: Schema.Array(Schema.String),
})

const spaceListChanged = (event: {
  readonly type: string
  readonly properties?: unknown
}) =>
  event.type === "runtime.configuration.updated" &&
  Option.exists(
    Schema.decodeUnknownOption(UserConfigurationUpdatedSchema)(
      event.properties,
    ),
    (properties) => properties.areas.includes("spaces"),
  )

export const makeCreationLayer = (
  invoke: (command: CreationCommand) => Promise<CreationResult>,
  live?: CreationLiveSource,
  sessionCatalog?: OuterClientSessionCatalogStore,
) =>
  Layer.effect(
    OuterClientCreation,
    Effect.gen(function* () {
      const semaphore = yield* Semaphore.make(1)
      const subscribers = new Set<
        ResourceObserverPublisher<typeof CreationCatalogSchema.Encoded>
      >()
      let catalog: CreationCatalog | undefined
      const keepCatalog = (next: CreationCatalog) => {
        catalog = next
        if (sessionCatalog !== undefined)
          sessionCatalog.set({
            ...sessionCatalog.get(),
            spaceCatalog: sessionSpaceCatalog(next.spaces),
          })
      }
      const publishCatalog = (next: CreationCatalog) =>
        Effect.gen(function* () {
          keepCatalog(next)
          yield* Effect.forEach(subscribers, (publish) => publish.live(next), {
            discard: true,
          })
        })
      const request = (command: CreationCommand) => {
        const timeout =
          command.kind === "set-folder-authority" ||
          command.kind === "bind-folder-mirror" ||
          command.kind === "sync-folder-mirror" ||
          command.kind === "volume"
            ? ("5 minutes" as const)
            : ("60 seconds" as const)
        return Effect.tryPromise(() => invoke(command)).pipe(
          Effect.timeout(timeout),
          Effect.flatMap(Schema.decodeUnknownEffect(CreationResultSchema)),
          Effect.mapError(() => creationFailure()),
          Effect.flatMap((result) =>
            result.kind === "failed"
              ? Effect.fail(result.failure)
              : Effect.succeed(result),
          ),
        )
      }
      const rereadSpaces = semaphore.withPermit(
        Effect.gen(function* () {
          if (catalog === undefined || subscribers.size === 0) return
          const result = yield* request({ kind: "spaces" })
          if (result.kind === "spaces" && catalog !== undefined)
            yield* publishCatalog({ ...catalog, spaces: result.spaces })
        }),
      )
      if (live !== undefined) {
        const spaceChanges = yield* Queue.dropping<void>(1)
        const release = live.subscribe((event) => {
          if (spaceListChanged(event))
            Queue.offerUnsafe(spaceChanges, undefined)
        })
        yield* Effect.addFinalizer(() => Effect.sync(release))
        yield* Effect.forkScoped(
          Effect.forever(
            Queue.take(spaceChanges).pipe(
              Effect.andThen(rereadSpaces),
              Effect.ignore,
            ),
          ),
        )
      }
      return {
        preparationChanges:
          live === undefined
            ? undefined
            : watchLiveChanges(
                live,
                (event) =>
                  spaceListChanged(event) ||
                  personComputersChanged(event) ||
                  spaceRecordsChanged(
                    event,
                    RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT,
                  ) ||
                  personRecordsChanged(
                    event,
                    RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT,
                  ),
              ),
        chooseFolder: () =>
          request({ kind: "choose-folder" }).pipe(
            Effect.flatMap((result) =>
              result.kind === "picked_folder"
                ? Effect.succeed(result)
                : Effect.fail(
                    creationFailure("The folder could not be selected."),
                  ),
            ),
          ),
        observe: (publish) =>
          Effect.gen(function* () {
            yield* semaphore.withPermit(
              Effect.gen(function* () {
                const result = yield* request({ kind: "catalog" })
                if (result.kind !== "catalog")
                  return yield* Effect.fail(
                    creationFailure(
                      "The creation options could not be loaded.",
                    ),
                  )
                keepCatalog(result.catalog)
                yield* publish.initial(result.catalog)
                yield* publish.drain
                subscribers.add(publish)
                return yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    subscribers.delete(publish)
                  }),
                )
              }),
            )
            yield* Effect.never
          }),
        create: (input) =>
          semaphore.withPermit(
            Effect.gen(function* () {
              const result = yield* request(input)
              if (result.kind !== "space" && result.kind !== "folder")
                return yield* Effect.fail(
                  creationFailure("The creation response was invalid."),
                )
              if (result.kind === "space" && catalog)
                yield* publishCatalog({
                  ...catalog,
                  spaces: [
                    ...catalog.spaces.filter(
                      (space) => space.id !== result.space.id,
                    ),
                    result.space,
                  ],
                })
              return result
            }),
          ),
        folderAccess: (input) =>
          request({ kind: "folder-access", input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-access"
                ? Effect.succeed(result.result)
                : Effect.fail(
                    creationFailure("Folder access could not be updated."),
                  ),
            ),
          ),
        volume: (input) =>
          request({ kind: "volume", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "volume"
                ? Effect.succeed(result.result)
                : Effect.fail(
                    creationFailure("The Volume could not be updated."),
                  ),
            ),
          ),
        accountFolders: (details) =>
          request({
            kind: "account-folders",
            ...(details ? { details: true } : {}),
          }).pipe(
            Effect.flatMap((result) =>
              result.kind === "account-folders"
                ? Effect.succeed(result.list)
                : Effect.fail(
                    creationFailure("Your folders could not be loaded."),
                  ),
            ),
          ),
        spaces: () =>
          request({ kind: "spaces" }).pipe(
            Effect.flatMap((result) =>
              result.kind === "spaces"
                ? Effect.succeed(result.spaces)
                : Effect.fail(
                    creationFailure("Your Spaces could not be loaded."),
                  ),
            ),
          ),
        attachFolder: (input) =>
          request({ kind: "attach-folder", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-changed"
                ? Effect.succeed(result)
                : Effect.fail(
                    creationFailure("The attachments could not be saved."),
                  ),
            ),
          ),
        removeFolder: (input) =>
          request({ kind: "remove-folder", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-changed"
                ? Effect.succeed(result)
                : Effect.fail(
                    creationFailure("The folder could not be removed."),
                  ),
            ),
          ),
        renameFolder: (input) =>
          request({ kind: "rename-folder", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-changed"
                ? Effect.succeed(result)
                : Effect.fail(
                    creationFailure("The folder could not be renamed."),
                  ),
            ),
          ),
        listFolderMirrors: (input) =>
          request({ kind: "list-folder-mirrors", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-mirrors"
                ? Effect.succeed(result.result)
                : Effect.fail(
                    creationFailure("Synced folders could not be loaded."),
                  ),
            ),
          ),
        inspectFolderMirror: (input) =>
          request({ kind: "inspect-folder-mirror", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-mirror-inspect"
                ? Effect.succeed(result.result)
                : Effect.fail(
                    creationFailure("The folder path could not be checked."),
                  ),
            ),
          ),
        bindFolderMirror: (input) =>
          request({ kind: "bind-folder-mirror", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-mirror"
                ? Effect.succeed(result.mirror)
                : Effect.fail(
                    creationFailure("The folder could not be connected."),
                  ),
            ),
          ),
        unbindFolderMirror: (input) =>
          request({ kind: "unbind-folder-mirror", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-mirror-unbound"
                ? Effect.succeed(result.unbound)
                : Effect.fail(creationFailure("Syncing could not be stopped.")),
            ),
          ),
        updateFolderMirror: (input) =>
          request({ kind: "update-folder-mirror", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-mirror"
                ? Effect.succeed(result.mirror)
                : Effect.fail(
                    creationFailure("Sync settings could not be updated."),
                  ),
            ),
          ),
        syncFolderMirror: (input) =>
          request({ kind: "sync-folder-mirror", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-mirror"
                ? Effect.succeed(result.mirror)
                : Effect.fail(creationFailure("Sync could not be started.")),
            ),
          ),
        setFolderAuthority: (input) =>
          request({ kind: "set-folder-authority", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-authority-set"
                ? Effect.succeed(result.result)
                : Effect.fail(
                    creationFailure("Sync mode could not be changed."),
                  ),
            ),
          ),
        listFolderFiles: (input) =>
          request({ kind: "list-folder-files", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-files-list"
                ? Effect.succeed(result.result)
                : Effect.fail(
                    creationFailure("Folder contents could not be loaded."),
                  ),
            ),
          ),
        readFolderFile: (input) =>
          request({ kind: "read-folder-file", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-file-read"
                ? Effect.succeed(result.result)
                : Effect.fail(
                    creationFailure("This file could not be loaded."),
                  ),
            ),
          ),
        mutateFolderFiles: (input) =>
          request({ kind: "mutate-folder-files", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "folder-files-mutated"
                ? Effect.succeed(result.result)
                : Effect.fail(
                    creationFailure("The folder could not be updated."),
                  ),
            ),
          ),
        deleteSpace: (input) =>
          semaphore.withPermit(
            Effect.gen(function* () {
              const result = yield* request({ kind: "delete-space", ...input })
              if (result.kind !== "space-deleted")
                return yield* Effect.fail(
                  creationFailure("The Space could not be deleted."),
                )
              if (catalog)
                yield* publishCatalog({
                  ...catalog,
                  spaces: catalog.spaces.filter(
                    (space) => space.slug !== result.slug,
                  ),
                })
              return result
            }),
          ),
        uploadStep: (input) =>
          Effect.tryPromise(() =>
            invoke({ kind: "folder-upload-step", ...input }),
          ).pipe(
            Effect.timeout(
              input.step.step === "create" ? "31 minutes" : "150 seconds",
            ),
            Effect.flatMap(Schema.decodeUnknownEffect(CreationResultSchema)),
            Effect.map(
              (result): FolderUploadAnswer =>
                result.kind === "folder-upload"
                  ? result.answer
                  : {
                      kind: "refused",
                      code: "unreachable",
                      message:
                        result.kind === "failed"
                          ? result.failure.message
                          : "The upload could not reach the computer serving this page.",
                    },
            ),
            Effect.orElseSucceed(
              (): FolderUploadAnswer => ({
                kind: "refused",
                code: "unreachable",
                message:
                  "The upload could not reach the computer serving this page.",
              }),
            ),
          ),
        spaceFolder: (input) =>
          request({ kind: "space-folder", ...input }).pipe(
            Effect.flatMap((result) =>
              result.kind === "space-folder"
                ? Effect.succeed(result.path)
                : Effect.fail(
                    creationFailure("The Space folder could not be found."),
                  ),
            ),
          ),
      }
    }),
  )

export type CreationGatewayRequest = (input: {
  readonly method: "GET" | "POST" | "PUT"
  readonly path: string
  readonly body?: unknown
  readonly signal?: AbortSignal
  readonly as?: "blob"
}) => Promise<{ readonly status: number; readonly body: unknown }>

interface Descriptor {
  readonly [field: string]: string | boolean | Descriptor
}

const descriptorFromFields = (
  fields: ReadonlyArray<readonly [string, string | boolean]>,
): Descriptor => {
  const roots = [...new Set(fields.map(([path]) => path.split(".")[0]!))]
  return Object.fromEntries(
    roots.map((root) => {
      const exact = fields.find(([path]) => path === root)
      return [
        root,
        exact
          ? exact[1]
          : descriptorFromFields(
              fields
                .filter(([path]) => path.startsWith(`${root}.`))
                .map(([path, value]) => [path.slice(root.length + 1), value]),
            ),
      ]
    }),
  )
}

const registrableByForm = (
  kind: (typeof SpaceFolderKindListResultSchema.Type)["kinds"][number],
) =>
  kind.availability.kind === "available" &&
  kind.metadata.registration !== "connection"

const RefusalSchema = Schema.Struct({
  data: Schema.Struct({ message: Schema.String }),
})

const FolderUploadRefusalSchema = Schema.Struct({
  code: FolderUploadAnswerSchema.members[3].fields.code,
  data: Schema.Struct({ message: Schema.NonEmptyString }),
})

const folderUploadAnswerOf = (response: {
  readonly status: number
  readonly body: unknown
}): FolderUploadAnswer => {
  if (response.status >= 200 && response.status < 300)
    return Option.getOrElse(
      Schema.decodeUnknownOption(
        Schema.Struct({
          ok: Schema.Literal(true),
          data: FolderUploadAnswerSchema,
        }),
      )(response.body).pipe(Option.map((envelope) => envelope.data)),
      (): FolderUploadAnswer => ({
        kind: "refused",
        code: "unreachable",
        message:
          "The computer serving this page answered in a way this app cannot read.",
      }),
    )
  const refused = Schema.decodeUnknownOption(FolderUploadRefusalSchema)(
    response.body,
  )
  return Option.isSome(refused)
    ? {
        kind: "refused",
        code: refused.value.code,
        message: refused.value.data.message,
      }
    : {
        kind: "refused",
        code: response.status >= 500 ? "unreachable" : "not_created",
        message:
          response.status >= 500
            ? "The computer serving this page could not take this part of the upload."
            : "The upload was refused.",
      }
}

export const makeCreationGatewayCommand = ({
  request,
  readExecutionSettings,
}: {
  readonly request: CreationGatewayRequest
  readonly readExecutionSettings?: (
    space: string,
    models?: "all",
  ) => Promise<typeof SpaceExecutionSetupSchema.Type>
}) => {
  const call = <A, I>(
    method: "GET" | "POST" | "PUT",
    path: string,
    schema: Schema.Codec<A, I>,
    body?: unknown,
    timeout: "45 seconds" | "5 minutes" = "45 seconds",
  ) =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise(() =>
        request({ method, path, ...(body === undefined ? {} : { body }) }),
      ).pipe(
        Effect.timeout(timeout),
        Effect.mapError(() => creationFailure()),
      )
      if (response.status < 200 || response.status >= 300) {
        const refusal = Schema.decodeUnknownOption(RefusalSchema)(response.body)
        return yield* Effect.fail(
          creationFailure(
            Option.isSome(refusal)
              ? refusal.value.data.message
              : "This request could not be completed. Please try again.",
          ),
        )
      }
      return yield* Schema.decodeUnknownEffect(
        Schema.Struct({ ok: Schema.Literal(true), data: schema }),
      )(response.body).pipe(
        Effect.map((envelope) => envelope.data),
        Effect.mapError(() =>
          creationFailure("The server returned an invalid response."),
        ),
      )
    })
  const kinds = () =>
    call(
      "GET",
      "/gateway/v1/internal/space-folders/kinds",
      SpaceFolderKindListResultSchema,
    )
  const accountPath = "/gateway/v1/internal/users/me/account-settings"
  const inventory = (view: AccountSettingsView) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(AccountFoldersSchema))(
      view.files.find((file) => file.path === "folders.json")?.content ??
        '{"folders":[]}',
    ).pipe(
      Effect.mapError(() =>
        creationFailure("Your folder inventory could not be read."),
      ),
    )
  const createdSpaces = new Map<string, typeof CreationSpaceSchema.Type>()
  const run = (
    command: CreationCommand,
  ): Effect.Effect<
    Exclude<CreationResult, { kind: "failed" }>,
    CreationFailure
  > =>
    Effect.gen(function* () {
      if (command.kind === "folder-upload-step")
        return {
          kind: "folder-upload",
          answer: yield* Effect.tryPromise(() =>
            request({
              method: "POST",
              path: `/gateway/v1/internal/folder-uploads/${encodeURIComponent(command.uploadId)}`,
              body: {
                schemaVersion: FOLDER_UPLOAD_SCHEMA_VERSION,
                computer: command.computer,
                step: command.step,
              },
            }),
          ).pipe(
            Effect.map(folderUploadAnswerOf),
            Effect.orElseSucceed(
              (): FolderUploadAnswer => ({
                kind: "refused",
                code: "unreachable",
                message:
                  "The upload could not reach the computer serving this page.",
              }),
            ),
          ),
        }
      if (command.kind === "choose-folder")
        return yield* Effect.fail(
          creationFailure(
            "Enter a folder path on a paired computer, or choose a folder in the desktop app.",
          ),
        )
      if (command.kind === "catalog") {
        const [spaces, folders, account, pairing] = yield* Effect.all(
          [
            call(
              "GET",
              "/gateway/v1/internal/spaces",
              Schema.Struct({ spaces: Schema.Array(CreationSpaceSchema) }),
            ),
            kinds(),
            call("GET", accountPath, AccountSettingsViewSchema),
            call(
              "GET",
              "/gateway/v1/computers/pair",
              ComputerPairingOverviewSchema,
            ).pipe(Effect.option),
          ],
          { concurrency: "unbounded" },
        )
        const paired = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(AccountComputersSchema),
        )(
          account.files.find((file) => file.path === "computers.json")
            ?.content ?? '{"computers":[]}',
        ).pipe(
          Effect.mapError(() =>
            creationFailure("Your paired computers could not be loaded."),
          ),
        )
        const self = Option.getOrUndefined(pairing)?.computer.identity
        const computers =
          self === undefined ||
          paired.computers.some(
            (computer) => computer.computerId === self.computerId,
          )
            ? paired.computers
            : [
                {
                  computerId: self.computerId,
                  name: self.displayName,
                  thisComputer: true,
                },
                ...paired.computers,
              ]
        const baseSpace = spaces.spaces[0]
        const execution =
          baseSpace === undefined
            ? Option.none()
            : readExecutionSettings === undefined
              ? yield* call(
                  "GET",
                  `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(baseSpace.slug)}/execution-settings`,
                  SpaceExecutionSetupResponseSchema,
                ).pipe(Effect.option)
              : yield* Effect.tryPromise(() =>
                  readExecutionSettings(baseSpace.slug),
                ).pipe(Effect.timeout("45 seconds"), Effect.option)
        return {
          kind: "catalog",
          catalog: {
            ...(Option.isSome(execution)
              ? {
                  execution: {
                    ...execution.value,
                    defaults: {
                      schemaVersion: SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
                      processorSelection: { mode: "all" as const },
                    },
                  },
                }
              : {}),
            computers,
            folderPicker: false,
            spaces: spaces.spaces,
            kinds: folders.kinds
              .filter(registrableByForm)
              .map(({ metadata }) => ({
                supportsFolder: metadata.ownerFolder !== undefined,
                id: metadata.kindId,
                label: metadata.displayName,
                description: metadata.description,
                credentialPolicy: metadata.credentialPolicy,
                fields: metadata.registrationFields,
              })),
          },
        }
      }
      if (command.kind === "spaces")
        return {
          kind: "spaces",
          spaces: (yield* call(
            "GET",
            "/gateway/v1/internal/spaces",
            Schema.Struct({ spaces: Schema.Array(CreationSpaceSchema) }),
          )).spaces,
        }
      const permissionsPath = "/gateway/v1/internal/space-folders/resources"
      if (command.kind === "folder-access") {
        const { input } = command
        if (input.phase === "review") {
          const plan = yield* call(
            "POST",
            permissionsPath + "/plan",
            SpaceResourcePlanSchema,
            input.proposal,
          )
          return { kind: "folder-access", result: { phase: "review", plan } }
        }
        const view = yield* call(
          "POST",
          permissionsPath + "/deploy",
          SpaceResourceViewSchema,
          input.plan,
        )
        return { kind: "folder-access", result: { phase: "save", view } }
      }
      if (command.kind === "volume")
        return {
          kind: "volume",
          result: yield* call(
            "POST",
            "/gateway/v1/internal/space-folders/" +
              encodeURIComponent(command.folderId) +
              "/volume",
            VolumeResultSchema,
            command.input,
            "5 minutes",
          ),
        }
      if (command.kind === "account-folders") {
        const [spaces, account, available, pairing, allMirrors] =
          yield* Effect.all(
            [
              call(
                "GET",
                "/gateway/v1/internal/spaces",
                Schema.Struct({ spaces: Schema.Array(CreationSpaceSchema) }),
              ),
              call("GET", accountPath, AccountSettingsViewSchema),
              kinds().pipe(
                Effect.map((result) => result.kinds),
                Effect.orElseSucceed(
                  (): (typeof SpaceFolderKindListResultSchema.Type)["kinds"] => [],
                ),
              ),
              call(
                "GET",
                "/gateway/v1/computers/pair",
                ComputerPairingOverviewSchema,
              ).pipe(Effect.option),
              call(
                "GET",
                "/gateway/v1/internal/space-folders/mirrors",
                FolderMirrorsListResultSchema,
              ).pipe(Effect.option),
            ],
            { concurrency: "unbounded" },
          )
        const overview = Option.getOrUndefined(pairing)
        const names = new Map(
          overview === undefined
            ? []
            : [
                overview.computer,
                ...overview.computers.map((c) => c.computer),
              ].map(
                ({ identity }) =>
                  [identity.computerId, identity.displayName] as const,
              ),
        )
        const location = (
          computerId: string,
          role: typeof FolderAccessLocationSchema.Type.role,
        ) => ({
          computerId,
          role,
          displayName: names.get(computerId) ?? "Unknown computer",
        })
        const mirrorsResult = Option.getOrUndefined(allMirrors)
        const gatewayComputer =
          Option.getOrUndefined(pairing)?.computer.identity.computerId ??
          mirrorsResult?.localComputerId
        const lines = (yield* inventory(account)).folders.filter(
          (line) => !line.mentionHandle.startsWith("plugin-"),
        )
        const folders = yield* Effect.forEach(
          lines,
          (line) =>
            Effect.gen(function* () {
              if (line.folderId === undefined) return []
              const kind =
                available.find((entry) => entry.metadata.kindId === line.kindId)
                  ?.metadata.displayName ??
                (line.kindId === "outer.native.managed-file-tree"
                  ? "Managed folder"
                  : line.kindId)
              const preparation = line.preparation
              if (
                preparation !== undefined &&
                preparation.state !== "cancelled"
              ) {
                const preparingEntry: Types.Mutable<AccountFolderEntry> = {
                  folderId: line.folderId,
                  displayName: line.displayName,
                  kind,
                  kindId: line.kindId,
                  family: line.family,
                  owned: line.owned ?? false,
                  generation: 0,
                  spaceIds: line.attachTo ?? [],
                  preparation:
                    preparation.message === undefined
                      ? { state: preparation.state }
                      : {
                          state: preparation.state,
                          message: preparation.message,
                        },
                }
                if (line.authority !== undefined)
                  preparingEntry.authority = line.authority
                if (line.source !== undefined)
                  preparingEntry.source = line.source
                return [preparingEntry]
              }
              const folderId = encodeURIComponent(line.folderId)
              const [folder, sharing] = yield* Effect.all(
                [
                  call(
                    "GET",
                    `/gateway/v1/internal/space-folders/get?folderId=${folderId}`,
                    Schema.Struct({
                      status: Schema.String,
                      generation: Schema.Int,
                      registeredAt: Schema.optional(Schema.NonEmptyString),
                      authority: Schema.optional(FolderAuthoritySchema),
                    }),
                  ),
                  call(
                    "GET",
                    `/gateway/v1/internal/space-folders/sharing?folderId=${folderId}`,
                    Schema.Struct({
                      attachments: Schema.Array(
                        Schema.Struct({ spaceId: Text }),
                      ),
                    }),
                  ).pipe(Effect.option),
                ],
                { concurrency: 2 },
              )
              if (folder.status !== "active") return []
              const folderMirrors = (mirrorsResult?.mirrors ?? []).filter(
                (mirror) => mirror.folderId === line.folderId,
              )
              const localMirror = folderMirrors.find(
                (mirror) => mirror.computerId === gatewayComputer,
              )
              const authority = folder.authority ?? line.authority
              const entry: Types.Mutable<AccountFolderEntry> = {
                folderId: line.folderId,
                displayName: line.displayName,
                kind,
                kindId: line.kindId,
                family: line.family,
                owned: line.owned ?? false,
                generation: folder.generation,
                folder: line.source !== undefined || localMirror !== undefined,
                spaceIds: Option.match(sharing, {
                  onNone: () => [],
                  onSome: (value) =>
                    value.attachments.map((attachment) => attachment.spaceId),
                }),
              }
              if (authority !== undefined) entry.authority = authority
              if (
                command.details &&
                line.owned &&
                line.family === "materializable_file_tree" &&
                authority?.kind !== "remote"
              ) {
                entry.mode = "versioned"
                entry.mentionHandle = line.mentionHandle
                const host =
                  authority?.kind === "computer"
                    ? authority.computerId
                    : (overview?.lead?.acting ??
                      (overview?.computers.length === 0
                        ? gatewayComputer
                        : undefined))
                entry.locations = [
                  ...(host === undefined ? [] : [location(host, "host")]),
                  ...folderMirrors.map((mirror) =>
                    location(mirror.computerId, "mount"),
                  ),
                ]
              }
              if (
                line.source !== undefined &&
                (authority === undefined || authority.kind === "computer")
              )
                entry.source = line.source
              if (folderMirrors.length > 0)
                entry.syncedComputerCount = folderMirrors.length
              if (folder.registeredAt !== undefined)
                entry.addedAt = folder.registeredAt
              if (
                line.owned === true &&
                line.source !== undefined &&
                line.source.computerId === gatewayComputer
              )
                entry.localFolder = line.source.path
              else if (localMirror !== undefined)
                entry.localFolder = localMirror.localPath
              return [entry]
            }),
          { concurrency: 4 },
        )
        if (!command.details)
          return {
            kind: "account-folders",
            list: { folders: folders.flat(), spaces: spaces.spaces },
          }
        const [views, volumes] = yield* Effect.all(
          [
            Effect.forEach(
              spaces.spaces,
              (space) =>
                call(
                  "GET",
                  permissionsPath + "?spaceId=" + encodeURIComponent(space.id),
                  SpaceResourceViewSchema,
                ).pipe(Effect.option),
              { concurrency: 4 },
            ),
            call(
              "GET",
              "/gateway/v1/internal/space-folders/volumes",
              VolumeListSchema,
            ).pipe(Effect.option),
          ],
          { concurrency: 2 },
        )
        const access = views.flatMap((view) =>
          Option.isSome(view) ? [view.value] : [],
        )
        const entries: AccountFolderEntry[] = folders.flat()
        for (const volume of Option.getOrUndefined(volumes)?.volumes ?? []) {
          if (entries.some((entry) => entry.folderId === volume.resource.id))
            continue
          entries.push({
            folderId: volume.resource.id,
            displayName: volume.displayName,
            kind: "Volume",
            mode: "volume",
            boundOnly: true,
            family: "materializable_file_tree",
            owned: true,
            generation: volume.generation,
            spaceIds: [],
            locations: volume.locations.flatMap((item) =>
              item.role === "executor"
                ? []
                : [location(item.computerId, item.role)],
            ),
          })
        }
        for (const view of access)
          for (const binding of view.bindings) {
            const ref = binding.stamp.resource
            if (
              ref.kind !== "folder" ||
              entries.some((entry) => entry.folderId === ref.id)
            )
              continue
            entries.push({
              folderId: ref.id,
              displayName: binding.descriptor.displayName,
              kind: binding.mode === "volume" ? "Volume" : "Managed folder",
              mode: binding.mode,
              boundOnly: true,
              family: "materializable_file_tree",
              owned: false,
              generation: 0,
              spaceIds: [],
              locations: binding.descriptor.locations.flatMap((item) =>
                item.role === "executor"
                  ? []
                  : [location(item.computerId, item.role)],
              ),
            })
          }
        return {
          kind: "account-folders",
          list: { folders: entries, spaces: spaces.spaces, access },
        }
      }
      if (command.kind === "attach-folder") {
        yield* Effect.forEach(
          [
            ...command.attach.map((spaceId) => ["attach", spaceId] as const),
            ...command.detach.map((spaceId) => ["detach", spaceId] as const),
          ],
          ([change, spaceId]) =>
            call(
              "POST",
              `/gateway/v1/internal/space-folders/${change}`,
              Schema.Unknown,
              { spaceId, folderId: command.folderId },
            ),
          { discard: true },
        )
        return { kind: "folder-changed", folderId: command.folderId }
      }
      if (command.kind === "remove-folder") {
        yield* call(
          "POST",
          "/gateway/v1/internal/space-folders/revoke",
          Schema.Unknown,
          {
            folderId: command.folderId,
            expectedGeneration: command.generation,
            reason: "Removed from the account's folders.",
          },
        )
        return { kind: "folder-changed", folderId: command.folderId }
      }
      if (command.kind === "rename-folder") {
        const displayName = command.displayName.trim()
        const account = yield* call(
          "GET",
          accountPath,
          AccountSettingsViewSchema,
        )
        const existing = yield* inventory(account)
        const renamed = renameAccountFolder(
          existing,
          command.folderId,
          displayName,
        )
        if (renamed.error !== undefined)
          return yield* Effect.fail(creationFailure(renamed.error))
        if (renamed.inventory === existing)
          return { kind: "folder-changed", folderId: command.folderId }
        const result = yield* call(
          "PUT",
          accountPath,
          AccountSettingsChangeResultSchema,
          {
            ...(account.versionId ? { baseVersionId: account.versionId } : {}),
            files: [
              {
                path: "folders.json",
                content: JSON.stringify(renamed.inventory),
              },
            ],
          },
        )
        if (!result.applied || result.refused.length > 0)
          return yield* Effect.fail(
            creationFailure(
              result.refused.map((entry) => entry.message).join(" ") ||
                "The new name was not saved.",
            ),
          )
        return { kind: "folder-changed", folderId: command.folderId }
      }
      if (command.kind === "list-folder-mirrors")
        return {
          kind: "folder-mirrors",
          result: yield* call(
            "GET",
            `/gateway/v1/internal/space-folders/mirrors?folderId=${encodeURIComponent(command.folderId)}`,
            FolderMirrorsListResultSchema,
          ),
        }
      if (command.kind === "inspect-folder-mirror") {
        const body: Types.Mutable<FolderMirrorInspectRequest> = {
          folderId: command.folderId,
          localPath: command.localPath,
        }
        if (command.computerId !== undefined)
          body.computerId = command.computerId
        return {
          kind: "folder-mirror-inspect",
          result: yield* call(
            "POST",
            "/gateway/v1/internal/space-folders/mirrors/inspect",
            FolderMirrorInspectResultSchema,
            body,
          ),
        }
      }
      if (command.kind === "bind-folder-mirror") {
        const body: Types.Mutable<FolderMirrorBindRequest> = {
          folderId: command.folderId,
          localPath: command.localPath,
        }
        if (command.computerId !== undefined)
          body.computerId = command.computerId
        if (command.vcsDivergencePolicy !== undefined)
          body.vcsDivergencePolicy = command.vcsDivergencePolicy
        if (command.allowNonEmptyPlain !== undefined)
          body.allowNonEmptyPlain = command.allowNonEmptyPlain
        const result = yield* call(
          "POST",
          "/gateway/v1/internal/space-folders/mirrors/bind",
          Schema.Struct({ mirror: FolderLocalMirrorSchema }),
          body,
          "5 minutes",
        )
        return { kind: "folder-mirror", mirror: result.mirror }
      }
      if (command.kind === "unbind-folder-mirror") {
        const body: Types.Mutable<FolderMirrorUnbindRequest> = {
          folderId: command.folderId,
        }
        if (command.computerId !== undefined)
          body.computerId = command.computerId
        const result = yield* call(
          "POST",
          "/gateway/v1/internal/space-folders/mirrors/unbind",
          Schema.Struct({ unbound: Schema.Boolean }),
          body,
        )
        return { kind: "folder-mirror-unbound", unbound: result.unbound }
      }
      if (command.kind === "update-folder-mirror") {
        const body: Types.Mutable<FolderMirrorUpdateRequest> = {
          folderId: command.folderId,
        }
        if (command.computerId !== undefined)
          body.computerId = command.computerId
        if (command.syncPolicy !== undefined)
          body.syncPolicy = command.syncPolicy
        if (command.vcsDivergencePolicy !== undefined)
          body.vcsDivergencePolicy = command.vcsDivergencePolicy
        const result = yield* call(
          "POST",
          "/gateway/v1/internal/space-folders/mirrors/update",
          Schema.Struct({ mirror: FolderLocalMirrorSchema }),
          body,
        )
        return { kind: "folder-mirror", mirror: result.mirror }
      }
      if (command.kind === "sync-folder-mirror") {
        const body: Types.Mutable<FolderMirrorSyncRequest> = {
          folderId: command.folderId,
        }
        if (command.computerId !== undefined)
          body.computerId = command.computerId
        if (command.confirmMassDelete !== undefined)
          body.confirmMassDelete = command.confirmMassDelete
        const result = yield* call(
          "POST",
          "/gateway/v1/internal/space-folders/mirrors/sync",
          Schema.Struct({ mirror: FolderLocalMirrorSchema }),
          body,
          "5 minutes",
        )
        return { kind: "folder-mirror", mirror: result.mirror }
      }
      if (command.kind === "set-folder-authority") {
        const body: Types.Mutable<FolderAuthoritySetRequest> = {
          folderId: command.folderId,
          authority: command.authority,
        }
        if (command.localPath !== undefined) body.localPath = command.localPath
        return {
          kind: "folder-authority-set",
          result: yield* call(
            "POST",
            "/gateway/v1/internal/space-folders/authority",
            FolderAuthoritySetResultSchema,
            body,
            "5 minutes",
          ),
        }
      }
      if (command.kind === "list-folder-files") {
        const params = new URLSearchParams()
        if (command.path !== "") params.set("path", command.path)
        appendFolderCopy(params, command)
        if (command.query !== undefined && command.query.trim() !== "")
          params.set("query", command.query.trim())
        const qs = params.toString()
        return {
          kind: "folder-files-list",
          result: yield* call(
            "GET",
            `/gateway/v1/internal/space-folders/${encodeURIComponent(command.folderId)}/files${qs === "" ? "" : `?${qs}`}`,
            FolderFilesListResultSchema,
          ),
        }
      }
      if (command.kind === "read-folder-file") {
        const params = new URLSearchParams({ path: command.path })
        appendFolderCopy(params, command)
        const response = yield* Effect.tryPromise((signal) =>
          request({
            method: "GET",
            path: `/gateway/v1/internal/space-folders/${encodeURIComponent(command.folderId)}/files/content?${params.toString()}`,
            signal,
            as: "blob",
          }),
        ).pipe(
          Effect.timeout("3 minutes"),
          Effect.mapError(() =>
            creationFailure("This file could not be loaded."),
          ),
        )
        if (
          response.status < 200 ||
          response.status >= 300 ||
          !(response.body instanceof Blob)
        ) {
          return yield* Effect.fail(
            creationFailure("This file could not be loaded."),
          )
        }
        return {
          kind: "folder-file-read",
          result: {
            src: rememberStreamedBlob(response.body, "folder"),
            mediaType: response.body.type || "application/octet-stream",
          },
        }
      }
      if (command.kind === "mutate-folder-files") {
        return {
          kind: "folder-files-mutated",
          result: yield* call(
            "POST",
            `/gateway/v1/internal/space-folders/${encodeURIComponent(command.folderId)}/files/mutate`,
            FolderFilesMutateResultSchema,
            command.mutation,
            "5 minutes",
          ),
        }
      }
      if (command.kind === "space-folder") {
        const capabilities = yield* call(
          "GET",
          `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.slug)}/capabilities`,
          Schema.Struct({
            effectiveAccessRoots:
              SpaceCapabilitiesResultSchema.fields.effectiveAccessRoots,
          }),
        )
        return {
          kind: "space-folder",
          path:
            capabilities.effectiveAccessRoots.find(
              (root) => root.kind === "working_directory" && root.readonly,
            )?.hostPath ?? null,
        }
      }
      if (command.kind === "delete-space") {
        const retention = `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(command.slug)}/retention`
        const { spaceId } = yield* call(
          "GET",
          retention,
          SpaceRetentionStatusSchema,
        )
        const attached = yield* call(
          "GET",
          `/gateway/v1/internal/space-folders?spaceId=${encodeURIComponent(spaceId)}`,
          SpaceFolderListResultSchema,
        )
        yield* Effect.forEach(
          attached.folders.filter((folder) => folder.spaceId !== spaceId),
          (folder) =>
            call(
              "POST",
              "/gateway/v1/internal/space-folders/detach",
              Schema.Unknown,
              { folderId: folder.folderId, spaceId },
            ),
          { discard: true },
        )
        const status = yield* call("GET", retention, SpaceRetentionStatusSchema)
        const preview = yield* call(
          "POST",
          `${retention}/deletion-preview`,
          SpaceRetentionPreviewSchema,
          { expectedDeclarationHash: status.declarationHash },
        )
        const job = yield* call(
          "POST",
          `${retention}/delete-space`,
          RetentionJobSchema,
          { previewToken: preview.previewToken, confirmation: command.slug },
        )
        if (job.status === "completed")
          return { kind: "space-deleted", slug: command.slug }
        return yield* Effect.fail(
          creationFailure(
            job.status === "failed_terminal"
              ? job.blockers.map((blocker) => blocker.message).join(" ") ||
                  "The Space could not be deleted."
              : "Outer started deleting the Space but has not finished; it keeps trying.",
          ),
        )
      }
      if (command.kind === "space") {
        const key = JSON.stringify([
          command.displayName,
          command.description,
          command.spaceAvatar,
          command.spaceColor,
        ])
        let space = createdSpaces.get(key)
        if (!space) {
          const body = yield* Schema.decodeUnknownEffect(
            SpaceCreateInputSchema,
          )({
            displayName: command.displayName,
            description: command.description || null,
            spaceAvatar: command.spaceAvatar || undefined,
            spaceColor: command.spaceColor || undefined,
            spacePlugins: command.spacePlugins,
            agentId: command.agentId,
          }).pipe(
            Effect.mapError(() =>
              creationFailure("Check the Space fields and try again."),
            ),
          )
          const created = yield* call(
            "POST",
            "/gateway/v1/internal/users/me/spaces",
            Schema.Struct({ space: Schema.NullOr(CreationSpaceSchema) }),
            body,
          )
          if (!created.space)
            return yield* Effect.fail(
              creationFailure("The Space could not be created."),
            )
          space = created.space
          createdSpaces.set(key, space)
        }
        if (command.executionDefaults && command.agentId === undefined) {
          const result = yield* call(
            "POST",
            `/gateway/v1/internal/users/me/spaces/${encodeURIComponent(space.slug)}/execution-settings`,
            SpaceExecutionSetupResponseSchema,
            { kind: "set_defaults", defaults: command.executionDefaults },
          ).pipe(
            Effect.mapError((failure) =>
              creationFailure(
                `The Space was created, but its agent settings could not be saved. ${failure.message} Submit again to retry saving them.`,
              ),
            ),
          )
          if (!result.configured)
            return yield* Effect.fail(
              creationFailure(
                "The Space was created, but its agent settings were not applied. Submit again to retry saving them.",
              ),
            )
        }
        const spaceId = space.id
        yield* Effect.forEach(
          command.folderIds ?? [],
          (folderId) =>
            call(
              "POST",
              "/gateway/v1/internal/space-folders/attach",
              Schema.Unknown,
              { spaceId, folderId },
            ),
          { discard: true },
        ).pipe(
          Effect.mapError((failure) =>
            creationFailure(
              `The Space was created, but not every folder could be attached. ${failure.message} Submit again to retry attaching them.`,
            ),
          ),
        )
        createdSpaces.delete(key)
        return { kind: "space", space }
      }
      const available = yield* kinds()
      const kind = available.kinds
        .filter(registrableByForm)
        .find((item) => item.metadata.kindId === command.kindId)?.metadata
      if (!kind)
        return yield* Effect.fail(
          creationFailure(
            "This folder type is no longer available. Reload the folder options.",
          ),
        )
      if (command.source && kind.ownerFolder === undefined)
        return yield* Effect.fail(
          creationFailure(`${kind.displayName} cannot hold a local folder.`),
        )
      const detailsFields =
        command.source === undefined ? kind.registrationFields : []
      const fields = yield* Effect.forEach(detailsFields, (field) =>
        Effect.gen(function* () {
          const value = command.fields[field.field] ?? field.defaultValue
          const path = field.field.split(".")
          if (
            path.some(
              (part) =>
                !part ||
                ["__proto__", "prototype", "constructor"].includes(part),
            )
          )
            return yield* Effect.fail(
              creationFailure(
                "This folder type has an invalid field definition.",
              ),
            )
          if (field.control === "boolean") {
            if (typeof value !== "boolean")
              return yield* Effect.fail(
                creationFailure(`Choose a value for ${field.label}.`),
              )
            return [[field.field, value] as const]
          }
          if (typeof value !== "string" || value.trim() === "") {
            if (field.required)
              return yield* Effect.fail(
                creationFailure(`${field.label} is required.`),
              )
            return []
          }
          if (
            field.control === "select" &&
            !field.options.some((option) => option.value === value)
          )
            return yield* Effect.fail(
              creationFailure(`Choose a valid ${field.label}.`),
            )
          return [[field.field, value.trim()] as const]
        }),
      )
      const bindingId = command.connectionId?.trim() ?? ""
      if (kind.credentialPolicy === "required" && !bindingId)
        return yield* Effect.fail(
          creationFailure("A connection is required for this folder type."),
        )
      const origin =
        command.source === undefined
          ? { descriptor: descriptorFromFields(fields.flat()) }
          : { source: command.source }
      const body = yield* Schema.decodeUnknownEffect(
        AccountFolderDefinitionSchema,
      )({
        displayName: command.displayName,
        mentionHandle: makeFolderMentionHandle(command.displayName, []),
        family: kind.family,
        kindId: kind.kindId,
        descriptorSchemaVersion: kind.descriptorSchemaVersion,
        ...origin,
        ...(command.authority !== undefined
          ? { authority: command.authority }
          : {}),
        boundaryRequirement: null,
        credentialBinding:
          kind.credentialPolicy === "forbidden" ||
          !bindingId ||
          command.connectionType === undefined
            ? null
            : {
                kind: command.connectionType,
                bindingId,
                ...(command.connectionType === "external_session"
                  ? { custody: "external_application" }
                  : {}),
              },
      }).pipe(
        Effect.mapError(() =>
          creationFailure("Check the folder fields and try again."),
        ),
      )
      const account = yield* call("GET", accountPath, AccountSettingsViewSchema)
      const existing = yield* inventory(account)
      const named = existing.folders.find(
        (entry) =>
          entry.owned === true &&
          entry.preparation?.state !== "failed" &&
          folderNameKey(entry.displayName) ===
            folderNameKey(command.displayName),
      )
      if (named !== undefined) {
        const sameKind =
          named.kindId === body.kindId &&
          JSON.stringify(named.source ?? null) ===
            JSON.stringify(body.source ?? null)
        if (!sameKind || named.folderId === undefined)
          return yield* Effect.fail(
            creationFailure(
              `You already have a folder named ${named.displayName}. Choose another name.`,
            ),
          )
        const folderId = named.folderId
        if (named.preparation === undefined)
          yield* Effect.forEach(
            [...new Set(command.spaceIds)],
            (spaceId) =>
              call(
                "POST",
                "/gateway/v1/internal/space-folders/attach",
                Schema.Unknown,
                { spaceId, folderId },
              ),
            { discard: true },
          ).pipe(
            Effect.mapError((failure) =>
              creationFailure(
                `${named.displayName} is made, but it could not be added to every Space you chose. ${failure.message}`,
              ),
            ),
          )
        return {
          kind: "folder",
          folderId,
          displayName: named.displayName,
        }
      }
      const mentionHandle = makeFolderMentionHandle(
        command.displayName,
        existing.folders.map((entry) => entry.mentionHandle),
      )
      const result = yield* call(
        "PUT",
        accountPath,
        AccountSettingsChangeResultSchema,
        {
          ...(account.versionId ? { baseVersionId: account.versionId } : {}),
          files: [
            {
              path: "folders.json",
              content: JSON.stringify({
                folders: [
                  ...existing.folders,
                  {
                    ...body,
                    mentionHandle,
                    attachTo: [...new Set(command.spaceIds)],
                  },
                ],
              }),
            },
          ],
        },
      )
      if (!result.applied || result.refused.length > 0)
        return yield* Effect.fail(
          creationFailure(
            result.refused.map((entry) => entry.message).join(" ") ||
              "Resource registration was not applied.",
          ),
        )
      const updated = yield* inventory(result.view)
      const line = updated.folders.find(
        (entry) => entry.owned && entry.mentionHandle === mentionHandle,
      )
      if (!line?.folderId)
        return yield* Effect.fail(
          creationFailure(
            "Resource registration could not be confirmed. Reload and try again.",
          ),
        )
      if (line.preparation?.state === "failed")
        return yield* Effect.fail(
          creationFailure(
            line.preparation.message ??
              "Resource registration failed. Submit again to retry.",
          ),
        )
      return {
        kind: "folder",
        folderId: line.folderId,
        displayName: line.displayName,
      }
    })
  return (value: CreationCommand): Effect.Effect<CreationResult> =>
    Schema.decodeUnknownEffect(CreationCommandSchema, {
      onExcessProperty: "error",
    })(value).pipe(
      Effect.mapError(() => creationFailure("Check the fields and try again.")),
      Effect.flatMap(run),
      Effect.catch((failure) =>
        Effect.succeed({ kind: "failed" as const, failure }),
      ),
    )
}
