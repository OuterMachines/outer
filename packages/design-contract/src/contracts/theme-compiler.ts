import { Schema } from "effect"

import {
  ThemeCodeFontFamilySchema,
  ThemeFontWeightSchema,
  ThemeSemanticInputsV1Schema,
  ThemeUiFontFamilySchema,
} from "#contracts/theme-profile"

const SafeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) && !Object.is(value, -0)
      ? undefined
      : "Expected a safe integer other than negative zero.",
  ),
)
const ByteSchema = SafeIntegerSchema.check(
  Schema.isBetween({ minimum: 0, maximum: 255 }),
)

export const Srgb8ColorV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  red: ByteSchema,
  green: ByteSchema,
  blue: ByteSchema,
})
export type Srgb8ColorV1 = Schema.Schema.Type<typeof Srgb8ColorV1Schema>

export const OpaqueThemePaintV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("opaque"),
  color: Srgb8ColorV1Schema,
})
export type OpaqueThemePaintV1 = Schema.Schema.Type<
  typeof OpaqueThemePaintV1Schema
>

export const SurfaceMaterialThemePaintV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("surface-material"),
  source: Srgb8ColorV1Schema,
  opacityPermyriad: Schema.Literals([6_000, 7_800]),
  fallback: Srgb8ColorV1Schema,
  canvasBackstop: Srgb8ColorV1Schema,
})
export type SurfaceMaterialThemePaintV1 = Schema.Schema.Type<
  typeof SurfaceMaterialThemePaintV1Schema
>

export const OverlayThemePaintV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("overlay"),
  source: Srgb8ColorV1Schema,
  opacityPermyriad: Schema.Literals([
    700, 900, 1_000, 1_200, 1_300, 1_800, 2_200, 2_800, 3_000,
  ]),
})
export type OverlayThemePaintV1 = Schema.Schema.Type<
  typeof OverlayThemePaintV1Schema
>

export const ThemePaintV1Schema = Schema.Union([
  OpaqueThemePaintV1Schema,
  SurfaceMaterialThemePaintV1Schema,
  OverlayThemePaintV1Schema,
])
export type ThemePaintV1 = Schema.Schema.Type<typeof ThemePaintV1Schema>

const ThemeToneTokensV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  solid: Srgb8ColorV1Schema,
  foreground: Srgb8ColorV1Schema,
  surface: OverlayThemePaintV1Schema,
  border: OverlayThemePaintV1Schema,
})

const compiledFontWeightCheck = Schema.makeFilter(
  (weights: {
    readonly regularWeight: number
    readonly strongWeight: number
  }) =>
    weights.strongWeight > weights.regularWeight
      ? undefined
      : "Strong font weight must be greater than regular font weight.",
)

export const CompiledThemeTokensV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  surface: Schema.Struct({
    canvas: OpaqueThemePaintV1Schema,
    chrome: OpaqueThemePaintV1Schema,
    raised: Schema.Union([
      OpaqueThemePaintV1Schema,
      SurfaceMaterialThemePaintV1Schema,
    ]),
    hover: OpaqueThemePaintV1Schema,
    sunken: Schema.Union([
      OpaqueThemePaintV1Schema,
      SurfaceMaterialThemePaintV1Schema,
    ]),
  }),
  foreground: Schema.Struct({
    base: Srgb8ColorV1Schema,
    muted: Srgb8ColorV1Schema,
    subtle: Srgb8ColorV1Schema,
  }),
  border: Schema.Struct({
    base: OverlayThemePaintV1Schema,
    strong: OverlayThemePaintV1Schema,
  }),
  accent: Schema.Struct({
    base: Srgb8ColorV1Schema,
    hover: Srgb8ColorV1Schema,
    active: Srgb8ColorV1Schema,
    onSolid: Srgb8ColorV1Schema,
    onSurface: Srgb8ColorV1Schema,
    surface: OverlayThemePaintV1Schema,
    border: OverlayThemePaintV1Schema,
  }),
  positive: ThemeToneTokensV1Schema,
  attention: ThemeToneTokensV1Schema,
  critical: ThemeToneTokensV1Schema,
  focus: Schema.Struct({
    ring: Srgb8ColorV1Schema,
    halo: OverlayThemePaintV1Schema,
  }),
  selection: Schema.Struct({
    surface: OverlayThemePaintV1Schema,
    foreground: Srgb8ColorV1Schema,
    border: OpaqueThemePaintV1Schema,
  }),
  font: Schema.Struct({
    ui: Schema.Struct({
      family: ThemeUiFontFamilySchema,
      regularWeight: ThemeFontWeightSchema,
      strongWeight: ThemeFontWeightSchema,
    }).check(compiledFontWeightCheck),
    code: Schema.Struct({
      family: ThemeCodeFontFamilySchema,
      regularWeight: ThemeFontWeightSchema,
      strongWeight: ThemeFontWeightSchema,
    }).check(compiledFontWeightCheck),
  }),
})
export type CompiledThemeTokensV1 = Schema.Schema.Type<
  typeof CompiledThemeTokensV1Schema
>

export const ThemeCompilationContextV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  reduceTransparency: Schema.Boolean,
})
export type ThemeCompilationContextV1 = Schema.Schema.Type<
  typeof ThemeCompilationContextV1Schema
>

export const ThemeCompiledColorIdV1Schema = Schema.Literals([
  "source.accent",
  "source.background.canvas",
  "source.background.chrome",
  "source.background.raised",
  "source.background.hover",
  "source.background.sunken",
  "source.foreground.base",
  "source.foreground.muted",
  "source.foreground.subtle",
  "derived.accent.hover",
  "derived.accent.active",
  "derived.positive.solid",
  "derived.positive.foreground",
  "derived.attention.solid",
  "derived.attention.foreground",
  "derived.critical.solid",
  "derived.critical.foreground",
])
export type ThemeCompiledColorIdV1 = Schema.Schema.Type<
  typeof ThemeCompiledColorIdV1Schema
>

const textAccessibilityPairIds = [
  "foreground.base.on.surface.canvas",
  "foreground.base.on.surface.chrome",
  "foreground.base.on.surface.raised",
  "foreground.base.on.surface.hover",
  "foreground.base.on.surface.sunken",
  "foreground.muted.on.surface.canvas",
  "foreground.muted.on.surface.chrome",
  "foreground.muted.on.surface.raised",
  "foreground.muted.on.surface.hover",
  "foreground.muted.on.surface.sunken",
  "foreground.subtle.on.surface.canvas",
  "foreground.subtle.on.surface.chrome",
  "foreground.subtle.on.surface.raised",
  "foreground.subtle.on.surface.hover",
  "foreground.subtle.on.surface.sunken",
  "accent.on-solid.on.base",
  "accent.on-solid.on.hover",
  "accent.on-solid.on.active",
  "tone.positive.foreground.on.surface",
  "tone.attention.foreground.on.surface",
  "tone.critical.foreground.on.surface",
  "selection.foreground.on.surface.canvas",
  "selection.foreground.on.surface.chrome",
  "selection.foreground.on.surface.raised",
  "selection.foreground.on.surface.hover",
  "selection.foreground.on.surface.sunken",
] as const

const nonTextAccessibilityPairIds = [
  "focus.ring.on.surface.canvas",
  "focus.ring.on.surface.chrome",
  "focus.ring.on.surface.raised",
  "focus.ring.on.surface.hover",
  "focus.ring.on.surface.sunken",
  "accent.solid.on.surface.canvas",
  "accent.solid.on.surface.chrome",
  "accent.solid.on.surface.raised",
  "accent.solid.on.surface.hover",
  "accent.solid.on.surface.sunken",
  "positive.solid.on.surface.canvas",
  "positive.solid.on.surface.chrome",
  "positive.solid.on.surface.raised",
  "positive.solid.on.surface.hover",
  "positive.solid.on.surface.sunken",
  "attention.solid.on.surface.canvas",
  "attention.solid.on.surface.chrome",
  "attention.solid.on.surface.raised",
  "attention.solid.on.surface.hover",
  "attention.solid.on.surface.sunken",
  "critical.solid.on.surface.canvas",
  "critical.solid.on.surface.chrome",
  "critical.solid.on.surface.raised",
  "critical.solid.on.surface.hover",
  "critical.solid.on.surface.sunken",
  "selection.border.on.surface.canvas",
  "selection.border.on.surface.chrome",
  "selection.border.on.surface.raised",
  "selection.border.on.surface.hover",
  "selection.border.on.surface.sunken",
] as const

const accessibilityPairIds = [
  ...textAccessibilityPairIds,
  ...nonTextAccessibilityPairIds,
] as const

const textAccessibilityPairIdSet = new Set<string>(textAccessibilityPairIds)

const isTextAccessibilityPair = (pair: string): boolean =>
  textAccessibilityPairIdSet.has(pair)

const requiredContrastForMode = (
  pair: string,
  mode: "normal" | "increased",
): 3_000 | 4_500 | 7_000 =>
  mode === "normal"
    ? isTextAccessibilityPair(pair)
      ? 4_500
      : 3_000
    : isTextAccessibilityPair(pair)
      ? 7_000
      : 4_500

export const ThemeAccessibilityPairIdV1Schema =
  Schema.Literals(accessibilityPairIds)
export type ThemeAccessibilityPairIdV1 = Schema.Schema.Type<
  typeof ThemeAccessibilityPairIdV1Schema
>

export const ThemeAccessibilityViolationV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  pair: ThemeAccessibilityPairIdV1Schema,
  requiredContrastMilli: Schema.Literals([3_000, 4_500, 7_000]),
}).check(
  Schema.makeFilter((violation) => {
    const requiredContrastMilli = violation.requiredContrastMilli
    return requiredContrastMilli ===
      requiredContrastForMode(violation.pair, "normal") ||
      requiredContrastMilli ===
        requiredContrastForMode(violation.pair, "increased")
      ? undefined
      : "The accessibility pair and required contrast must match a supported contrast mode."
  }),
)
export type ThemeAccessibilityViolationV1 = Schema.Schema.Type<
  typeof ThemeAccessibilityViolationV1Schema
>

const accessibilityPairOrder = new Map(
  accessibilityPairIds.map((pair, index) => [pair, index] as const),
)
const ThemeAccessibilityViolationsV1Schema = Schema.TupleWithRest(
  Schema.Tuple([ThemeAccessibilityViolationV1Schema]),
  [ThemeAccessibilityViolationV1Schema],
).check(
  Schema.makeFilter((violations) => {
    for (let index = 1; index < violations.length; index += 1) {
      if (
        accessibilityPairOrder.get(violations[index - 1]!.pair)! >=
        accessibilityPairOrder.get(violations[index]!.pair)!
      ) {
        return "Accessibility violations must be unique and use canonical evaluation order."
      }
    }
    const matchesMode = (mode: "normal" | "increased"): boolean =>
      violations.every(
        (violation) =>
          violation.requiredContrastMilli ===
          requiredContrastForMode(violation.pair, mode),
      )
    return matchesMode("normal") || matchesMode("increased")
      ? undefined
      : "Accessibility violations must use one coherent contrast mode."
  }),
)

const ThemeInputInvalidV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("ThemeInputInvalid"),
})
const ThemeColorOutOfGamutV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("ThemeColorOutOfGamut"),
  color: ThemeCompiledColorIdV1Schema,
  channel: Schema.Literals(["red", "green", "blue"]),
})
const ThemeDerivedLightnessOutOfRangeV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("ThemeDerivedLightnessOutOfRange"),
  color: Schema.Literals(["derived.accent.hover", "derived.accent.active"]),
})
const ThemeAccessibilityRejectedV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("ThemeAccessibilityRejected"),
  violations: ThemeAccessibilityViolationsV1Schema,
})

export const ThemeCompilationFailureV1Schema = Schema.Union([
  ThemeInputInvalidV1Schema,
  ThemeColorOutOfGamutV1Schema,
  ThemeDerivedLightnessOutOfRangeV1Schema,
  ThemeAccessibilityRejectedV1Schema,
])
export type ThemeCompilationFailureV1 = Schema.Schema.Type<
  typeof ThemeCompilationFailureV1Schema
>

export const ThemeFingerprintV1Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[0-9a-f]{64}$/),
).pipe(Schema.brand("ThemeFingerprintV1"))
export type ThemeFingerprintV1 = Schema.Schema.Type<
  typeof ThemeFingerprintV1Schema
>

export const ThemeRendererGenerationDataV3Schema = Schema.Struct({
  version: Schema.Literal(3),
  contractVersion: Schema.Literal(1),
  compilerVersion: Schema.Literal(3),
  vocabularyVersion: Schema.Literal(1),
  source: Schema.Struct({
    appearance: Schema.Literals(["light", "dark"]),
    inputs: ThemeSemanticInputsV1Schema,
  }),
  compilationContext: ThemeCompilationContextV1Schema,
  output: CompiledThemeTokensV1Schema,
  fingerprint: ThemeFingerprintV1Schema,
})
export type ThemeRendererGenerationDataV3 = Schema.Schema.Type<
  typeof ThemeRendererGenerationDataV3Schema
>
