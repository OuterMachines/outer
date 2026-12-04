import { Schema } from "effect"

export const PlaceRefSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)

export const PlaceSha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

export const PlacePositiveIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)

export const PlaceNonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)
