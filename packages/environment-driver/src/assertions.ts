import { Effect, Schema } from "effect"
import { CacheReuseSchema } from "#environment-driver/model-server"
import { driverError, PointerSchema } from "#environment-driver/contracts"
import { selectJson } from "#environment-driver/selection"
import * as Crypto from "@outer/utils/crypto"

const Size = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 1_048_576 }),
)
const Pattern = Schema.NonEmptyString.check(Schema.isMaxLength(512))

const ExpectationSchema = Schema.Union([
  Schema.Struct({ equals: Schema.Json }),
  Schema.Struct({
    oneOf: Schema.Array(Schema.Json).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(16),
    ),
  }),
  Schema.Struct({ present: Schema.Boolean }),
  Schema.Struct({
    length: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
  }),
  Schema.Struct({ contains: Schema.Json }),
  Schema.Struct({ everyEquals: Schema.Json }),
  Schema.Struct({ noneEquals: Schema.Json }),
  Schema.Struct({
    cacheReuse: Schema.Struct({
      previous: Schema.Literals(["all", "tools-system"]),
      maxNewBytes: Schema.optional(Schema.Json),
      minTokens: Schema.optional(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      ),
      sameConversation: Schema.optional(Schema.Boolean),
      system: Schema.optional(Schema.Literals(["required", "when-visible"])),
    }),
  }),
  Schema.Struct({ matches: Pattern }),
  Schema.Struct({ atMost: Schema.Json }),
  Schema.Struct({ atLeast: Schema.Finite }),
  Schema.Struct({ maxLength: Size }),
  Schema.Struct({ minLength: Size }),
  Schema.Struct({ maxBytes: Size }),
  Schema.Struct({ minBytes: Size }),
  Schema.Struct({
    sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  }),
])
type Expectation = typeof ExpectationSchema.Type

export const AssertionSchema = Schema.Struct({
  pointer: PointerSchema,
  expect: ExpectationSchema,
})

export const CaptureSchema = Schema.Struct({
  as: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
  pointer: PointerSchema,
  pattern: Schema.optional(Pattern),
})

type Resolve = (
  value: Schema.Json,
) => Effect.Effect<Schema.Json, ReturnType<typeof driverError>>

export function isObject(value: Schema.Json): value is Schema.JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function equivalent(left: Schema.Json, right: Schema.Json): boolean {
  if (left === right) return true
  if (Array.isArray(left) && Array.isArray(right))
    return (
      left.length === right.length &&
      left.every((value, index) => equivalent(value, right[index] ?? null))
    )
  if (!isObject(left) || !isObject(right)) return false
  const keys = Object.keys(left)
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        equivalent(left[key] ?? null, right[key] ?? null),
    )
  )
}

function expression(pattern: string) {
  return Effect.try({
    try: () => new RegExp(pattern, "u"),
    catch: () =>
      driverError(
        "invalid_input",
        `The pattern ${pattern} is not a valid regular expression.`,
      ),
  })
}

function extent(value: Schema.Json) {
  return typeof value === "string" || Array.isArray(value) ? value.length : null
}

function bytes(value: Schema.Json) {
  return new TextEncoder().encode(
    typeof value === "string" ? value : JSON.stringify(value),
  ).byteLength
}

function sha256Of(text: string) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest(
      "SHA-256",
      new TextEncoder().encode(text),
    )
    return [...digest]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("")
  }).pipe(
    Effect.mapError(() =>
      driverError("verification_failed", "The digest could not be computed."),
    ),
  )
}

export function describeObserved(value: Schema.Json) {
  const text = JSON.stringify(value)
  return text.length > 240 ? `${text.slice(0, 240)}…` : text
}

export function meetsExpectation(
  observed: Schema.Json,
  expected: Expectation,
  resolve: Resolve,
) {
  return Effect.gen(function* () {
    if ("equals" in expected)
      return equivalent(observed, yield* resolve(expected.equals))
    if ("oneOf" in expected)
      return (yield* Effect.forEach(expected.oneOf, resolve)).some(
        (candidate) => equivalent(observed, candidate),
      )
    if ("present" in expected) return (observed !== null) === expected.present
    if ("length" in expected)
      return Array.isArray(observed) && observed.length === expected.length
    if ("contains" in expected) {
      const wanted = yield* resolve(expected.contains)
      if (typeof observed === "string")
        return typeof wanted === "string" && observed.includes(wanted)
      return (
        Array.isArray(observed) &&
        observed.some((member) => equivalent(member, wanted))
      )
    }
    if ("everyEquals" in expected) {
      const wanted = yield* resolve(expected.everyEquals)
      return (
        Array.isArray(observed) &&
        observed.length > 0 &&
        observed.every((member) => equivalent(member, wanted))
      )
    }
    if ("noneEquals" in expected) {
      const unwanted = yield* resolve(expected.noneEquals)
      return (
        Array.isArray(observed) &&
        !observed.some((member) => equivalent(member, unwanted))
      )
    }
    if ("cacheReuse" in expected) {
      if (!Schema.is(CacheReuseSchema)(observed)) return false
      const wanted = expected.cacheReuse
      if (wanted.maxNewBytes !== undefined) {
        const limit = yield* resolve(wanted.maxNewBytes)
        if (
          !Schema.is(Size)(limit) ||
          observed.bytes < observed.reusedBytes ||
          observed.bytes - observed.reusedBytes > limit
        )
          return false
      }
      return (
        observed.status === "compared" &&
        observed.previousRequestId !== null &&
        observed.estimate.read >= (wanted.minTokens ?? 1) &&
        (wanted.sameConversation === undefined ||
          observed.sameConversation === wanted.sameConversation) &&
        (wanted.previous === "all"
          ? observed.completePrevious &&
            (observed.coverage !== "cursor-history" ||
              observed.sameConversation === true)
          : observed.sections.tools.identical &&
            (observed.coverage === "provider-prompt"
              ? observed.sections.system.bytes > 0 &&
                observed.sections.system.identical
              : wanted.system === "when-visible"))
      )
    }
    if ("matches" in expected)
      return (
        typeof observed === "string" &&
        (yield* expression(expected.matches)).test(observed)
      )
    if ("atMost" in expected) {
      const limit = yield* resolve(expected.atMost)
      return (
        typeof observed === "number" &&
        typeof limit === "number" &&
        observed <= limit
      )
    }
    if ("atLeast" in expected)
      return typeof observed === "number" && observed >= expected.atLeast
    if ("sha256" in expected) {
      for (const text of strings(observed))
        if ((yield* sha256Of(text)) === expected.sha256) return true
      return false
    }
    const size = extent(observed)
    if ("maxLength" in expected)
      return size !== null && size <= expected.maxLength
    if ("minLength" in expected)
      return size !== null && size >= expected.minLength
    if (observed === null) return false
    if ("maxBytes" in expected) return bytes(observed) <= expected.maxBytes
    return bytes(observed) >= expected.minBytes
  })
}

function strings(value: Schema.Json, depth = 0): ReadonlyArray<string> {
  if (typeof value === "string") return [value]
  if (!Array.isArray(value) || depth > 4) return []
  return value.slice(0, 1000).flatMap((member) => strings(member, depth + 1))
}

export function captureValue(
  value: Schema.Json,
  capture: typeof CaptureSchema.Type,
) {
  return Effect.gen(function* () {
    const selected = yield* selectJson(value, capture.pointer)
    if (selected === null)
      return yield* driverError(
        "verification_failed",
        `Capture ${capture.as} found no value at ${capture.pointer}.`,
      )
    if (capture.pattern === undefined) return selected
    const candidates = strings(selected)
    if (candidates.length === 0)
      return yield* driverError(
        "verification_failed",
        `Capture ${capture.as} needs a string, or arrays of strings, at ${capture.pointer} to apply its pattern.`,
      )
    const pattern = yield* expression(capture.pattern)
    const found = candidates
      .map((candidate) => pattern.exec(candidate))
      .find((match) => match !== null)
    const captured = found?.[1] ?? found?.[0]
    if (captured === undefined)
      return yield* driverError(
        "verification_failed",
        `Capture ${capture.as} found no match for its pattern at ${capture.pointer}.`,
      )
    return captured
  })
}
