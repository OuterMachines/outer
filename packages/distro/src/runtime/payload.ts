import { Option, Schema } from "effect"

const PayloadRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type PayloadRecord = Schema.Schema.Type<typeof PayloadRecordSchema>
export function payloadRecord(payload: unknown): PayloadRecord {
  return Option.getOrElse(
    Schema.decodeUnknownOption(PayloadRecordSchema)(payload),
    () => ({}),
  )
}

export function payloadString(
  payload: unknown,
  field: string,
  fallback = "",
): string {
  const record = Schema.decodeUnknownOption(PayloadRecordSchema)(payload)
  const value = Option.isSome(record) ? record.value[field] : undefined
  return Schema.is(Schema.String)(value) ? value : fallback
}
