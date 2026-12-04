import { Data, Effect, Predicate, Schema } from "effect"
import { RE2JS } from "re2js"
import { ObjectStoreService } from "#services/object-store/service"
import {
  type BoundedJsonSchema,
  canonicalTriggerSurfaceJson,
  type ProviderTriggerCandidate,
  ProviderTriggerSourceRefSchema,
  type TriggerJsonValue,
  type TriggerSource,
} from "#services/trigger/protocol"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const TRIGGER_PAYLOAD_REFUSAL_SCHEMA_VERSION =
  "trigger-payload-refusal.v1" as const

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder("utf-8", { fatal: true })
const SENSITIVE_FIELD =
  /^(?:api[_-]?key|authorization|capability[_-]?(?:token|url)|cookie|credential|credentials|filesystem[_-]?path|local[_-]?path|password|private[_-]?key|proof|provider[_-]?proof|secret|secret[_-]?ref|token)$/i
const CAPABILITY_DATA_URL = /^data:[^;,]+;base64,/i
const BINARY_FIELD =
  /^(?:attachment[_-]?data|base64|binary|blob|bytes|file[_-]?content)$/i
const LONG_BASE64 = /^[A-Za-z0-9+/]{4096,}={0,2}$/
const TriggerPayloadBoundaryValueSchema = Schema.Unknown
type TriggerPayloadBoundaryValue = Schema.Schema.Type<
  typeof TriggerPayloadBoundaryValueSchema
>
const decodeTriggerJsonText = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.MutableJson),
)
const decodeJsonStringText = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.String),
)

export const NormalizedTriggerPayloadSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("inline_json"),
    digest: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
    sizeBytes: Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(0),
    ),
    value: Schema.MutableJson,
  }),
  Schema.Struct({
    kind: Schema.Literal("object_ref"),
    digest: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
    sizeBytes: Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(0),
    ),
    objectRef: Schema.Struct({
      namespace: Schema.Literal("ingress"),
      contentAddress: Schema.String.check(
        Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
      ),
      bytes: Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(0),
      ),
      mediaType: Schema.optional(Schema.Literal("application/json")),
    }),
  }),
])
export type NormalizedTriggerPayload = Schema.Schema.Type<
  typeof NormalizedTriggerPayloadSchema
>

export const TriggerPayloadRefusalSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TRIGGER_PAYLOAD_REFUSAL_SCHEMA_VERSION),
  source: ProviderTriggerSourceRefSchema,
  code: Schema.Literals([
    "content_address_mismatch",
    "credential_material",
    "invalid_json",
    "payload_too_large",
    "schema_mismatch",
    "storage_failure",
    "upload_failure",
  ]),
  payloadDigest: Schema.optional(Schema.String),
  sizeBytes: Schema.optional(Schema.Number),
  diagnostic: Schema.String.check(Schema.isMaxLength(1024)),
  providerProofRef: Schema.optional(Schema.String),
})
export type TriggerPayloadRefusal = Schema.Schema.Type<
  typeof TriggerPayloadRefusalSchema
>

export class TriggerPayloadRefusalError extends Data.TaggedError(
  "TriggerPayloadRefusalError",
)<{
  readonly refusal: TriggerPayloadRefusal
  readonly cause?: unknown
}> {}

export type TriggerPayloadUploadReader = (input: {
  readonly uploadRef: string
  readonly maxBytes: number
}) => Effect.Effect<Uint8Array, Error>

function boundedDiagnostic(value: TriggerPayloadBoundaryValue) {
  const message = value instanceof Error ? value.message : String(value)
  return message.slice(0, 1024)
}

function refusal(input: {
  readonly candidate: ProviderTriggerCandidate
  readonly code: TriggerPayloadRefusal["code"]
  readonly diagnostic: TriggerPayloadBoundaryValue
  readonly payloadDigest?: string
  readonly sizeBytes?: number
  readonly cause?: unknown
}) {
  const refusalValue: TriggerPayloadRefusal = {
    schemaVersion: TRIGGER_PAYLOAD_REFUSAL_SCHEMA_VERSION,
    source: input.candidate.source,
    code: input.code,
    diagnostic: boundedDiagnostic(input.diagnostic),
  }
  if (input.payloadDigest)
    Object.assign(refusalValue, { payloadDigest: input.payloadDigest })
  if (input.sizeBytes !== undefined)
    Object.assign(refusalValue, { sizeBytes: input.sizeBytes })
  if (input.candidate.providerProofRef) {
    Object.assign(refusalValue, {
      providerProofRef: input.candidate.providerProofRef,
    })
  }
  const errorInput = { refusal: refusalValue }
  if (input.cause !== undefined)
    Object.assign(errorInput, { cause: input.cause })
  return new TriggerPayloadRefusalError(errorInput)
}

function duplicateJsonKey(source: string): string | undefined {
  const objectKeys: Array<Set<string> | null> = []
  let index = 0
  while (index < source.length) {
    const character = source[index]
    if (character === "{") {
      objectKeys.push(new Set())
      index += 1
      continue
    }
    if (character === "[") {
      objectKeys.push(null)
      index += 1
      continue
    }
    if (character === "}" || character === "]") {
      objectKeys.pop()
      index += 1
      continue
    }
    if (character !== '"') {
      index += 1
      continue
    }
    const start = index
    index += 1
    while (index < source.length) {
      if (source[index] === "\\") {
        index += 2
        continue
      }
      if (source[index] === '"') {
        index += 1
        break
      }
      index += 1
    }
    let next = index
    while (/\s/.test(source[next] ?? "")) next += 1
    const keys = objectKeys[objectKeys.length - 1]
    if (keys && source[next] === ":") {
      const key = decodeJsonStringText(source.slice(start, index))
      if (keys.has(key)) return key
      keys.add(key)
    }
  }
  return undefined
}

function invalidUnicode(value: TriggerJsonValue): boolean {
  if (Predicate.isString(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index)
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(index + 1)
        if (next < 0xdc00 || next > 0xdfff) return true
        index += 1
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true
      }
    }
    return false
  }
  if (Array.isArray(value)) return value.some(invalidUnicode)
  if (value !== null) {
    return Object.entries(value).some(
      ([key, entry]) => invalidUnicode(key) || invalidUnicode(entry),
    )
  }
  return false
}

export function triggerJsonSchemaValueIssue(
  schema: BoundedJsonSchema,
  value: TriggerJsonValue,
  path = "$",
): string | undefined {
  if ("x-outer-json" in schema) {
    const pending: Array<{ value: TriggerJsonValue; depth: number }> = [
      { value, depth: 1 },
    ]
    let nodes = 0
    while (pending.length > 0) {
      const entry = pending.pop()!
      nodes += 1
      if (
        nodes > schema["x-outer-json"].maxNodes ||
        entry.depth > schema["x-outer-json"].maxDepth
      )
        return `${path} exceeds its JSON structure limits`
      if (entry.value !== null && typeof entry.value === "object") {
        const children = Array.isArray(entry.value)
          ? entry.value
          : Object.values(entry.value)
        if (
          children.length + nodes + pending.length >
          schema["x-outer-json"].maxNodes
        )
          return `${path} exceeds its JSON node limit`
        for (const child of children)
          pending.push({ value: child, depth: entry.depth + 1 })
      }
    }
    return undefined
  }
  if ("oneOf" in schema) {
    const matches = schema.oneOf.filter(
      (branch) =>
        triggerJsonSchemaValueIssue(branch, value, path) === undefined,
    )
    return matches.length === 1
      ? undefined
      : `${path} must match exactly one oneOf branch`
  }
  if (schema.type === "null")
    return value === null ? undefined : `${path} must be null`
  if (schema.type === "boolean") {
    if (!Predicate.isBoolean(value)) return `${path} must be boolean`
    return schema.enum && !schema.enum.includes(value)
      ? `${path} is outside the boolean enum`
      : undefined
  }
  if (schema.type === "string") {
    if (!Predicate.isString(value)) return `${path} must be string`
    const scalars = Array.from(value).length
    if (scalars > schema.maxLength) return `${path} exceeds maxLength`
    if (schema.minLength !== undefined && scalars < schema.minLength)
      return `${path} is below minLength`
    if (schema.enum && !schema.enum.includes(value))
      return `${path} is outside the string enum`
    if (
      schema.pattern &&
      !RE2JS.compile(schema.pattern, RE2JS.DISABLE_UNICODE_GROUPS)
        .matcher(value)
        .find()
    )
      return `${path} does not match pattern`
    if (
      schema.format === "date-time" &&
      (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) ||
        !Number.isFinite(Date.parse(value)))
    )
      return `${path} must be an RFC 3339 UTC date-time`
    if (
      schema.format === "uuid" &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value,
      )
    )
      return `${path} must be a UUID`
    if (schema.format === "uri") {
      try {
        new URL(value)
      } catch {
        return `${path} must be an absolute URI`
      }
    }
    return undefined
  }
  if (schema.type === "integer" || schema.type === "number") {
    if (
      !Predicate.isNumber(value) ||
      !Number.isFinite(value) ||
      (schema.type === "integer" && !Number.isInteger(value))
    )
      return `${path} must be ${schema.type}`
    if (schema.minimum !== undefined && value < schema.minimum)
      return `${path} is below minimum`
    if (schema.maximum !== undefined && value > schema.maximum)
      return `${path} exceeds maximum`
    if (schema.enum && !schema.enum.includes(value))
      return `${path} is outside the numeric enum`
    return undefined
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return `${path} must be array`
    if (value.length > schema.maxItems) return `${path} exceeds maxItems`
    if (schema.minItems !== undefined && value.length < schema.minItems)
      return `${path} is below minItems`
    for (let index = 0; index < value.length; index += 1) {
      const issue = triggerJsonSchemaValueIssue(
        schema.items,
        value[index],
        `${path}[${index}]`,
      )
      if (issue) return issue
    }
    return undefined
  }
  if (schema.type !== "object") return `${path} has an unsupported schema type`
  if (value === null || Array.isArray(value) || !Predicate.isObject(value))
    return `${path} must be object`
  const record = value
  for (const key of Object.keys(record)) {
    if (!(key in schema.properties))
      return `${path}.${key} is not a declared property`
  }
  for (const required of schema.required ?? []) {
    if (!(required in record)) return `${path}.${required} is required`
  }
  for (const [key, member] of Object.entries(record)) {
    const issue = triggerJsonSchemaValueIssue(
      schema.properties[key]!,
      member,
      `${path}.${key}`,
    )
    if (issue) return issue
  }
  return undefined
}

function sensitivePayloadIssue(
  value: TriggerJsonValue,
  path = "$",
): string | undefined {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const issue = sensitivePayloadIssue(value[index], `${path}[${index}]`)
      if (issue) return issue
    }
    return undefined
  }
  if (value === null || !Predicate.isObject(value)) {
    return Predicate.isString(value) && CAPABILITY_DATA_URL.test(value)
      ? `${path} contains a capability data URL`
      : undefined
  }
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_FIELD.test(key))
      return `${path}.${key} is credential, proof, or local-authority material`
    if (
      BINARY_FIELD.test(key) &&
      Predicate.isString(entry) &&
      LONG_BASE64.test(entry)
    )
      return `${path}.${key} contains an inline binary blob`
    const issue = sensitivePayloadIssue(entry, `${path}.${key}`)
    if (issue) return issue
  }
  return undefined
}

export function triggerPayloadValueIssue(
  schema: BoundedJsonSchema,
  value: TriggerJsonValue,
):
  | {
      readonly code: "invalid_json" | "schema_mismatch" | "credential_material"
      readonly diagnostic: string
    }
  | undefined {
  if (invalidUnicode(value))
    return {
      code: "invalid_json",
      diagnostic: "Payload contains malformed Unicode.",
    }
  const schemaIssue = triggerJsonSchemaValueIssue(schema, value)
  if (schemaIssue) return { code: "schema_mismatch", diagnostic: schemaIssue }
  const sensitiveIssue = sensitivePayloadIssue(value)
  return sensitiveIssue
    ? { code: "credential_material", diagnostic: sensitiveIssue }
    : undefined
}

function sha256Address(bytes: Uint8Array) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest("SHA-256", bytes)
    return `sha256:${Hex.encode(digest)}`
  })
}

export function normalizeTriggerCandidatePayload(input: {
  readonly candidate: ProviderTriggerCandidate
  readonly source: TriggerSource
  readonly readUpload: TriggerPayloadUploadReader
}) {
  return Effect.gen(function* () {
    let value: TriggerJsonValue
    let suppliedSize: number
    if (input.candidate.payload.kind === "inline_json") {
      value = input.candidate.payload.value
      suppliedSize = textEncoder.encode(
        canonicalTriggerSurfaceJson(value),
      ).byteLength
    } else {
      if (
        input.candidate.payload.sizeBytes > input.source.payloadLimits.maxBytes
      ) {
        return yield* Effect.fail(
          refusal({
            candidate: input.candidate,
            code: "payload_too_large",
            diagnostic:
              "Declared upload size exceeds the prepared source byte ceiling.",
            sizeBytes: input.candidate.payload.sizeBytes,
          }),
        )
      }
      const bytes = yield* input
        .readUpload({
          uploadRef: input.candidate.payload.uploadRef,
          maxBytes: input.source.payloadLimits.maxBytes,
        })
        .pipe(
          Effect.mapError((cause) =>
            refusal({
              candidate: input.candidate,
              code: "upload_failure",
              diagnostic: cause,
              cause,
            }),
          ),
        )
      suppliedSize = bytes.byteLength
      if (suppliedSize > input.source.payloadLimits.maxBytes) {
        return yield* Effect.fail(
          refusal({
            candidate: input.candidate,
            code: "payload_too_large",
            diagnostic:
              "Upload reader returned more than the prepared source byte ceiling.",
            sizeBytes: suppliedSize,
          }),
        )
      }
      const suppliedDigest = yield* sha256Address(bytes)
      if (
        suppliedDigest !== input.candidate.payload.contentAddress ||
        suppliedSize !== input.candidate.payload.sizeBytes
      ) {
        return yield* Effect.fail(
          refusal({
            candidate: input.candidate,
            code: "content_address_mismatch",
            diagnostic:
              "Uploaded bytes do not match their declared digest or size.",
            payloadDigest: suppliedDigest,
            sizeBytes: suppliedSize,
          }),
        )
      }
      let source: string
      try {
        source = textDecoder.decode(bytes)
        const duplicate = duplicateJsonKey(source)
        if (duplicate)
          throw new Error(`Duplicate JSON object key "${duplicate}"`)
        value = decodeTriggerJsonText(source)
      } catch (cause) {
        return yield* Effect.fail(
          refusal({
            candidate: input.candidate,
            code: "invalid_json",
            diagnostic: cause,
            payloadDigest: suppliedDigest,
            sizeBytes: suppliedSize,
            cause,
          }),
        )
      }
    }
    if (suppliedSize > input.source.payloadLimits.maxBytes) {
      return yield* Effect.fail(
        refusal({
          candidate: input.candidate,
          code: "payload_too_large",
          diagnostic: "Payload exceeds the prepared source byte ceiling.",
          sizeBytes: suppliedSize,
        }),
      )
    }
    const issue = triggerPayloadValueIssue(input.source.payloadSchema, value)
    if (issue)
      return yield* Effect.fail(
        refusal({
          candidate: input.candidate,
          code: issue.code,
          diagnostic: issue.diagnostic,
          sizeBytes: suppliedSize,
        }),
      )
    const canonical = canonicalTriggerSurfaceJson(value)
    const canonicalBytes = textEncoder.encode(canonical)
    const digest = yield* sha256Address(canonicalBytes)
    if (canonicalBytes.byteLength > input.source.payloadLimits.maxBytes) {
      return yield* Effect.fail(
        refusal({
          candidate: input.candidate,
          code: "payload_too_large",
          diagnostic:
            "Canonical payload exceeds the prepared source byte ceiling.",
          payloadDigest: digest,
          sizeBytes: canonicalBytes.byteLength,
        }),
      )
    }
    if (
      canonicalBytes.byteLength <= input.source.payloadLimits.maxInlineBytes
    ) {
      return Schema.decodeUnknownSync(NormalizedTriggerPayloadSchema)({
        kind: "inline_json",
        digest,
        sizeBytes: canonicalBytes.byteLength,
        value,
      })
    }
    const store = yield* ObjectStoreService
    const objectRef = yield* store
      .put({
        namespace: "ingress",
        content: canonical,
        mediaType: "application/json",
      })
      .pipe(
        Effect.mapError((cause) =>
          refusal({
            candidate: input.candidate,
            code: "storage_failure",
            diagnostic: cause.message,
            payloadDigest: digest,
            sizeBytes: canonicalBytes.byteLength,
            cause,
          }),
        ),
      )
    return Schema.decodeUnknownSync(NormalizedTriggerPayloadSchema)({
      kind: "object_ref",
      digest,
      sizeBytes: canonicalBytes.byteLength,
      objectRef,
    })
  })
}
