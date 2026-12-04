import { Data, Effect, Schema } from "effect"
import type {
  TriggerJsonScalar,
  TriggerJsonValue,
  TriggerSource,
  TriggerValuePath,
} from "#services/trigger/protocol"
import { extractTriggerPayloadPath } from "#services/trigger/value-path"

const RoutingIdentityStringSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)

export const TriggerSubjectSchema = RoutingIdentityStringSchema.pipe(
  Schema.brand("TriggerSubject"),
)
export type TriggerSubject = Schema.Schema.Type<typeof TriggerSubjectSchema>

export const TriggerExchangeSchema = RoutingIdentityStringSchema.pipe(
  Schema.brand("TriggerExchange"),
)
export type TriggerExchange = Schema.Schema.Type<typeof TriggerExchangeSchema>

export const TriggerRoutingKeysSchema = Schema.Struct({
  subject: TriggerSubjectSchema,
  exchange: Schema.NullOr(TriggerExchangeSchema),
})
export type TriggerRoutingKeys = Schema.Schema.Type<
  typeof TriggerRoutingKeysSchema
>

export const TriggerExtractionErrorCodeSchema = Schema.Literals([
  "missing_value",
  "invalid_cardinality",
  "type_mismatch",
  "invalid_identity",
])
export type TriggerExtractionErrorCode = Schema.Schema.Type<
  typeof TriggerExtractionErrorCodeSchema
>

export class TriggerExtractionError extends Data.TaggedError(
  "TriggerExtractionError",
)<{
  readonly code: TriggerExtractionErrorCode
  readonly role: "subject" | "exchange"
  readonly path: string
  readonly message: string
  readonly cause?: unknown
}> {}

export function extractTriggerRoutingKeys(input: {
  readonly source: TriggerSource
  readonly payload: TriggerJsonValue
}): Effect.Effect<TriggerRoutingKeys, TriggerExtractionError> {
  return Effect.try({
    try: () => {
      const subject = extractPublishedIdentity(
        input.payload,
        input.source.subject,
        "subject",
      )
      const exchange = input.source.exchange
        ? extractPublishedIdentity(
            input.payload,
            input.source.exchange,
            "exchange",
          )
        : null
      try {
        return Schema.decodeUnknownSync(TriggerRoutingKeysSchema)({
          subject,
          exchange,
        })
      } catch (cause) {
        throw new TriggerExtractionError({
          code: "invalid_identity",
          role:
            subject.length < 1 || subject.length > 512 ? "subject" : "exchange",
          path:
            subject.length < 1 || subject.length > 512
              ? input.source.subject.path
              : (input.source.exchange?.path ?? input.source.subject.path),
          message:
            "Extracted subject and exchange identities must contain 1..512 characters.",
          cause,
        })
      }
    },
    catch: (cause) =>
      cause instanceof TriggerExtractionError
        ? cause
        : new TriggerExtractionError({
            code: "invalid_identity",
            role: "subject",
            path: input.source.subject.path,
            message:
              cause instanceof Error ? cause.message : "Extraction failed.",
            cause,
          }),
  })
}

function extractPublishedIdentity(
  payload: TriggerJsonValue,
  valuePath: TriggerValuePath,
  role: "subject" | "exchange",
): string {
  const extracted = extractTriggerPayloadPath(payload, valuePath.path)
  if (!extracted.present) {
    throw new TriggerExtractionError({
      code: "missing_value",
      role,
      path: valuePath.path,
      message: `Published ${role} path is missing: ${valuePath.path}`,
    })
  }
  if (extracted.values.length !== 1) {
    throw new TriggerExtractionError({
      code: "invalid_cardinality",
      role,
      path: valuePath.path,
      message: `Published ${role} path must extract exactly one value: ${valuePath.path}`,
    })
  }
  const value = extracted.values[0]
  if (!isPublishedScalarType(value, valuePath.type)) {
    throw new TriggerExtractionError({
      code: "type_mismatch",
      role,
      path: valuePath.path,
      message: `Published ${role} path did not produce ${valuePath.type}: ${valuePath.path}`,
    })
  }
  return canonicalIdentity(value)
}

function isPublishedScalarType(
  value: TriggerJsonValue | undefined,
  type: TriggerValuePath["type"],
): value is Exclude<TriggerJsonScalar, null> {
  if (type === "integer") {
    return (
      typeof value === "number" &&
      Number.isFinite(value) &&
      Number.isInteger(value)
    )
  }
  return typeof value === type
}

function canonicalIdentity(value: Exclude<TriggerJsonScalar, null>): string {
  return typeof value === "string" ? value : String(value)
}
