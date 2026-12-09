import { Clock, Effect } from "effect"
import { driverError } from "#environment-driver/contracts"
import { spanNamed, type SpanReceiver } from "#environment-driver/spans"
import { statementDigest } from "#environment-driver/statements"
import type {
  Boundary,
  ObservedSpan,
  Stretch,
} from "#environment-driver/timing-contracts"

const SAMPLE_LIMIT = 1024
const ROW_LIMIT = 256
const EXPORT_SETTLE_MS = 6000

type StretchResult =
  | {
      readonly name: string
      readonly status: "observed"
      readonly elapsedMs: number
      readonly statements: number
      readonly statementMs: number
      readonly spans: Readonly<Record<string, number>>
    }
  | {
      readonly name: string
      readonly status: "unavailable"
      readonly reason: string
    }

type Sample = {
  readonly series: string
  readonly correlationId: string
  readonly requestId: string
  readonly taskId: string
  readonly commandAt: number
  readonly arrivalAt: number
  readonly elapsedMs: number
  readonly worker: string
  readonly stretches: ReadonlyArray<Stretch>
  readonly countSpans: ReadonlyArray<string>
  resolved: ReadonlyArray<StretchResult> | null
}

type SpanIndex = {
  readonly byName: ReadonlyMap<string, ReadonlyArray<ObservedSpan>>
  readonly statementStarts: ReadonlyArray<number>
  readonly statementTotals: ReadonlyArray<number>
}

function round(value: number) {
  return Math.round(value * 1000) / 1000
}

function distribution(values: ReadonlyArray<number>) {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const rank = (percent: number) =>
    sorted[Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1)] ?? 0
  return {
    n: sorted.length,
    p50: round(rank(50)),
    p95: round(rank(95)),
    min: round(sorted[0] ?? 0),
    max: round(sorted.at(-1) ?? 0),
    mean: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
  }
}

function firstAtOrAfter(values: ReadonlyArray<number>, wanted: number) {
  let low = 0
  let high = values.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if ((values[middle] ?? 0) < wanted) low = middle + 1
    else high = middle
  }
  return low
}

function indexSpans(spans: ReadonlyArray<ObservedSpan>): SpanIndex {
  const byName = new Map<string, ObservedSpan[]>()
  const statements: ObservedSpan[] = []
  for (const span of spans) {
    if (statementDigest(span) !== undefined) statements.push(span)
    const named = byName.get(span.name)
    if (named === undefined) byName.set(span.name, [span])
    else named.push(span)
  }
  statements.sort((left, right) => left.startMs - right.startMs)
  const statementTotals = [0]
  for (const span of statements)
    statementTotals.push((statementTotals.at(-1) ?? 0) + span.durationMs)
  return {
    byName,
    statementStarts: statements.map((span) => span.startMs),
    statementTotals,
  }
}

function selected(index: SpanIndex, selector: string) {
  if (!selector.endsWith("*")) return index.byName.get(selector) ?? []
  return [...index.byName].flatMap(([name, spans]) =>
    spanNamed(name, [selector]) ? spans : [],
  )
}

function boundaryTime(input: {
  readonly boundary: Boundary
  readonly sample: Sample
  readonly index: SpanIndex
  readonly low: number
  readonly high: number
}) {
  const { boundary, sample } = input
  if ("at" in boundary)
    return boundary.at === "command" ? sample.commandAt : sample.arrivalAt
  let found: number | null = null
  for (const span of selected(input.index, boundary.span)) {
    const request = span.attributes["request.id"]
    if (request !== undefined && request !== sample.correlationId) continue
    const time = boundary.edge === "start" ? span.startMs : span.endMs
    if (time < input.low || time >= input.high) continue
    if (
      found === null ||
      (boundary.pick === "last" ? time > found : time < found)
    )
      found = time
  }
  return found
}

function resolveSample(
  sample: Sample,
  windowEnd: number,
  index: SpanIndex,
): ReadonlyArray<StretchResult> {
  return sample.stretches.map((stretch): StretchResult => {
    const from = boundaryTime({
      boundary: stretch.from,
      sample,
      index,
      low: sample.commandAt,
      high: windowEnd,
    })
    if (from === null)
      return {
        name: stretch.name,
        status: "unavailable",
        reason: "The from boundary has no span in this turn's window.",
      }
    const to = boundaryTime({
      boundary: stretch.to,
      sample,
      index,
      low: from,
      high: windowEnd,
    })
    if (to === null || to < from)
      return {
        name: stretch.name,
        status: "unavailable",
        reason: "The to boundary has no span at or after the from boundary.",
      }
    const first = firstAtOrAfter(index.statementStarts, from)
    const last = firstAtOrAfter(index.statementStarts, to)
    return {
      name: stretch.name,
      status: "observed",
      elapsedMs: round(to - from),
      statements: last - first,
      statementMs: round(
        (index.statementTotals[last] ?? 0) -
          (index.statementTotals[first] ?? 0),
      ),
      spans: Object.fromEntries(
        sample.countSpans.map((selector) => [
          selector,
          selected(index, selector).filter(
            (span) => span.startMs >= from && span.startMs < to,
          ).length,
        ]),
      ),
    }
  })
}

export function makeTimings(receiver: SpanReceiver) {
  const samples: Sample[] = []
  const inSeries = (series: string) =>
    samples
      .filter((sample) => sample.series === series)
      .sort((left, right) => left.commandAt - right.commandAt)
  const resolve = (input: {
    readonly now: number
    readonly finalWindowEnd?: number
  }) => {
    const provisional = new Map<Sample, ReadonlyArray<StretchResult>>()
    const pending = samples.filter(
      (sample) => sample.resolved === null && sample.stretches.length > 0,
    )
    if (pending.length === 0) return provisional
    let index: SpanIndex | null = null
    for (const sample of pending) {
      const ordered = inSeries(sample.series)
      const next = ordered[ordered.indexOf(sample) + 1]
      const windowEnd = next?.commandAt ?? input.finalWindowEnd
      if (windowEnd === undefined) continue
      const settled = input.now >= windowEnd + EXPORT_SETTLE_MS
      if (!settled && input.finalWindowEnd === undefined) continue
      index ??= indexSpans(receiver.retained())
      const results = resolveSample(sample, windowEnd, index)
      if (settled) sample.resolved = results
      else provisional.set(sample, results)
    }
    return provisional
  }
  return {
    record: (sample: Omit<Sample, "resolved">) =>
      Effect.gen(function* () {
        if (sample.stretches.length > 0 && receiver.endpoint === null)
          return yield* driverError(
            "unavailable",
            "Stretches need spans. Start the environment with spans: true.",
          )
        if (samples.length >= SAMPLE_LIMIT)
          return yield* driverError(
            "limit_exceeded",
            "The environment already holds 1024 latency samples.",
          )
        samples.push({ ...sample, resolved: null })
        resolve({ now: yield* Clock.currentTimeMillis })
        return {
          series: sample.series,
          samples: inSeries(sample.series).length,
        }
      }),
    summarize: (input: {
      readonly series: string
      readonly settleMs?: number
    }) =>
      Effect.gen(function* () {
        const ordered = inSeries(input.series)
        if (ordered.length === 0)
          return yield* driverError(
            "unavailable",
            `No latency sample was recorded in series ${input.series}.`,
          )
        const requested = yield* Clock.currentTimeMillis
        const awaitingSpans = ordered.some(
          (sample) => sample.resolved === null && sample.stretches.length > 0,
        )
        const settleMs = input.settleMs ?? EXPORT_SETTLE_MS
        if (awaitingSpans && settleMs > 0)
          yield* Effect.sleep(`${settleMs} millis`)
        const provisional = resolve({
          now: yield* Clock.currentTimeMillis,
          finalWindowEnd: requested,
        })
        const resultsOf = (sample: Sample) =>
          sample.resolved ?? provisional.get(sample) ?? []
        const names = [
          ...new Set(
            ordered.flatMap((sample) =>
              sample.stretches.map((stretch) => stretch.name),
            ),
          ),
        ]
        const stretches = names.map((name) => {
          const results = ordered.flatMap((sample) =>
            resultsOf(sample).filter((result) => result.name === name),
          )
          const observed = results.flatMap((result) =>
            result.status === "observed" ? [result] : [],
          )
          const selectors = [
            ...new Set(observed.flatMap((result) => Object.keys(result.spans))),
          ]
          return {
            name,
            observed: observed.length,
            unavailable: ordered.length - observed.length,
            elapsedMs: distribution(observed.map((result) => result.elapsedMs)),
            statements: distribution(
              observed.map((result) => result.statements),
            ),
            statementMs: distribution(
              observed.map((result) => result.statementMs),
            ),
            spans: Object.fromEntries(
              selectors.map((selector) => [
                selector,
                distribution(
                  observed.map((result) => result.spans[selector] ?? 0),
                ),
              ]),
            ),
          }
        })
        const workers: Record<string, number> = {}
        for (const sample of ordered)
          workers[sample.worker] = (workers[sample.worker] ?? 0) + 1
        return {
          series: input.series,
          boundary: "driver_command_to_scripted_model_arrival",
          clock: "same_host_wall_clock",
          spans: receiver.endpoint === null ? "off" : "on",
          reading:
            receiver.endpoint === null
              ? "without_trace_export"
              : "includes_trace_export_cost",
          samples: ordered.length,
          elapsedMs: distribution(ordered.map((sample) => sample.elapsedMs)),
          workers,
          stretches,
          receiver: receiver.status(),
          settled: provisional.size === 0,
          truncated: ordered.length > ROW_LIMIT,
          rows: ordered.slice(-ROW_LIMIT).map((sample) => ({
            correlationId: sample.correlationId,
            requestId: sample.requestId,
            taskId: sample.taskId,
            commandAt: new Date(sample.commandAt).toISOString(),
            elapsedMs: sample.elapsedMs,
            worker: sample.worker,
            stretches: resultsOf(sample),
          })),
        }
      }),
  }
}
