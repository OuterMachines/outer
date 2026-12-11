import { Data, Effect, Predicate, Schema } from "effect"

export const CanonicalJsonInputSchema = Schema.Unknown
export type CanonicalJsonInput = Schema.Schema.Type<
  typeof CanonicalJsonInputSchema
>

export function compareCanonicalText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export class CanonicalJsonError extends Data.TaggedError("CanonicalJsonError")<{
  readonly message: string
}> {}

const SHARED_STRING_MIN_LENGTH = 4096

type EncodedStrings = {
  known: Map<string, string> | undefined
  kept?: WeakMap<object, string>
}

function refuse(message: string): never {
  throw new CanonicalJsonError({ message })
}

function encodeFreshString(value: string): string {
  const encoded = JSON.stringify(value)
  if (encoded.includes("\\ud") && /[\uD800-\uDFFF]/u.test(value)) {
    return refuse("Canonical JSON requires well-formed Unicode strings")
  }
  return encoded
}

function encodeString(value: string, strings: EncodedStrings): string {
  if (value.length < SHARED_STRING_MIN_LENGTH) return encodeFreshString(value)
  strings.known ??= new Map()
  const known = strings.known.get(value)
  if (known !== undefined) return known
  const encoded = encodeFreshString(value)
  strings.known.set(value, encoded)
  return encoded
}

function encodeValue(
  value: Schema.Schema.Type<typeof CanonicalJsonInputSchema>,
  ancestors: Set<object>,
  strings: EncodedStrings,
): string {
  if (Predicate.isNull(value)) return "null"
  if (Predicate.isString(value)) return encodeString(value, strings)
  if (Predicate.isBoolean(value)) return value ? "true" : "false"
  if (Predicate.isNumber(value)) {
    if (!Number.isFinite(value)) {
      return refuse("Canonical JSON requires finite numbers")
    }
    return JSON.stringify(value)
  }
  if (!Predicate.isObjectOrArray(value)) {
    return refuse("Canonical JSON requires a JSON value")
  }
  const kept = strings.kept?.get(value)
  if (kept !== undefined) return kept
  if (ancestors.has(value)) {
    return refuse("Canonical JSON cannot encode cyclic values")
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    return refuse("Canonical JSON cannot encode symbol-keyed fields")
  }
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      const fields = Object.getOwnPropertyNames(value)
      if (fields.length !== value.length + 1) {
        return refuse(
          "Canonical JSON requires dense arrays without extra fields",
        )
      }
      const entries: string[] = []
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
        if (!descriptor || !Object.hasOwn(descriptor, "value")) {
          return refuse("Canonical JSON requires dense arrays of data values")
        }
        entries.push(encodeValue(descriptor.value, ancestors, strings))
      }
      return `[${entries.join(",")}]`
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      return refuse("Canonical JSON requires plain record objects")
    }
    const entries: string[] = []
    for (const key of Object.getOwnPropertyNames(value).sort(
      compareCanonicalText,
    )) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (
        !descriptor ||
        !Object.hasOwn(descriptor, "value") ||
        !descriptor.enumerable
      ) {
        return refuse("Canonical JSON requires enumerable data properties")
      }
      const encodedKey = encodeFreshString(key)
      if (Predicate.isUndefined(descriptor.value)) continue
      entries.push(
        `${encodedKey}:${encodeValue(descriptor.value, ancestors, strings)}`,
      )
    }
    return `{${entries.join(",")}}`
  } finally {
    ancestors.delete(value)
  }
}

export function canonicalJson(
  value: Schema.Schema.Type<typeof CanonicalJsonInputSchema>,
): string {
  return encodeValue(value, new Set(), { known: undefined })
}

function isPlainRecord(value: CanonicalJsonInput): boolean {
  if (typeof value !== "object" || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function sameEncodedValue(
  left: Schema.Schema.Type<typeof CanonicalJsonInputSchema>,
  right: Schema.Schema.Type<typeof CanonicalJsonInputSchema>,
  ancestors: Set<object>,
): boolean {
  if (typeof left === "number" || typeof right === "number") {
    return (
      typeof left === "number" &&
      typeof right === "number" &&
      Number.isFinite(left) &&
      Number.isFinite(right) &&
      left === right
    )
  }
  if (left === right) return true
  if (!Predicate.isObjectOrArray(left) || !Predicate.isObjectOrArray(right))
    return false
  if (ancestors.has(left)) return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false
    if (left.length !== right.length) return false
    ancestors.add(left)
    try {
      for (let index = 0; index < left.length; index += 1) {
        if (!Object.hasOwn(left, index) || !Object.hasOwn(right, index))
          return false
        if (!sameEncodedValue(left[index], right[index], ancestors))
          return false
      }
      return true
    } finally {
      ancestors.delete(left)
    }
  }
  if (!isPlainRecord(left) || !isPlainRecord(right)) return false
  const keys = Object.keys(left).filter((key) => left[key] !== undefined)
  if (
    keys.length !==
    Object.keys(right).filter((key) => right[key] !== undefined).length
  )
    return false
  ancestors.add(left)
  try {
    return keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        sameEncodedValue(left[key], right[key], ancestors),
    )
  } finally {
    ancestors.delete(left)
  }
}

export function sameCanonicalJson(
  left: Schema.Schema.Type<typeof CanonicalJsonInputSchema>,
  right: Schema.Schema.Type<typeof CanonicalJsonInputSchema>,
): boolean {
  return sameEncodedValue(left, right, new Set())
}

export type CanonicalJsonEncoder = {
  readonly encode: (
    value: Schema.Schema.Type<typeof CanonicalJsonInputSchema>,
  ) => string
  readonly encodeKept: (
    value: Schema.Schema.Type<typeof CanonicalJsonInputSchema>,
  ) => string
}

export function makeCanonicalJsonEncoder(): CanonicalJsonEncoder {
  const strings: EncodedStrings = { known: undefined }
  return {
    encode: (value) => encodeValue(value, new Set(), strings),
    encodeKept: (value) => {
      const encoded = encodeValue(value, new Set(), strings)
      if (Predicate.isObjectOrArray(value)) {
        strings.kept ??= new WeakMap()
        strings.kept.set(value, encoded)
      }
      return encoded
    },
  }
}

export function canonicalJsonBytes(
  value: Schema.Schema.Type<typeof CanonicalJsonInputSchema>,
): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(canonicalJson(value))
}

export function encodeCanonicalJson(
  value: Schema.Schema.Type<typeof CanonicalJsonInputSchema>,
): Effect.Effect<string, CanonicalJsonError> {
  return Effect.try({
    try: () => canonicalJson(value),
    catch: (cause) =>
      cause instanceof CanonicalJsonError
        ? cause
        : new CanonicalJsonError({
            message: "Canonical JSON admission failed",
          }),
  })
}
