import { Predicate, type Schema } from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

const FEED_SOCKET_CONTEXTS_HELD = 1024
const PAGE_ENTRY_LISTS = ["entries", "named"] as const

type HeldContext = {
  readonly context: Schema.Json
  readonly certifiedAuthor: Schema.Json
}

export type FeedSocketContextsHeld = Map<string, HeldContext>

type SentContexts = {
  readonly frame: Schema.Json
  readonly sent: ReadonlyMap<string, string>
}

const isJsonObject = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value)

const objectAt = (
  value: Schema.Json | undefined,
  key: string,
): Schema.JsonObject | undefined => {
  if (value === undefined || !isJsonObject(value)) return undefined
  const found = value[key]
  return found !== undefined && isJsonObject(found) ? found : undefined
}

type EntryParts = {
  readonly entry: Schema.JsonObject
  readonly envelope: Schema.JsonObject
  readonly digest: string
  readonly context: Schema.Json | undefined
  readonly certifiedAuthor: Schema.Json | undefined
}

function entryParts(entry: Schema.Json): EntryParts | undefined {
  if (!isJsonObject(entry)) return undefined
  const envelope = objectAt(entry, "envelope")
  const digest = objectAt(envelope, "payload")?.["context"]
  if (envelope === undefined || typeof digest !== "string") return undefined
  return {
    entry,
    envelope,
    digest,
    context: envelope["context"],
    certifiedAuthor: entry["certifiedAuthor"],
  }
}

function withFields(
  value: Schema.JsonObject,
  fields: ReadonlyMap<string, Schema.Json | undefined>,
): Schema.JsonObject {
  const changed = new Map(Object.entries(value))
  for (const [key, field] of fields)
    if (field === undefined) changed.delete(key)
    else changed.set(key, field)
  return Object.fromEntries(changed)
}

function withEachPageEntry(
  frame: Schema.Json,
  each: (entry: Schema.Json) => Schema.Json,
): Schema.Json {
  if (!isJsonObject(frame) || frame["kind"] !== "page") return frame
  const answer = objectAt(frame, "answer")
  if (answer === undefined) return frame
  const lists = new Map<string, Schema.Json>()
  for (const list of PAGE_ENTRY_LISTS) {
    const entries = answer[list]
    if (Array.isArray(entries)) lists.set(list, entries.map(each))
  }
  return withFields(frame, new Map([["answer", withFields(answer, lists)]]))
}

export function pageLeavingOutSentContexts(
  frame: Schema.Json,
  sent: ReadonlyMap<string, string>,
): SentContexts {
  const added = new Map<string, string>()
  const left = withEachPageEntry(frame, (entry) => {
    const parts = entryParts(entry)
    if (
      parts === undefined ||
      parts.context === undefined ||
      parts.certifiedAuthor === undefined
    )
      return entry
    const certifiedAuthorText = canonicalJson(parts.certifiedAuthor)
    const known = sent.get(parts.digest) ?? added.get(parts.digest)
    if (known === undefined) {
      if (sent.size + added.size < FEED_SOCKET_CONTEXTS_HELD)
        added.set(parts.digest, certifiedAuthorText)
      return entry
    }
    if (known !== certifiedAuthorText) return entry
    return withFields(
      parts.entry,
      new Map([
        ["certifiedAuthor", undefined],
        [
          "envelope",
          withFields(parts.envelope, new Map([["context", undefined]])),
        ],
      ]),
    )
  })
  return { frame: left, sent: added }
}

export function pageWithHeldContexts(
  frame: Schema.Json,
  held: FeedSocketContextsHeld,
): Schema.Json {
  return withEachPageEntry(frame, (entry) => {
    const parts = entryParts(entry)
    if (parts === undefined) return entry
    if (parts.context !== undefined && parts.certifiedAuthor !== undefined) {
      if (!held.has(parts.digest) && held.size < FEED_SOCKET_CONTEXTS_HELD)
        held.set(parts.digest, {
          context: parts.context,
          certifiedAuthor: parts.certifiedAuthor,
        })
      return entry
    }
    const known = held.get(parts.digest)
    if (known === undefined) return entry
    return withFields(
      parts.entry,
      new Map([
        ["certifiedAuthor", parts.certifiedAuthor ?? known.certifiedAuthor],
        [
          "envelope",
          withFields(
            parts.envelope,
            new Map([["context", parts.context ?? known.context]]),
          ),
        ],
      ]),
    )
  })
}
