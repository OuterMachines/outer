import type {
  CompiledThemeTokensV1,
  OpaqueThemePaintV1,
  OverlayThemePaintV1,
  Srgb8ColorV1,
  SurfaceMaterialThemePaintV1,
  ThemeCompilationContextV1,
  ThemeCompilationFailureV1,
  ThemeCompiledColorIdV1,
} from "#contracts/theme-compiler"
import type { OklchColorV1, ThemeProfile } from "#contracts/theme-profile"
import { compareContrast } from "#internal/theme-accessibility"

type ToneName = "positive" | "attention" | "critical"
type ToneStep = 200 | 500 | 700 | 800

export const toneFixedPoints = {
  positive: {
    "200": {
      space: "oklch",
      lightnessPermyriad: 9200,
      chromaPermyriad: 400,
      hueTenths: 1511,
    },
    "500": {
      space: "oklch",
      lightnessPermyriad: 6520,
      chromaPermyriad: 1450,
      hueTenths: 1511,
    },
    "700": {
      space: "oklch",
      lightnessPermyriad: 6409,
      chromaPermyriad: 1450,
      hueTenths: 1511,
    },
    "800": {
      space: "oklch",
      lightnessPermyriad: 4870,
      chromaPermyriad: 900,
      hueTenths: 1511,
    },
  },
  attention: {
    "200": {
      space: "oklch",
      lightnessPermyriad: 9200,
      chromaPermyriad: 400,
      hueTenths: 725,
    },
    "500": {
      space: "oklch",
      lightnessPermyriad: 7206,
      chromaPermyriad: 1384,
      hueTenths: 725,
    },
    "700": {
      space: "oklch",
      lightnessPermyriad: 6643,
      chromaPermyriad: 1384,
      hueTenths: 725,
    },
    "800": {
      space: "oklch",
      lightnessPermyriad: 4870,
      chromaPermyriad: 900,
      hueTenths: 725,
    },
  },
  critical: {
    "200": {
      space: "oklch",
      lightnessPermyriad: 9200,
      chromaPermyriad: 400,
      hueTenths: 243,
    },
    "500": {
      space: "oklch",
      lightnessPermyriad: 6521,
      chromaPermyriad: 1703,
      hueTenths: 243,
    },
    "700": {
      space: "oklch",
      lightnessPermyriad: 6521,
      chromaPermyriad: 1703,
      hueTenths: 243,
    },
    "800": {
      space: "oklch",
      lightnessPermyriad: 4870,
      chromaPermyriad: 1100,
      hueTenths: 243,
    },
  },
} as const satisfies Readonly<
  Record<ToneName, Readonly<Record<ToneStep, OklchColorV1>>>
>

export type ThemeRecipeResult =
  | { readonly _tag: "Success"; readonly tokens: CompiledThemeTokensV1 }
  | {
      readonly _tag: "Failure"
      readonly failure: ThemeCompilationFailureV1
    }

export function assembleThemeTokens(
  profile: ThemeProfile,
  context: ThemeCompilationContextV1,
  converted: ReadonlyMap<ThemeCompiledColorIdV1, Srgb8ColorV1>,
): CompiledThemeTokensV1 {
  const color = (id: ThemeCompiledColorIdV1) => converted.get(id)!
  const canvas = color("source.background.canvas")
  const raised = color("source.background.raised")
  const sunken = color("source.background.sunken")
  const accentBase = color("source.accent")
  const foregroundBase = color("source.foreground.base")
  const onSolid =
    compareContrast(foregroundBase, raised, accentBase) >= 0
      ? foregroundBase
      : raised
  const translucent =
    profile.inputs.surfaceTreatment === "translucent" &&
    !context.reduceTransparency
  const surfaceAlpha = profile.appearance === "light" ? 1_200 : 900
  const borderAlpha = profile.appearance === "light" ? 3_000 : 2_800
  const baseBorderAlpha = profile.appearance === "light" ? 1_300 : 700
  const strongBorderAlpha = profile.appearance === "light" ? 2_200 : 1_300
  const haloAlpha = profile.appearance === "light" ? 1_800 : 1_000
  const selectionAlpha = profile.appearance === "light" ? 2_200 : 2_800

  const tone = (name: ToneName) => {
    const solid = color(`derived.${name}.solid`)
    return {
      version: 1 as const,
      solid,
      foreground: color(`derived.${name}.foreground`),
      surface: overlay(solid, surfaceAlpha),
      border: overlay(solid, borderAlpha),
    }
  }

  return {
    version: 1,
    surface: {
      canvas: opaque(canvas),
      chrome: opaque(color("source.background.chrome")),
      raised: translucent
        ? surfaceMaterial(raised, canvas, 6_000)
        : opaque(raised),
      hover: opaque(color("source.background.hover")),
      sunken: translucent
        ? surfaceMaterial(sunken, canvas, 7_800)
        : opaque(sunken),
    },
    foreground: {
      base: foregroundBase,
      muted: color("source.foreground.muted"),
      subtle: color("source.foreground.subtle"),
    },
    border: {
      base: overlay(foregroundBase, baseBorderAlpha),
      strong: overlay(foregroundBase, strongBorderAlpha),
    },
    accent: {
      base: accentBase,
      hover: color("derived.accent.hover"),
      active: color("derived.accent.active"),
      onSolid,
      onSurface: accentBase,
      surface: overlay(accentBase, surfaceAlpha),
      border: overlay(accentBase, borderAlpha),
    },
    positive: tone("positive"),
    attention: tone("attention"),
    critical: tone("critical"),
    focus: {
      ring: accentBase,
      halo: overlay(accentBase, haloAlpha),
    },
    selection: {
      surface: overlay(accentBase, selectionAlpha),
      foreground: foregroundBase,
      border: opaque(accentBase),
    },
    font: {
      ui: {
        family: profile.inputs.font.ui.family,
        regularWeight: profile.inputs.font.ui.weights.regular,
        strongWeight: profile.inputs.font.ui.weights.strong,
      },
      code: {
        family: profile.inputs.font.code.family,
        regularWeight: profile.inputs.font.code.weights.regular,
        strongWeight: profile.inputs.font.code.weights.strong,
      },
    },
  }
}

function opaque(color: Srgb8ColorV1): OpaqueThemePaintV1 {
  return { version: 1, kind: "opaque", color }
}

function overlay(
  source: Srgb8ColorV1,
  opacityPermyriad: OverlayThemePaintV1["opacityPermyriad"],
): OverlayThemePaintV1 {
  return { version: 1, kind: "overlay", source, opacityPermyriad }
}

function surfaceMaterial(
  source: Srgb8ColorV1,
  canvasBackstop: Srgb8ColorV1,
  opacityPermyriad: SurfaceMaterialThemePaintV1["opacityPermyriad"],
): SurfaceMaterialThemePaintV1 {
  return {
    version: 1,
    kind: "surface-material",
    source,
    opacityPermyriad,
    fallback: source,
    canvasBackstop,
  }
}
