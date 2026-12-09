export type PlaceInUse = {
  readonly current: () => string | undefined
  readonly use: (name: string | undefined) => void
  readonly given: (name: string | undefined) => void
}

export function makePlaceInUse(initial: string | undefined): PlaceInUse {
  const held = { given: initial, used: initial }
  return {
    current: () => held.used,
    use: (name) => {
      held.used = name
    },
    given: (name) => {
      if (name === held.given) return
      held.given = name
      held.used = name
    },
  }
}
