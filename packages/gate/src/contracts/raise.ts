import { Option, Schema } from "effect"

const Reference = Schema.Trim.check(Schema.isMinLength(1))
const Timestamp = Reference.check(
  Schema.makeFilter((value) => {
    const timestamp = Date.parse(value)
    return Number.isFinite(timestamp) &&
      new Date(timestamp).toISOString() === value
      ? undefined
      : "A raise time is a canonical ISO timestamp."
  }),
)

export const RAISE_PAYLOAD_KEY = "raise" as const

export const RAISE_BUSY_CATCHER_MS = 5 * 60_000

export const RaiseKindSchema = Schema.Literals([
  "approval",
  "question",
  "problem",
]).annotate({
  identifier: "RaiseKind",
  description:
    "What was raised: an approval the person or their reviewer grants, a question, or a problem for whoever catches it.",
})
export type RaiseKind = Schema.Schema.Type<typeof RaiseKindSchema>

export const RaiseOriginSchema = Schema.Literals(["task", "system"])
export type RaiseOrigin = Schema.Schema.Type<typeof RaiseOriginSchema>

export const RaiserSchema = Schema.Struct({
  taskId: Reference,
  attemptId: Schema.NullOr(Reference),
  personId: Reference,
  spaceId: Reference,
}).annotate({
  identifier: "Raiser",
  description:
    "The Task that raised it, the Attempt it raised from, the person that Task runs as and its Space.",
})
export type Raiser = Schema.Schema.Type<typeof RaiserSchema>

export const RaisePayloadSchema = Schema.Struct({
  kind: RaiseKindSchema,
  origin: RaiseOriginSchema,
  raiser: RaiserSchema,
  raiseId: Schema.optional(Reference),
  failedAttemptId: Schema.optional(Reference),
}).annotate({
  identifier: "RaisePayload",
  description:
    "The raise a request carries: its kind, whether a Task or the system raised it, who raised it, the raise it belongs to, and for a failed run the Attempt that failed.",
})
export type RaisePayload = Schema.Schema.Type<typeof RaisePayloadSchema>

export function raiseOfPayload(payload: {
  readonly [RAISE_PAYLOAD_KEY]?: unknown
}) {
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(RaisePayloadSchema)(payload[RAISE_PAYLOAD_KEY]),
  )
}

export const RaiseStateSchema = Schema.Literals([
  "open",
  "with_person",
  "handled",
  "closed",
])
export type RaiseState = Schema.Schema.Type<typeof RaiseStateSchema>

export const RaiseClosedReasonSchema = Schema.Literals([
  "recovered",
  "expired",
  "canceled",
  "dismissed",
])
export type RaiseClosedReason = Schema.Schema.Type<
  typeof RaiseClosedReasonSchema
>

export const RaiseRouteOutcomeSchema = Schema.Literals([
  "handled",
  "passed_on",
  "silent",
  "crashed",
  "timed_out",
])
export type RaiseRouteOutcome = Schema.Schema.Type<
  typeof RaiseRouteOutcomeSchema
>

export const RaiseRouteStepSchema = Schema.Struct({
  catcherTaskId: Reference,
  toldAt: Timestamp,
  outcome: Schema.optional(RaiseRouteOutcomeSchema),
  reason: Schema.optional(Reference),
  decidedAt: Schema.optional(Timestamp),
})
export type RaiseRouteStep = Schema.Schema.Type<typeof RaiseRouteStepSchema>

export const RaiseRouteSchema = Schema.Array(RaiseRouteStepSchema)
export type RaiseRoute = Schema.Schema.Type<typeof RaiseRouteSchema>

export const RaiseRecordSchema = Schema.Struct({
  raiseId: Reference,
  kind: RaiseKindSchema,
  origin: RaiseOriginSchema,
  raiser: RaiserSchema,
  failedAttemptId: Schema.optional(Reference),
  addresseePersonId: Schema.NullOr(Reference),
  summary: Reference,
  detail: Schema.optional(Schema.String),
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  firstAt: Timestamp,
  lastAt: Timestamp,
  state: RaiseStateSchema,
  closedReason: Schema.optional(RaiseClosedReasonSchema),
  route: RaiseRouteSchema,
  requestTaskId: Schema.NullOr(Reference),
  expiresAt: Schema.NullOr(Timestamp),
}).annotate({
  identifier: "RaiseRecord",
  description:
    "One raise, for any kind: who raised it and as whom, who it is addressed to, what it says, how many times it was raised while open with the first and last time, where it stands, every catcher it reached and what each did, the card it became for a person, and when it expires.",
})
export type RaiseRecord = Schema.Schema.Type<typeof RaiseRecordSchema>

export const RaiseInputSchema = Schema.Struct({
  summary: Schema.optional(Reference).annotate({
    description: "To raise a new problem: one line saying what went wrong.",
  }),
  detail: Schema.optional(Schema.String).annotate({
    description:
      "With summary: what happened, what you tried and what whoever catches it needs to fix it.",
  }),
  raiseId: Schema.optional(Reference).annotate({
    description:
      "With handled or passOn: the raise you were given, by the id its turn names; the one you hold when omitted.",
  }),
  handled: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "You dealt with the raise you were given: nobody further is told.",
  }),
  note: Schema.optional(Reference).annotate({
    description: "With handled: what you did, kept with the raise.",
  }),
  passOn: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "You are not dealing with the raise you were given: it goes to whoever is next, and at the end to a person's conversation, which deals with it for them.",
  }),
  reason: Schema.optional(Reference).annotate({
    description: "With passOn: why, shown to whoever gets it next.",
  }),
  to: Schema.optional(Reference).annotate({
    description:
      "With passOn: the person in this Space whose conversation gets it when it reaches a person, by their context identity id; the person the raising Task runs as when omitted.",
  }),
}).annotate({
  identifier: "RaiseInput",
  description:
    "Raise a problem with summary and detail, without naming who handles it; or, given a raise, say you handled it with handled and note, or pass it on with passOn, reason and to.",
})
export type RaiseInput = Schema.Schema.Type<typeof RaiseInputSchema>

export const RAISED_ENTRY_KIND = "task.raised" as const
export const RAISE_COUNTED_ENTRY_KIND = "task.raise.counted" as const
export const RAISE_STEPPED_ENTRY_KIND = "task.raise.stepped" as const
export const RAISE_CLOSED_ENTRY_KIND = "task.raise.closed" as const

export const RaiseTextSchema = Schema.Struct({
  summary: Reference,
  detail: Schema.optional(Schema.String),
}).annotate({
  identifier: "RaiseText",
  description:
    "What a raised problem says, kept as the private content of its raise entry.",
})
export type RaiseText = Schema.Schema.Type<typeof RaiseTextSchema>

export const TaskRaisedSchema = Schema.Struct({
  raiseId: Reference,
  kind: Schema.Literal("problem"),
  origin: RaiseOriginSchema,
  raiserAttemptId: Schema.NullOr(Reference),
  personId: Reference,
  failedAttemptId: Schema.optional(Reference),
  at: Timestamp,
}).annotate({
  identifier: "TaskRaised",
  description:
    "A problem the Task raised, or the system raised for it: its id, whether a Task or the system raised it, the Attempt it raised from, the person the Task runs as and, for a failed run, the Attempt that failed. Its text is the entry's private content.",
})
export type TaskRaised = Schema.Schema.Type<typeof TaskRaisedSchema>

export const TaskRaiseCountedSchema = Schema.Struct({
  raiseId: Reference,
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)),
  at: Timestamp,
}).annotate({
  identifier: "TaskRaiseCounted",
  description:
    "The same problem raised again while open: how many times it has been raised now.",
})
export type TaskRaiseCounted = Schema.Schema.Type<typeof TaskRaiseCountedSchema>

export const TaskRaiseStepSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("told"),
    index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    catcherTaskId: Reference,
  }),
  Schema.Struct({
    kind: Schema.Literal("decided"),
    index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    outcome: RaiseRouteOutcomeSchema,
    reason: Schema.optional(Reference),
    to: Schema.optional(Reference),
  }),
  Schema.Struct({ kind: Schema.Literal("with_person") }),
  Schema.Struct({
    kind: Schema.Literal("carded"),
    recipient: Reference,
    requestTaskId: Schema.NullOr(Reference),
  }),
  Schema.Struct({ kind: Schema.Literal("card_closed") }),
])
export type TaskRaiseStep = Schema.Schema.Type<typeof TaskRaiseStepSchema>

export const TaskRaiseSteppedSchema = Schema.Struct({
  raiseId: Reference,
  step: TaskRaiseStepSchema,
  at: Timestamp,
}).annotate({
  identifier: "TaskRaiseStepped",
  description:
    "One step of a raised problem's route: a catcher it was given, what that catcher did with any reason and chosen person, its reaching a person, the card it became, and that card closing.",
})
export type TaskRaiseStepped = Schema.Schema.Type<typeof TaskRaiseSteppedSchema>

export const TaskRaiseClosedSchema = Schema.Struct({
  raiseId: Reference,
  reason: RaiseClosedReasonSchema,
  at: Timestamp,
}).annotate({
  identifier: "TaskRaiseClosed",
  description:
    "A raised problem closed: the raiser's next run succeeded, its card was dismissed or expired, or it was canceled.",
})
export type TaskRaiseClosed = Schema.Schema.Type<typeof TaskRaiseClosedSchema>
