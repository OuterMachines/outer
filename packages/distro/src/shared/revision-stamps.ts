type RevisionStamps = {
  readonly bump: (key: string) => void
  readonly of: (key: string) => number
}

export function makeRevisionStamps(capacity: number): RevisionStamps {
  const stamps = new Map<string, number>()
  let latest = 0
  let floor = 0
  return {
    bump: (key) => {
      latest += 1
      stamps.delete(key)
      stamps.set(key, latest)
      if (stamps.size <= capacity) return
      const oldest = stamps.entries().next()
      if (oldest.done === true) return
      stamps.delete(oldest.value[0])
      floor = Math.max(floor, oldest.value[1])
    },
    of: (key) => stamps.get(key) ?? floor,
  }
}
