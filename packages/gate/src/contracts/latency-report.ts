import { Schema } from "effect"
import { TaskAttemptWaitingSchema } from "@outer/gate/contracts/task"

export const LATENCY_REPORT_SCHEMA_VERSION = "latency-report.v1"

export const LatencyDaysSchema = Schema.String.check(
  Schema.isPattern(/^(?:[1-9]|[12]\d|30)$/u),
).annotate({
  description: "How many days back to read: a whole number from 1 to 30.",
})

export const LatencyPathSchema = Schema.Literals([
  "fresh_first_after_start",
  "fresh",
  "later_first_after_start",
  "later_session_kept",
  "later_place_session_closed",
  "later_past_harness_warm",
]).annotate({
  description:
    "The path the Attempt's start took, as far as the store tells it. fresh: the Task's first Attempt. *_first_after_start: the first Attempt this computer started in the Task's Space since the Gateway start it ran under, read from the store's history of this computer's Gateway starts. later_session_kept: the Task's previous Attempt ended less than the place session's idle time (5 minutes; 10 for a place hosted for another computer) before, so its place session was still open. later_place_session_closed: from that idle time to the harness session's warm time (30 minutes), so the place session had closed and the harness session was kept unless something else ended it. later_past_harness_warm: longer than the warm time. The bands are approximate: the idle close is swept every 15 seconds, and a harness session can end sooner for room or a restart, which the store does not record.",
})

export const LatencyStartedBySchema = Schema.Literals([
  "message",
  "created",
  "schedule",
  "event",
  "result",
]).annotate({
  description:
    "What started the Attempt: schedule (a schedule came due), event (another trigger), message (a turn sent to the Task, by a person or another Task), result (a child's result or an answer), created (a fresh Task's first Attempt with nothing else to take).",
})

const LatencyHarnessSessionSchema = Schema.NullOr(
  Schema.Literals([
    "kept",
    "opened_ahead",
    "resumed",
    "rebuilt",
    "spare",
    "started",
  ]),
).annotate({
  description:
    "How the Attempt's harness session was found, as the scheduler recorded it: kept (the session a previous turn ran in), opened_ahead (opened before the Attempt, ahead of its turn), resumed (taken up again after a restart), spare (a new session in a place that took a spare harness), rebuilt (a new session given the Task's conversation from Outer's record), started (a new session with nothing to rebuild). null when the Attempt ran no harness turn.",
})

const LatencyPlaceSessionOpenedSchema = Schema.NullOr(Schema.Boolean).annotate({
  description:
    "true when the Task's place session was not open when the Attempt was placed, so it had to open for it; null when the Attempt ran no harness turn.",
})

const LatencyDuringSchema = Schema.Literals([
  "quiet",
  "scheduled_starts",
]).annotate({
  description:
    "scheduled_starts when another Attempt in this answer that a schedule started began from 1 second before to 3 seconds after this one.",
})

const Count = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

const spreadFields = {
  count: Count,
  medianMs: Count,
  p90Ms: Count,
  worstMs: Count,
}

const LatencyGroupSchema = Schema.Struct({
  harness: Schema.String,
  startedBy: LatencyStartedBySchema,
  path: LatencyPathSchema,
  harnessSession: LatencyHarnessSessionSchema,
  placeSessionOpened: LatencyPlaceSessionOpenedSchema,
  during: LatencyDuringSchema,
  ...spreadFields,
})
export type LatencyGroup = typeof LatencyGroupSchema.Type

const LatencyWaitSchema = Schema.Struct({
  harness: Schema.String,
  startedBy: LatencyStartedBySchema,
  reason: TaskAttemptWaitingSchema.fields.reason,
  ...spreadFields,
}).annotate({
  description:
    "How long Attempts in this answer waited before they could start, by the waiting reason their Task last showed: from the time they are measured from until the place that took them began to be made ready. groups holds the same Attempts without this time.",
})
export type LatencyWait = typeof LatencyWaitSchema.Type

export const LatencyReportSchema = Schema.Struct({
  schemaVersion: Schema.Literal(LATENCY_REPORT_SCHEMA_VERSION),
  days: Count,
  from: Schema.String,
  until: Schema.String,
  computerId: Schema.String,
  gatewayStartedAt: Schema.String,
  starts: Count.annotate({
    description:
      "How many times this computer's Gateway started in the window, by the store's start history.",
  }),
  attempts: Count,
  leftOut: Schema.Struct({
    previousAttemptUnended: Count.annotate({
      description:
        "Later Attempts whose previous Attempt is not in the store or has no end, so their path is unknown.",
    }),
    modelCallBeforeStart: Count.annotate({
      description:
        "Attempts whose first model call opened before the time they are measured from, which the clocks do not allow; they are not timed.",
    }),
  }),
  groups: Schema.Array(LatencyGroupSchema),
  waits: Schema.Array(LatencyWaitSchema),
}).annotate({
  description:
    "The time from each Attempt's start to its first model call, without the time its Task showed it waiting to start (for a sign-in, a computer, room, its Space, a place's owner or a place's setup), which waits counts apart, for the Attempts this computer ran in the window whose model calls were made on the asking person's model connection: in a shared Space that includes Attempts other members' messages started. A fresh Task is measured from its creation when it started within 30 seconds of it, and a scheduled run from the time it was due, so the time it waited to start counts. Not counted: time a message waited behind a running Attempt, time a request spent in the Gateway before the Task existed, and Attempts that never called the model. Timings and counts only.",
})
export type LatencyReport = typeof LatencyReportSchema.Type
