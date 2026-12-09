import type {
  Srgb8ColorV1,
  ThemeCompilationContextV1,
  ThemeCompiledColorIdV1,
} from "#contracts/theme-compiler"
import type { OklchColorV1, ThemeProfile } from "#contracts/theme-profile"
import { convertOklchToSrgb8 } from "#internal/color-conversion"
import { compositeSrgb8 } from "#internal/theme-accessibility"
import {
  assembleThemeTokens,
  type ThemeRecipeResult,
  toneFixedPoints,
} from "#internal/theme-recipes"

const white: Srgb8ColorV1 = { version: 1, red: 255, green: 255, blue: 255 }
const black: Srgb8ColorV1 = { version: 1, red: 0, green: 0, blue: 0 }

export function compileThemeRecipesV3(
  profile: ThemeProfile,
  context: ThemeCompilationContextV1,
): ThemeRecipeResult {
  const solidStep = profile.appearance === "light" ? 700 : 500
  const foregroundStep = profile.appearance === "light" ? 800 : 200
  const declarations: ReadonlyArray<
    readonly [ThemeCompiledColorIdV1, OklchColorV1]
  > = [
    ["source.accent", profile.inputs.accent],
    ["source.background.canvas", profile.inputs.background.canvas],
    ["source.background.chrome", profile.inputs.background.chrome],
    ["source.background.raised", profile.inputs.background.raised],
    ["source.background.hover", profile.inputs.background.hover],
    ["source.background.sunken", profile.inputs.background.sunken],
    ["source.foreground.base", profile.inputs.foreground.base],
    ["source.foreground.muted", profile.inputs.foreground.muted],
    ["source.foreground.subtle", profile.inputs.foreground.subtle],
    ["derived.positive.solid", toneFixedPoints.positive[solidStep]],
    ["derived.positive.foreground", toneFixedPoints.positive[foregroundStep]],
    ["derived.attention.solid", toneFixedPoints.attention[solidStep]],
    ["derived.attention.foreground", toneFixedPoints.attention[foregroundStep]],
    ["derived.critical.solid", toneFixedPoints.critical[solidStep]],
    ["derived.critical.foreground", toneFixedPoints.critical[foregroundStep]],
  ]
  const converted = new Map<ThemeCompiledColorIdV1, Srgb8ColorV1>()
  for (const [colorId, input] of declarations) {
    const result = convertOklchToSrgb8(input, colorId)
    if (result._tag === "Failure") return result
    converted.set(colorId, result.color)
  }
  const accent = converted.get("source.accent")!
  converted.set("derived.accent.hover", compositeSrgb8(white, accent, 600))
  converted.set("derived.accent.active", compositeSrgb8(black, accent, 600))
  return {
    _tag: "Success",
    tokens: assembleThemeTokens(profile, context, converted),
  }
}
