import { Schema } from "effect"

const largestExactNumber = BigInt(Number.MAX_SAFE_INTEGER)
const natural = Schema.BigInt.check(Schema.isGreaterThanOrEqualToBigInt(0n))
const decimal = Schema.String.check(
  Schema.isPattern(/^[1-9][0-9]{15,}$/u),
  Schema.makeFilter((value) =>
    value.length > 16 ||
    (value.length === 16 && value > largestExactNumber.toString())
      ? undefined
      : "Use an integer for byte counts that fit in an exact number.",
  ),
)
export const ByteCountSchema = Schema.Union([
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  decimal,
])
export type ByteCount = typeof ByteCountSchema.Type
const decodeCount = Schema.decodeUnknownSync(ByteCountSchema)
const decodeNatural = Schema.decodeUnknownSync(natural)

export function byteCount(value: ByteCount): bigint {
  return BigInt(decodeCount(value))
}

export function wireByteCount(value: bigint): ByteCount {
  const count = decodeNatural(value)
  return count <= largestExactNumber ? Number(count) : count.toString()
}
