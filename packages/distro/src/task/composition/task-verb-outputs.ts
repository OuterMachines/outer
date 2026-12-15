import {
  MessageDestinationSchema,
  MessageReactionActionSchema,
} from "@outer/gate/contracts/message-send"
import { PlaceGpuIdSchema } from "@outer/gate/contracts/place-requirements"
import { ServedPortRefSchema } from "@outer/gate/contracts/served-port"
import { JoinedPlaceFactsSchema } from "@outer/gate/contracts/space-places"
import {
  SpaceSubtreeCommandReceiptSchema,
  SpaceSubtreeDelegationPendingSchema,
  SpaceSubtreeSearchResultSchema,
} from "@outer/gate/contracts/space-subtree-command"
import {
  TaskEvidenceRefSchema,
  TaskStatusSchema,
} from "@outer/gate/contracts/task"
import { OuterTaskToolNames } from "@outer/gate/contracts/task-tools"
import { Schema } from "effect"
import { TaskFilesOutputSchema } from "#outer/task/composition/task-files-output"

const HelpSchema = Schema.Struct({ summary: Schema.String })
const Strings = Schema.Array(Schema.String)
const Port = Schema.Struct({
  port: Schema.Struct({
    ...ServedPortRefSchema.fields,
    placeId: Schema.NullOr(Schema.String),
  }),
  web: Schema.Boolean,
  state: Schema.Literals(["open", "waiting", "closed"]),
})
const PortState = Schema.Struct({
  ...Port.fields,
  listening: Schema.NullOr(Schema.Boolean),
})
const PortResult = Schema.Struct({
  ...PortState.fields,
  taskStatus: Schema.optionalKey(TaskStatusSchema),
  taskSummary: Schema.optionalKey(Schema.String),
  timedOut: Schema.optionalKey(Schema.Literal(true)),
})
export type PortOutput = typeof PortResult.Type

const Created = Schema.Struct({
  key: Schema.String,
  taskId: Schema.String,
  parentTaskId: Schema.String,
  runsOn: Schema.String,
})
export type CreatedTask = typeof Created.Type

const CreateTaskOutputSchema = Schema.Union([
  Schema.Struct({
    created: Schema.Array(Created),
    ports: Schema.optionalKey(Schema.Array(PortState)),
  }),
  Schema.Struct({
    created: SpaceSubtreeCommandReceiptSchema.fields.created,
  }),
  Schema.Struct({ requestId: Schema.String, admitted: Schema.Literal(false) }),
  Schema.Struct({
    kind: Schema.Literal("request_input_admitted"),
    interactionId: Schema.String,
    requestTaskId: Schema.String,
    asked: Schema.String,
    defaultReplyBinding: Schema.Literal("disabled"),
    nextStep: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("question_passed_on"),
    requestTaskId: Schema.String,
    to: Schema.String,
  }),
  SpaceSubtreeCommandReceiptSchema,
  SpaceSubtreeDelegationPendingSchema,
  HelpSchema,
])

const Relayed = Schema.optionalKey(Schema.Literals(["awaiting", "decided"]))
const UpdateTaskOutputSchema = Schema.Union([
  Schema.Struct({
    taskId: Schema.String,
    status: TaskStatusSchema,
    discarded: Schema.optionalKey(Schema.Literal(true)),
    relayed: Relayed,
  }),
  Schema.Struct({
    taskId: Schema.String,
    status: TaskStatusSchema,
    accepted: Schema.Literals([
      "started",
      "steered",
      "queued",
      "held",
      "replayed",
    ]),
    evidenceRefs: Schema.Array(TaskEvidenceRefSchema),
  }),
  Schema.Struct({
    taskId: Schema.String,
    settle: Schema.Literal(true),
    discarded: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({
    kind: Schema.Literal("question_answered"),
    requestTaskId: Schema.String,
    askingTaskId: Schema.String,
    relayed: Relayed,
  }),
  PortResult,
  Schema.Struct({ taskId: Schema.String, added: Schema.String }),
  Schema.Struct({ taskId: Schema.String, removed: Schema.String }),
  Schema.Struct({ requestId: Schema.String, added: Schema.Literal(false) }),
  Schema.Struct({ taskId: Schema.String, budgetRequestId: Schema.String }),
  SpaceSubtreeCommandReceiptSchema,
  HelpSchema,
])

const MessageSent = Schema.Struct({
  kind: Schema.Literal("message_sent"),
  messageId: Schema.String,
  destination: MessageDestinationSchema,
  replayed: Schema.Boolean,
  requestTaskId: Schema.optionalKey(Schema.String),
  asked: Schema.optionalKey(
    Schema.Struct({
      interactionId: Schema.String,
      nextStep: Schema.optionalKey(Schema.String),
    }),
  ),
  woken: Schema.optionalKey(Schema.Literal(true)),
})

const ReactOutputSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("message_reacted"),
    reactionId: Schema.String,
    messageId: Schema.String,
    action: MessageReactionActionSchema,
    emoji: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("message_reacted"),
    reactionId: Schema.String,
    replayed: Schema.Literal(true),
  }),
])

const RaiseOutputSchema = Schema.Union([
  Schema.Struct({ raiseId: Schema.String, repeated: Schema.Boolean }),
  Schema.Struct({ raiseId: Schema.String, handled: Schema.Literal(true) }),
  Schema.Struct({ raiseId: Schema.String, passedOn: Schema.Literal(true) }),
])

const Model = Schema.Struct({
  harness: Schema.String,
  provider: Schema.String,
  route: Schema.String,
})
const Harnesses = Schema.Array(
  Schema.Struct({
    harness: Schema.String,
    name: Schema.String,
    signIns: Strings,
    options: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
        description: Schema.String,
        on: Schema.Boolean,
        inEffect: Schema.Boolean,
        signIn: Schema.optionalKey(Schema.String),
      }),
    ),
    models: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        model: Model,
        reasoning: Strings,
        speed: Strings,
        available: Schema.Boolean,
        signIn: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
)

const ToolGroups = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    tools: Schema.NullOr(Schema.Number),
    pending: Schema.optionalKey(Schema.Literal(true)),
  }),
)
const PlaceSummary = Schema.Struct({
  placeId: Schema.String,
  name: Schema.String,
  computer: Schema.String,
  state: Schema.Literals([
    "running",
    "starting",
    "idle",
    "asleep",
    "unreachable",
  ]),
  waiting: Schema.optionalKey(Schema.String),
  default: Schema.Boolean,
  refusal: Schema.NullOr(Schema.String),
})
const Place = Schema.Struct({
  ...PlaceSummary.fields,
  computerId: Schema.String,
  jobGpu: Schema.optionalKey(PlaceGpuIdSchema),
  os: Schema.NullOr(Schema.String),
  architecture: Schema.NullOr(Schema.String),
  shell: Schema.String,
  permission: Schema.String,
  webAccess: Schema.Boolean,
  app: Schema.optionalKey(Schema.String),
  cannot: Schema.optionalKey(Strings),
  notHosting: Schema.optionalKey(Schema.String),
  tools: Schema.optionalKey(ToolGroups),
  toolsNotHere: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, reason: Schema.String })),
  ),
  joined: Schema.optionalKey(JoinedPlaceFactsSchema),
  size: Schema.optionalKey(
    Schema.Struct({
      cpuCount: Schema.Number,
      memoryBytes: Schema.Number,
      of: Schema.Literals(["vm_chosen", "vm_default", "computer"]),
    }),
  ),
})
const VirtualMachines = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    vm: Schema.String,
    placeId: Schema.String,
    state: Schema.Literals(["running", "stopped"]),
    holders: Schema.Array(
      Schema.Struct({
        taskId: Schema.String,
        label: Schema.String,
        kind: Schema.Literals(["use", "claim", "call"]),
      }),
    ),
    running: Schema.Array(
      Schema.Struct({
        taskId: Schema.String,
        command: Schema.String,
        minutes: Schema.Number,
      }),
    ),
    ports: Schema.Array(Schema.Number),
    checkedOut: Strings,
    keptFor: Schema.NullOr(
      Schema.Struct({
        servers: Strings,
        while: Schema.Array(
          Schema.Literals(["holds", "jobs", "connections", "calls"]),
        ),
        goneInMinutes: Schema.NullOr(Schema.Number),
      }),
    ),
  }),
)
const PlaceListing = Schema.Struct({
  places: Schema.Array(
    Schema.Struct({
      ...Place.fields,
      folder: Schema.NullOr(Schema.String),
      inUse: Schema.Boolean,
      filesCheckedOut: Schema.Boolean,
    }),
  ),
  gateway: ToolGroups,
  ports: Schema.optionalKey(Schema.Array(Port)),
  vms: Schema.optionalKey(VirtualMachines),
})
export type PlacesToolOutput = typeof PlaceListing.Type

const PlacesOutputSchema = Schema.Union([
  PlaceListing,
  Schema.Struct({ vms: VirtualMachines }),
  Schema.Struct({ held: Schema.String }),
  Schema.Struct({ released: Strings }),
  Schema.Struct({ waiting: Schema.Literal(true), places: Strings }),
  Schema.Struct({
    waiting: Schema.Literal(false),
    places: Strings,
    up: Schema.String,
  }),
])

const Space = Schema.Struct({
  spaceId: Schema.String,
  slug: Schema.String,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  thisSpace: Schema.Boolean,
})
const SpaceModelSchema = Schema.Struct({
  ...Model.fields,
  reasoning: Schema.optionalKey(Schema.String),
})
export type SpaceModel = typeof SpaceModelSchema.Type
const DefaultModel = Schema.NullOr(SpaceModelSchema)
const SpacesOutputSchema = Schema.Union([
  Schema.Struct({
    spaces: Schema.Array(
      Schema.Struct({
        ...Space.fields,
        defaultModel: DefaultModel,
        places: Schema.Array(PlaceSummary),
      }),
    ),
  }),
  Schema.Struct({
    space: Space,
    defaultModel: DefaultModel,
    places: Schema.Array(Place),
    harnesses: Harnesses,
    rules: Schema.Array(
      Schema.Struct({ path: Schema.String, content: Schema.String }),
    ),
  }),
])

const TaskVerbOutputSchemas = {
  [OuterTaskToolNames.createTask]: CreateTaskOutputSchema,
  [OuterTaskToolNames.updateTask]: UpdateTaskOutputSchema,
  [OuterTaskToolNames.taskFiles]: TaskFilesOutputSchema,
  [OuterTaskToolNames.searchTasks]: SpaceSubtreeSearchResultSchema,
  [OuterTaskToolNames.sendMessage]: MessageSent,
  [OuterTaskToolNames.react]: ReactOutputSchema,
  [OuterTaskToolNames.requestLocation]: MessageSent,
  [OuterTaskToolNames.draftConfig]: Schema.Union([MessageSent, HelpSchema]),
  [OuterTaskToolNames.raise]: RaiseOutputSchema,
  [OuterTaskToolNames.places]: PlacesOutputSchema,
  [OuterTaskToolNames.models]: Schema.Struct({ harnesses: Harnesses }),
  [OuterTaskToolNames.spaces]: SpacesOutputSchema,
}

export type TaskVerbName = keyof typeof TaskVerbOutputSchemas

export function taskVerbOutputSchema(name: TaskVerbName) {
  const document = Schema.toJsonSchemaDocument(TaskVerbOutputSchemas[name])
  return {
    type: "object",
    ...document.schema,
    ...(Object.keys(document.definitions).length > 0 && {
      $defs: document.definitions,
    }),
  }
}
