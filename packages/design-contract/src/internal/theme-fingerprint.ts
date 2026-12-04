import { sha256 } from "@noble/hashes/sha2.js"
import { Schema } from "effect"

import {
  CompiledThemeTokensV1Schema,
  ThemeCompilationContextV1Schema,
  type ThemeFingerprintV1,
  ThemeFingerprintV1Schema,
} from "#contracts/theme-compiler"
import {
  ThemeAppearanceSchema,
  ThemeSemanticInputsV1Schema,
} from "#contracts/theme-profile"
import {
  canonicalJsonString,
  type CanonicalJsonIssue,
} from "#internal/canonical-json"

export const ThemeFingerprintMaterialV3Schema = Schema.Struct({
  version: Schema.Literal(3),
  contractVersion: Schema.Literal(1),
  compilerVersion: Schema.Literal(3),
  vocabularyVersion: Schema.Literal(1),
  source: Schema.Struct({
    appearance: ThemeAppearanceSchema,
    inputs: ThemeSemanticInputsV1Schema,
  }),
  compilationContext: ThemeCompilationContextV1Schema,
  output: CompiledThemeTokensV1Schema,
})
export type ThemeFingerprintMaterialV3 = Schema.Schema.Type<
  typeof ThemeFingerprintMaterialV3Schema
>

function isPlainRecord(value: Schema.JsonObject): boolean {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function fingerprintFailure(issue: CanonicalJsonIssue): never {
  switch (issue) {
    case "invalid-number":
      throw new TypeError(
        "Theme fingerprint numbers must be canonical integers",
      )
    case "cyclic-value":
      throw new TypeError("Cyclic fingerprint material")
    case "undefined-field":
      throw new TypeError("Undefined fingerprint field")
    case "invalid-record":
      throw new TypeError("Invalid fingerprint record")
    case "invalid-string":
    case "invalid-value":
    case "symbol-key":
      throw new TypeError("Invalid fingerprint value")
  }
}

const fingerprintJsonPolicy = {
  acceptsNumber: (value: number) =>
    Number.isSafeInteger(value) && !Object.is(value, -0),
  acceptsRecord: isPlainRecord,
  acceptsString: (_value: string) => true,
  acceptsSymbolKeys: true,
  fail: fingerprintFailure,
} as const

function canonicalThemeFingerprintBytes(
  material: ThemeFingerprintMaterialV3,
): Uint8Array {
  return canonicalThemeFingerprintJsonBytes(material)
}

function canonicalThemeFingerprintJsonBytes(material: Schema.Json): Uint8Array {
  return new TextEncoder().encode(
    canonicalJsonString(material, fingerprintJsonPolicy),
  )
}

function hashThemeBytes(bytes: Uint8Array): string {
  const digest = sha256(bytes)
  const hexadecimal = Array.from(digest, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")
  return `sha256:${hexadecimal}`
}

export function hashThemeFingerprintMaterial(
  material: ThemeFingerprintMaterialV3,
): ThemeFingerprintV1 {
  return Schema.decodeUnknownSync(ThemeFingerprintV1Schema)(
    hashThemeBytes(canonicalThemeFingerprintBytes(material)),
  )
}
