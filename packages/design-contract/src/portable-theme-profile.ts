import { Effect, Schema } from "effect"

import {
  MAX_PORTABLE_THEME_PROFILE_JSON_BYTES,
  PortableThemeProfileJsonError,
} from "#contracts/portable-theme-profile"
import {
  ProfileIdConflict,
  type ThemeLibrary,
  ThemeLibrarySchema,
  type UserThemeProfile,
  type UserThemeProfileId,
  UserThemeProfileIdSchema,
  compareUserThemeProfiles,
} from "#contracts/theme-library"
import { type ThemeProfile, ThemeProfileSchema } from "#contracts/theme-profile"
import {
  encodeCanonicalThemeProfile,
  parsePortableJson,
} from "#internal/portable-json"

const strictDecodeOptions = { onExcessProperty: "error" as const }
const decodeLibrary = Schema.decodeUnknownEffect(
  ThemeLibrarySchema,
  strictDecodeOptions,
)
const decodeProfile = Schema.decodeUnknownEffect(
  ThemeProfileSchema,
  strictDecodeOptions,
)
const decodeUserProfileId = Schema.decodeUnknownEffect(
  UserThemeProfileIdSchema,
  strictDecodeOptions,
)
const encodeProfile = Schema.encodeUnknownEffect(
  ThemeProfileSchema,
  strictDecodeOptions,
)

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false
  return left.every((value, index) => value === right[index])
}

function canonicalProfile(profile: ThemeProfile) {
  return Effect.gen(function* () {
    const encoded = yield* encodeProfile(profile)
    const bytes = yield* encodeCanonicalThemeProfile(encoded)
    const redecoded = yield* parsePortableJson(bytes)
    const decoded = yield* decodeProfile(redecoded)
    const reencoded = yield* encodeProfile(decoded)
    const confirmedBytes = yield* encodeCanonicalThemeProfile(reencoded)
    if (!sameBytes(bytes, confirmedBytes)) {
      return yield* new PortableThemeProfileJsonError({
        reason: "canonicalization-failed",
      })
    }
    return { bytes, profile: decoded } as const
  })
}

export function decodePortableThemeProfileJson(bytes: Uint8Array) {
  return Effect.gen(function* () {
    if (bytes.byteLength > MAX_PORTABLE_THEME_PROFILE_JSON_BYTES) {
      return yield* new PortableThemeProfileJsonError({
        reason: "input-too-large",
      })
    }
    const ownedBytes = bytes.slice()
    const unknownProfile = yield* parsePortableJson(ownedBytes)
    const profile = yield* decodeProfile(unknownProfile)
    const canonical = yield* canonicalProfile(profile)
    return canonical.profile
  })
}

export function importThemeProfileJson(input: {
  readonly bytes: Uint8Array
  readonly library: ThemeLibrary
  readonly profileId: UserThemeProfileId
}) {
  return Effect.gen(function* () {
    const library = yield* decodeLibrary(input.library)
    const profileId = yield* decodeUserProfileId(input.profileId)
    if (library.profiles.some((entry) => entry.id === profileId)) {
      return yield* new ProfileIdConflict({ profileId })
    }
    const profile = yield* decodePortableThemeProfileJson(input.bytes)
    const importedProfile: UserThemeProfile = {
      id: profileId,
      origin: { kind: "import" },
      profile,
    }
    return yield* decodeLibrary({
      version: 1,
      profiles: [...library.profiles, importedProfile].sort(
        compareUserThemeProfiles,
      ),
    })
  })
}

export function exportThemeProfileJson(profile: ThemeProfile) {
  return Effect.gen(function* () {
    const decoded = yield* decodeProfile(profile)
    const canonical = yield* canonicalProfile(decoded)
    return canonical.bytes.slice()
  })
}
