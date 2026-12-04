import { Schema } from "effect"

const strictDecodeOptions = { onExcessProperty: "error" as const }

const FiniteNumberSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.makeFilter((value) =>
    !Object.is(value, -0) ? undefined : "Negative zero is not canonical.",
  ),
)

const UiFontSizePxSchema = FiniteNumberSchema.check(
  Schema.isBetween({ minimum: 12, maximum: 18 }),
  Schema.makeFilter((value) =>
    Number.isInteger(value * 2)
      ? undefined
      : "UI font size must use 0.5px increments.",
  ),
)

const CodeFontSizePxSchema = FiniteNumberSchema.check(
  Schema.isBetween({ minimum: 10, maximum: 24 }),
  Schema.isInt(),
)

export const MINIMUM_APP_SIDEBAR_WIDTH_PX = 200
export const DEFAULT_APP_SIDEBAR_WIDTH_PX = 240
export const MAXIMUM_APP_SIDEBAR_WIDTH_PX = 400

export const AppSidebarWidthPxSchema = Schema.Int.check(
  Schema.isBetween({
    minimum: MINIMUM_APP_SIDEBAR_WIDTH_PX,
    maximum: MAXIMUM_APP_SIDEBAR_WIDTH_PX,
  }),
)

export const MINIMUM_SPACE_SETTINGS_PANEL_WIDTH_PX = 240
export const DEFAULT_SPACE_SETTINGS_PANEL_WIDTH_PX = 440
export const MAXIMUM_SPACE_SETTINGS_PANEL_WIDTH_PX = 900

export const SpaceSettingsPanelWidthPxSchema = Schema.Int.check(
  Schema.isBetween({
    minimum: MINIMUM_SPACE_SETTINGS_PANEL_WIDTH_PX,
    maximum: MAXIMUM_SPACE_SETTINGS_PANEL_WIDTH_PX,
  }),
)

export const SystemPreferencePolicySchema = Schema.Literals([
  "system",
  "on",
  "off",
])
export type SystemPreferencePolicy = Schema.Schema.Type<
  typeof SystemPreferencePolicySchema
>

export const PresentationPreferencesSchema = Schema.Struct({
  version: Schema.Literal(1),
  pointerCursor: Schema.Literals(["on", "off"]),
  uiFontSizePx: UiFontSizePxSchema,
  codeFontSizePx: CodeFontSizePxSchema,
  reduceMotion: SystemPreferencePolicySchema,
  diffMarkers: Schema.Literals(["marker-and-fill", "marker-only"]),
  fontSmoothing: Schema.Literals(["system", "grayscale"]),
  reduceTransparency: SystemPreferencePolicySchema,
  appSidebarWidthPx: AppSidebarWidthPxSchema,
  // Optional so documents written before the Space settings panel could be
  // resized still decode; readers fall back to the default width.
  spaceSettingsPanelWidthPx: Schema.optional(SpaceSettingsPanelWidthPxSchema),
  // Also optional, for the same reason: whether the app sidebar is open and
  // whether the Space settings panel is open survive reloads and Space
  // switches through the preferences document.
  appSidebarOpen: Schema.optional(Schema.Boolean),
  hideSidebar: Schema.optional(Schema.Boolean),
  spaceSettingsPanelOpen: Schema.optional(Schema.Boolean),
})
export type PresentationPreferences = Schema.Schema.Type<
  typeof PresentationPreferencesSchema
>

export const PresentationPreferenceApplicationResultSchema = Schema.Union([
  Schema.Struct({ status: Schema.Literal("applied") }),
  Schema.Struct({
    status: Schema.Literal("degraded"),
    reason: Schema.Literals(["system-signal-unavailable", "host-enforced"]),
  }),
  Schema.Struct({
    status: Schema.Literal("not-applicable"),
    reason: Schema.Literals([
      "no-fine-pointer",
      "platform-text-scaling-owned",
      "fixed-cell-geometry",
      "font-smoothing-unavailable",
      "transparency-unsupported",
      "content-absent",
    ]),
  }),
])
export type PresentationPreferenceApplicationResult = Schema.Schema.Type<
  typeof PresentationPreferenceApplicationResultSchema
>

export const DEFAULT_PRESENTATION_PREFERENCES: PresentationPreferences =
  Object.freeze(
    Schema.decodeUnknownSync(
      PresentationPreferencesSchema,
      strictDecodeOptions,
    )({
      version: 1,
      pointerCursor: "on",
      uiFontSizePx: 13,
      codeFontSizePx: 13,
      reduceMotion: "system",
      diffMarkers: "marker-and-fill",
      fontSmoothing: "system",
      reduceTransparency: "system",
      appSidebarWidthPx: DEFAULT_APP_SIDEBAR_WIDTH_PX,
      spaceSettingsPanelWidthPx: DEFAULT_SPACE_SETTINGS_PANEL_WIDTH_PX,
      appSidebarOpen: false,
      hideSidebar: false,
      spaceSettingsPanelOpen: false,
    }),
  )

export const decodePresentationPreferences = Schema.decodeUnknownSync(
  PresentationPreferencesSchema,
  strictDecodeOptions,
)

export const decodePresentationPreferenceApplicationResult =
  Schema.decodeUnknownSync(
    PresentationPreferenceApplicationResultSchema,
    strictDecodeOptions,
  )
