import { canonicalJson } from "@outer/utils/canonical-json"
import { Schema } from "effect"

const Text = Schema.Trim.check(Schema.isMinLength(1))
const Timestamp = Text.check(
  Schema.makeFilter((value) => {
    const timestamp = Date.parse(value)
    return Number.isFinite(timestamp) &&
      new Date(timestamp).toISOString() === value
      ? undefined
      : "A trigger time is a canonical UTC ISO timestamp."
  }),
)

export const TaskTriggerKeySchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]*$/u),
  Schema.isMaxLength(128),
).annotate({
  description:
    "The trigger's name on its Task: lowercase letters, digits, dots, dashes and underscores.",
})

export const TaskTriggerTimeZoneSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.makeFilter((value) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: value })
      return undefined
    } catch {
      return "Expected an IANA timezone."
    }
  }),
).annotate({ description: "An IANA timezone such as America/Los_Angeles." })

export const TaskTriggerScheduleSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("once"),
    at: Timestamp,
  }),
  Schema.Struct({
    kind: Schema.Literal("interval"),
    anchorAt: Timestamp,
    everyMs: Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1_000),
      Schema.isLessThanOrEqualTo(366 * 24 * 60 * 60 * 1_000),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("cron"),
    expression: Text.check(Schema.isMaxLength(256)),
  }),
])
export type TaskTriggerSchedule = Schema.Schema.Type<
  typeof TaskTriggerScheduleSchema
>

const PrefilterValueSchema = Schema.Union([
  Schema.String,
  Schema.Array(Schema.String).check(Schema.isMinLength(1)),
])

export const TASK_WEBHOOK_SOURCE = {
  bundle: "outer",
  event: "webhook.received",
} as const

const WebhookHeaderSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,127}$/u),
  Schema.makeFilter((name) =>
    ["authorization", "cookie", "set-cookie", "proxy-authorization"].includes(
      name,
    )
      ? "Credential headers cannot be extracted into webhook events."
      : undefined,
  ),
)

export const TaskWebhookValueSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("header"), name: WebhookHeaderSchema }),
  Schema.Struct({
    kind: Schema.Literal("body"),
    path: Text.check(Schema.isMaxLength(512)),
  }),
])

export const TaskWebhookAuthenticationSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("bearer") }),
  Schema.Struct({
    kind: Schema.Literal("hmac_sha256"),
    header: WebhookHeaderSchema,
    prefix: Schema.String.check(
      Schema.isMaxLength(64),
      Schema.isPattern(/^[\x20-\x7e]*$/u),
    ),
    encoding: Schema.Literals(["hex", "base64"]),
  }),
])

const WEBHOOK_COMPUTER_DESCRIPTION =
  "The computerId of one of the person's computers from .outer/account/computers.json that receives the events. The standing Task must be seated on this receiving computer."
const WEBHOOK_ROUTE_DESCRIPTION =
  "The address the sender reaches the receiving computer at, as an origin with no path: public (an exe.dev host, a configured public base URL or a tunnel, always https), tailnet (the computer's tailnet name) or local_network (its address on the local network). There is no other route: when the computer is down, nothing receives the event."

const TaskWebhookRouteKindSchema = Schema.Literals([
  "public",
  "tailnet",
  "local_network",
])

function webhookRouteRefusal(route: {
  readonly kind: typeof TaskWebhookRouteKindSchema.Type
  readonly url: string
}) {
  const parsed = URL.canParse(route.url) ? new URL(route.url) : null
  if (parsed === null || parsed.origin !== route.url)
    return "A webhook route is an http or https origin with no path, such as https://name.example.com."
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    return "A webhook route is an http or https origin."
  if (route.kind === "public" && parsed.protocol !== "https:")
    return "A public webhook route uses https."
  return undefined
}

const TaskWebhookRouteSchema = Schema.Struct({
  kind: TaskWebhookRouteKindSchema,
  url: Text,
})
  .check(Schema.makeFilter(webhookRouteRefusal))
  .annotate({ description: WEBHOOK_ROUTE_DESCRIPTION })
const WEBHOOK_EVENT_ID_DESCRIPTION =
  "A stable sender delivery ID for deduplication. When configured it is required on every event; when omitted each request is a new event."
const WEBHOOK_SUBSCRIPTION_DESCRIPTION =
  "A generic JSON webhook owned by this standing Task, for outer/webhook.received. Authentication is bearer or HMAC-SHA256 of the exact request body. Credentials are generated in custody. Configure the sender separately through its API. No plugin or webhooks.json is needed. Filter body fields with body.path and explicitly exposed headers with headers.name."

export const TaskWebhookSubscriptionSchema = Schema.Struct({
  computer: Text.annotate({ description: WEBHOOK_COMPUTER_DESCRIPTION }),
  route: TaskWebhookRouteSchema,
  enabled: Schema.optional(Schema.Boolean),
  authentication: TaskWebhookAuthenticationSchema,
  eventId: Schema.optional(TaskWebhookValueSchema).annotate({
    description: WEBHOOK_EVENT_ID_DESCRIPTION,
  }),
  subject: Schema.optional(TaskWebhookValueSchema),
  headers: Schema.optional(
    Schema.Array(WebhookHeaderSchema).check(Schema.isMaxLength(32)),
  ),
})
  .check(
    Schema.makeFilter((webhook) => {
      if (webhook.authentication.kind !== "hmac_sha256") return undefined
      const signature = webhook.authentication.header
      return (webhook.headers ?? []).includes(signature) ||
        [webhook.eventId, webhook.subject].some(
          (field) => field?.kind === "header" && field.name === signature,
        )
        ? "The signature header cannot be extracted into webhook events."
        : undefined
    }),
  )
  .annotate({ description: WEBHOOK_SUBSCRIPTION_DESCRIPTION })

const DeclarableTaskWebhookValueSchema = Schema.Struct({
  kind: Schema.Literals(["header", "body"]),
  name: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
})

export const DeclarableTaskWebhookSchema = Schema.Struct({
  computer: Schema.String.annotate({
    description: WEBHOOK_COMPUTER_DESCRIPTION,
  }),
  route: Schema.Struct({
    kind: TaskWebhookRouteKindSchema,
    url: Schema.String,
  }).annotate({ description: WEBHOOK_ROUTE_DESCRIPTION }),
  enabled: Schema.optional(Schema.Boolean),
  authentication: Schema.Struct({
    kind: Schema.Literals(["bearer", "hmac_sha256"]),
    header: Schema.optional(Schema.String),
    prefix: Schema.optional(Schema.String),
    encoding: Schema.optional(Schema.Literals(["hex", "base64"])),
  }),
  eventId: Schema.optional(DeclarableTaskWebhookValueSchema).annotate({
    description: WEBHOOK_EVENT_ID_DESCRIPTION,
  }),
  subject: Schema.optional(DeclarableTaskWebhookValueSchema),
  headers: Schema.optional(Schema.Array(Schema.String)),
})
  .annotate({ description: WEBHOOK_SUBSCRIPTION_DESCRIPTION })
  .pipe(Schema.decodeTo(TaskWebhookSubscriptionSchema))

export const TaskWebhookStatusSchema = Schema.Struct({
  status: Schema.Literals([
    "pending",
    "available",
    "ready",
    "failed",
    "disabled",
  ]),
  message: Schema.optional(Text),
  lastReceivedAt: Schema.optional(Text),
})

export const TASK_MCP_EVENT_SOURCE = {
  bundle: "outer",
  event: "mcp.event",
} as const

export const TaskMcpEventSubscriptionSchema = Schema.Struct({
  server: Text.annotate({
    description: "The id of one of the Space's remote MCP servers.",
  }),
  event: Text.annotate({
    description: "The event's name, as the server's events/list names it.",
  }),
  arguments: Schema.Record(Schema.String, Schema.Json).annotate({
    description:
      "The subscription's arguments, valid against the event's inputSchema.",
  }),
  from: Schema.optional(Text).annotate({
    description:
      "The server's cursor the subscription started from, recorded by Outer at its first poll or stream; never set by hand.",
  }),
}).annotate({
  identifier: "TaskMcpEventSubscription",
  description:
    "An MCP event subscription for outer/mcp.event: an event a remote MCP server of the Space offers by poll or push, with its arguments.",
})
export type TaskMcpEventSubscription = Schema.Schema.Type<
  typeof TaskMcpEventSubscriptionSchema
>

export function sameMcpSubscription(
  left: Pick<TaskMcpEventSubscription, "server" | "event" | "arguments">,
  right: Pick<TaskMcpEventSubscription, "server" | "event" | "arguments">,
) {
  return (
    left.server === right.server &&
    left.event === right.event &&
    canonicalJson(left.arguments) === canonicalJson(right.arguments)
  )
}

export function taskTriggerSubscriptionJson(source: {
  readonly kind: string
  readonly mcp?: TaskMcpEventSubscription | undefined
}) {
  if (source.mcp === undefined) return canonicalJson(source)
  const { from: _from, ...mcp } = source.mcp
  return canonicalJson({ ...source, mcp })
}

export const TASK_WATCHED_STATES = [
  "done",
  "stopped",
  "settled",
  "canceled",
] as const
export type TaskWatchedState = (typeof TASK_WATCHED_STATES)[number]

const DEFAULT_TASK_WATCHED_STATES: ReadonlyArray<TaskWatchedState> = [
  "settled",
  "canceled",
]

export const TaskWatchedStatesSchema = Schema.Array(
  Schema.Literals(TASK_WATCHED_STATES),
)
  .check(
    Schema.isMinLength(1),
    Schema.makeFilter((states) =>
      new Set(states).size === states.length
        ? undefined
        : "on names each state once.",
    ),
  )
  .annotate({
    identifier: "TaskWatchedStates",
    description:
      'The states that fire the trigger, any one of them: "done" when the Task finishes a turn with a result and stays open for follow-ups, each time it does; "stopped" when its run is stopped or crashes and does not start again on its own; "settled" when it is settled, succeeded or failed; "canceled" when it is canceled.',
  })

export function taskWatchedStates(source: {
  readonly on?: ReadonlyArray<TaskWatchedState> | undefined
}): ReadonlyArray<TaskWatchedState> {
  return source.on ?? DEFAULT_TASK_WATCHED_STATES
}

export function taskSettledEventState(
  outcome: TaskSettledEventOutcome,
): TaskWatchedState {
  switch (outcome) {
    case "succeeded":
    case "failed":
      return "settled"
    case "canceled":
      return "canceled"
    case "done":
      return "done"
    case "stopped":
      return "stopped"
  }
  return outcome satisfies never
}

const declarableTaskTriggerSources = [
  Schema.Struct({
    kind: Schema.Literal("schedule"),
    schedule: TaskTriggerScheduleSchema,
    timezone: TaskTriggerTimeZoneSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("task_settled"),
    taskId: Schema.optional(Text),
    on: Schema.optional(TaskWatchedStatesSchema),
  }).annotate({
    description:
      'A Task reaching one of the states in on: the named Task, or any of your Tasks in this Task\'s Space when taskId is omitted. on defaults to ["settled", "canceled"].',
  }),
  Schema.Struct({
    kind: Schema.Literal("folder_changed"),
    folderId: Text,
    pathPrefix: Schema.optional(Text),
  }).annotate({
    description:
      "Each head advance of a Folder this Task may read, optionally only when a changed path starts with pathPrefix.",
  }),
  Schema.Struct({
    kind: Schema.Literal("source"),
    bundle: Text,
    event: Text,
    webhook: Schema.optional(TaskWebhookSubscriptionSchema),
    mcp: Schema.optional(TaskMcpEventSubscriptionSchema),
    prefilter: Schema.optional(Schema.Record(Text, PrefilterValueSchema)),
  }).annotate({
    description:
      "A source event: a plugin, app or webhook event. prefilter keeps only events whose payload path equals the value, or one of the values. Each event starts one run; the Task's program decides whether a sender's next message goes to a run it started.",
  }),
] as const

export const DeclarableTaskTriggerSourceSchema = Schema.Union(
  declarableTaskTriggerSources,
).annotate({ identifier: "DeclarableTaskTriggerSource" })
export type DeclarableTaskTriggerSource = Schema.Schema.Type<
  typeof DeclarableTaskTriggerSourceSchema
>

export const TaskTriggerSourceSchema = Schema.Union([
  ...declarableTaskTriggerSources,
]).annotate({ identifier: "TaskTriggerSource" })
export type TaskTriggerSource = Schema.Schema.Type<
  typeof TaskTriggerSourceSchema
>

const TRIGGER_EXPIRES_AT_DESCRIPTION =
  "When the trigger stops listening, as a canonical UTC time. Required on each trigger of a Task that is not standing, other than a schedule: the wait then wakes its Task once at the earliest expiry, as expired. On a standing Task it removes the trigger when it passes."

export const TaskTriggerInputSchema = Schema.Struct({
  key: TaskTriggerKeySchema,
  source: TaskTriggerSourceSchema,
  instructions: Schema.optional(Text),
  expiresAt: Schema.optional(Timestamp).annotate({
    description: TRIGGER_EXPIRES_AT_DESCRIPTION,
  }),
}).annotate({ identifier: "TaskTriggerInput" })
export type TaskTriggerInput = Schema.Schema.Type<typeof TaskTriggerInputSchema>

const TRIGGER_INPUTS_DESCRIPTION =
  "The triggers this Task owns. On a standing Task each event starts a new Attempt with the event as its input. On any other Task the triggers together are a wait: the first to fire, or the earliest expiry, wakes the Task once and closes them all."

export function taskTriggersWaitIssue(input: {
  readonly standing?: boolean | undefined
  readonly triggers?:
    | ReadonlyArray<{
        readonly key: string
        readonly source: { readonly kind: string }
        readonly expiresAt?: string | undefined
      }>
    | undefined
}) {
  if (input.standing === true || input.triggers === undefined) return undefined
  const unbounded = input.triggers.find(
    (trigger) =>
      trigger.source.kind !== "schedule" && trigger.expiresAt === undefined,
  )
  return unbounded === undefined
    ? undefined
    : `Trigger ${unbounded.key} is a wait on a Task that is not standing, so it needs expiresAt: a wait always ends.`
}

export const TaskTriggerInputsSchema = Schema.Array(TaskTriggerInputSchema)
  .check(
    Schema.isMinLength(1),
    Schema.makeFilter((triggers) =>
      new Set(triggers.map((trigger) => trigger.key)).size === triggers.length
        ? undefined
        : "A Task names each trigger once.",
    ),
  )
  .annotate({
    identifier: "TaskTriggerInputs",
    description: TRIGGER_INPUTS_DESCRIPTION,
  })

export const DeclarableTaskTriggerInputSchema = Schema.Struct({
  key: TaskTriggerKeySchema,
  source: DeclarableTaskTriggerSourceSchema,
  instructions: Schema.optional(Text),
  expiresAt: Schema.optional(Timestamp).annotate({
    description: TRIGGER_EXPIRES_AT_DESCRIPTION,
  }),
}).annotate({ identifier: "DeclarableTaskTriggerInput" })

export const DeclarableTaskTriggerInputsSchema = Schema.Array(
  DeclarableTaskTriggerInputSchema,
)
  .check(
    Schema.isMinLength(1),
    Schema.makeFilter((triggers) =>
      new Set(triggers.map((trigger) => trigger.key)).size === triggers.length
        ? undefined
        : "A Task names each trigger once.",
    ),
  )
  .annotate({
    identifier: "DeclarableTaskTriggerInputs",
    description: `${TRIGGER_INPUTS_DESCRIPTION} A host's reports are not declarable: only the wait a Task raises for a host listens to them.`,
  })

export const USAGE_LIMIT_TRIGGER_KEY = "usage-limit"
export const USAGE_LIMIT_WAIT_ENDED_OPENING =
  "The plan's usage limit was reached, so this run waited for it to reset at"

export const TaskTriggerStatusSchema = Schema.Struct({
  state: Schema.Literals(["gap", "stopped", "backing_off", "needs_sign_in"]),
  message: Text,
  at: Timestamp,
}).annotate({
  identifier: "TaskTriggerStatus",
  description:
    "A problem with the trigger's subscription, as the computer holding its Task last saw it: gap when its server skipped events, stopped when the server refused it for good, backing_off while the server limits its rate, needs_sign_in when its account must sign in again.",
})
export type TaskTriggerStatus = Schema.Schema.Type<
  typeof TaskTriggerStatusSchema
>

export const TaskTriggerSchema = Schema.Struct({
  key: TaskTriggerKeySchema,
  source: TaskTriggerSourceSchema,
  instructions: Schema.optional(Text),
  expiresAt: Schema.optional(Timestamp).annotate({
    description: TRIGGER_EXPIRES_AT_DESCRIPTION,
  }),
  status: Schema.optional(TaskTriggerStatusSchema),
  label: Text,
  webhookStatus: Schema.optional(TaskWebhookStatusSchema),
  receiverReachable: Schema.optional(Schema.Boolean).annotate({
    description:
      "Whether the receiving computer is this computer or is connected through the Task owner's lead when the Task is read. webhookStatus gives the endpoint's last reported setup or delivery status when available.",
  }),
  nextAt: Schema.optional(Schema.NullOr(Timestamp)),
})
export type TaskTrigger = Schema.Schema.Type<typeof TaskTriggerSchema>

export const TaskTriggersSchema = Schema.Array(TaskTriggerSchema).check(
  Schema.isMinLength(1),
  Schema.makeFilter((triggers) =>
    new Set(triggers.map((trigger) => trigger.key)).size === triggers.length
      ? undefined
      : "A Task names each trigger once.",
  ),
  Schema.makeFilter((triggers) =>
    triggers.every(
      (trigger) =>
        (trigger.source.kind === "schedule") === (trigger.nextAt !== undefined),
    )
      ? undefined
      : "Only a schedule trigger carries its next time.",
  ),
)

const SETTLED_EVENT_OUTCOMES = ["succeeded", "failed", "canceled"] as const

const TaskSettledEventOutcomeSchema = Schema.Literals([
  ...SETTLED_EVENT_OUTCOMES,
  "done",
  "stopped",
])
type TaskSettledEventOutcome = Schema.Schema.Type<
  typeof TaskSettledEventOutcomeSchema
>

const ScheduleEventSchema = Schema.Struct({
  kind: Schema.Literal("schedule"),
  occurrenceAt: Timestamp,
  scheduleOccurrenceId: Text,
})

const FolderChangedEventSchema = Schema.Struct({
  kind: Schema.Literal("folder_changed"),
  folderId: Text,
  versionId: Text,
  paths: Schema.Array(Schema.String),
})

const SourceEventSchema = Schema.Struct({
  kind: Schema.Literal("source"),
  bundle: Text,
  event: Text,
  delivery: Schema.optional(Schema.Literals(["day", "until_accepted"])),
  arrivalId: Text,
  subject: Schema.optional(Text),
  occurredAt: Timestamp,
  actor: Schema.NullOr(Schema.Json),
  payload: Schema.Json,
})

const ExpiredEventSchema = Schema.Struct({
  kind: Schema.Literal("expired"),
  trigger: TaskTriggerKeySchema,
  expiresAt: Timestamp,
})

export const RelayedTaskTriggerEventSchema = Schema.Union([
  ScheduleEventSchema,
  Schema.Struct({
    kind: Schema.Literal("task_settled"),
    taskId: Text,
    outcome: Schema.Literals(SETTLED_EVENT_OUTCOMES),
    settlementRef: Text,
  }),
  FolderChangedEventSchema,
  SourceEventSchema,
  ExpiredEventSchema,
]).annotate({ identifier: "TaskTriggerEvent" })

export const TaskTriggerEventSchema = Schema.Union([
  ScheduleEventSchema,
  Schema.Struct({
    kind: Schema.Literal("task_settled"),
    taskId: Text,
    outcome: TaskSettledEventOutcomeSchema,
    settlementRef: Text,
  }),
  FolderChangedEventSchema,
  SourceEventSchema,
  ExpiredEventSchema,
]).annotate({ identifier: "HeardTaskTriggerEvent" })
export type TaskTriggerEvent = Schema.Schema.Type<typeof TaskTriggerEventSchema>

export const TaskTriggeredOutcomeSchema = Schema.Literals(["fired", "dropped"])
export type TaskTriggeredOutcome = Schema.Schema.Type<
  typeof TaskTriggeredOutcomeSchema
>

export const TaskTriggeredSchema = Schema.Struct({
  trigger: TaskTriggerKeySchema,
  outcome: TaskTriggeredOutcomeSchema,
  eventKey: Text,
  nextAt: Schema.optional(Schema.NullOr(Timestamp)),
  dueAt: Schema.optional(Timestamp),
  closed: Schema.optional(
    Schema.Struct({
      label: Text,
      instructions: Schema.optional(Text),
    }),
  ).annotate({
    description:
      "Set when this event closed its trigger, as a wait's first event or a trigger that ends when it fires: the trigger's label and instructions, which the run it starts reads once the trigger is gone.",
  }),
})
export type TaskTriggered = Schema.Schema.Type<typeof TaskTriggeredSchema>

export function taskTriggerEventKey(event: TaskTriggerEvent) {
  switch (event.kind) {
    case "schedule":
      return event.scheduleOccurrenceId
    case "task_settled":
      return event.outcome === "done" || event.outcome === "stopped"
        ? `task-${event.outcome}:${event.settlementRef}`
        : `task-settled:${event.settlementRef}`
    case "folder_changed":
      return `folder-changed:${event.folderId}:${event.versionId}`
    case "source":
      return `source:${event.arrivalId}`
    case "expired":
      return `expired:${event.trigger}:${event.expiresAt}`
  }
  return event satisfies never
}

export function taskTriggerSourceRef(source: TaskTriggerSource) {
  switch (source.kind) {
    case "schedule":
      return "schedule"
    case "task_settled":
      return source.taskId ?? "*"
    case "folder_changed":
      return source.folderId
    case "source":
      return `${source.bundle}:${source.event}`
  }
  return source satisfies never
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const

function clock(hour: number, minute: number) {
  const suffix = hour < 12 ? "AM" : "PM"
  const twelve = hour % 12 === 0 ? 12 : hour % 12
  return `${twelve}:${String(minute).padStart(2, "0")} ${suffix}`
}

function ordinal(day: number) {
  const tens = day % 100
  if (tens >= 11 && tens <= 13) return `${day}th`
  switch (day % 10) {
    case 1:
      return `${day}st`
    case 2:
      return `${day}nd`
    case 3:
      return `${day}rd`
    default:
      return `${day}th`
  }
}

function plural(count: number, unit: string) {
  return count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`
}

function everyLabel(everyMs: number) {
  const units = [
    [7 * 86_400_000, "week"],
    [86_400_000, "day"],
    [3_600_000, "hour"],
    [60_000, "minute"],
    [1_000, "second"],
  ] as const
  for (const [size, unit] of units)
    if (everyMs % size === 0) return plural(everyMs / size, unit)
  return `Every ${everyMs} milliseconds`
}

function integer(text: string, low: number, high: number) {
  if (!/^\d+$/u.test(text)) return null
  const value = Number(text)
  return value >= low && value <= high ? value : null
}

function dayName(text: string) {
  const day = integer(text, 0, 7)
  return day === null ? null : WEEKDAYS[day % 7]!
}

function weekdaysLabel(field: string) {
  if (field === "1-5") return "weekday"
  const days = field.split(",").map(dayName)
  if (days.some((day) => day === null)) return null
  if (days.length === 1) return days[0]
  return `${days.slice(0, -1).join(", ")} and ${days.at(-1)}`
}

function cronLabel(expression: string) {
  const fields = expression.trim().split(/\s+/u)
  if (fields.length !== 5) return null
  const [minuteField, hourField, dayField, monthField, weekdayField] = fields
  if (monthField !== "*") return null
  const minute = integer(minuteField!, 0, 59)
  const hour = integer(hourField!, 0, 23)
  const minuteStep = /^\*\/(\d+)$/u.exec(minuteField!)
  const hourStep = /^\*\/(\d+)$/u.exec(hourField!)
  if (
    dayField === "*" &&
    weekdayField === "*" &&
    minuteStep !== null &&
    hourField === "*"
  )
    return 60 % Number(minuteStep[1]) !== 0
      ? null
      : plural(Number(minuteStep[1]), "minute")
  if (minute === null) return null
  if (dayField === "*" && weekdayField === "*") {
    if (hourField === "*")
      return minute === 0
        ? "Every hour"
        : `Every hour at ${String(minute).padStart(2, "0")} minutes past`
    if (hourStep !== null)
      return 24 % Number(hourStep[1]) !== 0
        ? null
        : minute === 0
          ? plural(Number(hourStep[1]), "hour")
          : `${plural(Number(hourStep[1]), "hour")} at ${String(minute).padStart(2, "0")} minutes past`
    return hour === null ? null : `Every day at ${clock(hour, minute)}`
  }
  if (hour === null) return null
  if (dayField === "*") {
    const days = weekdaysLabel(weekdayField!)
    return days === null ? null : `Every ${days} at ${clock(hour, minute)}`
  }
  const day = integer(dayField!, 1, 31)
  return day !== null && weekdayField === "*"
    ? `Every month on the ${ordinal(day)} at ${clock(hour, minute)}`
    : null
}

function onceLabel(at: string, timezone: string) {
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(at))
  return `Once on ${formatted}`
}

export function taskScheduleLabel(input: {
  readonly schedule: TaskTriggerSchedule
  readonly timezone: string
}) {
  switch (input.schedule.kind) {
    case "once":
      return onceLabel(input.schedule.at, input.timezone)
    case "interval":
      return everyLabel(input.schedule.everyMs)
    case "cron":
      return (
        cronLabel(input.schedule.expression) ??
        `On the schedule ${input.schedule.expression}`
      )
  }
  return input.schedule satisfies never
}

const WATCHED_STATE_PHRASES = {
  done: "is done",
  stopped: "stops",
  settled: "settles",
  canceled: "is canceled",
} as const satisfies Record<TaskWatchedState, string>

function watchedStatesPhrase(source: {
  readonly on?: ReadonlyArray<TaskWatchedState> | undefined
}) {
  const on = source.on
  if (on === undefined) return WATCHED_STATE_PHRASES.settled
  const phrases = TASK_WATCHED_STATES.filter((state) => on.includes(state)).map(
    (state) => WATCHED_STATE_PHRASES[state],
  )
  const last = phrases.pop() ?? WATCHED_STATE_PHRASES.settled
  return phrases.length === 0 ? last : `${phrases.join(", ")} or ${last}`
}

export function taskTriggerLabel(source: TaskTriggerSource) {
  switch (source.kind) {
    case "schedule":
      return taskScheduleLabel(source)
    case "task_settled":
      return source.taskId === undefined
        ? `When any of your Tasks in this Space ${watchedStatesPhrase(source)}`
        : `When Task ${source.taskId} ${watchedStatesPhrase(source)}`
    case "folder_changed":
      return source.pathPrefix === undefined
        ? `When Folder ${source.folderId} changes`
        : `When Folder ${source.folderId} changes under ${source.pathPrefix}`
    case "source":
      return source.mcp === undefined
        ? `On ${source.bundle} ${source.event}`
        : `${source.mcp.event} from ${source.mcp.server}`
  }
  return source satisfies never
}

export const TaskWebhookConfigureInputSchema = Schema.Struct({
  requestId: Text.check(Schema.isMaxLength(128)),
  webhook: TaskWebhookSubscriptionSchema,
  prefilter: Schema.optional(Schema.Record(Text, PrefilterValueSchema)),
  instructions: Schema.optional(Text),
}).annotate({
  identifier: "TaskWebhookConfigureInput",
  description:
    "Configure a generic webhook trigger on a standing Task. For Tasks declared in space.json, edit that declaration instead.",
})

export const TaskWebhookRotateInputSchema = Schema.Struct({
  requestId: Text.check(Schema.isMaxLength(128)),
  expectedRotationId: Text,
}).annotate({
  identifier: "TaskWebhookRotateInput",
  description:
    "Rotate webhook credentials, invalidating the previous credentials immediately. Read the current rotationId first. Retrying the same request is safe.",
})

export const TaskWebhookTestInputSchema = Schema.Struct({
  body: Schema.String.check(Schema.isMaxLength(1_048_576)),
  headers: Schema.Record(Schema.String, Schema.String),
}).annotate({
  identifier: "TaskWebhookTestInput",
  description:
    "Validate a sample raw JSON request and its authentication without persisting an arrival, running the Task or marking external delivery verified.",
})

export const TaskWebhookDetailsSchema = Schema.Struct({
  taskId: Text,
  triggerKey: TaskTriggerKeySchema,
  webhook: TaskWebhookSubscriptionSchema,
  url: Schema.NullOr(Text),
  rotationId: Text,
  status: TaskWebhookStatusSchema,
}).annotate({ identifier: "TaskWebhookDetails" })

export const TaskWebhookConnectionSchema = Schema.Struct({
  ...TaskWebhookDetailsSchema.fields,
  credential: Schema.Struct({
    kind: Schema.Literals(["bearer", "hmac_sha256"]),
    secret: Text,
  }),
}).annotate({
  identifier: "TaskWebhookConnection",
  description:
    "Sensitive sender setup details. Keep credentials out of Task instructions, declarations and ordinary status output.",
})

export const TaskWebhookTestResultSchema = Schema.Struct({
  authenticated: Schema.Boolean,
  valid: Schema.Boolean,
  matches: Schema.Boolean,
  message: Schema.optional(Text),
}).annotate({ identifier: "TaskWebhookTestResult" })

export const TaskWebhookConnectionInputSchema = Schema.Struct({
  requestId: Text.check(Schema.isMaxLength(128)),
}).annotate({
  identifier: "TaskWebhookConnectionInput",
  description:
    "Reveal the sender credential under explicit credential API authority and record a receipt without its value.",
})
