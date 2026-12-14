import { Schema } from "effect"

const Text = Schema.NonEmptyString
const Base64 = Schema.String
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const RealRoots = Schema.optional(Schema.Array(Text)).annotate({
  description:
    "The folders a path judged inside the Task's folder must stay inside once the place follows its links; a path whose real location is in none of them is refused.",
})

export const PLACE_OUTPUT_WAIT_MAX_MS = 30_000
export const PLACE_OUTPUT_READ_MAX_BYTES = 8_388_608
export const PLACE_OUTPUT_READ_MIN_BYTES = 65_536
export const PLACE_WRITE_BLOCK_BYTES = 4 * 1024 * 1024

export const PlaceRuntimePackSchema = Schema.Struct({
  packId: Text,
  entrypoint: Text,
})
export type PlaceRuntimePack = Schema.Schema.Type<typeof PlaceRuntimePackSchema>

export const PlaceArgumentSchema = Schema.Union([
  Schema.String,
  Schema.Struct({ runtimePack: PlaceRuntimePackSchema }),
])
export type PlaceArgument = Schema.Schema.Type<typeof PlaceArgumentSchema>

export const PlaceToolServerSpecSchema = Schema.Struct({
  key: Text,
  argv: Schema.Array(PlaceArgumentSchema).check(Schema.isMinLength(1)),
  environment: Schema.optional(Schema.Record(Schema.String, Schema.String)),
})
export type PlaceToolServerSpec = Schema.Schema.Type<
  typeof PlaceToolServerSpecSchema
>

export const PlaceToolServerSchema = Schema.Union([
  Schema.Struct({ tool: Text }),
  Schema.Struct({ serverId: Text }),
  Schema.Struct({ spec: PlaceToolServerSpecSchema }),
])

export const PlaceToolCallJudgeSchema = Schema.Union([
  Schema.Struct({ permission: Schema.Literal("bash"), command: Text }),
  Schema.Struct({
    permission: Schema.Literals(["read", "edit"]),
    path: Text,
  }),
])
export type PlaceToolCallJudge = Schema.Schema.Type<
  typeof PlaceToolCallJudgeSchema
>

export const PlaceJobNoticeSchema = Schema.Array(
  Schema.Union([
    Schema.Struct({ text: Schema.String }),
    Schema.Struct({ fill: Schema.Literals(["status", "exitCode"]) }),
  ]),
).check(Schema.isMinLength(1))
export type PlaceJobNotice = Schema.Schema.Type<typeof PlaceJobNoticeSchema>

export const PLACE_KEPT_OUTPUT_MAX_BYTES = 8 * 1024 * 1024

export const PlaceKeptOutputSchema = Schema.Struct({
  path: Text,
  tailBytes: Count.check(
    Schema.isLessThanOrEqualTo(PLACE_KEPT_OUTPUT_MAX_BYTES),
  ),
  overBytes: Count,
  overNewlines: Count,
}).annotate({
  description:
    "Asks the place to write the last tailBytes of the process's output, both channels in the order the reader receives them, to path once the process ends, when its output passed overBytes bytes or held at least overNewlines newlines. Nothing is written for a process that is stopped or lost. A place that does not know this field runs the process the same and writes nothing, so a reader checks the file before naming it.",
})
export type PlaceKeptOutput = Schema.Schema.Type<typeof PlaceKeptOutputSchema>

export const PlaceOutputOffsetsSchema = Schema.Struct({
  stdout: Count,
  stderr: Count,
})
export type PlaceOutputOffsets = Schema.Schema.Type<
  typeof PlaceOutputOffsetsSchema
>

export const PlaceOperationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("run"),
    command: Text,
    stdin: Schema.optional(Schema.String),
    tty: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("process.start"),
    command: Schema.optional(Text),
    argv: Schema.optional(
      Schema.Array(PlaceArgumentSchema).check(Schema.isMinLength(1)),
    ),
    environment: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    shell: Schema.optional(Schema.Literal("bash")),
    stderr: Schema.optional(Schema.Literal("stdout")),
    toolServer: Schema.optional(Schema.Literal("codex-exec-server")),
    judge: Schema.optional(PlaceToolCallJudgeSchema),
    notice: Schema.optional(PlaceJobNoticeSchema),
    keep: Schema.optional(PlaceKeptOutputSchema),
    outsideSandbox: Schema.optional(Schema.Literal(true)).annotate({
      description:
        "Asks to start the process without the place's sandbox, as a harness asks for a command that its sandbox stops, such as a tool that sandboxes itself. The place asks under its rules first, and runs it so only where the place is the person's own computer; elsewhere the call is refused and nothing runs. A place that does not know this field starts the process inside its sandbox, so its answer lacks outsideSandbox.",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("process.output"),
    processId: Text,
    from: PlaceOutputOffsetsSchema.annotate({
      description:
        "The bytes of each channel the reader already holds, counted from the process's start: the answer carries what follows, and the place frees what is before.",
    }),
    waitMs: Schema.optional(
      Count.check(Schema.isLessThanOrEqualTo(PLACE_OUTPUT_WAIT_MAX_MS)),
    ),
    maxBytes: Schema.optional(
      Count.check(
        Schema.isGreaterThanOrEqualTo(PLACE_OUTPUT_READ_MIN_BYTES),
        Schema.isLessThanOrEqualTo(PLACE_OUTPUT_READ_MAX_BYTES),
      ),
    ).annotate({
      description:
        "The most bytes this read takes, at most 8 MiB, the default; a reader whose link failed asks for less.",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("process.status"),
    processId: Text,
  }).annotate({
    description:
      "Says whether the process ended, reading and freeing none of its output.",
  }),
  Schema.Struct({
    kind: Schema.Literal("process.write"),
    processId: Text,
    data: Base64,
  }),
  Schema.Struct({
    kind: Schema.Literals(["process.close_stdin", "process.stop"]),
    processId: Text,
  }),
  Schema.Struct({
    kind: Schema.Literal("process.job"),
    processId: Text,
    job: Text,
    command: Text,
    stop: Base64,
  }).annotate({
    description:
      "A job a tool server this Task started in the place runs for it, such as a Codex exec session: the close check lists it while it runs, and a forced ending writes stop to the tool server's input.",
  }),
  Schema.Struct({
    kind: Schema.Literal("process.job_ended"),
    processId: Text,
    job: Text,
  }),
  Schema.Struct({
    kind: Schema.Literal("file.read"),
    path: Text,
    offset: Schema.optional(Count),
    length: Schema.optional(Count),
    taskFile: Schema.optional(Schema.Literal(true)),
    realRoots: RealRoots,
  }),
  Schema.Struct({
    kind: Schema.Literals([
      "file.stat",
      "file.realpath",
      "file.mkdir",
      "file.list",
    ]),
    path: Text,
    realRoots: RealRoots,
  }),
  Schema.Struct({
    kind: Schema.Literal("file.write"),
    path: Text,
    content: Base64,
    kept: Schema.optional(Schema.Literal(true)),
    offset: Schema.optional(Count),
    mode: Schema.optional(Count.check(Schema.isLessThanOrEqualTo(0o777))),
    realRoots: RealRoots,
  }),
  Schema.Struct({
    kind: Schema.Literal("file.remove"),
    path: Text,
    recursive: Schema.optional(Schema.Boolean),
    realRoots: RealRoots,
  }),
  Schema.Struct({ kind: Schema.Literal("file.message"), path: Text }),
  Schema.Struct({
    kind: Schema.Literal("mcp.call"),
    server: PlaceToolServerSchema,
    name: Text,
    arguments: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    callId: Schema.optional(Text),
    judge: Schema.optional(PlaceToolCallJudgeSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("mcp.watch"),
    server: PlaceToolServerSchema,
    name: Text,
    arguments: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    callId: Schema.optional(Text),
  }),
  Schema.Struct({ kind: Schema.Literal("session") }),
  Schema.Struct({ kind: Schema.Literal("pull") }),
])
export type PlaceOperation = Schema.Schema.Type<typeof PlaceOperationSchema>

export const PlaceOutputPieceSchema = Schema.Struct({
  stream: Schema.Literals(["stdout", "stderr"]),
  offset: Count,
  data: Base64,
})
export type PlaceOutputPiece = Schema.Schema.Type<typeof PlaceOutputPieceSchema>

const commandCwd = Schema.optional(Text).annotate({
  description:
    "The shell's final physical working directory when it changed or the command failed.",
})

export const PlaceExitSchema = Schema.Struct({
  exitCode: Schema.NullOr(Schema.Int),
  signal: Schema.NullOr(Text),
  cwd: commandCwd,
})
export type PlaceExit = Schema.Schema.Type<typeof PlaceExitSchema>

const PlaceJobsLeftSchema = Schema.optional(Schema.Literal(true)).annotate({
  description:
    "Set with exit when the process ended but left jobs it put in the background running in the place, which the place keeps until the Task's session there ends.",
})

const base64Bytes = (data: string) =>
  data.length === 0
    ? 0
    : (data.length / 4) * 3 -
      (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0)

export const placeOutputFollowing = (
  from: PlaceOutputOffsets,
  output: ReadonlyArray<PlaceOutputPiece>,
):
  | { readonly ok: true; readonly reached: PlaceOutputOffsets }
  | { readonly ok: false; readonly reason: string } => {
  const reached = { ...from }
  for (const piece of output) {
    if (piece.offset !== reached[piece.stream])
      return {
        ok: false,
        reason: `The place answered ${piece.stream} from byte ${String(piece.offset)} where its reader holds the first ${String(reached[piece.stream])}, so the read was refused rather than lose or repeat bytes.`,
      }
    reached[piece.stream] = piece.offset + base64Bytes(piece.data)
  }
  return { ok: true, reached }
}

export const PlaceFileKindSchema = Schema.Literals([
  "file",
  "directory",
  "symlink",
  "other",
])

export const PlaceAnswerSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("run"),
    stdout: Schema.String,
    stderr: Schema.String,
    exitCode: Schema.NullOr(Schema.Int),
    signal: Schema.NullOr(Text).annotate({
      description: "The name of the signal that ended the command, if one did.",
    }),
    folder: Schema.String,
    cwd: commandCwd,
  }),
  Schema.Struct({
    kind: Schema.Literal("process.start"),
    processId: Text,
    outsideSandbox: Schema.optional(Schema.Literal(true)).annotate({
      description:
        "Set when the process started outside the place's sandbox, as the call asked.",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("process.output"),
    output: Schema.Array(PlaceOutputPieceSchema),
    exit: Schema.NullOr(PlaceExitSchema).annotate({
      description:
        "Set only once the answer carries the last byte of both channels: the process's exit code, and the name of the signal that ended it.",
    }),
    notes: Schema.optional(Schema.String).annotate({
      description:
        "Text the Gateway adds for the person after the process's own output, such as what it brought back from the place; it is not part of either channel and moves no offset.",
    }),
    jobs: PlaceJobsLeftSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("process.status"),
    exit: Schema.NullOr(PlaceExitSchema),
    jobs: PlaceJobsLeftSchema,
  }),
  Schema.Struct({
    kind: Schema.Literals([
      "process.write",
      "process.close_stdin",
      "process.stop",
      "process.job",
      "process.job_ended",
      "file.write",
      "file.mkdir",
      "file.remove",
      "file.message",
      "mcp.watch",
    ]),
  }),
  Schema.Struct({
    kind: Schema.Literal("file.read"),
    content: Base64,
    size: Count,
    revision: Schema.optional(Text),
  }),
  Schema.Struct({
    kind: Schema.Literal("file.stat"),
    exists: Schema.Boolean,
    type: Schema.NullOr(PlaceFileKindSchema),
    size: Schema.NullOr(Count),
  }),
  Schema.Struct({ kind: Schema.Literal("file.realpath"), path: Text }),
  Schema.Struct({
    kind: Schema.Literal("file.list"),
    entries: Schema.Array(
      Schema.Struct({ name: Text, type: PlaceFileKindSchema }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("mcp.call"), result: Schema.Json }),
  Schema.Struct({
    kind: Schema.Literal("session"),
    folder: Text,
    cwd: Schema.optional(Text).annotate({
      description:
        "The working directory for relative operations when it differs from the Task folder.",
    }),
    environment: Schema.Record(Schema.String, Schema.String),
    folders: Schema.optional(
      Schema.Array(Schema.Struct({ folderId: Text, folder: Text })),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("pull") }),
])
export type PlaceAnswer = Schema.Schema.Type<typeof PlaceAnswerSchema>

export const PLACE_FILES_AWAIT_CHECKOUT =
  "This Task is not checked out in this place, so its files reach it at task_files checkout."

const FOLDER_AWAITS_CHECKOUT_REMEDY = "task_files checkout puts it there"

function folderAwaitsCheckout(folderName: string, place: string) {
  return `the Folder ${folderName}/ is not checked out in ${place} yet, so it is not there`
}

export function placeFolderAwaitsCheckoutMessage(input: {
  readonly path: string
  readonly folderName: string
  readonly place: string
  readonly written: boolean
}) {
  return `${input.path} ${input.written ? "was not written" : "could not be read"}: ${folderAwaitsCheckout(input.folderName, input.place)}. ${FOLDER_AWAITS_CHECKOUT_REMEDY}, or task_files read, edit and write use the file without a checkout.`
}

export function placeFolderAwaitsCheckoutNote(input: {
  readonly folderName: string
  readonly place: string
}) {
  const reason = folderAwaitsCheckout(input.folderName, input.place)
  return `${reason.charAt(0).toUpperCase()}${reason.slice(1)}: ${FOLDER_AWAITS_CHECKOUT_REMEDY}.`
}

export function placeTextNamesFolder(
  text: string,
  folderName: string,
  folderPath: string,
) {
  if (text.includes(folderPath)) return true
  const escaped = folderName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
  return new RegExp(
    `(?:^|[\\s'"=:(<>|;&])(?:\\./)?${escaped}(?:/|$|[\\s'":;)&|<>])`,
    "u",
  ).test(text)
}

export function placeFolderOfPath(input: {
  readonly folderNames: ReadonlyArray<string>
  readonly folder: string
  readonly path: string
}) {
  return input.folderNames.find(
    (name) =>
      input.path === `${input.folder}/${name}` ||
      input.path.startsWith(`${input.folder}/${name}/`),
  )
}

export function placeFoldersNamedIn(input: {
  readonly folderNames: ReadonlyArray<string>
  readonly folder: string
  readonly texts: ReadonlyArray<string>
}) {
  return input.folderNames.filter((name) =>
    input.texts.some((text) =>
      placeTextNamesFolder(text, name, `${input.folder}/${name}`),
    ),
  )
}

export function placeFolderAwaitsCheckout(message: string) {
  return (
    message.includes(" is not checked out in ") &&
    message.includes(FOLDER_AWAITS_CHECKOUT_REMEDY)
  )
}

export const PlaceCallResultSchema = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), answer: PlaceAnswerSchema }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: Schema.Literals([
      "unreachable",
      "refused",
      "interrupted",
      "failed",
      "local",
    ]),
    message: Text,
  }),
])
export type PlaceCallResult = Schema.Schema.Type<typeof PlaceCallResultSchema>

export const PlaceCallRequestSchema = Schema.Struct({
  placeId: Schema.optional(Text),
  placeInUse: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "Set when the call omitted its Place and placeId refers to the Attempt’s selected Place. The Gateway can then route operations on an existing ID to the Place holding it.",
  }),
  toolCallId: Text,
  toolName: Text,
  inputDigest: Schema.optional(Text),
  operation: PlaceOperationSchema,
  context: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "Set by the runner for a call it makes itself to tell its harness about the place, such as reading the folder's AGENTS.md or copying skills in: no tool of the Task made it, so it is not recorded as one of the Task's tool calls.",
  }),
  approvedBy: Schema.optional(Text).annotate({
    description:
      "The id of the harness's own tool call this call carries out, such as the Codex patch whose edit card the person approved: a read or write of a path that card showed, in the place it named, is not asked again while that tool call runs.",
  }),
})
export type PlaceCallRequest = Schema.Schema.Type<typeof PlaceCallRequestSchema>

export const PLACE_TASK_ENDED_MCP_METHOD = "notifications/outer/task_ended"

export const PLACE_JOB_MCP_METHOD = "outer/place_job"

export const TASK_FILE_MCP_METHOD = "outer/task_file"

export const TaskFileAskSchema = Schema.Struct({ callId: Text, path: Text })

export const TaskFileAnswerSchema = Schema.Struct({
  name: Text,
  content: Base64,
  size: Count,
})

export const PLACE_JOB_STOP_MCP_METHOD = "notifications/outer/place_job_stop"

export const PlaceJobReportSchema = Schema.Struct({
  task: Text,
  job: Text,
  command: Text,
  running: Schema.Boolean,
}).annotate({
  identifier: "PlaceJobReport",
  description:
    "A tool server's request telling the Gateway that a job it runs for one Task, such as a shell left running in the background, started (running true) or ended (running false): the Task's close check lists it while it runs, and the Task's forced ending sends the server the place job stop notification naming the job.",
})
export type PlaceJobReport = Schema.Schema.Type<typeof PlaceJobReportSchema>

export const PlaceJobAnswerSchema = Schema.Struct({
  heard: Schema.Boolean,
  ended: Schema.optional(Schema.Literal(true)),
}).annotate({
  identifier: "PlaceJobAnswer",
  description:
    "The Gateway's answer to a place job report: heard is true once the Gateway has recorded it for that Task, so the server counts it as told; heard false with ended true means the Task is settled, cancelled or unknown, so the server ends what it holds for it; any other answer or an error leaves the report untold, and the server reports it again.",
})
export type PlaceJobAnswer = Schema.Schema.Type<typeof PlaceJobAnswerSchema>
