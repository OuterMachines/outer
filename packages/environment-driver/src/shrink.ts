import { Effect, Schema } from "effect"
import type { SingleStep } from "#environment-driver/scenarios"

const BindingRefSchema = Schema.Struct({
  $binding: Schema.NonEmptyString,
})
const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json)

function collectBindingRefs(
  value: Schema.Json,
  refs: Set<string>,
  depth = 0,
): void {
  if (depth > 24 || value === null) return
  if (Array.isArray(value)) {
    for (const item of value) collectBindingRefs(item, refs, depth + 1)
    return
  }
  if (!Schema.is(JsonRecordSchema)(value)) return
  if (Schema.is(BindingRefSchema)(value)) {
    refs.add(value.$binding)
    return
  }
  for (const nested of Object.values(value)) {
    collectBindingRefs(nested, refs, depth + 1)
  }
}

export function stepProducedBindings(step: SingleStep): ReadonlyArray<string> {
  return [step.id, ...(step.capture ?? []).map((capture) => capture.as)]
}

export function stepReferencedBindings(step: SingleStep): ReadonlySet<string> {
  const refs = new Set<string>()
  collectBindingRefs(step.input, refs)
  for (const assertion of step.assert) {
    if ("equals" in assertion.expect) {
      collectBindingRefs(assertion.expect.equals, refs)
    } else if ("contains" in assertion.expect) {
      collectBindingRefs(assertion.expect.contains, refs)
    }
  }
  return refs
}

/**
 * Checks whether every `$binding` reference in `steps` is satisfied either by
 * `initialBindings` or by an earlier step's id/capture.
 */
export function isTraceBindingValid(
  steps: ReadonlyArray<SingleStep>,
  initialBindings: ReadonlySet<string>,
): boolean {
  const available = new Set(initialBindings)
  for (const step of steps) {
    for (const ref of stepReferencedBindings(step)) {
      if (!available.has(ref)) return false
    }
    for (const produced of stepProducedBindings(step)) {
      available.add(produced)
    }
  }
  return true
}

/**
 * Drops `dropIndices` from `steps` AND transitively drops any downstream step
 * whose `$binding` inputs depend on a dropped step, yielding a valid sub-trace.
 */
export function dropWithDependents(
  steps: ReadonlyArray<SingleStep>,
  dropIndices: ReadonlySet<number>,
  initialBindings: ReadonlySet<string>,
): ReadonlyArray<SingleStep> {
  const dropped = new Set<number>(dropIndices)
  const droppedBindings = new Set<string>()
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!
    if (dropped.has(index)) {
      for (const produced of stepProducedBindings(step)) {
        if (!initialBindings.has(produced)) droppedBindings.add(produced)
      }
      continue
    }
    const refs = stepReferencedBindings(step)
    let needsDropped = false
    for (const ref of refs) {
      if (droppedBindings.has(ref)) {
        needsDropped = true
        break
      }
    }
    if (needsDropped) {
      dropped.add(index)
      for (const produced of stepProducedBindings(step)) {
        if (!initialBindings.has(produced)) droppedBindings.add(produced)
      }
    }
  }
  return steps.filter((_, index) => !dropped.has(index))
}

/**
 * Keeps `keepIndices` from `steps` AND transitively pulls in any earlier step
 * that produces a `$binding` required by a kept step.
 */
export function keepWithPrerequisites(
  steps: ReadonlyArray<SingleStep>,
  keepIndices: ReadonlySet<number>,
  initialBindings: ReadonlySet<string>,
): ReadonlyArray<SingleStep> {
  const producerOf = new Map<string, number>()
  for (let index = 0; index < steps.length; index += 1) {
    for (const produced of stepProducedBindings(steps[index]!)) {
      producerOf.set(produced, index)
    }
  }
  const kept = new Set<number>(keepIndices)
  const queue = [...keepIndices]
  while (queue.length > 0) {
    const index = queue.pop()!
    const step = steps[index]
    if (step === undefined) continue
    for (const ref of stepReferencedBindings(step)) {
      if (initialBindings.has(ref)) continue
      const producer = producerOf.get(ref)
      if (producer !== undefined && producer < index && !kept.has(producer)) {
        kept.add(producer)
        queue.push(producer)
      }
    }
  }
  return steps.filter((_, index) => kept.has(index))
}

export type ShrinkTrialResult = {
  readonly failed: boolean
  readonly signature?: string | undefined
  readonly message?: string | undefined
}

export type ShrinkResult = {
  readonly originalLength: number
  readonly shrunkLength: number
  readonly attempts: number
  readonly steps: ReadonlyArray<SingleStep>
  readonly lastFailureMessage: string | null
}

/**
 * Dependency-aware delta-debugging (ddmin) trace shrinker.
 * Repeatedly removes chunks and single steps (respecting `$binding` edges)
 * until finding a 1-minimal failing step sequence or exhausting `maxAttempts`.
 */
export function shrinkTrace<E, R>(input: {
  readonly steps: ReadonlyArray<SingleStep>
  readonly initialBindings: ReadonlySet<string>
  readonly targetSignature?: string | undefined
  readonly maxAttempts: number
  readonly reproduce: (
    candidate: ReadonlyArray<SingleStep>,
    attempt: number,
  ) => Effect.Effect<ShrinkTrialResult, E, R>
}): Effect.Effect<ShrinkResult, E, R> {
  return Effect.gen(function* () {
    const originalLength = input.steps.length
    let current = [...input.steps]
    let attempts = 0
    let lastFailureMessage: string | null = null
    const tested = new Set<string>([
      current.map((step) => step.id).join("\u0000"),
    ])

    const tryCandidate = (candidate: ReadonlyArray<SingleStep>) =>
      Effect.gen(function* () {
        if (
          candidate.length === 0 ||
          candidate.length >= current.length ||
          attempts >= input.maxAttempts
        )
          return false
        if (!isTraceBindingValid(candidate, input.initialBindings)) return false
        const key = candidate.map((step) => step.id).join("\u0000")
        if (tested.has(key)) return false
        tested.add(key)
        attempts += 1
        const outcome = yield* input.reproduce(candidate, attempts)
        if (!outcome.failed) return false
        if (
          input.targetSignature !== undefined &&
          outcome.signature !== undefined &&
          outcome.signature !== input.targetSignature
        ) {
          return false
        }
        current = [...candidate]
        if (outcome.message !== undefined) lastFailureMessage = outcome.message
        return true
      })

    let n = 2
    while (current.length > 1 && attempts < input.maxAttempts) {
      let reduced = false
      const chunkSize = Math.ceil(current.length / n)

      // Phase 1: try keeping a single chunk (+ prerequisites) when n > 2
      if (n > 2) {
        for (
          let start = 0;
          start < current.length && attempts < input.maxAttempts;
          start += chunkSize
        ) {
          const end = Math.min(current.length, start + chunkSize)
          const keepIndices = new Set<number>()
          for (let index = start; index < end; index += 1)
            keepIndices.add(index)
          const subset = keepWithPrerequisites(
            current,
            keepIndices,
            input.initialBindings,
          )
          if (yield* tryCandidate(subset)) {
            n = 2
            reduced = true
            break
          }
        }
      }
      if (reduced) continue

      // Phase 2: try removing each chunk (+ dependents)
      for (
        let start = 0;
        start < current.length && attempts < input.maxAttempts;
        start += chunkSize
      ) {
        const end = Math.min(current.length, start + chunkSize)
        const dropIndices = new Set<number>()
        for (let index = start; index < end; index += 1) dropIndices.add(index)
        const complement = dropWithDependents(
          current,
          dropIndices,
          input.initialBindings,
        )
        if (yield* tryCandidate(complement)) {
          n = Math.max(2, n - 1)
          reduced = true
          break
        }
      }
      if (reduced) continue

      if (n >= current.length) break
      n = Math.min(current.length, n * 2)
    }

    return {
      originalLength,
      shrunkLength: current.length,
      attempts,
      steps: current,
      lastFailureMessage,
    } satisfies ShrinkResult
  })
}

export const ShrinkSummarySchema = Schema.Struct({
  originalLength: Schema.Int,
  shrunkLength: Schema.Int,
  attempts: Schema.Int,
})
