import { Schema } from "effect"
import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import {
  APP_PLACE_DESCRIBE_METHOD,
  APP_PLACE_END_SESSION_METHOD,
  APP_PLACE_LIST_METHOD,
} from "@outer/gate/contracts/app-place"
import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { ManagedMcpServerToolSchema } from "@outer/gate/contracts/mcp"
import {
  PlaceCallResultSchema,
  PlaceOperationSchema,
} from "@outer/gate/contracts/place-call"
import { DescribedCallSchema } from "@outer/gate/contracts/place-server"
import {
  FolderLogicalMaterializationEntrySchema,
  FolderLogicalMaterializationSetSchema,
  FolderWorkspaceIdSchema,
  TaskFolderNameSchema,
} from "@outer/gate/contracts/space-folders"

export const PLACE_PEER_PATH = "/gateway/v1/computers/places"
export const PLACE_NOTICE_PEER_PATH = "/gateway/v1/computers/place-notices"
export const PLACE_PEER_SCHEMA_VERSION = "place-peer.v1"
export const PLACE_PEER_HOLD_MS = 15_000
export const PLACE_PEER_CONTENT_BYTES = 4 * 1_048_576

const Text = Schema.NonEmptyString
const Base64 = Schema.String
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const FolderDiskKey = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))

export const PlacePeerCopyDiskSchema = Schema.Struct({
  folderKey: FolderDiskKey,
  want: Schema.Literals(["image", "image_or_fresh", "fresh"]),
}).annotate({
  description:
    "Asks the computer hosting the place to start this copy from the newest disk image a prewarm of its Folder saved there for the place, or for a prewarm run from a new disk, and to write only the files that differ.",
})

export const PlacePeerCopySchema = Schema.Struct({
  key: Text,
  logicalTarget: Text,
  access: Schema.Literals(["read_only", "read_write"]),
  primary: Schema.Boolean,
  entries: Schema.Array(FolderLogicalMaterializationEntrySchema),
  disk: Schema.optional(PlacePeerCopyDiskSchema),
}).annotate(KEPT_EXACT_CONTRACT_BODY)

export const PlacePeerDiskUsedSchema = Schema.Struct({
  imageId: Schema.NullOr(Text),
  label: Schema.NullOr(Schema.String),
})

export const PlacePeerImageKeepSchema = Schema.Struct({
  folderKey: FolderDiskKey,
  label: Schema.String,
  drop: Schema.Array(Text),
})

export const PlacePeerImageKeptSchema = Schema.Struct({
  imageId: Text,
  allocatedBytes: Count,
})
export type PlacePeerCopy = Schema.Schema.Type<typeof PlacePeerCopySchema>

export const PlacePeerAppPlaceMethodSchema = Schema.Literals([
  APP_PLACE_LIST_METHOD,
  APP_PLACE_DESCRIBE_METHOD,
  "tools/call",
  APP_PLACE_END_SESSION_METHOD,
])
export type PlacePeerAppPlaceMethod = Schema.Schema.Type<
  typeof PlacePeerAppPlaceMethodSchema
>

const ChangesFields = {
  entries: Schema.Array(FolderLogicalMaterializationEntrySchema),
  removed: Schema.Array(Text),
}

export const PlacePeerContentPieceSchema = Schema.Struct({
  contentDigest: GatewayContentAddressSchema,
  byteLength: Count,
  offset: Count,
  data: Base64,
})

export const PLACE_PEER_COPY_CHANGES = ["copy.update", "copy.hold"] as const

export const PlacePeerCopyChangeSchema = Schema.Struct({
  kind: Schema.Literals(PLACE_PEER_COPY_CHANGES),
  key: Text,
  ...ChangesFields,
}).annotate(KEPT_EXACT_CONTRACT_BODY)

const PlacePeerStreamFrameSchema = Schema.Struct({
  data: Schema.optional(Base64),
  cols: Schema.optional(Count),
  rows: Schema.optional(Count),
  end: Schema.optional(Schema.Boolean),
  exitCode: Schema.optional(Schema.Int),
  message: Schema.optional(Schema.String),
}).annotate({
  identifier: "PlacePeerStreamFrame",
  description:
    "One frame of a person's plugin command stream between two computers: data is base64 bytes, cols and rows a new size of the person's terminal, end closes the stream, with the plugin server's exit code and last sentence when it ends it.",
})

export const PlacePeerCallActionSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("open"),
    copies: Schema.Array(PlacePeerCopySchema),
    names: Schema.Array(
      Schema.Struct({ key: Text, name: TaskFolderNameSchema }),
    ),
    joining: Schema.optional(Schema.Array(Text)).annotate({
      description:
        "The keys of the copies a later checkout brings into the Task's open place session there, which keeps running as it is with the others it holds. A computer that does not know it opens the place again.",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("call"),
    toolCallId: Text,
    operation: PlaceOperationSchema,
    granted: Schema.optional(Schema.Literal(true)),
    programAttemptId: Schema.optional(Text).annotate({
      description:
        "The Attempt of a program Task this call comes from, sent only for a program's calls: the Task's place session there starts the first call it takes from each new such Attempt in its folder for the Task, not in the folder its last command ended in. A computer that does not know it starts where the last command ended, as before.",
    }),
  }),
  Schema.Struct({ kind: Schema.Literal("await"), callId: Text }),
  Schema.Struct({
    kind: Schema.Literal("copy.capture"),
    key: Text,
    since: Schema.optional(Schema.NullOr(Text)),
  }),
  Schema.Struct({
    kind: Schema.Literal("copy.read"),
    key: Text,
    path: Text,
    contentDigest: GatewayContentAddressSchema,
    offset: Count,
  }),
  Schema.Struct({ kind: Schema.Literal("copy.outputs"), key: Text }).annotate({
    description:
      "Which paths of the place's copy, on its own disk, the Task's version does not hold, one level below what it holds, so the Task's computer can tell which are ignored outputs.",
  }),
  Schema.Struct({
    kind: Schema.Literal("copy.image"),
    key: Text,
    image: PlacePeerImageKeepSchema,
  }).annotate({
    description:
      "Save the place's copy, on its own disk, as the newest disk image of its Folder for this place, after leaving out the paths named in drop.",
  }),
  Schema.Struct({
    kind: Schema.Literal("content"),
    pieces: Schema.Array(PlacePeerContentPieceSchema),
  }),
  Schema.Struct({ kind: Schema.Literal("close"), settled: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("running") }),
  Schema.Struct({
    kind: Schema.Literal("port"),
    port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
    web: Schema.Boolean,
    open: Schema.Boolean,
  }).annotate({
    description:
      "Open or close a port of the Task's place session there for the person: while it is open, this computer carries a computer service stream that names the place and port into the port inside the place.",
  }),
  Schema.Struct({
    kind: Schema.Literal("tools"),
    serverName: Text,
    server: Schema.Union([
      Schema.Struct({ serverId: Text }),
      Schema.Struct({
        spec: Schema.Struct({
          key: Text,
          argv: Schema.Array(Schema.String),
          environment: Schema.Record(Schema.String, Schema.String),
        }),
      }),
    ]),
  }),
  Schema.Struct({
    kind: Schema.Literal("app_place"),
    pluginId: Text,
    serverId: Text,
    method: PlacePeerAppPlaceMethodSchema,
    params: Schema.Record(Schema.String, Schema.Json),
  }),
  Schema.Struct({ kind: Schema.Literal("app_place.await"), callId: Text }),
  Schema.Struct({
    kind: Schema.Literal("vm"),
    op: Schema.Literals(["enter", "claim", "release", "list"]),
    vm: Schema.optional(Text),
  }).annotate({
    description:
      "A VM of a place that makes VMs, on this computer, for the Task: enter has the Task's next opening of the place go to the VM named, claim holds the VM named, or a new one, without using it, release lets go of the VM named, or of every VM the Task holds in the place, and list answers a line for each VM of the place this computer keeps for the Task's Space and person, or only those the Task named in vm holds.",
  }),
  Schema.Struct({
    kind: Schema.Literal("app_place.read"),
    pluginId: Text,
    serverId: Text,
    path: Text,
    offset: Count,
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin_command"),
    serverId: Text,
    tasks: Schema.Array(Text),
    argv: Schema.Array(Schema.String),
    stream: Text,
    cols: Count,
    rows: Count,
  }).annotate({
    description:
      "A person's outer command for a plugin's server, passed to the instances of that server this computer runs for the Tasks named in tasks in the place: their outputs, or streaming when one goes on as a stream, whose frames then pass with plugin_stream.",
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin_handles"),
    serverId: Text,
    handles: Schema.Array(Text),
    spaces: Schema.Array(Text),
    every: Schema.optional(Text),
  }).annotate({
    description:
      "Which of the handles named, such as a terminal's id, a plugin's server holds in a place for a Task this computer runs, in the Spaces named, and, with every, each live handle of that server in the Space every names, so a person's outer command on another computer that names no handle, such as a list or a terminal's label, reaches every place holding one: it reaches them with plugin_command, and the answer covers every place of this computer, whatever Task and place the request names.",
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin_stream"),
    stream: Text,
    frames: Schema.Array(PlacePeerStreamFrameSchema),
    after: Count,
  }).annotate({
    description:
      "One step of a plugin command stream a plugin_command started: frames from the person go to the plugin server in order and are answered at once; with no frames it asks for the server's frames after the first `after`, answered when there are some or after about 5 seconds.",
  }),
])
export const PlacePeerActionSchema = Schema.Union([
  ...PlacePeerCallActionSchema.members,
  PlacePeerCopyChangeSchema,
])
export type PlacePeerAction = Schema.Schema.Type<typeof PlacePeerActionSchema>

const placePeerRequestFields = {
  schemaVersion: Schema.Literal(PLACE_PEER_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  taskId: Text,
  placeId: Text,
}

export const PlacePeerRequestSchema = Schema.Struct({
  ...placePeerRequestFields,
  action: PlacePeerActionSchema,
}).annotate({
  identifier: "PlacePeerRequest",
  description:
    "One step of a call a Task on another computer of the same person makes to a place this computer hosts: opening a place's place with the Task's files, a call, waiting for a call still running, a change to or a capture of the place's copy of the Task's files, content those need, listing a tool server's tools there, closing the place, asking which of the Task's processes and jobs still run there, opening or closing a port of the Task's place session there, for an app on this computer such as the person's browser, one request to its plugin's place server, waiting for a tool call of it still running, or a read of a file one of its tools made, or a person's outer command for a plugin's server there and the stream it goes on as.",
})

export const PlacePeerCallRequestSchema = Schema.Struct({
  ...placePeerRequestFields,
  action: PlacePeerCallActionSchema,
}).annotate({
  identifier: "PlacePeerCallRequest",
  description:
    "A step of a call to a place this computer hosts other than a change to the place's copy of the Task's files: what is exchanged and never stored, so a field this computer does not know is ignored.",
})

export const PlacePeerCopyRequestSchema = Schema.Struct({
  ...placePeerRequestFields,
  action: PlacePeerCopyChangeSchema,
}).annotate({
  identifier: "PlacePeerCopyRequest",
  description:
    "A change to, or a hold on, the place's copy of the Task's files, which this computer applies to the copy: kept exact, so a field this computer does not know is refused by name and nothing is applied.",
})

export type PlacePeerRequest = Schema.Schema.Type<typeof PlacePeerRequestSchema>

export const PlacePeerCaptureSchema = Schema.Struct({
  workspaceId: FolderWorkspaceIdSchema,
  materializations: FolderLogicalMaterializationSetSchema,
  cursor: Schema.optional(Schema.NullOr(Text)),
  changes: Schema.optional(
    Schema.Struct({ since: Schema.NullOr(Text), removed: Schema.Array(Text) }),
  ),
}).annotate(KEPT_EXACT_CONTRACT_BODY)

export const PlacePeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("opened"),
    folder: Text,
    roots: Schema.Array(
      Schema.Struct({
        key: Text,
        root: Text,
        disk: Schema.optional(PlacePeerDiskUsedSchema).annotate({
          description:
            "The copy started from a disk of its own there: the image it was cloned from, with that image's label, or a new disk.",
        }),
      }),
    ),
    joined: Schema.optional(Schema.Literal(true)).annotate({
      description:
        "The copies joined the session that was open there, so what ran in it still runs.",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("answered"),
    result: PlaceCallResultSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("pending"), callId: Text }),
  Schema.Struct({
    kind: Schema.Literal("ask"),
    choice: Schema.Literals(["ask_for_approval", "approve_for_me"]),
    permission: Text,
    patterns: Schema.Array(Text),
    described: Schema.optional(DescribedCallSchema).annotate({
      description:
        "What the plugin server there said the call will do, for a call to a server that describes its calls: its card's text and its review context, or a hand-over to the person. Only plugin servers that describe their calls answer it, and no computer without this field runs one.",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("needs"),
    digests: Schema.Array(GatewayContentAddressSchema),
  }),
  Schema.Struct({
    kind: Schema.Literals(["unopened", "applied", "held", "kept", "closed"]),
  }),
  Schema.Struct({ kind: Schema.Literal("clash"), paths: Schema.Array(Text) }),
  Schema.Struct({
    kind: Schema.Literal("captured"),
    capture: PlacePeerCaptureSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("read"), data: Base64 }),
  Schema.Struct({
    kind: Schema.Literal("copy.outputs"),
    tops: Schema.Array(
      Schema.Struct({ path: Text, directory: Schema.Boolean }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("copy.image"),
    image: Schema.NullOr(PlacePeerImageKeptSchema),
  }),
  Schema.Struct({ kind: Schema.Literal("app_place"), result: Schema.Json }),
  Schema.Struct({
    kind: Schema.Literal("tools"),
    tools: Schema.Array(ManagedMcpServerToolSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("running"),
    processes: Schema.Array(
      Schema.Struct({
        processId: Text,
        command: Schema.String,
        startedAt: Count,
      }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("port"), open: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("vm"), vms: Schema.Array(Text) }),
  Schema.Struct({
    kind: Schema.Literal("plugin_command"),
    outputs: Schema.Array(
      Schema.Struct({
        place: Text,
        exitCode: Schema.Int,
        output: Schema.String,
      }),
    ),
    streaming: Schema.optional(Schema.Literal(true)),
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin_handles"),
    held: Schema.Array(
      Schema.Struct({
        spaceId: Text,
        taskId: Text,
        place: Text,
        handleId: Text,
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("plugin_stream"),
    frames: Schema.Array(PlacePeerStreamFrameSchema),
    next: Count,
    ended: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Text }),
]).annotate({
  identifier: "PlacePeerReply",
  description:
    "What the computer hosting a place answers one step of another computer's call to it.",
})
export type PlacePeerReply = Schema.Schema.Type<typeof PlacePeerReplySchema>

export const PlaceNoticePeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PLACE_PEER_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  taskId: Text,
  key: Text,
  text: Text,
}).annotate({
  identifier: "PlaceNoticePeerRequest",
  description:
    "A background command a Task on another computer started in a place this computer hosts has ended; the notice goes to the Task where it runs.",
})
export type PlaceNoticePeerRequest = Schema.Schema.Type<
  typeof PlaceNoticePeerRequestSchema
>

export const PlaceNoticePeerReplySchema = Schema.Struct({
  kind: Schema.Literals(["told", "unknown"]),
}).annotate({ identifier: "PlaceNoticePeerReply" })
export type PlaceNoticePeerReply = Schema.Schema.Type<
  typeof PlaceNoticePeerReplySchema
>
