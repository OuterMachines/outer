import { Effect, Option, Schema } from "effect"
import { journalSpaceScope, type JournalEntry } from "#outer/journal/entry"
import type { JournalHistoryItem, JournalReaderApi } from "#outer/journal/read"
import {
  stoppedAttemptOf,
  TaskAttemptedSchema,
  TaskSettledSchema,
  taskAttemptedKind,
  taskRevisedKind,
  taskSettledKind,
} from "#outer/task/persistence/task-stream"
import {
  SHARE_DISCLOSURE_NARRATIVE_KINDS,
  type ShareDisclosureNarrativeItem,
  type ShareDisclosureVerification,
} from "@outer/gate/contracts/share-disclosure-projection"

const narrativeCopy = {
  attempt_started: "An invocation started.",
  attempt_completed: "An invocation completed.",
  task_output_recorded: "An Output was recorded.",
  artifact_produced: "A named Artifact was produced.",
  wait_registered: "The root Task began waiting.",
  cancellation_requested: "An invocation was stopped.",
  settlement_recorded: "Settlement was recorded.",
} as const satisfies Record<
  (typeof SHARE_DISCLOSURE_NARRATIVE_KINDS)[number],
  string
>

function narrativeOf(entry: JournalEntry): ShareDisclosureNarrativeItem | null {
  const item = (
    kind: (typeof SHARE_DISCLOSURE_NARRATIVE_KINDS)[number],
    verification: ShareDisclosureVerification,
  ): ShareDisclosureNarrativeItem => ({
    occurredAt: entry.authoredAt,
    kind,
    text: narrativeCopy[kind],
    verification,
  })
  if (entry.kind === taskAttemptedKind.kind) {
    const attempt = Schema.decodeUnknownOption(TaskAttemptedSchema)(entry.value)
    if (Option.isNone(attempt)) return null
    switch (attempt.value.ended) {
      case null:
        return item("attempt_started", "unverified")
      case "waiting":
        return item("wait_registered", "unverified")
      case "stopped":
        return item("cancellation_requested", "unverified")
      case "failed":
        return item("attempt_completed", "failed")
      default:
        return item("attempt_completed", "unverified")
    }
  }
  if (entry.kind === taskSettledKind.kind) {
    const settled = Schema.decodeUnknownOption(TaskSettledSchema)(entry.value)
    if (Option.isNone(settled)) return null
    return item(
      "settlement_recorded",
      settled.value.outcome === "failed" ? "failed" : "unverified",
    )
  }
  if (entry.kind === taskRevisedKind.kind)
    return item("task_output_recorded", "unverified")
  return null
}

function sharedObserverNarrative(
  history: ReadonlyArray<JournalHistoryItem>,
): ReadonlyArray<ShareDisclosureNarrativeItem> {
  const items: ShareDisclosureNarrativeItem[] = []
  const stoppedAttempts = new Set<string>()
  for (const entry of history) {
    if (entry.status !== "read") continue
    const stoppedAttempt = stoppedAttemptOf(entry.entry)
    if (stoppedAttempt !== null) {
      if (stoppedAttempts.has(stoppedAttempt)) continue
      stoppedAttempts.add(stoppedAttempt)
    }
    const item = narrativeOf(entry.entry)
    if (item) items.push(item)
  }
  items.sort(
    (left, right) =>
      left.occurredAt.localeCompare(right.occurredAt) ||
      left.kind.localeCompare(right.kind) ||
      left.text.localeCompare(right.text),
  )
  return items
}

export function readSharedObserverNarrative(input: {
  readonly reader: JournalReaderApi
  readonly tasks: ReadonlyArray<{
    readonly taskId: string
    readonly spaceId: string
  }>
}) {
  return Effect.forEach(
    input.tasks,
    (task) =>
      input.reader.history({
        reader: { kind: "task", taskId: task.taskId },
        scope: journalSpaceScope(task.spaceId),
        group: "conversation",
        subject: task.taskId,
      }),
    { concurrency: 1 },
  ).pipe(Effect.map((histories) => sharedObserverNarrative(histories.flat())))
}
