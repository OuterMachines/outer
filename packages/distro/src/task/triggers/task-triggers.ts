import { ConversationReader } from "#outer/conversation/conversation-reader"
import {
  noteChannelMessage,
  sinceChannelMessageSent,
} from "#outer/apps/channel-message-timing"
import { sha256Hex } from "#outer/crypto/hash"
import { outerTaskTriggerSources } from "#outer/database/task-schema"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { computerRemovedHere } from "#outer/computers/computer-journal"
import { PersonMembers } from "#outer/fleet/person-members"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { readJournalContent } from "#outer/journal/content"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { outerRecords, outerJournalContent } from "#outer/lead/records-schema"
import { queuedEventRefs } from "#outer/execution-core/rows"
import { JournalRefusal, journalSpaceScope } from "#outer/journal/entry"
import { JournalCommitError } from "#outer/journal/journal-service"
import { Journal } from "#outer/journal/journal"
import { taskSeatActsHere } from "#outer/journal/person-command"
import { readJournalEntries } from "#outer/journal/record-reads"
import { TaskCommandService } from "#outer/task/commands/service"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import {
  commitTaskEntry,
  taskTriggeredKind,
} from "#outer/task/persistence/task-stream"
import { TaskQueryService } from "#outer/task/queries/service"
import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import {
  TASK_SCHEMA_VERSION,
  type TaskRecord,
  type TaskView,
} from "@outer/gate/contracts/task"
import {
  closesOnFire,
  taskHoldsWait,
  triggersAfterFire,
  USAGE_LIMIT_TRIGGER,
} from "#outer/task/triggers/task-wait"
import {
  sameMcpSubscription,
  TaskTriggerEventSchema,
  TaskTriggeredSchema,
  TASK_MCP_EVENT_SOURCE,
  taskSettledEventState,
  taskTriggerEventKey,
  taskTriggerSubscriptionJson,
  taskWatchedStates,
  type TaskTrigger,
  type TaskTriggerEvent,
  type TaskTriggered,
  type TaskTriggeredOutcome,
} from "@outer/gate/contracts/task-trigger"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { RuntimeSchedulerProviderService } from "@outer/services/scheduler"
import { personRef } from "@outer/gate/contracts/context-identity"
import { canonicalJson } from "@outer/utils/canonical-json"
import { personAccessRevoked } from "#outer/users/repository"
import { UserSetupRepository } from "#outer/users/user-setup-repository"
import { forwardSourceEvent } from "#outer/task/triggers/source-event-forward"
import type { SchedulePacing } from "#outer/task/triggers/schedule-pacing"
import { and, eq, inArray, or, sql } from "drizzle-orm"
import { Cause, Clock, Data, Effect, Option, Predicate, Schema } from "effect"

export class TaskTriggerError extends Data.TaggedError("TaskTriggerError")<{
  readonly taskId: string
  readonly message: string
  readonly cause?: unknown
}> {}

class SourceEventHeardBefore extends Data.TaggedError(
  "SourceEventHeardBefore",
)<{
  readonly taskId: string
}> {}

const LIVE_ATTEMPT_STATUSES = new Set([
  "planned",
  "queued",
  "running",
  "waiting",
  "blocked",
])

const decodeEvent = Schema.decodeUnknownEffect(TaskTriggerEventSchema)
const decodeTriggered = Schema.decodeUnknownEffect(TaskTriggeredSchema)
const encodeJson = Schema.decodeUnknownEffect(FleetFactJsonValueSchema)

function scheduleOccurrenceId(input: {
  readonly taskId: string
  readonly trigger: string
  readonly occurrenceAt: string
}) {
  return sha256Hex([
    canonicalJson({
      domain: "outer.schedule.occurrence.v2",
      taskId: input.taskId,
      trigger: input.trigger,
      occurrenceAt: input.occurrenceAt,
    }),
  ]).pipe(Effect.map((digest) => `schedule-occurrence:sha256:${digest}`))
}

export function taskHasLiveAttempt(task: Pick<TaskView, "attempts">) {
  const latest = latestOwnAttempt(task)
  return latest !== undefined && LIVE_ATTEMPT_STATUSES.has(latest.status)
}

function triggerError(taskId: string, message: string) {
  return (cause: unknown) => new TaskTriggerError({ taskId, message, cause })
}

const decodeJsonRecord = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json),
)

function payloadAt(payload: Schema.Json, path: string) {
  return path.split(".").reduce(
    (current: Option.Option<Schema.Json>, segment) =>
      current.pipe(
        Option.flatMap(decodeJsonRecord),
        Option.flatMap((record) => Option.fromNullishOr(record[segment])),
      ),
    Option.some(payload),
  )
}

function pathUnder(path: string, prefix: string) {
  const directory = prefix.replace(/\/+$/u, "")
  return (
    directory === "" || path === directory || path.startsWith(`${directory}/`)
  )
}

function scalarText(value: unknown): Option.Option<string> {
  if (Predicate.isString(value)) return Option.some(value)
  if (Predicate.isNumber(value) || Predicate.isBoolean(value))
    return Option.some(String(value))
  return Option.none()
}

const decodeMcpPayload = Schema.decodeUnknownOption(
  Schema.Struct({
    server: Schema.String,
    event: Schema.String,
    arguments: Schema.Record(Schema.String, Schema.Json),
  }),
)

function mcpEventAccepted(
  source: Extract<TaskTrigger["source"], { readonly kind: "source" }>,
  payload: Schema.Json,
) {
  const isMcpSource =
    source.bundle === TASK_MCP_EVENT_SOURCE.bundle &&
    source.event === TASK_MCP_EVENT_SOURCE.event
  if (!isMcpSource) return source.mcp === undefined
  const subscription = source.mcp
  if (subscription === undefined) return false
  return Option.match(decodeMcpPayload(payload), {
    onNone: () => false,
    onSome: (heard) => sameMcpSubscription(subscription, heard),
  })
}

export function triggerAccepts(
  trigger: Pick<TaskTrigger, "source" | "key">,
  event: TaskTriggerEvent,
) {
  const source = trigger.source
  switch (event.kind) {
    case "expired":
      return event.trigger === trigger.key
    case "schedule":
      return source.kind === "schedule"
    case "task_settled":
      return (
        source.kind === "task_settled" &&
        (source.taskId === undefined || source.taskId === event.taskId) &&
        taskWatchedStates(source).includes(taskSettledEventState(event.outcome))
      )
    case "folder_changed":
      return (
        source.kind === "folder_changed" &&
        source.folderId === event.folderId &&
        (source.pathPrefix === undefined ||
          event.paths.length === 0 ||
          event.paths.some((path) => pathUnder(path, source.pathPrefix ?? "")))
      )
    case "source":
      return (
        source.kind === "source" &&
        source.bundle === event.bundle &&
        source.event === event.event &&
        mcpEventAccepted(source, event.payload) &&
        Object.entries(source.prefilter ?? {}).every(([path, expected]) =>
          Option.match(payloadAt(event.payload, path), {
            onNone: () => false,
            onSome: (actual) =>
              Option.match(scalarText(actual), {
                onNone: () => false,
                onSome: (text) =>
                  Predicate.isString(expected)
                    ? text === expected
                    : expected.includes(text),
              }),
          }),
        )
      )
  }
  return event satisfies never
}

type FiredTrigger = Pick<TaskTrigger, "key" | "label" | "instructions">

function triggerPrompt(input: {
  readonly trigger: FiredTrigger
  readonly event: TaskTriggerEvent
}) {
  if (
    input.trigger.key === USAGE_LIMIT_TRIGGER &&
    input.event.kind === "schedule"
  )
    return `The plan's usage limit was reached, so this Task waited for it to reset at ${input.event.occurrenceAt}. It has reset, so carry on from where you stopped.`
  return [
    input.event.kind === "expired"
      ? `Your wait "${input.trigger.key}" expired at ${input.event.expiresAt} before it fired (${input.trigger.label}).`
      : `Your trigger "${input.trigger.key}" fired (${input.trigger.label}).`,
    ...(input.trigger.instructions === undefined
      ? []
      : [input.trigger.instructions]),
    "Handle this event:",
    canonicalJson(input.event),
  ].join("\n")
}

type Triggered = {
  readonly task: TaskView
  readonly trigger: string
  readonly outcome: TaskTriggeredOutcome
  readonly event: TaskTriggerEvent
  readonly nextAt?: string | null
  readonly closes?: boolean
}

const closingTrigger = (input: Triggered) =>
  input.closes === true
    ? input.task.triggers?.find((trigger) => trigger.key === input.trigger)
    : undefined

const LATE_RUN_MILLIS = 60_000

const recordDueTimeTurn = (input: Triggered, dueAt: string) =>
  Effect.gen(function* () {
    const label =
      input.task.triggers?.find((trigger) => trigger.key === input.trigger)
        ?.label ?? input.trigger
    yield* (yield* TaskCommandService)
      .appendTurn({
        schemaVersion: TASK_SCHEMA_VERSION,
        taskId: input.task.taskId,
        turnId: `turn:${taskTriggerEventKey(input.event)}`,
        from: { kind: "trigger", triggerId: input.trigger },
        origin: {
          kind: "trigger",
          personId: input.task.identity.personId,
          source: "schedule",
          occurredAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        },
        submission: {
          kind: "event",
          parts: [
            {
              kind: "text",
              text: `This run of the schedule ${label} was due at ${dueAt}.`,
            },
          ],
        },
        evidenceRefs: [],
      })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A schedule's run is not shown in its Task's transcript",
            { taskId: input.task.taskId, dueAt, cause: String(cause) },
          ),
        ),
      )
  })

const recordTriggered = (input: Triggered) =>
  Effect.gen(function* () {
    const tasks = yield* OuterTaskRepository
    const journal = yield* Journal
    const conversations = yield* ConversationReader
    const eventKey = taskTriggerEventKey(input.event)
    const content = yield* encodeJson(input.event)
    const value: TaskTriggered = {
      trigger: input.trigger,
      outcome: input.outcome,
      eventKey,
    }
    if (input.nextAt !== undefined)
      Object.assign(value, { nextAt: input.nextAt })
    if (input.event.kind === "schedule")
      Object.assign(value, { dueAt: input.event.occurrenceAt })
    const closing = closingTrigger(input)
    if (closing !== undefined)
      Object.assign(value, {
        closed:
          closing.instructions === undefined
            ? { label: closing.label }
            : { label: closing.label, instructions: closing.instructions },
      })
    yield* tasks.writePendingTask(input.task.taskId)
    const committed = yield* commitTaskEntry({
      journal,
      place: yield* conversations.placeOfTask(input.task.taskId),
      taskId: input.task.taskId,
      kind: taskTriggeredKind,
      value,
      content: [content],
      idempotencyKey: [
        "task.triggered",
        input.task.taskId,
        input.trigger,
        eventKey,
      ],
      author: { kind: "runtime", personId: input.task.identity.personId },
    })
    if (committed.status === "replayed" && input.event.kind === "source")
      return yield* new SourceEventHeardBefore({ taskId: input.task.taskId })
    if (closing !== undefined && committed.status !== "replayed")
      yield* (yield* TaskCommandService).replaceTriggers({
        taskId: input.task.taskId,
        change: triggersAfterFire(input.task, closing),
      })
    if (
      input.outcome === "fired" &&
      input.event.kind === "schedule" &&
      (yield* Clock.currentTimeMillis) - Date.parse(input.event.occurrenceAt) >=
        LATE_RUN_MILLIS
    )
      yield* recordDueTimeTurn(input, input.event.occurrenceAt)
    return committed.entries[0]?.entryId ?? null
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof SourceEventHeardBefore
        ? cause
        : triggerError(
            input.task.taskId,
            "The trigger event was not recorded.",
          )(cause),
    ),
  )

const commitTriggered = (input: Triggered) =>
  Effect.gen(function* () {
    return yield* (yield* TaskCommandService).withTaskTransaction(
      input.task.taskId,
      recordTriggered(input),
    )
  }).pipe(
    Effect.mapError(
      triggerError(input.task.taskId, "The trigger event was not recorded."),
    ),
  )

function triggerEventRef(trigger: string, eventKey: string) {
  return `${trigger}:${eventKey}`
}

const acceptTriggered = (input: Triggered) =>
  Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof recordTriggered>>
      >()
    return yield* (yield* AttemptSchedulerService)
      .acceptEvent({
        taskId: input.task.taskId,
        event: triggerEventRef(input.trigger, taskTriggerEventKey(input.event)),
        wakesItsWait: taskHoldsWait(input.task),
        record: recordTriggered(input).pipe(
          Effect.asVoid,
          Effect.provideContext(context),
        ),
      })
      .pipe(
        Effect.catchTag("SourceEventHeardBefore", () =>
          Effect.logInfo(
            "A channel message another computer already handed to this Task is not taken again.",
            {
              taskId: input.task.taskId,
              event: taskTriggerEventKey(input.event),
            },
          ).pipe(Effect.as({ kind: "replayed" as const })),
        ),
      )
  }).pipe(
    Effect.mapError(
      triggerError(input.task.taskId, "The trigger event was not accepted."),
    ),
  )

type RecordedTriggerEvent = {
  readonly entryId: string
  readonly authoredAt: string
  readonly value: TaskTriggered
  readonly trigger: FiredTrigger
  readonly event: TaskTriggerEvent
}

type TriggeredTask = Pick<TaskRecord, "taskId" | "identity" | "triggers">

export const recordedTriggerEvents = (task: TriggeredTask) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const entries = yield* readJournalEntries({
      database,
      scope: journalSpaceScope(task.identity.spaceId),
      groups: ["conversation"],
      subject: task.taskId,
      recordSchemaVersions: taskTriggeredKind.recordSchemaVersions,
    })
    const recorded: Array<{
      readonly entryId: string
      readonly authoredAt: string
      readonly digest: string
      readonly value: TaskTriggered
      readonly trigger: FiredTrigger
    }> = []
    for (const entry of entries) {
      const value = yield* decodeTriggered(entry.value)
      const trigger: FiredTrigger | undefined =
        value.closed === undefined
          ? task.triggers?.find((candidate) => candidate.key === value.trigger)
          : { key: value.trigger, ...value.closed }
      const digest = entry.content[0]
      if (trigger === undefined || digest === undefined) continue
      recorded.push({
        entryId: entry.entryId,
        authoredAt: entry.authoredAt,
        digest,
        value,
        trigger,
      })
    }
    const content = yield* readJournalContent({
      database,
      digests: recorded.map((item) => item.digest),
    })
    return yield* Effect.forEach(recorded, (item) =>
      decodeEvent(content.get(item.digest)).pipe(
        Effect.map(
          (event): RecordedTriggerEvent => ({
            entryId: item.entryId,
            authoredAt: item.authoredAt,
            value: item.value,
            trigger: item.trigger,
            event,
          }),
        ),
      ),
    )
  }).pipe(
    Effect.mapError(
      triggerError(task.taskId, "The Task's trigger events are unreadable."),
    ),
  )

const firedByRef = (events: ReadonlyArray<RecordedTriggerEvent>, ref: string) =>
  events.find(
    (event) =>
      event.value.outcome === "fired" &&
      triggerEventRef(event.value.trigger, event.value.eventKey) === ref,
  )

export const readFiredTriggerEvent = (input: {
  readonly task: TriggeredTask
  readonly ref: string
}) =>
  recordedTriggerEvents(input.task).pipe(
    Effect.map((events) => Option.fromNullishOr(firedByRef(events, input.ref))),
  )

const openRequestName = (request: TaskView) => {
  const title = request.title ?? request.goalContent.statement
  const asked = request.goalContent.details?.trim()
  return asked === undefined || asked === "" || asked === title
    ? `"${title}"`
    : `"${title}" (${asked})`
}

const requestsStillOpen = (task: Pick<TaskRecord, "dependsOn">) =>
  Effect.forEach(task.dependsOn, (dependency) =>
    readTask(dependency.taskId).pipe(
      Effect.orElseSucceed(() => Option.none<TaskView>()),
    ),
  ).pipe(
    Effect.map((found) =>
      found.flatMap((dependency) =>
        Option.isSome(dependency) &&
        dependency.value.external?.kind === "request" &&
        dependency.value.executor?.kind === "person" &&
        dependency.value.settlement?.lifecycle !== "terminal"
          ? [dependency.value]
          : [],
      ),
    ),
  )

const stillOpenLine = (requests: ReadonlyArray<TaskView>) =>
  `This did not answer what you asked the person, which is still open: ${requests.map(openRequestName).join(", ")}. Their answer still reaches you later as a turn.`

export const triggerEventsHeard = (
  task: TriggeredTask & Pick<TaskRecord, "dependsOn">,
  refs: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const events = refs.length === 0 ? [] : yield* recordedTriggerEvents(task)
    const heard = refs.flatMap((ref) => {
      const fired = firedByRef(events, ref)
      return fired === undefined ? [] : [fired]
    })
    const open = heard.length === 0 ? [] : yield* requestsStillOpen(task)
    const prompts = heard.map((fired) => triggerPrompt(fired))
    return {
      prompts:
        open.length === 0
          ? prompts
          : [
              ...prompts.slice(0, -1),
              `${prompts.at(-1)}\n${stillOpenLine(open)}`,
            ],
      dueAt: heard.flatMap(({ event }) =>
        event.kind === "schedule" ? [event.occurrenceAt] : [],
      )[0],
    }
  })

export const triggerEventPrompts = (
  task: TaskView,
  refs: ReadonlyArray<string>,
) => triggerEventsHeard(task, refs).pipe(Effect.map((heard) => heard.prompts))

const readTask = (taskId: string) =>
  Effect.gen(function* () {
    return yield* (yield* TaskQueryService).getTask(taskId)
  }).pipe(Effect.mapError(triggerError(taskId, "The Task is unreadable.")))

const taskParentIds = (task: TaskView) => [
  ...(task.returnTo === undefined ? [] : [task.returnTo.taskId]),
  ...(task.external === undefined ? [] : [task.external.askingTaskId]),
  ...(task.lineage ?? []).flatMap((link) =>
    link.relation === "parent" && link.taskRef.kind === "task"
      ? [link.taskRef.taskId]
      : [],
  ),
]

const startedUnder = (taskId: string, ancestorTaskId: string) =>
  Effect.gen(function* () {
    const seen = new Set<string>()
    let frontier = [taskId]
    while (frontier.length > 0) {
      const next: Array<string> = []
      for (const id of frontier) {
        if (id === ancestorTaskId) return true
        if (seen.has(id)) continue
        seen.add(id)
        const found = yield* readTask(id)
        if (Option.isSome(found)) next.push(...taskParentIds(found.value))
      }
      frontier = next
    }
    return false
  })

const fireTaskTrigger = (input: {
  readonly taskId: string
  readonly key: string
  readonly event: TaskTriggerEvent
}) =>
  Effect.gen(function* () {
    const found = yield* readTask(input.taskId)
    if (Option.isNone(found)) return false
    const task = found.value
    if (task.settlement?.lifecycle === "terminal") return false
    if (
      input.event.kind === "task_settled" &&
      input.event.taskId === task.taskId
    )
      return false
    const trigger = task.triggers?.find(
      (candidate) => candidate.key === input.key,
    )
    if (trigger === undefined || !triggerAccepts(trigger, input.event))
      return false
    if (yield* personAccessRevoked(task.identity.personId)) return false
    if (
      input.event.kind === "task_settled" &&
      trigger.source.kind === "task_settled" &&
      trigger.source.taskId === undefined &&
      (yield* startedUnder(input.event.taskId, task.taskId))
    )
      return false
    if (
      input.event.kind === "source" &&
      input.event.occurredAt < task.createdAt
    )
      return false
    const accepted = yield* acceptTriggered({
      task,
      trigger: trigger.key,
      outcome: "fired",
      event: input.event,
      closes: closesOnFire(task, trigger),
    })
    return accepted.kind === "dropped" || accepted.kind === "refused"
      ? ("deferred" as const)
      : true
  })

function eventSourceRefs(event: TaskTriggerEvent) {
  switch (event.kind) {
    case "schedule":
      return ["schedule"]
    case "task_settled":
      return [event.taskId]
    case "folder_changed":
      return [event.folderId]
    case "source":
      return [`${event.bundle}:${event.event}`]
    case "expired":
      return []
  }
  return event satisfies never
}

// An accepted event can close its own trigger before the arrival's delivery
// receipt commits. Its Task Journal remains the receipt across that restart.
const sourceEventFired = (input: {
  readonly personId: string
  readonly event: Extract<TaskTriggerEvent, { kind: "source" }>
  readonly taskId?: string
  readonly trigger?: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const keys = sql.join(
      taskTriggeredKind.recordSchemaVersions.map((version) => sql`${version}`),
      sql`,`,
    )
    const found = yield* database.db
      .get<{ id: string }>(sql`
    select r.record_id as id from ${taskRows} t join ${outerRecords} r
      on r.scope_kind='space' and r.scope_identity_id=t.space_id and r.record_ref=t.task_id
    left join ${outerJournalContent} c on c.digest=r.value_ref
    where t.person_id=${input.personId} and r.record_family='conversation'
      and r.record_schema_version in (${keys}) and r.state<>'set_aside'
      and coalesce(json_extract(r.record_json,'$.body.value.value.eventKey'),json_extract(c.value_json,'$.eventKey'))=${taskTriggerEventKey(input.event)}
      and coalesce(json_extract(r.record_json,'$.body.value.value.outcome'),json_extract(c.value_json,'$.outcome'))='fired'
      ${input.taskId === undefined ? sql`` : sql`and t.task_id=${input.taskId}`}
      ${input.trigger === undefined ? sql`` : sql`and coalesce(json_extract(r.record_json,'$.body.value.value.trigger'),json_extract(c.value_json,'$.trigger'))=${input.trigger}`}
    limit 1`)
      .pipe(
        Effect.mapError(
          triggerError(
            input.taskId ?? "",
            "The channel event's delivery receipt is unreadable.",
          ),
        ),
      )
    return found !== undefined
  })

export const deliverTaskTriggerEvent = (input: {
  readonly event: TaskTriggerEvent
  readonly spaceId: string | null
  readonly personId: string | null
  readonly taskWebhook?: {
    readonly taskId: string
    readonly triggerKey: string
    readonly spaceId: string
    readonly sourceJson: string
  }
  readonly settledAuthorPersonId?: string
  readonly toTaskId?: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const exact = and(
      eq(outerTaskTriggerSources.sourceKind, input.event.kind),
      inArray(outerTaskTriggerSources.sourceRef, eventSourceRefs(input.event)),
    )
    const rows = yield* database.db
      .select()
      .from(outerTaskTriggerSources)
      .where(
        input.event.kind === "task_settled" && input.spaceId !== null
          ? or(
              exact,
              and(
                eq(outerTaskTriggerSources.sourceKind, "task_settled"),
                eq(outerTaskTriggerSources.sourceRef, "*"),
                eq(outerTaskTriggerSources.spaceId, input.spaceId),
              ),
            )
          : exact,
      )
      .all()
      .pipe(
        Effect.mapError(
          triggerError("", "The trigger subscriptions are unreadable."),
        ),
      )
    const failures: Array<TaskTriggerError> = []
    let delivered = false
    for (const row of rows) {
      if (input.toTaskId !== undefined && row.taskId !== input.toTaskId)
        continue
      if (input.event.kind === "source" && input.taskWebhook === undefined) {
        const target = yield* readTask(row.taskId)
        const trigger = Option.isSome(target)
          ? target.value.triggers?.find(
              (candidate) => candidate.key === row.triggerKey,
            )
          : undefined
        if (
          trigger === undefined ||
          !triggerAccepts(trigger, input.event) ||
          (Option.isSome(target) &&
            input.event.occurredAt < target.value.createdAt) ||
          (trigger.source.kind === "source" &&
            (trigger.source.webhook !== undefined ||
              trigger.source.mcp !== undefined))
        )
          continue
      }
      if (input.taskWebhook !== undefined) {
        if (
          row.taskId !== input.taskWebhook.taskId ||
          row.triggerKey !== input.taskWebhook.triggerKey
        )
          continue
        const target = yield* readTask(row.taskId)
        if (
          Option.isNone(target) ||
          target.value.spaceRef.spaceId !== input.taskWebhook.spaceId
        )
          continue
        const trigger = target.value.triggers?.find(
          (candidate) => candidate.key === row.triggerKey,
        )
        if (
          trigger === undefined ||
          taskTriggerSubscriptionJson(trigger.source) !==
            input.taskWebhook.sourceJson
        )
          continue
      }
      const ownerPersonId =
        row.sourceRef === "*"
          ? (input.settledAuthorPersonId ?? input.personId)
          : input.personId
      if (ownerPersonId !== null) {
        const owner = yield* readTask(row.taskId)
        if (Option.isNone(owner)) continue
        if (owner.value.identity.personId !== ownerPersonId) continue
      }
      const event = input.event
      const forwarded =
        event.kind === "source" && ownerPersonId !== null
          ? forwardSourceEvent({
              personId: ownerPersonId,
              spaceId: row.spaceId,
              taskId: row.taskId,
              trigger: row.triggerKey,
              event,
            }).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  delivered = true
                }),
              ),
              Effect.catch((cause) =>
                Effect.sync(() => {
                  failures.push(
                    new TaskTriggerError({
                      taskId: row.taskId,
                      message:
                        "The channel message could not be sent to the computer holding its Task; delivery must retry.",
                      cause,
                    }),
                  )
                }),
              ),
            )
          : Effect.void
      const seat = yield* taskSeatHolder(row.taskId)
      if (seat !== "here") {
        const subscribed =
          event.kind === "source" &&
          event.bundle === TASK_MCP_EVENT_SOURCE.bundle &&
          event.event === TASK_MCP_EVENT_SOURCE.event
        if (input.taskWebhook !== undefined && !subscribed)
          failures.push(
            new TaskTriggerError({
              taskId: row.taskId,
              message:
                "The webhook's Task is held by another computer; delivery must retry.",
            }),
          )
        else if (seat === "absent" && event.kind === "source")
          yield* Effect.logWarning(
            "A channel message names a Task this computer has no record of, so it reaches no Task here.",
            {
              code: "source_event_unrouted",
              taskId: row.taskId,
              arrivalId: event.arrivalId,
            },
          )
        else if (seat === "elsewhere") yield* forwarded
        continue
      }
      yield* fireTaskTrigger({
        taskId: row.taskId,
        key: row.triggerKey,
        event,
      }).pipe(
        Effect.tap((fired) => {
          if (
            fired === "deferred" &&
            event.kind === "source" &&
            event.delivery === "until_accepted"
          )
            return forwarded
          if (fired !== true) return Effect.void
          delivered = true
          return event.kind === "source" &&
            (event.bundle !== TASK_MCP_EVENT_SOURCE.bundle ||
              event.event !== TASK_MCP_EVENT_SOURCE.event)
            ? channelMessageHanded({ taskId: row.taskId, event })
            : Effect.void
        }),
        Effect.catch((failure) =>
          !seatHeldElsewhere(failure) || input.taskWebhook !== undefined
            ? Effect.sync(() => {
                failures.push(failure)
              })
            : forwarded,
        ),
      )
    }
    if (failures.length > 0) return yield* Effect.fail(failures[0]!)
    if (
      !delivered &&
      input.event.kind === "source" &&
      input.event.delivery === "until_accepted" &&
      (input.personId === null ||
        !(yield* sourceEventFired({
          personId: input.personId,
          event: input.event,
        })))
    )
      return yield* Effect.fail(
        new TaskTriggerError({
          taskId: input.toTaskId ?? "",
          message:
            "The acknowledged channel message is waiting for a matching Task.",
        }),
      )
    return yield* Effect.void
  })

export const channelMessageHanded = (input: {
  readonly taskId: string
  readonly event: Extract<TaskTriggerEvent, { readonly kind: "source" }>
  readonly from?: string | undefined
}) =>
  Effect.gen(function* () {
    yield* noteChannelMessage({
      messageId: input.event.arrivalId,
      thread: input.event.subject,
      sentAt: Date.parse(input.event.occurredAt),
    })
    yield* Effect.logInfo(
      input.from === undefined
        ? "A channel message was handed to its Task on this computer."
        : "A channel message another computer received was handed to its Task here.",
      {
        code:
          input.from === undefined
            ? "channel_message_handed"
            : "source_event_received",
        taskId: input.taskId,
        arrivalId: input.event.arrivalId,
        ...(input.from === undefined ? {} : { from: input.from }),
        ...(yield* sinceChannelMessageSent({
          messageId: input.event.arrivalId,
        })),
      },
    )
  })

export const fireHeldSourceEvent = (input: {
  readonly untilAccepted: boolean
  readonly personId: string
  readonly taskId: string
  readonly trigger: string
  readonly event: Extract<TaskTriggerEvent, { readonly kind: "source" }>
}) =>
  Effect.gen(function* () {
    if (!(yield* taskSeatedHere(input.taskId))) return "elsewhere" as const
    const found = yield* readTask(input.taskId)
    if (Option.isNone(found))
      return input.untilAccepted
        ? ("waiting" as const)
        : ("not_theirs" as const)
    if (found.value.identity.personId !== input.personId)
      return "not_theirs" as const
    const fired = yield* fireTaskTrigger({
      taskId: input.taskId,
      key: input.trigger,
      event: input.event,
    })
    if (
      fired !== true &&
      input.untilAccepted &&
      !(yield* sourceEventFired(input))
    )
      return "waiting" as const
    return "fired" as const
  })

type DueTaskSchedules =
  | "fired"
  | "seat_elsewhere"
  | "membership_checking"
  | "paced"

function seatHeldElsewhere(failure: { readonly _tag: string }) {
  if (!(failure instanceof TaskTriggerError)) return false
  const cause = failure.cause
  return (
    (cause instanceof JournalCommitError || cause instanceof JournalRefusal) &&
    cause.code === "seat_not_held"
  )
}

const taskSeatHolder = (taskId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const held = yield* cachedTaskRow(database, taskId).pipe(
      Effect.mapError(triggerError(taskId, "The Task's Space is unreadable.")),
    )
    if (held === undefined) return "absent" as const
    const row = held.row
    const local = yield* (yield* LocalComputerIdentity)
      .current()
      .pipe(
        Effect.mapError(
          triggerError(taskId, "This computer's identity is unreadable."),
        ),
      )
    if (
      yield* computerRemovedHere(database, {
        personId: row.personId,
        self: local.computerId,
      }).pipe(
        Effect.mapError(
          triggerError(
            taskId,
            "Whether this computer was removed from the Task's person's computers is unreadable.",
          ),
        ),
      )
    )
      return "elsewhere" as const
    return (yield* taskSeatActsHere({ taskId, spaceId: row.spaceId }).pipe(
      Effect.mapError(
        triggerError(
          taskId,
          "Who holds the Task could not be read, so its trigger fires neither here nor elsewhere until it can be.",
        ),
      ),
    ))
      ? ("here" as const)
      : ("elsewhere" as const)
  })

export const taskSeatedHere = (taskId: string) =>
  taskSeatHolder(taskId).pipe(Effect.map((holder) => holder === "here"))

export const taskHeldElsewhere = (taskId: string) =>
  taskSeatHolder(taskId).pipe(Effect.map((holder) => holder === "elsewhere"))

export const fireDueTaskSchedules = (input: {
  readonly taskId: string
  readonly now: number
  readonly pacing: SchedulePacing
}) =>
  Effect.gen(function* () {
    if (!(yield* taskSeatedHere(input.taskId)))
      return "seat_elsewhere" satisfies DueTaskSchedules
    return yield* fireDueTaskSchedulesHere(input).pipe(
      Effect.catchIf(seatHeldElsewhere, () =>
        Effect.succeed<DueTaskSchedules>("seat_elsewhere"),
      ),
    )
  })

const catchUpAwaitsMembership = (input: {
  readonly taskId: string
  readonly personId: string
  readonly slots: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    if (Option.isNone(availability) || Option.isNone(pairings)) return false
    const startedAt = new Date(
      yield* availability.value.startedAt,
    ).toISOString()
    if (!input.slots.some((slot) => slot < startedAt)) return false
    const peers = yield* pairings.value
      .listActivePairedComputers({ personId: input.personId })
      .pipe(
        Effect.mapError(
          triggerError(
            input.taskId,
            "The person's paired computers are unreadable.",
          ),
        ),
      )
    return (
      (yield* availability.value.membershipSinceStart(
        peers.map((pair) => pair.peer.computerId),
      )) === "checking"
    )
  })

const pluginRunDueBeforeSetup = (input: {
  readonly task: TaskView
  readonly dueAt: string
}) =>
  Effect.gen(function* () {
    if (input.task.declaration?.plugin === undefined) return false
    const { personId } = input.task.identity
    const setup = yield* (yield* UserSetupRepository).get(personId)
    const finishedAt = setup.completedAt ?? setup.skippedAt
    if (finishedAt !== null) return input.dueAt < finishedAt
    const here = yield* (yield* PersonMembers).self(personRef(personId))
    return here !== undefined
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "Whether a person finished setup is unreadable, so a plugin's scheduled run for them starts.",
            {
              code: "plugin_schedule_setup_unread",
              taskId: input.task.taskId,
              dueAt: input.dueAt,
              cause: Cause.pretty(cause),
            },
          ).pipe(Effect.as(false)),
    ),
  )

const expireDueTriggers = (input: {
  readonly task: TaskView
  readonly nowAt: string
}) =>
  Effect.gen(function* () {
    const expired = (input.task.triggers ?? [])
      .filter(
        (trigger) =>
          trigger.expiresAt !== undefined && trigger.expiresAt <= input.nowAt,
      )
      .toSorted((left, right) =>
        (left.expiresAt ?? "").localeCompare(right.expiresAt ?? ""),
      )
    const first = expired[0]
    if (first?.expiresAt === undefined) return false
    if (!taskHoldsWait(input.task)) {
      const gone = new Set(expired.map((trigger) => trigger.key))
      yield* (yield* TaskCommandService)
        .replaceTriggers({
          taskId: input.task.taskId,
          change: (triggers) =>
            triggers.filter((trigger) => !gone.has(trigger.key)),
        })
        .pipe(
          Effect.mapError(
            triggerError(
              input.task.taskId,
              "The expired triggers were not removed.",
            ),
          ),
        )
      return false
    }
    const triggered: Triggered = {
      task: input.task,
      trigger: first.key,
      outcome: "fired",
      event: {
        kind: "expired",
        trigger: first.key,
        expiresAt: first.expiresAt,
      },
      closes: true,
      ...(first.source.kind === "schedule" ? { nextAt: null } : {}),
    }
    const accepted = (yield* acceptTriggered(triggered)).kind
    if (accepted === "dropped" || accepted === "refused")
      yield* commitTriggered({ ...triggered, outcome: "dropped" })
    return true
  })

const fireDueTaskSchedulesHere = (input: {
  readonly taskId: string
  readonly now: number
  readonly pacing: SchedulePacing
}) =>
  Effect.gen(function* () {
    const { taskId, now, pacing } = input
    const found = yield* readTask(taskId)
    if (Option.isNone(found)) return "fired" satisfies DueTaskSchedules
    const task = found.value
    if (task.settlement?.lifecycle === "terminal")
      return "fired" satisfies DueTaskSchedules
    const provider = yield* Effect.serviceOption(
      RuntimeSchedulerProviderService,
    )
    if (Option.isNone(provider))
      return yield* new TaskTriggerError({
        taskId,
        message: "This computer has no scheduler to fire the Task's schedule.",
      })
    const nowAt = new Date(now).toISOString()
    if (
      yield* catchUpAwaitsMembership({
        taskId,
        personId: task.identity.personId,
        slots: (task.triggers ?? []).flatMap((trigger) =>
          trigger.source.kind === "schedule" &&
          typeof trigger.nextAt === "string" &&
          trigger.nextAt <= nowAt
            ? [trigger.nextAt]
            : [],
        ),
      })
    )
      return "membership_checking" satisfies DueTaskSchedules
    if (yield* expireDueTriggers({ task, nowAt }))
      return "fired" satisfies DueTaskSchedules
    const activeTask = (yield* readTask(taskId)).pipe(
      Option.getOrElse(() => task),
    )
    if (activeTask.settlement?.lifecycle === "terminal")
      return "fired" satisfies DueTaskSchedules
    for (const trigger of activeTask.triggers ?? []) {
      const source = trigger.source
      const slot = trigger.nextAt
      if (
        source.kind !== "schedule" ||
        typeof slot !== "string" ||
        slot > nowAt
      )
        continue
      const latest =
        (yield* provider.value
          .latestOccurrence({
            schedule: source.schedule,
            timezone: source.timezone,
            after: new Date(Date.parse(slot) - 1).toISOString(),
            atOrBefore: nowAt,
          })
          .pipe(
            Effect.mapError(
              triggerError(taskId, "The schedule's due time is unknown."),
            ),
          )).at ?? slot
      const next = (yield* provider.value
        .nextOccurrence({
          schedule: source.schedule,
          timezone: source.timezone,
          after: nowAt,
        })
        .pipe(
          Effect.mapError(
            triggerError(taskId, "The schedule's next time is unknown."),
          ),
        )).at
      const run = `schedule:${trigger.key}:${latest}`
      const current = (yield* readTask(taskId)).pipe(
        Option.getOrElse(() => task),
      )
      const event: TaskTriggerEvent = {
        kind: "schedule",
        occurrenceAt: latest,
        scheduleOccurrenceId: yield* scheduleOccurrenceId({
          taskId,
          trigger: trigger.key,
          occurrenceAt: latest,
        }),
      }
      const triggered: Triggered = {
        task: current,
        trigger: trigger.key,
        outcome: "fired",
        event,
        nextAt: next,
        closes: closesOnFire(current, trigger),
      }
      const backlogged = (yield* queuedEventRefs(taskId).pipe(
        Effect.mapError(
          triggerError(taskId, "The schedule's queued times are unknown."),
        ),
      )).some((ref) => ref.startsWith(triggerEventRef(trigger.key, "")))
      const revoked = yield* personAccessRevoked(task.identity.personId)
      if (backlogged && !revoked)
        yield* (yield* AttemptSchedulerService)
          .startHeldByCrash(taskId)
          .pipe(
            Effect.mapError(
              triggerError(
                taskId,
                "The schedule's queued run held by a crash did not start.",
              ),
            ),
          )
      const dropped = backlogged || revoked
      const beforeSetup =
        !dropped &&
        (yield* pluginRunDueBeforeSetup({ task: current, dueAt: latest }))
      const paced = `${taskId}:${run}`
      const needsPacing = !dropped && !beforeSetup
      if (
        needsPacing &&
        !(yield* pacing.mayStart({ key: paced, taskId, nextAt: next }))
      )
        return "paced" satisfies DueTaskSchedules
      let acceptedKind:
        | "started"
        | "queued"
        | "dropped"
        | "refused"
        | "replayed" = "dropped"
      const accepted = yield* needsPacing
        ? acceptTriggered(triggered).pipe(
            Effect.tap((outcome) =>
              Effect.sync(() => {
                acceptedKind = outcome.kind
              }),
            ),
            Effect.map((outcome) => outcome.kind),
            Effect.ensuring(
              Effect.suspend(() =>
                pacing.settled({
                  key: paced,
                  taskId,
                  started: acceptedKind === "started",
                }),
              ),
            ),
          )
        : Effect.succeed("dropped" as const)
      if (accepted === "dropped" || accepted === "refused")
        yield* commitTriggered({ ...triggered, outcome: "dropped" })
      if (triggered.closes === true && taskHoldsWait(current)) break
      if (beforeSetup)
        yield* Effect.logInfo(
          "A plugin's scheduled run came due before its person finished setup, so it does not start; the schedule's next time after setup does.",
          {
            code: "plugin_schedule_before_setup",
            taskId,
            plugin: current.declaration?.plugin,
            trigger: trigger.key,
            dueAt: latest,
            nextAt: next,
          },
        )
    }
    return "fired" satisfies DueTaskSchedules
  })

export const fireUsageLimitWaitEarly = (input: {
  readonly taskId: string
  readonly liftedAt: string
}) =>
  Effect.gen(function* () {
    const found = yield* readTask(input.taskId)
    if (Option.isNone(found)) return false
    const task = found.value
    if (task.settlement?.lifecycle === "terminal") return false
    const trigger = task.triggers?.find(
      (candidate) => candidate.key === USAGE_LIMIT_TRIGGER,
    )
    if (trigger === undefined) return false
    if (yield* personAccessRevoked(task.identity.personId)) return false
    const accepted = yield* acceptTriggered({
      task,
      trigger: trigger.key,
      outcome: "fired",
      event: {
        kind: "schedule",
        occurrenceAt: input.liftedAt,
        scheduleOccurrenceId: yield* scheduleOccurrenceId({
          taskId: task.taskId,
          trigger: trigger.key,
          occurrenceAt: input.liftedAt,
        }),
      },
      nextAt: null,
      closes: closesOnFire(task, trigger),
    })
    return accepted.kind !== "dropped" && accepted.kind !== "refused"
  })
