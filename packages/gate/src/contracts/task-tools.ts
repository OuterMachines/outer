import {
  TaskHandlesOverrideSchema,
  TaskHandleSummarySchema,
} from "@outer/gate/contracts/handles"
import { taskFilePathIssue } from "@outer/gate/contracts/message-send"
import { OUTER_TOOL_ADDRESS_PREFIX } from "@outer/gate/contracts/callable-admission"
import { StoredMessageFileSchema } from "@outer/gate/contracts/task-files"
import {
  GatewayContentAddressSchema,
  type GatewayJsonValue,
  GatewayJsonValueSchema,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import {
  CONFIG_DRAFT_HELP_SUBJECTS,
  CONFIG_DRAFT_VALUES_DESCRIPTION,
  configDraftSubjectHelp,
} from "@outer/gate/contracts/config-draft"
import {
  DraftConfigInputSchema,
  MessageReactInputSchema,
  RequestLocationInputSchema,
  MessageSendInputSchema,
} from "@outer/gate/contracts/message-send"
import { QuestionOrReferenceSchema } from "@outer/gate/contracts/question"
import type { AttemptStartInput } from "@outer/gate/contracts/invocation"
import { SpaceSubtreeSearchInputSchema } from "@outer/gate/contracts/space-subtree-command"
import {
  TaskCreateNodeFieldsSchema,
  TaskCreateSchema,
  TaskCreateTimestampSchema,
  TaskGraphLabelSchema,
  TASK_HANDED_FILE_PATHS_MAX,
  TaskRunsAsSchema,
  TASK_RESULTS_TO_CONVERSATION,
} from "@outer/gate/contracts/task-graph"
import {
  DeclarableTaskTriggerInputSchema,
  DeclarableTaskTriggerInputsSchema,
  DeclarableTaskWebhookSchema,
  TASK_WATCHED_STATES,
  TaskTriggerKeySchema,
} from "@outer/gate/contracts/task-trigger"
import {
  TASK_CWD_DESCRIPTION,
  TASK_START_FOLDER_DESCRIPTION,
  TASK_TOOLS_DESCRIPTION,
  SavedProgramNameSchema,
  TaskCreateExecutorSchema,
} from "@outer/gate/contracts/task-execution"
import { ExecutionSelectionTupleSchema } from "@outer/gate/contracts/execution-selection"
import { TaskWhenBusySchema } from "@outer/gate/contracts/task-intake"
import { GoalContentSchema } from "@outer/gate/contracts/root-goal"
import {
  EvidenceIdSchema,
  TaskAttemptWaitingSchema,
  TaskAwaySchema,
  TaskIdSchema,
  TaskRefSchema,
  TaskShortIdSchema,
} from "@outer/gate/contracts/task"
import { RaiseInputSchema } from "@outer/gate/contracts/raise"
import { Clock, Effect, Option, Schema, SchemaGetter } from "effect"

export const PLACES_USE_DEFAULT = "default"

export const PlacesToolInputSchema = Schema.Struct({
  place: Schema.optional(
    Schema.NonEmptyString.annotate({
      description:
        "One place's name, to describe only it. Leave it out to describe every place attached to the Space.",
    }),
  ),
  use: Schema.optional(
    Schema.Union([
      Schema.NonEmptyString,
      Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
    ]).annotate({
      description:
        "Make a place the one in use, where your commands, file tools, checkouts and plugin tools go when a call names no place, from your next call on, also in later turns: one place's name, or several in order, of which the first that is up is used. \"default\" goes back to the Space's own list and picks from it again now. In a place that makes VMs, it holds the VM it lands on for this Task's life, even after you switch elsewhere: the one this Task holds there, a new one, or one named after a colon, as firecracker@omarchy:vm-3k9. Naming a place on one call does not change it.",
    }),
  ),
  claim: Schema.optional(
    Schema.NonEmptyString.annotate({
      description:
        "Hold a VM without making it the place in use, until you release it or this Task settles or is cancelled: a VM by its name, as firecracker@omarchy:vm-3k9, to keep or join it, or a place that makes VMs, to have a new one made for you.",
    }),
  ),
  release: Schema.optional(
    Schema.NonEmptyString.annotate({
      description:
        "Let go of a VM this Task holds, by its name, or of every VM it holds in a place. A VM nobody holds is thrown away.",
    }),
  ),
  task: Schema.optional(
    Schema.NonEmptyString.annotate({
      description:
        "A Task's id or short id: list the VMs that Task holds, what is checked out and running in each, and its open ports, to join one by its name.",
    }),
  ),
  wait: Schema.optional(
    Schema.Union([
      Schema.NonEmptyString,
      Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
    ]).annotate({
      description:
        "Wait for a place that is off, or for the first of several to be up: end your turn after this call, and a new turn starts when one of them is up, or when a message comes first. A place that is already up answers at once and your turn goes on. It does not change the place in use.",
    }),
  ),
})

export const ModelsToolInputSchema = Schema.Struct({})

export const SpacesToolInputSchema = Schema.Struct({
  space: Schema.optional(
    Schema.NonEmptyString.annotate({
      description:
        "One Space's id or slug, to read its rules, places and models. Leave it out to list this Space and the Spaces mounted beneath it.",
    }),
  ),
})

export const HISTORY_AFTER_COMPACTION =
  "The full record of this Task is kept: read_task with transcript true reads any part of it, and search_history finds words in it."

export const OuterTaskToolNames = {
  createTask: "create_task",
  updateTask: "update_task",
  taskFiles: "task_files",
  searchTasks: "search_tasks",
  readTask: "read_task",
  searchHistory: "search_history",
  queryHistory: "query_history",
  sendMessage: "send_message",
  react: "react",
  requestLocation: "request_location",
  draftConfig: "draft_config",
  raise: "raise",
  places: "places",
  models: "models",
  spaces: "spaces",
} as const
export type OuterTaskToolName =
  (typeof OuterTaskToolNames)[keyof typeof OuterTaskToolNames]

export function outerTaskToolAddress(name: OuterTaskToolName) {
  return `${OUTER_TOOL_ADDRESS_PREFIX}${name}`
}

export const ReviewerToolNames = {
  execCommand: "exec_command",
  writeStdin: "write_stdin",
  viewImage: "view_image",
} as const
export type ReviewerToolName =
  (typeof ReviewerToolNames)[keyof typeof ReviewerToolNames]

export function reviewerToolAddress(name: ReviewerToolName) {
  return `${OUTER_TOOL_ADDRESS_PREFIX}${name}`
}

export const CODE_MODE_PROGRAM_TOOL = "program_run"

export const REVIEWER_TASK_TOOLS: ReadonlyArray<string> = [
  ...Object.values(ReviewerToolNames).map(reviewerToolAddress),
  CODE_MODE_PROGRAM_TOOL,
]

export function onlyGatewayReadOnlyTools(
  tools: ReadonlyArray<string> | undefined,
) {
  return (
    tools !== undefined &&
    tools.length > 0 &&
    tools.every((tool) => REVIEWER_TASK_TOOLS.includes(tool))
  )
}

const CORE_TOOL_NAMES: ReadonlySet<string> = new Set(
  Object.values(OuterTaskToolNames),
)

export function coreToolNameRefusal(input: {
  readonly owner: string
  readonly tool: string
}) {
  return CORE_TOOL_NAMES.has(input.tool)
    ? `${input.owner} tool "${input.tool}" has the name of Outer's own ${input.tool} (${OUTER_TOOL_ADDRESS_PREFIX}${input.tool}), so it is refused: give the tool another name.`
    : undefined
}

export const UpdateTaskActionSchema = Schema.Literals([
  "message",
  "stop",
  "cancel",
  "settle",
  "open_port",
  "close_port",
  "add_trigger",
  "remove_trigger",
])
export type UpdateTaskAction = Schema.Schema.Type<typeof UpdateTaskActionSchema>

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
)

export const CreateTaskDependencySchema = Schema.Union([
  NonEmptyStringSchema,
  Schema.Struct({
    taskId: NonEmptyStringSchema,
    deadline: Schema.optional(TaskCreateTimestampSchema),
  }).annotate({
    description: "An existing Task by taskId; deadline bounds the wait.",
  }),
])
export type CreateTaskDependency = Schema.Schema.Type<
  typeof CreateTaskDependencySchema
>

const CreateTaskExecutorSchema = Schema.Struct({
  kind: Schema.Literals(["agent", "program"]),
  language: Schema.optional(Schema.Literals(["shell", "code_mode"])),
  source: Schema.optional(Schema.String),
  saved: Schema.optional(SavedProgramNameSchema),
  plugin: Schema.optional(NonEmptyStringSchema),
})
  .annotate({
    description:
      'Who does it: "agent" (the default); or "program", either saved (the workflow .outer/workflows/<saved>.js, from plugin when it names one) or a language and source. A command meant to keep running after the call that starts it, such as a dev server or a watcher, is such a Task, never a background command: {"kind": "program", "language": "shell", "source": "<the command>"} runs it with no turn to time out and ends when the command ends. For your own work, give it place "<your place in use>:parent" and resultsTo "nobody": it works in your working copy and your VM there, so your commands reach its server, and ends when you settle or are canceled. For something the person uses that belongs to this work, such as a preview, make it detached true with a "code_mode" source that checks out what it serves and runs it, such as await tools.tool.tool.task_files({action: "checkout", folders: ["folder"]}); await run("cd folder && bun run dev"): it has its own branch of the Space\'s folder, not your unmerged edits, and runs on after you settle until it or you are canceled. Where a command may listen only on its own port, as in the sandbox, a server listens on $OUTER_TASK_HTTP_PORT, which a child in your working copy shares with you. You cannot settle while a command you started in your places still runs, a job put in the background with & included: end it, wait for it, or start it again as such a Task. A background job loses its command\'s output when that command ends, so send it to a file (nohup <command> > <file> 2>&1 &).',
  })
  .pipe(Schema.decodeTo(TaskCreateExecutorSchema))

const CreateTaskExecutionSelectionSchema = Schema.Struct({
  processorId: NonEmptyStringSchema,
  modelRouteRef: Schema.Struct({
    kind: Schema.Literal("model_route"),
    accessProviderId: NonEmptyStringSchema,
    routeId: NonEmptyStringSchema,
  }),
  reasoning: Schema.Struct({
    kind: Schema.Literals(["omit", "set"]),
    value: Schema.optional(NonEmptyStringSchema),
  }),
  speed: Schema.Struct({
    kind: Schema.Literals(["standard", "service_tier"]),
    serviceTierId: Schema.optional(NonEmptyStringSchema),
  }),
}).pipe(Schema.decodeTo(ExecutionSelectionTupleSchema))

const CreateTaskModelFieldsSchema = Schema.Struct({
  harness: NonEmptyStringSchema,
  provider: NonEmptyStringSchema,
  route: NonEmptyStringSchema,
  reasoning: Schema.optional(NonEmptyStringSchema),
  speed: Schema.optional(NonEmptyStringSchema),
})
type CreateTaskModelFields = Schema.Schema.Type<
  typeof CreateTaskModelFieldsSchema
>

const CreateTaskModelSchema = CreateTaskModelFieldsSchema.annotate({
  description:
    'The harness and model the Task runs on: what the person asked for in their messages, and for anything they did not name, what the Space\'s rules name for this kind of Task. harness is a processorId such as "claude", provider an accessProviderId such as "claude", route a routeId such as "claude-opus-5-5", reasoning a level such as "high", and speed "standard" or a service tier. Left out, the Task runs on the Space\'s default, never on a rule, so set it whenever the person or a rule names a model or reasoning.',
}).pipe(
  Schema.decodeTo(Schema.toEncoded(CreateTaskExecutionSelectionSchema), {
    decode: SchemaGetter.transform((model: CreateTaskModelFields) => ({
      processorId: model.harness,
      modelRouteRef: {
        kind: "model_route" as const,
        accessProviderId: model.provider,
        routeId: model.route,
      },
      reasoning:
        model.reasoning === undefined
          ? { kind: "omit" as const }
          : { kind: "set" as const, value: model.reasoning },
      speed:
        model.speed === undefined || model.speed === "standard"
          ? { kind: "standard" as const }
          : { kind: "service_tier" as const, serviceTierId: model.speed },
    })),
    encode: SchemaGetter.transform((selection) => ({
      harness: selection.processorId,
      provider: selection.modelRouteRef.accessProviderId,
      route: selection.modelRouteRef.routeId,
      ...(selection.reasoning.value === undefined
        ? {}
        : { reasoning: selection.reasoning.value }),
      speed: selection.speed.serviceTierId ?? "standard",
    })),
  }),
  Schema.decodeTo(CreateTaskExecutionSelectionSchema),
)

export const CREATE_TASK_RESULTS_TO_CREATOR = "creator"
export const CREATE_TASK_RESULTS_TO_NOBODY = "nobody"

const CreateTaskResultsToSchema = Schema.Union([
  Schema.Literals([
    CREATE_TASK_RESULTS_TO_CREATOR,
    CREATE_TASK_RESULTS_TO_NOBODY,
    TASK_RESULTS_TO_CONVERSATION,
  ]),
  NonEmptyStringSchema,
]).annotate({
  description:
    'Who this Task\'s results wake: "creator", you (the node above it, for a child node); "nobody"; "conversation", the Space conversation above you; or the id of a Task you may already message, which then takes each result, each run of a recurring Task, as a turn; a new root the Space conversation makes may also name one of the person\'s own root Tasks in its Space. Omitted: you for your own child or a Task in another Space, nobody for a new root, a Task under another parent or a recurring Task.',
})

const CreateTaskTriggerSourceFieldsSchema = Schema.Struct({
  kind: Schema.Literals([
    "schedule",
    "task_settled",
    "folder_changed",
    "source",
  ]),
  schedule: Schema.optional(
    Schema.Struct({
      kind: Schema.Literals(["once", "interval", "cron"]),
      at: Schema.optional(Schema.String),
      anchorAt: Schema.optional(Schema.String),
      everyMs: Schema.optional(Schema.Int),
      expression: Schema.optional(Schema.String),
    }),
  ),
  timezone: Schema.optional(Schema.String),
  taskId: Schema.optional(Schema.String),
  on: Schema.optional(Schema.Array(Schema.Literals(TASK_WATCHED_STATES))),
  folderId: Schema.optional(Schema.String),
  pathPrefix: Schema.optional(Schema.String),
  bundle: Schema.optional(Schema.String),
  event: Schema.optional(Schema.String),
  webhook: Schema.optional(DeclarableTaskWebhookSchema),
  mcp: Schema.optional(
    Schema.Struct({
      server: Schema.String,
      event: Schema.String,
      arguments: Schema.Record(Schema.String, Schema.Json),
    }),
  ),
  prefilter: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Union([Schema.String, Schema.Array(Schema.String)]),
    ),
  ),
}).annotate({
  description:
    'schedule: schedule (once at, interval everyMs of at least 1000 from anchorAt, or cron expression) in timezone. anchorAt is omitted to start counting now, and timezone to use this computer\'s. task_settled: the Task taskId, or any of your Tasks in this Space, reaching any state in on: "done" (finished a turn with a result, still open for follow-ups), "stopped" (its run stopped or crashed), "settled" (succeeded or failed) or "canceled"; on defaults to ["settled", "canceled"], so give ["done", "stopped", "settled", "canceled"] to hear when a Task you are told about finishes. folder_changed: folderId advancing, optionally under pathPrefix. source: a plugin, app or webhook event, bundle and event, with an optional webhook subscription and a prefilter of payload paths to values; outer mcp.event with mcp {server, event, arguments} listens to an event a remote MCP server of the Space offers (the outer-docs reference has its shape).',
})
type CreateTaskTriggerSourceFields = Schema.Schema.Type<
  typeof CreateTaskTriggerSourceFieldsSchema
>

function withScheduleDefaults(source: CreateTaskTriggerSourceFields) {
  return Effect.gen(function* () {
    if (source.kind !== "schedule") return source
    const timezone =
      source.timezone ??
      (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")
    if (
      source.schedule?.kind !== "interval" ||
      source.schedule.anchorAt !== undefined
    )
      return { ...source, timezone }
    const anchorAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    return { ...source, timezone, schedule: { ...source.schedule, anchorAt } }
  })
}

const CreateTaskTriggerSourceSchema = CreateTaskTriggerSourceFieldsSchema.pipe(
  Schema.decodeTo(Schema.toType(CreateTaskTriggerSourceFieldsSchema), {
    decode: SchemaGetter.transformEffect(withScheduleDefaults),
    encode: SchemaGetter.transform(
      (source: CreateTaskTriggerSourceFields) => source,
    ),
  }),
)

const CreateTaskTriggerSchema = Schema.Struct({
  key: TaskTriggerKeySchema,
  source: CreateTaskTriggerSourceSchema,
  instructions: Schema.optional(Schema.String),
  expiresAt: Schema.optional(Schema.String).annotate({
    description:
      "When it stops listening, a canonical UTC time; required on a trigger other than a schedule on a Task that is not standing.",
  }),
})

const CreateTaskTriggersSchema = Schema.Array(CreateTaskTriggerSchema).pipe(
  Schema.decodeTo(DeclarableTaskTriggerInputsSchema),
)

const UpdateTaskTriggerSchema = CreateTaskTriggerSchema.pipe(
  Schema.decodeTo(DeclarableTaskTriggerInputSchema),
)

export const TASK_PORTS_MAX = 16

const TaskPortNumberSchema = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 65_535 }),
)

export const TASK_PORT_WAIT_SECONDS_MAX = 300

const TaskPortWaitSecondsSchema = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: TASK_PORT_WAIT_SECONDS_MAX }),
)

export const TaskPortSchema = Schema.Struct({
  port: TaskPortNumberSchema.annotate({
    description: "The port the server listens on inside its place.",
  }),
  web: Schema.Boolean.annotate({
    description:
      "true when the port serves a web page the person opens in a browser; false for anything else that listens, such as a database or a game server.",
  }),
  place: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "The place the server runs in, by name; the Task's place in use when omitted.",
  }),
}).annotate({ identifier: "TaskPort" })
export type TaskPort = Schema.Schema.Type<typeof TaskPortSchema>

export const FORWARDED_MESSAGE_IDS_MAX = 8

export const ForwardedMessageIdsSchema = Schema.Array(NonEmptyStringSchema)
  .check(Schema.isMinLength(1), Schema.isMaxLength(FORWARDED_MESSAGE_IDS_MAX))
  .annotate({ identifier: "ForwardedMessageIds" })

const {
  parentWaits: _parentWaits,
  resultsTo: _resultsTo,
  places: _places,
  ...CreateTaskNodeFields
} = TaskCreateNodeFieldsSchema.fields

export const CreateTaskNodeSchema = Schema.Struct({
  ...CreateTaskNodeFields,
  resultsTo: Schema.optional(CreateTaskResultsToSchema),
  model: Schema.optional(CreateTaskModelSchema),
  parent: Schema.optional(TaskGraphLabelSchema).annotate({
    description: "The key of this node's parent node in this call.",
  }),
  executor: Schema.optional(CreateTaskExecutorSchema),
  executionSelection: Schema.optional(CreateTaskExecutionSelectionSchema),
  ports: Schema.optional(
    Schema.Array(TaskPortSchema).check(Schema.isMaxLength(TASK_PORTS_MAX)),
  ).annotate({
    description:
      "Ports of the server this Task starts, each opened for the person once the Task's place session is open: the person opens it as a link you send with send_message's links, from any of their computers, their phone or a browser. It closes when the Task's place session closes, never when it stops.",
  }),
  handles: Schema.optional(TaskHandlesOverrideSchema).annotate({
    description:
      "Control which handles this Task inherits or attaches to on creation: set inherit false to opt out of inheriting parent handles, detach to exclude specific inherited handle ids, or attach to share handles you hold.",
  }),
  triggers: Schema.optional(CreateTaskTriggersSchema).annotate({
    description:
      "The triggers this Task owns, each named by key. On a standing Task each event runs a new Attempt; on any other Task they are a wait: the Task starts when the first fires, or at the earliest expiresAt as expired, and they all close.",
  }),
  dependsOn: Schema.optional(Schema.Array(CreateTaskDependencySchema)).annotate(
    {
      description:
        "The Tasks this node waits on: another node of this call by its key, or an existing Task its creator can read by its id (or short id in this Space), as a string; or an object for a deadline. It starts once each has settled, succeeded or failed, with their results in its prompt.",
    },
  ),
  continues: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "A closed Task to carry on from, by id or short id, with its harness, model and conversation; it brings no place, so give place when it should work somewhere. It stays settled.",
  }),
  forward: Schema.optional(ForwardedMessageIdsSchema).annotate({
    description:
      "Up to 8 of the person's messages in your own conversation, by the Message id shown with each. Each reaches the Task, in any Space, as the person's own, word for word with its files, after its goal: forward the message an ask came in instead of retelling it, and give the goal only what you add.",
  }),
})
export type CreateTaskNode = Schema.Schema.Type<typeof CreateTaskNodeSchema>

const {
  trees: _trees,
  wait: _wait,
  ...TaskCreateCallFields
} = TaskCreateSchema.fields

export const CreateTaskInputSchema = Schema.Struct({
  ...TaskCreateCallFields,
  space: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "The Space the Task is created in, by id or slug; your own when omitted. Tasks in another Space are created under its conversation, never as your children, and their results wake you unless resultsTo says otherwise; give them a title, statusLine, goal and forward. For one piece of work, read that Space with spaces first and set model and place to what the person named or its rules name, which that Space must have; leave both out when that Space should plan the work itself, and say in the goal what the person named.",
  }),
  nodes: Schema.optional(
    Schema.Array(CreateTaskNodeSchema).check(Schema.isMinLength(1)),
  ).annotate({
    description: "The Tasks to create.",
  }),
  question: Schema.optional(
    GatewayRecordSchema.pipe(Schema.decodeTo(QuestionOrReferenceSchema)),
  ).annotate({
    description:
      "Instead of nodes, a question for your parent Task, in send_message's question shape: {prompt, title, fields}, or {passOn} with a question you received. With no parent, ask the person with send_message's question.",
  }),
})
  .check(
    Schema.makeFilter((input) =>
      (input.nodes === undefined) === (input.question === undefined)
        ? "create_task takes either nodes or a question."
        : undefined,
    ),
  )
  .annotate({ identifier: "CreateTaskInput" })
export type CreateTaskInput = Schema.Schema.Type<typeof CreateTaskInputSchema>

export const FOLDER_RESOLUTIONS_MAX = 500

export const FolderResolutionsSchema = Schema.Array(
  Schema.Struct({
    path: NonEmptyStringSchema,
    take: Schema.Literals(["task", "folder"]),
  }),
).check(Schema.isMaxLength(FOLDER_RESOLUTIONS_MAX))

export const TaskFilesToHandSchema = Schema.Array(
  Schema.Struct({
    path: NonEmptyStringSchema.check(Schema.makeFilter(taskFilePathIssue)),
    place: Schema.optional(NonEmptyStringSchema).annotate({
      description:
        "The place to hand it from, as the places tool names it; when omitted, the place where this Task last changed files is read first, and for a file in temporary/ your place in use.",
    }),
  }),
).check(Schema.isMaxLength(TASK_HANDED_FILE_PATHS_MAX))

export const UpdateTaskInputSchema = Schema.Struct({
  action: UpdateTaskActionSchema.annotate({
    description:
      "What to do to the task, each action as the tool describes it.",
  }),
  taskId: Schema.optional(NonEmptyStringSchema).annotate({
    description: "The task, by id or short id; yourself when omitted.",
  }),
  text: Schema.optional(NonEmptyStringSchema).annotate({
    description: "message: what to say; not needed with forward.",
  }),
  key: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "message: your own key for this message, such as the id of the delivery it carries: the same key from the same Task says it once, however often the call is made. A closed task refuses the message with task_settled. remove_trigger: the key of the trigger to remove.",
  }),
  trigger: Schema.optional(UpdateTaskTriggerSchema).annotate({
    description:
      "add_trigger: the trigger, as create_task's triggers take one. On a Task that is not standing it is a wait: the Task's turn ends waiting, and the first trigger to fire, or the earliest expiresAt, wakes it once and closes its triggers; add the wait, then check the real state once, since the event may already have happened. On a standing Task each event runs it, after the person allows it.",
  }),
  files: Schema.optional(TaskFilesToHandSchema).annotate({
    description:
      "message: files to hand with the message, by path relative to your Task folder, such as folder/a.txt or temporary/a.txt, or by the full path you see. Each appears in the task's .outer/files/.",
  }),
  forward: Schema.optional(ForwardedMessageIdsSchema).annotate({
    description:
      "message: the person's own messages to forward, by the Message id shown with each, up to 8 from your own conversation. Each reaches the task as the person's own message, word for word with its files, and text, when you give it, is your note beneath it in the same message: only what their words do not say, never a retelling.",
  }),
  runsAs: Schema.optional(TaskRunsAsSchema).annotate({
    description:
      'message: "sender" sends text as the own turn of the sender of the delivery your trigger Attempt started with, as they wrote it, to a Task that runs as that sender. Only a trigger Attempt may, and only for a sender who is an identity the Task\'s author linked.',
  }),
  whenBusy: Schema.optional(TaskWhenBusySchema),
  interrupt: Schema.optional(Schema.Boolean).annotate({
    description:
      "message: true stops a running Attempt of another Task before delivering this message so it starts a fresh Attempt with the message right away instead of waiting for an in-flight command or tool call to finish. Use when a running Task is stuck in a long command or dead wait that a normal steer cannot interrupt.",
  }),
  rebase: Schema.optional(Schema.Boolean).annotate({
    description:
      "message: true asks a Task below you whose changes clash with its Folder to pull, with text as the precise note: it pulls the Folder's newer work into its working copy, settles what clashes and merges again; nothing of its work is thrown away.",
  }),
  reason: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "stop and cancel: why, recorded. In a Space conversation, a person's message lets you stop or cancel any Task in this Space's subtree it asks about (never the Task answering now); otherwise only Tasks your author also authored. Refused while a newer message from the person is waiting unread: read it first.",
  }),
  port: Schema.optional(TaskPortNumberSchema).annotate({
    description:
      "open_port and close_port: the port the server listens on inside its place.",
  }),
  web: Schema.optional(Schema.Boolean).annotate({
    description:
      "open_port: true when the port serves a web page, false for anything else that listens.",
  }),
  place: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "open_port and close_port: the place the server runs in, by name; the task's place in use when omitted.",
  }),
  waitSeconds: Schema.optional(TaskPortWaitSecondsSchema).annotate({
    description:
      "open_port: seconds to wait (up to 300) for the port to start listening; returns immediately once something listens or if the target Task stops, fails or ends, so you never have to poll a port in a shell command.",
  }),
  answer: Schema.optional(GatewayRecordSchema).annotate({
    description:
      'settle a question task. A question a Task below you asked upward: answer it yourself with {"values": {<field id>: <value>}}, where a choice\'s value is a list of its option ids and a text\'s value is a string. A question the person was asked: the answer they gave in their message; if several questions fit, ask which one is meant. An approval or a drafted change the person was asked, when their own message tells you to answer it: with personMessage, an approval as {"optionId": <one of its options>}, a drafted change as {"values": {<form field id>: <value>}} with only the fields they asked to change ({} submits it as drafted); Outer applies it as the person.',
  }),
  personMessage: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "settle with answer: the Message id of the person's own message, sent after the card, that tells you to answer it so, needed for an approval or a drafted change. Never for a message you read elsewhere.",
  }),
  discard: Schema.optional(Schema.Boolean).annotate({
    description:
      "settle: true drops any unmerged folder changes on the branch instead of refusing to settle, so you do not have to restore a copy that settlement is about to delete (for example after merging only a subset of files or making scratch edits). Still refuses while a merge waits to land.",
  }),
}).annotate({ identifier: "UpdateTaskInput" })
export type UpdateTaskInput = Schema.Schema.Type<typeof UpdateTaskInputSchema>

export const TaskFilesActionSchema = Schema.Literals([
  "read",
  "list",
  "search",
  "checkout",
  "sync",
  "fetch",
  "pull",
  "merge",
  "restore",
  "save",
  "versions",
  "drop",
  "write",
  "edit",
  "remove",
])
export type TaskFilesAction = Schema.Schema.Type<typeof TaskFilesActionSchema>

export const TASK_FILES_READ_LINES_MAX = 2000
export const TASK_FILES_WRITE_BYTES_MAX = 4_194_304
export const TASK_FILES_CHECKOUT_FOLDERS_MAX = 64

export const TASK_FILES_CHECKOUT_ALL = "all" as const

export const TaskFilesCheckoutFoldersSchema = Schema.Union([
  Schema.Literal(TASK_FILES_CHECKOUT_ALL),
  Schema.Array(NonEmptyStringSchema).check(
    Schema.isMaxLength(TASK_FILES_CHECKOUT_FOLDERS_MAX),
  ),
])

export const TaskFilesInputSchema = Schema.Struct({
  action: TaskFilesActionSchema.annotate({
    description:
      "What to do with the files, each action as the tool describes it.",
  }),
  path: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "read, list, search, write, edit and remove: the file or folder. A Folder's files are under its name, and .outer/files holds the Task's own files, its skills and the files sent to it, which read, list and search look at with no checkout. read shows an image as an image. list and search take the whole Folder when omitted.",
  }),
  taskId: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "Another Task, by id or short id; yourself when omitted. read, list and search: any Task your person can see; merge and restore: a done Task below you; fetch: the Task whose branch to bring in; checkout: one of your person's Tasks in this Space whose branch to start from, so your files are its unmerged work.",
  }),
  paths: Schema.optional(
    Schema.Array(NonEmptyStringSchema).check(Schema.isMinLength(1)),
  ).annotate({
    description:
      'merge: the only files and folders to land, relative to your Task folder, such as ["app/src/one.ts"]; the rest stays on your branch, unmerged. restore: the files and folders to take back, a Folder\'s name for the whole Folder, or ["all"] for every Folder; a whole Folder goes back with its commits of your own and its repository\'s HEAD or @.',
  }),
  to: Schema.optional(
    Schema.Union([
      Schema.Literal("base"),
      Schema.String.check(Schema.isPattern(/^v[1-9][0-9]{0,8}$/u)),
    ]),
  ).annotate({
    description:
      'restore: where to take the changes back to: "base", the Folder\'s version your branch was made on or last pulled, or one of your branch\'s versions by its name, such as "v3", which versions lists. A whole Folder goes back to that version with its base; a file you name gets your change to it as it was then laid on the Folder as it is now, or the Folder\'s if you had not changed it then. Before it changes anything, restore saves what it replaces as a new version, so it can be undone.',
  }),
  note: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      'save: a few words on what this version holds, such as "tests pass, before refactor".',
  }),
  version: Schema.optional(
    Schema.String.check(Schema.isPattern(/^v[1-9][0-9]{0,8}$/u)),
  ).annotate({
    description:
      'checkout and fetch, with taskId: one of that Task\'s versions to start from or bring in, such as "v3", which task_files versions with that taskId lists; its branch as it is now when omitted.',
  }),
  origin: Schema.optional(Schema.Boolean).annotate({
    description:
      "read, list and search: true looks at the Folder alone, as it is now, without the Task's changes.",
  }),
  place: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "checkout: the place to make the working copy in, by name; your place in use when omitted. A place that is off is refused: write with task_files, or check out somewhere else.",
  }),
  directory: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "checkout: a new or empty directory in that place, absolute or relative to the folder your tools start in, where your files also appear: a second way in to the same working copy, not a second copy.",
  }),
  folders: Schema.optional(TaskFilesCheckoutFoldersSchema).annotate({
    description:
      'checkout: what to check out, which every checkout says: your Folders by name and folders inside one, relative to your Task folder, such as ["folder", "app/products/web"], or "all" for every Folder. A folder inside a Folder comes with the files directly in the folders above it, and the rest of that Folder is left out. [] brings only .outer/files. A later checkout brings more and never removes any. save and versions: the Folders, by name, whose branch to save or list; every Folder you have a branch of when omitted. drop: the Folders, by name, whose branch of yours to delete for good, its changes, versions and working copies in every place; restore to "base" instead keeps a version to come back to.',
  }),
  leaveOut: Schema.optional(
    Schema.Array(NonEmptyStringSchema).check(
      Schema.isMaxLength(TASK_FILES_CHECKOUT_FOLDERS_MAX),
    ),
  ).annotate({
    description:
      "checkout: folders to leave out of what folders names, relative to your Task folder, such as [\"app/products/mobile\"]; the Space's folder keeps them. What is left out is what is there at that checkout: a folder the Space's folder gains later comes in with task_files pull.",
  }),
  checkout: Schema.optional(TaskFilesCheckoutFoldersSchema).annotate({
    description:
      "write: checks these out first, as checkout's folders does, in your place in use, and then writes there; leave it out to write to your branch with no checkout.",
  }),
  pattern: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "search: a regular expression matched against each line of the folder's text files.",
  }),
  glob: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      'list and search: only paths matching this pattern, as a .gitignore line matches them, such as "*.ts" or "src/**/*.md". list with glob lists every folder below path.',
  }),
  offset: Schema.optional(PositiveIntegerSchema).annotate({
    description: "read: the first line to read, from 1.",
  }),
  limit: Schema.optional(PositiveIntegerSchema).annotate({
    description: `read: how many lines to read, up to ${TASK_FILES_READ_LINES_MAX}.`,
  }),
  preview: Schema.optional(Schema.Boolean).annotate({
    description:
      "merge: true merges nothing: it tries a done Task's merge, or returns each file yours would land now with its diff, also written to a .diff file under .outer/files/. It takes paths and options too.",
  }),
  resolve: Schema.optional(FolderResolutionsSchema).annotate({
    description:
      'merge a Task that is done: settle clashing paths, relative to your Task folder, by taking its file ("task") or the folder\'s ("folder"). pull: the same for paths changed in your copy and in the folder; name every one pull told you, since it writes nothing until all are settled.',
  }),
  from: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "sync: the place whose changes to take, by name; your place in use when omitted. What a command changes comes back by itself when it ends; sync takes what a process still running there changed since, such as a dev server's output, and names any path that changed both there and in your working copy, which it leaves as your working copy has it.",
  }),
  text: Schema.optional(Schema.String).annotate({
    description: `write: the file's whole new text, up to ${TASK_FILES_WRITE_BYTES_MAX / 1_048_576} MiB. Folders it needs are made.`,
  }),
  old: Schema.optional(Schema.NonEmptyString).annotate({
    description:
      "edit: the exact text to replace, matching once in the file unless all is true; whitespace counts.",
  }),
  new: Schema.optional(Schema.String).annotate({
    description: "edit: the text to put in its place.",
  }),
  all: Schema.optional(Schema.Boolean).annotate({
    description: "edit: true replaces every match of old.",
  }),
  options: Schema.optional(
    Schema.Record(Schema.String, NonEmptyStringSchema),
  ).annotate({
    description:
      'checkout: {"branch": <name>}, a Git branch or a Jujutsu bookmark, starts your own branch from that line\'s latest commit, and your merge goes back there; pull and fetch take that line instead of the folder\'s own; drop deletes it. merge: {"to": "folder"} lands on the Folder instead of where your checkout started; {"message"} is the commit message, a Jujutsu change\'s description, and a managed folder does not keep it; {"branch"} puts the changes on that line and leaves the folder\'s own as it is, and the result names the commit, so you can push it and open a pull request with bash; {"rebased": "true"} lands a copy that rewrote the folder\'s commits. Options go only to the folders that take them.',
  }),
}).annotate({ identifier: "TaskFilesInput" })
export type TaskFilesInput = Schema.Schema.Type<typeof TaskFilesInputSchema>

export const ReadTaskInputSchema = Schema.Struct({
  taskId: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "The task to read, by id or short id; yourself when omitted. Another task is readable by its id when your person can see it, in any of their Spaces or a Space shared with them, and by its short id when it belongs to the same person in this Space.",
  }),
  cursor: Schema.optional(Schema.NullOr(NonEmptyStringSchema)).annotate({
    description:
      "The nextCursor of the previous page, to read the task's next page of entries.",
  }),
  limit: Schema.optional(PositiveIntegerSchema).annotate({
    description: "How many entries one page holds; 50 when omitted.",
  }),
  releaseRef: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "Read a dependency result you received by reference instead of the task, one page at a time: pass each page's nextOffset as offset until nextOffset is null.",
  }),
  value: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "With releaseRef, the name of one of the result's stored values, to read that value's JSON text the same way.",
  }),
  offset: Schema.optional(NonNegativeIntegerSchema).annotate({
    description: "With releaseRef or transcript, where the page starts.",
  }),
  transcript: Schema.optional(Schema.Boolean).annotate({
    description: "Read what the task did, a window at a time.",
  }),
  around: Schema.optional(NonNegativeIntegerSchema).annotate({
    description:
      "Read the transcript window centred on this position, from search_history or query_history.",
  }),
}).annotate({ identifier: "ReadTaskInput" })
export type ReadTaskInput = Schema.Schema.Type<typeof ReadTaskInputSchema>

const HistorySpacesSchema = Schema.Array(NonEmptyStringSchema).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
)

export const HistoryEntryKindSchema = Schema.Literals([
  "turn",
  "message",
  "reply",
  "tool",
])

export const SearchHistoryInputSchema = Schema.Struct({
  query: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(500),
  ).annotate({
    description: 'Words that must all appear; "quoted words" as a phrase.',
  }),
  spaces: Schema.optional(HistorySpacesSchema).annotate({
    description: "Space ids or slugs; every Space you can read when omitted.",
  }),
  taskId: Schema.optional(NonEmptyStringSchema),
  kinds: Schema.optional(
    Schema.Array(HistoryEntryKindSchema).check(Schema.isMinLength(1)),
  ),
  after: Schema.optional(NonEmptyStringSchema).annotate({
    description: "ISO time; entries at or after it.",
  }),
  before: Schema.optional(NonEmptyStringSchema).annotate({
    description: "ISO time; entries before it.",
  }),
  limit: Schema.optional(
    PositiveIntegerSchema.check(Schema.isLessThanOrEqualTo(50)),
  ),
}).annotate({ identifier: "SearchHistoryInput" })
export type SearchHistoryInput = Schema.Schema.Type<
  typeof SearchHistoryInputSchema
>

export const QueryHistoryInputSchema = Schema.Struct({
  sql: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20_000)),
  spaces: Schema.optional(HistorySpacesSchema).annotate({
    description: "Space ids or slugs to read; this Space when omitted.",
  }),
}).annotate({ identifier: "QueryHistoryInput" })
export type QueryHistoryInput = Schema.Schema.Type<
  typeof QueryHistoryInputSchema
>

export const ReadTaskPageSchema = Schema.Struct({
  nextCursor: Schema.NullOr(NonEmptyStringSchema),
  snapshotRevision: GatewayContentAddressSchema,
})

export const ReadTaskEntrySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("message"),
    direction: Schema.Literals(["received", "sent"]),
    messageId: NonEmptyStringSchema,
    sentAt: NonEmptyStringSchema,
    text: Schema.String,
    files: Schema.optional(Schema.Array(StoredMessageFileSchema)).annotate({
      description:
        "The files the message carries. send_message attaches one to your own message by {task, file}: this Task's id and the file's sha256.",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("dependency"),
    taskId: TaskIdSchema,
    releaseRef: Schema.optional(NonEmptyStringSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("settlement"),
    entryRef: NonEmptyStringSchema,
    status: NonEmptyStringSchema,
    settlementRef: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("evidence"),
    evidenceId: EvidenceIdSchema,
    evidenceKind: NonEmptyStringSchema,
    contentAddress: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder_version"),
    folderRef: NonEmptyStringSchema,
    version: NonEmptyStringSchema,
    contentAddress: GatewayContentAddressSchema,
  }),
])
export type ReadTaskEntry = Schema.Schema.Type<typeof ReadTaskEntrySchema>

export const ReadTaskRunningToolCallSchema = Schema.Struct({
  name: NonEmptyStringSchema,
  startedAt: NonEmptyStringSchema,
  input: Schema.NullOr(Schema.String),
})

export const ReadTaskOutputSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("task"),
    taskRef: TaskRefSchema,
    shortId: TaskShortIdSchema,
    title: Schema.optional(NonEmptyStringSchema),
    status: NonEmptyStringSchema,
    away: Schema.optional(TaskAwaySchema),
    waiting: Schema.optional(TaskAttemptWaitingSchema).annotate({
      description:
        "Why the task's running Attempt is waiting, such as on its VM or its computer; absent while it is not waiting.",
    }),
    goal: GoalContentSchema,
    goalRevision: NonNegativeIntegerSchema,
    entries: Schema.Array(ReadTaskEntrySchema),
    handles: Schema.optional(Schema.Array(TaskHandleSummarySchema)),
    page: ReadTaskPageSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("result"),
    taskId: TaskIdSchema,
    releaseRef: NonEmptyStringSchema,
    value: Schema.optional(NonEmptyStringSchema),
    text: Schema.String,
    offset: NonNegativeIntegerSchema,
    nextOffset: Schema.NullOr(NonNegativeIntegerSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("transcript"),
    taskRef: TaskRefSchema,
    shortId: TaskShortIdSchema,
    title: Schema.optional(NonEmptyStringSchema),
    status: NonEmptyStringSchema,
    away: Schema.optional(TaskAwaySchema),
    waiting: Schema.optional(TaskAttemptWaitingSchema).annotate({
      description:
        "Why the task's running Attempt is waiting, such as on its VM or its computer; absent while it is not waiting.",
    }),
    running: Schema.Array(ReadTaskRunningToolCallSchema),
    text: Schema.String,
    length: NonNegativeIntegerSchema,
    offset: NonNegativeIntegerSchema,
    previousOffset: Schema.NullOr(NonNegativeIntegerSchema),
    nextOffset: Schema.NullOr(NonNegativeIntegerSchema),
  }),
]).annotate({ identifier: "ReadTaskOutput" })
export type ReadTaskOutput = Schema.Schema.Type<typeof ReadTaskOutputSchema>

const YieldTimeSchema = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
const OutputTokensSchema = Schema.Int.check(Schema.isGreaterThan(0))

export const ExecCommandInputSchema = Schema.Struct({
  cmd: Schema.Trim.check(Schema.isMinLength(1)).annotate({
    description: "Shell command to execute.",
  }),
  workdir: Schema.optional(Schema.NonEmptyString).annotate({
    description:
      "Working directory for the command. Defaults to the folder where the reviewed Task's commands run.",
  }),
  yield_time_ms: Schema.optional(YieldTimeSchema).annotate({
    description:
      "Wait before yielding output. Defaults to 10000 ms; effective range is 250-30000 ms.",
  }),
  max_output_tokens: Schema.optional(OutputTokensSchema).annotate({
    description: "Output token budget. Defaults to 10000 tokens.",
  }),
})

export const WriteStdinInputSchema = Schema.Struct({
  session_id: Schema.Int.annotate({
    description: "Identifier of the running exec_command session.",
  }),
  chars: Schema.optional(Schema.String).annotate({
    description:
      "Bytes to write to stdin. Defaults to empty, which polls without writing.",
  }),
  yield_time_ms: Schema.optional(YieldTimeSchema).annotate({
    description:
      "Wait before yielding output. Non-empty writes default to 250 ms and cap at 30000 ms; empty polls wait 5000-300000 ms by default.",
  }),
  max_output_tokens: Schema.optional(OutputTokensSchema).annotate({
    description: "Output token budget. Defaults to 10000 tokens.",
  }),
})

export const ViewImageInputSchema = Schema.Struct({
  path: Schema.NonEmptyString.annotate({
    description:
      "Path of an image file in the reviewed Task's place, absolute or relative to the folder where its commands run.",
  }),
})

export const ReviewerToolInputSchemas = {
  [ReviewerToolNames.execCommand]: ExecCommandInputSchema,
  [ReviewerToolNames.writeStdin]: WriteStdinInputSchema,
  [ReviewerToolNames.viewImage]: ViewImageInputSchema,
} as const satisfies Record<ReviewerToolName, Schema.Top>

export const OuterTaskToolInputSchemas = {
  [OuterTaskToolNames.createTask]: CreateTaskInputSchema,
  [OuterTaskToolNames.updateTask]: UpdateTaskInputSchema,
  [OuterTaskToolNames.taskFiles]: TaskFilesInputSchema,
  [OuterTaskToolNames.searchTasks]: SpaceSubtreeSearchInputSchema,
  [OuterTaskToolNames.readTask]: ReadTaskInputSchema,
  [OuterTaskToolNames.searchHistory]: SearchHistoryInputSchema,
  [OuterTaskToolNames.queryHistory]: QueryHistoryInputSchema,
  [OuterTaskToolNames.sendMessage]: MessageSendInputSchema,
  [OuterTaskToolNames.react]: MessageReactInputSchema,
  request_location: RequestLocationInputSchema,
  [OuterTaskToolNames.draftConfig]: DraftConfigInputSchema,
  [OuterTaskToolNames.raise]: RaiseInputSchema,
  [OuterTaskToolNames.places]: PlacesToolInputSchema,
  [OuterTaskToolNames.models]: ModelsToolInputSchema,
  [OuterTaskToolNames.spaces]: SpacesToolInputSchema,
} as const satisfies Record<OuterTaskToolName, Schema.Top>

type JsonObject = { readonly [key: string]: GatewayJsonValue }

const isJsonObject = (node: GatewayJsonValue): node is JsonObject =>
  typeof node === "object" && node !== null && !Array.isArray(node)

const isNullOnly = (branch: GatewayJsonValue) =>
  isJsonObject(branch) &&
  branch.type === "null" &&
  Object.keys(branch).length === 1

function withoutNullBranch(property: GatewayJsonValue): GatewayJsonValue {
  if (!isJsonObject(property)) return property
  const anyOf = property.anyOf
  if (!Array.isArray(anyOf)) return property
  const branches: ReadonlyArray<GatewayJsonValue> = anyOf.filter(
    (branch: GatewayJsonValue) => !isNullOnly(branch),
  )
  if (branches.length === anyOf.length) return property
  const { anyOf: _anyOf, ...rest } = property
  const [only] = branches
  return branches.length === 1 && only !== undefined && isJsonObject(only)
    ? { ...only, ...rest }
    : { ...rest, anyOf: branches }
}

function optionalWithoutNull(node: GatewayJsonValue): GatewayJsonValue {
  if (Array.isArray(node))
    return node.map((item: GatewayJsonValue) => optionalWithoutNull(item))
  if (!isJsonObject(node)) return node
  const mapped: JsonObject = Object.fromEntries(
    Object.entries(node).map(([key, value]) => [
      key,
      optionalWithoutNull(value),
    ]),
  )
  const properties = mapped.properties
  if (properties === undefined || !isJsonObject(properties)) return mapped
  const required = new Set(
    Array.isArray(mapped.required) ? mapped.required : [],
  )
  return {
    ...mapped,
    properties: Object.fromEntries(
      Object.entries(properties).map(([key, property]) => [
        key,
        required.has(key) ? property : withoutNullBranch(property),
      ]),
    ),
  }
}

const DEFINITION_REF_PREFIX = "#/$defs/"

function withDefinitionsInlined(
  node: GatewayJsonValue,
  definitions: JsonObject,
  expanding: ReadonlyArray<string>,
): GatewayJsonValue {
  if (Array.isArray(node))
    return node.map((item: GatewayJsonValue) =>
      withDefinitionsInlined(item, definitions, expanding),
    )
  if (!isJsonObject(node)) return node
  const { $ref: ref, ...siblings } = node
  const inlinedSiblings: JsonObject = Object.fromEntries(
    Object.entries(siblings).flatMap(([key, value]) =>
      key === "additionalProperties" && value === false
        ? []
        : [[key, withDefinitionsInlined(value, definitions, expanding)]],
    ),
  )
  if (typeof ref !== "string" || !ref.startsWith(DEFINITION_REF_PREFIX))
    return ref === undefined
      ? inlinedSiblings
      : { $ref: ref, ...inlinedSiblings }
  const name = ref.slice(DEFINITION_REF_PREFIX.length)
  const definition = definitions[name]
  if (definition === undefined || expanding.includes(name))
    throw new Error(
      `A published tool input schema is recursive or names a missing definition at ${[...expanding, name].join(" > ")}.`,
    )
  const inlined = withDefinitionsInlined(definition, definitions, [
    ...expanding,
    name,
  ])
  return isJsonObject(inlined) ? { ...inlined, ...inlinedSiblings } : inlined
}

export function publishedToolInputJsonSchema(schema: Schema.Top) {
  const document = Schema.toJsonSchemaDocument(schema)
  const definitions = Schema.decodeUnknownSync(GatewayJsonValueSchema)(
    document.definitions,
  )
  const published = optionalWithoutNull(
    withDefinitionsInlined(
      Schema.decodeUnknownSync(GatewayJsonValueSchema)(document.schema),
      isJsonObject(definitions) ? definitions : {},
      [],
    ),
  )
  if (!isJsonObject(published)) return {}
  const { description: _description, ...withoutToolDescription } = published
  return withoutToolDescription
}

const CREATE_TASK_UNPUBLISHED_NODE_FIELDS = new Set([
  "executionSelection",
  "checkout",
  "replyOnly",
])

const CREATE_TASK_PUBLISHED_NODE_DESCRIPTIONS = new Map([
  ["tools", TASK_TOOLS_DESCRIPTION],
  ["folder", TASK_START_FOLDER_DESCRIPTION],
  ["cwd", TASK_CWD_DESCRIPTION],
  [
    "title",
    "The Task's name in the conversation and task lists: a few plain words, such as \"Trace the model change\"; the goal's first line when omitted.",
  ],
  [
    "statusLine",
    'What the Task is doing, shown under the conversation\'s name while it runs: one emoji, a space and one or two words, such as "🔎 Tracing models". Any other shape is dropped.',
  ],
  [
    "place",
    'Where the Task\'s commands and tools act when a call names no place: a place\'s name, such as "local-computer-sandboxed" or "firecracker@omarchy", or several in order, of which it uses the first that is up, or one VM by its own name as places lists it, such as "firecracker@omarchy:vm-3k9", which the Task then holds for its life. Starting the Task is a places use of it. "<place>:parent", such as "local-computer-sandboxed:parent", makes your own child that works in your working copy and your VM in that place, sees your unmerged edits, ends with you and lands nothing itself. Omitted, the Space\'s own list, never your place in use: give place whenever the Task should work somewhere.',
  ],
  [
    "detached",
    "A child that outlives its parent's settlement: the parent does not wait on it and its settlement does not reach it, while its cancel and stop do. A recurring Task (standing, with triggers) is detached unless this is false or parentWaits is true, either of which keeps its creator waiting, woken by every run's result at the cost of a model turn each time.",
  ],
])

const CREATE_TASK_PUBLISHED_CALL_DESCRIPTIONS = new Map([
  [
    "key",
    "Optional name the creator gives this call: a later call from the same creator with the same key, like a repeated call, returns the Tasks it already created instead of creating them again.",
  ],
  [
    "roots",
    'Use roots for what the person keeps whatever happens, such as a schedule or a server they asked for: each top node becomes a new root Task of the Space, attached to nothing, since a child of yours, detached or not, ends when you are canceled. A new root still reports to you: a run of it that fails reaches you first while you are open; resultsTo "conversation" has each run wake the conversation, and send_message from its program to {"kind": "conversation", "taskId": "$conversation"} reaches the agent of the conversation, which tells the person.',
  ],
])

const UPDATE_TASK_PUBLISHED_DESCRIPTIONS = new Map([
  [
    "whenBusy",
    'When a message to a running Task is taken: "steer" (the default) steers the running Attempt; "followUp" is recorded at once and read by the next Attempt, which starts when this one ends, and the Task does not settle while one is unread; "reject" refuses it with task_busy and records nothing. A Task that is not running takes any of them at once.',
  ],
])

const DRAFT_CONFIG_PUBLISHED_DESCRIPTIONS = new Map([
  [
    "subject",
    "What is changed: space (create a Space, change its name, avatar or accent color, or delete it with everything in it; the name the person calls you by is their Main Space's name, so renaming you is space update on that Space), space_agents (which agent a Space uses), agent (a set of harnesses and default, approval and voice models Spaces share, with its label in the person's settings, which is never your name), folder, provider (disconnect a model provider), computer (remove one), device (connect a client, such as the person's phone, a browser or another app, or add another computer, by a one-time code the person makes on the form; kind client or computer picks which, and the person can switch), app (a plugin: add, remove, turn on or off in a Space, set up, copy to edit; call it a plugin, as the person sees it), plugin_account (a plugin's account, such as a model key or sign-in the person enters on the form; draft it before a card that needs it, which waits), place (add a place to a Space, such as a VM on one of the person's computers or another computer, or remove one; target is the Space), or network (turn a computer's network option on or off or change its settings, such as serving Outer at every address the computer has or joining the person's tailnet: target is the option and action update; once the person saves, the form follows the option until it is ready, shows them any sign-in it needs, which you never see, and answers with its addresses).",
  ],
  [
    "action",
    "create, update or delete: adding an account, a device or a plugin is create, and disconnecting or removing one is delete. edit_copy, for a plugin and a Space, before a Task changes it: the person makes a copy Tasks in that Space can edit, and the Space runs an edit once they approve it. attach or detach: a folder and a Space, installed plugins in a Space, to turn them on or off (every plugin in one draft, never one draft each), or a Space's place. connect gives a Space its own connection to an installed plugin's service, such as its own Slack bot: the form opens the service's setup page and the person pastes what it gives, which you never see; a plugin whose setup is an account takes only plugin_account create, never connect. link links the person's own account in a plugin's service, such as their Slack account, by the pairing code its bot sent them when they messaged it. grant asks macOS for an installed plugin's permissions on the person's Mac, such as Accessibility for Cua Computer Use: they press Grant in the Outer app there.",
  ],
])

function withDescriptions(
  properties: JsonObject,
  descriptions: ReadonlyMap<string, string>,
): JsonObject {
  return Object.fromEntries(
    Object.entries(properties).map(([field, fieldSchema]) => {
      const description = descriptions.get(field)
      return [
        field,
        description === undefined
          ? fieldSchema
          : { ...objectOf(fieldSchema), description },
      ]
    }),
  )
}

function objectOf(value: GatewayJsonValue | undefined): JsonObject {
  return value !== undefined && isJsonObject(value) ? value : {}
}

const OUTER_TOOL_HELP_FIELD = "help"

const TRIGGERS_HELP_TOPIC = "triggers"
const PORTS_HELP_TOPIC = "ports"

const TRIGGERS_WHEN =
  'Use triggers when the work should start later or again rather than now: at a time, every so often or on a cron schedule, when another Task settles, when a Folder changes, or on a plugin\'s, a webhook\'s or an MCP server\'s event. With standing true each event runs the Task again, as for a daily report or a reminder; on any other Task they are a wait: the Task starts when the first fires, or at the earliest expiresAt as expired, and they all close. create_task with {"help": "triggers"} gives how to write one, with an example of each kind.'

const PORTS_WHEN =
  'Use ports when the Task starts a server the person should use, such as a preview, a web app, a database or anything else that listens: each port opens for the person once the Task\'s place session is open, stays open while it is, a stop included, and closes with it. Send it in send_message\'s links, and the person opens it from any of their computers, their phone or a browser. Open one later with update_task open_port; a port of the Outer Gateway itself is never opened. create_task with {"help": "ports"} gives how to write one.'

const UPDATE_TASK_TRIGGER_WHEN =
  'add_trigger: a trigger for when you, or a Task below you, should wait for a time or for something to happen, such as another Task settling or a Folder changing, or run again each time it happens, as create_task\'s triggers take one. On a Task that is not standing it is a wait, which needs expiresAt unless it is a schedule: the Task\'s turn ends waiting, and the first trigger to fire, or the earliest expiresAt, wakes it once and closes its triggers; add the wait, then check the real state once, since the event may already have happened. On a standing Task each event runs it, after the person allows it. update_task with {"help": "triggers"} gives how to write one, with an example of each kind.'

const DRAFT_CONFIG_MORE_DESCRIPTION =
  "Further drafts sent with this one as one card the person pages through, such as each change that sets up a Space: each takes subject, action, target, values and note as this call does."

const DRAFT_CONFIG_VALUES_HELP = `${CONFIG_DRAFT_VALUES_DESCRIPTION} draft_config with {"help": "<subject>"} gives each of that subject's forms with what its fields take and an example.`

const TRIGGER_EXAMPLES = [
  [
    "a schedule once",
    {
      key: "call-reminder",
      source: {
        kind: "schedule",
        schedule: { kind: "once", at: "2026-12-04T09:00:00.000Z" },
        timezone: "Europe/London",
      },
    },
  ],
  [
    "a schedule every interval",
    {
      key: "check-hourly",
      source: {
        kind: "schedule",
        schedule: { kind: "interval", everyMs: 3_600_000 },
      },
    },
  ],
  [
    "a cron schedule",
    {
      key: "weekday-morning",
      source: {
        kind: "schedule",
        schedule: { kind: "cron", expression: "0 8 * * 1-5" },
        timezone: "America/New_York",
      },
    },
  ],
  [
    "another Task finishing",
    {
      key: "build-done",
      source: {
        kind: "task_settled",
        taskId: "3f2a",
        on: ["done", "stopped", "settled", "canceled"],
      },
      expiresAt: "2026-12-04T17:00:00.000Z",
    },
  ],
  [
    "a Folder changing",
    {
      key: "docs-changed",
      source: {
        kind: "folder_changed",
        folderId: "folder:docs",
        pathPrefix: "guides/",
      },
      expiresAt: "2026-12-04T17:00:00.000Z",
    },
  ],
  [
    "a plugin's event",
    {
      key: "boss-email",
      source: {
        kind: "source",
        bundle: "gmail",
        event: "message.received",
        prefilter: { from: "boss@example.com" },
      },
      expiresAt: "2026-12-04T17:00:00.000Z",
    },
  ],
  [
    "a webhook",
    {
      key: "deploy-hook",
      source: {
        kind: "source",
        bundle: "outer",
        event: "webhook.received",
        webhook: {
          computer: "computer_mac",
          route: { kind: "tailnet", url: "https://mac.example.ts.net" },
          authentication: {
            kind: "hmac_sha256",
            header: "x-signature",
            prefix: "sha256=",
            encoding: "hex",
          },
        },
      },
      expiresAt: "2026-12-04T17:00:00.000Z",
    },
  ],
  [
    "an MCP server's event",
    {
      key: "pr-merged",
      source: {
        kind: "source",
        bundle: "outer",
        event: "mcp.event",
        mcp: {
          server: "github",
          event: "pull_request.merged",
          arguments: { repository: "acme/app" },
        },
      },
      expiresAt: "2026-12-04T17:00:00.000Z",
    },
  ],
] as const

const PORT_EXAMPLES = [
  ["a web page", { port: 5173, web: true }],
  [
    "anything else that listens, in a named place",
    { port: 5432, web: false, place: "local-computer-sandboxed" },
  ],
] as const

const LARGEST_SAFE_INTEGER = 9_007_199_254_740_991

function childrenOf(node: JsonObject): ReadonlyArray<JsonObject> {
  return [
    ...Object.values(objectOf(node.properties)).map(objectOf),
    ...(node.items === undefined ? [] : [objectOf(node.items)]),
    ...(Array.isArray(node.anyOf) ? node.anyOf.map(objectOf) : []),
    ...(isJsonObject(node.additionalProperties ?? null)
      ? [objectOf(node.additionalProperties)]
      : []),
  ]
}

function described(node: JsonObject): boolean {
  return (
    typeof node.description === "string" || childrenOf(node).some(described)
  )
}

function leafWords(node: JsonObject): string {
  const limits = [
    typeof node.pattern === "string" ? `matching ${node.pattern}` : undefined,
    typeof node.maxLength === "number"
      ? `at most ${node.maxLength} characters`
      : undefined,
    typeof node.minimum === "number" &&
    Math.abs(node.minimum) !== LARGEST_SAFE_INTEGER
      ? `at least ${node.minimum}`
      : undefined,
    typeof node.maximum === "number" &&
    Math.abs(node.maximum) !== LARGEST_SAFE_INTEGER
      ? `at most ${node.maximum}`
      : undefined,
  ].filter((limit) => limit !== undefined)
  const kind =
    node.type === "integer"
      ? "whole number"
      : node.type === "boolean"
        ? "boolean"
        : node.type === "number"
          ? "number"
          : "text"
  return limits.length === 0 ? kind : `${kind} (${limits.join(", ")})`
}

function writtenForm(node: JsonObject, keysOnly: boolean): string {
  if (Array.isArray(node.enum))
    return node.enum.map((value) => JSON.stringify(value)).join(" | ")
  if (Array.isArray(node.anyOf))
    return node.anyOf
      .map((variant: GatewayJsonValue) =>
        writtenForm(objectOf(variant), keysOnly),
      )
      .join(" or ")
  if (node.type === "array")
    return `[${writtenForm(objectOf(node.items), keysOnly)}]`
  if (node.type !== "object") return leafWords(node)
  const properties = Object.entries(objectOf(node.properties))
  if (properties.length === 0)
    return isJsonObject(node.additionalProperties ?? null)
      ? `{<name>: ${writtenForm(objectOf(node.additionalProperties), keysOnly)}}`
      : "{...}"
  const required = new Set(Array.isArray(node.required) ? node.required : [])
  return `{${properties
    .map(([key, child]) => {
      const name = required.has(key) ? key : `${key}?`
      const object = objectOf(child)
      return keysOnly && described(object)
        ? name
        : `${name}: ${writtenForm(object, false)}`
    })
    .join(", ")}}`
}

function helpLinesOf(path: string, node: JsonObject): ReadonlyArray<string> {
  const description =
    typeof node.description === "string" ? ` ${node.description}` : ""
  const inner = node.type === "array" ? objectOf(node.items) : node
  const below = node.type === "array" ? `${path}[]` : path
  return [
    `${path}: ${writtenForm(node, true)}.${description}`,
    ...Object.entries(objectOf(inner.properties)).flatMap(([key, child]) => {
      const object = objectOf(child)
      return described(object) ? helpLinesOf(`${below}.${key}`, object) : []
    }),
  ]
}

function helpText(input: {
  readonly heading: string
  readonly field: string
  readonly schema: GatewayJsonValue | undefined
  readonly examples: ReadonlyArray<readonly [string, unknown]>
}) {
  return [
    input.heading,
    ...helpLinesOf(input.field, objectOf(input.schema)),
    "One example of each kind:",
    ...input.examples.map(
      ([kind, example]) => `- ${kind}: ${JSON.stringify(example)}`,
    ),
  ].join("\n")
}

function createTaskNodeJsonProperties(): JsonObject {
  const full = publishedToolInputJsonSchema(CreateTaskInputSchema)
  return objectOf(
    objectOf(objectOf(objectOf(full.properties).nodes).items).properties,
  )
}

function triggersHelp() {
  return helpText({
    heading:
      "How to write create_task's triggers, each a trigger as update_task's add_trigger takes it, from the schema Outer checks a call against:",
    field: "triggers",
    schema: createTaskNodeJsonProperties().triggers,
    examples: TRIGGER_EXAMPLES,
  })
}

function portsHelp() {
  return helpText({
    heading:
      "How to write create_task's ports, from the schema Outer checks a call against:",
    field: "ports",
    schema: createTaskNodeJsonProperties().ports,
    examples: PORT_EXAMPLES,
  })
}

const OUTER_TOOL_HELP = {
  [OuterTaskToolNames.createTask]: new Map<string, () => string>([
    [TRIGGERS_HELP_TOPIC, triggersHelp],
    [PORTS_HELP_TOPIC, portsHelp],
  ]),
  [OuterTaskToolNames.updateTask]: new Map<string, () => string>([
    [TRIGGERS_HELP_TOPIC, triggersHelp],
  ]),
  [OuterTaskToolNames.draftConfig]: new Map<string, () => string>(
    CONFIG_DRAFT_HELP_SUBJECTS.map((subject) => [
      subject,
      () => configDraftSubjectHelp(subject),
    ]),
  ),
} satisfies Partial<
  Record<OuterTaskToolName, ReadonlyMap<string, () => string>>
>

function helpTopicsOf(tool: string) {
  return Object.entries(OUTER_TOOL_HELP).find(([name]) => name === tool)?.[1]
}

const HelpCallSchema = Schema.Struct({ help: Schema.Unknown })

export type OuterToolHelpAnswer =
  | { readonly kind: "not_help" }
  | { readonly kind: "answer"; readonly text: string }
  | { readonly kind: "unknown_topic"; readonly text: string }

export function outerToolHelpAnswer(
  tool: string,
  input: AttemptStartInput["input"],
): OuterToolHelpAnswer {
  const topics = helpTopicsOf(tool)
  const asked = Schema.decodeUnknownOption(HelpCallSchema)(input)
  if (
    topics === undefined ||
    Option.isNone(asked) ||
    asked.value.help === undefined
  )
    return { kind: "not_help" }
  const topic = asked.value.help
  const answer = typeof topic === "string" ? topics.get(topic) : undefined
  return answer === undefined
    ? {
        kind: "unknown_topic",
        text: `help_topic_unknown: ${tool}'s help takes one of ${[...topics.keys()].map((name) => JSON.stringify(name)).join(", ")}, not ${JSON.stringify(topic)}. Nothing was done.`,
      }
    : { kind: "answer", text: answer() }
}

export function checkedOuterToolHelpExamples() {
  for (const [kind, example] of TRIGGER_EXAMPLES)
    if (
      Option.isNone(
        Schema.decodeUnknownOption(UpdateTaskTriggerSchema)(example),
      )
    )
      throw new Error(
        `The triggers help example for ${kind} no longer matches the trigger schema.`,
      )
  for (const [kind, example] of PORT_EXAMPLES)
    if (Option.isNone(Schema.decodeUnknownOption(TaskPortSchema)(example)))
      throw new Error(
        `The ports help example for ${kind} no longer matches the port schema.`,
      )
}

function helpProperty(tool: OuterTaskToolName, description: string) {
  return {
    type: "string",
    enum: [...(helpTopicsOf(tool)?.keys() ?? [])],
    description,
  }
}

function withField(
  properties: JsonObject,
  field: string,
  published: (fieldSchema: JsonObject) => JsonObject,
): JsonObject {
  return Object.fromEntries(
    Object.entries(properties).map(([key, fieldSchema]) => [
      key,
      key === field ? published(objectOf(fieldSchema)) : fieldSchema,
    ]),
  )
}

function movedBehindHelp(description: string) {
  return (fieldSchema: JsonObject) =>
    Object.fromEntries([
      ...(typeof fieldSchema.type === "string"
        ? [["type", fieldSchema.type] as const]
        : []),
      ["description", description] as const,
    ])
}

export function publishedCreateTaskInputJsonSchema() {
  const full = publishedToolInputJsonSchema(CreateTaskInputSchema)
  const properties = objectOf(full.properties)
  const nodes = objectOf(properties.nodes)
  const items = objectOf(nodes.items)
  const nodeProperties = withDescriptions(
    Object.fromEntries(
      Object.entries(objectOf(items.properties)).filter(
        ([field]) => !CREATE_TASK_UNPUBLISHED_NODE_FIELDS.has(field),
      ),
    ),
    CREATE_TASK_PUBLISHED_NODE_DESCRIPTIONS,
  )
  return {
    ...full,
    properties: {
      ...withDescriptions(properties, CREATE_TASK_PUBLISHED_CALL_DESCRIPTIONS),
      nodes: {
        ...nodes,
        items: {
          ...items,
          properties: withField(
            withField(
              nodeProperties,
              "triggers",
              movedBehindHelp(TRIGGERS_WHEN),
            ),
            "ports",
            movedBehindHelp(PORTS_WHEN),
          ),
        },
      },
      [OUTER_TOOL_HELP_FIELD]: helpProperty(
        OuterTaskToolNames.createTask,
        "Instead of creating anything, answers how to write that option, with an example of each kind; given help, the call does nothing else.",
      ),
    },
  }
}

export function publishedUpdateTaskInputJsonSchema() {
  const full = publishedToolInputJsonSchema(UpdateTaskInputSchema)
  return {
    ...full,
    properties: {
      ...withField(
        withDescriptions(
          objectOf(full.properties),
          UPDATE_TASK_PUBLISHED_DESCRIPTIONS,
        ),
        "trigger",
        movedBehindHelp(UPDATE_TASK_TRIGGER_WHEN),
      ),
      [OUTER_TOOL_HELP_FIELD]: helpProperty(
        OuterTaskToolNames.updateTask,
        "Instead of acting, answers how to write that option, with an example of each kind; given help, the call does nothing else.",
      ),
    },
  }
}

export function publishedDraftConfigInputJsonSchema() {
  const full = publishedToolInputJsonSchema(DraftConfigInputSchema)
  return {
    ...full,
    properties: {
      ...withField(
        withField(
          withDescriptions(
            objectOf(full.properties),
            DRAFT_CONFIG_PUBLISHED_DESCRIPTIONS,
          ),
          "more",
          movedBehindHelp(DRAFT_CONFIG_MORE_DESCRIPTION),
        ),
        "values",
        (fieldSchema) => ({
          ...fieldSchema,
          description: DRAFT_CONFIG_VALUES_HELP,
        }),
      ),
      [OUTER_TOOL_HELP_FIELD]: helpProperty(
        OuterTaskToolNames.draftConfig,
        "Instead of drafting, answers that subject's forms: each action's target and values, what each field takes and an example; given help, the call does nothing else.",
      ),
    },
  }
}

const REFUSAL_HELP_AT = {
  [OuterTaskToolNames.createTask]: [
    [/^\s*at \["nodes"\]\[\d+\]\["triggers"\]/mu, triggersHelp],
    [/^\s*at \["nodes"\]\[\d+\]\["ports"\]/mu, portsHelp],
  ],
  [OuterTaskToolNames.updateTask]: [[/^\s*at \["trigger"\]/mu, triggersHelp]],
} satisfies Partial<
  Record<OuterTaskToolName, ReadonlyArray<readonly [RegExp, () => string]>>
>

export function explainedToolRefusal(
  tool: OuterTaskToolName,
  message: string,
): string {
  const taught = (
    Object.entries(REFUSAL_HELP_AT).find(([name]) => name === tool)?.[1] ?? []
  ).flatMap(([at, help]) => (at.test(message) ? [help()] : []))
  return [message, ...taught].join("\n")
}

export function explainedDraftConfigRefusal(
  message: string,
  subject: string | undefined,
): string {
  const known = CONFIG_DRAFT_HELP_SUBJECTS.find(
    (candidate) => candidate === subject,
  )
  return known === undefined
    ? message
    : `${message}\n${configDraftSubjectHelp(known)}`
}
