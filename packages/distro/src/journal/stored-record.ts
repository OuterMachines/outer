import { LeadRecordSchema, type LeadRecord } from "@outer/gate/contracts/lead"
import { Effect, Schema } from "effect"

const RECORDS_KEPT = 256
const LONGEST_RECORD_KEPT = 16_384

const decodeRecordText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LeadRecordSchema),
)

const decodedRecords = new Map<string, LeadRecord>()
const storedLengths = new WeakMap<LeadRecord, number>()

export function storedRecordLength(record: LeadRecord) {
  return storedLengths.get(record)
}

function keepStoredRecord(recordJson: string, record: LeadRecord) {
  if (recordJson.length > LONGEST_RECORD_KEPT) return
  decodedRecords.set(recordJson, record)
  if (decodedRecords.size > RECORDS_KEPT) {
    const oldest = decodedRecords.keys().next()
    if (oldest.done !== true) decodedRecords.delete(oldest.value)
  }
}

export function decodeStoredRecord(recordJson: string) {
  const known = decodedRecords.get(recordJson)
  if (known !== undefined) return Effect.succeed(known)
  const decoded = decodeRecordText(recordJson).pipe(
    Effect.tap((record) =>
      Effect.sync(() => storedLengths.set(record, recordJson.length)),
    ),
  )
  if (recordJson.length > LONGEST_RECORD_KEPT) return decoded
  return decoded.pipe(
    Effect.tap((record) =>
      Effect.sync(() => keepStoredRecord(recordJson, record)),
    ),
  )
}
