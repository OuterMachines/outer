export type WeighedCacheLimits<V> = {
  readonly entries: number
  readonly bytes: number
  readonly weigh: (value: V) => number
}

export type WeighedCache<K, V> = {
  readonly get: (key: K) => V | undefined
  readonly set: (key: K, value: V) => void
  readonly delete: (key: K) => void
  readonly deleteWhere: (drop: (value: V) => boolean) => void
  readonly clear: () => void
  readonly has: (key: K) => boolean
  readonly keys: () => ReadonlyArray<K>
  readonly size: () => number
  readonly bytes: () => number
}

export function makeWeighedCache<K, V>(
  limits: WeighedCacheLimits<V>,
): WeighedCache<K, V> {
  const held = new Map<K, { readonly value: V; readonly weight: number }>()
  let total = 0
  const forget = (key: K) => {
    const known = held.get(key)
    if (known === undefined) return
    held.delete(key)
    total = held.size === 0 ? 0 : Math.max(0, total - known.weight)
  }
  return {
    get: (key) => {
      const known = held.get(key)
      if (known === undefined) return undefined
      held.delete(key)
      held.set(key, known)
      return known.value
    },
    set: (key, value) => {
      forget(key)
      if (!(limits.entries >= 1)) return
      const rawWeight = limits.weigh(value)
      if (!Number.isFinite(rawWeight)) return
      const weight = Math.max(0, rawWeight)
      if (!(weight <= limits.bytes)) return
      held.set(key, { value, weight })
      total += weight
      for (const oldest of held.keys()) {
        if (
          held.size <= 1 ||
          (held.size <= limits.entries && total <= limits.bytes)
        )
          break
        forget(oldest)
      }
    },
    delete: forget,
    deleteWhere: (drop) => {
      for (const [key, known] of held) if (drop(known.value)) forget(key)
    },
    clear: () => {
      held.clear()
      total = 0
    },
    has: (key) => held.has(key),
    keys: () => [...held.keys()],
    size: () => held.size,
    bytes: () => total,
  }
}
