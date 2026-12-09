import type { LeadRecord } from "@outer/gate/contracts/lead"
import type { JournalEntry } from "#outer/journal/entry"
import { storedRecordLength } from "#outer/journal/stored-record"
import { journalJsonWeight } from "#outer/journal/texts"

export const JOURNAL_READ_CACHE_BYTES = 24 * 1024 * 1024
const JOURNAL_ROW_HELD_BYTES = 128
const UNSTORED_RECORD_BYTES = 6 * 1024
const RECORD_BYTES_PER_HEADER_BYTE = 8

export const journalRowsWeight = (
  rows: ReadonlyArray<{ readonly recordJson: string }>,
) =>
  rows.reduce(
    (total, row) => total + row.recordJson.length + JOURNAL_ROW_HELD_BYTES,
    0,
  )

function journalRecordWeight(record: LeadRecord) {
  return storedRecordLength(record) ?? UNSTORED_RECORD_BYTES
}

const entryWeights = new WeakMap<JournalEntry, number>()

function journalEntryWeight(entry: JournalEntry) {
  const known = entryWeights.get(entry)
  if (known !== undefined) return known
  const record = journalRecordWeight(entry.record)
  const weight =
    record +
    Math.ceil(record / RECORD_BYTES_PER_HEADER_BYTE) +
    (entry.valueRef === undefined ? 0 : journalJsonWeight(entry.value))
  entryWeights.set(entry, weight)
  return weight
}

export const journalEntriesWeight = (entries: ReadonlyArray<JournalEntry>) =>
  entries.reduce((total, entry) => total + journalEntryWeight(entry), 0)
