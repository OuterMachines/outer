import { Data, Effect, Option, Predicate, Schema } from "effect"
import { QuestionSecretValueSchema } from "@outer/gate/contracts/question"
import { FolderCredentialBindingRefSchema } from "@outer/gate/contracts/space-folders"

export class RedactionLeakError extends Data.TaggedError("RedactionLeakError")<{
  readonly path: ReadonlyArray<string>
  readonly reason: string
}> {}

const credentialKeyPattern =
  /(?:authorization|cookie|credential|password|secret|token|api[_-]?key)/i
const credentialRefKeyPattern = /^(?:secretRef|secretRefs)$/i

const secretValuePattern =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/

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
}): RedactionResult {
  if (Predicate.isString(input.value)) {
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

function findLeak(input: {
  readonly value: unknown
  readonly knownSecretValues: ReadonlyArray<string>
}): RedactionLeakError | null {
  const path: Array<string> = []
  const leakAt = (reason: string) =>
    new RedactionLeakError({
      path: [...path],
      reason,
    })
  const visit = (value: unknown): RedactionLeakError | null => {
    if (Predicate.isString(value)) {
      if (containsKnownSecretMaterial(value, input.knownSecretValues))
        return leakAt("Known materialized secret value is not redacted.")
      return secretValuePattern.test(value)
        ? leakAt("Secret-shaped value is not redacted.")
        : null
    }
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        path.push(String(index))
        const leak = visit(value[index])
        path.pop()
        if (leak !== null) return leak
      }
      return null
    }
    if (!Predicate.isObject(value)) return null
    const namesSchemaProperties = path.at(-1) === "properties"
    for (const key of Object.keys(value)) {
      const child = value[key]
      path.push(key)
      const leak =
        isCredentialMaterialKey(key, child) &&
        !(namesSchemaProperties && isJsonSchemaNode(child)) &&
        !isSafeNumericTokenMetric(key, child) &&
        child !== "[redacted]"
          ? leakAt("Credential-shaped key is not redacted.")
          : visit(child)
      path.pop()
      if (leak !== null) return leak
    }
    return null
  }
  return visit(input.value)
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
    }),
  )
}

export function assertNoRedactionLeaks(input: {
  readonly value: unknown
  readonly knownSecretValues?: Iterable<string>
}) {
  return Effect.gen(function* () {
    const leak = findLeak({
      value: input.value,
      knownSecretValues: secretMaterials(input),
    })
    if (leak) return yield* Effect.fail(leak)
    return undefined
  })
}

export function containsCredentialText(value: string) {
  return secretValuePattern.test(value)
}

export function redactCredentialText(value: string) {
  return value.replace(secretValueSpanPattern, "[redacted]")
}
