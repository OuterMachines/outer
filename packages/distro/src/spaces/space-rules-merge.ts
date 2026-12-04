import {
  decodeSpaceRules,
  type SpaceRules,
  spaceRulesText,
} from "@outer/gate/contracts/space-rules"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Predicate, Schema } from "effect"

type Json = Schema.Json
type JsonRecord = { readonly [key: string]: Json }
type JsonList = ReadonlyArray<Json>

const IDENTITY_FIELDS = ["serverId", "pluginId", "id", "computer", "path"]

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Json),
)

const isJsonRecord = (value: Json | undefined): value is JsonRecord =>
  Predicate.isObject(value) && !Array.isArray(value)

const isJsonList = (value: Json | undefined): value is JsonList =>
  Array.isArray(value)

function sameJson(left: Json | undefined, right: Json | undefined) {
  return left === undefined || right === undefined
    ? left === right
    : canonicalJson(left) === canonicalJson(right)
}

function identityOf(value: Json): string | undefined {
  if (!isJsonRecord(value)) return undefined
  const placeId = value.placeId
  if (Predicate.isString(placeId))
    return `place:${placeId}@${Predicate.isString(value.computer) ? value.computer : ""}`
  for (const field of IDENTITY_FIELDS) {
    const named = value[field]
    if (Predicate.isString(named)) return `${field}:${named}`
  }
  return undefined
}

function identitiesOf(list: JsonList): ReadonlyArray<string> | undefined {
  const identities = list
    .map(identityOf)
    .filter((identity) => identity !== undefined)
  return identities.length === list.length &&
    new Set(identities).size === identities.length
    ? identities
    : undefined
}

function mergeKeyed(
  base: JsonList,
  ours: JsonList,
  theirs: JsonList,
): JsonList | undefined {
  const baseKeys = identitiesOf(base)
  const ourKeys = identitiesOf(ours)
  const theirKeys = identitiesOf(theirs)
  if (
    baseKeys === undefined ||
    ourKeys === undefined ||
    theirKeys === undefined
  )
    return undefined
  const byKey = (list: JsonList, keys: ReadonlyArray<string>) =>
    new Map(keys.map((key, index) => [key, list[index]]))
  const was = byKey(base, baseKeys)
  const mine = byKey(ours, ourKeys)
  const other = byKey(theirs, theirKeys)
  const order = sameJson(ourKeys, baseKeys) ? theirKeys : ourKeys
  const merged: Array<Json> = []
  for (const key of new Set([...order, ...theirKeys, ...ourKeys])) {
    const inBase = was.has(key)
    const inOurs = mine.has(key)
    const inTheirs = other.has(key)
    if (inBase && (!inOurs || !inTheirs)) {
      const kept = inOurs ? mine.get(key) : other.get(key)
      if (kept !== undefined && !sameJson(kept, was.get(key))) merged.push(kept)
      continue
    }
    const value = mergeJson(was.get(key), mine.get(key), other.get(key))
    if (value !== undefined) merged.push(value)
  }
  return merged
}

function mergeJson(
  base: Json | undefined,
  ours: Json | undefined,
  theirs: Json | undefined,
): Json | undefined {
  if (sameJson(ours, theirs) || sameJson(theirs, base)) return ours
  if (sameJson(ours, base)) return theirs
  if (
    isJsonRecord(ours) &&
    isJsonRecord(theirs) &&
    (base === undefined || isJsonRecord(base))
  ) {
    const was: JsonRecord = base ?? {}
    const merged: Record<string, Json> = {}
    for (const key of new Set([
      ...Object.keys(was),
      ...Object.keys(ours),
      ...Object.keys(theirs),
    ])) {
      const value = mergeJson(was[key], ours[key], theirs[key])
      if (value !== undefined) merged[key] = value
    }
    return merged
  }
  if (
    isJsonList(ours) &&
    isJsonList(theirs) &&
    (base === undefined || isJsonList(base))
  )
    return mergeKeyed(base ?? [], ours, theirs) ?? ours
  return ours
}

export function mergeSpaceRules(input: {
  readonly base: SpaceRules
  readonly ours: SpaceRules
  readonly theirs: SpaceRules
}) {
  return Effect.all([
    decodeJson(spaceRulesText(input.base)),
    decodeJson(spaceRulesText(input.ours)),
    decodeJson(spaceRulesText(input.theirs)),
  ]).pipe(
    Effect.flatMap(([base, ours, theirs]) =>
      decodeSpaceRules(JSON.stringify(mergeJson(base, ours, theirs))),
    ),
    Effect.orElseSucceed(() => input.ours),
  )
}
