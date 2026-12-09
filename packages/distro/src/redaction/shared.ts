import { Effect, Option, Predicate, Schema } from "effect"
import { QuestionSecretValueSchema } from "@outer/gate/contracts/question"
import { FolderCredentialBindingRefSchema } from "@outer/gate/contracts/space-folders"
import {
  CREDENTIAL_TEXT_SPAN,
  redactCredentialTextForModel,
} from "@outer/utils/credential-text"

const credentialKeyPattern =
  /(?:authorization|cookie|credential|password|secret|token|api[_-]?key)/i
const credentialRefKeyPattern = /^(?:secretRef|secretRefs)$/i

const secretValuePattern = new RegExp(CREDENTIAL_TEXT_SPAN)

const secretValueSpanPattern = new RegExp(secretValuePattern.source, "g")

function isCredentialMaterialKey(key: string, value: unknown) {
  return (
    credentialKeyPattern.test(key) &&
    !credentialRefKeyPattern.test(key) &&
    !(
      key === "credentialBinding" &&
      Option.isSome(
        Schema.decodeUnknownOption(
          Schema.NullOr(FolderCredentialBindingRefSchema),
          { onExcessProperty: "error" },
        )(value),
      )
    ) &&
    Option.isNone(
      Schema.decodeUnknownOption(QuestionSecretValueSchema, {
        onExcessProperty: "error",
      })(value),
    )
  )
}

const JsonSchemaNodeSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  }),
  Schema.Struct({ $ref: Schema.String }),
  Schema.Struct({ anyOf: Schema.Array(Schema.Unknown) }),
  Schema.Struct({ oneOf: Schema.Array(Schema.Unknown) }),
  Schema.Struct({ allOf: Schema.Array(Schema.Unknown) }),
  Schema.Struct({ enum: Schema.Array(Schema.Unknown) }),
])
const isJsonSchemaNode = Schema.is(JsonSchemaNodeSchema)

const numericTokenMetricKeys = new Set([
  "tokens",
  "inputTokens",
  "outputTokens",
  "totalTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "reasoningTokens",
  "freshTokens",
  "reusedTokens",
  "actualInputTokens",
  "contextTokenLimit",
  "contextWindowTokens",
  "thresholdTokens",
  "compactionThresholdTokens",
  "tokensBefore",
  "tokensAfter",
])

function isSafeNumericTokenMetric(key: string, value: unknown) {
  const parsed = Schema.decodeUnknownOption(Schema.NullOr(Schema.Number))(value)
  return (
    (numericTokenMetricKeys.has(key) || /[a-z]Tokens$/u.test(key)) &&
    Option.isSome(parsed) &&
    (parsed.value === null || Number.isFinite(parsed.value))
  )
}

function secretMaterials(input: {
  readonly knownSecretValues?: Iterable<string>
}) {
  return [...(input.knownSecretValues ?? [])].filter(
    (secret) => secret.length > 0 && secret !== "[redacted]",
  )
}

function containsKnownSecretMaterial(
  value: string,
  knownSecretValues: ReadonlyArray<string>,
) {
  return knownSecretValues.some((secret) => value.includes(secret))
}

interface RedactionResult {
  readonly value: unknown
}

function redactUnknown(input: {
  readonly value: unknown
  readonly path: ReadonlyArray<string>
  readonly knownSecretValues: ReadonlyArray<string>
  readonly text: boolean
}): RedactionResult {
  if (Predicate.isString(input.value)) {
    if (!input.text) return { value: input.value }
    const known = containsKnownSecretMaterial(
      input.value,
      input.knownSecretValues,
    )
    if (!known && !secretValuePattern.test(input.value))
      return { value: input.value }
    return {
      value: redactCredentialText(
        input.knownSecretValues.reduce(
          (text, secret) => text.replaceAll(secret, "[redacted]"),
          input.value,
        ),
      ),
    }
  }
  if (Array.isArray(input.value)) {
    return {
      value: input.value.map(
        (value, index) =>
          redactUnknown({
            ...input,
            value,
            path: [...input.path, String(index)],
          }).value,
      ),
    }
  }
  if (!Predicate.isObject(input.value)) return { value: input.value }
  const next = { ...input.value }
  const namesSchemaProperties = input.path.at(-1) === "properties"
  for (const [key, value] of Object.entries(input.value)) {
    const path = [...input.path, key]
    if (
      isCredentialMaterialKey(key, value) &&
      !(namesSchemaProperties && isJsonSchemaNode(value)) &&
      !isSafeNumericTokenMetric(key, value)
    ) {
      next[key] = "[redacted]"
      continue
    }
    next[key] = redactUnknown({
      ...input,
      value,
      path,
    }).value
  }
  return { value: next }
}

export function redactBoundaryRecord(input: {
  readonly value: unknown
  readonly knownSecretValues?: Iterable<string>
}) {
  return Effect.sync(() =>
    redactUnknown({
      value: input.value,
      path: [],
      knownSecretValues: secretMaterials(input),
      text: true,
    }),
  )
}

export function redactCredentialKeys(input: { readonly value: unknown }) {
  return Effect.sync(() =>
    redactUnknown({
      value: input.value,
      path: [],
      knownSecretValues: [],
      text: false,
    }),
  )
}

export function redactCredentialText(value: string) {
  return value.replace(secretValueSpanPattern, "[redacted]")
}

export function credentialTextMasked(value: Schema.Json): Schema.Json {
  if (Predicate.isString(value)) return redactCredentialTextForModel(value)
  if (value === null || Predicate.isNumber(value) || Predicate.isBoolean(value))
    return value
  if (Array.isArray(value)) return value.map(credentialTextMasked)
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      credentialTextMasked(entry),
    ]),
  )
}

const identifierKeyPattern =
  /^(?:id|ids|slug|key|path|ref|digest|sha256|cursor|nextCursor)$|(?:Id|Ids|Slug|Key|Keys|Path|Ref|Refs|Digest)$/

function namesAnIdentifier(key: string) {
  return identifierKeyPattern.test(key) && !credentialKeyPattern.test(key)
}

export function credentialTextMaskedExceptIdentifiers(
  value: Schema.Json,
): Schema.Json {
  if (Predicate.isString(value)) return redactCredentialTextForModel(value)
  if (value === null || Predicate.isNumber(value) || Predicate.isBoolean(value))
    return value
  if (Array.isArray(value))
    return value.map(credentialTextMaskedExceptIdentifiers)
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      namesAnIdentifier(key) && identifierValue(entry)
        ? entry
        : credentialTextMaskedExceptIdentifiers(entry),
    ]),
  )
}

function identifierValue(value: Schema.Json) {
  return (
    Predicate.isString(value) ||
    (Array.isArray(value) && value.every(Predicate.isString))
  )
}
