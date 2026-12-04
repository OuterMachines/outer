import {
  ACCOUNT_COMPUTERS_PATH,
  ACCOUNT_GROUPS_PATH,
  ACCOUNT_SPACES_PATH,
  ACCOUNT_FOLDERS_PATH,
  type AccountAuthorityPath,
  isAccountAuthorityPath,
} from "@outer/gate/contracts/account-settings"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Option, Predicate, Schema } from "effect"

const LINE_KEYS = {
  [ACCOUNT_COMPUTERS_PATH]: { computers: "computerId" },
  [ACCOUNT_GROUPS_PATH]: { groups: "collectiveId" },
  [ACCOUNT_SPACES_PATH]: { spaces: "spaceId" },
  [ACCOUNT_FOLDERS_PATH]: { folders: "folderId" },
} satisfies Record<AccountAuthorityPath, Record<string, string>>

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)
const decodeRecord = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json),
)

type Json = Schema.Json
type JsonRecord = { readonly [key: string]: Json }

function recordOf(value: Json | undefined) {
  return value === undefined
    ? Option.none<JsonRecord>()
    : Array.isArray(value)
      ? Option.none<JsonRecord>()
      : decodeRecord(value)
}

function same(left: Json | undefined, right: Json | undefined) {
  if (left === undefined || right === undefined) return left === right
  return canonicalJson(left) === canonicalJson(right)
}

function mergedValue(
  base: Json | undefined,
  edited: Json | undefined,
  head: Json | undefined,
): Json | undefined {
  if (same(edited, base)) return head
  if (same(head, base)) return edited
  const records = Option.all({
    edited: recordOf(edited),
    head: recordOf(head),
  })
  if (Option.isNone(records)) return edited
  const from = Option.getOrElse(recordOf(base), (): JsonRecord => ({}))
  const merged: Record<string, Json> = {}
  for (const key of new Set([
    ...Object.keys(records.value.head),
    ...Object.keys(records.value.edited),
  ])) {
    const value = mergedValue(
      from[key],
      records.value.edited[key],
      records.value.head[key],
    )
    if (value !== undefined) merged[key] = value
  }
  return merged
}

function linesOf(file: JsonRecord, field: string, key: string) {
  const lines = file[field]
  const keyed = new Map<string, Json>()
  const unkeyed: Array<Json> = []
  if (!Array.isArray(lines)) return { keyed, unkeyed, listed: false }
  for (const line of lines) {
    const id = Option.getOrUndefined(recordOf(line))?.[key]
    if (Predicate.isString(id) && !keyed.has(id)) keyed.set(id, line)
    else unkeyed.push(line)
  }
  return { keyed, unkeyed, listed: true }
}

function mergedLines(input: {
  readonly path: AccountAuthorityPath
  readonly base: JsonRecord
  readonly edited: JsonRecord
  readonly head: JsonRecord
}) {
  const merged = new Map<string, Json>(Object.entries(input.head))
  for (const [field, key] of Object.entries(LINE_KEYS[input.path])) {
    const base = linesOf(input.base, field, key)
    const edited = linesOf(input.edited, field, key)
    const head = linesOf(input.head, field, key)
    if (!edited.listed) {
      const kept = input.edited[field]
      if (kept === undefined) merged.delete(field)
      else merged.set(field, kept)
      continue
    }
    const lines: Array<Json> = []
    for (const [id, current] of head.keyed) {
      const before = base.keyed.get(id)
      const after = edited.keyed.get(id)
      if (before !== undefined && after === undefined) continue
      lines.push(
        before !== undefined && after !== undefined && !same(before, after)
          ? input.path === ACCOUNT_COMPUTERS_PATH
            ? mergedValue(before, after, current)!
            : after
          : current,
      )
    }
    for (const [id, after] of edited.keyed) {
      if (head.keyed.has(id)) continue
      const before = base.keyed.get(id)
      if (before === undefined || !same(before, after)) lines.push(after)
    }
    lines.push(...edited.unkeyed)
    merged.set(field, lines)
  }
  return Object.fromEntries(merged)
}

function textOf(value: Json) {
  return `${JSON.stringify(value, null, 2)}\n`
}

export function accountEditOnto(input: {
  readonly path: string
  readonly base: string | null
  readonly edited: string | null
  readonly head: string | null
}): string | null {
  if (input.edited === input.base) return input.head
  if (input.edited === null || input.head === input.base) return input.edited
  const edited = decodeJson(input.edited)
  const head = input.head === null ? Option.none() : decodeJson(input.head)
  const base = input.base === null ? Option.none() : decodeJson(input.base)
  if (Option.isNone(edited)) return input.edited
  if (!isAccountAuthorityPath(input.path)) {
    const merged = mergedValue(
      Option.getOrUndefined(base),
      edited.value,
      Option.getOrUndefined(head),
    )
    return merged === undefined ? null : textOf(merged)
  }
  const records = Option.all({
    edited: recordOf(edited.value),
    head: recordOf(Option.getOrUndefined(head)),
  })
  if (Option.isNone(records)) return input.edited
  return textOf(
    mergedLines({
      path: input.path,
      base: Option.getOrElse(
        recordOf(Option.getOrUndefined(base)),
        (): JsonRecord => ({}),
      ),
      edited: records.value.edited,
      head: records.value.head,
    }),
  )
}

export function accountTextsAgree(left: string | null, right: string | null) {
  if (left === null || right === null) return left === right
  if (left === right) return true
  const decoded = Option.all({
    left: decodeJson(left),
    right: decodeJson(right),
  })
  return Option.isSome(decoded) && same(decoded.value.left, decoded.value.right)
}
