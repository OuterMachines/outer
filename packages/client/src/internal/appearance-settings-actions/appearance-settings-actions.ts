import { Action, ViewState } from "@outer/constellation"
import {
  DEFAULT_PRESENTATION_PREFERENCES,
  DEFAULT_THEME_SELECTION,
  EMPTY_THEME_LIBRARY,
  ThemeLibrarySchema,
  type UserThemeProfile,
  compareUserThemeProfiles,
  copyThemeProfile,
  deleteThemeProfile,
  validateThemeSelection,
} from "@outer/design-contract"
import { Effect, Schema } from "effect"

import { OuterClientAppearanceTransferHost } from "#appearance-transfer-host"
import {
  AppearanceActionDiagnosticsSchema,
  type AppearanceActionFailure,
  AppearanceActionFailurePresentationSchema,
  AppearanceActionFailureSchema,
  AppearanceApplyInputSchema,
  AppearanceApplySuccessSchema,
  AppearanceEditApplyInputSchema,
  AppearanceCancelInputSchema,
  AppearanceDraftSuccessSchema,
  AppearanceEditSuccessSchema,
  AppearanceProfileCopyInputSchema,
  AppearanceProfileDeleteInputSchema,
  AppearanceProfileEditInputSchema,
  AppearanceProfileExportInputSchema,
  AppearanceProfileImportInputSchema,
  AppearanceProfileSuccessSchema,
  AppearanceResetInputSchema,
  AppearanceTransferSuccessSchema,
  type OuterAppearanceSettingsApplyInputV1,
  type OuterAppearanceSettingsDraftEdit,
  type OuterAppearanceSettingsDraftEvent,
  OuterAppearanceSettingsDraftEventSchema,
  OuterAppearanceSettingsPreviewEventSchema,
  OuterAppearanceSettingsPreviewStateSchema,
} from "#internal/appearance-settings-contract"
import {
  OuterClientAppearanceSettingsOwner,
  type OuterClientAppearanceSettingsOwnerService,
} from "#internal/appearance-settings-owner"
import { OuterClientAppearanceDocumentV1Schema } from "#local-state-host"

const actionFailure = (
  reason: AppearanceActionFailure["reason"],
): AppearanceActionFailure =>
  Object.freeze({
    version: 1,
    _tag: "appearance-action-failure",
    reason,
    redacted: true,
  })

const decodeProfileSuccess = Schema.decodeUnknownSync(
  AppearanceProfileSuccessSchema,
  { onExcessProperty: "error" },
)
const decodeEditSuccess = Schema.decodeUnknownSync(
  AppearanceEditSuccessSchema,
  {
    onExcessProperty: "error",
  },
)
const decodeDraftSuccess = Schema.decodeUnknownSync(
  AppearanceDraftSuccessSchema,
  { onExcessProperty: "error" },
)
const decodeApplySuccess = Schema.decodeUnknownSync(
  AppearanceApplySuccessSchema,
  { onExcessProperty: "error" },
)
const encodeApplyInput = Schema.encodeSync(AppearanceApplyInputSchema)
const encodeAppearanceDocument = Schema.encodeSync(
  OuterClientAppearanceDocumentV1Schema,
)
const decodePreviewState = Schema.decodeUnknownSync(
  OuterAppearanceSettingsPreviewStateSchema,
  { onExcessProperty: "error" },
)
const settingsOwnerRequirements: readonly [
  typeof OuterClientAppearanceSettingsOwner,
] = [OuterClientAppearanceSettingsOwner]

const draftInitial = {
  requires: settingsOwnerRequirements,
  follow: Effect.gen(function* () {
    const owner = yield* OuterClientAppearanceSettingsOwner
    return yield* owner.followDraft
  }),
}

interface AppearancePreviewInitial {
  readonly requires: typeof settingsOwnerRequirements
  readonly acquire: Effect.Effect<
    { readonly version: 1; readonly appearance: "light" | "dark" },
    never,
    OuterClientAppearanceSettingsOwner
  >
}

const previewInitial: AppearancePreviewInitial = {
  requires: settingsOwnerRequirements,
  acquire: Effect.gen(function* () {
    const owner = yield* OuterClientAppearanceSettingsOwner
    const current = yield* owner.current
    return decodePreviewState({
      version: 1,
      appearance:
        current.document.themeSelection.appearance === "dark"
          ? "dark"
          : "light",
    })
  }).pipe(Effect.orDie),
}

interface AppearanceActionDiagnostics {
  readonly codec: typeof AppearanceActionDiagnosticsSchema
  readonly map: () => typeof AppearanceActionDiagnosticsSchema.Type
}

const diagnostics: AppearanceActionDiagnostics = {
  codec: AppearanceActionDiagnosticsSchema,
  map: () => ({ redacted: true }),
}
interface AppearanceActionFailurePresentation {
  readonly codec: typeof AppearanceActionFailurePresentationSchema
  readonly map: (
    failure: AppearanceActionFailure,
  ) => typeof AppearanceActionFailurePresentationSchema.Type
}

const failurePresentation: AppearanceActionFailurePresentation = {
  codec: AppearanceActionFailurePresentationSchema,
  map: (failure: AppearanceActionFailure) => ({
    version: 1,
    reason: failure.reason,
  }),
}

const nextGeneration = (draft: OuterAppearanceSettingsApplyInputV1) =>
  draft.draftGeneration === Number.MAX_SAFE_INTEGER
    ? Effect.fail(actionFailure("stale-draft"))
    : Effect.succeed(draft.draftGeneration + 1)

const requireGeneration = (
  draft: OuterAppearanceSettingsApplyInputV1,
  generation: number,
) =>
  draft.draftGeneration === generation
    ? Effect.void
    : Effect.fail(actionFailure("stale-draft"))

const requireExactDraft = (
  draft: OuterAppearanceSettingsApplyInputV1,
  input: OuterAppearanceSettingsApplyInputV1,
) =>
  JSON.stringify(encodeApplyInput(draft)) ===
  JSON.stringify(encodeApplyInput(input))
    ? Effect.void
    : Effect.fail(actionFailure("stale-draft"))

const replaceDraft = (
  draft: OuterAppearanceSettingsApplyInputV1,
  input: {
    readonly candidateDocument: OuterAppearanceSettingsApplyInputV1["candidateDocument"]
    readonly selectedProfileId: OuterAppearanceSettingsApplyInputV1["selectedProfileId"]
    readonly edit: OuterAppearanceSettingsDraftEdit
  },
) =>
  Effect.gen(function* () {
    const draftGeneration = yield* nextGeneration(draft)
    const value = Schema.decodeUnknownSync(AppearanceApplyInputSchema, {
      onExcessProperty: "error",
    })({
      ...draft,
      candidateDocument: input.candidateDocument,
      selectedProfileId: input.selectedProfileId,
      edits: [...draft.edits, input.edit],
      draftGeneration,
    })
    yield* ViewState.transition(OuterAppearanceSettingsDraftViewState, {
      _tag: "candidate-changed",
      expectedDraftGeneration: draft.draftGeneration,
      candidateDocument: input.candidateDocument,
      selectedProfileId: input.selectedProfileId,
      edit: input.edit,
    })
    return value
  })

const requireProfile = (
  draft: OuterAppearanceSettingsApplyInputV1,
  profileId: string,
) => {
  if (
    profileId === "outer.default.light" ||
    profileId === "outer.default.dark"
  ) {
    return undefined
  }
  return draft.candidateDocument.themeLibrary.profiles.find(
    (entry) => entry.id === profileId,
  )?.profile
}

const acknowledgesSourceFirstConflict = (
  state: OuterAppearanceSettingsApplyInputV1,
  event: Extract<
    OuterAppearanceSettingsDraftEvent,
    { readonly _tag: "apply-succeeded" }
  >,
) =>
  state.conflicted &&
  state.edits.length > 0 &&
  state.baseGeneration === event.baseGeneration &&
  state.draftGeneration === event.expectedDraftGeneration + 1 &&
  state.baseDocument.revision === event.document.revision &&
  JSON.stringify(encodeAppearanceDocument(state.baseDocument)) ===
    JSON.stringify(encodeAppearanceDocument(event.document)) &&
  state.candidateDocument.revision < Number.MAX_SAFE_INTEGER &&
  event.document.revision === state.candidateDocument.revision + 1 &&
  JSON.stringify(
    encodeAppearanceDocument({
      ...state.candidateDocument,
      revision: event.document.revision,
    }),
  ) === JSON.stringify(encodeAppearanceDocument(event.document))

const reduceOuterAppearanceSettingsDraft = (
  state: OuterAppearanceSettingsApplyInputV1,
  event: OuterAppearanceSettingsDraftEvent,
): OuterAppearanceSettingsApplyInputV1 => {
  switch (event._tag) {
    case "source-follow": {
      if (
        event.baseGeneration <= state.baseGeneration ||
        state.draftGeneration === Number.MAX_SAFE_INTEGER
      ) {
        return state
      }
      const clean = state.edits.length === 0
      return {
        ...state,
        baseGeneration: event.baseGeneration,
        draftGeneration: state.draftGeneration + 1,
        baseDocument: event.document,
        candidateDocument: clean ? event.document : state.candidateDocument,
        conflicted: !clean,
        selectedProfileId: clean ? null : state.selectedProfileId,
        edits: clean ? [] : state.edits,
      }
    }
    case "candidate-changed":
      if (
        event.expectedDraftGeneration !== state.draftGeneration ||
        state.draftGeneration === Number.MAX_SAFE_INTEGER
      ) {
        return state
      }
      return {
        ...state,
        draftGeneration: state.draftGeneration + 1,
        candidateDocument: event.candidateDocument,
        selectedProfileId: event.selectedProfileId,
        edits: [...state.edits, event.edit],
      }
    case "editor-selected":
      if (
        event.expectedDraftGeneration !== state.draftGeneration ||
        state.draftGeneration === Number.MAX_SAFE_INTEGER
      ) {
        return state
      }
      return {
        ...state,
        draftGeneration: state.draftGeneration + 1,
        selectedProfileId: event.profileId,
      }
    case "cancelled":
      if (
        event.expectedDraftGeneration !== state.draftGeneration ||
        state.draftGeneration === Number.MAX_SAFE_INTEGER
      ) {
        return state
      }
      return {
        ...state,
        baseGeneration: event.baseGeneration,
        draftGeneration: state.draftGeneration + 1,
        baseDocument: event.document,
        candidateDocument: event.document,
        conflicted: false,
        selectedProfileId: null,
        edits: [],
      }
    case "apply-succeeded": {
      const sourceFirst = acknowledgesSourceFirstConflict(state, event)
      if (
        (event.expectedDraftGeneration !== state.draftGeneration &&
          !sourceFirst) ||
        state.draftGeneration === Number.MAX_SAFE_INTEGER
      ) {
        return state
      }
      return {
        ...state,
        baseGeneration: event.baseGeneration,
        draftGeneration: sourceFirst
          ? state.draftGeneration
          : state.draftGeneration + 1,
        baseDocument: event.document,
        candidateDocument: event.document,
        conflicted: false,
        selectedProfileId: null,
        edits: [],
      }
    }
    case "apply-conflicted":
      if (
        event.expectedDraftGeneration !== state.draftGeneration ||
        state.draftGeneration === Number.MAX_SAFE_INTEGER
      ) {
        return state
      }
      return {
        ...state,
        draftGeneration: state.draftGeneration + 1,
        conflicted: true,
      }
    case "rebase": {
      if (
        event.expectedDraftGeneration !== state.draftGeneration ||
        event.expectedBaseGeneration !== state.baseGeneration ||
        !state.conflicted ||
        state.draftGeneration === Number.MAX_SAFE_INTEGER
      ) {
        return state
      }
      if (event.edits.length !== 0) return state
      return {
        ...state,
        draftGeneration: state.draftGeneration + 1,
        candidateDocument: event.latestDocument,
        conflicted: false,
        selectedProfileId: null,
        edits: [],
      }
    }
  }
  return event satisfies never
}

export const OuterAppearanceSettingsDraftViewState = ViewState.define({
  id: "outer.appearance-settings.draft",
  scope: "surface",
  state: AppearanceApplyInputSchema,
  event: OuterAppearanceSettingsDraftEventSchema,
  initial: draftInitial,
  reduce: reduceOuterAppearanceSettingsDraft,
})

export const OuterAppearanceSettingsPreviewViewState = ViewState.define({
  id: "outer.appearance-settings.preview",
  scope: "surface",
  state: OuterAppearanceSettingsPreviewStateSchema,
  event: OuterAppearanceSettingsPreviewEventSchema,
  initial: previewInitial,
  reduce: (state, event) => ({
    version: state.version,
    appearance: event.appearance,
  }),
})

const AppearanceProfileCopyAction = Action.define({
  id: "appearance.profile.copy",
  input: AppearanceProfileCopyInputSchema,
  success: AppearanceProfileSuccessSchema,
  failure: AppearanceActionFailureSchema,
  requires: [OuterClientAppearanceSettingsOwner],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      const owner = yield* OuterClientAppearanceSettingsOwner
      const draft = yield* ViewState.read(OuterAppearanceSettingsDraftViewState)
      yield* requireGeneration(draft, input.draftGeneration)
      const profileId = yield* owner.allocateThemeProfileId.pipe(
        Effect.mapError(() => actionFailure("uuid-unavailable")),
      )
      const themeLibrary = yield* copyThemeProfile({
        library: draft.candidateDocument.themeLibrary,
        sourceProfileId: input.sourceProfileId,
        newProfileId: profileId,
        name: input.name,
      }).pipe(Effect.mapError(() => actionFailure("invalid-profile")))
      const added = themeLibrary.profiles.find(
        (entry) => entry.id === profileId,
      )
      if (added === undefined)
        return yield* Effect.fail(actionFailure("invalid-profile"))
      const next = yield* replaceDraft(draft, {
        candidateDocument: { ...draft.candidateDocument, themeLibrary },
        selectedProfileId: profileId,
        edit: { _tag: "user-profile-add", profile: added },
      })
      return decodeProfileSuccess({
        version: 1,
        profileId,
        draftGeneration: next.draftGeneration,
      })
    }),
})

const AppearanceProfileImportAction = Action.define({
  id: "appearance.profile.import",
  input: AppearanceProfileImportInputSchema,
  success: Schema.Union([
    Schema.Struct({
      version: Schema.Literal(1),
      _tag: Schema.Literal("cancelled"),
    }),
    AppearanceProfileSuccessSchema,
  ]),
  failure: AppearanceActionFailureSchema,
  requires: [
    OuterClientAppearanceSettingsOwner,
    OuterClientAppearanceTransferHost,
  ],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      const owner = yield* OuterClientAppearanceSettingsOwner
      const transfer = yield* OuterClientAppearanceTransferHost
      const draft = yield* ViewState.read(OuterAppearanceSettingsDraftViewState)
      yield* requireGeneration(draft, input.draftGeneration)
      const selected = yield* transfer.importThemeProfile.pipe(
        Effect.mapError(() => actionFailure("transfer-unavailable")),
      )
      if (selected._tag === "cancelled") return selected
      const profileId = yield* owner.allocateThemeProfileId.pipe(
        Effect.mapError(() => actionFailure("uuid-unavailable")),
      )
      const importedProfile: UserThemeProfile = {
        id: profileId,
        origin: { kind: "import" },
        profile: selected.profile,
      }
      const themeLibrary = yield* Schema.decodeUnknownEffect(
        ThemeLibrarySchema,
        { onExcessProperty: "error" },
      )({
        version: 1,
        profiles: [
          ...draft.candidateDocument.themeLibrary.profiles,
          importedProfile,
        ].sort(compareUserThemeProfiles),
      }).pipe(Effect.mapError(() => actionFailure("invalid-profile")))
      const next = yield* replaceDraft(draft, {
        candidateDocument: { ...draft.candidateDocument, themeLibrary },
        selectedProfileId: profileId,
        edit: { _tag: "user-profile-add", profile: importedProfile },
      })
      return decodeProfileSuccess({
        version: 1,
        profileId,
        draftGeneration: next.draftGeneration,
      })
    }),
})

const AppearanceProfileEditAction = Action.define({
  id: "appearance.profile.edit",
  input: AppearanceProfileEditInputSchema,
  success: AppearanceEditSuccessSchema,
  failure: AppearanceActionFailureSchema,
  requires: [],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      const draft = yield* ViewState.read(OuterAppearanceSettingsDraftViewState)
      yield* requireGeneration(draft, input.draftGeneration)
      if (
        input.profileId === "outer.default.light" ||
        input.profileId === "outer.default.dark"
      ) {
        return yield* Effect.fail(actionFailure("bundled-profile-immutable"))
      }
      if (requireProfile(draft, input.profileId) === undefined) {
        return yield* Effect.fail(actionFailure("profile-not-found"))
      }
      const draftGeneration = yield* nextGeneration(draft)
      yield* ViewState.transition(OuterAppearanceSettingsDraftViewState, {
        _tag: "editor-selected",
        expectedDraftGeneration: draft.draftGeneration,
        profileId: input.profileId,
      })
      return decodeEditSuccess({
        version: 1,
        profileId: input.profileId,
        draftGeneration,
      })
    }),
})

const commitAppearanceApplyDraft = (
  draft: OuterAppearanceSettingsApplyInputV1,
  owner: Pick<
    OuterClientAppearanceSettingsOwnerService,
    "compareAndSetAppearance"
  >,
) =>
  Effect.gen(function* () {
    if (draft.conflicted)
      return yield* Effect.fail(actionFailure("appearance-conflict"))
    if (draft.baseGeneration === Number.MAX_SAFE_INTEGER)
      return yield* Effect.fail(actionFailure("stale-draft"))
    yield* validateThemeSelection({
      library: draft.candidateDocument.themeLibrary,
      selection: draft.candidateDocument.themeSelection,
    }).pipe(Effect.mapError(() => actionFailure("invalid-document")))
    const nextDocument = Schema.decodeUnknownSync(
      OuterClientAppearanceDocumentV1Schema,
      { onExcessProperty: "error" },
    )({
      ...draft.candidateDocument,
      revision: draft.baseDocument.revision + 1,
    })
    return yield* owner
      .compareAndSetAppearance({
        version: 1,
        expected: {
          version: 1,
          _tag: "present",
          document: draft.baseDocument,
        },
        next: nextDocument,
      })
      .pipe(Effect.mapError(() => actionFailure("persistence-unavailable")))
  })

const AppearanceApplyAction = Action.define({
  id: "appearance.apply",
  input: AppearanceApplyInputSchema,
  success: AppearanceApplySuccessSchema,
  failure: AppearanceActionFailureSchema,
  requires: [OuterClientAppearanceSettingsOwner],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      const owner = yield* OuterClientAppearanceSettingsOwner
      const draft = yield* ViewState.read(OuterAppearanceSettingsDraftViewState)
      yield* requireGeneration(draft, input.draftGeneration)
      yield* requireExactDraft(draft, input)
      const committed = yield* commitAppearanceApplyDraft(draft, owner)
      if (committed._tag === "conflict") {
        yield* ViewState.transition(OuterAppearanceSettingsDraftViewState, {
          _tag: "apply-conflicted",
          expectedDraftGeneration: draft.draftGeneration,
        })
        return yield* Effect.fail(actionFailure("appearance-conflict"))
      }
      yield* ViewState.transition(OuterAppearanceSettingsDraftViewState, {
        _tag: "apply-succeeded",
        expectedDraftGeneration: draft.draftGeneration,
        baseGeneration: draft.baseGeneration + 1,
        document: committed.document,
      })
      return decodeApplySuccess({
        version: 1,
        documentRevision: committed.document.revision,
      })
    }),
})

/**
 * Records one edit on the draft and applies the result at once, so the
 * settings page's controls take effect on press without a separate apply.
 */
export const AppearanceEditApplyAction = Action.define({
  id: "appearance.edit-apply",
  input: AppearanceEditApplyInputSchema,
  success: AppearanceApplySuccessSchema,
  failure: AppearanceActionFailureSchema,
  requires: [OuterClientAppearanceSettingsOwner],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      const owner = yield* OuterClientAppearanceSettingsOwner
      const before = yield* ViewState.read(
        OuterAppearanceSettingsDraftViewState,
      )
      yield* requireGeneration(before, input.draftGeneration)
      yield* ViewState.transition(OuterAppearanceSettingsDraftViewState, {
        _tag: "candidate-changed",
        expectedDraftGeneration: before.draftGeneration,
        candidateDocument: input.candidateDocument,
        selectedProfileId: input.selectedProfileId,
        edit: input.edit,
      })
      const draft = yield* ViewState.read(OuterAppearanceSettingsDraftViewState)
      const committed = yield* commitAppearanceApplyDraft(draft, owner)
      if (committed._tag === "conflict") {
        yield* ViewState.transition(OuterAppearanceSettingsDraftViewState, {
          _tag: "apply-conflicted",
          expectedDraftGeneration: draft.draftGeneration,
        })
        return yield* Effect.fail(actionFailure("appearance-conflict"))
      }
      yield* ViewState.transition(OuterAppearanceSettingsDraftViewState, {
        _tag: "apply-succeeded",
        expectedDraftGeneration: draft.draftGeneration,
        baseGeneration: draft.baseGeneration + 1,
        document: committed.document,
      })
      return decodeApplySuccess({
        version: 1,
        documentRevision: committed.document.revision,
      })
    }),
})

const AppearanceCancelAction = Action.define({
  id: "appearance.cancel",
  input: AppearanceCancelInputSchema,
  success: AppearanceDraftSuccessSchema,
  failure: AppearanceActionFailureSchema,
  requires: [OuterClientAppearanceSettingsOwner],
  concurrency: { policy: "replace" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      const owner = yield* OuterClientAppearanceSettingsOwner
      const draft = yield* ViewState.read(OuterAppearanceSettingsDraftViewState)
      yield* requireGeneration(draft, input.draftGeneration)
      const current = yield* owner.current.pipe(
        Effect.mapError(() => actionFailure("persistence-unavailable")),
      )
      const draftGeneration = yield* nextGeneration(draft)
      yield* ViewState.transition(OuterAppearanceSettingsDraftViewState, {
        _tag: "cancelled",
        expectedDraftGeneration: draft.draftGeneration,
        baseGeneration: current.generation,
        document: current.document,
      })
      return decodeDraftSuccess({
        version: 1,
        draftGeneration,
      })
    }),
})

const AppearanceResetAction = Action.define({
  id: "appearance.reset",
  input: AppearanceResetInputSchema,
  success: AppearanceDraftSuccessSchema,
  failure: AppearanceActionFailureSchema,
  requires: [],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      const draft = yield* ViewState.read(OuterAppearanceSettingsDraftViewState)
      yield* requireGeneration(draft, input.draftGeneration)
      const next = yield* replaceDraft(draft, {
        candidateDocument: {
          ...draft.candidateDocument,
          themeLibrary: EMPTY_THEME_LIBRARY,
          themeSelection: DEFAULT_THEME_SELECTION,
          presentationPreferences: DEFAULT_PRESENTATION_PREFERENCES,
        },
        selectedProfileId: null,
        edit: { _tag: "canonical-reset" },
      })
      return decodeDraftSuccess({
        version: 1,
        draftGeneration: next.draftGeneration,
      })
    }),
})

const AppearanceProfileDeleteAction = Action.define({
  id: "appearance.profile.delete",
  input: AppearanceProfileDeleteInputSchema,
  success: AppearanceDraftSuccessSchema,
  failure: AppearanceActionFailureSchema,
  requires: [],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      const draft = yield* ViewState.read(OuterAppearanceSettingsDraftViewState)
      yield* requireGeneration(draft, input.draftGeneration)
      const removed = draft.candidateDocument.themeLibrary.profiles.find(
        (entry) => entry.id === input.profileId,
      )
      const themeLibrary = yield* deleteThemeProfile({
        library: draft.candidateDocument.themeLibrary,
        selection: draft.candidateDocument.themeSelection,
        profileId: input.profileId,
      }).pipe(
        Effect.mapError((error) =>
          actionFailure(
            error._tag === "ProfileSelected"
              ? "profile-active"
              : error._tag === "BundledProfileImmutable"
                ? "bundled-profile-immutable"
                : "profile-not-found",
          ),
        ),
      )
      const next = yield* replaceDraft(draft, {
        candidateDocument: { ...draft.candidateDocument, themeLibrary },
        selectedProfileId: null,
        edit: {
          _tag: "user-profile-delete",
          profileId:
            removed === undefined
              ? yield* Effect.fail(actionFailure("profile-not-found"))
              : removed.id,
        },
      })
      return decodeDraftSuccess({
        version: 1,
        draftGeneration: next.draftGeneration,
      })
    }),
})

const AppearanceProfileExportAction = Action.define({
  id: "appearance.profile.export",
  input: AppearanceProfileExportInputSchema,
  success: AppearanceTransferSuccessSchema,
  failure: AppearanceActionFailureSchema,
  requires: [OuterClientAppearanceTransferHost],
  concurrency: { policy: "drop-while-running" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      const transfer = yield* OuterClientAppearanceTransferHost
      const draft = yield* ViewState.read(OuterAppearanceSettingsDraftViewState)
      yield* requireGeneration(draft, input.draftGeneration)
      const profile = requireProfile(draft, input.profileId)
      if (profile === undefined)
        return yield* Effect.fail(actionFailure("profile-not-found"))
      return yield* transfer
        .exportThemeProfile({ version: 1, profile })
        .pipe(Effect.mapError(() => actionFailure("transfer-unavailable")))
    }),
})

export const OuterAppearanceSettingsActions = Object.freeze([
  AppearanceProfileCopyAction,
  AppearanceProfileImportAction,
  AppearanceProfileEditAction,
  AppearanceApplyAction,
  AppearanceCancelAction,
  AppearanceResetAction,
  AppearanceProfileDeleteAction,
  AppearanceProfileExportAction,
  AppearanceEditApplyAction,
])
