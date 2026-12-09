import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { RunnerRuntimePackGrantProjectionListSchema } from "@outer/invocation-runtime-protocol"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { spawn } from "@outer/process-environment/native"
import { admitRuntimePackChildEnvironment } from "@outer/process-environment/runtime-pack-child"
import {
  type ProcessorHarnessChild,
  type ProcessorHarnessChildSignal,
  ProcessorHarnessRuntimePackError,
  type ProcessorHarnessRuntimePackResolution,
  type ProcessorHarnessRuntimePackResolveInput,
  ProcessorHarnessRuntimePackResolveInputSchema,
  type ProcessorHarnessRuntimePacks,
  type ProcessorHarnessSpawnInput,
  ProcessorHarnessSpawnInputSchema,
} from "@outer/processor/harness-runtime"
import type { RuntimePackAttemptGrantProjection } from "@outer/gate/contracts/runtime-packs"
import { refuseRealHarnessHome } from "@outer/services/execution-host"
import { RunnerHostRuntimePackLocateResultSchema } from "@outer/services/sandbox/runner"
import type {
  RunnerHostRuntimePackCallResult,
  SandboxRunInput,
} from "@outer/services/sandbox"
import {
  TASK_FOLDER_VARIABLE,
  WITH_TASK_FOLDER_VARIABLE,
  withTaskFolderOf,
} from "@outer/invocation-runtime/host/native-harness-runtime"
import { executionTaskFolderOf } from "@outer/gate/contracts/space-folders"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, FileSystem, Layer, Path, Result, Schema } from "effect"

const ATTEMPT_API_ENVIRONMENT_NAMES = [
  "OUTER_API_CLIENT",
  "OUTER_API_PROCESS_CONTEXT",
  "OUTER_CLIENT_CONFIG",
] as const

type AttemptApiSession = Pick<
  SandboxRunInput,
  "attemptApiClient" | "sessionEnvironment"
> &
  Partial<
    Pick<
      SandboxRunInput,
      | "folderExecutionDirectory"
      | "placeFolderExecutionDirectory"
      | "runnerDirectories"
    >
  >

function taskFolderOfSession(session: AttemptApiSession) {
  const directory = session.folderExecutionDirectory
  return directory === undefined
    ? executionTaskFolderOf(session.placeFolderExecutionDirectory)?.taskFolder
    : (executionTaskFolderOf(directory)?.taskFolder ??
        session.runnerDirectories?.workspacePrimaryDir)
}

function taskFolderEnvironment(session: AttemptApiSession) {
  const environment: Record<string, string> = {}
  const taskFolder = taskFolderOfSession(session)
  if (taskFolder !== undefined) environment[TASK_FOLDER_VARIABLE] = taskFolder
  const withFolder = withTaskFolderOf({
    folderExecutionDirectory:
      session.folderExecutionDirectory ?? session.placeFolderExecutionDirectory,
  })?.folder
  if (withFolder !== undefined)
    environment[WITH_TASK_FOLDER_VARIABLE] = withFolder
  return environment
}

export function attemptApiEnvironmentOf(
  session: AttemptApiSession | undefined,
): Readonly<Record<string, string>> {
  const inherited = Object.fromEntries(
    ATTEMPT_API_ENVIRONMENT_NAMES.flatMap((name) => {
      const value = session?.sessionEnvironment?.[name] ?? process.env[name]
      return value === undefined || value === "" ? [] : [[name, value] as const]
    }),
  )
  const joined =
    session === undefined
      ? inherited
      : { ...inherited, ...taskFolderEnvironment(session) }
  const client = session?.attemptApiClient
  return client === undefined
    ? joined
    : {
        ...joined,
        OUTER_API_CLIENT: client.command,
        OUTER_API_PROCESS_CONTEXT: client.context,
      }
}

const AttemptApiContextSchema = Schema.fromJsonString(
  Schema.Struct({ connectionFile: Schema.NonEmptyString }),
)
const AttemptApiConnectionSchema = Schema.fromJsonString(
  Schema.Struct({
    broker: Schema.optional(
      Schema.Struct({ apiSocket: Schema.optional(Schema.NonEmptyString) }),
    ),
  }),
)

export function attemptApiSocket(
  environment: Readonly<Record<string, string>>,
): Effect.Effect<{
  readonly apiSocket?: string
}> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const context = environment.OUTER_API_PROCESS_CONTEXT
    const connectionFile = context
      ? (yield* fileSystem
          .readFileString(context)
          .pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(AttemptApiContextSchema)),
          )).connectionFile
      : environment.OUTER_CLIENT_CONFIG
    if (!connectionFile) return {}
    const connection = yield* fileSystem
      .readFileString(connectionFile)
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(AttemptApiConnectionSchema)),
      )
    const apiSocket = connection.broker?.apiSocket
    return apiSocket === undefined ? {} : { apiSocket }
  }).pipe(
    Effect.orElseSucceed(() => ({})),
    Effect.provide(BunFileSystem.layer),
  )
}

type HarnessRuntimePackCall = (payload: {
  readonly requestId: string
  readonly operation: "describe" | "locate"
  readonly request: unknown
}) => Promise<RunnerHostRuntimePackCallResult>

type RuntimePackBinding = NonNullable<SandboxRunInput["runtimePackBinding"]>

type HarnessChildExit = {
  readonly code: number | null
  readonly signal: ProcessorHarnessChildSignal | null
  readonly failure?: ProcessorHarnessRuntimePackError
}

export type HarnessPackLaunch = {
  readonly packId: string
  readonly entrypoint: string
  readonly executable: string
  readonly environment: Readonly<Record<string, string>>
  readonly workingDirectory: string | undefined
}

export type HarnessPackSupply = {
  readonly resolve: (
    request: ProcessorHarnessRuntimePackResolveInput,
  ) => Effect.Effect<
    ProcessorHarnessRuntimePackResolution,
    ProcessorHarnessRuntimePackError
  >
  readonly launch: (
    request: Schema.Schema.Type<typeof ProcessorHarnessSpawnInputSchema>,
  ) => Effect.Effect<HarnessPackLaunch, ProcessorHarnessRuntimePackError>
  readonly locate?: (
    grantRef: string,
  ) => Effect.Effect<
    { readonly path: string },
    ProcessorHarnessRuntimePackError
  >
}

const harnessPackServices = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

function packError(
  code: ProcessorHarnessRuntimePackError["code"],
  message: string,
  cause?: unknown,
) {
  return new ProcessorHarnessRuntimePackError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

class EnvironmentHarnessChild
  extends EventEmitter
  implements ProcessorHarnessChild
{
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  killed = false
  exitCode: number | null = null
  #child: ChildProcessWithoutNullStreams | undefined
  #exit: HarnessChildExit | undefined
  #exitUnobserved = false
  #pendingError: Error | undefined
  #requestedSignal: ProcessorHarnessChildSignal | null = null

  constructor(input: {
    readonly launch: Effect.Effect<
      ChildProcessWithoutNullStreams,
      ProcessorHarnessRuntimePackError
    >
    readonly signal?: AbortSignal
  }) {
    super()
    this.on("newListener", (event: string | symbol) =>
      this.#replayTerminalState(event),
    )
    const abortSignal = input.signal
    if (abortSignal?.aborted) {
      this.killed = true
      this.#requestedSignal = "SIGTERM"
      queueMicrotask(() =>
        this.#settleUnstarted({ code: null, signal: "SIGTERM" }),
      )
      return
    }
    abortSignal?.addEventListener("abort", () => this.kill("SIGTERM"), {
      once: true,
    })
    void Effect.runPromise(Effect.result(input.launch)).then((launched) => {
      if (Result.isFailure(launched)) {
        this.#settleUnstarted({
          code: null,
          signal: this.#requestedSignal ?? "SIGKILL",
          failure: launched.failure,
        })
        return
      }
      const child = launched.success
      if (this.#requestedSignal !== null) {
        child.kill("SIGKILL")
        this.#settleUnstarted({ code: null, signal: this.#requestedSignal })
        return
      }
      this.#attach(child)
    })
  }

  #attach(child: ChildProcessWithoutNullStreams) {
    this.#child = child
    child.stdout.pipe(this.stdout)
    child.stderr.pipe(this.stderr)
    this.stdin.pipe(child.stdin)
    child.stdin.on("error", (error) => {
      if (!this.#exit) this.#reportError(error)
    })
    child.on("error", (cause) => {
      if (this.#exit) return
      const failure = packError(
        "spawn_failed",
        "The harness process could not start.",
        cause,
      )
      this.killed = true
      this.#reportError(failure)
      if (child.pid === undefined)
        this.#settleUnstarted({ code: null, signal: "SIGKILL" })
    })
    child.on("exit", (code, signal) => this.#finish({ code, signal }))
  }

  #replayTerminalState(event: string | symbol) {
    const pendingError = this.#pendingError
    if (event === "error" && pendingError) {
      this.#pendingError = undefined
      queueMicrotask(() => this.emit("error", pendingError))
    }
    const exit = this.#exit
    if (event === "exit" && exit && this.#exitUnobserved) {
      this.#exitUnobserved = false
      queueMicrotask(() => this.emit("exit", exit.code, exit.signal))
    }
  }

  #reportError(error: Error) {
    if (this.listenerCount("error") > 0) this.emit("error", error)
    else this.#pendingError ??= error
  }

  #settleUnstarted(exit: HarnessChildExit) {
    if (this.#exit) return
    this.stdout.end()
    this.stderr.end()
    this.#finish(exit)
  }

  #finish(exit: HarnessChildExit) {
    if (this.#exit) return
    this.#exit = exit
    this.exitCode = exit.code
    if (exit.failure) {
      this.killed = true
      this.#reportError(exit.failure)
    }
    this.#exitUnobserved = this.listenerCount("exit") === 0
    this.emit("exit", exit.code, exit.signal)
  }

  kill(signal: ProcessorHarnessChildSignal): boolean {
    if (this.#exit) return false
    this.killed = true
    this.#requestedSignal = signal
    return this.#child ? this.#child.kill(signal) : true
  }
}

function attemptApiNames(
  attemptApiEnvironment: Readonly<Record<string, string>>,
  basePath: string | undefined,
) {
  return Effect.map(Path.Path, (path): Readonly<Record<string, string>> => {
    const names = Object.fromEntries(
      ATTEMPT_API_ENVIRONMENT_NAMES.flatMap((name) => {
        const value = attemptApiEnvironment[name]
        return value === undefined ? [] : [[name, value] as const]
      }),
    )
    const client = names.OUTER_API_CLIENT
    return client === undefined
      ? names
      : {
          ...names,
          PATH:
            basePath === undefined
              ? path.dirname(client)
              : `${path.dirname(client)}:${basePath}`,
        }
  })
}

function makePlaceHarnessRuntimePacks(input: {
  readonly binding: RuntimePackBinding
  readonly supply: HarnessPackSupply
  readonly managedEnvironment?:
    | ReadonlyArray<{ readonly name: string; readonly value: string }>
    | undefined
  readonly attemptApiEnvironment: Readonly<Record<string, string>>
}): ProcessorHarnessRuntimePacks {
  const launch = (raw: Omit<ProcessorHarnessSpawnInput, "signal">) =>
    Effect.gen(function* () {
      const request = yield* Schema.decodeUnknownEffect(
        ProcessorHarnessSpawnInputSchema,
      )(raw, { onExcessProperty: "error" }).pipe(
        Effect.mapError((cause) =>
          packError(
            "invalid_request",
            "Harness runtime-pack spawn input is malformed.",
            cause,
          ),
        ),
      )
      if (!input.binding.opaqueExecutionGrantIds.includes(request.grantRef))
        return yield* Effect.fail(
          packError(
            "grant_unavailable",
            "Harness runtime-pack spawn names a grant this session preparation does not hold.",
          ),
        )
      const pack = yield* input.supply.launch(request)
      const declaration = input.binding.requirementPlan?.requirements.find(
        (requirement) =>
          requirement.packId === pack.packId &&
          requirement.entrypoint === pack.entrypoint,
      )?.environment
      const admission = yield* admitRuntimePackChildEnvironment({
        packId: pack.packId,
        entrypoint: pack.entrypoint,
        declaration,
        pluginEnvironment: Object.fromEntries(
          Object.entries(request.env).filter(
            (entry): entry is [string, string] => entry[1] !== undefined,
          ),
        ),
        managedEnvironment: Object.fromEntries(
          (input.managedEnvironment ?? []).map((entry) => [
            entry.name,
            entry.value,
          ]),
        ),
        hostEnvironment: {
          ...pack.environment,
          ...(declaration?.harness === true
            ? yield* attemptApiNames(
                input.attemptApiEnvironment,
                pack.environment.PATH,
              )
            : {}),
          OUTER_RUNTIME_PACK_RESOLUTION_SET_FINGERPRINT:
            input.binding.resolutionSetFingerprint,
          OUTER_RUNTIME_PACK_ID: pack.packId,
          OUTER_RUNTIME_PACK_ENTRYPOINT: pack.entrypoint,
        },
        custodyEnvironment: {},
        generatedSecrets: {},
        cellEgressEnvironment: {},
        ...(request.placeholderSlots
          ? { placeholderSlots: { ...request.placeholderSlots } }
          : {}),
      }).pipe(
        Effect.mapError((cause) =>
          packError("invalid_request", cause.message, cause),
        ),
      )
      const environment = yield* makeHostProcessEnvironment({
        purpose: "runtime_pack_child",
        launchDeclaration: admission.launchDeclaration,
        declaredNames: admission.declaredNames,
        hostCustody: admission.hostCustody,
      }).pipe(
        Effect.mapError((cause) =>
          packError("invalid_request", cause.message, cause),
        ),
      )
      yield* refuseRealHarnessHome({
        environment: Object.fromEntries(
          environment.entries.map((entry) => [entry.name, entry.value]),
        ),
        homeRequired: declaration?.harness === true,
        names: declaration?.homeIsolation?.names,
        privateDirectories: declaration?.homeIsolation?.privateDirectories,
      }).pipe(
        Effect.mapError((cause) =>
          packError("invalid_request", cause.message, cause),
        ),
      )
      return yield* Effect.try({
        try: () =>
          spawn(pack.executable, [...request.args], {
            ...(pack.workingDirectory === undefined
              ? {}
              : { cwd: pack.workingDirectory }),
            env: environment,
            stdio: ["pipe", "pipe", "pipe"],
          }),
        catch: (cause) =>
          packError(
            "spawn_failed",
            `Runtime pack ${pack.packId}:${pack.entrypoint} could not start.`,
            cause,
          ),
      })
    }).pipe(Effect.provide(harnessPackServices))
  const resolve = (raw: ProcessorHarnessRuntimePackResolveInput) =>
    Schema.decodeUnknownEffect(ProcessorHarnessRuntimePackResolveInputSchema)(
      raw,
    ).pipe(
      Effect.mapError((cause) =>
        packError(
          "invalid_request",
          "Harness runtime-pack resolution requires one pack id and entrypoint.",
          cause,
        ),
      ),
      Effect.flatMap(input.supply.resolve),
    )
  const locate = input.supply.locate
  return {
    resolve: (request) => Effect.runPromise(resolve(request)),
    ...(locate === undefined
      ? {}
      : {
          locate: ({ grantRef }: { readonly grantRef: string }) =>
            Effect.runPromise(locate(grantRef)),
        }),
    spawn: ({ signal, ...request }) =>
      new EnvironmentHarnessChild({
        launch: launch(request),
        ...(signal ? { signal } : {}),
      }),
  }
}

function packCall(
  call: HarnessRuntimePackCall,
  payload: Parameters<HarnessRuntimePackCall>[0],
) {
  return Effect.tryPromise({
    try: () => call(payload),
    catch: (cause) =>
      packError(
        "grant_unavailable",
        `Runtime-pack lease operation ${payload.operation} failed.`,
        cause,
      ),
  })
}

let requestSequence = 0
function requestId(operation: string) {
  requestSequence += 1
  return `harness-runtime-pack:${operation}:${Date.now().toString(36)}:${requestSequence}`
}

function leasedPacks(input: {
  readonly call: HarnessRuntimePackCall
  readonly binding: RuntimePackBinding
}): HarnessPackSupply {
  const binding = input.binding
  let described: ReadonlyArray<RuntimePackAttemptGrantProjection> | undefined
  const granted = Effect.suspend(() =>
    described !== undefined
      ? Effect.succeed(described)
      : packCall(input.call, {
          requestId: requestId("describe"),
          operation: "describe",
          request: {},
        }).pipe(
          Effect.flatMap((result) =>
            Schema.decodeUnknownEffect(
              RunnerRuntimePackGrantProjectionListSchema,
            )(result, { onExcessProperty: "error" }).pipe(
              Effect.mapError((cause) =>
                packError(
                  "grant_unavailable",
                  "The Gateway returned an invalid runtime-pack grant projection.",
                  cause,
                ),
              ),
            ),
          ),
          Effect.map((grants) =>
            grants.filter(
              (grant) =>
                binding.opaqueExecutionGrantIds.includes(grant.grantRef) &&
                grant.resolutionSetFingerprint ===
                  binding.resolutionSetFingerprint,
            ),
          ),
          Effect.tap((grants) =>
            Effect.sync(() => {
              described = grants
            }),
          ),
        ),
  )
  const located = (grantRef: string) =>
    packCall(input.call, {
      requestId: requestId("locate"),
      operation: "locate",
      request: { grantRef },
    }).pipe(
      Effect.flatMap((result) =>
        Schema.decodeUnknownEffect(RunnerHostRuntimePackLocateResultSchema)(
          result,
          { onExcessProperty: "error" },
        ).pipe(
          Effect.mapError((cause) =>
            packError(
              "grant_unavailable",
              "The Gateway returned an invalid runtime-pack location.",
              cause,
            ),
          ),
        ),
      ),
    )
  return {
    resolve: (request) =>
      Effect.gen(function* () {
        const matches = (yield* granted).filter(
          (grant) =>
            grant.packId === request.packId &&
            grant.entrypoint === request.entrypoint,
        )
        const grant = matches[0]
        if (matches.length > 1)
          return yield* Effect.fail(
            packError(
              "grant_ambiguous",
              `Runtime pack ${request.packId}:${request.entrypoint} has more than one grant in this session preparation.`,
            ),
          )
        if (!grant)
          return yield* Effect.fail(
            packError(
              "grant_unavailable",
              `Runtime pack ${request.packId}:${request.entrypoint} was not granted when this session was prepared.`,
            ),
          )
        if (!grant.supply)
          return yield* Effect.fail(
            packError(
              "grant_unavailable",
              `Runtime pack ${request.packId}:${request.entrypoint} has no attested supply mode and target.`,
            ),
          )
        return {
          packId: grant.packId,
          entrypoint: grant.entrypoint,
          version: grant.version,
          contentAddress: grant.contentAddress,
          target: grant.supply.target,
          source:
            grant.supply.mode === "ambient" ? "host_ambient" : "host_managed",
          grantRef: grant.grantRef,
        } satisfies ProcessorHarnessRuntimePackResolution
      }),
    launch: (request) =>
      Effect.gen(function* () {
        const grant = (yield* granted).find(
          (candidate) => candidate.grantRef === request.grantRef,
        )
        if (grant === undefined)
          return yield* Effect.fail(
            packError(
              "grant_unavailable",
              "Harness runtime-pack spawn names a grant the Gateway did not describe for this session.",
            ),
          )
        const location = yield* located(grant.grantRef)
        return {
          packId: grant.packId,
          entrypoint: grant.entrypoint,
          executable: location.path,
          environment: location.environment,
          workingDirectory: request.cwd,
        }
      }),
    locate: (grantRef) =>
      located(grantRef).pipe(Effect.map(({ path }) => ({ path }))),
  }
}

function unavailablePacks(
  code: ProcessorHarnessRuntimePackError["code"],
  message: string,
): ProcessorHarnessRuntimePacks {
  const refusal = () => packError(code, message)
  return {
    resolve: () => Promise.reject(refusal()),
    spawn: () =>
      new EnvironmentHarnessChild({ launch: Effect.fail(refusal()) }),
  }
}

export function makeHarnessRuntimePacks(input: {
  readonly callRuntimePack: HarnessRuntimePackCall
  readonly binding: SandboxRunInput["runtimePackBinding"]
  readonly managedEnvironment?:
    | ReadonlyArray<{ readonly name: string; readonly value: string }>
    | undefined
  readonly attemptApiEnvironment: Readonly<Record<string, string>>
}): ProcessorHarnessRuntimePacks {
  const binding = input.binding
  if (binding === undefined)
    return unavailablePacks(
      "grant_unavailable",
      "Harness runtime packs require the session runtime-pack binding.",
    )
  if (binding.supplyTarget?.kind === "place_guest")
    return unavailablePacks(
      "guest_runtime_unavailable",
      "A harness runs on its Space's manager computer, outside every environment, so it takes no runtime packs installed inside one.",
    )
  return makePlaceHarnessRuntimePacks({
    binding,
    supply: leasedPacks({ call: input.callRuntimePack, binding }),
    attemptApiEnvironment: input.attemptApiEnvironment,
    managedEnvironment: input.managedEnvironment,
  })
}
