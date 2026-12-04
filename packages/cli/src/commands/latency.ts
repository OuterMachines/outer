import { LatencyReportSchema } from "@outer/gate/contracts/latency-report"
import { Effect } from "effect"
import { writeJson, writeOut } from "#cli/output"
import { decodeData, loadSession, type SessionOptions } from "#cli/session"

const COLUMNS = [
  "harness",
  "startedBy",
  "path",
  "harnessSession",
  "placeSessionOpened",
  "during",
  "count",
  "medianMs",
  "p90Ms",
  "worstMs",
] as const

const WAIT_COLUMNS = [
  "harness",
  "startedBy",
  "reason",
  "count",
  "medianMs",
  "p90Ms",
  "worstMs",
] as const

const writeTable = (
  rows: ReadonlyArray<ReadonlyArray<string>>,
  columns: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const table = [columns, ...rows]
    const widths = columns.map((_, index) =>
      Math.max(...table.map((row) => (row[index] ?? "").length)),
    )
    for (const row of table)
      yield* writeOut(
        row.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join("  "),
      )
  })

export function latency(common: {
  readonly session: SessionOptions
  readonly json: boolean
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly days: number
}) {
  return Effect.gen(function* () {
    const active = yield* loadSession({
      options: common.session,
      environment: common.environment,
    })
    const report = yield* decodeData(
      LatencyReportSchema,
      yield* active.call("users.me.latency.get", {
        query: { days: String(common.days) },
      }),
    )
    if (common.json) {
      yield* writeJson(report)
      return
    }
    yield* writeOut(
      `From each Attempt's start (a fresh Task's from its creation) to its first model call, for the Attempts this computer ran on your model connection from ${report.from} to ${report.until}: ${report.attempts} timed, ${report.leftOut.previousAttemptUnended + report.leftOut.modelCallBeforeStart} left out. This Gateway started ${report.gatewayStartedAt}, one of ${report.starts} starts in that time.`,
    )
    if (report.groups.length === 0) return
    yield* writeTable(
      report.groups.map((group) =>
        COLUMNS.map((column) => String(group[column] ?? "-")),
      ),
      COLUMNS,
    )
    if (report.waits.length === 0) return
    yield* writeOut(
      "Not in those times: how long some of these Attempts waited before they could start, by the waiting reason their Task last showed.",
    )
    yield* writeTable(
      report.waits.map((wait) =>
        WAIT_COLUMNS.map((column) => String(wait[column])),
      ),
      WAIT_COLUMNS,
    )
  })
}
