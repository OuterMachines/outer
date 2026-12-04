import type {
  CompiledThemeTokensV1,
  OpaqueThemePaintV1,
  Srgb8ColorV1,
  SurfaceMaterialThemePaintV1,
  ThemePaintV1,
  ThemeRendererGenerationDataV3,
} from "@outer/design-contract"

export type ThemePropertyEntry = readonly [name: string, value: string]

const colorValue = (color: Srgb8ColorV1): string =>
  `rgb(${color.red} ${color.green} ${color.blue})`

const opacityPercentage = (opacityPermyriad: number): string => {
  const fractional = opacityPermyriad % 100
  const whole = (opacityPermyriad - fractional) / 100
  if (fractional === 0) return `${whole}%`
  const fraction = fractional.toString().padStart(2, "0").replace(/0+$/u, "")
  return `${whole}.${fraction}%`
}

const paintValue = (paint: ThemePaintV1): string => {
  if (paint.kind === "opaque") return colorValue(paint.color)
  return `${colorValue(paint.source).slice(0, -1)} / ${opacityPercentage(paint.opacityPermyriad)})`
}

const pair = (light: string, dark: string): string =>
  `light-dark(${light}, ${dark})`

const colorPair = (light: Srgb8ColorV1, dark: Srgb8ColorV1): string =>
  pair(colorValue(light), colorValue(dark))

const paintPair = (light: ThemePaintV1, dark: ThemePaintV1): string =>
  pair(paintValue(light), paintValue(dark))

type RegionPaint = OpaqueThemePaintV1 | SurfaceMaterialThemePaintV1

const materialFallback = (paint: RegionPaint): string =>
  colorValue(paint.kind === "opaque" ? paint.color : paint.fallback)

const materialBackdropFilter = (paint: RegionPaint): string =>
  paint.kind === "surface-material" ? "blur(32px)" : "none"

type ThemeFontFamily =
  | CompiledThemeTokensV1["font"]["ui"]["family"]
  | CompiledThemeTokensV1["font"]["code"]["family"]

const fontFamilies = {
  "outer.geist": '"Geist Variable", system-ui, sans-serif',
  "system.ui": "system-ui, sans-serif",
  "outer.geist-mono": '"Geist Mono Variable", ui-monospace, monospace',
  "system.monospace": "ui-monospace, monospace",
} as const satisfies Record<ThemeFontFamily, string>

const fontFamily = (family: ThemeFontFamily): string => fontFamilies[family]

const entry = (name: string, value: string): ThemePropertyEntry =>
  Object.freeze([name, value] as const)

export function makeThemePropertyEntries(
  light: ThemeRendererGenerationDataV3,
  dark: ThemeRendererGenerationDataV3,
): ReadonlyArray<ThemePropertyEntry> {
  const l = light.output
  const d = dark.output
  return Object.freeze([
    entry(
      "--outer-surface-canvas",
      paintPair(l.surface.canvas, d.surface.canvas),
    ),
    entry(
      "--outer-surface-chrome",
      paintPair(l.surface.chrome, d.surface.chrome),
    ),
    entry(
      "--outer-surface-raised",
      paintPair(l.surface.raised, d.surface.raised),
    ),
    entry("--outer-surface-hover", paintPair(l.surface.hover, d.surface.hover)),
    entry(
      "--outer-surface-sunken",
      paintPair(l.surface.sunken, d.surface.sunken),
    ),
    entry(
      "--outer-workspace-canvas-frame",
      paintPair(l.surface.chrome, d.surface.hover),
    ),
    entry(
      "--outer-workspace-canvas-frame-opaque",
      pair(
        materialFallback(l.surface.chrome),
        materialFallback(d.surface.raised),
      ),
    ),
    entry(
      "--outer-workspace-canvas-content",
      pair(paintValue(l.surface.sunken), materialFallback(d.surface.raised)),
    ),
    // The selected navigation row is a translucent tint in both themes: on
    // light the raised surface's colour at 40%, a lighter row that still lets
    // the canvas through, where the 60% material read as a white slab.
    entry(
      "--outer-navigation-selected",
      pair(
        `${materialFallback(l.surface.raised).slice(0, -1)} / 40%)`,
        paintValue(d.border.base),
      ),
    ),
    entry(
      "--outer-surface-raised-fallback",
      pair(
        materialFallback(l.surface.raised),
        materialFallback(d.surface.raised),
      ),
    ),
    entry(
      "--outer-surface-sunken-fallback",
      pair(
        materialFallback(l.surface.sunken),
        materialFallback(d.surface.sunken),
      ),
    ),
    entry(
      "--outer-surface-raised-backdrop-filter-light",
      materialBackdropFilter(l.surface.raised),
    ),
    entry(
      "--outer-surface-raised-backdrop-filter-dark",
      materialBackdropFilter(d.surface.raised),
    ),
    entry(
      "--outer-surface-sunken-backdrop-filter-light",
      materialBackdropFilter(l.surface.sunken),
    ),
    entry(
      "--outer-surface-sunken-backdrop-filter-dark",
      materialBackdropFilter(d.surface.sunken),
    ),
    entry(
      "--outer-foreground-base",
      colorPair(l.foreground.base, d.foreground.base),
    ),
    entry(
      "--outer-foreground-muted",
      colorPair(l.foreground.muted, d.foreground.muted),
    ),
    entry(
      "--outer-foreground-subtle",
      colorPair(l.foreground.subtle, d.foreground.subtle),
    ),
    entry("--outer-border-base", paintPair(l.border.base, d.border.base)),
    entry("--outer-border-strong", paintPair(l.border.strong, d.border.strong)),
    entry("--outer-highlight", paintPair(l.border.strong, d.border.strong)),
    entry("--outer-accent-base", colorPair(l.accent.base, d.accent.base)),
    entry("--outer-accent-hover", colorPair(l.accent.hover, d.accent.hover)),
    entry("--outer-accent-active", colorPair(l.accent.active, d.accent.active)),
    entry(
      "--outer-accent-on-solid",
      colorPair(l.accent.onSolid, d.accent.onSolid),
    ),
    entry(
      "--outer-accent-on-surface",
      colorPair(l.accent.onSurface, d.accent.onSurface),
    ),
    entry(
      "--outer-accent-surface",
      paintPair(l.accent.surface, d.accent.surface),
    ),
    entry("--outer-accent-border", paintPair(l.accent.border, d.accent.border)),
    entry(
      "--outer-positive-solid",
      colorPair(l.positive.solid, d.positive.solid),
    ),
    entry(
      "--outer-positive-foreground",
      colorPair(l.positive.foreground, d.positive.foreground),
    ),
    entry(
      "--outer-positive-surface",
      paintPair(l.positive.surface, d.positive.surface),
    ),
    entry(
      "--outer-positive-border",
      paintPair(l.positive.border, d.positive.border),
    ),
    entry(
      "--outer-attention-solid",
      colorPair(l.attention.solid, d.attention.solid),
    ),
    entry(
      "--outer-attention-foreground",
      colorPair(l.attention.foreground, d.attention.foreground),
    ),
    entry(
      "--outer-attention-surface",
      paintPair(l.attention.surface, d.attention.surface),
    ),
    entry(
      "--outer-attention-border",
      paintPair(l.attention.border, d.attention.border),
    ),
    entry(
      "--outer-critical-solid",
      colorPair(l.critical.solid, d.critical.solid),
    ),
    entry(
      "--outer-critical-foreground",
      colorPair(l.critical.foreground, d.critical.foreground),
    ),
    entry(
      "--outer-critical-surface",
      paintPair(l.critical.surface, d.critical.surface),
    ),
    entry(
      "--outer-critical-border",
      paintPair(l.critical.border, d.critical.border),
    ),
    entry("--outer-focus-ring", colorPair(l.focus.ring, d.focus.ring)),
    entry("--outer-focus-halo", paintPair(l.focus.halo, d.focus.halo)),
    entry(
      "--outer-selection-surface",
      paintPair(l.selection.surface, d.selection.surface),
    ),
    entry(
      "--outer-selection-foreground",
      colorPair(l.selection.foreground, d.selection.foreground),
    ),
    entry(
      "--outer-selection-border",
      paintPair(l.selection.border, d.selection.border),
    ),
    entry("--outer-font-ui-family-light", fontFamily(l.font.ui.family)),
    entry("--outer-font-ui-family-dark", fontFamily(d.font.ui.family)),
    entry(
      "--outer-font-ui-regular-weight-light",
      String(l.font.ui.regularWeight),
    ),
    entry(
      "--outer-font-ui-regular-weight-dark",
      String(d.font.ui.regularWeight),
    ),
    entry(
      "--outer-font-ui-strong-weight-light",
      String(l.font.ui.strongWeight),
    ),
    entry("--outer-font-ui-strong-weight-dark", String(d.font.ui.strongWeight)),
    entry("--outer-font-code-family-light", fontFamily(l.font.code.family)),
    entry("--outer-font-code-family-dark", fontFamily(d.font.code.family)),
    entry(
      "--outer-font-code-regular-weight-light",
      String(l.font.code.regularWeight),
    ),
    entry(
      "--outer-font-code-regular-weight-dark",
      String(d.font.code.regularWeight),
    ),
    entry(
      "--outer-font-code-strong-weight-light",
      String(l.font.code.strongWeight),
    ),
    entry(
      "--outer-font-code-strong-weight-dark",
      String(d.font.code.strongWeight),
    ),
  ])
}
