import type { Schema } from "effect"

export type CanonicalJsonIssue =
  | "cyclic-value"
  | "invalid-number"
  | "invalid-record"
  | "invalid-string"
  | "invalid-value"
  | "symbol-key"
  | "undefined-field"

type CanonicalJsonPolicy = {
  readonly acceptsNumber: (value: number) => boolean
  readonly acceptsRecord: (value: Schema.JsonObject) => boolean
  readonly acceptsString: (value: string) => boolean
  readonly acceptsSymbolKeys: boolean
  readonly fail: (issue: CanonicalJsonIssue) => never
}

function isJsonArray(value: Schema.Json): value is Schema.JsonArray {
  return Array.isArray(value)
}

export function canonicalJsonString(
  value: Schema.Json,
  policy: CanonicalJsonPolicy,
  ancestors = new Set<object>(),
): string {
  if (value === null) return "null"
  if (value === true) return "true"
  if (value === false) return "false"
  if (typeof value === "string") {
    if (!policy.acceptsString(value)) return policy.fail("invalid-string")
    return JSON.stringify(value)
  }
  if (typeof value === "number") {
    if (!policy.acceptsNumber(value)) return policy.fail("invalid-number")
    return JSON.stringify(value)
  }
  if (isJsonArray(value)) {
    if (ancestors.has(value)) return policy.fail("cyclic-value")
    ancestors.add(value)
    const encoded = `[${value
      .map((entry) => canonicalJsonString(entry, policy, ancestors))
      .join(",")}]`
    ancestors.delete(value)
    return encoded
  }
  if (typeof value !== "object") return policy.fail("invalid-value")
  if (!policy.acceptsRecord(value)) return policy.fail("invalid-record")
  if (ancestors.has(value)) return policy.fail("cyclic-value")
  if (
    !policy.acceptsSymbolKeys &&
    Object.getOwnPropertySymbols(value).length > 0
  ) {
    return policy.fail("symbol-key")
  }

  ancestors.add(value)
  const entries = Object.keys(value)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((key) => {
      if (!policy.acceptsString(key)) return policy.fail("invalid-string")
      const entry = value[key]
      if (entry === undefined) return policy.fail("undefined-field")
      return `${JSON.stringify(key)}:${canonicalJsonString(entry, policy, ancestors)}`
    })
  ancestors.delete(value)
  return `{${entries.join(",")}}`
}
