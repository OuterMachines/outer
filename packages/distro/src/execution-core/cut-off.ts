import type { CutOffCall, CutOffCallKind } from "#outer/execution-core/ports"

const SAID = {
  ran: "it ran, and its result is recorded",
  interrupted:
    "it was interrupted and may have run; check whether it took effect before doing it again",
  "not-started": "it was requested but never started",
} satisfies Record<CutOffCallKind, string>

export type CutOffBecause = "stopped" | "held"

export function cutOffTurn(
  calls: ReadonlyArray<CutOffCall>,
  because: CutOffBecause = "stopped",
) {
  const when = because === "held" ? "it was held" : "it was cut off"
  return [
    because === "held"
      ? "This run was held because the disk that holds Outer's data was full, and it now continues where it left off. What ran while the disk was full may not be on record, so check whether work already took effect before doing it again."
      : "This run was cut off when the computer running it stopped, and it now continues where it left off.",
    calls.length === 0
      ? `No tool call was in flight when ${when}.`
      : `The tool calls in flight when ${when}:`,
    ...calls.map(
      (call) =>
        `- ${call.name} (${call.toolCallId}): ${call.said ?? SAID[call.kind]}.`,
    ),
  ].join("\n")
}
