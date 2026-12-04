import {
  type GatewayUnknownValue,
  GatewayContentAddressSchema,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import { EmissionContractSchema } from "@outer/gate/contracts/emission"
import { Effect, Schema } from "effect"

export const ATTEMPT_PROMPT_SCHEMA_VERSION = "attempt-prompt.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const NonEmptyRenderedBytesSchema = Schema.String.check(Schema.isMinLength(1))
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

export const RenderProvenanceSourceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("contribution"),
    contributionId: NonEmptyStringSchema,
    version: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("renderer_template"),
    templateId: NonEmptyStringSchema,
    version: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("graph_data"),
    graphRef: NonEmptyStringSchema,
    revision: GatewayContentAddressSchema,
  }),
])
export type RenderProvenanceSource = Schema.Schema.Type<
  typeof RenderProvenanceSourceSchema
>

export const RenderProvenanceSpanSchema = Schema.Struct({
  byteStart: NonNegativeIntegerSchema,
  byteEnd: PositiveIntegerSchema,
  source: RenderProvenanceSourceSchema,
}).check(
  Schema.makeFilter((span) =>
    span.byteEnd > span.byteStart
      ? undefined
      : "A provenance span must cover at least one byte.",
  ),
)

export const RenderProvenanceMapSchema = Schema.Struct({
  byteLength: NonNegativeIntegerSchema,
  spans: Schema.Array(RenderProvenanceSpanSchema),
}).check(
  Schema.makeFilter((map) => {
    if (map.byteLength === 0) {
      return map.spans.length === 0
        ? undefined
        : "An empty render cannot carry provenance spans."
    }
    if (map.spans.length === 0 || map.spans[0]?.byteStart !== 0) {
      return "Provenance spans must begin at byte zero."
    }
    for (let index = 1; index < map.spans.length; index += 1) {
      if (map.spans[index]?.byteStart !== map.spans[index - 1]?.byteEnd) {
        return "Provenance spans must be contiguous and non-overlapping."
      }
    }
    return map.spans.at(-1)?.byteEnd === map.byteLength
      ? undefined
      : "Provenance spans must cover the exact rendered byte length."
  }),
)
export type RenderProvenanceMap = Schema.Schema.Type<
  typeof RenderProvenanceMapSchema
>

export const InstructionDeliveryArtifactSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ATTEMPT_PROMPT_SCHEMA_VERSION),
  renderedBytes: NonEmptyRenderedBytesSchema,
  provenanceMap: RenderProvenanceMapSchema,
}).check(
  Schema.makeFilter((artifact) =>
    new TextEncoder().encode(artifact.renderedBytes).byteLength ===
    artifact.provenanceMap.byteLength
      ? undefined
      : "The prompt's source list must cover its exact rendered bytes.",
  ),
)
export type InstructionDeliveryArtifact = Schema.Schema.Type<
  typeof InstructionDeliveryArtifactSchema
>

export const AttemptInstructionCommitExtensionFields = {
  instructionDeliveryArtifact: InstructionDeliveryArtifactSchema,
  emissionContract: EmissionContractSchema,
} as const
export const AttemptInstructionCommitExtensionSchema = Schema.Struct(
  AttemptInstructionCommitExtensionFields,
)
export type AttemptInstructionCommitExtension = Schema.Schema.Type<
  typeof AttemptInstructionCommitExtensionSchema
>

function canonicalValue(value: GatewayUnknownValue): GatewayUnknownValue {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value === null || typeof value !== "object") return value
  const record = Schema.decodeUnknownSync(GatewayRecordSchema)(value)
  return Object.fromEntries(
    Object.entries(record)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalValue(entry)]),
  )
}

function hexFromBytes(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}

export function instructionContentAddress(
  value: GatewayUnknownValue,
): Effect.Effect<string> {
  return Effect.promise(async () => {
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(canonicalValue(value))),
    )
    return `sha256:${hexFromBytes(digest)}`
  })
}

export const decodeInstructionDeliveryArtifact = Schema.decodeUnknownSync(
  InstructionDeliveryArtifactSchema,
  { onExcessProperty: "error" },
)
