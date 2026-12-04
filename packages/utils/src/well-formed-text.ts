import { Predicate } from "effect"
import type { CanonicalJsonInput } from "@outer/utils/canonical-json"

const LONE_SURROGATE = /[\uD800-\uDFFF]/u
const LONE_SURROGATES = /[\uD800-\uDFFF]/gu
const REPLACEMENT_CHARACTER = "�"

export type TextRepair = { characters: number }

export function wellFormedText(text: string, repair: TextRepair): string {
  if (!LONE_SURROGATE.test(text)) return text
  return text.replace(LONE_SURROGATES, () => {
    repair.characters += 1
    return REPLACEMENT_CHARACTER
  })
}

function wellFormedItems(
  items: ReadonlyArray<CanonicalJsonInput>,
  repair: TextRepair,
): ReadonlyArray<CanonicalJsonInput> {
  const repaired = items.map((item) => wellFormedValue(item, repair))
  return repaired.some((item, index) => item !== items[index])
    ? repaired
    : items
}

function wellFormedRecord(
  record: Readonly<Record<string, CanonicalJsonInput>>,
  repair: TextRepair,
): Readonly<Record<string, CanonicalJsonInput>> {
  let changed = false
  const repaired = Object.entries(record).map(
    ([key, item]): readonly [string, CanonicalJsonInput] => {
      const repairedKey = wellFormedText(key, repair)
      const repairedItem = wellFormedValue(item, repair)
      if (repairedKey !== key || repairedItem !== item) changed = true
      return [repairedKey, repairedItem]
    },
  )
  return changed ? Object.fromEntries(repaired) : record
}

export function wellFormedValue(
  value: CanonicalJsonInput,
  repair: TextRepair,
): CanonicalJsonInput {
  if (Predicate.isString(value)) return wellFormedText(value, repair)
  if (Array.isArray(value)) return wellFormedItems(value, repair)
  if (!Predicate.isObject(value)) return value
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
    ? wellFormedRecord(value, repair)
    : value
}
