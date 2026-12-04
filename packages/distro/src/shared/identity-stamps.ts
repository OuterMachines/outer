let latestStamp = 0

type IdentityStamps<Value extends WeakKey> = (value: Value) => number

export function makeIdentityStamps<
  Value extends WeakKey,
>(): IdentityStamps<Value> {
  const stamps = new WeakMap<Value, number>()
  return (value) => {
    const known = stamps.get(value)
    if (known !== undefined) return known
    latestStamp += 1
    stamps.set(value, latestStamp)
    return latestStamp
  }
}

type BoundedMemo<A> = {
  readonly lookup: (key: string) => A | undefined
  readonly remember: (key: string, value: A) => A
  readonly get: (key: string, compute: () => A) => A
}

export function makeBoundedMemo<A>(capacity: number): BoundedMemo<A> {
  const kept = new Map<string, A>()
  const lookup = (key: string) => {
    const known = kept.get(key)
    if (known === undefined) return undefined
    kept.delete(key)
    kept.set(key, known)
    return known
  }
  const remember = (key: string, value: A) => {
    kept.delete(key)
    kept.set(key, value)
    if (kept.size > capacity) {
      const oldest = kept.keys().next()
      if (oldest.done !== true) kept.delete(oldest.value)
    }
    return value
  }
  return {
    lookup,
    remember,
    get: (key, compute) => lookup(key) ?? remember(key, compute()),
  }
}
