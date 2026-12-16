import { Schema } from "effect"
import {
  LinkChaosConfigSchema,
  ModelChaosConfigSchema,
} from "#environment-driver/chaos-contracts"
import {
  ConversationMatchSchema,
  CacheControlSchema,
  ScriptActionSchema,
  ScriptRulesSchema,
} from "#environment-driver/model-server"
import {
  API_CLIENT_MAX_RESPONSE_BYTES,
  ApiInputSchema,
} from "@outer/api-client"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { ContractRevisionSchema } from "@outer/gate/contracts/contract-rule"
import { RuntimeRpcClientMethodSchema } from "@outer/gate/contracts/runtime-rpc"
import { ModelRequestSelectionSchema } from "#environment-driver/model-requests"
import {
  LatencySeriesFields,
  SpanQuerySchema,
  TimingSchema,
} from "#environment-driver/timing-contracts"

export const INVESTIGATION_REPORT_SCHEMA_VERSION =
  "outer.investigation-report.v1" as const

export const GITHUB_SITES = [
  "github.com",
  "api.github.com",
  "api.githubcopilot.com",
] as const
export const GITHUB_STANDIN_REPOSITORY = "example-owner/example-repo"
export const EXE_SITE = "exe.dev"
export const LINQ_SITES = [
  "api.linqapp.com",
  "prod.zero-service.linqapp.com",
  "webhook.linqapp.com",
] as const
export const SLACK_SITES = ["slack.com", "mcp.slack.com"] as const
export const DISCORD_SITES = [
  "discord.com",
  "gateway.discord.gg",
  "cdn.discordapp.com",
] as const
export const TELEGRAM_SITES = ["api.telegram.org"] as const
export const GOOGLE_SITES = [
  "accounts.google.com",
  "oauth2.googleapis.com",
  "gmailmcp.googleapis.com",
  "calendarmcp.googleapis.com",
  "drivemcp.googleapis.com",
  "docsmcp.googleapis.com",
  "sheetsmcp.googleapis.com",
  "slidesmcp.googleapis.com",
  "chatmcp.googleapis.com",
  "tasksmcp.googleapis.com",
  "people.googleapis.com",
] as const
export const GOOGLE_PRODUCT_SCOPES = {
  gmail: "https://www.googleapis.com/auth/gmail.modify",
  calendar: "https://www.googleapis.com/auth/calendar.events",
  drive: "https://www.googleapis.com/auth/drive.readonly",
  docs: "https://www.googleapis.com/auth/documents",
  sheets: "https://www.googleapis.com/auth/spreadsheets",
  slides: "https://www.googleapis.com/auth/presentations",
  chat: "https://www.googleapis.com/auth/chat.messages.readonly",
  tasks: "https://www.googleapis.com/auth/tasks",
  contacts: "https://www.googleapis.com/auth/contacts.readonly",
} as const

export const MAX_FRAME_BYTES = 1_048_576
export const MAX_RESULT_BYTES = API_CLIENT_MAX_RESPONSE_BYTES
export const MAX_RECORD_BYTES = 268_435_456
const LINK_DELAY_MAX_MS = 1_000
export const DeadlineSchema = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 1_800_000 }),
)
const NextTaskRequestFields = {
  taskId: Schema.NonEmptyString,
  match: Schema.optional(ConversationMatchSchema),
  timeoutMs: Schema.optional(DeadlineSchema),
}
export const DriverErrorCodeSchema = Schema.Literals([
  "invalid_input",
  "unavailable",
  "unauthorized",
  "deadline_exceeded",
  "operation_failed",
  "verification_failed",
  "output_failed",
  "limit_exceeded",
])
export const RefusalSchema = Schema.Struct({
  code: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.Int),
  source: Schema.NullOr(Schema.Literals(["response_code", "message_prefix"])),
})
export class DriverError extends Schema.TaggedError<DriverError>()(
  "DriverError",
  {
    code: DriverErrorCodeSchema,
    message: Schema.String,
    refusal: Schema.optional(RefusalSchema),
  },
) {}

export const ControlFailureSchema = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.Struct({
    code: DriverErrorCodeSchema,
    message: Schema.String,
  }),
})

export const driverError = (
  code: typeof DriverErrorCodeSchema.Type,
  message: string,
) => new DriverError({ code, message })

export const GatewayBuildSchema = Schema.Struct({
  file: Schema.NonEmptyString,
  root: Schema.NonEmptyString,
  releaseRoot: Schema.optional(Schema.NonEmptyString),
}).annotate({
  description:
    "Another app build for this Gateway: its own checkout at root, built and prepared there, with that checkout's prepared product distribution at file and, when given, the compiled Gateway release root its host-runtime-release script printed as releaseRoot; without releaseRoot it uses the driver's.",
})

export const StartSchema = Schema.Struct({
  root: Schema.NonEmptyString,
  distribution: Schema.optional(GatewayBuildSchema),
  output: Schema.optional(Schema.NonEmptyString),
  modelOrigins: Schema.optional(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(32)),
  ),
  modelAdapters: Schema.optional(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(8)),
  ),
  modelInputs: Schema.optional(
    Schema.Record(Schema.NonEmptyString, Schema.Array(Schema.NonEmptyString)),
  ),
  models: Schema.optional(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(100)),
  ),
  timeoutMs: Schema.optional(DeadlineSchema),
  logLevel: Schema.optional(Schema.Literals(["debug", "info"])),
  spans: Schema.optional(
    Schema.Union([Schema.Boolean, Schema.Literal("agents")]),
  ).annotate({
    description:
      "Collect all Gateway spans with true, or only agent, model and tool spans with agents.",
  }),
  profile: Schema.optional(Schema.Literals(["cpu", "heap"])).annotate({
    description:
      "Each Gateway of the environment runs under Bun's CPU or heap profiler and writes one .cpuprofile or .heapprofile into profiles in its root each time it exits, as env.restart, env.gateway-stop and env.stop end it.",
  }),
  secureRoute: Schema.optional(Schema.Boolean),
  frontEntrance: Schema.optional(
    Schema.Union([
      Schema.Boolean,
      Schema.Struct({ forwarded: Schema.Boolean }),
    ]),
  ),
  networkOptions: Schema.optional(
    Schema.Union([
      Schema.Boolean,
      Schema.Record(
        Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,47}$/u)),
        Schema.Struct({
          on: Schema.optional(Schema.Boolean),
          settings: Schema.optional(
            Schema.Record(
              Schema.String,
              Schema.Union([Schema.String, Schema.Boolean, Schema.Number]),
            ),
          ),
        }),
      ),
    ]),
  ),
  homeFrom: Schema.optional(Schema.NonEmptyString),
  machinePolicyFile: Schema.optional(Schema.NonEmptyString),
  marketplace: Schema.optional(
    Schema.String.check(Schema.isPattern(/^(?:https?|file):\/\/\S+$/u)),
  ),
  placeRelease: Schema.optional(
    Schema.String.check(Schema.isPattern(/^https?:\/\/\S+\/$/u)),
  ).annotate({
    description:
      "The folder of a release's place packages (outer-place-<platform>-<arch>.tar.gz), laid out as releases/download/outer-v<version>/, that the Gateway names to a joining machine that does not hold the runtime it runs, as a published build names its own release.",
  }),
  placeSigningKeySha256: Schema.optional(
    Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  ).annotate({
    description:
      "The SHA-256 of the DER public key that signed placeRelease's place packages, which the Gateway puts in a join token's install line as --signing-key-sha256, as a published build names its own key.",
  }),
  computerId: Schema.optional(ComputerIdSchema),
  computerName: Schema.optional(
    Schema.NonEmptyString.check(Schema.isMaxLength(100)),
  ).annotate({
    description:
      "The name the Gateway's computer takes when it is first made, as OUTER_COMPUTER_DISPLAY_NAME gives a provisioned computer; without it the computer takes this host's name.",
  }),
  backups: Schema.optional(
    Schema.Struct({
      everySeconds: Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: 3600 }),
      ),
    }),
  ).annotate({
    description:
      "The Gateway takes its scheduled backups as a hosted computer's does, every everySeconds, into <root>/backups, keeping the newest two.",
  }),
  webApp: Schema.optional(Schema.Boolean),
  tailnet: Schema.optional(Schema.Boolean),
  onboarded: Schema.optional(
    Schema.NonEmptyString.check(Schema.isMaxLength(100)),
  ),
  sites: Schema.optional(
    Schema.Array(
      Schema.Union([
        Schema.String.check(
          Schema.isPattern(/^(?:[a-z0-9-]+\.)+test$/u),
          Schema.isMaxLength(253),
        ),
        Schema.Literals(GITHUB_SITES),
        Schema.Literal(EXE_SITE),
        Schema.Literals(LINQ_SITES),
        Schema.Literals(SLACK_SITES),
        Schema.Literals(DISCORD_SITES),
        Schema.Literals(TELEGRAM_SITES),
        Schema.Literals(GOOGLE_SITES),
      ]),
    ).check(Schema.isMaxLength(24)),
  ),
  outsideHosts: Schema.optional(
    Schema.Array(
      Schema.Struct({
        host: Schema.String.check(
          Schema.isPattern(/^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/u),
          Schema.isMaxLength(253),
        ),
        reason: Schema.NonEmptyString.check(Schema.isMaxLength(500)),
      }),
    ).check(Schema.isMaxLength(16)),
  ).annotate({
    description:
      "The hosts outside this environment that its Gateways may reach, each with why the run needs it. A Gateway the driver starts reaches only its stand-in sites, loopback and these; a lookup or a connection to any other host is refused by name, and the list starts empty.",
  }),
})

export const CommandSchema = Schema.Struct({
  operation: Schema.NonEmptyString,
  input: Schema.Json,
  gateway: Schema.optional(Schema.NonEmptyString),
  person: Schema.optional(Schema.NonEmptyString),
  app: Schema.optional(Schema.NonEmptyString),
})
export type DriverCommand = typeof CommandSchema.Type
const LaunchSchema = Schema.Struct({
  executable: Schema.NonEmptyString,
  args: Schema.Array(Schema.String),
  cwd: Schema.NonEmptyString,
})
export type DriverLaunch = typeof LaunchSchema.Type

export const InspectionInputSchema = Schema.Struct({
  taskId: Schema.NonEmptyString,
  attemptId: Schema.optional(Schema.NonEmptyString),
  view: Schema.optional(
    Schema.Literals(["snapshot", "history", "entry", "artifact"]),
  ),
  entryId: Schema.optional(Schema.NonEmptyString),
  contentAddress: Schema.optional(
    Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  ),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
  ),
  cursor: Schema.optional(Schema.String),
})

export const PointerSchema = Schema.String.check(
  Schema.isPattern(/^(?:\/(?:[^~]|~[01])*)?$/u),
  Schema.isMaxLength(1024),
)

export const ApiInvocationSchema = Schema.Struct({
  operationId: Schema.NonEmptyString,
  input: Schema.optional(ApiInputSchema),
  contractRevision: Schema.optional(ContractRevisionSchema),
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 })),
  ),
  correlationId: Schema.optional(Schema.NonEmptyString),
  select: Schema.optional(PointerSchema),
  from: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  filter: Schema.optional(
    Schema.Struct({ pointer: PointerSchema, equals: Schema.Json }),
  ),
})

export const EffectCheckSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("artifact"),
    taskId: Schema.NonEmptyString,
    contentAddress: Schema.String.check(
      Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
    ),
    sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  }),
  Schema.Struct({
    kind: Schema.Literal("journal"),
    taskId: Schema.NonEmptyString,
    entryId: Schema.NonEmptyString,
    pointer: PointerSchema,
    equals: Schema.Json,
  }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    taskId: Schema.NonEmptyString,
    path: Schema.NonEmptyString,
    exists: Schema.optional(Schema.Boolean),
    equals: Schema.optional(Schema.String),
    sha256: Schema.optional(
      Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    taskId: Schema.NonEmptyString,
    outcome: Schema.Literals(["succeeded", "failed", "canceled"]),
  }),
])

const WaitSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("api"),
    query: ApiInvocationSchema,
    pointer: PointerSchema,
    expect: Schema.Union([
      Schema.Struct({ equals: Schema.Json }),
      Schema.Struct({ present: Schema.Boolean }),
      Schema.Struct({ contains: Schema.Json }),
    ]),
    retryStatuses: Schema.optional(
      Schema.Array(Schema.Literals([400, 404, 409, 503])).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(4),
      ),
    ),
    steadyForMs: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 })),
    ).annotate({
      description:
        "Met only once the expectation has held, with the same selected value, on reads spanning at least this many milliseconds; a changed value starts the span again.",
    }),
    timeoutMs: DeadlineSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("attempt"),
    taskId: Schema.NonEmptyString,
    attemptId: Schema.NonEmptyString,
    timeoutMs: DeadlineSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("model"),
    taskId: Schema.optional(Schema.NonEmptyString),
    match: Schema.optional(ConversationMatchSchema),
    count: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 128 })),
    ),
    timeoutMs: DeadlineSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    taskId: Schema.NonEmptyString,
    settled: Schema.optional(Schema.Boolean),
    timeoutMs: DeadlineSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("effect"),
    check: EffectCheckSchema,
    timeoutMs: DeadlineSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("process"),
    processId: Schema.NonEmptyString,
    timeoutMs: DeadlineSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("process"),
    taskId: Schema.NonEmptyString,
    present: Schema.Boolean,
    timeoutMs: DeadlineSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("process"),
    descendantsOf: Schema.Int.check(Schema.isGreaterThan(0)),
    except: Schema.optional(
      Schema.Array(Schema.Int.check(Schema.isGreaterThan(0))).check(
        Schema.isMaxLength(1000),
      ),
    ),
    present: Schema.Boolean,
    timeoutMs: DeadlineSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("sign-in"),
    waiting: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 })),
    timeoutMs: DeadlineSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("update"),
    timeoutMs: DeadlineSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("log"),
    match: Schema.NonEmptyString,
    after: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    ).annotate({
      description:
        "The line of the Gateway's log to look from, as a cursor env.logs or an earlier log wait gave; from its first line when left out.",
    }),
    timeoutMs: DeadlineSchema,
  }).annotate({
    description:
      "Met once the Gateway has written a log entry holding match from the line after on; answers the first 16 such entries as lines and the cursor to pass as after next.",
  }),
  Schema.Struct({
    kind: Schema.Literal("socket"),
    connectionId: Schema.NonEmptyString,
    type: Schema.NonEmptyString,
    after: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    match: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    timeoutMs: DeadlineSchema,
  }),
])

const LabelSchema = Schema.NonEmptyString.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,47}$/u),
)

export const TailnetControlSchema = Schema.Struct({
  signIn: Schema.optional(Schema.Literal(true)),
  expire: Schema.optional(Schema.Literal(true)),
  approve: Schema.optional(Schema.Literal(true)),
  tagged: Schema.optional(Schema.Boolean),
  relayed: Schema.optional(Schema.Boolean),
  kill: Schema.optional(Schema.Literal(true)),
  certificates: Schema.optional(Schema.Boolean),
  approval: Schema.optional(Schema.Boolean),
  notReadyForMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 300_000 })),
  ),
}).annotate({
  description:
    "Plays the scripted tailnet for the step's Gateway: signIn completes its device's pending sign-in, expire lapses its sign-in, approve approves it, tagged tags or untags it, relayed sends its traffic with the devices it reaches through Tailscale's relay or lets it go direct again, notReadyForMs has its device read its certificate as not issued for that many milliseconds while it keeps running, serving and carrying its proxy, so the Tailscale option reads starting, and 0 ends that at once, kill ends its Tailscale helper with SIGKILL; certificates and approval turn the tailnet's HTTPS Certificates and device approval on or off.",
})

const LinqPhoneSchema = Schema.String.check(
  Schema.isPattern(/^\+[1-9][0-9]{6,14}$/u),
)

const McpEventsControlSchema = Schema.Struct({
  hostname: Schema.optional(Schema.NonEmptyString),
  emit: Schema.optional(
    Schema.Struct({
      name: Schema.NonEmptyString,
      channel: Schema.NonEmptyString,
      eventId: Schema.optional(Schema.NonEmptyString),
      data: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
  truncate: Schema.optional(Schema.Boolean),
  nextPollMs: Schema.optional(Schema.Number.check(Schema.isInt())),
  heartbeatMs: Schema.optional(Schema.Number.check(Schema.isInt())),
  refuse: Schema.optional(Schema.Literals(["none", "forbidden"])),
  dropStreams: Schema.optional(Schema.Boolean),
  oauth: Schema.optional(
    Schema.Union([
      Schema.Literal("off"),
      Schema.Struct({
        accessSeconds: Schema.Int.check(
          Schema.isBetween({ minimum: 1, maximum: 86_400 }),
        ),
        refuseRefresh: Schema.optional(Schema.Boolean),
      }),
    ]),
  ).annotate({
    description:
      "Has the site's /mcp take only an OAuth access token it issued, refusing any other with 401 and its protected-resource metadata, as a server that signs in with OAuth: its /authorize redirects back at once with a code, its /token issues an access token that lasts accessSeconds and a refresh token, and takes that refresh token for a new access token unless refuseRefresh; off ends it.",
  }),
})
export type McpEventsControl = typeof McpEventsControlSchema.Type

const RexControlSchema = Schema.Struct({
  server: Schema.optional(Schema.Literals(["running", "stopped"])),
  args: Schema.optional(
    Schema.Array(Schema.String).check(Schema.isMaxLength(64)),
  ),
}).annotate({
  description:
    "Plays Rex installed on the step's Gateway's computer, with the machine's own rex binary: running starts a Rex server of the environment's own, as Rex runs it for the person, under the Gateway's home with its state in <root>/rex, and links that rex into Rex's install under that home; stopped stops it as the person quitting it would; args runs rex with those arguments against that server, never the machine's own, and gives back its exitCode, stdout, stderr and json, its output parsed when it is JSON, with serverPid, the process the driver holds for the server. args are taken only for server status, ls, session inspect, block ls, capture, block call of process or input_mode, send and kill, each flag on its own and only the flags those take, so nothing it runs reaches or starts another server; anything else is refused with invalid_input. The server stops when the environment ends. A machine without rex answers unavailable.",
})
export type RexControl = typeof RexControlSchema.Type

const OuterControlSchema = Schema.Struct({
  args: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(64),
    ),
  ),
  session: Schema.optional(Schema.NonEmptyString),
  pty: Schema.optional(
    Schema.Struct({
      cols: Schema.Int.check(Schema.isBetween({ minimum: 20, maximum: 500 })),
      rows: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 200 })),
    }),
  ),
  type: Schema.optional(Schema.String.check(Schema.isMaxLength(65_536))),
  keys: Schema.optional(
    Schema.Array(
      Schema.Literals([
        "C-]",
        "C-c",
        "C-d",
        "Enter",
        "Escape",
        "Tab",
        "Backspace",
        "Up",
        "Down",
        "Right",
        "Left",
      ]),
    ).check(Schema.isMaxLength(64)),
  ),
  waitFor: Schema.optional(
    Schema.Struct({
      text: Schema.NonEmptyString,
      after: Schema.optional(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      ),
      timeoutMs: Schema.optional(DeadlineSchema),
    }),
  ),
  end: Schema.optional(Schema.Literal(true)),
  timeoutMs: Schema.optional(DeadlineSchema),
}).annotate({
  description:
    "Runs this checkout's outer command, the one a person types, with args against the step's Gateway, signed in as the step's person through that person's outer login profile in the Gateway's root, with HOME, TMPDIR, PATH, LANG and TERM of its own and nothing of the driver's or the owner's. Without session it runs the command to its exit, within timeoutMs (30 s by default, then it is killed and the step fails with deadline_exceeded), and gives back exitCode, stdout and stderr. With session start it runs the command under a pseudo-terminal of pty's size (100 by 30 by default) and keeps it running; a later step names the sessionId it gave back to type text and then keys into it, waitFor text to appear in its screen, or end it, which hangs it up and kills it by pid when it has not exited within five seconds. A session step gives back sessionId, pid (the command's process), screen (the command's output so far with terminal escape sequences removed, each move to another line read as a line break, its last 64 KiB characters), cursor (the count of characters it has shown), exited, exitCode and signal. waitFor looks at what was shown from its after cursor on, or from just before the step's typing, or else from the start, up to its timeoutMs (10 s by default), and fails with deadline_exceeded naming the text, or with operation_failed once the command has exited without showing it. Commands that act on the computer rather than as the person, such as env, serve, install, stop, kill, update and policy, are refused with invalid_input. Every session ends when the environment stops.",
})
export type OuterControl = typeof OuterControlSchema.Type

const PlaceRunnerControlSchema = Schema.Struct({
  runner: Schema.String,
  start: Schema.optional(
    Schema.Struct({
      token: Schema.String,
      variables: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      name: Schema.optional(Schema.String),
      untilReleased: Schema.optional(Schema.Boolean),
      timeout: Schema.optional(Schema.String),
      reconnectFor: Schema.optional(Schema.String),
      ephemeral: Schema.optional(Schema.Boolean),
      runtime: Schema.optional(Schema.Literals(["installed", "none"])),
      envOnly: Schema.optional(Schema.Array(Schema.String)),
      noEnv: Schema.optional(Schema.Boolean),
      via: Schema.optional(Schema.Literals(["phone", "stranger"])),
    }),
  ),
  stop: Schema.optional(Schema.Literal("job_ends")),
  waitForExitMs: Schema.optional(
    Schema.Number.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(120_000),
    ),
  ),
}).annotate({
  description:
    "Plays a machine Outer did not start, such as a CI runner, beside the environment's Gateway: start first installs Outer's place package for this build in <root>/runners/<runner>/place, as `install.sh --place` would in the job's setup step (its exec server and the runtime this Gateway runs, named by digest), unless runtime is none, which runs this build's exec server with no runtime beside it, as a machine that installed nothing; then it runs that exec server as `outer-exec-server join` (with --until-released unless untilReleased is false, and timeout, reconnectFor, name, ephemeral, --no-env for noEnv and --env-only for envOnly when given) in <root>/runners/<runner>, with HOME there, the token in OUTER_PLACE_TOKEN (never an argument; it is redacted) and variables as the job's environment (GITHUB_REPOSITORY and the like, which the place takes as labels), and waits up to 20 s for it to say it joined or was refused; via names a device of the environment's scripted tailnet the runner reaches the token's addresses through, as a machine on that tailnet does: each address in the runner's copy of the token becomes a loopback stand-in for the runner's own tailnet route, which carries each connection from that device to the Gateway's device on the scripted tailnet, where only a port the Gateway's Tailscale helper forwards answers; stop job_ends ends the job as a runner ending a job does: SIGTERM, 5 s, then every process under it and the runner itself SIGKILLed; waitForExitMs waits up to that long for the runner to exit. Each answer gives the runner's pid, state (running or exited), exitCode, signal, joinedAs (the place's name it printed), refused (the reason it printed) and its last 40 log lines. Every runner's job ends when the environment ends.",
})
export type PlaceRunnerControl = typeof PlaceRunnerControlSchema.Type

export const LinqControlSchema = Schema.Struct({
  redeliver: Schema.optional(
    Schema.Struct({
      messageId: Schema.NonEmptyString,
      timeoutMs: Schema.optional(DeadlineSchema),
    }),
  ).annotate({
    description:
      "Deliver the original inbound event again by its returned messageId, through the current subscriptions, as a provider retry. With timeoutMs, retry until a relay accepts the event or the time elapses.",
  }),
  text: Schema.optional(
    Schema.Struct({
      from: LinqPhoneSchema,
      to: Schema.optional(LinqPhoneSchema),
      body: Schema.String.check(Schema.isMaxLength(40_000)),
      media: Schema.optional(
        Schema.Array(
          Schema.Struct({
            filename: Schema.NonEmptyString.check(Schema.isMaxLength(255)),
            mimeType: Schema.NonEmptyString.check(Schema.isMaxLength(255)),
            text: Schema.optional(
              Schema.String.check(Schema.isMaxLength(MAX_FRAME_BYTES / 2)),
            ),
            dataBase64: Schema.optional(
              Schema.String.check(Schema.isMaxLength(MAX_FRAME_BYTES / 2)),
            ).annotate({
              description:
                "The file's bytes in base64, such as a recorded voice memo, in place of text.",
            }),
            failFetches: Schema.optional(
              Schema.Int.check(
                Schema.isGreaterThanOrEqualTo(0),
                Schema.isLessThanOrEqualTo(100),
              ),
            ).annotate({
              description:
                "How many fetches of the file Linq answers 503 before it serves the file, as a download that fails.",
            }),
          }),
        ).check(Schema.isMaxLength(10)),
      ),
      pushed: Schema.optional(Schema.Boolean),
    }),
  ),
  relay: Schema.optional(Schema.Literals(["cut", "stalled", "restored"])),
}).annotate({
  description:
    "Plays the Linq stand-in: relay cut closes every open relay socket and refuses new ones until restored; relay stalled leaves every open relay socket open but has it carry nothing either way, no text and no answer to a ping, as a connection whose far end went away without closing it, while a socket opened after it is served as usual; text then plays a phone at from texting the line to (or the only account's line), routed only when the line is Dedicated or from is one of its Shared line's contacts, stored in that chat and sent as message.received to the account's subscriptions, or with pushed false stored and sent to none, as a push Linq lost. Every answer carries the stand-in's state, without a key or signing secret.",
})

const GoogleAccountSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._+-]*(?:@[a-z0-9-]+(?:\.[a-z0-9-]+)+)?$/u),
  Schema.isMaxLength(254),
)

const GoogleControlSchema = Schema.Struct({
  signInAs: Schema.optional(GoogleAccountSchema).annotate({
    description:
      "The Google account that consents next, as an email or as a name read as <name>@google.test, made when the stand-in does not know it; a login_hint naming an account the stand-in knows wins. It holds for the next consent only.",
  }),
  untick: Schema.optional(
    Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(512))).check(
      Schema.isMaxLength(64),
    ),
  ).annotate({
    description:
      "Scopes the person unticks at the next consent only, which that consent does not grant; openid, email, profile and the userinfo scopes are never unticked.",
  }),
  accessSeconds: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 })),
  ).annotate({
    description:
      "The expires_in, in seconds, of every access token issued after this step; 3599 until set.",
  }),
  expire: Schema.optional(GoogleAccountSchema).annotate({
    description:
      "Expires every access token of this account now, so the MCP hosts refuse it 401 and a refresh is needed.",
  }),
  installedApp: Schema.optional(Schema.Boolean).annotate({
    description:
      "true has every later consent ignore include_granted_scopes, as Google does for an installed app's client such as a Desktop one, so its token and its scope hold only what that consent asked for and was granted; false, the default, joins earlier grants under include_granted_scopes.",
  }),
}).annotate({
  description:
    "Plays the Google stand-in: who consents next and what they untick, how long access tokens last, and expiring an account's access tokens. Every answer carries state: each account's email and grants by client name, every consent in order, and the count of tokens issued and revoked, never a token, code or secret.",
})
export type GoogleControl = typeof GoogleControlSchema.Type

const StandInAttachmentFields = {
  filename: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
  mimeType: Schema.NonEmptyString.check(Schema.isMaxLength(120)),
  text: Schema.optional(
    Schema.String.check(Schema.isMaxLength(MAX_FRAME_BYTES / 2)),
  ),
  dataBase64: Schema.optional(
    Schema.String.check(Schema.isMaxLength(MAX_FRAME_BYTES / 2)),
  ),
  failFetches: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(100),
    ),
  ),
}

const SlackControlSchema = Schema.Struct({
  message: Schema.optional(
    Schema.Struct({
      app: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(80))),
      channel: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      ),
      channelName: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      channelType: Schema.optional(
        Schema.Literals(["im", "channel", "group", "mpim"]),
      ),
      from: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      username: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      text: Schema.String.check(Schema.isMaxLength(40_000)),
      threadTs: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      ),
      eventType: Schema.optional(Schema.Literals(["message", "app_mention"])),
      files: Schema.optional(
        Schema.Array(Schema.Struct(StandInAttachmentFields)).check(
          Schema.isMaxLength(10),
        ),
      ),
      pushed: Schema.optional(Schema.Boolean),
    }),
  ),
  action: Schema.optional(
    Schema.Struct({
      app: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(80))),
      channel: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      messageTs: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      from: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      username: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      actionId: Schema.NonEmptyString.check(Schema.isMaxLength(255)),
      blockId: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(255)),
      ),
      value: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
    }),
  ),
  socket: Schema.optional(
    Schema.Literals(["disconnect", "cut", "stalled", "restored"]),
  ),
  rateLimitNext: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(20),
    ),
  ),
  typingUnavailable: Schema.optional(Schema.Boolean),
  oauth: Schema.optional(
    Schema.Struct({
      signInAs: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      accessSeconds: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 })),
      ),
      expire: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      refuseRefresh: Schema.optional(Schema.Boolean),
      untick: Schema.optional(
        Schema.Array(
          Schema.NonEmptyString.check(Schema.isMaxLength(120)),
        ).check(Schema.isMaxLength(64)),
      ),
    }),
  ),
}).annotate({
  description:
    "Plays the Slack stand-in: Socket Mode events_api messages/app_mentions and interactive block_actions, socket disconnect/cut/stalled/restored, Web API rate limiting and typing availability, and mcp.slack.com OAuth sign-in controls. Every answer carries state without tokens or secrets.",
})
export type SlackControl = typeof SlackControlSchema.Type

const DiscordControlSchema = Schema.Struct({
  message: Schema.optional(
    Schema.Struct({
      bot: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(80))),
      from: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      username: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      channel: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      ),
      channelName: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      channelType: Schema.optional(
        Schema.Literals([
          "dm",
          "guild_text",
          "public_thread",
          "private_thread",
        ]),
      ),
      guild: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      ),
      parentChannel: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      ),
      content: Schema.String.check(Schema.isMaxLength(4_000)),
      mentionBot: Schema.optional(Schema.Boolean),
      replyTo: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      ),
      attachments: Schema.optional(
        Schema.Array(Schema.Struct(StandInAttachmentFields)).check(
          Schema.isMaxLength(10),
        ),
      ),
      pushed: Schema.optional(Schema.Boolean),
    }),
  ),
  interaction: Schema.optional(
    Schema.Struct({
      bot: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(80))),
      from: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      username: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      channel: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      messageId: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
      customId: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
    }),
  ),
  gateway: Schema.optional(
    Schema.Literals(["reconnect", "cut", "stalled", "restored"]),
  ),
}).annotate({
  description:
    "Plays the Discord stand-in: Gateway v10 MESSAGE_CREATE and INTERACTION_CREATE events, guild/channel/thread/DM state, and Gateway reconnect/cut/stalled/restored. Every answer carries state without bot tokens.",
})
export type DiscordControl = typeof DiscordControlSchema.Type

const TelegramIdSchema = Schema.Union([
  Schema.Int,
  Schema.String.check(Schema.isPattern(/^-?[0-9]{1,20}$/u)),
])

const TelegramControlSchema = Schema.Struct({
  message: Schema.optional(
    Schema.Struct({
      bot: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(80))),
      from: TelegramIdSchema,
      username: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      firstName: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      chatId: Schema.optional(TelegramIdSchema),
      chatType: Schema.optional(
        Schema.Literals(["private", "group", "supergroup"]),
      ),
      chatTitle: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(120)),
      ),
      threadId: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
      text: Schema.optional(Schema.String.check(Schema.isMaxLength(4_096))),
      replyToMessageId: Schema.optional(
        Schema.Int.check(Schema.isGreaterThan(0)),
      ),
      attachments: Schema.optional(
        Schema.Array(
          Schema.Struct({
            kind: Schema.Literals([
              "photo",
              "document",
              "voice",
              "audio",
              "video",
            ]),
            ...StandInAttachmentFields,
          }),
        ).check(Schema.isMaxLength(10)),
      ),
      pushed: Schema.optional(Schema.Boolean),
    }),
  ),
  callback: Schema.optional(
    Schema.Struct({
      bot: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(80))),
      from: TelegramIdSchema,
      username: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      firstName: Schema.optional(
        Schema.NonEmptyString.check(Schema.isMaxLength(80)),
      ),
      chatId: TelegramIdSchema,
      messageId: Schema.Int.check(Schema.isGreaterThan(0)),
      data: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
    }),
  ),
  api: Schema.optional(Schema.Literals(["cut", "restored"])),
  richMessages: Schema.optional(Schema.Boolean),
}).annotate({
  description:
    "Plays the Telegram Bot API stand-in: long-polling getUpdates, message and callback_query injection, file uploads/downloads, rich message toggle, and API cut/restored. Every answer carries state without bot tokens.",
})
export type TelegramControl = typeof TelegramControlSchema.Type

export const InvariantNameSchema = Schema.Literals([
  "no-leaked-secrets",
  "no-credential-patterns-in-model",
  "no-open-streams",
  "no-pending-model-requests",
  "gateways-alive",
  "no-unhandled-gateway-errors",
  "no-dangling-staging-files",
  "no-stuck-active-tasks",
  "journal-sqlite-parity",
])
export type InvariantName = typeof InvariantNameSchema.Type

const KnownBugNameSchema = Schema.NonEmptyString.check(Schema.isMaxLength(100))

export const MaskModeSchema = Schema.Literals(["mask", "run"])
export type MaskMode = typeof MaskModeSchema.Type

export const KnownBugSchema = Schema.Struct({
  id: KnownBugNameSchema,
  reason: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(400))),
  invariant: Schema.optional(InvariantNameSchema),
  stepId: Schema.optional(KnownBugNameSchema),
  errorCode: Schema.optional(DriverErrorCodeSchema),
  match: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(200))),
}).annotate({
  description:
    "Declares a known bug mask. Under masks='mask' (default), matching failures are recorded as masked without stopping exploration or suite runs. Under masks='run', masks are lifted and matching failures fail hard so fixes can be verified.",
})
export type KnownBug = typeof KnownBugSchema.Type

export const OperationSchemas = {
  "env.gateways": Schema.Struct({}),
  "env.pair": Schema.Struct({
    name: LabelSchema,
    code: Schema.optional(Schema.NonEmptyString).annotate({
      description:
        "A computer pairing code the approver already made, such as the one an agent's Connect a device card shows, which the new Gateway joins with; without it the driver makes one as the approver's person.",
    }),
    vouchedBy: Schema.optional(LabelSchema),
    person: Schema.optional(LabelSchema),
    timeoutMs: Schema.optional(DeadlineSchema),
    distribution: Schema.optional(GatewayBuildSchema),
    homeFrom: Schema.optional(Schema.NonEmptyString).annotate({
      description:
        "Copies this folder into the new Gateway's home before it starts, in place of the folder the environment's start named; without it the new Gateway's home gets the start's homeFrom, if any.",
    }),
    machine: Schema.optional(LabelSchema).annotate({
      description:
        "Starts the new Gateway on the machine of the named Gateway of this environment, as Outer installed again on that computer; without it every Gateway is a machine of its own.",
    }),
    computerName: Schema.optional(
      Schema.NonEmptyString.check(Schema.isMaxLength(100)),
    ).annotate({
      description:
        "The name the new Gateway's computer takes when it is first made; without it the computer takes this host's name.",
    }),
  }),
  "env.add-gateway": Schema.Struct({
    name: LabelSchema,
    personName: Schema.NonEmptyString.check(Schema.isMaxLength(100)).annotate({
      description:
        "The name the new Gateway's first person, its admin, gives when they set it up.",
    }),
    timeoutMs: Schema.optional(DeadlineSchema),
    distribution: Schema.optional(GatewayBuildSchema),
    computerName: Schema.optional(
      Schema.NonEmptyString.check(Schema.isMaxLength(100)),
    ).annotate({
      description:
        "The name the new Gateway's computer takes when it is first made; without it the computer takes this host's name.",
    }),
  }).annotate({
    description:
      "Starts another person's own Outer beside the environment's: a new Gateway of this name, on a machine of its own in <root>/gateways/<name>, paired with none of the environment's Gateways, whose first person, its admin, sets it up as the first Gateway's does and has not finished setup. A step naming it with gateway acts as that person. It shares the environment's scripted model server and sites, and reaches the other Gateways only at the addresses it is given, as another person's computer does.",
  }),
  "env.add-person": Schema.Struct({ name: LabelSchema }),
  "env.pair-app": Schema.Struct({
    name: LabelSchema,
    code: Schema.optional(Schema.NonEmptyString),
    address: Schema.optional(
      Schema.String.check(Schema.isPattern(/^https?:\/\/[^/?#\s]+$/u)),
    ),
    via: Schema.optional(Schema.Literals(["phone", "stranger"])),
    timeoutMs: Schema.optional(DeadlineSchema),
  }),
  "env.unpair-app": Schema.Struct({ name: LabelSchema }),
  "env.gateway-stop": Schema.Struct({
    retire: Schema.optional(Schema.Literal(true)),
    quit: Schema.optional(Schema.Literal(true)).annotate({
      description:
        "true plays the person quitting Outer: the Gateway is asked to shut down the way the app's quit and outer stop ask, so it tells every place of its computer to stop and releases every joined machine before it exits; without it the Gateway is ended with SIGTERM, as a crash, a restart or an update leave it, and its places wait for it.",
    }),
  }),
  "env.remove-computer": Schema.Struct({ computerId: Schema.NonEmptyString }),
  "env.compare": Schema.Struct({
    taskId: Schema.NonEmptyString,
    target: Schema.NonEmptyString,
    exact: Schema.optional(Schema.Boolean).annotate({
      description:
        "Re-read both computers until their complete public Task Journals, entries and retained content match in both directions.",
    }),
    collectibleBodies: Schema.optional(
      Schema.Array(
        Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
      ).check(Schema.isMaxLength(100)),
    ).annotate({
      description:
        "In an exact comparison, allow these superseded Task output bodies to have been collected. Both Journals must still reference the body and their bytes must agree if both retain it.",
    }),
    timeoutMs: Schema.optional(DeadlineSchema),
  }),
  "inspect.inventory": Schema.Struct({ taskId: Schema.NonEmptyString }),
  "env.status": Schema.Struct({}),
  "env.desktop": Schema.Struct({
    call: Schema.Literals(["claims-release", "claims-back"]),
  }).annotate({
    description:
      "Makes one of the desktop app's calls to this Gateway as the desktop makes it, a loopback POST with the Gateway's bootstrap secret: claims-release is the call before the computer sleeps, claims-back the call after it wakes. Answers the HTTP status and the Gateway's JSON answer.",
  }),
  "env.logs": Schema.Struct({
    cursor: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    match: Schema.optional(Schema.NonEmptyString),
    maxCharacters: Schema.optional(
      Schema.Number.check(
        Schema.isInt(),
        Schema.isBetween({ minimum: 1, maximum: 65_536 }),
      ),
    ),
  }),
  "env.capabilities": Schema.Struct({}),
  "env.stop": Schema.Struct({ report: Schema.optional(Schema.NonEmptyString) }),
  "env.restart": Schema.Struct({
    timeoutMs: Schema.optional(DeadlineSchema),
    distribution: Schema.optional(GatewayBuildSchema),
    certificate: Schema.optional(Schema.Literal("replaced")).annotate({
      description:
        "replaced removes the Gateway's own certificate secret while it is stopped, as a computer that lost it would, so it starts with a new certificate.",
    }),
    update: Schema.optional(
      Schema.Literals(["probation", "kept", "rolled-back"]),
    ).annotate({
      description:
        "Plays a hosted computer's updater: probation copies the stopped Gateway's store aside and starts it, as that distribution when one is given, on update probation, as a hosted computer's build, with an empty update spool in <its root>/update-spool and hosted-update settings that name a release server which offers nothing; kept is refused while the Gateway has not asked to keep its update, which it does by writing commit.request into that spool and a wait of kind update waits for, and otherwise drops the copy and starts it off probation; rolled-back puts the copied store back, as the updater's rollback does, and starts the Gateway that ran before the update off probation.",
    }),
    resetStore: Schema.optional(Schema.Literal(true)).annotate({
      description:
        "true removes the stopped Gateway's product store, its gateway.sqlite with its -wal and -shm, before it starts again, as a reset or a store restored from before would leave it: the Gateway starts on an empty store that knows no person, Space, Task or place of this computer, so this computer's exec servers that come back are refused and told to end their work. The environment's persons are gone with it, so only env, process, wait of kind process or log, and model operations still work afterwards.",
    }),
  }),
  "env.restore": Schema.Struct({
    timeoutMs: Schema.optional(DeadlineSchema),
    onto: Schema.optional(Schema.NonEmptyString).annotate({
      description:
        "Restores the backup onto another computer instead, while the first Gateway keeps running: a new Gateway of this name, on a machine of its own, in <root>/gateways/<name>/restored, signed in as the first person with the first person's password.",
    }),
  }).annotate({
    description:
      "Plays a person restoring this computer from a backup onto an empty disk: waits for the first backup the Gateway takes after the call, stops the Gateway, sets everything it kept in the root aside in <root>/lost, restores that backup with the product's outer restore command into the empty folder <root>/restored, starts the Gateway there and signs each person in again with their password. Only an environment's first Gateway, started with backups, is restored in place, once. With onto, the first Gateway keeps running and the backup is restored onto a new Gateway of that name, up to the environment's five Gateways.",
  }),
  "env.copy": Schema.Struct({
    onto: LabelSchema,
    timeoutMs: Schema.optional(DeadlineSchema),
    distribution: Schema.optional(GatewayBuildSchema),
  }).annotate({
    description:
      "Plays Outer's data folder copied to another computer while it keeps running, as a copied Mac, a cloned VM or a VM snapshot started beside its original: stops the Gateway, copies everything it keeps in its root (its store with -wal and -shm, its data, store and workspaces) to <root>/gateways/<onto>, starts it again, then starts the copy as a new Gateway of that name on a machine of its own, with the same identity, keys and secrets, signed in with the source's first person's session. The copy runs this checkout, or the build distribution names.",
  }),
  "env.latency": Schema.Struct({
    correlationId: Schema.NonEmptyString,
    requestId: Schema.NonEmptyString,
    taskId: Schema.NonEmptyString,
    previousProcessId: Schema.optional(Schema.NonEmptyString),
    ...LatencySeriesFields,
  }),
  "env.timing": TimingSchema,
  "env.spans": SpanQuerySchema,
  "env.record": Schema.Struct({
    path: Schema.NullOr(Schema.NonEmptyString),
    maxBytes: Schema.optional(
      Schema.Int.check(
        Schema.isBetween({ minimum: 4096, maximum: MAX_RECORD_BYTES }),
      ),
    ),
  }),
  "env.report": Schema.Struct({ path: Schema.optional(Schema.NonEmptyString) }),
  "env.events": Schema.Struct({
    after: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  "env.invariants": Schema.Struct({
    checks: Schema.optional(
      Schema.Array(InvariantNameSchema).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(16),
      ),
    ),
    failOnViolation: Schema.optional(Schema.Boolean),
    knownBugs: Schema.optional(
      Schema.Array(KnownBugSchema).check(Schema.isMaxLength(64)),
    ),
    masks: Schema.optional(MaskModeSchema),
  }).annotate({
    description:
      "Checks environment-wide invariants at the current point (default: no-leaked-secrets and no-open-streams). Reports named checks, violations, and optional knownBug mask verdicts; when failOnViolation is true, fails with verification_failed naming the first unmasked invariant:<name> violation.",
  }),
  "env.clock": Schema.Struct({
    advanceMs: Schema.optional(
      Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: 2_592_000_000 }),
      ),
    ),
    advanceSeconds: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_592_000 })),
    ),
    allGateways: Schema.optional(Schema.Boolean),
    model: Schema.optional(Schema.Boolean),
  }).annotate({
    description:
      "Reads or monotonically advances the controllable Effect Clock offset on the selected Gateway (or every running Gateway when allGateways is true) and wakes sleeping Effect timers whose virtual deadline has passed. In a single-Gateway environment or when allGateways is true, also advances the scripted model server's clock unless model is false.",
  }),
  "model.script": Schema.Struct({
    actions: Schema.Array(ScriptActionSchema).check(Schema.isMaxLength(128)),
  }),
  "model.rules": Schema.Struct({ rules: ScriptRulesSchema }),
  "model.hold": Schema.Struct({
    enabled: Schema.Boolean,
    silent: Schema.optional(Schema.Boolean),
    modelLists: Schema.optional(Schema.Boolean),
  }),
  "model.sign-in": Schema.Struct({
    hold: Schema.optional(Schema.Boolean),
    honour: Schema.optional(
      Schema.Struct({
        refreshToken: Schema.NonEmptyString,
        account: Schema.NonEmptyString,
      }),
    ),
    refuseAccess: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 16 })),
    ),
    signInAs: Schema.optional(
      Schema.String.check(Schema.isPattern(/^account-[0-9]{1,6}$/u)),
    ),
  }),
  "model.cache": CacheControlSchema,
  "model.pending": ModelRequestSelectionSchema,
  "model.requests": ModelRequestSelectionSchema,
  "model.respond": Schema.Union([
    Schema.Struct({
      requestId: Schema.NonEmptyString,
      actions: Schema.Array(ScriptActionSchema).check(Schema.isMaxLength(128)),
    }),
    Schema.Struct({
      ...NextTaskRequestFields,
      actions: Schema.Array(ScriptActionSchema).check(Schema.isMaxLength(128)),
    }),
  ]),
  "model.reply": Schema.Struct({
    ...NextTaskRequestFields,
    text: Schema.NonEmptyString,
  }),
  "model.streams": Schema.Struct({}).annotate({
    description:
      "Lists every stepped SSE or socket model stream currently open on the scripted model server.",
  }),
  "model.stream": Schema.Union([
    Schema.Struct({
      action: Schema.Literal("open"),
      requestId: Schema.NonEmptyString,
      actions: Schema.optional(
        Schema.Array(ScriptActionSchema).check(Schema.isMaxLength(128)),
      ),
      emit: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1024 })),
      ),
    }),
    Schema.Struct({
      action: Schema.Literal("open"),
      ...NextTaskRequestFields,
      actions: Schema.optional(
        Schema.Array(ScriptActionSchema).check(Schema.isMaxLength(128)),
      ),
      emit: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1024 })),
      ),
    }),
    Schema.Struct({
      action: Schema.Literal("next"),
      requestId: Schema.NonEmptyString,
      count: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1024 })),
      ),
    }),
    Schema.Struct({
      action: Schema.Literal("finish"),
      requestId: Schema.NonEmptyString,
    }),
    Schema.Struct({
      action: Schema.Literal("cut"),
      requestId: Schema.NonEmptyString,
      error: Schema.optional(Schema.Boolean),
    }),
  ]).annotate({
    description:
      "Steps a held streaming model reply frame-by-frame: open releases the request into a paused stream after emitting emit frames (default 1), next pushes count more frames (default 1), finish sends all remaining frames and closes cleanly, and cut aborts the stream mid-flight (or emits a provider in-stream error when error is true).",
  }),
  "model.release": Schema.Struct({ requestId: Schema.NonEmptyString }),
  "model.chaos": Schema.Struct({
    chaos: Schema.optional(Schema.NullOr(ModelChaosConfigSchema)),
  }).annotate({
    description:
      "Configures or reads deterministic seeded fault injection, mid-stream aborts, jitter, and concurrent request reordering on the loopback proxy in front of the scripted model server. Omit chaos to read current stats without changing settings; pass null or enabled: false to disable.",
  }),
  "process.list": Schema.Struct({
    taskId: Schema.optional(Schema.NonEmptyString),
    parentPid: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
    descendantsOf: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
    except: Schema.optional(
      Schema.Array(Schema.Int.check(Schema.isGreaterThan(0))).check(
        Schema.isMaxLength(1000),
      ),
    ),
  }),
  "env.link": Schema.Struct({
    state: Schema.optional(
      Schema.Literals(["cut", "restored", "refused", "unauthorized", "hung"]),
    ).annotate({
      description:
        "cut drops every connection on the chosen relays and resets each new one as it opens; refused stops the relays listening, so a connection is refused at once, as a computer that is off or a name that does not resolve fails; unauthorized answers every request on a plain http relay 401 at once without reaching its Gateway, as a computer that does not recognise the caller does; hung drops the chosen relays' open connections and accepts each new one without ever answering it or reaching its Gateway, as an address that hangs does, until its caller gives up; restored carries them again.",
    }),
    delayMs: Schema.optional(
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(0),
        Schema.isLessThanOrEqualTo(LINK_DELAY_MAX_MS),
      ),
    ),
    bytesPerSecond: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    ).annotate({
      description:
        "Carries each direction of the chosen relays at most this many bytes a second, all their connections together, as a slow network does; 0 carries them as fast as they come. Setting it drops the relays' open connections.",
    }),
    freezeAfterBytes: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    ).annotate({
      description:
        "A connection on the chosen relays that has carried this many bytes towards its Gateway carries nothing more either way and stays open, as a transfer that freezes partway does, while every other connection is carried; 0 freezes none. Connections frozen before stay frozen.",
    }),
    option: Schema.optional(Schema.NonEmptyString),
    encrypted: Schema.optional(Schema.Boolean),
    address: Schema.optional(
      Schema.String.check(Schema.isPattern(/^https?:\/\/[^/?#\s]+\/?$/u)),
    ),
    from: Schema.optional(Schema.NonEmptyString).annotate({
      description:
        "Another Gateway of the environment: with state cut or restored, only the pairing between the step's Gateway and this one is cut or restored, both ways, on the plain http relays, which refuse a connection whose computer proof names that pairing; every other pairing keeps its link.",
    }),
    oneWay: Schema.optional(Schema.Literal(true)).annotate({
      description:
        "With from: cuts or restores only the step Gateway's own relays for that pairing, so a connection from the from Gateway to the step's Gateway is refused while the step's Gateway still reaches the from Gateway, as a link that carries one direction does.",
    }),
    chaos: Schema.optional(Schema.NullOr(LinkChaosConfigSchema)).annotate({
      description:
        "Deterministic seeded fault, jitter, freeze, and PCT/random connection reordering rules applied on the chosen peer relays. Pass null or enabled: false to disable.",
    }),
  }),
  "env.freeze": Schema.Struct({
    state: Schema.Literals(["frozen", "thawed"]),
    descendants: Schema.optional(Schema.Boolean).annotate({
      description:
        "With state frozen and false, stop only the Gateway's own process and leave its descendants running, as a Gateway that hangs while its sandboxes and their runners go on.",
    }),
    processId: Schema.optional(Schema.NonEmptyString).annotate({
      description:
        "With state frozen, stop only this owned descendant of the Gateway, named by its process.list processId, and leave the Gateway running, as a plugin's app or a runner that hangs while the Gateway goes on; thawed continues it.",
    }),
  }),
  "process.interrupt": Schema.Union([
    Schema.Struct({
      processId: Schema.NonEmptyString,
      signal: Schema.Literals(["SIGTERM", "SIGINT", "SIGKILL"]),
    }),
    Schema.Struct({
      parentPid: Schema.Int.check(Schema.isGreaterThan(0)).annotate({
        description:
          "Signal every owned live child of this process instead of one process, as a person ends all the processes another one started; the answer lists each child signalled, and a process wait on its processId sees it gone.",
      }),
      signal: Schema.Literals(["SIGTERM", "SIGINT", "SIGKILL"]),
    }),
  ]),
  "api.invoke": ApiInvocationSchema,
  "api.get": Schema.Struct({
    path: Schema.NonEmptyString.check(
      Schema.isPattern(/^\/gateway\/v1\//u),
      Schema.isMaxLength(2048),
    ),
    address: Schema.optional(
      Schema.String.check(Schema.isPattern(/^https?:\/\/[^/?#\s]+\/?$/u)),
    ),
    pin: Schema.optional(
      Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    ),
    select: Schema.optional(PointerSchema),
    timeoutMs: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 })),
    ),
  }),
  "env.request": Schema.Struct({
    method: Schema.Literals(["GET", "POST"]),
    path: Schema.NonEmptyString.check(
      Schema.isPattern(/^\/(?!\/)[^#\s\\]*$/u),
      Schema.isMaxLength(2048),
    ),
    address: Schema.optional(
      Schema.String.check(Schema.isPattern(/^https?:\/\/[^/?#\s]+\/?$/u)),
    ),
    pin: Schema.optional(
      Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    ),
    via: Schema.optional(Schema.Literals(["phone", "stranger"])),
    localSecret: Schema.optional(Schema.Literal(true)),
    origin: Schema.optional(Schema.Literal(true)),
    contractRevision: Schema.optional(ContractRevisionSchema),
    body: Schema.optional(Schema.Json),
    select: Schema.optional(PointerSchema),
    timeoutMs: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 })),
    ),
  }).annotate({
    description:
      "Sends one HTTP request as a client on another device would, carrying no sign-in: to the step's Gateway's own port, or to one of its addresses named with address. An https address is checked against pin, the sha256 of the certificate it must serve, or reached from a scripted tailnet device named with via (phone, the person's own, or stranger, another person's). localSecret adds this root's local bootstrap secret, origin adds the Origin a browser at that address sends, and contractRevision states an app's contract revision. Gives back the status and the body, parsed when it is JSON.",
  }),
  "env.browse": Schema.Struct({
    url: Schema.String.check(
      Schema.isPattern(/^https?:\/\/[^/?#\s]+(?:[/?#]\S*)?$/u),
      Schema.isMaxLength(4096),
    ),
    timeoutMs: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 })),
    ),
  }).annotate({
    description:
      "Plays the person's browser opening a page during a sign-in: GETs url on the step's Gateway or one of the environment's stand-in sites, follows redirects, and submits a page's first form when the page submits it itself on load, as Outer's sign-in form page does. It reaches only the Gateway's own origin and the environment's sites. Gives back each hop's method, url and status, and the final page's status, url and title.",
  }),
  "api.describe": Schema.Struct({ operationId: Schema.NonEmptyString }),
  "api.schema": Schema.Struct({ name: Schema.NonEmptyString }),
  inspect: InspectionInputSchema,
  "inspect.attach": Schema.Struct({
    taskId: Schema.NonEmptyString,
    attemptId: Schema.optional(Schema.NonEmptyString),
  }),
  "inspect.detach": Schema.Struct({ subscriptionId: Schema.NonEmptyString }),
  "inspect.status": Schema.Struct({}),
  "socket.open": Schema.Struct({ spaceSlug: Schema.NonEmptyString }),
  "socket.close": Schema.Struct({ connectionId: Schema.NonEmptyString }),
  "socket.status": Schema.Struct({}),
  "socket.command": Schema.Struct({
    connectionId: Schema.NonEmptyString,
    method: RuntimeRpcClientMethodSchema,
    params: Schema.Json,
  }),
  "socket.upload": Schema.Struct({
    connectionId: Schema.NonEmptyString,
    spaceSlug: Schema.NonEmptyString,
    fileName: Schema.NonEmptyString,
    mediaType: Schema.NonEmptyString,
    text: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_FRAME_BYTES / 2)),
  }),
  "env.tailnet": TailnetControlSchema,
  "env.site-requests": Schema.Struct({
    hostname: Schema.optional(Schema.NonEmptyString),
  }),
  "env.site-refs": Schema.Struct({
    repository: Schema.Literal(GITHUB_STANDIN_REPOSITORY),
  }),
  "env.linq": LinqControlSchema,
  "env.slack": SlackControlSchema,
  "env.discord": DiscordControlSchema,
  "env.telegram": TelegramControlSchema,
  "env.google": GoogleControlSchema,
  "env.mcp-events": McpEventsControlSchema,
  "env.rex": RexControlSchema,
  "env.outer": OuterControlSchema,
  "env.place-runner": PlaceRunnerControlSchema,
  wait: WaitSchema,
  "verify.effect": EffectCheckSchema,
  "scenario.checkpoint": Schema.Struct({
    scenarioId: Schema.NonEmptyString,
    kind: Schema.Literals([
      "scenario_started",
      "checkpoint_reached",
      "checkpoint_failed",
      "scenario_completed",
    ]),
    name: Schema.NonEmptyString,
    details: Schema.optional(Schema.Json),
  }),
} as const

export const ObservationSchema = Schema.Struct({
  ordinal: Schema.Int,
  at: Schema.String,
  kind: Schema.String,
  value: Schema.Json,
})
export type Observation = typeof ObservationSchema.Type
export const ReportSchema = Schema.Struct({
  schemaVersion: Schema.Literal(INVESTIGATION_REPORT_SCHEMA_VERSION),
  environmentId: Schema.String,
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
  coverage: Schema.Struct({
    complete: Schema.Literal(false),
    scope: Schema.Literal("selected_interface_observations"),
    dropped: Schema.Int,
    recording: Schema.Literals([
      "off",
      "active",
      "closed",
      "size_limit",
      "failed",
    ]),
  }),
  observations: Schema.Array(ObservationSchema),
})
