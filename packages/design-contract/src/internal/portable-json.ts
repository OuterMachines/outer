import {
  type Node as JsonNode,
  type ParseError,
  ParseErrorCode,
  parseTree,
} from "jsonc-parser"
import { Effect, Schema } from "effect"

import {
  MAX_PORTABLE_THEME_PROFILE_JSON_BYTES,
  PortableThemeProfileJsonError,
  type PortableThemeProfileJsonErrorReason,
} from "#contracts/portable-theme-profile"
import { ThemeProfileSchema } from "#contracts/theme-profile"
import {
  canonicalJsonString,
  type CanonicalJsonIssue,
} from "#internal/canonical-json"

type EncodedThemeProfile = Schema.Codec.Encoded<typeof ThemeProfileSchema>

const jsonWhitespace = /^[\u0009\u000a\u000d\u0020]*$/u

function failure(reason: PortableThemeProfileJsonErrorReason) {
  return new PortableThemeProfileJsonError({ reason })
}

function hasValidUnicodeScalars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index)
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return false
      const next = value.charCodeAt(index + 1)
      if (next < 0xdc00 || next > 0xdfff) return false
      index += 1
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false
    }
  }
  return true
}

function malformed(): never {
  throw failure("malformed-json")
}

function reconstructNode(node: JsonNode): Schema.MutableJson {
  switch (node.type) {
    case "null":
      return null
    case "boolean":
      return node.value === true || node.value === false
        ? node.value
        : malformed()
    case "number":
      if (
        typeof node.value !== "number" ||
        !Number.isFinite(node.value) ||
        !Number.isSafeInteger(node.value)
      ) {
        throw failure("unsafe-number")
      }
      return node.value
    case "string":
      if (typeof node.value !== "string") return malformed()
      if (!hasValidUnicodeScalars(node.value)) {
        throw failure("invalid-unicode")
      }
      return node.value
    case "array":
      return (node.children ?? []).map(reconstructNode)
    case "object": {
      const result: Schema.MutableJsonObject = {}
      Object.setPrototypeOf(result, null)
      const keys = new Set<string>()
      for (const property of node.children ?? []) {
        if (property.type !== "property" || property.children?.length !== 2) {
          return malformed()
        }
        const [keyNode, valueNode] = property.children
        if (keyNode?.type !== "string" || typeof keyNode.value !== "string") {
          return malformed()
        }
        if (!hasValidUnicodeScalars(keyNode.value)) {
          throw failure("invalid-unicode")
        }
        if (keys.has(keyNode.value)) throw failure("duplicate-key")
        keys.add(keyNode.value)
        Object.defineProperty(result, keyNode.value, {
          value: reconstructNode(valueNode!),
          configurable: true,
          enumerable: true,
          writable: true,
        })
      }
      return result
    }
    case "property":
      return malformed()
  }
  return malformed()
}

function parserFailureReason(
  errors: ReadonlyArray<ParseError>,
): PortableThemeProfileJsonErrorReason {
  if (
    errors.some((entry) => entry.error === ParseErrorCode.EndOfFileExpected)
  ) {
    return "trailing-data"
  }
  if (errors.some((entry) => entry.error === ParseErrorCode.InvalidUnicode)) {
    return "invalid-unicode"
  }
  return "malformed-json"
}

export function parsePortableJson(ownedBytes: Uint8Array) {
  return Effect.gen(function* () {
    if (ownedBytes.byteLength > MAX_PORTABLE_THEME_PROFILE_JSON_BYTES) {
      return yield* failure("input-too-large")
    }
    if (
      ownedBytes.byteLength >= 3 &&
      ownedBytes[0] === 0xef &&
      ownedBytes[1] === 0xbb &&
      ownedBytes[2] === 0xbf
    ) {
      return yield* failure("byte-order-mark")
    }

    const text = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(ownedBytes),
      catch: () => failure("invalid-utf8"),
    })
    const errors: Array<ParseError> = []
    const root = yield* Effect.try({
      try: () =>
        parseTree(text, errors, {
          allowEmptyContent: false,
          allowTrailingComma: false,
          disallowComments: true,
        }),
      catch: () => failure("malformed-json"),
    })
    if (errors.length > 0) return yield* failure(parserFailureReason(errors))
    if (!root) return yield* failure("malformed-json")
    if (!jsonWhitespace.test(text.slice(root.offset + root.length))) {
      return yield* failure("trailing-data")
    }
    return yield* Effect.try({
      try: () => reconstructNode(root),
      catch: (error) =>
        error instanceof PortableThemeProfileJsonError
          ? error
          : failure("malformed-json"),
    })
  })
}

function isPlainJsonRecord(value: Schema.JsonObject): boolean {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function canonicalizationFailure(issue: CanonicalJsonIssue): never {
  throw failure(
    issue === "invalid-string" ? "invalid-unicode" : "canonicalization-failed",
  )
}

const portableJsonPolicy = {
  acceptsNumber: (value: number) =>
    Number.isFinite(value) && Number.isSafeInteger(value),
  acceptsRecord: isPlainJsonRecord,
  acceptsString: hasValidUnicodeScalars,
  acceptsSymbolKeys: false,
  fail: canonicalizationFailure,
} as const

export function encodeCanonicalThemeProfile(value: EncodedThemeProfile) {
  return Effect.try({
    try: () =>
      new TextEncoder().encode(canonicalJsonString(value, portableJsonPolicy)),
    catch: (error) =>
      error instanceof PortableThemeProfileJsonError
        ? error
        : failure("canonicalization-failed"),
  })
}
