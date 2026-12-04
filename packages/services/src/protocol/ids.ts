import { Schema } from "effect"

/**
 * Canonical protocol ID. Reverse-dotted, rooted in the `outer.` namespace:
 * `outer.model`, `outer.trigger`.
 */
export const ProtocolIdSchema = Schema.String.check(
  Schema.isPattern(/^outer\.[a-z0-9]+(?:[.-][a-z0-9]+)*$/),
).pipe(Schema.brand("ProtocolId"))
export type ProtocolId = Schema.Schema.Type<typeof ProtocolIdSchema>

/**
 * Protocol semver. Plain `major.minor.patch`; evolution mechanics are S105,
 * the written stability policy is
 * `products/docs/src/content/docs/reference/protocol-stability.mdx`.
 */
export const ProtocolVersionSchema = Schema.String.check(
  Schema.isPattern(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
).pipe(Schema.brand("ProtocolVersion"))
export type ProtocolVersion = Schema.Schema.Type<typeof ProtocolVersionSchema>

/**
 * Protocol compatibility range. S105 intentionally keeps the grammar small:
 * `^major.minor.patch` means any registry version with the same major whose
 * version is not older than the declared floor. The policy doc defines what
 * kinds of protocol changes may stay inside that same major.
 */
export const ProtocolVersionRangeSchema = Schema.String.check(
  Schema.isPattern(/^\^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
).pipe(Schema.brand("ProtocolVersionRange"))
export type ProtocolVersionRange = Schema.Schema.Type<
  typeof ProtocolVersionRangeSchema
>

export const ProtocolRegistryKeySchema = Schema.String.check(
  Schema.isPattern(/^outer\.[a-z0-9]+(?:[.-][a-z0-9]+)*@(0|[1-9]\d*)$/),
).pipe(Schema.brand("ProtocolRegistryKey"))
export type ProtocolRegistryKey = Schema.Schema.Type<
  typeof ProtocolRegistryKeySchema
>

/**
 * The branded constant a typed protocol reference carries (S102 consumes
 * this): ID, implemented version, and the S105 compatibility range.
 */
export const ProtocolRefSchema = Schema.Struct({
  id: ProtocolIdSchema,
  version: ProtocolVersionSchema,
  range: Schema.optional(ProtocolVersionRangeSchema),
})
export type ProtocolRef = Schema.Schema.Type<typeof ProtocolRefSchema>

export const decodeProtocolId = Schema.decodeUnknownSync(ProtocolIdSchema)
export const decodeProtocolVersion = Schema.decodeUnknownSync(
  ProtocolVersionSchema,
)
export const decodeProtocolVersionRange = Schema.decodeUnknownSync(
  ProtocolVersionRangeSchema,
)
export const decodeProtocolRegistryKey = Schema.decodeUnknownSync(
  ProtocolRegistryKeySchema,
)
export const decodeProtocolRef = Schema.decodeUnknownSync(ProtocolRefSchema)

export type ProtocolVersionParts = {
  readonly major: number
  readonly minor: number
  readonly patch: number
}

export function protocolVersionParts(
  version: string,
): ProtocolVersionParts | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version)
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  return Number.isSafeInteger(major) &&
    Number.isSafeInteger(minor) &&
    Number.isSafeInteger(patch)
    ? { major, minor, patch }
    : null
}

export function protocolVersionCompare(left: string, right: string): number {
  const leftParts = protocolVersionParts(left)
  const rightParts = protocolVersionParts(right)
  if (!leftParts || !rightParts) {
    throw new Error(
      `Cannot compare invalid protocol versions "${left}" and "${right}".`,
    )
  }
  return (
    leftParts.major - rightParts.major ||
    leftParts.minor - rightParts.minor ||
    leftParts.patch - rightParts.patch
  )
}

export function protocolVersionRangeFor(
  version: ProtocolVersion,
): ProtocolVersionRange {
  return decodeProtocolVersionRange(`^${version}`)
}

export function protocolVersionMajor(version: string): number {
  const parts = protocolVersionParts(version)
  if (!parts) {
    throw new Error(
      `Cannot read major from invalid protocol version "${version}".`,
    )
  }
  return parts.major
}

export function protocolVersionRangeMajor(range: string): number {
  const floor = protocolVersionParts(range.replace(/^\^/, ""))
  if (!floor || !range.startsWith("^")) {
    throw new Error(`Cannot read major from invalid protocol range "${range}".`)
  }
  return floor.major
}

export function protocolRegistryKeyFor(input: {
  readonly id: ProtocolId | string
  readonly version: ProtocolVersion | string
}): ProtocolRegistryKey {
  return decodeProtocolRegistryKey(
    `${decodeProtocolId(input.id)}@${protocolVersionMajor(input.version)}`,
  )
}

export function protocolRegistryKeyForRange(input: {
  readonly id: ProtocolId | string
  readonly range: ProtocolVersionRange | string
}): ProtocolRegistryKey {
  return decodeProtocolRegistryKey(
    `${decodeProtocolId(input.id)}@${protocolVersionRangeMajor(input.range)}`,
  )
}

export function protocolVersionSatisfiesRange(input: {
  readonly version: string
  readonly range: string
}): boolean {
  const version = protocolVersionParts(input.version)
  const floor = protocolVersionParts(input.range.replace(/^\^/, ""))
  if (!version || !floor || !input.range.startsWith("^")) return false
  return (
    version.major === floor.major &&
    protocolVersionCompare(
      input.version,
      `${floor.major}.${floor.minor}.${floor.patch}`,
    ) >= 0
  )
}
