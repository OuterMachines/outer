import type { FleetFactEnvelope } from "@outer/gate/contracts/fleet-fact"
import type { JournalEntry } from "#outer/journal/entry"
import { storedEnvelopeLength } from "#outer/journal/stored-envelope"
import { journalJsonWeight } from "#outer/journal/texts"

export const JOURNAL_READ_CACHE_BYTES = 24 * 1024 * 1024
const JOURNAL_ROW_HELD_BYTES = 128
const UNSTORED_ENVELOPE_BYTES = 6 * 1024
const ENVELOPE_BYTES_PER_HEADER_BYTE = 8

export const journalRowsWeight = (
  rows: ReadonlyArray<{ readonly envelopeJson: string }>,
) =>
  rows.reduce(
    (total, row) => total + row.envelopeJson.length + JOURNAL_ROW_HELD_BYTES,
    0,
  )

export function journalEnvelopeWeight(envelope: FleetFactEnvelope) {
  return storedEnvelopeLength(envelope) ?? UNSTORED_ENVELOPE_BYTES
}

const entryWeights = new WeakMap<JournalEntry, number>()

function journalEntryWeight(entry: JournalEntry) {
  const known = entryWeights.get(entry)
  if (known !== undefined) return known
  const envelope = journalEnvelopeWeight(entry.envelope)
  const weight =
    envelope +
    Math.ceil(envelope / ENVELOPE_BYTES_PER_HEADER_BYTE) +
    (entry.valueRef === undefined ? 0 : journalJsonWeight(entry.value))
  entryWeights.set(entry, weight)
  return weight
}

export const journalEntriesWeight = (entries: ReadonlyArray<JournalEntry>) =>
  entries.reduce((total, entry) => total + journalEntryWeight(entry), 0)
