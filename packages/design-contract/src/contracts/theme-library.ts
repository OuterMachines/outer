import { Schema } from "effect"

import {
  ThemeAppearanceSchema,
  ThemeProfileSchema,
  type ThemeProfile,
} from "#contracts/theme-profile"

const strictDecodeOptions = { onExcessProperty: "error" as const }

export const BundledThemeProfileIdSchema = Schema.Literals([
  "outer.default.light",
  "outer.default.dark",
]).pipe(Schema.brand("BundledThemeProfileId"))
export type BundledThemeProfileId = Schema.Schema.Type<
  typeof BundledThemeProfileIdSchema
>

export const UserThemeProfileIdSchema = Schema.String.check(
  Schema.isPattern(
    /^user_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  ),
).pipe(Schema.brand("UserThemeProfileId"))
export type UserThemeProfileId = Schema.Schema.Type<
  typeof UserThemeProfileIdSchema
>

export const ThemeProfileIdSchema = Schema.Union([
  BundledThemeProfileIdSchema,
  UserThemeProfileIdSchema,
])
export type ThemeProfileId = Schema.Schema.Type<typeof ThemeProfileIdSchema>

export const BundledThemePairIdSchema = Schema.Literal("outer.default").pipe(
  Schema.brand("BundledThemePairId"),
)
export type BundledThemePairId = Schema.Schema.Type<
  typeof BundledThemePairIdSchema
>

const BundledThemeCatalogProfileSchema = Schema.Struct({
  id: BundledThemeProfileIdSchema,
  profile: ThemeProfileSchema,
})

const BundledThemeCatalogPairSchema = Schema.Struct({
  id: BundledThemePairIdSchema,
  lightProfileId: BundledThemeProfileIdSchema,
  darkProfileId: BundledThemeProfileIdSchema,
})

function bundledThemeCatalogIssue(
  catalog: Readonly<{
    profiles: readonly [
      Schema.Schema.Type<typeof BundledThemeCatalogProfileSchema>,
      Schema.Schema.Type<typeof BundledThemeCatalogProfileSchema>,
    ]
    pairs: readonly [Schema.Schema.Type<typeof BundledThemeCatalogPairSchema>]
    defaultPairId: BundledThemePairId
  }>,
): string | undefined {
  const [light, dark] = catalog.profiles
  const [pair] = catalog.pairs
  if (
    light.id !== "outer.default.light" ||
    light.profile.appearance !== "light" ||
    dark.id !== "outer.default.dark" ||
    dark.profile.appearance !== "dark"
  ) {
    return "Bundled theme profiles must contain the exact Light-then-Dark catalog."
  }
  if (
    pair.id !== "outer.default" ||
    pair.lightProfileId !== light.id ||
    pair.darkProfileId !== dark.id ||
    catalog.defaultPairId !== pair.id
  ) {
    return "Bundled theme pairs must contain the exact Outer default pair."
  }
  return undefined
}

export const BundledThemeCatalogV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  profiles: Schema.Tuple([
    BundledThemeCatalogProfileSchema,
    BundledThemeCatalogProfileSchema,
  ]),
  pairs: Schema.Tuple([BundledThemeCatalogPairSchema]),
  defaultPairId: BundledThemePairIdSchema,
}).check(Schema.makeFilter(bundledThemeCatalogIssue))
export type BundledThemeCatalogV1 = Schema.Schema.Type<
  typeof BundledThemeCatalogV1Schema
>

export const UserThemeProfileOriginSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("bundled-copy"),
    sourceProfileId: BundledThemeProfileIdSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("user-copy") }),
  Schema.Struct({ kind: Schema.Literal("import") }),
])
export type UserThemeProfileOrigin = Schema.Schema.Type<
  typeof UserThemeProfileOriginSchema
>

export const UserThemeProfileSchema = Schema.Struct({
  id: UserThemeProfileIdSchema,
  origin: UserThemeProfileOriginSchema,
  profile: ThemeProfileSchema,
}).check(
  Schema.makeFilter((entry) =>
    entry.origin.kind === "bundled-copy" &&
    bundledThemeProfileAppearance(entry.origin.sourceProfileId) !==
      entry.profile.appearance
      ? "Bundled-copy user theme profiles must match their source profile appearance."
      : undefined,
  ),
)
export type UserThemeProfile = Schema.Schema.Type<typeof UserThemeProfileSchema>

function compareUnicodeScalars(left: string, right: string): number {
  const leftScalars = Array.from(left, (value) => value.codePointAt(0)!)
  const rightScalars = Array.from(right, (value) => value.codePointAt(0)!)
  const length = Math.min(leftScalars.length, rightScalars.length)
  for (let index = 0; index < length; index += 1) {
    const difference = leftScalars[index]! - rightScalars[index]!
    if (difference !== 0) return difference
  }
  return leftScalars.length - rightScalars.length
}

export function compareUserThemeProfiles(
  left: UserThemeProfile,
  right: UserThemeProfile,
): number {
  if (left.profile.appearance !== right.profile.appearance) {
    return left.profile.appearance === "light" ? -1 : 1
  }
  const nameComparison = compareUnicodeScalars(
    left.profile.name,
    right.profile.name,
  )
  if (nameComparison !== 0) return nameComparison
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

function libraryIssue(
  library: Readonly<{ profiles: ReadonlyArray<UserThemeProfile> }>,
): string | undefined {
  const ids = library.profiles.map((entry) => entry.id)
  if (new Set(ids).size !== ids.length) {
    return "Theme library profile IDs must be unique."
  }
  for (let index = 1; index < library.profiles.length; index += 1) {
    if (
      compareUserThemeProfiles(
        library.profiles[index - 1]!,
        library.profiles[index]!,
      ) > 0
    ) {
      return "Theme library profiles must use canonical appearance, name, and ID order."
    }
  }
  return undefined
}

export const ThemeLibrarySchema = Schema.Struct({
  version: Schema.Literal(1),
  profiles: Schema.Array(UserThemeProfileSchema),
}).check(Schema.makeFilter(libraryIssue))
export type ThemeLibrary = Schema.Schema.Type<typeof ThemeLibrarySchema>

export const ThemeSelectionSchema = Schema.Struct({
  version: Schema.Literal(1),
  appearance: Schema.Literals(["system", "light", "dark"]),
  lightProfileId: ThemeProfileIdSchema,
  darkProfileId: ThemeProfileIdSchema,
})
export type ThemeSelection = Schema.Schema.Type<typeof ThemeSelectionSchema>

export const DEFAULT_THEME_SELECTION: ThemeSelection = Object.freeze(
  Schema.decodeUnknownSync(
    ThemeSelectionSchema,
    strictDecodeOptions,
  )({
    version: 1,
    appearance: "system",
    lightProfileId: "outer.default.light",
    darkProfileId: "outer.default.dark",
  }),
)

const emptyThemeLibrary = Schema.decodeUnknownSync(
  ThemeLibrarySchema,
  strictDecodeOptions,
)({ version: 1, profiles: [] })
export const EMPTY_THEME_LIBRARY: ThemeLibrary = Object.freeze({
  ...emptyThemeLibrary,
  profiles: Object.freeze(emptyThemeLibrary.profiles),
})

export const decodeBundledThemeProfileId = Schema.decodeUnknownSync(
  BundledThemeProfileIdSchema,
  strictDecodeOptions,
)
export const decodeUserThemeProfileId = Schema.decodeUnknownSync(
  UserThemeProfileIdSchema,
  strictDecodeOptions,
)
export const decodeThemeProfileId = Schema.decodeUnknownSync(
  ThemeProfileIdSchema,
  strictDecodeOptions,
)
export const decodeBundledThemeCatalogV1 = Schema.decodeUnknownSync(
  BundledThemeCatalogV1Schema,
  strictDecodeOptions,
)
export const decodeUserThemeProfile = Schema.decodeUnknownSync(
  UserThemeProfileSchema,
  strictDecodeOptions,
)
export const decodeThemeLibrary = Schema.decodeUnknownSync(
  ThemeLibrarySchema,
  strictDecodeOptions,
)
export const decodeThemeSelection = Schema.decodeUnknownSync(
  ThemeSelectionSchema,
  strictDecodeOptions,
)

export class ProfileNotFound extends Schema.TaggedError<ProfileNotFound>()(
  "ProfileNotFound",
  { profileId: ThemeProfileIdSchema },
) {}

export class ProfileIdConflict extends Schema.TaggedError<ProfileIdConflict>()(
  "ProfileIdConflict",
  { profileId: UserThemeProfileIdSchema },
) {}

export class BundledProfileImmutable extends Schema.TaggedError<BundledProfileImmutable>()(
  "BundledProfileImmutable",
  { profileId: BundledThemeProfileIdSchema },
) {}

export class ProfileSelected extends Schema.TaggedError<ProfileSelected>()(
  "ProfileSelected",
  { profileId: UserThemeProfileIdSchema },
) {}

export class ProfileAppearanceMismatch extends Schema.TaggedError<ProfileAppearanceMismatch>()(
  "ProfileAppearanceMismatch",
  {
    profileId: ThemeProfileIdSchema,
    expected: ThemeAppearanceSchema,
    actual: ThemeAppearanceSchema,
  },
) {}

export class ProfileHasNoResetTarget extends Schema.TaggedError<ProfileHasNoResetTarget>()(
  "ProfileHasNoResetTarget",
  { profileId: UserThemeProfileIdSchema },
) {}

export class InvalidThemeSelection extends Schema.TaggedError<InvalidThemeSelection>()(
  "InvalidThemeSelection",
  {
    reason: Schema.Literals([
      "light-profile-not-found",
      "dark-profile-not-found",
      "light-profile-appearance",
      "dark-profile-appearance",
    ]),
    profileId: ThemeProfileIdSchema,
  },
) {}

export const ThemeLibraryMutationFailureSchema = Schema.Union([
  ProfileNotFound,
  ProfileIdConflict,
  BundledProfileImmutable,
  ProfileSelected,
  ProfileAppearanceMismatch,
  ProfileHasNoResetTarget,
  InvalidThemeSelection,
])
export type ThemeLibraryMutationFailure = Schema.Schema.Type<
  typeof ThemeLibraryMutationFailureSchema
>

export function bundledThemeProfileAppearance(
  id: BundledThemeProfileId,
): ThemeProfile["appearance"] {
  return id === "outer.default.light" ? "light" : "dark"
}
