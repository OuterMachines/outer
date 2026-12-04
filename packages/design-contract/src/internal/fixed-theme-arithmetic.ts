export const THEME_FIXED_SCALE = 10n ** 24n
export const THEME_FIXED_HALF_SCALE = THEME_FIXED_SCALE / 2n

const rotationCosineStep = 999_998_476_913_287_698_802_335n
const rotationSineStep = 1_745_328_365_898_308_835_778n
const scalePowerSeven = THEME_FIXED_SCALE ** 7n

type ThemeRotation = {
  readonly cosine: bigint
  readonly sine: bigint
}

export function roundDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new RangeError("roundDiv requires a positive denominator")
  }
  const negative = numerator < 0n
  const absolute = negative ? -numerator : numerator
  const quotient = absolute / denominator
  const remainder = absolute % denominator
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient
  return negative ? -rounded : rounded
}

export function multiplyFixed(left: bigint, right: bigint): bigint {
  return roundDiv(left * right, THEME_FIXED_SCALE)
}

export function fixedCoefficient10(value: bigint): bigint {
  return value * 10n ** 14n
}

export function rotateHueTenths(hueTenths: number): ThemeRotation {
  if (!Number.isSafeInteger(hueTenths) || hueTenths < 0 || hueTenths > 3_599) {
    throw new RangeError("Expected hue tenths from 0 through 3599")
  }
  const quadrant = (hueTenths - (hueTenths % 900)) / 900
  const remainder = hueTenths % 900
  let x = THEME_FIXED_SCALE
  let y = 0n
  for (let index = 0; index < remainder; index += 1) {
    const oldX = x
    const oldY = y
    x = roundDiv(
      oldX * rotationCosineStep - oldY * rotationSineStep,
      THEME_FIXED_SCALE,
    )
    y = roundDiv(
      oldX * rotationSineStep + oldY * rotationCosineStep,
      THEME_FIXED_SCALE,
    )
  }
  switch (quadrant) {
    case 0:
      return { cosine: x, sine: y }
    case 1:
      return { cosine: -y, sine: x }
    case 2:
      return { cosine: -x, sine: -y }
    case 3:
      return { cosine: y, sine: -x }
  }
  throw new RangeError("Expected a normalized hue quadrant")
}

function nearestIntegerRoot(target: bigint, power: bigint): bigint {
  let lower = 0n
  let upper = THEME_FIXED_SCALE
  while (lower <= upper) {
    const middle = (lower + upper) / 2n
    const powered = middle ** power
    if (powered <= target) {
      lower = middle + 1n
    } else {
      upper = middle - 1n
    }
  }
  const floor = upper
  const ceiling = floor + 1n
  const floorDistance = target - floor ** power
  const ceilingDistance = ceiling ** power - target
  return ceilingDistance <= floorDistance ? ceiling : floor
}

function nearestScaledFifthRoot(target: bigint): bigint {
  let lower = 0n
  let upper = THEME_FIXED_SCALE
  while (lower <= upper) {
    const middle = (lower + upper) / 2n
    const powered = middle ** 5n * scalePowerSeven
    if (powered <= target) {
      lower = middle + 1n
    } else {
      upper = middle - 1n
    }
  }
  const floor = upper
  const ceiling = floor + 1n
  const floorDistance = target - floor ** 5n * scalePowerSeven
  const ceilingDistance = ceiling ** 5n * scalePowerSeven - target
  return ceilingDistance <= floorDistance ? ceiling : floor
}

export function root12OfPower5(value: bigint): bigint {
  if (value < 0n || value > THEME_FIXED_SCALE) {
    throw new RangeError("Expected a bounded fixed channel")
  }
  return nearestIntegerRoot(value ** 5n * scalePowerSeven, 12n)
}

export function root5OfPower12(value: bigint): bigint {
  if (value < 0n || value > THEME_FIXED_SCALE) {
    throw new RangeError("Expected a bounded fixed channel")
  }
  return nearestScaledFifthRoot(value ** 12n)
}
