import { Predicate, Schema } from "effect"

const AttemptJsonObjectSchema = Schema.Record(Schema.String, Schema.Unknown)

type AttemptJsonObject = typeof AttemptJsonObjectSchema.Type
type UnparsedAttemptValue = typeof Schema.Unknown.Type

const SCHEDULER_INTERNAL_TRANSPORT_METADATA_KEY = "schedulerInternalTransport"

export function valueFromAttemptInput(input: AttemptJsonObject, key: string) {
  if (input[key] !== undefined) return input[key]
  const metadata = recordValue(input.metadata)
  const topLevel = recordValue(
    metadata[SCHEDULER_INTERNAL_TRANSPORT_METADATA_KEY],
  )[key]
  if (topLevel !== undefined) return topLevel
  const operation = recordValue(input.operation)
  const request = recordValue(operation.request)
  const requestMetadata = recordValue(request.metadata)
  return recordValue(
    requestMetadata[SCHEDULER_INTERNAL_TRANSPORT_METADATA_KEY],
  )[key]
}

export function uniqueStrings(values: ReadonlyArray<string>) {
  return [...new Set(values)]
}

export function stringFromAttemptInput(input: AttemptJsonObject, key: string) {
  const value = valueFromAttemptInput(input, key)
  return Predicate.isString(value) && value.trim() ? value : undefined
}

export function recordFromAttemptInput(input: AttemptJsonObject, key: string) {
  const value = valueFromAttemptInput(input, key)
  return Predicate.isObject(value) ? value : undefined
}

export function recordArrayFromAttemptInput(
  input: AttemptJsonObject,
  key: string,
): ReadonlyArray<AttemptJsonObject> {
  const value = valueFromAttemptInput(input, key)
  return Array.isArray(value) ? value.filter(Predicate.isObject) : []
}

export function jsonObjectFromUnknown(
  value: UnparsedAttemptValue,
): AttemptJsonObject | undefined {
  return Predicate.isObject(value) ? value : undefined
}

export function recordValue(value: UnparsedAttemptValue): AttemptJsonObject {
  return Predicate.isObject(value) ? value : {}
}

export function stringValue(value: UnparsedAttemptValue): string | undefined {
  return Predicate.isString(value) && value.trim() ? value : undefined
}

function summarizeToolFrameResult(result: UnparsedAttemptValue): string {
  if (result === null || result === undefined) return "empty result"
  if (Predicate.isString(result)) {
    return `text result (${result.length} chars)`
  }
  if (Array.isArray(result)) return `array result (${result.length} items)`
  if (Predicate.isObject(result)) {
    const keys = Object.keys(result)
    return keys.length > 0
      ? `object result (${keys.length} keys: ${keys.slice(0, 5).join(", ")})`
      : "object result (0 keys)"
  }
  if (Predicate.isNumber(result)) return "number result"
  if (Predicate.isBoolean(result)) return "boolean result"
  if (Predicate.isBigInt(result)) return "bigint result"
  if (Predicate.isSymbol(result)) return "symbol result"
  if (Predicate.isFunction(result)) return "function result"
  return "undefined result"
}

export { summarizeToolFrameResult as toolFrameResultShapeSummary }

export function stringFromUnknown(
  value: UnparsedAttemptValue,
): string | undefined {
  return Predicate.isString(value) && value.trim() ? value.trim() : undefined
}
