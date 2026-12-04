import { Cause, Effect, Option, Schema } from "effect"
import * as EffectContext from "effect/Context"

import type {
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
  PopulateFolderBaseRequestSchema,
  PopulateFolderBaseResponseSchema,
  PrepareFolderRegistrationRequestSchema,
  PrepareFolderRegistrationResponseSchema,
  RecoverFolderSettlementRequestSchema,
  RefreshFolderBaseRequestSchema,
  ReleaseFolderProviderStagingRequestSchema,
  ReleaseFolderProviderStagingResponseSchema,
  RemoveFolderCloneAdapterRequestSchema,
  RemoveFolderCloneAdapterResponseSchema,
  RestoreFolderVersionRequestSchema,
  RestoreFolderVersionResponseSchema,
  ServeFolderFetchRequestSchema,
  ServeFolderFetchResponseSchema,
  ValidateFolderDescriptorRequestSchema,
  ValidateFolderDescriptorResponseSchema,
} from "#services/folder-kind/types"
import {
  DeleteFolderLineRequestSchema,
  DeleteFolderLineResponseSchema,
  ReadFolderLineVersionRequestSchema,
  ReadFolderLineVersionResponseSchema,
} from "#services/folder-kind/lines"
import * as FolderKindSchemas from "#services/folder-kind/types"

type SchemaType<S extends Schema.Top> = Schema.Schema.Type<S>

export const FolderKindProviderFailureSchema = Schema.TaggedStruct(
  "FolderKindProviderFailure",
  {
    code: Schema.Literals([
      "descriptor_invalid",
      "custody_unavailable",
      "version_incompatible",
      "materialization_failed",
      "settlement_conflict",
      "settlement_failed",
      "action_unsupported",
      "fetch_refused",
      "local_clone_identity_mismatch",
      "remote_name_collision",
      "storage_insufficient",
      "provider_failed",
    ]),
    message: Schema.String,
    retryable: Schema.Boolean,
  },
).annotate({ identifier: "FolderKindProviderFailure" })
export type FolderKindProviderFailure = Schema.Schema.Type<
  typeof FolderKindProviderFailureSchema
>

export const RuntimeFolderKindProviderServiceApiSchema = Schema.Struct({
  serviceId: Schema.Literal(
    "@outer/services/folder-kind/RuntimeFolderKindProviderService",
  ),
})
type RuntimeFolderKindProviderServiceApiMarker = Schema.Schema.Type<
  typeof RuntimeFolderKindProviderServiceApiSchema
>

export type RuntimeFolderKindProviderServiceApi =
  RuntimeFolderKindProviderServiceApiMarker & {
    readonly prepareIntegration?: (
      input: SchemaType<
        typeof FolderKindSchemas.PrepareFolderIntegrationRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<
        typeof FolderKindSchemas.PrepareFolderIntegrationResponseSchema
      >,
      FolderKindProviderFailure
    >
    readonly validateDescriptor: (
      input: SchemaType<typeof ValidateFolderDescriptorRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof ValidateFolderDescriptorResponseSchema>,
      FolderKindProviderFailure
    >
    readonly prepareRegistration: (
      input: SchemaType<typeof PrepareFolderRegistrationRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof PrepareFolderRegistrationResponseSchema>,
      FolderKindProviderFailure
    >
    readonly finalizeRegistration: (
      input: SchemaType<typeof FinalizeFolderRegistrationRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof FinalizeFolderRegistrationResponseSchema>,
      FolderKindProviderFailure
    >
    readonly populateBase: (
      input: SchemaType<typeof PopulateFolderBaseRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof PopulateFolderBaseResponseSchema>,
      FolderKindProviderFailure
    >
    readonly refreshBase: (
      input: SchemaType<typeof RefreshFolderBaseRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof PopulateFolderBaseResponseSchema>,
      FolderKindProviderFailure
    >
    readonly finalizeSettlement: (
      input: SchemaType<typeof FinalizeFolderSettlementRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof FinalizeFolderSettlementResponseSchema>,
      FolderKindProviderFailure
    >
    readonly recoverSettlement: (
      input: SchemaType<typeof RecoverFolderSettlementRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof FinalizeFolderSettlementResponseSchema>,
      FolderKindProviderFailure
    >
    readonly computeLiveDiff: (
      input: SchemaType<typeof ComputeFolderLiveDiffRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof ComputeFolderLiveDiffResponseSchema>,
      FolderKindProviderFailure
    >
    readonly restoreVersion: (
      input: SchemaType<typeof RestoreFolderVersionRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof RestoreFolderVersionResponseSchema>,
      FolderKindProviderFailure
    >

    readonly serveFetch: (
      input: SchemaType<typeof ServeFolderFetchRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof ServeFolderFetchResponseSchema>,
      FolderKindProviderFailure
    >
    readonly configureClone: (
      input: SchemaType<typeof ConfigureFolderCloneAdapterRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof ConfigureFolderCloneAdapterResponseSchema>,
      FolderKindProviderFailure
    >
    readonly fetchClone: (
      input: SchemaType<typeof FetchFolderCloneAdapterRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof FetchFolderCloneAdapterResponseSchema>,
      FolderKindProviderFailure
    >
    readonly removeClone: (
      input: SchemaType<typeof RemoveFolderCloneAdapterRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof RemoveFolderCloneAdapterResponseSchema>,
      FolderKindProviderFailure
    >

    readonly releaseStaging: (
      input: SchemaType<typeof ReleaseFolderProviderStagingRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof ReleaseFolderProviderStagingResponseSchema>,
      FolderKindProviderFailure
    >
    readonly readView: (
      input: SchemaType<typeof FolderKindSchemas.ReadFolderViewRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.ReadFolderViewResponseSchema>,
      FolderKindProviderFailure
    >
    readonly editCopy: (
      input: SchemaType<
        typeof FolderKindSchemas.MakeFolderEditCopyRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.MakeFolderEditCopyResponseSchema>,
      FolderKindProviderFailure
    >
    readonly resumeEditCopy?: (
      input: SchemaType<
        typeof FolderKindSchemas.ResumeFolderEditCopyRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.ResumeFolderEditCopyResponseSchema>,
      FolderKindProviderFailure
    >
    readonly widenEditCopy?: (
      input: SchemaType<
        typeof FolderKindSchemas.WidenFolderEditCopyRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.WidenFolderEditCopyResponseSchema>,
      FolderKindProviderFailure
    >
    readonly releaseEditCopy?: (
      input: SchemaType<
        typeof FolderKindSchemas.ReleaseFolderEditCopyRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.ReleaseFolderEditCopyResponseSchema>,
      FolderKindProviderFailure
    >
    readonly rebaseEditCopy?: (
      input: SchemaType<
        typeof FolderKindSchemas.RebaseFolderEditCopyRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.RebaseFolderEditCopyResponseSchema>,
      FolderKindProviderFailure
    >
    readonly pullLineChanges?: (
      input: SchemaType<
        typeof FolderKindSchemas.PullFolderLineChangesRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.PullFolderLineChangesResponseSchema>,
      FolderKindProviderFailure
    >
    readonly fetchIntoCopy?: (
      input: SchemaType<
        typeof FolderKindSchemas.FetchIntoFolderEditCopyRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<
        typeof FolderKindSchemas.FetchIntoFolderEditCopyResponseSchema
      >,
      FolderKindProviderFailure
    >
    readonly releaseReadViews?: (
      input: SchemaType<
        typeof FolderKindSchemas.ReleaseFolderReadViewsRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.ReleaseFolderReadViewsResponseSchema>,
      FolderKindProviderFailure
    >
    readonly readEditCopyNotes?: (
      input: SchemaType<
        typeof FolderKindSchemas.ReadFolderEditCopyNotesRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<
        typeof FolderKindSchemas.ReadFolderEditCopyNotesResponseSchema
      >,
      FolderKindProviderFailure
    >
    readonly seal: (
      input: SchemaType<
        typeof FolderKindSchemas.SealFolderEditCopyRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.SealFolderEditCopyResponseSchema>,
      FolderKindProviderFailure
    >
    readonly checkMergeOptions?: (
      input: SchemaType<
        typeof FolderKindSchemas.CheckFolderMergeOptionsRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<
        typeof FolderKindSchemas.CheckFolderMergeOptionsResponseSchema
      >,
      FolderKindProviderFailure
    >
    readonly layOutCopyChanges?: (
      input: SchemaType<
        typeof FolderKindSchemas.LayOutFolderCopyChangesRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<
        typeof FolderKindSchemas.LayOutFolderCopyChangesResponseSchema
      >,
      FolderKindProviderFailure
    >
    readonly resetEditCopy?: (
      input: SchemaType<
        typeof FolderKindSchemas.ResetFolderEditCopyRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.ResetFolderEditCopyResponseSchema>,
      FolderKindProviderFailure
    >
    readonly commitFiles?: (
      input: SchemaType<
        typeof FolderKindSchemas.CommitFolderFilesRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.SealFolderEditCopyResponseSchema>,
      FolderKindProviderFailure
    >
    readonly readLineVersion?: (
      input: SchemaType<typeof ReadFolderLineVersionRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof ReadFolderLineVersionResponseSchema>,
      FolderKindProviderFailure
    >
    readonly deleteLine?: (
      input: SchemaType<typeof DeleteFolderLineRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof DeleteFolderLineResponseSchema>,
      FolderKindProviderFailure
    >
    readonly inspectFolder?: (
      input: SchemaType<typeof FolderKindSchemas.InspectFolderRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.InspectFolderResponseSchema>,
      FolderKindProviderFailure
    >
    readonly captureFolder?: (
      input: SchemaType<typeof FolderKindSchemas.CaptureFolderRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.CaptureFolderResponseSchema>,
      FolderKindProviderFailure
    >
    readonly publishFolder?: (
      input: SchemaType<typeof FolderKindSchemas.PublishFolderRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.PublishFolderResponseSchema>,
      FolderKindProviderFailure
    >
    readonly readChangeSet?: (
      input: SchemaType<
        typeof FolderKindSchemas.ReadFolderChangeSetRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.ReadFolderChangeSetResponseSchema>,
      FolderKindProviderFailure
    >
    readonly listChangedPaths?: (
      input: SchemaType<
        typeof FolderKindSchemas.ListFolderChangedPathsRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.ListFolderChangedPathsResponseSchema>,
      FolderKindProviderFailure
    >
    readonly readFolderEdits?: (
      input: SchemaType<typeof FolderKindSchemas.ReadFolderEditsRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.ReadFolderEditsResponseSchema>,
      FolderKindProviderFailure
    >
    readonly mergeOnto?: (
      input: SchemaType<typeof FolderKindSchemas.MergeFolderOntoRequestSchema>,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.MergeFolderOntoResponseSchema>,
      FolderKindProviderFailure
    >
    readonly exportVersion?: (
      input: SchemaType<
        typeof FolderKindSchemas.ExportFolderVersionRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.ExportFolderVersionResponseSchema>,
      FolderKindProviderFailure
    >
    readonly importVersion?: (
      input: SchemaType<
        typeof FolderKindSchemas.ImportFolderVersionRequestSchema
      >,
    ) => Effect.Effect<
      SchemaType<typeof FolderKindSchemas.ImportFolderVersionResponseSchema>,
      FolderKindProviderFailure
    >
  }

export const FOLDER_KIND_PROVIDER_OPTIONAL_OPERATIONS = [
  "prepareIntegration",
  "inspectFolder",
  "captureFolder",
  "publishFolder",
  "mergeOnto",
  "readChangeSet",
  "listChangedPaths",
  "readFolderEdits",
  "exportVersion",
  "importVersion",
  "resumeEditCopy",
  "widenEditCopy",
  "releaseEditCopy",
  "rebaseEditCopy",
  "pullLineChanges",
  "fetchIntoCopy",
  "releaseReadViews",
  "readEditCopyNotes",
  "commitFiles",
  "checkMergeOptions",
  "layOutCopyChanges",
  "resetEditCopy",
  "readLineVersion",
  "deleteLine",
] as const

export class RuntimeFolderKindProviderService extends EffectContext.Service<
  RuntimeFolderKindProviderService,
  RuntimeFolderKindProviderServiceApi
>()("@outer/services/folder-kind/RuntimeFolderKindProviderService") {}

const providerOperationSchemas = {
  prepareIntegration: [
    FolderKindSchemas.PrepareFolderIntegrationRequestSchema,
    FolderKindSchemas.PrepareFolderIntegrationResponseSchema,
  ],
  validateDescriptor: [
    FolderKindSchemas.ValidateFolderDescriptorRequestSchema,
    FolderKindSchemas.ValidateFolderDescriptorResponseSchema,
  ],
  prepareRegistration: [
    FolderKindSchemas.PrepareFolderRegistrationRequestSchema,
    FolderKindSchemas.PrepareFolderRegistrationResponseSchema,
  ],
  finalizeRegistration: [
    FolderKindSchemas.FinalizeFolderRegistrationRequestSchema,
    FolderKindSchemas.FinalizeFolderRegistrationResponseSchema,
  ],
  populateBase: [
    FolderKindSchemas.PopulateFolderBaseRequestSchema,
    FolderKindSchemas.PopulateFolderBaseResponseSchema,
  ],
  refreshBase: [
    FolderKindSchemas.RefreshFolderBaseRequestSchema,
    FolderKindSchemas.PopulateFolderBaseResponseSchema,
  ],
  finalizeSettlement: [
    FolderKindSchemas.FinalizeFolderSettlementRequestSchema,
    FolderKindSchemas.FinalizeFolderSettlementResponseSchema,
  ],
  recoverSettlement: [
    FolderKindSchemas.RecoverFolderSettlementRequestSchema,
    FolderKindSchemas.FinalizeFolderSettlementResponseSchema,
  ],
  computeLiveDiff: [
    FolderKindSchemas.ComputeFolderLiveDiffRequestSchema,
    FolderKindSchemas.ComputeFolderLiveDiffResponseSchema,
  ],
  restoreVersion: [
    FolderKindSchemas.RestoreFolderVersionRequestSchema,
    FolderKindSchemas.RestoreFolderVersionResponseSchema,
  ],

  serveFetch: [
    FolderKindSchemas.ServeFolderFetchRequestSchema,
    FolderKindSchemas.ServeFolderFetchResponseSchema,
  ],
  configureClone: [
    FolderKindSchemas.ConfigureFolderCloneAdapterRequestSchema,
    FolderKindSchemas.ConfigureFolderCloneAdapterResponseSchema,
  ],
  fetchClone: [
    FolderKindSchemas.FetchFolderCloneAdapterRequestSchema,
    FolderKindSchemas.FetchFolderCloneAdapterResponseSchema,
  ],
  removeClone: [
    FolderKindSchemas.RemoveFolderCloneAdapterRequestSchema,
    FolderKindSchemas.RemoveFolderCloneAdapterResponseSchema,
  ],

  releaseStaging: [
    FolderKindSchemas.ReleaseFolderProviderStagingRequestSchema,
    FolderKindSchemas.ReleaseFolderProviderStagingResponseSchema,
  ],
  readView: [
    FolderKindSchemas.ReadFolderViewRequestSchema,
    FolderKindSchemas.ReadFolderViewResponseSchema,
  ],
  editCopy: [
    FolderKindSchemas.MakeFolderEditCopyRequestSchema,
    FolderKindSchemas.MakeFolderEditCopyResponseSchema,
  ],
  widenEditCopy: [
    FolderKindSchemas.WidenFolderEditCopyRequestSchema,
    FolderKindSchemas.WidenFolderEditCopyResponseSchema,
  ],
  releaseEditCopy: [
    FolderKindSchemas.ReleaseFolderEditCopyRequestSchema,
    FolderKindSchemas.ReleaseFolderEditCopyResponseSchema,
  ],
  resumeEditCopy: [
    FolderKindSchemas.ResumeFolderEditCopyRequestSchema,
    FolderKindSchemas.ResumeFolderEditCopyResponseSchema,
  ],
  rebaseEditCopy: [
    FolderKindSchemas.RebaseFolderEditCopyRequestSchema,
    FolderKindSchemas.RebaseFolderEditCopyResponseSchema,
  ],
  pullLineChanges: [
    FolderKindSchemas.PullFolderLineChangesRequestSchema,
    FolderKindSchemas.PullFolderLineChangesResponseSchema,
  ],
  fetchIntoCopy: [
    FolderKindSchemas.FetchIntoFolderEditCopyRequestSchema,
    FolderKindSchemas.FetchIntoFolderEditCopyResponseSchema,
  ],
  releaseReadViews: [
    FolderKindSchemas.ReleaseFolderReadViewsRequestSchema,
    FolderKindSchemas.ReleaseFolderReadViewsResponseSchema,
  ],
  readEditCopyNotes: [
    FolderKindSchemas.ReadFolderEditCopyNotesRequestSchema,
    FolderKindSchemas.ReadFolderEditCopyNotesResponseSchema,
  ],
  seal: [
    FolderKindSchemas.SealFolderEditCopyRequestSchema,
    FolderKindSchemas.SealFolderEditCopyResponseSchema,
  ],
  commitFiles: [
    FolderKindSchemas.CommitFolderFilesRequestSchema,
    FolderKindSchemas.SealFolderEditCopyResponseSchema,
  ],
  checkMergeOptions: [
    FolderKindSchemas.CheckFolderMergeOptionsRequestSchema,
    FolderKindSchemas.CheckFolderMergeOptionsResponseSchema,
  ],
  layOutCopyChanges: [
    FolderKindSchemas.LayOutFolderCopyChangesRequestSchema,
    FolderKindSchemas.LayOutFolderCopyChangesResponseSchema,
  ],
  resetEditCopy: [
    FolderKindSchemas.ResetFolderEditCopyRequestSchema,
    FolderKindSchemas.ResetFolderEditCopyResponseSchema,
  ],
  readLineVersion: [
    ReadFolderLineVersionRequestSchema,
    ReadFolderLineVersionResponseSchema,
  ],
  deleteLine: [DeleteFolderLineRequestSchema, DeleteFolderLineResponseSchema],
  inspectFolder: [
    FolderKindSchemas.InspectFolderRequestSchema,
    FolderKindSchemas.InspectFolderResponseSchema,
  ],
  captureFolder: [
    FolderKindSchemas.CaptureFolderRequestSchema,
    FolderKindSchemas.CaptureFolderResponseSchema,
  ],
  publishFolder: [
    FolderKindSchemas.PublishFolderRequestSchema,
    FolderKindSchemas.PublishFolderResponseSchema,
  ],
  readChangeSet: [
    FolderKindSchemas.ReadFolderChangeSetRequestSchema,
    FolderKindSchemas.ReadFolderChangeSetResponseSchema,
  ],
  listChangedPaths: [
    FolderKindSchemas.ListFolderChangedPathsRequestSchema,
    FolderKindSchemas.ListFolderChangedPathsResponseSchema,
  ],
  readFolderEdits: [
    FolderKindSchemas.ReadFolderEditsRequestSchema,
    FolderKindSchemas.ReadFolderEditsResponseSchema,
  ],
  mergeOnto: [
    FolderKindSchemas.MergeFolderOntoRequestSchema,
    FolderKindSchemas.MergeFolderOntoResponseSchema,
  ],
  exportVersion: [
    FolderKindSchemas.ExportFolderVersionRequestSchema,
    FolderKindSchemas.ExportFolderVersionResponseSchema,
  ],
  importVersion: [
    FolderKindSchemas.ImportFolderVersionRequestSchema,
    FolderKindSchemas.ImportFolderVersionResponseSchema,
  ],
} as const

function boundaryFailure(
  operation: string,
  phase: "request" | "execution" | "response",
) {
  return Schema.decodeUnknownSync(FolderKindProviderFailureSchema)({
    _tag: "FolderKindProviderFailure",
    code: phase === "request" ? "descriptor_invalid" : "provider_failed",
    message:
      phase === "execution"
        ? `Folder provider ${operation} execution failed outside its tagged failure boundary.`
        : `Folder provider ${operation} ${phase} failed schema validation.`,
    retryable: false,
  })
}

const FolderKindProviderBoundaryValueSchema = Schema.Unknown
type FolderKindProviderBoundaryValue = Schema.Schema.Type<
  typeof FolderKindProviderBoundaryValueSchema
>

type StrictFolderKindProvider = {
  -readonly [Operation in keyof RuntimeFolderKindProviderServiceApi]: RuntimeFolderKindProviderServiceApi[Operation]
}

function strictOperation<Request, Response>(
  operation: keyof typeof providerOperationSchemas,
  [requestSchema, responseSchema]: readonly [
    Schema.Decoder<Request>,
    Schema.Decoder<Response>,
  ],
  method: (
    input: Request,
  ) => Effect.Effect<Response, FolderKindProviderFailure>,
) {
  return (raw: FolderKindProviderBoundaryValue) =>
    Schema.decodeUnknownEffect(requestSchema, {
      onExcessProperty: "error",
    })(raw).pipe(
      Effect.mapError(() => boundaryFailure(operation, "request")),
      Effect.flatMap((input) =>
        Effect.catchCause(method(input), (cause) => {
          const failure = Cause.findErrorOption(cause)
          const decoded = Option.isSome(failure)
            ? Schema.decodeUnknownOption(FolderKindProviderFailureSchema)(
                failure.value,
              )
            : Option.none()
          return Effect.fail(
            Option.isSome(decoded)
              ? decoded.value
              : boundaryFailure(operation, "execution"),
          )
        }),
      ),
      Effect.flatMap(
        Schema.decodeUnknownEffect(responseSchema, {
          onExcessProperty: "error",
        }),
      ),
      Effect.mapError((cause) => {
        const decoded = Schema.decodeUnknownOption(
          FolderKindProviderFailureSchema,
        )(cause)
        return Option.isSome(decoded)
          ? decoded.value
          : boundaryFailure(operation, "response")
      }),
    )
}

/**
 * Makes every provider method a strict executable-schema boundary. Provider
 * logic cannot observe malformed input and defects or malformed output are
 * converted to the shared tagged failure union.
 */
export function strictRuntimeFolderKindProvider(
  provider: RuntimeFolderKindProviderServiceApi,
): RuntimeFolderKindProviderServiceApi {
  const schemas = providerOperationSchemas
  const strictProvider: StrictFolderKindProvider = {
    serviceId: provider.serviceId,
    prepareIntegration: strictOperation(
      "prepareIntegration",
      schemas.prepareIntegration,
      provider.prepareIntegration ??
        (() =>
          Effect.succeed({
            outcome: "unsupported" as const,
            message:
              "This Folder provider does not implement three-way integration preparation.",
          })),
    ),
    resumeEditCopy: strictOperation(
      "resumeEditCopy",
      schemas.resumeEditCopy,
      provider.resumeEditCopy ??
        (() =>
          Effect.succeed({
            outcome: "unsupported" as const,
            message:
              "This Folder provider cannot make a Task's copy again from its versions.",
          })),
    ),
    rebaseEditCopy: strictOperation(
      "rebaseEditCopy",
      schemas.rebaseEditCopy,
      provider.rebaseEditCopy ??
        (() =>
          Effect.succeed({
            outcome: "kept" as const,
            message:
              "This Folder provider keeps an edit copy's base at the version the copy was made from.",
          })),
    ),
    pullLineChanges: strictOperation(
      "pullLineChanges",
      schemas.pullLineChanges,
      provider.pullLineChanges ??
        (() =>
          Effect.succeed({
            outcome: "unsupported" as const,
            message:
              "This folder's kind has no named lines, such as branches or bookmarks, to pull from.",
          })),
    ),
    fetchIntoCopy: strictOperation(
      "fetchIntoCopy",
      schemas.fetchIntoCopy,
      provider.fetchIntoCopy ??
        (() =>
          Effect.succeed({
            outcome: "unsupported" as const,
            message:
              "This folder's kind cannot bring a commit into a Task's copy under a name.",
          })),
    ),
    listChangedPaths: strictOperation(
      "listChangedPaths",
      schemas.listChangedPaths,
      provider.listChangedPaths ??
        (() =>
          Effect.succeed({
            outcome: "unsupported" as const,
            message:
              "This Folder provider does not list the paths changed between two versions.",
          })),
    ),
    validateDescriptor: strictOperation(
      "validateDescriptor",
      schemas.validateDescriptor,
      provider.validateDescriptor,
    ),
    prepareRegistration: strictOperation(
      "prepareRegistration",
      schemas.prepareRegistration,
      provider.prepareRegistration,
    ),
    finalizeRegistration: strictOperation(
      "finalizeRegistration",
      schemas.finalizeRegistration,
      provider.finalizeRegistration,
    ),
    populateBase: strictOperation(
      "populateBase",
      schemas.populateBase,
      provider.populateBase,
    ),
    refreshBase: strictOperation(
      "refreshBase",
      schemas.refreshBase,
      provider.refreshBase,
    ),
    finalizeSettlement: strictOperation(
      "finalizeSettlement",
      schemas.finalizeSettlement,
      provider.finalizeSettlement,
    ),
    recoverSettlement: strictOperation(
      "recoverSettlement",
      schemas.recoverSettlement,
      provider.recoverSettlement,
    ),
    computeLiveDiff: strictOperation(
      "computeLiveDiff",
      schemas.computeLiveDiff,
      provider.computeLiveDiff,
    ),
    restoreVersion: strictOperation(
      "restoreVersion",
      schemas.restoreVersion,
      provider.restoreVersion,
    ),
    serveFetch: strictOperation(
      "serveFetch",
      schemas.serveFetch,
      provider.serveFetch,
    ),
    configureClone: strictOperation(
      "configureClone",
      schemas.configureClone,
      provider.configureClone,
    ),
    fetchClone: strictOperation(
      "fetchClone",
      schemas.fetchClone,
      provider.fetchClone,
    ),
    removeClone: strictOperation(
      "removeClone",
      schemas.removeClone,
      provider.removeClone,
    ),
    releaseStaging: strictOperation(
      "releaseStaging",
      schemas.releaseStaging,
      provider.releaseStaging,
    ),
    readView: strictOperation("readView", schemas.readView, provider.readView),
    editCopy: strictOperation("editCopy", schemas.editCopy, provider.editCopy),
    seal: strictOperation("seal", schemas.seal, provider.seal),
  }
  if (provider.widenEditCopy)
    strictProvider.widenEditCopy = strictOperation(
      "widenEditCopy",
      schemas.widenEditCopy,
      provider.widenEditCopy,
    )
  if (provider.releaseEditCopy)
    strictProvider.releaseEditCopy = strictOperation(
      "releaseEditCopy",
      schemas.releaseEditCopy,
      provider.releaseEditCopy,
    )
  if (provider.releaseReadViews)
    strictProvider.releaseReadViews = strictOperation(
      "releaseReadViews",
      schemas.releaseReadViews,
      provider.releaseReadViews,
    )
  if (provider.readEditCopyNotes)
    strictProvider.readEditCopyNotes = strictOperation(
      "readEditCopyNotes",
      schemas.readEditCopyNotes,
      provider.readEditCopyNotes,
    )
  if (provider.commitFiles)
    strictProvider.commitFiles = strictOperation(
      "commitFiles",
      schemas.commitFiles,
      provider.commitFiles,
    )
  if (provider.checkMergeOptions)
    strictProvider.checkMergeOptions = strictOperation(
      "checkMergeOptions",
      schemas.checkMergeOptions,
      provider.checkMergeOptions,
    )
  if (provider.layOutCopyChanges)
    strictProvider.layOutCopyChanges = strictOperation(
      "layOutCopyChanges",
      schemas.layOutCopyChanges,
      provider.layOutCopyChanges,
    )
  if (provider.resetEditCopy)
    strictProvider.resetEditCopy = strictOperation(
      "resetEditCopy",
      schemas.resetEditCopy,
      provider.resetEditCopy,
    )
  if (provider.readLineVersion)
    strictProvider.readLineVersion = strictOperation(
      "readLineVersion",
      schemas.readLineVersion,
      provider.readLineVersion,
    )
  if (provider.deleteLine)
    strictProvider.deleteLine = strictOperation(
      "deleteLine",
      schemas.deleteLine,
      provider.deleteLine,
    )
  if (provider.inspectFolder)
    strictProvider.inspectFolder = strictOperation(
      "inspectFolder",
      schemas.inspectFolder,
      provider.inspectFolder,
    )
  if (provider.captureFolder)
    strictProvider.captureFolder = strictOperation(
      "captureFolder",
      schemas.captureFolder,
      provider.captureFolder,
    )
  if (provider.publishFolder)
    strictProvider.publishFolder = strictOperation(
      "publishFolder",
      schemas.publishFolder,
      provider.publishFolder,
    )
  if (provider.readChangeSet)
    strictProvider.readChangeSet = strictOperation(
      "readChangeSet",
      schemas.readChangeSet,
      provider.readChangeSet,
    )
  if (provider.readFolderEdits)
    strictProvider.readFolderEdits = strictOperation(
      "readFolderEdits",
      schemas.readFolderEdits,
      provider.readFolderEdits,
    )
  if (provider.mergeOnto)
    strictProvider.mergeOnto = strictOperation(
      "mergeOnto",
      schemas.mergeOnto,
      provider.mergeOnto,
    )
  if (provider.exportVersion)
    strictProvider.exportVersion = strictOperation(
      "exportVersion",
      schemas.exportVersion,
      provider.exportVersion,
    )
  if (provider.importVersion)
    strictProvider.importVersion = strictOperation(
      "importVersion",
      schemas.importVersion,
      provider.importVersion,
    )
  return RuntimeFolderKindProviderService.of(strictProvider)
}
