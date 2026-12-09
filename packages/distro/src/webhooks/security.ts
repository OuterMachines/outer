import { timingSafeEqual } from "node:crypto"

export function timingSafeEqualBytes(input: {
  readonly actual: Uint8Array
  readonly expected: Uint8Array
}): boolean {
  const actual = Buffer.from(input.actual)
  const expected = Buffer.from(input.expected)
  const comparable = Buffer.alloc(expected.length)
  actual.copy(comparable, 0, 0, Math.min(actual.length, expected.length))
  return (
    actual.length === expected.length && timingSafeEqual(comparable, expected)
  )
}
