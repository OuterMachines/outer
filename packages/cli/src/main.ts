import { Cause, Effect, Option, Ref, Stdio } from "effect"
import { Argument, CliError, Command, Flag } from "effect/cli"
import { FetchHttpClient } from "effect/http"
export { OUTER_CLI_COMMANDS } from "#cli/commands"
import { latency } from "#cli/commands/latency"
import { login, logout } from "#cli/commands/login"
import {
  PolicyDevOverride,
  policyCheck,
  policyShow,
  policyTemplates,
} from "#cli/commands/policy"
import { update } from "#cli/commands/update"
import { runPluginCommand } from "#cli/commands/plugin"
import { OUTER_CLI_COMMANDS } from "#cli/commands"
import {
  placeList,
  placeRelease,
  placeTokenCreate,
  placeTokenList,
  placeTokenRevoke,
} from "#cli/commands/place"
import {
  pair,
  send,
  spaces,
  taskFollow,
  taskShow,
  taskStop,
  tasks,
  whoami,
} from "#cli/commands/work"
import {
  asCliError,
  CliExitCode,
  cliError,
  EXIT_CODES,
  setExitCode,
  writeErr,
  writeJson,
} from "#cli/output"
import * as BunServices from "@outer/utils/bun-services"

const environment = process.env

const profile = Flag.String("profile").pipe(
  Flag.withDescription("Use a named login instead of the default one."),
  Flag.optional,
)
const json = Flag.Boolean("json").pipe(
  Flag.withDescription("Print JSON instead of text."),
  Flag.withDefault(false),
)
const report = Flag.String("report").pipe(
  Flag.withDescription("Append one JSON line per Gateway call to this file."),
  Flag.optional,
)
const space = Flag.String("space").pipe(
  Flag.withDescription("A Space's slug or id. Defaults to your Main."),
  Flag.optional,
)
const detach = Flag.Boolean("detach").pipe(
  Flag.withDescription("Print the Task id and return without following it."),
  Flag.withDefault(false),
)
const message = Argument.String("message").pipe(
  Argument.withDescription(
    "The message. With no message, or with - among its words, text piped in on stdin is read and added after it.",
  ),
  Argument.variadic(),
)
const files = Flag.File("file", { mustExist: true }).pipe(
  Flag.withDescription(
    "Attach this file to the message. Repeat it to attach more.",
  ),
  Flag.atLeast(0),
)
const taskId = Argument.String("task").pipe(
  Argument.withDescription("The Task's id."),
)

type Shared = {
  readonly profile: Option.Option<string>
  readonly json: boolean
  readonly report: Option.Option<string>
}

function common(flags: Shared) {
  return {
    session: {
      profile: Option.getOrUndefined(flags.profile),
      gateway: undefined,
      report: Option.getOrUndefined(flags.report),
    },
    json: flags.json,
    environment,
  }
}

function handled<A, E extends Error, R>(
  jsonOutput: boolean,
  effect: Effect.Effect<A, E, R>,
) {
  return effect.pipe(
    Effect.asVoid,
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        const failure = Option.getOrUndefined(Cause.findErrorOption(cause))
        const interrupted = cause.reasons.some(
          (reason) => reason._tag === "Interrupt",
        )
        if (interrupted && failure === undefined) {
          yield* setExitCode(130)
          return
        }
        const error =
          failure === undefined
            ? cliError("failed", "The command failed unexpectedly.")
            : asCliError(failure)
        yield* setExitCode(EXIT_CODES[error.code])
        yield* jsonOutput
          ? writeJson({ error: { code: error.code, message: error.message } })
          : writeErr(error.message)
      }),
    ),
  )
}

const loginCommand = Command.make(
  "login",
  {
    profile,
    json,
    report,
    gateway: Flag.String("gateway").pipe(
      Flag.withDescription(
        "The Gateway's address: an https address, or one on this computer when there are several.",
      ),
      Flag.optional,
    ),
    user: Flag.String("user").pipe(
      Flag.withDescription("Your username. Asked for when left out."),
      Flag.optional,
    ),
  },
  (flags) =>
    handled(
      flags.json,
      login({
        profile: Option.getOrUndefined(flags.profile),
        gateway: Option.getOrUndefined(flags.gateway),
        user: Option.getOrUndefined(flags.user),
        json: flags.json,
        report: Option.getOrUndefined(flags.report),
        environment,
      }),
    ),
).pipe(
  Command.withDescription(
    "Sign in to the Outer Gateway on this computer with your password. The password is read from stdin when stdin is not a terminal.",
  ),
)

const logoutCommand = Command.make(
  "logout",
  { profile, json, report },
  (flags) =>
    handled(
      flags.json,
      logout({
        profile: Option.getOrUndefined(flags.profile),
        json: flags.json,
        report: Option.getOrUndefined(flags.report),
        environment,
      }),
    ),
).pipe(Command.withDescription("Sign out and forget the saved login."))

const whoamiCommand = Command.make(
  "whoami",
  { profile, json, report },
  (flags) => handled(flags.json, whoami(common(flags))),
).pipe(Command.withDescription("Who you are signed in as, and where."))

const runCommand = Command.make(
  "run",
  { profile, json, report, space, detach, files, message },
  (flags) =>
    handled(
      flags.json,
      send({
        ...common(flags),
        words: flags.message,
        to: Option.match(flags.space, {
          onNone: () => ({ kind: "main" as const }),
          onSome: (slug) => ({ kind: "space" as const, slug }),
        }),
        detach: flags.detach,
        files: flags.files,
      }),
    ),
).pipe(
  Command.withDescription(
    "Send a message the way the app does, then follow the Task it starts or steers until it is done.",
  ),
)

const latencyCommand = Command.make(
  "latency",
  {
    profile,
    json,
    report,
    days: Flag.Int("days").pipe(
      Flag.withDescription("How many days back to read, 1 to 30."),
      Flag.withDefault(7),
    ),
  },
  (flags) =>
    handled(flags.json, latency({ ...common(flags), days: flags.days })),
).pipe(
  Command.withDescription(
    "How long the Attempts this computer ran on your model connection took from their start to their first model call, by harness and by the path each start took: count, median, 90th percentile and worst. Time a message waited behind a running Attempt is not counted.",
  ),
)

const tasksCommand = Command.make(
  "tasks",
  {
    profile,
    json,
    report,
    space,
    status: Flag.String("status").pipe(
      Flag.withDescription("Only Tasks with this status."),
      Flag.optional,
    ),
    limit: Flag.Int("limit").pipe(
      Flag.withDescription("How many to show."),
      Flag.withDefault(20),
    ),
  },
  (flags) =>
    handled(
      flags.json,
      tasks({
        ...common(flags),
        space: Option.getOrUndefined(flags.space),
        status: Option.getOrUndefined(flags.status),
        limit: flags.limit,
      }),
    ),
).pipe(Command.withDescription("Your Tasks, newest first."))

const taskShowCommand = Command.make(
  "show",
  {
    profile,
    json,
    report,
    taskId,
    last: Flag.Int("last").pipe(
      Flag.withDescription("How many recent messages to show."),
      Flag.withDefault(10),
    ),
  },
  (flags) =>
    handled(
      flags.json,
      taskShow({ ...common(flags), taskId: flags.taskId, last: flags.last }),
    ),
).pipe(Command.withDescription("A Task's status, result and latest messages."))

const taskSendCommand = Command.make(
  "send",
  { profile, json, report, taskId, detach, files, message },
  (flags) =>
    handled(
      flags.json,
      send({
        ...common(flags),
        words: flags.message,
        to: { kind: "task", taskId: flags.taskId },
        detach: flags.detach,
        files: flags.files,
      }),
    ),
).pipe(Command.withDescription("Send a Task another message and follow it."))

const taskFollowCommand = Command.make(
  "follow",
  {
    profile,
    json,
    report,
    taskId,
    since: Flag.String("since").pipe(
      Flag.withDescription(
        "Show only what happened from this time on, such as the at that run --detach --json printed.",
      ),
      Flag.optional,
    ),
  },
  (flags) =>
    handled(
      flags.json,
      taskFollow({
        ...common(flags),
        taskId: flags.taskId,
        since: Option.getOrUndefined(flags.since),
      }),
    ),
).pipe(
  Command.withDescription(
    "Follow a Task until it is done. Ctrl-C stops following, not the Task.",
  ),
)

const taskStopCommand = Command.make(
  "stop",
  {
    profile,
    json,
    report,
    taskId,
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why, recorded with the stop."),
      Flag.optional,
    ),
  },
  (flags) =>
    handled(
      flags.json,
      taskStop({
        ...common(flags),
        taskId: flags.taskId,
        reason: Option.getOrUndefined(flags.reason),
      }),
    ),
).pipe(Command.withDescription("Stop a Task."))

const taskCommand = Command.make("task").pipe(
  Command.withDescription("Read, message, follow or stop one Task."),
  Command.withSubcommands([
    taskShowCommand,
    taskSendCommand,
    taskFollowCommand,
    taskStopCommand,
  ]),
)

const spacesCommand = Command.make(
  "spaces",
  { profile, json, report },
  (flags) => handled(flags.json, spaces(common(flags))),
).pipe(Command.withDescription("The Spaces you can use; * marks your Main."))

const spaceFlag = Flag.String("space").pipe(
  Flag.withDescription(
    "The Space, by its slug; your Main Space when left out.",
  ),
  Flag.optional,
)

function spaceCommon(
  flags: Shared & { readonly space: Option.Option<string> },
) {
  return { ...common(flags), space: Option.getOrUndefined(flags.space) }
}

const placesCommand = Command.make(
  "places",
  { profile, json, report, space: spaceFlag },
  (flags) => handled(flags.json, placeList(spaceCommon(flags))),
).pipe(
  Command.withDescription(
    "The Space's places, each by the name its Tasks and their tools call it, with the computer it is on; * marks its default. Joined machines show their labels.",
  ),
)

const placeTokenCreateCommand = Command.make(
  "create",
  {
    profile,
    json,
    report,
    space: spaceFlag,
    expires: Flag.Int("expires-days").pipe(
      Flag.withDescription(
        "Days the token lasts: 7 when left out, at most 90.",
      ),
      Flag.optional,
    ),
    uses: Flag.Int("uses").pipe(
      Flag.withDescription(
        "How many machines may join with it; any number when left out, 1 for a single use.",
      ),
      Flag.optional,
    ),
    address: Flag.String("address").pipe(
      Flag.withDescription(
        "The address of this computer a joining machine dials; this computer's tailnet address when left out. outer place token ls lists them.",
      ),
      Flag.optional,
    ),
    port: Flag.Int("port").pipe(
      Flag.withDescription(
        "The port machines join at on that address, kept for every later token; 6837 when the first token for the address leaves it out, or a free port if 6837 is taken.",
      ),
      Flag.optional,
    ),
  },
  (flags) =>
    handled(
      flags.json,
      placeTokenCreate({
        ...spaceCommon(flags),
        expiresInDays: Option.getOrUndefined(flags.expires),
        uses: Option.getOrUndefined(flags.uses),
        address: Option.getOrUndefined(flags.address),
        port: Option.getOrUndefined(flags.port),
      }),
    ),
).pipe(
  Command.withDescription(
    "Make a token a machine joins the Space with. Its secret is shown once.",
  ),
)

const placeTokenListCommand = Command.make(
  "ls",
  { profile, json, report, space: spaceFlag },
  (flags) => handled(flags.json, placeTokenList(spaceCommon(flags))),
).pipe(Command.withDescription("The Space's join tokens, never their secrets."))

const placeTokenRevokeCommand = Command.make(
  "revoke",
  {
    profile,
    json,
    report,
    space: spaceFlag,
    tokenId: Argument.String("token").pipe(
      Argument.withDescription(
        "The token's id, as outer place token ls shows it.",
      ),
    ),
  },
  (flags) =>
    handled(
      flags.json,
      placeTokenRevoke({ ...spaceCommon(flags), tokenId: flags.tokenId }),
    ),
).pipe(
  Command.withDescription(
    "Revoke a token: no machine joins with it again, and those that joined with it leave.",
  ),
)

const placeTokenCommand = Command.make("token").pipe(
  Command.withDescription("Join tokens for machines Outer did not start."),
  Command.withSubcommands([
    placeTokenCreateCommand,
    placeTokenListCommand,
    placeTokenRevokeCommand,
  ]),
)

const placeReleaseCommand = Command.make(
  "release",
  {
    profile,
    json,
    report,
    space: spaceFlag,
    placeId: Argument.String("place").pipe(
      Argument.withDescription(
        "The joined place's id, as outer places shows it.",
      ),
    ),
    reason: Flag.String("reason").pipe(
      Flag.withDescription("Why, as the machine is told."),
      Flag.optional,
    ),
  },
  (flags) =>
    handled(
      flags.json,
      placeRelease({
        ...spaceCommon(flags),
        placeId: flags.placeId,
        reason: Option.getOrUndefined(flags.reason),
      }),
    ),
).pipe(
  Command.withDescription(
    "Release a joined machine: its work there ends and a join waiting with --until-released returns.",
  ),
)

const placeCommand = Command.make("place").pipe(
  Command.withDescription("Machines that join a Space as places."),
  Command.withSubcommands([placeTokenCommand, placeReleaseCommand]),
)

const pairCommand = Command.make(
  "pair",
  {
    profile,
    json,
    report,
    computer: Flag.Boolean("computer").pipe(
      Flag.withDescription("Make a code for another computer, not a device."),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    handled(flags.json, pair({ ...common(flags), computer: flags.computer })),
).pipe(
  Command.withDescription(
    "Make a one-time Connect a device code, as the app's dialog does.",
  ),
)

const updateCommand = Command.make(
  "update",
  {
    profile,
    json,
    report,
    computer: Argument.String("computer").pipe(
      Argument.withDescription(
        "The computer to update, by its name or .outer name, or this. Defaults to this computer.",
      ),
      Argument.optional,
    ),
  },
  (flags) =>
    handled(
      flags.json,
      update({
        ...common(flags),
        computer: Option.getOrUndefined(flags.computer),
      }),
    ),
).pipe(
  Command.withDescription(
    "Ask a computer to install its newest Outer, as the Update button on the Computers page does. With no name, outer update updates this computer even when no one is signed in here; naming another computer needs you signed in.",
  ),
)

const policyCheckCommand = Command.make(
  "check",
  {
    json,
    file: Argument.String("file").pipe(
      Argument.withDescription("The policy file to check."),
    ),
    organization: Flag.Boolean("organization").pipe(
      Flag.withDescription(
        "Check it as an organization policy rather than a machine policy.",
      ),
      Flag.withDefault(false),
    ),
  },
  (flags) => handled(flags.json, policyCheck(flags)),
).pipe(
  Command.withDescription(
    "Check a policy file: bad JSON, a key this Outer does not know or a wrong type is reported.",
  ),
)

const policyShowCommand = Command.make(
  "show",
  { profile, json, report },
  (flags) => handled(flags.json, policyShow(common(flags))),
).pipe(
  Command.withDescription(
    "Show the machine policy installed here and whether the running Gateway loaded it.",
  ),
)

const policyTemplatesCommand = Command.make(
  "templates",
  {
    json,
    directory: Argument.String("directory").pipe(
      Argument.withDescription("The folder to write the templates into."),
    ),
    policy: Flag.String("policy").pipe(
      Flag.withDescription(
        "The policy file to put in the macOS profile and Linux package. Without it, a small sample.",
      ),
      Flag.optional,
    ),
  },
  (flags) =>
    handled(
      flags.json,
      policyTemplates({
        json: flags.json,
        directory: flags.directory,
        policy: Option.getOrUndefined(flags.policy),
      }),
    ),
).pipe(
  Command.withDescription(
    "Write a macOS device profile, a Windows Group Policy template and a Linux package folder.",
  ),
)

const policyCommand = Command.make("policy").pipe(
  Command.withDescription("Check and read managed policy."),
  Command.withSubcommands([
    policyCheckCommand,
    policyShowCommand,
    policyTemplatesCommand,
  ]),
)

const outer = Command.make("outer").pipe(
  Command.withDescription(
    [
      "Outer from the terminal. On its own, outer starts Outer if it is not running and opens it in your browser.",
      "",
      "Running Outer: outer serve (in this terminal; --detach for the background), outer kill, outer status, outer logs, outer install.",
      "Lower level: outer api list | describe | invoke, outer inspect --task <id>, outer wait.",
    ].join("\n"),
  ),
  Command.withSubcommands([
    loginCommand,
    logoutCommand,
    whoamiCommand,
    policyCommand,
    runCommand,
    tasksCommand,
    taskCommand,
    spacesCommand,
    placesCommand,
    placeCommand,
    latencyCommand,
    pairCommand,
    updateCommand,
  ]),
)

export function runOuterCli(
  argv: ReadonlyArray<string>,
  options: {
    readonly version: string
    readonly stdio?: Stdio.Stdio
    readonly policyDevOverride?: string | undefined
  },
) {
  const args = argv[0] === "help" ? ["--help", ...argv.slice(1)] : argv
  const known: ReadonlyArray<string> = OUTER_CLI_COMMANDS
  const plugin =
    args[0] !== undefined &&
    !args[0].startsWith("-") &&
    !known.includes(args[0])
  return Effect.gen(function* () {
    if (plugin) {
      const exitCode = yield* Ref.make(0)
      yield* handled(
        false,
        runPluginCommand(args, environment).pipe(
          Effect.flatMap((code) => Ref.set(exitCode, code)),
        ),
      ).pipe(Effect.provideService(CliExitCode, exitCode))
      return yield* Ref.get(exitCode)
    }
    const exit = yield* Ref.make(0)
    yield* Command.runWith(outer, { version: options.version })(args).pipe(
      Effect.catchIf(CliError.isCliError, (error) =>
        error._tag === "ShowHelp" && error.errors.length === 0
          ? Effect.void
          : Ref.set(exit, EXIT_CODES.invalid_arguments),
      ),
      Effect.provideService(CliExitCode, exit),
    )
    return yield* Ref.get(exit)
  }).pipe(
    (effect) =>
      options.stdio === undefined
        ? effect
        : Effect.provideService(effect, Stdio.Stdio, options.stdio),
    Effect.provide(FetchHttpClient.layer),
    Effect.provide(BunServices.layer),
    Effect.provideService(PolicyDevOverride, options.policyDevOverride),
  )
}
