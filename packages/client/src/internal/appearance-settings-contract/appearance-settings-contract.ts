import {
  DEFAULT_PRESENTATION_PREFERENCES,
  DEFAULT_THEME_SELECTION,
  EMPTY_THEME_LIBRARY,
  PresentationPreferencesSchema,
  ThemeAppearanceSchema,
  ThemeLibrarySchema,
  ThemeProfileIdSchema,
  ThemeProfileNameSchema,
  ThemeSelectionSchema,
  UserThemeProfileIdSchema,
  UserThemeProfileSchema,
  type UserThemeProfile,
  compareUserThemeProfiles,
  deleteThemeProfile,
  replaceThemeProfile,
  validateThemeSelection,
} from "@outer/design-contract"
import { Effect, Schema, SchemaGetter, SchemaIssue } from "effect"

import {
  type OuterClientAppearanceDocumentV1,
  OuterClientAppearanceDocumentV1Schema,
} from "#local-state-host"

export const OuterAppearanceSettingsSurfaceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})

const OuterAppearanceSettingsDraftGenerationSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

export const OuterAppearanceSettingsDraftEditSchema = Schema.Union([
  Schema.TaggedStruct("appearance-selection", {
    appearance: ThemeSelectionSchema.fields.appearance,
  }),
  Schema.TaggedStruct("profile-selection", {
    appearance: ThemeAppearanceSchema,
    profileId: ThemeProfileIdSchema,
  }),
  Schema.TaggedStruct("presentation-replacement", {
    presentationPreferences: PresentationPreferencesSchema,
  }),
  Schema.TaggedStruct("user-profile-add", {
    profile: UserThemeProfileSchema,
  }),
  Schema.TaggedStruct("user-profile-replace", {
    profile: UserThemeProfileSchema,
  }),
  Schema.TaggedStruct("user-profile-delete", {
    profileId: UserThemeProfileIdSchema,
  }),
  Schema.TaggedStruct("canonical-reset", {}),
])
export type OuterAppearanceSettingsDraftEdit = Schema.Schema.Type<
  typeof OuterAppearanceSettingsDraftEditSchema
>

const OuterAppearanceSettingsDraftEditLogSchema = Schema.Array(
  OuterAppearanceSettingsDraftEditSchema,
)

export const OuterAppearanceSettingsApplyInputV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  baseGeneration: OuterAppearanceSettingsDraftGenerationSchema,
  draftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
  baseDocument: OuterClientAppearanceDocumentV1Schema,
  candidateDocument: OuterClientAppearanceDocumentV1Schema,
  conflicted: Schema.Boolean,
  selectedProfileId: Schema.NullOr(ThemeProfileIdSchema),
  edits: OuterAppearanceSettingsDraftEditLogSchema,
})
export type OuterAppearanceSettingsApplyInputV1 = Schema.Schema.Type<
  typeof OuterAppearanceSettingsApplyInputV1Schema
>

/** One edit committed straight to the appearance owner: the settings page's controls. */
export const AppearanceEditApplyInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  draftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
  candidateDocument: OuterClientAppearanceDocumentV1Schema,
  selectedProfileId: Schema.NullOr(ThemeProfileIdSchema),
  edit: OuterAppearanceSettingsDraftEditSchema,
})

const RebaseRequestSchema = Schema.TaggedStruct("rebase", {
  expectedDraftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
  expectedBaseGeneration: OuterAppearanceSettingsDraftGenerationSchema,
  latestDocument: OuterClientAppearanceDocumentV1Schema,
  edits: OuterAppearanceSettingsDraftEditLogSchema,
})

const RebaseResultSchema = Schema.Union([
  Schema.TaggedStruct("rebase-accepted", {
    expectedDraftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
    expectedBaseGeneration: OuterAppearanceSettingsDraftGenerationSchema,
    latestDocument: OuterClientAppearanceDocumentV1Schema,
    edits: OuterAppearanceSettingsDraftEditLogSchema,
    candidateDocument: OuterClientAppearanceDocumentV1Schema,
  }),
  Schema.TaggedStruct("rebase-refused", {
    expectedDraftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
    expectedBaseGeneration: OuterAppearanceSettingsDraftGenerationSchema,
    latestDocument: OuterClientAppearanceDocumentV1Schema,
    edits: OuterAppearanceSettingsDraftEditLogSchema,
  }),
])
type OuterAppearanceSettingsRebaseResult = Schema.Schema.Type<
  typeof RebaseResultSchema
>

const refusedRebase = (
  request: Schema.Schema.Type<typeof RebaseRequestSchema>,
): OuterAppearanceSettingsRebaseResult => ({
  _tag: "rebase-refused",
  expectedDraftGeneration: request.expectedDraftGeneration,
  expectedBaseGeneration: request.expectedBaseGeneration,
  latestDocument: request.latestDocument,
  edits: request.edits,
})

const acceptedRebase = (
  request: Schema.Schema.Type<typeof RebaseRequestSchema>,
  candidateDocument: OuterClientAppearanceDocumentV1,
): OuterAppearanceSettingsRebaseResult => ({
  _tag: "rebase-accepted",
  expectedDraftGeneration: request.expectedDraftGeneration,
  expectedBaseGeneration: request.expectedBaseGeneration,
  latestDocument: request.latestDocument,
  edits: request.edits,
  candidateDocument,
})

const replaceLibraryProfile = (
  document: OuterClientAppearanceDocumentV1,
  profile: UserThemeProfile,
) =>
  replaceThemeProfile({
    library: document.themeLibrary,
    selection: document.themeSelection,
    profileId: profile.id,
    profile: profile.profile,
  }).pipe(Effect.map((themeLibrary) => ({ ...document, themeLibrary })))

const addLibraryProfile = (
  document: OuterClientAppearanceDocumentV1,
  profile: UserThemeProfile,
) =>
  document.themeLibrary.profiles.some((entry) => entry.id === profile.id)
    ? Effect.fail("profile-id-conflict")
    : Schema.decodeUnknownEffect(ThemeLibrarySchema, {
        onExcessProperty: "error",
      })({
        version: 1,
        profiles: [...document.themeLibrary.profiles, profile].sort(
          compareUserThemeProfiles,
        ),
      }).pipe(Effect.map((themeLibrary) => ({ ...document, themeLibrary })))

const applyDraftEdit = (
  document: OuterClientAppearanceDocumentV1,
  edit: OuterAppearanceSettingsDraftEdit,
) => {
  switch (edit._tag) {
    case "appearance-selection":
      return Effect.succeed({
        ...document,
        themeSelection: {
          ...document.themeSelection,
          appearance: edit.appearance,
        },
      })
    case "profile-selection":
      return Effect.succeed({
        ...document,
        themeSelection: {
          ...document.themeSelection,
          ...(edit.appearance === "light"
            ? { lightProfileId: edit.profileId }
            : { darkProfileId: edit.profileId }),
        },
      })
    case "presentation-replacement":
      return Effect.succeed({
        ...document,
        presentationPreferences: edit.presentationPreferences,
      })
    case "user-profile-add":
      return addLibraryProfile(document, edit.profile)
    case "user-profile-replace":
      return replaceLibraryProfile(document, edit.profile)
    case "user-profile-delete":
      return deleteThemeProfile({
        library: document.themeLibrary,
        selection: document.themeSelection,
        profileId: edit.profileId,
      }).pipe(Effect.map((themeLibrary) => ({ ...document, themeLibrary })))
    case "canonical-reset":
      return Effect.succeed({
        ...document,
        themeLibrary: EMPTY_THEME_LIBRARY,
        themeSelection: DEFAULT_THEME_SELECTION,
        presentationPreferences: DEFAULT_PRESENTATION_PREFERENCES,
      })
  }
  return edit satisfies never
}

const replayOuterAppearanceSettingsEdits = (input: {
  readonly latestDocument: OuterClientAppearanceDocumentV1
  readonly edits: ReadonlyArray<OuterAppearanceSettingsDraftEdit>
}) =>
  Effect.gen(function* () {
    let candidate = input.latestDocument
    for (const edit of input.edits) {
      candidate = yield* applyDraftEdit(candidate, edit)
    }
    yield* validateThemeSelection({
      library: candidate.themeLibrary,
      selection: candidate.themeSelection,
    })
    return yield* Schema.decodeUnknownEffect(
      OuterClientAppearanceDocumentV1Schema,
      { onExcessProperty: "error" },
    )(candidate)
  })

const RebaseEventSchema = RebaseRequestSchema.pipe(
  Schema.decodeTo(RebaseResultSchema, {
    decode: SchemaGetter.transformEffect((request, options) =>
      replayOuterAppearanceSettingsEdits({
        latestDocument: request.latestDocument,
        edits: request.edits,
      }).pipe(
        Effect.match({
          onFailure: () => refusedRebase(request),
          onSuccess: (candidateDocument) =>
            acceptedRebase(request, candidateDocument),
        }),
        Effect.flatMap((result) =>
          Schema.encodeUnknownEffect(RebaseResultSchema)(result).pipe(
            Effect.mapError(
              () =>
                new SchemaIssue.InvalidValue(
                  { message: "Invalid appearance rebase result" },
                  result,
                  options,
                ),
            ),
          ),
        ),
      ),
    ),
    encode: SchemaGetter.transformEffect((encodedResult, options) =>
      Schema.decodeUnknownEffect(RebaseResultSchema)(encodedResult).pipe(
        Effect.flatMap((result) =>
          Schema.decodeUnknownEffect(RebaseRequestSchema)({
            _tag: "rebase",
            expectedDraftGeneration: result.expectedDraftGeneration,
            expectedBaseGeneration: result.expectedBaseGeneration,
            latestDocument: result.latestDocument,
            edits: result.edits,
          }).pipe(
            Effect.mapError(
              () =>
                new SchemaIssue.InvalidValue(
                  { message: "Invalid appearance rebase request" },
                  encodedResult,
                  options,
                ),
            ),
          ),
        ),
        Effect.mapError(
          () =>
            new SchemaIssue.InvalidValue(
              { message: "Invalid appearance rebase result" },
              encodedResult,
              options,
            ),
        ),
      ),
    ),
  }),
)

const RebaseReducerEventSchema = RebaseRequestSchema.pipe(
  Schema.decodeTo(RebaseRequestSchema, {
    decode: SchemaGetter.transformEffect((request, options) =>
      Schema.decodeUnknownEffect(RebaseEventSchema)(request).pipe(
        Effect.mapError(
          () =>
            new SchemaIssue.InvalidValue(
              { message: "Invalid appearance rebase request" },
              request,
              options,
            ),
        ),
        Effect.map((result) =>
          result._tag === "rebase-accepted"
            ? {
                ...request,
                latestDocument: result.candidateDocument,
                edits: [],
              }
            : request,
        ),
        Effect.flatMap((canonical) =>
          Schema.encodeUnknownEffect(RebaseRequestSchema)(canonical).pipe(
            Effect.mapError(
              () =>
                new SchemaIssue.InvalidValue(
                  { message: "Invalid canonical appearance rebase event" },
                  canonical,
                  options,
                ),
            ),
          ),
        ),
      ),
    ),
    encode: SchemaGetter.transformEffect((request, options) =>
      Schema.decodeUnknownEffect(RebaseRequestSchema)(request).pipe(
        Effect.mapError(
          () =>
            new SchemaIssue.InvalidValue(
              { message: "Invalid appearance rebase event" },
              request,
              options,
            ),
        ),
      ),
    ),
  }),
)

export const OuterAppearanceSettingsDraftEventSchema = Schema.Union([
  Schema.TaggedStruct("source-follow", {
    baseGeneration: OuterAppearanceSettingsDraftGenerationSchema,
    document: OuterClientAppearanceDocumentV1Schema,
  }),
  Schema.TaggedStruct("candidate-changed", {
    expectedDraftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
    candidateDocument: OuterClientAppearanceDocumentV1Schema,
    selectedProfileId: Schema.NullOr(ThemeProfileIdSchema),
    edit: OuterAppearanceSettingsDraftEditSchema,
  }),
  Schema.TaggedStruct("editor-selected", {
    expectedDraftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
    profileId: Schema.NullOr(ThemeProfileIdSchema),
  }),
  Schema.TaggedStruct("cancelled", {
    expectedDraftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
    baseGeneration: OuterAppearanceSettingsDraftGenerationSchema,
    document: OuterClientAppearanceDocumentV1Schema,
  }),
  Schema.TaggedStruct("apply-conflicted", {
    expectedDraftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
  }),
  Schema.TaggedStruct("apply-succeeded", {
    expectedDraftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
    baseGeneration: OuterAppearanceSettingsDraftGenerationSchema,
    document: OuterClientAppearanceDocumentV1Schema,
  }),
  RebaseReducerEventSchema,
])
export type OuterAppearanceSettingsDraftEvent = Schema.Schema.Type<
  typeof OuterAppearanceSettingsDraftEventSchema
>

export type OuterAppearanceSettingsDraftFollowEnvelope =
  | {
      readonly version: 1
      readonly _tag: "initial"
      readonly state: Schema.Codec.Encoded<
        typeof OuterAppearanceSettingsApplyInputV1Schema
      >
    }
  | {
      readonly version: 1
      readonly _tag: "event"
      readonly event: Schema.Codec.Encoded<
        typeof OuterAppearanceSettingsDraftEventSchema
      >
    }

export const OuterAppearanceSettingsPreviewStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  appearance: ThemeAppearanceSchema,
})
export const OuterAppearanceSettingsPreviewEventSchema = Schema.TaggedStruct(
  "appearance-changed",
  { appearance: ThemeAppearanceSchema },
)

const DraftGenerationInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  draftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
})
const ProfileInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  draftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
  profileId: ThemeProfileIdSchema,
})

export const AppearanceProfileCopyInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  draftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
  sourceProfileId: ThemeProfileIdSchema,
  name: ThemeProfileNameSchema,
})
export const AppearanceProfileImportInputSchema = DraftGenerationInputSchema
export const AppearanceProfileEditInputSchema = ProfileInputSchema
export const AppearanceApplyInputSchema =
  OuterAppearanceSettingsApplyInputV1Schema
export const AppearanceCancelInputSchema = DraftGenerationInputSchema
export const AppearanceResetInputSchema = DraftGenerationInputSchema
export const AppearanceProfileDeleteInputSchema = ProfileInputSchema
export const AppearanceProfileExportInputSchema = ProfileInputSchema

export const AppearanceProfileSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  profileId: UserThemeProfileIdSchema,
  draftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
})
export const AppearanceDraftSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  draftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
})
export const AppearanceEditSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  profileId: ThemeProfileIdSchema,
  draftGeneration: OuterAppearanceSettingsDraftGenerationSchema,
})
export const AppearanceApplySuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  documentRevision: OuterAppearanceSettingsDraftGenerationSchema,
})
export const AppearanceTransferSuccessSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("cancelled"),
  }),
  Schema.Struct({ version: Schema.Literal(1), _tag: Schema.Literal("saved") }),
])

export const AppearanceActionFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("appearance-action-failure"),
  reason: Schema.Literals([
    "stale-draft",
    "profile-not-found",
    "invalid-profile",
    "uuid-unavailable",
    "transfer-unavailable",
    "bundled-profile-immutable",
    "appearance-conflict",
    "persistence-unavailable",
    "invalid-document",
    "profile-active",
  ]),
  redacted: Schema.Literal(true),
})
export type AppearanceActionFailure = Schema.Schema.Type<
  typeof AppearanceActionFailureSchema
>

export const AppearanceActionDiagnosticsSchema = Schema.Struct({
  redacted: Schema.Literal(true),
})
export const AppearanceActionFailurePresentationSchema = Schema.Struct({
  version: Schema.Literal(1),
  reason: AppearanceActionFailureSchema.fields.reason,
})

export const OuterAppearanceSettingsSemanticObservationSchema = Schema.Struct({
  version: Schema.Literal(1),
  readiness: Schema.Literals(["pending", "ready", "non-ready"]),
  documentRevision: Schema.NullOr(OuterAppearanceSettingsDraftGenerationSchema),
  dirty: Schema.Boolean,
  conflicted: Schema.Boolean,
  selectedAppearance: ThemeSelectionSchema.fields.appearance,
  lightProfileId: ThemeProfileIdSchema,
  darkProfileId: ThemeProfileIdSchema,
  userProfileCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  previewAppearance: ThemeAppearanceSchema,
  editorWarnings: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  editorErrors: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  transfer: Schema.Literals(["idle", "selecting", "saving", "failed"]),
})

export const OuterAppearanceSettingsFixtureDataSchema = Schema.Struct({
  version: Schema.Literal(1),
  themeLibrary: ThemeLibrarySchema,
  themeSelection: ThemeSelectionSchema,
  presentationPreferences: PresentationPreferencesSchema,
})

export const OuterAppearanceSettingsSurfaceId = "outer.appearance-settings"
