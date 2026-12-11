import { type KnownBug, type MaskMode } from "#environment-driver/contracts"

export {
  KnownBugSchema,
  MaskModeSchema,
  type KnownBug,
  type MaskMode,
} from "#environment-driver/contracts"

export type FailureMatchContext = {
  readonly message: string
  readonly invariant?: string | undefined
  readonly stepId?: string | undefined
  readonly errorCode?: string | undefined
}

function stepIdMatches(
  declared: string,
  observed: string | undefined,
): boolean {
  if (observed === undefined) return false
  if (observed === declared) return true
  const stripped = /^s\d+_(.+)$/u.exec(observed)?.[1]
  return stripped === declared
}

export function matchesKnownBug(
  bug: KnownBug,
  failure: FailureMatchContext,
): boolean {
  if (bug.invariant !== undefined && failure.invariant !== bug.invariant)
    return false
  if (bug.stepId !== undefined && !stepIdMatches(bug.stepId, failure.stepId))
    return false
  if (bug.errorCode !== undefined && failure.errorCode !== bug.errorCode)
    return false
  if (bug.match !== undefined && !failure.message.includes(bug.match))
    return false
  return (
    bug.invariant !== undefined ||
    bug.stepId !== undefined ||
    bug.errorCode !== undefined ||
    bug.match !== undefined
  )
}

export function findMatchingKnownBug(
  knownBugs: ReadonlyArray<KnownBug>,
  failure: FailureMatchContext,
): KnownBug | undefined {
  return knownBugs.find((bug) => matchesKnownBug(bug, failure))
}

export type MaskBugSummary = {
  readonly id: string
  readonly status: "masked" | "untriggered" | "failed"
  readonly hits: number
  readonly reason: string | null
  readonly sample: string | null
}

export type MaskReport = {
  readonly mode: MaskMode
  readonly maskedCount: number
  readonly bugs: ReadonlyArray<MaskBugSummary>
}

export type MaskTracker = {
  readonly mode: MaskMode
  readonly evaluate: (
    failure: FailureMatchContext,
  ) =>
    | { readonly masked: true; readonly bugId: string }
    | { readonly masked: false; readonly bugId: string | null }
  readonly summary: () => MaskReport
}

export function makeMaskTracker(input: {
  readonly knownBugs: ReadonlyArray<KnownBug>
  readonly mode: MaskMode
}): MaskTracker {
  const hits = new Map<string, { count: number; sample: string | null }>()
  for (const bug of input.knownBugs) {
    hits.set(bug.id, { count: 0, sample: null })
  }
  let maskedCount = 0

  return {
    mode: input.mode,
    evaluate: (failure) => {
      const matched = findMatchingKnownBug(input.knownBugs, failure)
      if (matched === undefined) return { masked: false, bugId: null }
      const entry = hits.get(matched.id) ?? { count: 0, sample: null }
      entry.count += 1
      entry.sample ??= failure.message.slice(0, 300)
      hits.set(matched.id, entry)
      if (input.mode === "mask") {
        maskedCount += 1
        return { masked: true, bugId: matched.id }
      }
      return { masked: false, bugId: matched.id }
    },
    summary: () => ({
      mode: input.mode,
      maskedCount,
      bugs: input.knownBugs.map((bug) => {
        const entry = hits.get(bug.id) ?? { count: 0, sample: null }
        const status: MaskBugSummary["status"] =
          entry.count === 0
            ? "untriggered"
            : input.mode === "mask"
              ? "masked"
              : "failed"
        return {
          id: bug.id,
          status,
          hits: entry.count,
          reason: bug.reason ?? null,
          sample: entry.sample,
        }
      }),
    }),
  }
}
