import {
  OklchColorV1Schema,
  ThemeCodeFontFamilySchema,
  ThemeContrastSchema,
  ThemeFontWeightSchema,
  ThemeSurfaceTreatmentSchema,
  ThemeUiFontFamilySchema,
} from "@outer/design-contract"
import { Schema } from "effect"

const strictDecodeOptions = { onExcessProperty: "error" as const }

export const themeProfileEditorColorIds = [
  "accent",
  "background.canvas",
  "background.chrome",
  "background.raised",
  "background.hover",
  "background.sunken",
  "foreground.base",
  "foreground.muted",
  "foreground.subtle",
] as const

export const ThemeProfileEditorColorIdSchema = Schema.Literals(
  themeProfileEditorColorIds,
)
export type ThemeProfileEditorColorId = Schema.Schema.Type<
  typeof ThemeProfileEditorColorIdSchema
>

const ThemeProfileEditorColorSchema = Schema.Struct({
  space: OklchColorV1Schema.fields.space,
  lightnessPermyriad: OklchColorV1Schema.fields.lightnessPermyriad,
  chromaPermyriad: OklchColorV1Schema.fields.chromaPermyriad,
  hueTenths: OklchColorV1Schema.fields.hueTenths,
})

export const ThemeProfileEditorValuesSchema = Schema.Struct({
  accent: ThemeProfileEditorColorSchema,
  background: Schema.Struct({
    canvas: ThemeProfileEditorColorSchema,
    chrome: ThemeProfileEditorColorSchema,
    raised: ThemeProfileEditorColorSchema,
    hover: ThemeProfileEditorColorSchema,
    sunken: ThemeProfileEditorColorSchema,
  }),
  foreground: Schema.Struct({
    base: ThemeProfileEditorColorSchema,
    muted: ThemeProfileEditorColorSchema,
    subtle: ThemeProfileEditorColorSchema,
  }),
  surfaceTreatment: ThemeSurfaceTreatmentSchema,
  contrast: ThemeContrastSchema,
  font: Schema.Struct({
    ui: Schema.Struct({
      family: ThemeUiFontFamilySchema,
      weights: Schema.Struct({
        regular: ThemeFontWeightSchema,
        strong: ThemeFontWeightSchema,
      }),
    }),
    code: Schema.Struct({
      family: ThemeCodeFontFamilySchema,
      weights: Schema.Struct({
        regular: ThemeFontWeightSchema,
        strong: ThemeFontWeightSchema,
      }),
    }),
  }),
})
export type ThemeProfileEditorValues = Schema.Schema.Type<
  typeof ThemeProfileEditorValuesSchema
>

const themeProfileEditorDiagnosticTargets = [
  "accent",
  "accent.lightnessPermyriad",
  "accent.chromaPermyriad",
  "accent.hueTenths",
  "background.canvas",
  "background.canvas.lightnessPermyriad",
  "background.canvas.chromaPermyriad",
  "background.canvas.hueTenths",
  "background.chrome",
  "background.chrome.lightnessPermyriad",
  "background.chrome.chromaPermyriad",
  "background.chrome.hueTenths",
  "background.raised",
  "background.raised.lightnessPermyriad",
  "background.raised.chromaPermyriad",
  "background.raised.hueTenths",
  "background.hover",
  "background.hover.lightnessPermyriad",
  "background.hover.chromaPermyriad",
  "background.hover.hueTenths",
  "background.sunken",
  "background.sunken.lightnessPermyriad",
  "background.sunken.chromaPermyriad",
  "background.sunken.hueTenths",
  "foreground.base",
  "foreground.base.lightnessPermyriad",
  "foreground.base.chromaPermyriad",
  "foreground.base.hueTenths",
  "foreground.muted",
  "foreground.muted.lightnessPermyriad",
  "foreground.muted.chromaPermyriad",
  "foreground.muted.hueTenths",
  "foreground.subtle",
  "foreground.subtle.lightnessPermyriad",
  "foreground.subtle.chromaPermyriad",
  "foreground.subtle.hueTenths",
  "surfaceTreatment",
  "contrast",
  "font.ui.family",
  "font.ui.weights.regular",
  "font.ui.weights.strong",
  "font.code.family",
  "font.code.weights.regular",
  "font.code.weights.strong",
] as const

export const ThemeProfileEditorDiagnosticTargetSchema = Schema.Literals(
  themeProfileEditorDiagnosticTargets,
)
export type ThemeProfileEditorDiagnosticTarget = Schema.Schema.Type<
  typeof ThemeProfileEditorDiagnosticTargetSchema
>

export const ThemeProfileEditorDiagnosticSchema = Schema.Struct({
  target: ThemeProfileEditorDiagnosticTargetSchema,
  type: Schema.Literals(["warning", "error"]),
  message: Schema.NonEmptyString,
})
export type ThemeProfileEditorDiagnostic = Schema.Schema.Type<
  typeof ThemeProfileEditorDiagnosticSchema
>

const ColorLightnessChangedSchema = Schema.Struct({
  _tag: Schema.Literal("color-lightness-changed"),
  color: ThemeProfileEditorColorIdSchema,
  value: OklchColorV1Schema.fields.lightnessPermyriad,
})
const ColorChromaChangedSchema = Schema.Struct({
  _tag: Schema.Literal("color-chroma-changed"),
  color: ThemeProfileEditorColorIdSchema,
  value: OklchColorV1Schema.fields.chromaPermyriad,
})
const ColorHueChangedSchema = Schema.Struct({
  _tag: Schema.Literal("color-hue-changed"),
  color: ThemeProfileEditorColorIdSchema,
  value: OklchColorV1Schema.fields.hueTenths,
})
const SurfaceTreatmentChangedSchema = Schema.Struct({
  _tag: Schema.Literal("surface-treatment-changed"),
  value: ThemeSurfaceTreatmentSchema,
})
const ContrastChangedSchema = Schema.Struct({
  _tag: Schema.Literal("contrast-changed"),
  value: ThemeContrastSchema,
})
const UiFontFamilyChangedSchema = Schema.Struct({
  _tag: Schema.Literal("ui-font-family-changed"),
  value: ThemeUiFontFamilySchema,
})
const CodeFontFamilyChangedSchema = Schema.Struct({
  _tag: Schema.Literal("code-font-family-changed"),
  value: ThemeCodeFontFamilySchema,
})
const FontWeightChangedSchema = Schema.Struct({
  _tag: Schema.Literal("font-weight-changed"),
  font: Schema.Literals(["ui", "code"]),
  strength: Schema.Literals(["regular", "strong"]),
  value: ThemeFontWeightSchema,
})

export const ThemeProfileEditorChangeSchema = Schema.Union([
  ColorLightnessChangedSchema,
  ColorChromaChangedSchema,
  ColorHueChangedSchema,
  SurfaceTreatmentChangedSchema,
  ContrastChangedSchema,
  UiFontFamilyChangedSchema,
  CodeFontFamilyChangedSchema,
  FontWeightChangedSchema,
])
export type ThemeProfileEditorChange = Schema.Schema.Type<
  typeof ThemeProfileEditorChangeSchema
>
export const decodeThemeProfileEditorChange = Schema.decodeUnknownSync(
  ThemeProfileEditorChangeSchema,
  strictDecodeOptions,
)
