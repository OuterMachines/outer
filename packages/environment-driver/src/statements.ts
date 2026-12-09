import { createHash } from "node:crypto"
import type { ObservedSpan } from "#environment-driver/timing-contracts"

const STATEMENTS_KEPT = 4096
const STATEMENTS_LISTED = 200
const TABLES_NAMED = 4
const DIGEST_CHARACTERS = 12
const DIGEST = "statement.digest"
const KIND = "statement.kind"
const TABLES = "statement.tables"

function withoutValues(text: string) {
  return text
    .replace(/'(?:[^']|'')*'/gu, "?")
    .replace(/\b\d+(?:\.\d+)?\b/gu, "?")
    .replace(/\s+/gu, " ")
    .replace(/\?(?: ?, ?\?)+/gu, "?")
    .replace(/\(\?\)(?: ?, ?\(\?\))+/gu, "(?)")
    .trim()
}

function kindOf(statement: string) {
  const first = /^[a-z]+/iu.exec(statement)?.[0].toLowerCase() ?? "unknown"
  if (first !== "with") return first
  return (
    /\b(?:insert|update|delete)\b/iu.exec(statement)?.[0].toLowerCase() ??
    "select"
  )
}

function tablesOf(statement: string) {
  const named = [
    ...statement.matchAll(
      /\b(?:from|join|into|update) "?([a-z_][a-z0-9_]*)"?/giu,
    ),
  ].flatMap((found) =>
    found[1] === undefined || found[1].toLowerCase() === "set"
      ? []
      : [found[1]],
  )
  return [...new Set(named)].slice(0, TABLES_NAMED).join(" ")
}

function describe(text: string): ObservedSpan["attributes"] {
  const statement = withoutValues(text)
  return {
    [DIGEST]: createHash("sha256")
      .update(statement)
      .digest("hex")
      .slice(0, DIGEST_CHARACTERS),
    [KIND]: kindOf(statement),
    [TABLES]: tablesOf(statement),
  }
}

export function makeStatements() {
  const known = new Map<string, ObservedSpan["attributes"]>()
  return (text: string) => {
    const found = known.get(text)
    if (found !== undefined) return found
    if (known.size >= STATEMENTS_KEPT) known.clear()
    const made = describe(text)
    known.set(text, made)
    return made
  }
}

export function statementDigest(span: ObservedSpan) {
  const digest = span.attributes[DIGEST]
  return typeof digest === "string" ? digest : undefined
}

export function summarizeStatements(spans: ReadonlyArray<ObservedSpan>) {
  const byDigest = new Map<
    string,
    {
      readonly kind: string
      readonly tables: string
      count: number
      totalMs: number
    }
  >()
  let count = 0
  let totalMs = 0
  for (const span of spans) {
    const digest = statementDigest(span)
    if (digest === undefined) continue
    count += 1
    totalMs += span.durationMs
    const entry = byDigest.get(digest) ?? {
      kind: String(span.attributes[KIND] ?? "unknown"),
      tables: String(span.attributes[TABLES] ?? ""),
      count: 0,
      totalMs: 0,
    }
    entry.count += 1
    entry.totalMs += span.durationMs
    byDigest.set(digest, entry)
  }
  return {
    count,
    totalMs: Math.round(totalMs * 1000) / 1000,
    distinct: byDigest.size,
    byDigest: [...byDigest]
      .map(([digest, entry]) => ({
        digest,
        ...entry,
        totalMs: Math.round(entry.totalMs * 1000) / 1000,
      }))
      .sort((left, right) => right.count - left.count)
      .slice(0, STATEMENTS_LISTED),
  }
}
