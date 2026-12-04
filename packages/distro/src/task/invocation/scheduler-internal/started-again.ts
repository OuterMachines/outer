import type { ConsumedInput } from "#outer/execution-core/ports"

export const STARTED_AGAIN_KEPT_MS = 30 * 60 * 1_000

export type StartedAgain = {
  readonly at: number
  readonly carried: ReadonlyArray<ConsumedInput>
  readonly fresh: boolean
}

function inputKey(input: ConsumedInput) {
  return `${input.kind}:${input.ref}`
}

export function withCarried(
  carried: ReadonlyArray<ConsumedInput>,
  consumed: ReadonlyArray<ConsumedInput>,
) {
  const known = new Set(carried.map(inputKey))
  return [
    ...carried,
    ...consumed.filter((input) => !known.has(inputKey(input))),
  ]
}
