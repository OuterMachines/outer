import { Effect, Schema } from "effect"

import { BUNDLED_THEME_CATALOG_V2 } from "#bundled-theme-catalog"
import {
  BundledProfileImmutable,
  type BundledThemeProfileId,
  DEFAULT_THEME_SELECTION,
  EMPTY_THEME_LIBRARY,
  InvalidThemeSelection,
  ProfileAppearanceMismatch,
  ProfileHasNoResetTarget,
  ProfileIdConflict,
  ProfileNotFound,
  ProfileSelected,
  type ThemeLibrary,
  ThemeLibrarySchema,
  type ThemeProfileId,
  ThemeProfileIdSchema,
  type ThemeSelection,
  ThemeSelectionSchema,
  type UserThemeProfile,
  type UserThemeProfileId,
  UserThemeProfileIdSchema,
  bundledThemeProfileAppearance,
  compareUserThemeProfiles,
} from "#contracts/theme-library"
import {
  type ThemeProfile,
  type ThemeProfileName,
  ThemeProfileNameSchema,
  ThemeProfileSchema,
  type ThemeSemanticInputsV1,
  ThemeSemanticInputsV1Schema,
} from "#contracts/theme-profile"

const strictDecodeOptions = { onExcessProperty: "error" as const }

const decodeLibraryEffect = Schema.decodeUnknownEffect(
  ThemeLibrarySchema,
  strictDecodeOptions,
)
const decodeSelectionEffect = Schema.decodeUnknownEffect(
  ThemeSelectionSchema,
  strictDecodeOptions,
)
const decodeProfileEffect = Schema.decodeUnknownEffect(
  ThemeProfileSchema,
  strictDecodeOptions,
)
const decodeProfileNameEffect = Schema.decodeUnknownEffect(
  ThemeProfileNameSchema,
  strictDecodeOptions,
)
const decodeInputsEffect = Schema.decodeUnknownEffect(
  ThemeSemanticInputsV1Schema,
  strictDecodeOptions,
)
const decodeProfileIdEffect = Schema.decodeUnknownEffect(
  ThemeProfileIdSchema,
  strictDecodeOptions,
)
const decodeUserProfileIdEffect = Schema.decodeUnknownEffect(
  UserThemeProfileIdSchema,
  strictDecodeOptions,
)

function orderedLibrary(profiles: ReadonlyArray<UserThemeProfile>) {
  return decodeLibraryEffect({
    version: 1,
    profiles: [...profiles].sort(compareUserThemeProfiles),
  })
}

function findUserProfile(
  library: ThemeLibrary,
  profileId: UserThemeProfileId,
): UserThemeProfile | undefined {
  return library.profiles.find((entry) => entry.id === profileId)
}

function findBundledProfile(profileId: BundledThemeProfileId) {
  return BUNDLED_THEME_CATALOG_V2.profiles.find(
    (entry) => entry.id === profileId,
  )!.profile
}

function isBundledProfileId(
  profileId: ThemeProfileId,
): profileId is BundledThemeProfileId {
  return (
    profileId === "outer.default.light" || profileId === "outer.default.dark"
  )
}

function profileAppearance(
  library: ThemeLibrary,
  profileId: ThemeProfileId,
): ThemeProfile["appearance"] | undefined {
  return isBundledProfileId(profileId)
    ? bundledThemeProfileAppearance(profileId)
    : findUserProfile(library, profileId)?.profile.appearance
}

export function validateThemeSelection(input: {
  readonly library: ThemeLibrary
  readonly selection: ThemeSelection
}) {
  return Effect.gen(function* () {
    const library = yield* decodeLibraryEffect(input.library)
    const selection = yield* decodeSelectionEffect(input.selection)
    const lightAppearance = profileAppearance(library, selection.lightProfileId)
    if (lightAppearance === undefined) {
      return yield* new InvalidThemeSelection({
        reason: "light-profile-not-found",
        profileId: selection.lightProfileId,
      })
    }
    if (lightAppearance !== "light") {
      return yield* new InvalidThemeSelection({
        reason: "light-profile-appearance",
        profileId: selection.lightProfileId,
      })
    }
    const darkAppearance = profileAppearance(library, selection.darkProfileId)
    if (darkAppearance === undefined) {
      return yield* new InvalidThemeSelection({
        reason: "dark-profile-not-found",
        profileId: selection.darkProfileId,
      })
    }
    if (darkAppearance !== "dark") {
      return yield* new InvalidThemeSelection({
        reason: "dark-profile-appearance",
        profileId: selection.darkProfileId,
      })
    }
    return selection
  })
}

export function copyThemeProfile(input: {
  readonly library: ThemeLibrary
  readonly sourceProfileId: ThemeProfileId
  readonly newProfileId: UserThemeProfileId
  readonly name: ThemeProfileName
}) {
  return Effect.gen(function* () {
    const library = yield* decodeLibraryEffect(input.library)
    const newProfileId = yield* decodeUserProfileIdEffect(input.newProfileId)
    const name = yield* decodeProfileNameEffect(input.name)
    if (findUserProfile(library, newProfileId)) {
      return yield* new ProfileIdConflict({ profileId: newProfileId })
    }

    const sourceId = yield* decodeProfileIdEffect(input.sourceProfileId)
    const source = isBundledProfileId(sourceId)
      ? findBundledProfile(sourceId)
      : findUserProfile(library, sourceId)?.profile
    if (!source) return yield* new ProfileNotFound({ profileId: sourceId })

    return yield* orderedLibrary([
      ...library.profiles,
      {
        id: newProfileId,
        origin: isBundledProfileId(sourceId)
          ? { kind: "bundled-copy", sourceProfileId: sourceId }
          : { kind: "user-copy" },
        profile: { ...source, name },
      },
    ])
  })
}

export function renameThemeProfile(input: {
  readonly library: ThemeLibrary
  readonly profileId: ThemeProfileId
  readonly name: ThemeProfileName
}) {
  return Effect.gen(function* () {
    const library = yield* decodeLibraryEffect(input.library)
    const profileId = yield* decodeProfileIdEffect(input.profileId)
    if (isBundledProfileId(profileId)) {
      return yield* new BundledProfileImmutable({ profileId })
    }
    const profile = findUserProfile(library, profileId)
    if (!profile) return yield* new ProfileNotFound({ profileId })
    const name = yield* decodeProfileNameEffect(input.name)
    return yield* orderedLibrary(
      library.profiles.map((entry) =>
        entry.id === profileId
          ? { ...entry, profile: { ...entry.profile, name } }
          : entry,
      ),
    )
  })
}

export function editThemeProfile(input: {
  readonly library: ThemeLibrary
  readonly profileId: ThemeProfileId
  readonly inputs: ThemeSemanticInputsV1
}) {
  return Effect.gen(function* () {
    const library = yield* decodeLibraryEffect(input.library)
    const profileId = yield* decodeProfileIdEffect(input.profileId)
    if (isBundledProfileId(profileId)) {
      return yield* new BundledProfileImmutable({ profileId })
    }
    const profile = findUserProfile(library, profileId)
    if (!profile) return yield* new ProfileNotFound({ profileId })
    const inputs = yield* decodeInputsEffect(input.inputs)
    return yield* orderedLibrary(
      library.profiles.map((entry) =>
        entry.id === profileId
          ? { ...entry, profile: { ...entry.profile, inputs } }
          : entry,
      ),
    )
  })
}

export function replaceThemeProfile(input: {
  readonly library: ThemeLibrary
  readonly selection: ThemeSelection
  readonly profileId: ThemeProfileId
  readonly profile: ThemeProfile
}) {
  return Effect.gen(function* () {
    const library = yield* decodeLibraryEffect(input.library)
    const selection = yield* validateThemeSelection({
      library,
      selection: input.selection,
    })
    const profileId = yield* decodeProfileIdEffect(input.profileId)
    if (isBundledProfileId(profileId)) {
      return yield* new BundledProfileImmutable({ profileId })
    }
    const current = findUserProfile(library, profileId)
    if (!current) return yield* new ProfileNotFound({ profileId })
    const replacement = yield* decodeProfileEffect(input.profile)
    const selectedAppearance =
      selection.lightProfileId === profileId
        ? "light"
        : selection.darkProfileId === profileId
          ? "dark"
          : undefined
    if (
      selectedAppearance !== undefined &&
      replacement.appearance !== selectedAppearance
    ) {
      return yield* new ProfileAppearanceMismatch({
        profileId,
        expected: selectedAppearance,
        actual: replacement.appearance,
      })
    }
    return yield* orderedLibrary(
      library.profiles.map((entry) =>
        entry.id === profileId
          ? { id: profileId, origin: { kind: "import" }, profile: replacement }
          : entry,
      ),
    )
  })
}

export function deleteThemeProfile(input: {
  readonly library: ThemeLibrary
  readonly selection: ThemeSelection
  readonly profileId: ThemeProfileId
}) {
  return Effect.gen(function* () {
    const library = yield* decodeLibraryEffect(input.library)
    const selection = yield* validateThemeSelection({
      library,
      selection: input.selection,
    })
    const profileId = yield* decodeProfileIdEffect(input.profileId)
    if (isBundledProfileId(profileId)) {
      return yield* new BundledProfileImmutable({ profileId })
    }
    if (!findUserProfile(library, profileId)) {
      return yield* new ProfileNotFound({ profileId })
    }
    if (
      selection.lightProfileId === profileId ||
      selection.darkProfileId === profileId
    ) {
      return yield* new ProfileSelected({ profileId })
    }
    return yield* orderedLibrary(
      library.profiles.filter((entry) => entry.id !== profileId),
    )
  })
}

export function resetThemeProfile(input: {
  readonly library: ThemeLibrary
  readonly profileId: ThemeProfileId
}) {
  return Effect.gen(function* () {
    const library = yield* decodeLibraryEffect(input.library)
    const profileId = yield* decodeProfileIdEffect(input.profileId)
    if (isBundledProfileId(profileId)) {
      return yield* new BundledProfileImmutable({ profileId })
    }
    const profile = findUserProfile(library, profileId)
    if (!profile) return yield* new ProfileNotFound({ profileId })
    if (profile.origin.kind !== "bundled-copy") {
      return yield* new ProfileHasNoResetTarget({ profileId })
    }
    const source = findBundledProfile(profile.origin.sourceProfileId)
    return yield* orderedLibrary(
      library.profiles.map((entry) =>
        entry.id === profileId
          ? { ...entry, profile: { ...source, name: entry.profile.name } }
          : entry,
      ),
    )
  })
}

export function resetThemeLibrary() {
  return Effect.succeed({
    library: EMPTY_THEME_LIBRARY,
    selection: DEFAULT_THEME_SELECTION,
  })
}
