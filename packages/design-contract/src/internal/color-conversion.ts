import type {
  Srgb8ColorV1,
  ThemeCompilationFailureV1,
  ThemeCompiledColorIdV1,
} from "#contracts/theme-compiler"
import type { OklchColorV1 } from "#contracts/theme-profile"
import {
  THEME_FIXED_HALF_SCALE,
  THEME_FIXED_SCALE,
  fixedCoefficient10,
  multiplyFixed,
  root12OfPower5,
  rotateHueTenths,
  roundDiv,
} from "#internal/fixed-theme-arithmetic"

const gamutTolerance = 10n ** 12n
const srgbLinearBreakpoint = 3_130_800_000_000_000_000_000n

const lA = fixedCoefficient10(3_963_377_774n)
const lB = fixedCoefficient10(2_158_037_573n)
const mA = fixedCoefficient10(-1_055_613_458n)
const mB = fixedCoefficient10(-638_541_728n)
const sA = fixedCoefficient10(-894_841_775n)
const sB = fixedCoefficient10(-12_914_855_480n)

const redL = fixedCoefficient10(40_767_416_621n)
const redM = fixedCoefficient10(-33_077_115_913n)
const redS = fixedCoefficient10(2_309_699_292n)
const greenL = fixedCoefficient10(-12_684_380_046n)
const greenM = fixedCoefficient10(26_097_574_011n)
const greenS = fixedCoefficient10(-3_413_193_965n)
const blueL = fixedCoefficient10(-41_960_863n)
const blueM = fixedCoefficient10(-7_034_186_147n)
const blueS = fixedCoefficient10(17_076_147_010n)

type ColorConversionResult =
  | { readonly _tag: "Success"; readonly color: Srgb8ColorV1 }
  | {
      readonly _tag: "Failure"
      readonly failure: ThemeCompilationFailureV1
    }

function outOfGamut(
  color: ThemeCompiledColorIdV1,
  channel: "red" | "green" | "blue",
): ColorConversionResult {
  return {
    _tag: "Failure",
    failure: {
      version: 1,
      _tag: "ThemeColorOutOfGamut",
      color,
      channel,
    },
  }
}

function boundedLinear(
  value: bigint,
  color: ThemeCompiledColorIdV1,
  channel: "red" | "green" | "blue",
): bigint | ColorConversionResult {
  if (value < -gamutTolerance || value > THEME_FIXED_SCALE + gamutTolerance) {
    return outOfGamut(color, channel)
  }
  if (value <= 0n) return 0n
  if (value >= THEME_FIXED_SCALE) return THEME_FIXED_SCALE
  return value
}

function compand(linear: bigint): bigint {
  if (linear <= srgbLinearBreakpoint) {
    return roundDiv(1_292n * linear, 100n)
  }
  return roundDiv(
    1_055n * root12OfPower5(linear) - 55n * THEME_FIXED_SCALE,
    1_000n,
  )
}

function quantize(encoded: bigint): number {
  return Number((encoded * 255n + THEME_FIXED_HALF_SCALE) / THEME_FIXED_SCALE)
}

export function convertOklchToSrgb8(
  input: OklchColorV1,
  colorId: ThemeCompiledColorIdV1,
): ColorConversionResult {
  const lightness = BigInt(input.lightnessPermyriad) * 10n ** 20n
  const chroma = BigInt(input.chromaPermyriad) * 10n ** 20n
  const rotation = rotateHueTenths(input.hueTenths)
  const a = multiplyFixed(chroma, rotation.cosine)
  const b = multiplyFixed(chroma, rotation.sine)

  const l0 = lightness + multiplyFixed(lA, a) + multiplyFixed(lB, b)
  const m0 = lightness + multiplyFixed(mA, a) + multiplyFixed(mB, b)
  const s0 = lightness + multiplyFixed(sA, a) + multiplyFixed(sB, b)
  const l = multiplyFixed(multiplyFixed(l0, l0), l0)
  const m = multiplyFixed(multiplyFixed(m0, m0), m0)
  const s = multiplyFixed(multiplyFixed(s0, s0), s0)

  const redLinear =
    multiplyFixed(redL, l) + multiplyFixed(redM, m) + multiplyFixed(redS, s)
  const greenLinear =
    multiplyFixed(greenL, l) +
    multiplyFixed(greenM, m) +
    multiplyFixed(greenS, s)
  const blueLinear =
    multiplyFixed(blueL, l) + multiplyFixed(blueM, m) + multiplyFixed(blueS, s)

  const red = boundedLinear(redLinear, colorId, "red")
  if (typeof red !== "bigint") return red
  const green = boundedLinear(greenLinear, colorId, "green")
  if (typeof green !== "bigint") return green
  const blue = boundedLinear(blueLinear, colorId, "blue")
  if (typeof blue !== "bigint") return blue

  return {
    _tag: "Success",
    color: {
      version: 1,
      red: quantize(compand(red)),
      green: quantize(compand(green)),
      blue: quantize(compand(blue)),
    },
  }
}
