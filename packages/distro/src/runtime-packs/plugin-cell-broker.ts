import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import {
  type HostProcessEnvironment,
  makeHostProcessEnvironment,
} from "@outer/process-environment/host"
import {
  admitRuntimePackChildEnvironment,
  type RuntimePackChildEnvironmentDeclaration,
  RuntimePackChildPlaceholderSlotsSchema,
} from "@outer/process-environment/runtime-pack-child"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Cause,
  Clock,
  Data,
  Deferred,
  Effect,
  Exit,
  Option,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { layer as posixPathLayer } from "effect/Path"
import {
  RuntimeExecutable,
  type RuntimeExecutableApi,
} from "@outer/services/runtime-executable"
import {
  type RuntimePackAttemptGrantSupply,
  RuntimePackChildEnvironmentDeclarationListSchema,
  RuntimePackCredentialBindingRefListSchema,
  type RuntimePackChildEnvironmentDeclarationEntry,
} from "@outer/gate/contracts/runtime-packs"
import { refuseRealHarnessHome } from "@outer/services/execution-host"
import {
  type HostExecProcess,
  type HostExecServer,
  HostExecServers,
  hostSandboxPrefix,
  sandboxBridgeJoinOf,
} from "@outer/services/host-process"
import {
  decodeRunnerHostRuntimePackOperationResult,
  RuntimePackBrokerOperationSchema,
  type RunnerHostRuntimePackCallResult,
} from "@outer/services/sandbox"
import type {
  RuntimePackOperationLease,
  RuntimePackOperationMember,
  RuntimePackOperationLaunch,
} from "#outer/runtime-packs/operation-authority"
import { RuntimePackCredentialCustody } from "#outer/runtime-packs/credential-custody"
import * as Crypto from "@outer/utils/crypto"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const GrantRefSchema = Schema.String.check(
  Schema.isPattern(/^rpk_[A-Za-z0-9_-]{24,160}$/u),
)
const ArgumentSchema = Schema.String.check(Schema.isMaxLength(65_536))
const EnvironmentNameSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u),
)
const EnvironmentValueSchema = Schema.String.check(Schema.isMaxLength(262_144))
const GeneratedSecretNamesSchema = Schema.Array(EnvironmentNameSchema).check(
  Schema.isMaxLength(8),
  Schema.makeFilter((names) =>
    new Set(names).size === names.length
      ? undefined
      : "Runtime-pack generated secret names must be unique.",
  ),
)
const SandboxPathsSchema = Schema.Array(
  Schema.String.check(
    Schema.isMaxLength(4096),
    Schema.makeFilter((entry) =>
      entry.startsWith("/") && !entry.includes("\0")
        ? undefined
        : "A sandboxed runtime-pack child's paths must be absolute.",
    ),
  ),
).check(Schema.isMaxLength(16))
const RuntimePackChildSandboxSchema = Schema.Struct({
  localHttpPorts: Schema.Array(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  ).check(Schema.isMaxLength(8)),
  readPaths: Schema.optional(SandboxPathsSchema),
  writePaths: Schema.optional(SandboxPathsSchema),
})
const RuntimePackCommandSchema = Schema.Struct({
  grantRef: GrantRefSchema,
  args: Schema.Array(ArgumentSchema).check(Schema.isMaxLength(1_024)),
  workingDirectory: Schema.optional(NonEmptyStringSchema),
  environment: Schema.Record(EnvironmentNameSchema, EnvironmentValueSchema),
  credentialBindings: Schema.optional(
    RuntimePackCredentialBindingRefListSchema,
  ),
  generatedSecretNames: Schema.optional(GeneratedSecretNamesSchema),
  placeholderSlots: Schema.optional(RuntimePackChildPlaceholderSlotsSchema),
  sandbox: Schema.optional(RuntimePackChildSandboxSchema),
  stdinBase64: Schema.optional(
    Schema.String.check(Schema.isMaxLength(5_592_408)),
  ),
  timeoutMs: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(300_000),
    ),
  ),
})
const SessionWriteSchema = Schema.Struct({
  sessionId: NonEmptyStringSchema,
  payloadBase64: Schema.String.check(Schema.isMaxLength(5_592_408)),
  end: Schema.optional(Schema.Boolean),
})
const maximumSessionPollWaitMs = 20_000
const SessionPollSchema = Schema.Struct({
  sessionId: NonEmptyStringSchema,
  afterSequence: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(-1),
  ),
  waitMs: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: maximumSessionPollWaitMs }),
    ),
  ),
})
const SessionSignalSchema = Schema.Struct({
  sessionId: NonEmptyStringSchema,
  signal: Schema.Literals(["SIGTERM", "SIGKILL"]),
})
const SessionCloseSchema = Schema.Struct({ sessionId: NonEmptyStringSchema })
const LocateSchema = Schema.Struct({ grantRef: GrantRefSchema })

const maximumUnacknowledgedOutputBytes = 4 * 1024 * 1024
const maximumPolledOutputBase64Bytes = 2 * 1024 * 1024
const maximumSessions = 32

export type RuntimePackPluginCellGrant = {
  readonly packId: string
  readonly version: string
  readonly contentAddress: `sha256:${string}`
  readonly entrypoint: string
  readonly grantRef: string
  readonly resolutionSetFingerprint: `sha256:${string}`
  readonly supply?: RuntimePackAttemptGrantSupply
}

type RuntimePackChildConfinement = {
  readonly command: string
  readonly args: ReadonlyArray<string>
}

export type RuntimePackPluginCellBrokerApi = {
  readonly residentProcessOwner?: {
    readonly identity: string
    readonly validate: Effect.Effect<void, RuntimePackPluginCellBrokerError>
    readonly stopProcesses: Effect.Effect<void>
  }
  readonly projectEntrypoint?: (input: {
    readonly grantRef: string
    readonly redemptionId: string
    readonly taskPlaceBinding: TaskPlaceBinding
  }) => Effect.Effect<
    RuntimePackOperationLaunch,
    RuntimePackPluginCellBrokerError
  >
  readonly grants: ReadonlyArray<RuntimePackPluginCellGrant>
  readonly handle: (input: {
    readonly requestId: string
    readonly operation: string
    readonly request: unknown
    readonly taskPlaceBinding?: TaskPlaceBinding
  }) => Effect.Effect<
    RunnerHostRuntimePackCallResult,
    RuntimePackPluginCellBrokerError
  >
  readonly releaseHeld: Effect.Effect<void>
  readonly closeAll: Effect.Effect<void, RuntimePackPluginCellBrokerError>
}

export class RuntimePackPluginCellBrokerError extends Data.TaggedError(
  "RuntimePackPluginCellBrokerError",
)<{
  readonly code:
    | "invalid_request"
    | "grant_refused"
    | "session_missing"
    | "spawn_failed"
    | "output_limit"
    | "confinement_unavailable"
  readonly message: string
  readonly cause?: unknown
}> {}

type Session = {
  readonly process: HostExecProcess
  readonly scope: Scope.Closeable
  readonly frames: Array<{
    readonly sequence: number
    readonly stream: "stdout" | "stderr"
    readonly payloadBase64: string
    readonly byteLength: number
  }>
  outputBytes: number
  nextSequence: number
  held: boolean
  status: "running" | "exited" | "failed"
  exitCode: number | null
  waitingReader: (() => void) | null
  waitingOutput: (() => void) | null
  readonly release: RuntimePackOperationLaunch["release"]
  readonly closed: Deferred.Deferred<void>
}

function wakeSessionReader(session: Pick<Session, "waitingReader">) {
  const wake = session.waitingReader
  session.waitingReader = null
  wake?.()
}

function awaitSessionChange(
  session: Pick<Session, "waitingReader" | "frames" | "status">,
  waitMs: number,
) {
  return Effect.callback<void>((resume) => {
    wakeSessionReader(session)
    const wake = () => resume(Effect.void)
    session.waitingReader = wake
    if (session.frames.length > 0 || session.status !== "running")
      wakeSessionReader(session)
    return Effect.sync(() => {
      if (session.waitingReader === wake) session.waitingReader = null
    })
  }).pipe(Effect.timeoutOption(`${waitMs} millis`), Effect.asVoid)
}

function receiveSessionOutput(
  session: Session,
  stream: "stdout" | "stderr",
  chunk: Uint8Array,
) {
  session.outputBytes += chunk.byteLength
  session.frames.push({
    sequence: session.nextSequence++,
    stream,
    payloadBase64: Buffer.from(chunk).toString("base64"),
    byteLength: chunk.byteLength,
  })
  if (session.outputBytes > maximumUnacknowledgedOutputBytes)
    session.held = true
  wakeSessionReader(session)
}

function acknowledgeSessionFrames(session: Session, afterSequence: number) {
  const acknowledged = session.frames.findIndex(
    (frame) => frame.sequence > afterSequence,
  )
  const released = session.frames.splice(
    0,
    acknowledged === -1 ? session.frames.length : acknowledged,
  )
  for (const frame of released) session.outputBytes -= frame.byteLength
  if (session.held && session.outputBytes <= maximumUnacknowledgedOutputBytes) {
    session.held = false
    const resume = session.waitingOutput
    session.waitingOutput = null
    resume?.()
  }
}

function awaitSessionRelease(session: Session) {
  return Effect.callback<void>((resume) => {
    const wake = () => resume(Effect.void)
    session.waitingOutput = wake
    if (!session.held) wake()
    return Effect.sync(() => {
      if (session.waitingOutput === wake) session.waitingOutput = null
    })
  })
}

function followRuntimePackSession(input: {
  readonly process: HostExecProcess
  readonly scope: Scope.Closeable
  readonly release: RuntimePackOperationLaunch["release"]
}) {
  return Effect.gen(function* () {
    const session: Session = {
      process: input.process,
      scope: input.scope,
      frames: [],
      outputBytes: 0,
      nextSequence: 0,
      held: false,
      status: "running",
      exitCode: null,
      waitingReader: null,
      waitingOutput: null,
      release: yield* Effect.cached(input.release.pipe(Effect.ignore)),
      closed: yield* Deferred.make<void>(),
    }
    const pump = Effect.gen(function* () {
      for (;;) {
        if (session.held) yield* awaitSessionRelease(session)
        const output = yield* session.process.output
        if (output.kind === "exit") {
          session.exitCode = output.exitCode
          return
        }
        receiveSessionOutput(session, output.kind, output.payload)
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.sync(() => {
              session.status = "failed"
            }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (session.status === "running") session.status = "exited"
          wakeSessionReader(session)
        }).pipe(Effect.andThen(Deferred.succeed(session.closed, undefined))),
      ),
    )
    yield* Effect.forkIn(pump, input.scope)
    return session
  })
}

function writeRuntimePackSessionInput(
  session: Pick<Session, "process">,
  payload: Uint8Array,
  end: boolean,
) {
  return Effect.gen(function* () {
    if (payload.byteLength > 0) yield* session.process.write(payload)
    if (end) yield* session.process.closeInput
  }).pipe(
    Effect.mapError((cause) =>
      brokerError("spawn_failed", "Runtime-pack session input failed.", cause),
    ),
  )
}

function readRuntimePackSession(session: Session, afterSequence: number) {
  acknowledgeSessionFrames(session, afterSequence)
  const frames: Array<{
    readonly sequence: number
    readonly stream: "stdout" | "stderr"
    readonly payloadBase64: string
  }> = []
  let room = maximumPolledOutputBase64Bytes
  for (const frame of session.frames) {
    if (frames.length > 0 && frame.payloadBase64.length > room) break
    frames.push({
      sequence: frame.sequence,
      stream: frame.stream,
      payloadBase64: frame.payloadBase64,
    })
    room -= frame.payloadBase64.length
  }
  const drained = frames.length === session.frames.length
  return {
    frames,
    status: drained ? session.status : "running",
    exitCode: drained ? session.exitCode : null,
  }
}

function brokerError(
  code: RuntimePackPluginCellBrokerError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackPluginCellBrokerError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function movedGrantRefusal() {
  return brokerError(
    "grant_refused",
    "A folder this command was to read or write is not where it was when Outer checked it, so the command did not run.",
  )
}

const MOST_PINNED_FOLDERS = 7
const BUBBLEWRAP = "/usr/bin/bwrap"
const PINNED_FOLDERS_SCRIPT = [
  'count="$1"',
  "shift",
  "at=0",
  'while [ "$at" -lt "$count" ]; do',
  '  folder="$1"',
  "  shift",
  "  descriptor=$((at + 3))",
  '  eval "exec $descriptor<\\"\\$folder\\"" || exit 97',
  '  if [ "$(readlink "/proc/self/fd/$descriptor")" != "$folder" ]; then',
  '    echo "outer-confinement: a folder moved before it was mounted" >&2',
  "    exit 97",
  "  fi",
  "  at=$((at + 1))",
  "done",
  'exec /usr/bin/bwrap "$@"',
].join("\n")

const PINNED_FOLDERS_CLOSED = `exec ${Array.from(
  { length: MOST_PINNED_FOLDERS },
  (_, at) => `${at + 3}<&-`,
).join(" ")}; exec "$@"`

function pinnedSources(folders: ReadonlyArray<string>) {
  return Object.fromEntries(
    folders.map((folder, at) => [folder, `/proc/self/fd/${at + 3}`]),
  )
}

function pinnedArgs(
  folders: ReadonlyArray<string>,
  bubblewrapArgs: ReadonlyArray<string>,
) {
  return [
    "-c",
    PINNED_FOLDERS_SCRIPT,
    "outer-confinement",
    String(folders.length),
    ...folders,
    ...bubblewrapArgs,
    "/bin/sh",
    "-c",
    PINNED_FOLDERS_CLOSED,
    "outer-command",
  ]
}

function pinnedConfinement(
  folders: ReadonlyArray<string>,
  confinement: RuntimePackChildConfinement,
) {
  if (confinement.command === BUBBLEWRAP)
    return Effect.succeed({
      ...confinement,
      command: "/bin/sh",
      args: pinnedArgs(folders, confinement.args),
    })
  const joined = sandboxBridgeJoinOf(confinement)
  if (joined === undefined || joined.sandbox[0] !== BUBBLEWRAP)
    return Effect.fail(movedGrantRefusal())
  const join = confinement.args.slice(
    0,
    confinement.args.length - joined.sandbox.length,
  )
  return Effect.succeed({
    ...confinement,
    args: [...join, "/bin/sh", ...pinnedArgs(folders, joined.sandbox.slice(1))],
  })
}

function sandboxedChild(input: {
  readonly sandbox: typeof RuntimePackChildSandboxSchema.Type
  readonly workingDirectory: string | undefined
  readonly launch: Pick<
    RuntimePackOperationLaunch,
    "command" | "readPaths" | "executablePaths"
  >
  readonly fileSystem: Option.Option<FileSystem>
  readonly runtimeExecutable: Option.Option<RuntimeExecutableApi>
  readonly execServers: Option.Option<HostExecServers["Service"]>
  readonly bridge: Scope.Scope
}) {
  return Effect.gen(function* () {
    if (input.workingDirectory === undefined)
      return yield* Effect.fail(
        brokerError(
          "invalid_request",
          "A sandboxed runtime-pack child needs a working directory, the one folder it may write.",
        ),
      )
    if (Option.isNone(input.fileSystem))
      return yield* Effect.fail(
        brokerError(
          "grant_refused",
          "A sandboxed runtime-pack child requires host filesystem custody.",
        ),
      )
    if (
      Option.isNone(input.runtimeExecutable) ||
      Option.isNone(input.execServers)
    )
      return yield* Effect.fail(
        brokerError(
          "grant_refused",
          "A sandboxed runtime-pack child requires the host runtime executable and its exec server.",
        ),
      )
    const fileSystem = input.fileSystem.value
    const granted = [
      ...(input.sandbox.readPaths ?? []),
      ...(input.sandbox.writePaths ?? []),
    ]
    const moved = yield* Effect.filter(granted, (entry) =>
      fileSystem.realPath(entry).pipe(
        Effect.map((real) => real !== entry),
        Effect.orElseSucceed(() => false),
      ),
    )
    if (moved.length > 0)
      return yield* Effect.logWarning(
        `A sandboxed runtime-pack child named ${moved.join(", ")}, not where ${moved.length === 1 ? "it leads" : "they lead"} once links are followed.`,
      ).pipe(Effect.andThen(Effect.fail(movedGrantRefusal())))
    const pinned =
      process.platform === "linux"
        ? [...new Set([input.workingDirectory, ...granted])]
        : []
    if (pinned.length > MOST_PINNED_FOLDERS)
      return yield* Effect.fail(movedGrantRefusal())
    const boundFrom =
      pinned.length > 0
        ? pinnedSources(pinned)
        : process.platform === "darwin" && granted.length > 0
          ? Object.fromEntries(granted.map((entry) => [entry, entry]))
          : undefined
    const built = yield* hostSandboxPrefix(
      {
        profile: "sandboxed",
        taskFolder: input.workingDirectory,
        readViews: [...(input.sandbox.readPaths ?? [])],
        sharedWritePaths: [...(input.sandbox.writePaths ?? [])],
        network: "denied",
        modelEndpointPort: null,
        localHttpPorts: input.sandbox.localHttpPorts,
        socketPaths: [],
        executablePaths: [
          ...new Set([
            ...(input.launch.executablePaths ?? [input.launch.command]),
            ...(input.launch.readPaths ?? []),
          ]),
        ],
        ...(boundFrom === undefined ? {} : { boundFrom }),
      },
      input.runtimeExecutable.value,
      input.execServers.value.open,
    ).pipe(
      Scope.provide(input.bridge),
      Effect.provideService(FileSystem, input.fileSystem.value),
      Effect.provide(posixPathLayer),
      Effect.tapError((cause) =>
        Effect.logWarning(
          `The sandbox around a runtime-pack child could not be built: ${cause.message}`,
        ),
      ),
      Effect.mapError((cause) =>
        brokerError(
          "spawn_failed",
          "Outer could not build the sandbox it runs commands on a Task's copy in just now, so this command did not run; the next one tries again.",
          cause,
        ),
      ),
    )
    return pinned.length === 0 ? built : yield* pinnedConfinement(pinned, built)
  })
}

type RuntimePackChildLaunch = {
  readonly label: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly workingDirectory?: string | undefined
  readonly environment: HostProcessEnvironment
  readonly harness?: boolean
  readonly homeIsolation?:
    | {
        readonly names: ReadonlyArray<string>
        readonly privateDirectories: ReadonlyArray<string>
      }
    | undefined
  readonly confinement?: RuntimePackChildConfinement | undefined
  readonly confinementProbe?:
    | Effect.Effect<
        {
          readonly directory: string
          readonly confinement: RuntimePackChildConfinement
        },
        RuntimePackPluginCellBrokerError,
        Scope.Scope
      >
    | undefined
}

function admittedRuntimePackChild(input: RuntimePackChildLaunch) {
  return refuseRealHarnessHome({
    environment: Object.fromEntries(
      input.environment.entries.map((entry) => [entry.name, entry.value]),
    ),
    homeRequired: input.harness === true,
    names: input.homeIsolation?.names,
    privateDirectories: input.homeIsolation?.privateDirectories,
  }).pipe(
    Effect.mapError((cause) =>
      brokerError("grant_refused", cause.message, cause),
    ),
    Effect.as(
      input.confinement === undefined
        ? { command: input.command, args: [...input.args] }
        : {
            command: input.confinement.command,
            args: [...input.confinement.args, input.command, ...input.args],
          },
    ),
  )
}

const RUNTIME_PACK_CHILD_ADMISSION = new TextEncoder().encode("{}")

function startRuntimePackChild(
  child: RuntimePackChildLaunch,
  server: HostExecServer,
  input?: Uint8Array,
) {
  return admittedRuntimePackChild(child).pipe(
    Effect.flatMap((launched) =>
      server
        .spawn({
          command: launched.command,
          args: launched.args,
          cwd:
            child.workingDirectory ??
            child.command.slice(0, Math.max(1, child.command.lastIndexOf("/"))),
          env: Object.fromEntries(
            child.environment.entries.map((entry) => [entry.name, entry.value]),
          ),
          admission: RUNTIME_PACK_CHILD_ADMISSION,
          ...(input === undefined ? {} : { input }),
        })
        .pipe(
          Effect.mapError((cause) =>
            brokerError(
              "spawn_failed",
              `Runtime-pack child ${child.label} could not start.`,
              cause,
            ),
          ),
        ),
    ),
  )
}

function runRuntimePackChildOnce(input: {
  readonly child: RuntimePackChildLaunch
  readonly server: HostExecServer
  readonly payload: Buffer
  readonly timeoutMs: number | undefined
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const stdout: Array<Uint8Array> = []
      const stderr: Array<Uint8Array> = []
      let outputBytes = 0
      const finished = Effect.gen(function* () {
        const child = yield* startRuntimePackChild(
          input.child,
          input.server,
          input.payload,
        )
        for (;;) {
          const output = yield* child.output
          if (output.kind === "exit") return output.exitCode
          outputBytes += output.payload.byteLength
          if (outputBytes > maximumUnacknowledgedOutputBytes)
            return yield* brokerError(
              "output_limit",
              "Runtime-pack command output exceeded its bound.",
            )
          ;(output.kind === "stdout" ? stdout : stderr).push(output.payload)
        }
      })
      const ended =
        input.timeoutMs === undefined
          ? yield* finished.pipe(Effect.map(Option.some))
          : yield* finished.pipe(Effect.timeoutOption(input.timeoutMs))
      return {
        status: Option.getOrNull(ended),
        stdoutBase64: Buffer.concat(stdout).toString("base64"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        timedOut: Option.isNone(ended),
      }
    }),
  ).pipe(
    Effect.mapError((cause) =>
      cause instanceof RuntimePackPluginCellBrokerError
        ? cause
        : brokerError(
            "spawn_failed",
            `Runtime-pack child ${input.child.label} failed.`,
            cause,
          ),
    ),
  )
}

const CONFINEMENT_PROBE_OUTPUT = "outer-confined"
const CONFINEMENT_SETUP_FAILURE_PREFIXES = [
  "bwrap: ",
  "sandbox-exec: ",
  "outer-confinement: ",
]
type ConfinementProbe = {
  made: boolean
  refusedAt: number | undefined
}
const confinementProbe: ConfinementProbe = {
  made: false,
  refusedAt: undefined,
}
const CONFINEMENT_REFUSAL_KEPT_MILLIS = 10 * 60 * 1000

function confinementSetupFailed(result: {
  readonly status: number | null
  readonly stderr: string
}) {
  return (
    result.status !== 0 &&
    CONFINEMENT_SETUP_FAILURE_PREFIXES.some((prefix) =>
      result.stderr.startsWith(prefix),
    )
  )
}

function confinedChildRefused(child: RuntimePackChildLaunch, stderr: string) {
  return Effect.logWarning(
    `The sandbox around runtime-pack child ${child.label} could not be set up: ${stderr.split("\n")[0]?.trim() ?? ""}`,
  ).pipe(
    Effect.andThen(
      Effect.fail(
        brokerError(
          "spawn_failed",
          "Outer could not build the sandbox it runs commands on a Task's copy in just now, so this command did not run; the next one tries again.",
        ),
      ),
    ),
  )
}

function confinementAnswer(input: {
  readonly child: RuntimePackChildLaunch
  readonly server: HostExecServer
  readonly fileSystem: Option.Option<FileSystem>
}) {
  return Effect.gen(function* () {
    const confinement = input.child.confinement
    const probe = input.child.confinementProbe
    if (confinement === undefined || confinementProbe.made) return true
    const now = yield* Clock.currentTimeMillis
    if (
      confinementProbe.refusedAt !== undefined &&
      now - confinementProbe.refusedAt < CONFINEMENT_REFUSAL_KEPT_MILLIS
    )
      return false
    const present = Option.isNone(input.fileSystem)
      ? true
      : yield* input.fileSystem.value
          .exists(
            process.platform === "linux"
              ? "/usr/bin/bwrap"
              : confinement.command,
          )
          .pipe(Effect.orElseSucceed(() => true))
    const probed =
      !present || probe === undefined
        ? undefined
        : yield* Effect.scoped(
            probe.pipe(
              Effect.flatMap((made) =>
                runRuntimePackChildOnce({
                  child: {
                    ...input.child,
                    command: "/bin/sh",
                    args: ["-c", `printf ${CONFINEMENT_PROBE_OUTPUT}`],
                    workingDirectory: made.directory,
                    confinement: made.confinement,
                  },
                  server: input.server,
                  payload: Buffer.alloc(0),
                  timeoutMs: 30_000,
                }),
              ),
            ),
          )
    if (
      probed !== undefined &&
      probed.status === 0 &&
      !probed.timedOut &&
      Buffer.from(probed.stdoutBase64, "base64").toString("utf8") ===
        CONFINEMENT_PROBE_OUTPUT
    ) {
      confinementProbe.made = true
      confinementProbe.refusedAt = undefined
      return true
    }
    if (present) {
      yield* Effect.logWarning(
        `The sandbox check for Task copy commands did not pass (${probed === undefined ? "no probe" : `status ${probed.status}, ${probed.stderr.split("\n")[0]?.trim() ?? ""}`}); this command did not run and the next one checks again.`,
      )
      return yield* Effect.fail(
        brokerError(
          "spawn_failed",
          "Outer could not build the sandbox it runs commands on a Task's copy in just now, so this command did not run; the next one tries again.",
        ),
      )
    }
    confinementProbe.refusedAt = now
    yield* Effect.logWarning(
      `${process.platform === "linux" ? "/usr/bin/bwrap" : confinement.command} is missing, so this computer cannot build the sandbox Outer runs a Task's copy commands in; they are refused for ten minutes, then it is checked again.`,
    )
    return false
  })
}

function confinedChildOnce(input: {
  readonly child: RuntimePackChildLaunch
  readonly server: HostExecServer
  readonly fileSystem: Option.Option<FileSystem>
  readonly payload: Buffer
  readonly timeoutMs: number | undefined
}) {
  return Effect.gen(function* () {
    if (!(yield* confinementAnswer(input)))
      return yield* Effect.fail(
        brokerError(
          "confinement_unavailable",
          process.platform === "linux"
            ? "This computer cannot build the sandbox Outer runs commands on a Task's copy in: bubblewrap (/usr/bin/bwrap) is missing."
            : "This computer cannot build the sandbox Outer runs commands on a Task's copy in.",
        ),
      )
    const result = yield* runRuntimePackChildOnce(input)
    if (input.child.confinement !== undefined && confinementSetupFailed(result))
      return yield* confinedChildRefused(input.child, result.stderr)
    return result
  })
}

const runtimePackChildShutdownWait = "5 seconds"
const sessionEndAfterUndeliveredSignal = "1 second"

function canonicalBase64(value: string) {
  const bytes = Buffer.from(value, "base64")
  return Buffer.from(bytes).toString("base64") === value ? bytes : null
}

function generatedSecretValue(cryptoService: Crypto.Crypto) {
  return cryptoService.randomBytes(32).pipe(
    Effect.map((bytes) => Buffer.from(bytes).toString("base64url")),
    Effect.mapError((cause) =>
      brokerError(
        "spawn_failed",
        "Runtime-pack generated secret could not be minted.",
        cause,
      ),
    ),
  )
}

export function makeRuntimePackPluginCellBroker(input: {
  readonly scopeKey: string
  readonly principalFingerprint: string
  readonly operationLease: RuntimePackOperationLease | null
  readonly childEnvironment?: ReadonlyArray<RuntimePackChildEnvironmentDeclarationEntry>
}) {
  return Effect.gen(function* () {
    const runtimeExecutable = yield* Effect.serviceOption(RuntimeExecutable)
    const execServers = yield* Effect.serviceOption(HostExecServers)
    const fileSystem = yield* Effect.serviceOption(FileSystem)
    const cryptoService = yield* Effect.serviceOption(Crypto.Crypto)
    const credentialCustody = yield* Effect.serviceOption(
      RuntimePackCredentialCustody,
    )
    const childEnvironmentDeclarations = yield* Schema.decodeUnknownEffect(
      RuntimePackChildEnvironmentDeclarationListSchema,
      { onExcessProperty: "error" },
    )(input.childEnvironment ?? []).pipe(Effect.orDie)
    const declarationFor = (pack: {
      readonly packId: string
      readonly entrypoint: string
    }): RuntimePackChildEnvironmentDeclaration | undefined =>
      childEnvironmentDeclarations.find(
        (entry) =>
          entry.packId === pack.packId && entry.entrypoint === pack.entrypoint,
      )?.environment
    const validateAuthority = input.operationLease?.validateAuthority?.pipe(
      Effect.mapError((cause) =>
        brokerError("grant_refused", cause.message, cause),
      ),
    )
    const orderedPacks = [...(input.operationLease?.members ?? [])].sort(
      (left, right) =>
        `${left.packId}\0${left.entrypoint}`.localeCompare(
          `${right.packId}\0${right.entrypoint}`,
        ),
    )
    const grants = orderedPacks.map((pack: RuntimePackOperationMember) => {
      const grant: RuntimePackPluginCellGrant = {
        packId: pack.packId,
        version: pack.version,
        contentAddress: pack.contentAddress,
        entrypoint: pack.entrypoint,
        grantRef: pack.grantRef,
        resolutionSetFingerprint: pack.resolutionSetFingerprint,
      }
      if (pack.supply)
        Object.assign(grant, {
          supply: { mode: pack.supply.mode, target: { ...pack.supply.target } },
        })
      return grant
    })
    const packByGrantRef = new Map(
      orderedPacks.map((pack) => [pack.grantRef, pack] as const),
    )
    const sessions = new Map<string, Session>()
    const sessionScope = yield* Scope.make()
    const located = new Map<
      string,
      {
        readonly path: string
        readonly environment: Readonly<Record<string, string>>
        readonly release: Effect.Effect<void, unknown>
      }
    >()
    const held = new Map<string, RuntimePackOperationLaunch>()
    const redeeming = Semaphore.makeUnsafe(1)
    const opening = Semaphore.makeUnsafe(1)
    type SharedCommandServer = {
      readonly server: HostExecServer
      readonly scope: Scope.Closeable
      inUse: number
      retired: boolean
    }
    let commandServer: SharedCommandServer | null = null
    let pendingSessions = 0
    let closed = false
    const requirePack = (ref: string) => {
      const pack = packByGrantRef.get(ref)
      return pack
        ? Effect.succeed(pack)
        : Effect.fail(
            brokerError(
              "grant_refused",
              "Runtime-pack entrypoint grant is not owned by this plugin cell.",
            ),
          )
    }
    const requireSession = (sessionId: string) => {
      const session = sessions.get(sessionId)
      return session
        ? Effect.succeed(session)
        : Effect.fail(
            brokerError(
              "session_missing",
              "Runtime-pack child session is absent or no longer owned by this plugin cell.",
            ),
          )
    }
    const heldKey = (grantRef: string, binding: TaskPlaceBinding | undefined) =>
      `${grantRef}\u0000${binding === undefined ? "" : canonicalJson(binding)}`
    const redeem = (
      grantRef: string,
      redemptionId: string,
      binding: TaskPlaceBinding | undefined,
    ) =>
      input.operationLease
        ? input.operationLease
            .redeem({
              grantRef,
              redemptionId,
              taskPlaceBinding: binding,
            })
            .pipe(
              Effect.withSpan("runtime_pack.redeem"),
              Effect.mapError((cause) =>
                brokerError("grant_refused", cause.message, cause),
              ),
            )
        : Effect.fail(
            brokerError(
              "grant_refused",
              "Runtime-pack operation authority is unavailable.",
            ),
          )
    const redeemHeld = (
      grantRef: string,
      redemptionId: string,
      binding: TaskPlaceBinding | undefined,
    ) =>
      redeeming.withPermit(
        Effect.suspend(() => {
          if (closed)
            return Effect.fail(
              brokerError("grant_refused", "Runtime-pack broker is closed."),
            )
          const key = heldKey(grantRef, binding)
          const known = held.get(key)
          if (known !== undefined) return Effect.succeed(known)
          return redeem(grantRef, redemptionId, binding).pipe(
            Effect.flatMap((launch) =>
              closed
                ? launch.release.pipe(
                    Effect.ignore,
                    Effect.andThen(
                      Effect.fail(
                        brokerError(
                          "grant_refused",
                          "Runtime-pack broker closed during redemption.",
                        ),
                      ),
                    ),
                  )
                : Effect.sync(() => {
                    held.set(key, launch)
                    return launch
                  }),
            ),
          )
        }),
      )
    const releaseHeld = redeeming.withPermit(
      Effect.suspend(() => {
        const launches = [...held.values()]
        held.clear()
        return Effect.forEach(
          launches,
          (launch) => launch.release.pipe(Effect.ignore),
          { discard: true },
        )
      }),
    )
    const acquireCommandServer = (servers: HostExecServers["Service"]) =>
      opening.withPermit(
        Effect.suspend(() => {
          if (commandServer !== null) {
            commandServer.inUse += 1
            return Effect.succeed(commandServer)
          }
          return Effect.gen(function* () {
            const scope = yield* Scope.fork(sessionScope)
            const server = yield* servers.open.pipe(
              Scope.provide(scope),
              Effect.onExit((exit) =>
                Exit.isSuccess(exit)
                  ? Effect.void
                  : Scope.close(scope, Exit.void),
              ),
              Effect.withSpan("runtime_pack.exec_server_open"),
            )
            const shared: SharedCommandServer = {
              server,
              scope,
              inUse: 1,
              retired: false,
            }
            commandServer = shared
            return shared
          })
        }),
      )
    const retireCommandServer = (shared: SharedCommandServer) =>
      opening.withPermit(
        Effect.sync(() => {
          shared.retired = true
          if (commandServer === shared) commandServer = null
        }),
      )
    const releaseCommandServer = (shared: SharedCommandServer) =>
      opening
        .withPermit(
          Effect.sync(() => {
            shared.inUse -= 1
            return shared.retired && shared.inUse === 0
          }),
        )
        .pipe(
          Effect.flatMap((shouldClose) =>
            shouldClose ? Scope.close(shared.scope, Exit.void) : Effect.void,
          ),
        )
    const childLaunch = (
      request: Schema.Schema.Type<typeof RuntimePackCommandSchema>,
      pack: RuntimePackOperationMember,
      redeemed: RuntimePackOperationLaunch,
    ) =>
      Effect.gen(function* () {
        const custodyEnvironment: Record<string, string> = {}
        const credentialBindings = request.credentialBindings ?? []
        if (credentialBindings.length > 0 && Option.isNone(credentialCustody)) {
          return yield* Effect.fail(
            brokerError(
              "grant_refused",
              "Runtime-pack credential bindings require host credential custody.",
            ),
          )
        }
        // All bindings are admitted before any is consumed, so a refused
        // binding leaves the request retryable with the same references.
        const redemptions =
          credentialBindings.length === 0 || Option.isNone(credentialCustody)
            ? []
            : yield* credentialCustody.value
                .redeemAll({
                  bindings: credentialBindings,
                  audience: input.scopeKey,
                })
                .pipe(
                  Effect.mapError((cause) =>
                    brokerError("grant_refused", cause.message, cause),
                  ),
                )
        for (const redemption of redemptions) {
          for (const [name, value] of Object.entries(redemption.entries)) {
            if (Object.hasOwn(custodyEnvironment, name)) {
              return yield* Effect.fail(
                brokerError(
                  "grant_refused",
                  `Runtime-pack credential bindings both deliver ${name}.`,
                ),
              )
            }
            custodyEnvironment[name] = value
          }
        }
        const generatedSecretNames = request.generatedSecretNames ?? []
        const generatedSecrets: Record<string, string> =
          generatedSecretNames.length === 0
            ? {}
            : Option.isNone(cryptoService)
              ? yield* Effect.fail(
                  brokerError(
                    "spawn_failed",
                    "Runtime-pack generated secrets require the platform Crypto service.",
                  ),
                )
              : Object.fromEntries(
                  yield* Effect.forEach(generatedSecretNames, (name) =>
                    generatedSecretValue(cryptoService.value).pipe(
                      Effect.map((value) => [name, value] as const),
                    ),
                  ),
                )
        const admission = yield* admitRuntimePackChildEnvironment({
          packId: pack.packId,
          entrypoint: pack.entrypoint,
          declaration: declarationFor(pack),
          pluginEnvironment: request.environment,
          hostEnvironment: {
            ...redeemed.environment,
            OUTER_RUNTIME_PACK_RESOLUTION_SET_FINGERPRINT:
              redeemed.resolutionSetFingerprint,
            OUTER_RUNTIME_PACK_ID: pack.packId,
            OUTER_RUNTIME_PACK_ENTRYPOINT: pack.entrypoint,
          },
          custodyEnvironment,
          generatedSecrets,
          ...(request.placeholderSlots
            ? { placeholderSlots: request.placeholderSlots }
            : {}),
        }).pipe(
          Effect.mapError((cause) =>
            brokerError("invalid_request", cause.message, cause),
          ),
        )
        const hostEnvironment = yield* makeHostProcessEnvironment({
          purpose: "runtime_pack_child",
          launchDeclaration: admission.launchDeclaration,
          declaredNames: admission.declaredNames,
          hostCustody: admission.hostCustody,
        }).pipe(
          Effect.mapError((cause) =>
            brokerError("invalid_request", cause.message, cause),
          ),
        )
        const bridge = yield* Scope.make()
        const closeBridge = Scope.close(bridge, Exit.void)
        const childConfinement =
          request.sandbox === undefined
            ? undefined
            : yield* sandboxedChild({
                sandbox: request.sandbox,
                workingDirectory: request.workingDirectory,
                launch: redeemed,
                fileSystem,
                runtimeExecutable,
                execServers,
                bridge,
              }).pipe(Effect.tapError(() => closeBridge))
        const confinementProbe =
          request.sandbox === undefined
            ? undefined
            : Effect.gen(function* () {
                const scope = yield* Effect.scope
                if (Option.isNone(fileSystem))
                  return yield* Effect.fail(
                    brokerError(
                      "grant_refused",
                      "A sandboxed runtime-pack child requires host filesystem custody.",
                    ),
                  )
                const directory = yield* fileSystem.value
                  .makeTempDirectoryScoped({ prefix: "outer-confinement-" })
                  .pipe(
                    Effect.flatMap((made) => fileSystem.value.realPath(made)),
                    Effect.mapError((cause) =>
                      brokerError(
                        "spawn_failed",
                        "Outer could not make the empty folder it checks its sandbox in.",
                        cause,
                      ),
                    ),
                  )
                const confinement = yield* sandboxedChild({
                  sandbox: { localHttpPorts: [] },
                  workingDirectory: directory,
                  launch: redeemed,
                  fileSystem,
                  runtimeExecutable,
                  execServers,
                  bridge: scope,
                })
                return { directory, confinement }
              })
        const child: RuntimePackChildLaunch = {
          confinementProbe,
          label: `${pack.packId}:${pack.entrypoint}`,
          command: redeemed.command,
          args: request.args,
          workingDirectory: request.workingDirectory,
          environment: hostEnvironment,
          harness: declarationFor(pack)?.harness === true,
          homeIsolation: declarationFor(pack)?.homeIsolation,
          confinement: childConfinement,
        }
        return { child, closeBridge, generatedSecrets }
      })
    const prepareLaunch = (
      request: Schema.Schema.Type<typeof RuntimePackCommandSchema>,
      redemptionId: string,
      taskPlaceBinding: TaskPlaceBinding | undefined,
      holds: boolean,
    ) =>
      Effect.gen(function* () {
        const pack = yield* requirePack(request.grantRef)
        const redeemed = yield* (holds ? redeemHeld : redeem)(
          pack.grantRef,
          redemptionId,
          taskPlaceBinding,
        )
        const releaseUnheld = holds
          ? Effect.void
          : redeemed.release.pipe(Effect.ignore)
        const prepared = yield* childLaunch(request, pack, redeemed).pipe(
          Effect.tapError(() => releaseUnheld),
        )
        return {
          child: prepared.child,
          release: releaseUnheld.pipe(Effect.ensuring(prepared.closeBridge)),
          generatedSecrets: prepared.generatedSecrets,
        }
      })
    const openSession = (
      request: Schema.Schema.Type<typeof RuntimePackCommandSchema>,
      redemptionId: string,
      taskPlaceBinding: TaskPlaceBinding | undefined,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(execServers))
          return yield* Effect.fail(
            brokerError(
              "grant_refused",
              "A runtime-pack session runs in this computer's exec server, and this Gateway has none.",
            ),
          )
        const reserved = yield* Effect.sync(() => {
          if (closed || sessions.size + pendingSessions >= maximumSessions)
            return false
          pendingSessions += 1
          return true
        })
        if (!reserved) {
          return yield* Effect.fail(
            brokerError(
              closed ? "grant_refused" : "spawn_failed",
              closed
                ? "Runtime-pack broker is closed."
                : "Runtime-pack child session limit was reached for this plugin cell.",
            ),
          )
        }
        return yield* Effect.gen(function* () {
          const prepared = yield* prepareLaunch(
            request,
            redemptionId,
            taskPlaceBinding,
            false,
          )
          const scope = yield* Scope.make()
          const process = yield* execServers.value.open.pipe(
            Effect.mapError((cause) =>
              brokerError(
                "spawn_failed",
                "This computer's exec server could not start.",
                cause,
              ),
            ),
            Effect.flatMap((server) =>
              startRuntimePackChild(prepared.child, server),
            ),
            Scope.provide(scope),
            Effect.onError(() =>
              Scope.close(scope, Exit.void).pipe(
                Effect.andThen(prepared.release),
                Effect.ignore,
              ),
            ),
          )
          const sessionId = `runtime-pack-session:${crypto.randomUUID()}`
          const session = yield* followRuntimePackSession({
            process,
            scope,
            release: prepared.release,
          })
          const accepted = yield* Effect.sync(() => {
            if (closed) return false
            sessions.set(sessionId, session)
            return true
          })
          if (!accepted) {
            yield* stopSession(session)
            return yield* Effect.fail(
              brokerError(
                "grant_refused",
                "Runtime-pack broker closed during child admission.",
              ),
            )
          }
          yield* Effect.forkIn(releaseSession(session), sessionScope)
          return {
            sessionId,
            processId: process.processId,
            ...(Object.keys(prepared.generatedSecrets).length === 0
              ? {}
              : { generatedSecrets: prepared.generatedSecrets }),
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              pendingSessions -= 1
            }),
          ),
        )
      }).pipe(Effect.uninterruptible)

    const releaseSession = (session: Session) =>
      Deferred.await(session.closed).pipe(
        Effect.andThen(Scope.close(session.scope, Exit.void)),
        Effect.andThen(session.release),
      )

    const stopSession = (session: Session) =>
      Scope.close(session.scope, Exit.void).pipe(
        Effect.andThen(Deferred.succeed(session.closed, undefined)),
        Effect.andThen(session.release),
        Effect.timeout(runtimePackChildShutdownWait),
        Effect.mapError((cause) =>
          brokerError(
            "spawn_failed",
            "Runtime-pack child did not finish shutdown within its deadline.",
            cause,
          ),
        ),
        Effect.ensuring(Effect.sync(() => wakeSessionReader(session))),
      )

    const handle: RuntimePackPluginCellBrokerApi["handle"] = (call) =>
      Effect.gen(function* () {
        if (closed)
          return yield* Effect.fail(
            brokerError("grant_refused", "Runtime-pack broker is closed."),
          )
        const addressesStartedChild =
          call.operation === "writeSession" ||
          call.operation === "pollSession" ||
          call.operation === "signalSession" ||
          call.operation === "closeSession"
        if (validateAuthority && !addressesStartedChild)
          yield* validateAuthority.pipe(
            Effect.withSpan("runtime_pack.validate_authority"),
          )
        const operation = yield* Schema.decodeUnknownEffect(
          RuntimePackBrokerOperationSchema,
        )(call.operation).pipe(
          Effect.mapError((cause) =>
            brokerError(
              "invalid_request",
              `Runtime-pack host operation ${call.operation} is not enrolled.`,
              cause,
            ),
          ),
        )
        const result = yield* Effect.gen(function* () {
          switch (operation) {
            case "describe":
              return grants.map((grant) => ({ ...grant }))
            case "openSession": {
              const request = yield* Schema.decodeUnknownEffect(
                RuntimePackCommandSchema,
                { onExcessProperty: "error" },
              )(call.request)
              return yield* openSession(
                request,
                `plugin-cell:${input.principalFingerprint}:${call.requestId}`,
                call.taskPlaceBinding,
              )
            }
            case "execute": {
              const request = yield* Schema.decodeUnknownEffect(
                RuntimePackCommandSchema,
                { onExcessProperty: "error" },
              )(call.request)
              const payload =
                request.stdinBase64 === undefined
                  ? Buffer.alloc(0)
                  : canonicalBase64(request.stdinBase64)
              if (!payload) {
                return yield* Effect.fail(
                  brokerError(
                    "invalid_request",
                    "Runtime-pack command input must be canonical base64.",
                  ),
                )
              }
              if (Option.isNone(execServers))
                return yield* Effect.fail(
                  brokerError(
                    "grant_refused",
                    "A runtime-pack command runs in this computer's exec server, and this Gateway has none.",
                  ),
                )
              const servers = execServers.value
              return yield* Effect.acquireUseRelease(
                prepareLaunch(
                  request,
                  `plugin-cell:${input.principalFingerprint}:${call.requestId}`,
                  call.taskPlaceBinding,
                  true,
                ).pipe(Effect.withSpan("runtime_pack.prepare_launch")),
                (prepared) =>
                  Effect.acquireUseRelease(
                    acquireCommandServer(servers).pipe(
                      Effect.mapError((cause) =>
                        brokerError(
                          "spawn_failed",
                          "This computer's exec server could not start.",
                          cause,
                        ),
                      ),
                    ),
                    (shared) =>
                      confinedChildOnce({
                        child: prepared.child,
                        server: shared.server,
                        fileSystem,
                        payload,
                        timeoutMs: request.timeoutMs,
                      }).pipe(
                        Effect.withSpan("runtime_pack.run_child"),
                        Effect.tapError((error) =>
                          error.code === "spawn_failed"
                            ? retireCommandServer(shared)
                            : Effect.void,
                        ),
                      ),
                    releaseCommandServer,
                  ),
                (prepared) =>
                  prepared.release.pipe(
                    Effect.withSpan("runtime_pack.release_launch"),
                  ),
              )
            }
            case "writeSession": {
              const request = yield* Schema.decodeUnknownEffect(
                SessionWriteSchema,
                { onExcessProperty: "error" },
              )(call.request)
              const session = yield* requireSession(request.sessionId)
              const payload = canonicalBase64(request.payloadBase64)
              if (!payload) {
                return yield* Effect.fail(
                  brokerError(
                    "invalid_request",
                    "Runtime-pack session input must be canonical base64.",
                  ),
                )
              }
              yield* writeRuntimePackSessionInput(
                session,
                payload,
                request.end === true,
              )
              return undefined
            }
            case "pollSession": {
              const request = yield* Schema.decodeUnknownEffect(
                SessionPollSchema,
                { onExcessProperty: "error" },
              )(call.request)
              const session = yield* requireSession(request.sessionId)
              acknowledgeSessionFrames(session, request.afterSequence)
              if (request.waitMs !== undefined && request.waitMs > 0)
                yield* awaitSessionChange(session, request.waitMs)
              return readRuntimePackSession(session, request.afterSequence)
            }
            case "signalSession": {
              const request = yield* Schema.decodeUnknownEffect(
                SessionSignalSchema,
                { onExcessProperty: "error" },
              )(call.request)
              const session = yield* requireSession(request.sessionId)
              if (session.status !== "running") return undefined
              yield* session.process.stop.pipe(
                Effect.catch((cause) =>
                  Deferred.await(session.closed).pipe(
                    Effect.timeoutOption(sessionEndAfterUndeliveredSignal),
                    Effect.flatMap((ended) =>
                      Option.isSome(ended)
                        ? Effect.void
                        : Effect.fail(
                            brokerError(
                              "spawn_failed",
                              `Runtime-pack session ${request.signal} could not be delivered.`,
                              cause,
                            ),
                          ),
                    ),
                  ),
                ),
              )
              return undefined
            }
            case "closeSession": {
              const request = yield* Schema.decodeUnknownEffect(
                SessionCloseSchema,
                { onExcessProperty: "error" },
              )(call.request)
              const session = yield* requireSession(request.sessionId)
              yield* stopSession(session)
              sessions.delete(request.sessionId)
              return undefined
            }
            case "locate": {
              const request = yield* Schema.decodeUnknownEffect(LocateSchema, {
                onExcessProperty: "error",
              })(call.request)
              const pack = yield* requirePack(request.grantRef)
              if (!input.operationLease)
                return yield* Effect.fail(
                  brokerError(
                    "grant_refused",
                    "This runtime-pack lease cannot locate an entrypoint for an Attempt.",
                  ),
                )
              const operationLease = input.operationLease
              const locateKey = heldKey(request.grantRef, call.taskPlaceBinding)
              return yield* redeeming.withPermit(
                Effect.gen(function* () {
                  if (closed)
                    return yield* Effect.fail(
                      brokerError(
                        "grant_refused",
                        "Runtime-pack broker is closed.",
                      ),
                    )
                  const known = located.get(locateKey)
                  if (known)
                    return { path: known.path, environment: known.environment }
                  const redeemed = yield* operationLease
                    .redeem({
                      grantRef: pack.grantRef,
                      redemptionId: `plugin-cell:${input.principalFingerprint}:locate:${pack.grantRef}`,
                      taskPlaceBinding: call.taskPlaceBinding,
                    })
                    .pipe(
                      Effect.mapError((cause) =>
                        brokerError("grant_refused", cause.message, cause),
                      ),
                    )
                  if (closed) {
                    yield* redeemed.release.pipe(Effect.ignore)
                    return yield* Effect.fail(
                      brokerError(
                        "grant_refused",
                        "Runtime-pack broker closed during locate.",
                      ),
                    )
                  }
                  located.set(locateKey, {
                    path: redeemed.command,
                    environment: redeemed.environment,
                    release: redeemed.release,
                  })
                  return {
                    path: redeemed.command,
                    environment: redeemed.environment,
                  }
                }),
              )
            }
            default:
              return yield* Effect.fail(
                brokerError(
                  "invalid_request",
                  `Runtime-pack host operation ${call.operation} is not enrolled.`,
                ),
              )
          }
        })
        return yield* decodeRunnerHostRuntimePackOperationResult(
          operation,
          result,
        )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof RuntimePackPluginCellBrokerError
            ? cause
            : brokerError(
                "invalid_request",
                "Runtime-pack plugin-cell request failed strict validation.",
                cause,
              ),
        ),
      )

    const broker: RuntimePackPluginCellBrokerApi = {
      grants,
      projectEntrypoint: (request) =>
        Effect.gen(function* () {
          if (closed || !input.operationLease)
            return yield* Effect.fail(
              brokerError(
                "grant_refused",
                "This runtime-pack lease cannot project an executable into an Attempt.",
              ),
            )
          yield* requirePack(request.grantRef)
          if (validateAuthority) yield* validateAuthority
          return yield* input.operationLease
            .redeem(request)
            .pipe(
              Effect.mapError((cause) =>
                brokerError("grant_refused", cause.message, cause),
              ),
            )
        }),
      handle,
      releaseHeld,
      closeAll: Effect.sync(() => {
        closed = true
        return [...sessions.values()]
      }).pipe(
        Effect.flatMap((active) =>
          Effect.forEach(active, stopSession, {
            concurrency: "unbounded",
            discard: true,
          }),
        ),
        Effect.ensuring(Scope.close(sessionScope, Exit.void)),
        Effect.ensuring(Effect.sync(() => sessions.clear())),
        Effect.ensuring(
          redeeming.withPermit(
            Effect.suspend(() => {
              const entries = [...located.values()]
              located.clear()
              return Effect.forEach(
                entries,
                (entry) => entry.release.pipe(Effect.ignore),
                { discard: true },
              )
            }),
          ),
        ),
        Effect.ensuring(releaseHeld),
      ),
    }
    return broker
  })
}
