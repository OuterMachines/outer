import type {
  CompiledThemeTokensV1,
  OpaqueThemePaintV1,
  OverlayThemePaintV1,
  Srgb8ColorV1,
  SurfaceMaterialThemePaintV1,
  ThemeAccessibilityPairIdV1,
  ThemeAccessibilityViolationV1,
} from "#contracts/theme-compiler"
import type { ThemeContrast } from "#contracts/theme-profile"
import {
  THEME_FIXED_SCALE,
  root5OfPower12,
  roundDiv,
} from "#internal/fixed-theme-arithmetic"

const wcagBreakpoint = 40_450_000_000_000_000_000_000n
const contrastOffset = THEME_FIXED_SCALE / 20n

const hostNames = ["canvas", "chrome", "raised", "hover", "sunken"] as const
const foregroundNames = ["base", "muted", "subtle"] as const
const toneNames = ["positive", "attention", "critical"] as const
const accentVariantNames = ["base", "hover", "active"] as const
const solidNames = ["accent", "positive", "attention", "critical"] as const

function compositeChannel(source: number, backdrop: number, opacity: number) {
  const opacityInteger = BigInt(opacity)
  const numerator =
    BigInt(source) * opacityInteger +
    BigInt(backdrop) * (10_000n - opacityInteger)
  return Number((numerator + 5_000n) / 10_000n)
}

export function compositeSrgb8(
  source: Srgb8ColorV1,
  backdrop: Srgb8ColorV1,
  opacityPermyriad: number,
): Srgb8ColorV1 {
  return {
    version: 1,
    red: compositeChannel(source.red, backdrop.red, opacityPermyriad),
    green: compositeChannel(source.green, backdrop.green, opacityPermyriad),
    blue: compositeChannel(source.blue, backdrop.blue, opacityPermyriad),
  }
}

function linearizeByte(value: number): bigint {
  const channel = roundDiv(BigInt(value) * THEME_FIXED_SCALE, 255n)
  if (channel <= wcagBreakpoint) {
    return roundDiv(100n * channel, 1_292n)
  }
  const adjusted = roundDiv(1_000n * channel + 55n * THEME_FIXED_SCALE, 1_055n)
  return root5OfPower12(adjusted)
}

function relativeLuminance(color: Srgb8ColorV1): bigint {
  return roundDiv(
    2_126n * linearizeByte(color.red) +
      7_152n * linearizeByte(color.green) +
      722n * linearizeByte(color.blue),
    10_000n,
  )
}

function contrastFraction(
  foreground: Srgb8ColorV1,
  background: Srgb8ColorV1,
): readonly [numerator: bigint, denominator: bigint] {
  const foregroundLuminance = relativeLuminance(foreground)
  const backgroundLuminance = relativeLuminance(background)
  const high =
    foregroundLuminance >= backgroundLuminance
      ? foregroundLuminance
      : backgroundLuminance
  const low =
    foregroundLuminance >= backgroundLuminance
      ? backgroundLuminance
      : foregroundLuminance
  return [high + contrastOffset, low + contrastOffset]
}

export function compareContrast(
  left: Srgb8ColorV1,
  right: Srgb8ColorV1,
  background: Srgb8ColorV1,
): number {
  const [leftNumerator, leftDenominator] = contrastFraction(left, background)
  const [rightNumerator, rightDenominator] = contrastFraction(right, background)
  const leftProduct = leftNumerator * rightDenominator
  const rightProduct = rightNumerator * leftDenominator
  return leftProduct < rightProduct ? -1 : leftProduct > rightProduct ? 1 : 0
}

function meetsContrast(
  foreground: Srgb8ColorV1,
  background: Srgb8ColorV1,
  requiredContrastMilli: 3_000 | 4_500 | 7_000,
): boolean {
  const [numerator, denominator] = contrastFraction(foreground, background)
  switch (requiredContrastMilli) {
    case 3_000:
      return numerator >= 3n * denominator
    case 4_500:
      return 2n * numerator >= 9n * denominator
    case 7_000:
      return numerator >= 7n * denominator
  }
  return requiredContrastMilli
}

function resolveSurface(
  paint: OpaqueThemePaintV1 | SurfaceMaterialThemePaintV1,
): Srgb8ColorV1 {
  return paint.kind === "opaque"
    ? paint.color
    : compositeSrgb8(paint.source, paint.canvasBackstop, paint.opacityPermyriad)
}

function resolveOverlay(
  paint: OverlayThemePaintV1,
  background: Srgb8ColorV1,
): Srgb8ColorV1 {
  return compositeSrgb8(paint.source, background, paint.opacityPermyriad)
}

function requiredThreshold(
  contrast: ThemeContrast,
  text: boolean,
): 3_000 | 4_500 | 7_000 {
  if (contrast === "increased") return text ? 7_000 : 4_500
  return text ? 4_500 : 3_000
}

function violation(
  pair: ThemeAccessibilityPairIdV1,
  requiredContrastMilli: 3_000 | 4_500 | 7_000,
): ThemeAccessibilityViolationV1 {
  return { version: 1, pair, requiredContrastMilli }
}

export function evaluateThemeAccessibility(
  tokens: CompiledThemeTokensV1,
  contrast: ThemeContrast,
): ReadonlyArray<ThemeAccessibilityViolationV1> {
  const hosts = {
    canvas: resolveSurface(tokens.surface.canvas),
    chrome: resolveSurface(tokens.surface.chrome),
    raised: resolveSurface(tokens.surface.raised),
    hover: resolveSurface(tokens.surface.hover),
    sunken: resolveSurface(tokens.surface.sunken),
  }
  const violations: Array<ThemeAccessibilityViolationV1> = []
  const textThreshold = requiredThreshold(contrast, true)
  const nonTextThreshold = requiredThreshold(contrast, false)

  for (const foregroundName of foregroundNames) {
    for (const hostName of hostNames) {
      if (
        !meetsContrast(
          tokens.foreground[foregroundName],
          hosts[hostName],
          textThreshold,
        )
      ) {
        violations.push(
          violation(
            `foreground.${foregroundName}.on.surface.${hostName}`,
            textThreshold,
          ),
        )
      }
    }
  }

  for (const variant of accentVariantNames) {
    if (
      !meetsContrast(
        tokens.accent.onSolid,
        tokens.accent[variant],
        textThreshold,
      )
    ) {
      violations.push(violation(`accent.on-solid.on.${variant}`, textThreshold))
    }
  }

  for (const toneName of toneNames) {
    const tone = tokens[toneName]
    const surface = resolveOverlay(tone.surface, hosts.canvas)
    if (!meetsContrast(tone.foreground, surface, textThreshold)) {
      violations.push(
        violation(`tone.${toneName}.foreground.on.surface`, textThreshold),
      )
    }
  }

  for (const hostName of hostNames) {
    const surface = resolveOverlay(tokens.selection.surface, hosts[hostName])
    if (!meetsContrast(tokens.selection.foreground, surface, textThreshold)) {
      violations.push(
        violation(`selection.foreground.on.surface.${hostName}`, textThreshold),
      )
    }
  }

  for (const hostName of hostNames) {
    if (!meetsContrast(tokens.focus.ring, hosts[hostName], nonTextThreshold)) {
      violations.push(
        violation(`focus.ring.on.surface.${hostName}`, nonTextThreshold),
      )
    }
  }

  for (const solidName of solidNames) {
    const solid =
      solidName === "accent" ? tokens.accent.base : tokens[solidName].solid
    for (const hostName of hostNames) {
      if (!meetsContrast(solid, hosts[hostName], nonTextThreshold)) {
        violations.push(
          violation(
            `${solidName}.solid.on.surface.${hostName}`,
            nonTextThreshold,
          ),
        )
      }
    }
  }

  for (const hostName of hostNames) {
    if (
      !meetsContrast(
        tokens.selection.border.color,
        hosts[hostName],
        nonTextThreshold,
      )
    ) {
      violations.push(
        violation(`selection.border.on.surface.${hostName}`, nonTextThreshold),
      )
    }
  }

  return violations
}
