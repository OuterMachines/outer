import { Predicate } from "effect"

type StateValue =
  | object
  | string
  | number
  | bigint
  | boolean
  | symbol
  | null
  | undefined

const isPlainRecord = <Value>(value: Value): value is Value & object =>
  Predicate.isObject(value) &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null)

const isIdentified = <Item>(
  item: Item,
): item is Item & { readonly id: string } =>
  isPlainRecord(item) &&
  Predicate.hasProperty(item, "id") &&
  Predicate.isString(item.id)

const shareItems = <Items extends ReadonlyArray<StateValue>>(
  previous: Items,
  next: Items,
): Items => {
  let identified: Map<string, Items[number]> | undefined
  const heldFor = (
    item: Items[number],
    index: number,
  ): Items[number] | undefined => {
    const positional = previous[index]
    if (!isIdentified(item)) return positional
    if (isIdentified(positional) && positional.id === item.id) return positional
    if (identified === undefined) {
      identified = new Map()
      for (const candidate of previous) {
        if (isIdentified(candidate)) identified.set(candidate.id, candidate)
      }
    }
    return identified.get(item.id)
  }
  const shared = Object.assign(new Array<StateValue>(), next)
  let unchanged = previous.length === next.length
  next.forEach((item, index) => {
    const kept = shareEqualStructure(heldFor(item, index), item)
    if (kept !== previous[index]) unchanged = false
    shared[index] = kept
  })
  return unchanged ? previous : shared
}

const shareFields = <Fields extends object>(
  previous: Fields,
  next: Fields,
): Fields => {
  const shared = { ...next }
  let unchanged = true
  let fields = 0
  for (const key in next) {
    fields += 1
    const held = Object.hasOwn(previous, key) ? previous[key] : undefined
    const kept = shareEqualStructure(held, next[key])
    if (kept !== held || !Object.hasOwn(previous, key)) unchanged = false
    shared[key] = kept
  }
  return unchanged && Object.keys(previous).length === fields
    ? previous
    : shared
}

export const shareEqualStructure = <Value>(
  previous: Value | undefined,
  next: Value,
): Value => {
  if (Object.is(previous, next)) return next
  if (Array.isArray(previous) && Array.isArray(next))
    return shareItems(previous, next)
  if (isPlainRecord(previous) && isPlainRecord(next))
    return shareFields(previous, next)
  return next
}
