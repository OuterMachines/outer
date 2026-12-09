import { Schema } from "effect"

const Text = Schema.NonEmptyString
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const PLACE_SERVES_ENVIRONMENT = "OUTER_PLACE_SERVES"

export const PlaceServesSchema = Schema.Literals(["task", "space"]).annotate({
  identifier: "PlaceServes",
  description:
    "Whom a plugin's server in a place runs for: task when it runs for one Task under that Task's own rules in a confined place, so what it starts is the Task's; space when one server serves the Space's Tasks and people in that place.",
})
export type PlaceServes = Schema.Schema.Type<typeof PlaceServesSchema>

export const PLACE_CALL_META = "outer/place"

export const PlaceCallMetaSchema = Schema.Struct({
  folder: Text,
  environment: Schema.Record(Schema.String, Schema.String),
  person: Schema.optional(Text),
  placeId: Schema.optional(Text),
  name: Schema.optional(Text),
  choice: Schema.optional(
    Schema.Literals(["ask_for_approval", "approve_for_me", "full_access"]),
  ),
}).annotate({
  identifier: "PlaceCallMeta",
  description:
    "What a server that runs for its Task's work learns with each call: the folder and environment the Task's commands get in the place, the person when a person made the call themselves, the place's id and the name the Task calls it by, and the place's permission choice for the Task as it is when the call is made.",
})
export type PlaceCallMeta = Schema.Schema.Type<typeof PlaceCallMetaSchema>

export const PLACE_HOLDS_MCP_METHOD = "notifications/outer/place_holds"

export const PlaceHoldsSchema = Schema.Struct({
  count: Count,
}).annotate({
  identifier: "PlaceHolds",
  description:
    "A tool server's notice of how many things it holds open that must outlive its calls, such as open terminals: while it holds any, the Gateway never stops it for being idle and never closes the place session it runs in for being idle.",
})
export type PlaceHolds = Schema.Schema.Type<typeof PlaceHoldsSchema>

export const PLACE_SERVER_REPLACED_MCP_METHOD =
  "notifications/outer/place_server_replaced"

export const PlaceServerReplacedSchema = Schema.Struct({
  reason: Text,
}).annotate({
  identifier: "PlaceServerReplaced",
  description:
    "A place server's notice that it stopped the process that held what it kept, which no longer let it in, and started a fresh one: everything it held before has ended, so the Gateway ends every job and hold it reported for every Task, tells those Tasks why, and refuses a later call naming one of its ids with the reason.",
})
export type PlaceServerReplaced = Schema.Schema.Type<
  typeof PlaceServerReplacedSchema
>

export const PLACE_SERVER_TAKEN_OVER_MCP_METHOD =
  "notifications/outer/place_server_taken_over"

export const PlaceServerTakenOverSchema = Schema.Struct({}).annotate({
  identifier: "PlaceServerTakenOver",
  description:
    "The Gateway's notice to a tool server it has just taken over from an earlier Gateway, whose session it took without a new initialize: everything the server reported before went with that Gateway, so a server that holds things reports its holds and jobs again, as it does when it first starts.",
})

export const PLACE_SERVER_STOP_HOLDER_MCP_METHOD = "outer/stop_holder"

export const PLACE_SERVER_HOLDER_PROVEN_MCP_METHOD =
  "notifications/outer/holder_proven"

export const PlaceServerHolderProvenSchema = Schema.Struct({}).annotate({
  identifier: "PlaceServerHolderProven",
  description:
    "A place server's notice that the long-lived process holding what it keeps has just proved itself with the server's secret. It names no process: the Gateway looks among the processes it started for one running the server's own program for the server's own state folder, and records that process's id and start in its store, so stop_holder can later stop only that recorded process.",
})

export const PlaceServerStopHolderAnswerSchema = Schema.Struct({
  stopped: Schema.Boolean,
}).annotate({
  identifier: "PlaceServerStopHolderAnswer",
  description:
    "The Gateway's answer when a place server asks it to stop the process that holds what the server keeps, because that process no longer lets the server in: the Gateway stops only the process it recorded itself when that process proved itself for this plugin's server in this Space and place, and only while that process still has the recorded start, program and arguments and is neither the Gateway nor one of its ancestors. stopped is true when it stopped one, false when there was no record or the recorded process is gone or changed; the record is removed either way.",
})
export type PlaceServerStopHolderAnswer = Schema.Schema.Type<
  typeof PlaceServerStopHolderAnswerSchema
>

export const PLACE_TASK_END_MCP_METHOD = "outer/task_ended"

export const PlaceTaskEndSchema = Schema.Struct({
  task: Text,
  why: Schema.optional(Text),
}).annotate({
  identifier: "PlaceTaskEnd",
  description:
    "The Gateway's request to a place server that holds things for a Task by id, such as terminals, that the Task has ended, so the server ends everything it holds for that Task in that place. The Gateway keeps its record of what the Task held there until the server answers, and asks again when the server is next reached and when the Gateway starts.",
})
export type PlaceTaskEnd = Schema.Schema.Type<typeof PlaceTaskEndSchema>

export const PLACE_TASK_STOP_MCP_METHOD = "outer/task_stopped"

export const PlaceTaskStopSchema = Schema.Struct({
  task: Text,
  why: Schema.optional(Text),
  held: Schema.Array(Text),
}).annotate({
  identifier: "PlaceTaskStop",
  description:
    "The Gateway's request to a place server that holds things for a Task by id that the Task's Attempt was stopped, by the person's Stop or Cancel, a failed run or a spent budget, while the Task itself goes on: the server ends the things held names that it holds for that Task, such as terminals, and keeps letting the Task open new ones. The Gateway keeps its record of those things until the server answers, and asks again when the server is next reached.",
})
export type PlaceTaskStop = Schema.Schema.Type<typeof PlaceTaskStopSchema>

export const PlaceTaskEndAnswerSchema = Schema.Struct({
  ended: Count,
}).annotate({
  identifier: "PlaceTaskEndAnswer",
  description:
    "A place server's answer that it ended what it held for the Task, or what a stop named, with how many things it ended: 0 when it held nothing of that there any longer.",
})
export type PlaceTaskEndAnswer = Schema.Schema.Type<
  typeof PlaceTaskEndAnswerSchema
>

export const HAND_OVER_PERMISSION = "hand_over"

export const OUTSIDE_SANDBOX_PERMISSION = "outside_sandbox"

export const DESCRIBE_CALL_MCP_METHOD = "outer/describe_call"

export const DescribeCallAskSchema = Schema.Struct({
  name: Text,
  arguments: Schema.Record(Schema.String, Schema.Json),
  task: Schema.optional(Text),
  person: Schema.optional(Text),
})
export type DescribeCallAsk = Schema.Schema.Type<typeof DescribeCallAskSchema>

const FullReviewSchema = Schema.Literal("full").annotate({
  description:
    "full when this call must never pass unreviewed: a command line is reviewed or asked about even where the place's command rules would let it run, and a call reviewed by reuse takes a review of its own. Full access still runs it.",
})

export const DescribedCallSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("runs"),
    command: Text,
    review: Schema.optional(FullReviewSchema),
    say: Schema.optional(
      Text.annotate({
        description:
          "What the server knows about the line that the text alone does not show, such as the values of the variables it uses: added under the command on its card and read by the reviewer.",
      }),
    ),
    context: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  }),
  Schema.Struct({ kind: Schema.Literal("looks") }),
  Schema.Struct({
    kind: Schema.Literal("acts"),
    say: Schema.optional(Text),
    context: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    review: Schema.optional(FullReviewSchema),
    reuseLag: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    ),
    approval: Schema.optional(
      Schema.Struct({ scope: Text, label: Text }).annotate({
        description:
          "What Approve for this Task on the call's card covers: later calls of the same tool in this place that carry the same scope, and nothing else; label is that option's text, which says so.",
      }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
  Schema.Struct({
    kind: Schema.Literal("hand_over"),
    say: Text,
    refused: Text,
  }),
]).annotate({
  identifier: "DescribedCall",
  description:
    "A place server's answer, before a call runs, to what the call will do, which decides how the place's permission choice judges it: runs is a command line, judged as a shell command is under the place's choice and command rules, with the card a shell command shows, say added under it and context given to the reviewer; looks only reads and asks no one; acts is judged as the plugin's other tool calls are under the place's choice, its card says say when the server gives it, the reviewer also reads context, a server whose reviews are reused lets at most reuseLag calls run ahead of the last good score in this place (5 when absent), and approval scopes the card's Approve for this Task; a full review is never satisfied by an approval given earlier or for the Task; refused is answered at once and nothing runs; hand_over shows the person a card that names what to do themselves and waits for Continue, and the call answers refused without running.",
})
export type DescribedCall = Schema.Schema.Type<typeof DescribedCallSchema>

export const SERVER_SECRET_MCP_METHOD = "outer/server_secret"

export const ServerSecretAnswerSchema = Schema.Struct({
  secret: Text,
}).annotate({
  identifier: "ServerSecretAnswer",
  description:
    "The Gateway's answer to a place server asking for its secret: 32 random bytes, base64url, the same for every instance a Gateway starts of this server for the same Space and place (and Task, for a server that serves a Task), a restarted or updated Gateway among them. The Gateway keeps it in memory and in a file under its own data folder that only the person can read, written whole before it is used and made again when it is missing, empty or short, and removed with the Task it serves; it is never put in the server's environment or in files the place can reach, so the server can let only its own instances into what it keeps between its runs.",
})
export type ServerSecretAnswer = Schema.Schema.Type<
  typeof ServerSecretAnswerSchema
>

export const PLACE_SERVER_STATE_ENVIRONMENT = "OUTER_PLACE_SERVER_STATE"

export const PLACE_SERVER_UNKEPT_ENVIRONMENT = "OUTER_PLACE_SERVER_UNKEPT"

export const PLACE_SERVER_REPLACED_ENVIRONMENT = "OUTER_PLACE_SERVER_REPLACED"

export const PLUGIN_RETIRED_MCP_METHOD = "outer/plugin_retired"

export const PluginRetiredAskSchema = Schema.Struct({
  reason: Text,
}).annotate({
  identifier: "PluginRetiredAsk",
  description:
    "The Gateway's request to a running instance of a plugin's server when the plugin is turned off in its Space or uninstalled: the server ends everything it holds there, such as terminals, before the Gateway stops it.",
})
export type PluginRetiredAsk = Schema.Schema.Type<typeof PluginRetiredAskSchema>

export const PluginRetiredAnswerSchema = Schema.Struct({
  ended: Count,
}).annotate({
  identifier: "PluginRetiredAnswer",
  description:
    "How many held things a retired server ended, which the Gateway writes to its log.",
})
export type PluginRetiredAnswer = Schema.Schema.Type<
  typeof PluginRetiredAnswerSchema
>

export const PLUGIN_COMMAND_MCP_METHOD = "outer/command"

export const PluginCommandAskSchema = Schema.Struct({
  argv: Schema.Array(Schema.String),
  person: Text,
  stream: Schema.optional(Text),
  cols: Schema.optional(Count),
  rows: Schema.optional(Count),
}).annotate({
  identifier: "PluginCommandAsk",
  description:
    "A person's command, from the outer command through the Gateway, to one running instance of a plugin's server: its words after the command's name, who runs it, and, when the person's terminal can stream, the stream's id and size.",
})
export type PluginCommandAsk = Schema.Schema.Type<typeof PluginCommandAskSchema>

export const PluginCommandAnswerSchema = Schema.Struct({
  handled: Schema.Boolean,
  exitCode: Schema.optional(Schema.Int),
  output: Schema.optional(Schema.String),
  streaming: Schema.optional(Schema.Boolean),
}).annotate({
  identifier: "PluginCommandAnswer",
  description:
    "An instance's answer to a person's command: handled false when the command does not concern it; otherwise its output and exit code, or streaming true when it goes on as a stream that ends with the stream's end notice.",
})
export type PluginCommandAnswer = Schema.Schema.Type<
  typeof PluginCommandAnswerSchema
>

export const PLUGIN_STREAM_MCP_METHOD = "notifications/outer/stream"

export const PluginStreamFrameSchema = Schema.Struct({
  stream: Text,
  data: Schema.optional(Schema.String),
  cols: Schema.optional(Count),
  rows: Schema.optional(Count),
  end: Schema.optional(Schema.Boolean),
  exitCode: Schema.optional(Schema.Int),
  message: Schema.optional(Schema.String),
}).annotate({
  identifier: "PluginStreamFrame",
  description:
    "One frame of a person's command stream, either way: data is base64 bytes, cols and rows a new size from the person's terminal, end closes the stream, with the instance's exit code and last sentence when it is the one ending it.",
})
export type PluginStreamFrame = Schema.Schema.Type<
  typeof PluginStreamFrameSchema
>

export const PluginCommandDeclarationSchema = Schema.Struct({
  command: Text,
  description: Schema.optional(Schema.String),
  tools: Schema.optional(
    Schema.Array(
      Schema.Struct({
        verb: Text,
        tool: Text,
        rest: Schema.optional(Text),
      }),
    ),
  ),
  list: Schema.optional(Text),
}).annotate({
  identifier: "PluginCommandDeclaration",
  description:
    "A command a plugin's place server adds to the outer command, as outer <command> <words>: a verb listed in tools runs that tool of the server as the person, in the place --place names or the Space's default, its --name value words as arguments and the words after them as rest; every other verb goes to each running instance of the server in the Space, after the server's wake tool, when it names one, has run as the person in each of the Space's places, so a server that holds things between its runs is running to answer. The verb list names, such as ls, runs in every Space the person owns that has the command when the person names no Space, and its answers are shown under each Space's name.",
})
export type PluginCommandDeclaration = Schema.Schema.Type<
  typeof PluginCommandDeclarationSchema
>

export const PLUGIN_COMMAND_STREAM_PATH = "/gateway/v1/plugin-commands/stream"

export const PluginCommandSocketControlSchema = Schema.Struct({
  output: Schema.optional(Schema.String),
  exit: Schema.optional(Schema.Int),
  streaming: Schema.optional(Schema.Boolean),
  place: Schema.optional(Schema.String),
  end: Schema.optional(Schema.Boolean),
  cols: Schema.optional(Count),
  rows: Schema.optional(Count),
}).annotate({
  identifier: "PluginCommandSocketControl",
  description:
    "A text frame of a plugin command's socket between the outer command and the Gateway: the Gateway sends output, streaming with the place once a stream begins, and exit with the exit code last; the outer command sends end to leave a stream and cols and rows when its terminal changes size. Binary frames carry the stream's bytes either way.",
})

export const PluginCommandOpenSchema = Schema.Struct({
  command: Text,
  words: Schema.Array(Schema.String),
  space: Schema.optional(Text),
  cols: Schema.optional(Count),
  rows: Schema.optional(Count),
}).annotate({
  identifier: "PluginCommandOpen",
  description:
    "The first text frame the outer command sends on a plugin command's socket, before anything else: the command's name, its words after the name, the Space --space names, and the size of the person's terminal. The socket's URL carries nothing but its path, and the Gateway closes a socket whose first frame is not this.",
})

export const PLUGIN_COMMANDS_PATH = "/gateway/v1/plugin-commands"

export const PluginCommandListSchema = Schema.Struct({
  commands: Schema.Array(
    Schema.Struct({
      command: Text,
      description: Schema.optional(Schema.String),
    }),
  ),
}).annotate({
  identifier: "PluginCommandList",
  description:
    "The commands the plugins a person has on in a Space add to the outer command, each once, with its description: the outer command reads them before it opens a plugin command's socket, and refuses a word none of them names.",
})

export const PLACE_HANDLE_META = "outer/handle"

export const PlaceHandleMetaSchema = Schema.Struct({
  id: Text,
  mode: Schema.optional(
    Text.annotate({
      description:
        "A word the server chooses for how the thing was made, which the Gateway records with the id and says beside it when the place cannot be asked.",
    }),
  ),
}).annotate({
  identifier: "PlaceHandleMeta",
  description:
    "What a place server puts in a tool result's _meta under outer/handle when the call made something later calls address by an id, such as a terminal: the Gateway remembers which place and computer holds that id for the Task, and its mode, so a later call that names it by that id alone goes there.",
})
export type PlaceHandleMeta = Schema.Schema.Type<typeof PlaceHandleMetaSchema>

export const PlaceHandlesSchema = Schema.Struct({
  argument: Text,
  list: Schema.optional(Text),
}).annotate({
  identifier: "PlaceHandles",
  description:
    "A place server's declaration that its calls address things by an id it handed out: a call whose argument named argument holds an id the Gateway recorded goes to the place and computer that hold it, and is refused, naming that place, when it names another; the tool named list, called without a place, runs in every place that holds one of the Task's ids and in the Task's place in use, and its answers are joined under each place's name.",
})
export type PlaceHandles = Schema.Schema.Type<typeof PlaceHandlesSchema>
