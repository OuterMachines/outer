/**
 * S103 — plugin provider protocol boundary decode benchmark.
 *
 * Measures Effect Schema decode overhead on the hottest provider-call path:
 * request decode before plugin dispatch plus response decode before returning
 * to the caller.
 *
 * Run with:
 *
 *   bun run --cwd packages/distro bench:protocol-boundary [iterations]
 */
import {
  EVIDENCE_SEARCH_RANK_REQUEST_SCHEMA_VERSION,
  EVIDENCE_SEARCH_RANK_RESPONSE_SCHEMA_VERSION,
} from "@outer/services/evidence-search"
import { EvidenceSearchProtocol } from "@outer/services/protocols"
import { Predicate } from "effect"
import { decodeProviderProtocolPayload } from "#outer/runtime/services/plugin-runtime/provider-protocol-boundary"

const DEFAULT_ITERATIONS = 200_000
const BATCH_SIZE = 1_000
const ROUND_TRIP_P95_BUDGET_MS = 0.1

const evidenceSearchProvider = {
  id: "bench-evidence-search",
  protocol: EvidenceSearchProtocol.ref,
}

const requestPayload = {
  schemaVersion: EVIDENCE_SEARCH_RANK_REQUEST_SCHEMA_VERSION,
  query: "harbour ledger",
  candidates: [
    {
      candidateId: "task:bench",
      sourceKind: "conversation",
      lastActivityAt: "2026-10-03T00:00:00.000Z",
      fields: [{ name: "goal", text: "Reconcile the harbour ledger" }],
    },
  ],
}

const responsePayload = {
  schemaVersion: EVIDENCE_SEARCH_RANK_RESPONSE_SCHEMA_VERSION,
  ranked: [
    {
      candidateId: "task:bench",
      score: 0.9,
      excerpts: ["Reconcile the harbour ledger"],
      highlights: [],
    },
  ],
}

let sink = 0

function consume(value: unknown) {
  if (Predicate.isObject(value)) {
    sink += Object.keys(value).length
  }
}

function iterationsFromArg() {
  const parsed = Number.parseInt(process.argv[2] ?? "", 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_ITERATIONS
}

function decodeRequest() {
  const decoded = decodeProviderProtocolPayload({
    provider: evidenceSearchProvider,
    operation: "rank",
    direction: "request",
    payload: requestPayload,
  })
  if (decoded.kind !== "decoded") {
    throw new Error(
      decoded.kind === "error"
        ? decoded.message
        : "Request decode was skipped unexpectedly.",
    )
  }
  consume(decoded.value)
}

function decodeResponse() {
  const decoded = decodeProviderProtocolPayload({
    provider: evidenceSearchProvider,
    operation: "rank",
    direction: "response",
    payload: responsePayload,
  })
  if (decoded.kind !== "decoded") {
    throw new Error(
      decoded.kind === "error"
        ? decoded.message
        : "Response decode was skipped unexpectedly.",
    )
  }
  consume(decoded.value)
}

function quantile(samples: ReadonlyArray<number>, q: number) {
  if (samples.length === 0) return Number.NaN
  const sorted = [...samples].sort((left, right) => left - right)
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(q * sorted.length) - 1),
  )
  return sorted[index] ?? Number.NaN
}

function stats(samples: ReadonlyArray<number>) {
  const total = samples.reduce((sum, value) => sum + value, 0)
  return {
    n: samples.length,
    p50: quantile(samples, 0.5),
    p95: quantile(samples, 0.95),
    avg: total / samples.length,
  }
}

function measure(input: {
  readonly label: string
  readonly iterations: number
  readonly run: () => void
}) {
  for (let index = 0; index < BATCH_SIZE; index += 1) {
    input.run()
  }
  const batches = Math.max(1, Math.ceil(input.iterations / BATCH_SIZE))
  const samples: number[] = []
  for (let batch = 0; batch < batches; batch += 1) {
    const startedAt = process.hrtime.bigint()
    for (let index = 0; index < BATCH_SIZE; index += 1) {
      input.run()
    }
    const finishedAt = process.hrtime.bigint()
    samples.push(Number(finishedAt - startedAt) / 1_000_000 / BATCH_SIZE)
  }
  return {
    label: input.label,
    ...stats(samples),
  }
}

function fixed(value: number) {
  return value.toFixed(4)
}

const iterations = iterationsFromArg()
const results = [
  measure({
    label: "request decode",
    iterations,
    run: decodeRequest,
  }),
  measure({
    label: "response decode",
    iterations,
    run: decodeResponse,
  }),
  measure({
    label: "request + response decode",
    iterations,
    run: () => {
      decodeRequest()
      decodeResponse()
    },
  }),
]

console.log("# Protocol Boundary Decode Overhead")
console.log("")
console.log(`iterations: ${iterations}`)
console.log(`batch size: ${BATCH_SIZE}`)
console.log(`round-trip p95 budget: ${ROUND_TRIP_P95_BUDGET_MS} ms`)
console.log("")
console.log("| path | p50 ms/call | p95 ms/call | avg ms/call | batches |")
console.log("|---|---:|---:|---:|---:|")
for (const result of results) {
  console.log(
    `| ${result.label} | ${fixed(result.p50)} | ${fixed(result.p95)} | ${fixed(
      result.avg,
    )} | ${result.n} |`,
  )
}

const roundTrip = results.find(
  (result) => result.label === "request + response decode",
)
if (!roundTrip) {
  throw new Error("Missing round-trip measurement.")
}
if (roundTrip.p95 > ROUND_TRIP_P95_BUDGET_MS) {
  throw new Error(
    `Protocol boundary decode p95 ${fixed(
      roundTrip.p95,
    )} ms exceeded budget ${ROUND_TRIP_P95_BUDGET_MS} ms.`,
  )
}
if (sink === 0) {
  throw new Error("Benchmark sink was not exercised.")
}
