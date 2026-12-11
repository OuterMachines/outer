import type { PluginDataCall } from "@outer/authoring/plugin-data"
import { recheckPluginSetup } from "#outer/fleet/plugin-setup-rechecks"
import { PRESENTATION_HOST_BUNDLE_ENTRY } from "@outer/authoring/presentation-contribution"
import {
  pluginLoadDeadlineText,
  underPluginLoadDeadline,
} from "@outer/authoring/plugin-load-policy"
import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  RUNTIME_EXECUTABLE_HOST_ARTIFACT_ADDRESSES,
  RuntimeExecutable,
  runtimeExecutableInternalModePermission,
  spawnRuntimeExecutableInternalLaunchPlan,
} from "@outer/services/runtime-executable"
import {
  type Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Effect,
  Exit,
  FiberSet,
  Layer,
  Option,
  Queue,
  Result,
  Scope,
  Stream,
} from "effect"
import type { ChildProcessHandle } from "effect/process/ChildProcessSpawner"
import type { ProductDistribution } from "#outer/distribution/product-distribution"
import type { ExecutionCellResourceSample } from "#outer/execution-cells/manager"
import { runtimeExecutablePlatformLayer } from "#outer/runtime-executable/platform"
import {
  decodeWellFormedPluginHostToGatewayFrame,
  encodeGatewayToPluginHostFrame,
  type GatewayToPluginHostFrame,
  type PluginHostAdapter,
  type PluginHostError,
  pluginHostError,
  PLUGIN_HOST_PROTOCOL_VERSION,
  type PluginHostSourceDefinition,
  type PluginHostTarget,
  type PluginHostToGatewayFrame,
  pluginHostFrameReader,
} from "#outer/runtime/services/plugin-runtime/plugin-host-protocol"
import {
  PluginRuntimeLogger,
  PluginRuntimeLoggerLive,
} from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"
import {
  childExit,
  describeChildExit,
} from "@outer/process-environment/process-group"
import { sampleProcessResources } from "@outer/process-environment/process-sample"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"

const HOST_STOP_GRACE = "5 seconds"
const PLACE_DRIVER_CLOSE_BOUND = "20 seconds"
const SAMPLE_REUSE = "1 second"
const SHARED_PROCESS_KEY = "product-plugins"
const SHARED_PROCESS_LABEL = "product plugins"
const DESCRIPTOR_ENVIRONMENT_NAME = /^[A-Z][A-Z0-9_]*$/u
const ALLOWED_HOST_ENVIRONMENT_NAMES = new Set([
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "TZ",
  "TERM",
  "TERM_PROGRAM",
  "DEVELOPER_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "OUTER_RUNTIME_ROOT",
  "OUTER_SHARED_DATA_DIR",
  "OUTER_SHARED_STORE_DIR",
  "OUTER_SHARED_WORKSPACES_DIR",
  "OUTER_GATEWAY_HOST",
  "OUTER_GATEWAY_PORT",
  "OUTER_GATEWAY_URL",
  "OUTER_GATEWAY",
  "OUTER_IMESSAGE_USER_DATA_DIR",
  "OUTER_IMESSAGE_DB_PATH",
  "OUTER_IMESSAGE_FULL_DISK_ACCESS_TARGET",
  "OUTER_IMESSAGE_DEBUG_INBOUND",
  "OUTER_CHANNEL_DEBUG_LOGS",
])
const ALLOWED_HOST_ENVIRONMENT_PREFIXES = ["LC_", "OUTER_DEBUG_"] as const

export class PluginHostLoadFailed extends Data.TaggedError(
  "PluginHostLoadFailed",
)<{
  readonly pluginId: string
  readonly message: string
  readonly file?: string
}> {}

export class PluginHostEnded extends Data.TaggedError("PluginHostEnded")<{
  readonly pluginId: string
  readonly processId: number
  readonly requested: boolean
  readonly message: string
}> {}

export class PluginHostCallFailed extends Data.TaggedError(
  "PluginHostCallFailed",
)<{
  readonly code: string
  readonly message: string
  readonly data: GatewayRecord
}> {}

export type PluginHostPlacement = "shared" | "own"

export type PluginHostCallOutcome =
  | { readonly ok: true; readonly result: GatewayUnknownValue }
  | { readonly ok: false; readonly error: PluginHostError }

export type PluginHostInstanceHandlers = {
  readonly streamFrame: (frame: GatewayUnknownValue) => void
  readonly hostCall: (
    request: GatewayUnknownValue,
  ) => Effect.Effect<PluginHostCallOutcome>
  readonly ended: (reason: PluginHostEnded) => Effect.Effect<void>
}

export type PluginHostInstance = {
  readonly request: (
    request: GatewayUnknownValue,
    data?: PluginDataCall,
  ) => Effect.Effect<GatewayUnknownValue, PluginHostCallFailed>
  readonly close: (reason: string) => Effect.Effect<void>
}

export type PluginHostCallbacks = Readonly<
  Record<
    string,
    (args: GatewayUnknownValue) => Effect.Effect<GatewayUnknownValue, Error>
  >
>

export type PluginHostByteStream = {
  readonly write: (chunk: Uint8Array) => Effect.Effect<void>
  readonly end: Effect.Effect<void>
  readonly received: Stream.Stream<Uint8Array, PluginHostCallFailed>
}

export type PluginHostAdapterHandle = {
  readonly call: (input: {
    readonly method: string
    readonly args: GatewayUnknownValue
    readonly callbacks?: PluginHostCallbacks
    readonly signal?: AbortSignal
  }) => Effect.Effect<GatewayUnknownValue, PluginHostCallFailed>
  readonly byteStream: (
    streamId: string,
  ) => Effect.Effect<PluginHostByteStream, never, Scope.Scope>
  readonly close: Effect.Effect<void>
}

export type PluginHost = {
  readonly processId: number
  readonly processTitle: string
  readonly source: PluginHostSourceDefinition | undefined
  readonly open: (
    handlers: PluginHostInstanceHandlers,
  ) => Effect.Effect<PluginHostInstance, PluginHostCallFailed>
  readonly sample: Effect.Effect<ExecutionCellResourceSample, Error>
  readonly end: (reason: PluginHostEnded) => Effect.Effect<void>
}

export const PluginAnswerTextRepaired = Context.Reference<
  (characters: number) => Effect.Effect<void>
>("@outer/distro/PluginAnswerTextRepaired", {
  defaultValue: () => () => Effect.void,
})

type PendingCall = {
  readonly settled: Deferred.Deferred<GatewayUnknownValue, PluginHostCallFailed>
  readonly data: PluginDataCall | undefined
  readonly callbacks: PluginHostCallbacks
  readonly textRepaired: (characters: number) => Effect.Effect<void>
}

type HostedInstance = {
  readonly handlers: PluginHostInstanceHandlers
  readonly opened: Deferred.Deferred<void, PluginHostCallFailed>
  readonly closed: Deferred.Deferred<void>
}

type HostProcess = {
  readonly processKey: string
  readonly label: string
  readonly placement: PluginHostPlacement
  readonly processId: number
  readonly processTitle: string
  readonly ended: Deferred.Deferred<PluginHostEnded>
  readonly loadModule: (input: {
    readonly moduleId: string
    readonly pluginId: string
    readonly target: PluginHostTarget
  }) => Effect.Effect<
    PluginHostSourceDefinition | undefined,
    PluginHostLoadFailed
  >
  readonly open: (
    moduleId: string,
    handlers: PluginHostInstanceHandlers,
  ) => Effect.Effect<PluginHostInstance, PluginHostCallFailed>
  readonly openAdapter: (
    adapter: PluginHostAdapter,
  ) => Effect.Effect<PluginHostAdapterHandle, PluginHostCallFailed>
  readonly sample: Effect.Effect<ExecutionCellResourceSample, Error>
  readonly end: (reason: PluginHostEnded) => Effect.Effect<void>
  readonly instanceCount: () => number
}

const globalScope = Scope.makeUnsafe()
const platform = Effect.runSync(
  Effect.cached(
    Layer.build(runtimeExecutablePlatformLayer).pipe(
      Scope.provide(globalScope),
    ),
  ),
)
const processes = new Map<
  string,
  Deferred.Deferred<HostProcess, PluginHostLoadFailed>
>()
const runningProcesses = new Map<string, HostProcess>()
const newestOwnProcesses = new Map<string, string>()

function hostEnvironment(label: string) {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).flatMap(([name, value]) =>
        value !== undefined &&
        DESCRIPTOR_ENVIRONMENT_NAME.test(name) &&
        (ALLOWED_HOST_ENVIRONMENT_NAMES.has(name) ||
          ALLOWED_HOST_ENVIRONMENT_PREFIXES.some((prefix) =>
            name.startsWith(prefix),
          ))
          ? [[name, value]]
          : [],
      ),
    ),
    OUTER_PROCESS_TITLE: `Outer Plugin ${label}`,
  }
}

function failureData(error: PluginHostError): GatewayRecord {
  return typeof error.data === "object" &&
    error.data !== null &&
    !Array.isArray(error.data)
    ? Object.fromEntries(Object.entries(error.data))
    : { message: error.message }
}

function settledOutcome(
  frame: Extract<PluginHostToGatewayFrame, { readonly kind: "response" }>,
): Exit.Exit<GatewayUnknownValue, PluginHostCallFailed> {
  return frame.ok
    ? Exit.succeed(frame.result)
    : Exit.fail(
        new PluginHostCallFailed({
          code: frame.error.code ?? "PLUGIN_CALL_FAILED",
          message: frame.error.message,
          data: failureData(frame.error),
        }),
      )
}

function endedCallFailure(reason: PluginHostEnded) {
  return new PluginHostCallFailed({
    code: "PLUGIN_PROCESS_ENDED",
    message: reason.message,
    data: {
      pluginId: reason.pluginId,
      processId: reason.processId,
      requested: reason.requested,
    },
  })
}

function spawnHost(input: {
  readonly label: string
  readonly scope: Scope.Scope
}) {
  return Effect.flatMap(platform, (context) =>
    Effect.gen(function* () {
      const runtimeExecutable = yield* RuntimeExecutable
      const environmentProjection =
        yield* runtimeExecutable.environmentProjection("managed_app")
      const artifact = RUNTIME_EXECUTABLE_HOST_ARTIFACT_ADDRESSES["plugin-host"]
      const plan = yield* runtimeExecutable.internalLaunchPlan(
        "plugin-host",
        artifact,
        { cwd: process.cwd(), environmentProjection },
      )
      const launchId = crypto.randomUUID()
      return yield* spawnRuntimeExecutableInternalLaunchPlan({
        plan,
        authority: { kind: "gateway" },
        grant: {
          grantId: `plugin-host:${input.label}:${launchId}`,
          permissions: [runtimeExecutableInternalModePermission("plugin-host")],
          reaches: [{ kind: "artifact", contentAddress: artifact }],
        },
        cancellation: {
          cancellationId: `plugin-host:${input.label}:${launchId}`,
          deadlineEpochMs: null,
        },
        execution: {
          kind: "builtin",
          environment: hostEnvironment(input.label),
        },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        forceKillAfter: HOST_STOP_GRACE,
      }).pipe(Scope.provide(input.scope))
    }).pipe(Effect.provide(context)),
  )
}

function startProcess(input: {
  readonly processKey: string
  readonly label: string
  readonly placement: PluginHostPlacement
}) {
  return Effect.gen(function* () {
    const logger = yield* PluginRuntimeLogger
    const spawnedAt = yield* Clock.currentTimeMillis
    const scope = yield* Scope.fork(globalScope)
    const handle: ChildProcessHandle = yield* spawnHost({
      label: input.label,
      scope,
    }).pipe(
      Effect.onError(() => Scope.close(scope, Exit.void)),
      Effect.mapError(
        (cause) =>
          new PluginHostLoadFailed({
            pluginId: input.label,
            message: `its process could not start: ${messageFromUnknown(cause)}`,
          }),
      ),
    )
    const processId = Number(handle.pid)
    const processTitle = `Outer Plugin ${input.label}`
    yield* logger.info({
      phase: "host.spawn",
      pluginId: input.label,
      pid: processId,
      processTitle,
      durationMs: (yield* Clock.currentTimeMillis) - spawnedAt,
    })
    const fibers = yield* FiberSet.make().pipe(Scope.provide(scope))
    const outbound = yield* Queue.unbounded<Uint8Array>()
    const ended = yield* Deferred.make<PluginHostEnded>()
    const modules = new Map<
      string,
      Deferred.Deferred<
        PluginHostSourceDefinition | undefined,
        PluginHostLoadFailed
      >
    >()
    const calls = new Map<string, PendingCall>()
    const instances = new Map<string, HostedInstance>()
    const placeDrivers = new Set<string>()
    const adaptersClosing = new Map<string, Deferred.Deferred<void>>()
    const adapters = new Map<
      string,
      Deferred.Deferred<void, PluginHostCallFailed>
    >()
    const byteStreams = new Map<
      string,
      Queue.Queue<Uint8Array, PluginHostCallFailed | Cause.Done>
    >()
    let endRequested: PluginHostEnded | null = null
    let sequence = 0
    const nextId = (prefix: string) => {
      sequence += 1
      return `${prefix}${sequence}`
    }
    const write = (frame: GatewayToPluginHostFrame) =>
      Effect.try({
        try: () => encodeGatewayToPluginHostFrame(frame),
        catch: (cause) =>
          new PluginHostCallFailed({
            code: "PLUGIN_CALL_FAILED",
            message: `Outer could not send ${input.label} a value it cannot write as JSON: ${messageFromUnknown(cause)}`,
            data: { pluginId: input.label },
          }),
      }).pipe(
        Effect.flatMap((line) => Queue.offer(outbound, line)),
        Effect.asVoid,
      )
    const answer = (
      settled: GatewayToPluginHostFrame,
      unsent: (error: PluginHostError) => GatewayToPluginHostFrame,
    ) =>
      write(settled).pipe(
        Effect.catch((failure) =>
          write(unsent({ message: failure.message })).pipe(Effect.ignore),
        ),
      )
    const runFiber = <A, E>(effect: Effect.Effect<A, E>) =>
      FiberSet.run(fibers, effect).pipe(Effect.asVoid)
    const isRunning = Effect.map(Deferred.isDone(ended), (done) => !done)

    const answerSettled = (
      kind: "data_result" | "callback_result",
      id: string,
      outcome: Exit.Exit<GatewayUnknownValue, PluginHostError>,
    ) => {
      const failed = (error: PluginHostError): GatewayToPluginHostFrame =>
        kind === "data_result"
          ? { kind, dataCallId: id, ok: false, error }
          : { kind, callbackId: id, ok: false, error }
      if (Exit.isFailure(outcome))
        return answer(
          failed(
            Option.getOrElse(Exit.findErrorOption(outcome), () =>
              pluginHostError(new Error("The call was stopped.")),
            ),
          ),
          failed,
        )
      return answer(
        kind === "data_result"
          ? { kind, dataCallId: id, ok: true, result: outcome.value }
          : { kind, callbackId: id, ok: true, result: outcome.value },
        failed,
      )
    }

    const dispatch = (frame: PluginHostToGatewayFrame) =>
      Effect.gen(function* () {
        switch (frame.kind) {
          case "loaded": {
            const loading = modules.get(frame.moduleId)
            if (loading) yield* Deferred.succeed(loading, frame.source)
            return
          }
          case "load_failed": {
            const loading = modules.get(frame.moduleId)
            if (loading)
              yield* Deferred.fail(
                loading,
                new PluginHostLoadFailed({
                  pluginId: input.label,
                  message: frame.message,
                  ...(frame.file === undefined ? {} : { file: frame.file }),
                }),
              )
            return
          }
          case "opened": {
            const instance = instances.get(frame.instanceId)
            if (instance) yield* Deferred.succeed(instance.opened, undefined)
            return
          }
          case "open_failed": {
            const instance = instances.get(frame.instanceId)
            instances.delete(frame.instanceId)
            if (instance)
              yield* Deferred.fail(
                instance.opened,
                new PluginHostCallFailed({
                  code: "PLUGIN_OPEN_FAILED",
                  message: frame.message,
                  data: { pluginId: input.label },
                }),
              )
            return
          }
          case "response": {
            const call = calls.get(frame.callId)
            calls.delete(frame.callId)
            if (call) yield* Deferred.done(call.settled, settledOutcome(frame))
            return
          }
          case "stream_frame":
            instances.get(frame.instanceId)?.handlers.streamFrame(frame.frame)
            return
          case "host_call": {
            const instance = instances.get(frame.instanceId)
            const hostCallId = frame.hostCallId
            yield* runFiber(
              (instance === undefined
                ? Effect.succeed<PluginHostCallOutcome>({
                    ok: false,
                    error: { message: "The plugin instance is closed." },
                  })
                : instance.handlers.hostCall(frame.request)
              ).pipe(
                Effect.flatMap((outcome) =>
                  answer(
                    outcome.ok
                      ? {
                          kind: "host_result",
                          hostCallId,
                          ok: true,
                          result: outcome.result,
                        }
                      : {
                          kind: "host_result",
                          hostCallId,
                          ok: false,
                          error: outcome.error,
                        },
                    (error) => ({
                      kind: "host_result",
                      hostCallId,
                      ok: false,
                      error,
                    }),
                  ),
                ),
              ),
            )
            return
          }
          case "data_call": {
            const data = calls.get(frame.callId)?.data
            const dataCallId = frame.dataCallId
            yield* runFiber(
              (data === undefined
                ? Effect.fail(new Error("The plugin call has no data access."))
                : Effect.tryPromise({
                    try: () => data(frame.operation, frame.input),
                    catch: (cause) => cause,
                  })
              ).pipe(
                Effect.mapError(pluginHostError),
                Effect.exit,
                Effect.flatMap((outcome) =>
                  answerSettled("data_result", dataCallId, outcome),
                ),
              ),
            )
            return
          }
          case "callback": {
            const callback = calls.get(frame.callId)?.callbacks[frame.name]
            const callbackId = frame.callbackId
            yield* runFiber(
              (callback === undefined
                ? Effect.fail(
                    new Error(`The call offers no callback ${frame.name}.`),
                  )
                : callback(frame.args)
              ).pipe(
                Effect.mapError(pluginHostError),
                Effect.exit,
                Effect.flatMap((outcome) =>
                  answerSettled("callback_result", callbackId, outcome),
                ),
              ),
            )
            return
          }
          case "closed": {
            const instance = instances.get(frame.instanceId)
            if (instance) yield* Deferred.succeed(instance.closed, undefined)
            return
          }
          case "adapter_closed": {
            const closing = adaptersClosing.get(frame.adapterId)
            adaptersClosing.delete(frame.adapterId)
            if (closing) yield* Deferred.succeed(closing, undefined)
            return
          }
          case "adapter_opened": {
            const opening = adapters.get(frame.adapterId)
            if (opening) yield* Deferred.succeed(opening, undefined)
            return
          }
          case "adapter_open_failed": {
            const opening = adapters.get(frame.adapterId)
            adapters.delete(frame.adapterId)
            placeDrivers.delete(frame.adapterId)
            if (opening)
              yield* Deferred.fail(
                opening,
                new PluginHostCallFailed({
                  code: "PLUGIN_OPEN_FAILED",
                  message: frame.message,
                  data: { pluginId: input.label },
                }),
              )
            return
          }
          case "byte_data": {
            const stream = byteStreams.get(frame.streamId)
            if (stream)
              yield* Queue.offer(
                stream,
                new Uint8Array(Buffer.from(frame.data, "base64")),
              )
            return
          }
          case "byte_end": {
            const stream = byteStreams.get(frame.streamId)
            byteStreams.delete(frame.streamId)
            if (stream === undefined) return
            if (frame.error === undefined) yield* Queue.end(stream)
            else
              yield* Queue.fail(
                stream,
                new PluginHostCallFailed({
                  code: "PLUGIN_STREAM_FAILED",
                  message: frame.error,
                  data: { pluginId: input.label },
                }),
              )
            return
          }
          case "stray_error":
            yield* logger.error({
              phase: "plugin.stray_error",
              pluginId: input.label,
              pid: processId,
              errorCode: frame.errorCode,
              errorMessage: `${input.label} raised an error nothing handled, and its process kept serving: ${frame.message}`,
            })
            return
        }
      })

    const textRepaired = (
      frame: PluginHostToGatewayFrame,
      characters: number,
    ) =>
      Effect.gen(function* () {
        const callId = "callId" in frame ? frame.callId : undefined
        yield* logger.warn({
          phase: "protocol.decode",
          pluginId: input.label,
          pid: processId,
          method: frame.kind,
          ...(callId === undefined ? {} : { requestId: callId }),
          message: `Text from plugin "${input.label}"'s process held ${characters === 1 ? "a lone UTF-16 surrogate" : `${characters} lone UTF-16 surrogates`}, which ${characters === 1 ? "is" : "are"} not valid Unicode, and each was replaced with U+FFFD.`,
        })
        const call = callId === undefined ? undefined : calls.get(callId)
        if (call !== undefined) yield* call.textRepaired(characters)
      })

    const end = (reason: PluginHostEnded) =>
      Effect.gen(function* () {
        if (!(yield* isRunning)) return
        endRequested ??= reason
        yield* handle
          .kill({ killSignal: "SIGKILL" })
          .pipe(Effect.ignore, Effect.timeout(HOST_STOP_GRACE), Effect.ignore)
      })

    const frames = pluginHostFrameReader()
    yield* Stream.fromQueue(outbound).pipe(
      Stream.run(handle.stdin),
      Effect.ignore,
      Effect.forkIn(scope),
    )
    yield* handle.stdout.pipe(
      Stream.runForEach((chunk) =>
        Result.match(frames.push(chunk), {
          onFailure: (failure) =>
            Effect.fail(
              new PluginHostEnded({
                pluginId: input.label,
                processId,
                requested: false,
                message: `Plugin "${input.label}"'s process ${processId} wrote to its channel what Outer cannot read as frames (${failure.message}), so it was ended; Outer starts a fresh one on its next call.`,
              }),
            ),
          onSuccess: (received) =>
            Effect.forEach(
              received,
              (frame) =>
                Result.match(
                  decodeWellFormedPluginHostToGatewayFrame(frame.payload),
                  {
                    onFailure: (failure) =>
                      Effect.sync(() =>
                        process.stderr.write(
                          `[plugin ${input.label}] ${failure.message}\n`,
                        ),
                      ),
                    onSuccess: (decoded) =>
                      decoded.repairedCharacters === 0
                        ? dispatch(decoded.frame)
                        : textRepaired(
                            decoded.frame,
                            decoded.repairedCharacters,
                          ).pipe(Effect.andThen(dispatch(decoded.frame))),
                  },
                ),
              { discard: true },
            ),
        }),
      ),
      Effect.catchTag("PluginHostEnded", (reason) => end(reason)),
      Effect.ignore,
      Effect.forkIn(scope),
    )
    yield* handle.stderr.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) =>
        Effect.sync(() =>
          process.stderr.write(`[plugin ${input.label}] ${line}\n`),
        ),
      ),
      Effect.ignore,
      Effect.forkIn(scope),
    )

    const endIfReplaced = Effect.gen(function* () {
      if (
        input.placement === "own" &&
        instances.size + placeDrivers.size === 0 &&
        newestOwnProcesses.get(input.label) !== input.processKey
      )
        yield* end(
          new PluginHostEnded({
            pluginId: input.label,
            processId,
            requested: true,
            message: `Plugin "${input.label}"'s process ${processId} ended because a newer build of the plugin replaced it.`,
          }),
        )
    })

    yield* childExit(handle).pipe(
      Effect.flatMap((exit) =>
        Effect.gen(function* () {
          const reason =
            endRequested ??
            new PluginHostEnded({
              pluginId: input.label,
              processId,
              requested: false,
              message: `Plugin "${input.label}"'s process ${processId} ended unexpectedly: it ${describeChildExit(exit)}.`,
            })
          yield* Deferred.succeed(ended, reason)
          yield* logger.info({
            phase: "host.exit",
            pluginId: input.label,
            pid: processId,
            processTitle,
            message: reason.message,
          })
          const failure = endedCallFailure(reason)
          for (const loading of modules.values())
            yield* Deferred.fail(
              loading,
              new PluginHostLoadFailed({
                pluginId: input.label,
                message: reason.message,
              }),
            )
          for (const call of calls.values())
            yield* Deferred.fail(call.settled, failure)
          calls.clear()
          for (const opening of adapters.values())
            yield* Deferred.fail(opening, failure)
          for (const stream of byteStreams.values())
            yield* Queue.fail(stream, failure)
          byteStreams.clear()
          const ending = [...instances.values()]
          instances.clear()
          for (const instance of ending) {
            yield* Deferred.fail(instance.opened, failure)
            yield* Deferred.succeed(instance.closed, undefined)
          }
          yield* Effect.forEach(
            ending,
            (instance) => instance.handlers.ended(reason).pipe(Effect.ignore),
            { concurrency: "unbounded", discard: true },
          )
        }),
      ),
      Effect.ensuring(Scope.close(scope, Exit.void)),
      Effect.forkDetach,
    )

    const sampleRunning = yield* Effect.cachedWithTTL(
      sampleProcessResources({ processId, processTitle }),
      SAMPLE_REUSE,
    )
    const sample = Effect.flatMap(isRunning, (running) =>
      running
        ? sampleRunning
        : Effect.succeed<ExecutionCellResourceSample>({
            processId,
            processTitle,
            rssBytes: 0,
            cpuTimeMs: 0,
            eventLoopDelayMs: null,
            processCount: 0,
            openFileCount: 0,
          }),
    )

    const whileRunning = Effect.flatMap(isRunning, (running) =>
      running
        ? Effect.void
        : Effect.flatMap(Deferred.await(ended), (reason) =>
            Effect.fail(endedCallFailure(reason)),
          ),
    )

    const call = (input: {
      readonly frame: (callId: string) => GatewayToPluginHostFrame
      readonly data?: PluginDataCall | undefined
      readonly callbacks?: PluginHostCallbacks | undefined
      readonly signal?: AbortSignal | undefined
    }) =>
      Effect.gen(function* () {
        yield* whileRunning
        const callId = nextId("c")
        const settled = yield* Deferred.make<
          GatewayUnknownValue,
          PluginHostCallFailed
        >()
        calls.set(callId, {
          settled,
          data: input.data,
          callbacks: input.callbacks ?? {},
          textRepaired: yield* PluginAnswerTextRepaired,
        })
        yield* write(input.frame(callId))
        const cancel = () =>
          Effect.runFork(write({ kind: "adapter_cancel", callId }))
        input.signal?.addEventListener("abort", cancel, { once: true })
        if (input.signal?.aborted) cancel()
        return yield* Deferred.await(settled).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              calls.delete(callId)
              input.signal?.removeEventListener("abort", cancel)
            }),
          ),
        )
      })

    const loadModule: HostProcess["loadModule"] = (load) =>
      Effect.gen(function* () {
        const held = modules.get(load.moduleId)
        if (held !== undefined) return yield* Deferred.await(held)
        const loading = yield* Deferred.make<
          PluginHostSourceDefinition | undefined,
          PluginHostLoadFailed
        >()
        modules.set(load.moduleId, loading)
        const startedAt = yield* Clock.currentTimeMillis
        const source = yield* write({
          kind: "load",
          protocolVersion: PLUGIN_HOST_PROTOCOL_VERSION,
          moduleId: load.moduleId,
          target: load.target,
        }).pipe(
          Effect.mapError(
            (failure) =>
              new PluginHostLoadFailed({
                pluginId: load.pluginId,
                message: failure.message,
              }),
          ),
          Effect.andThen(Deferred.await(loading)),
          (loaded) =>
            underPluginLoadDeadline(loaded, (deadline) =>
              end(
                new PluginHostEnded({
                  pluginId: input.label,
                  processId,
                  requested: true,
                  message: `Plugin "${load.pluginId}" did not finish loading within ${pluginLoadDeadlineText(deadline)}, so its process ${processId} was ended.`,
                }),
              ).pipe(
                Effect.andThen(
                  Effect.fail(
                    new PluginHostLoadFailed({
                      pluginId: load.pluginId,
                      message: `its module did not finish loading within ${pluginLoadDeadlineText(deadline)}.`,
                    }),
                  ),
                ),
              ),
            ),
          Effect.tapError((failure) =>
            Effect.gen(function* () {
              if (modules.get(load.moduleId) === loading) {
                modules.delete(load.moduleId)
              }
              yield* Deferred.fail(loading, failure).pipe(Effect.ignore)
              if (input.placement === "own") {
                yield* end(
                  new PluginHostEnded({
                    pluginId: input.label,
                    processId,
                    requested: true,
                    message: `Plugin "${load.pluginId}"'s process ${processId} ended because the plugin did not load.`,
                  }),
                )
              }
            }),
          ),
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              if (modules.get(load.moduleId) === loading) {
                modules.delete(load.moduleId)
              }
              yield* Deferred.fail(
                loading,
                new PluginHostLoadFailed({
                  pluginId: load.pluginId,
                  message: `Loading plugin "${load.pluginId}" was interrupted.`,
                }),
              ).pipe(Effect.ignore)
            }),
          ),
        )
        yield* logger.info({
          phase: "host.ready",
          pluginId: load.pluginId,
          pid: processId,
          processTitle,
          durationMs: (yield* Clock.currentTimeMillis) - startedAt,
        })
        return source
      })

    const open: HostProcess["open"] = (moduleId, handlers) =>
      Effect.gen(function* () {
        yield* whileRunning
        const instanceId = nextId("i")
        const instance: HostedInstance = {
          handlers,
          opened: yield* Deferred.make<void, PluginHostCallFailed>(),
          closed: yield* Deferred.make<void>(),
        }
        instances.set(instanceId, instance)
        yield* write({ kind: "open", instanceId, moduleId })
        yield* Deferred.await(instance.opened).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => instances.delete(instanceId)),
          ),
        )
        const request = (request: GatewayUnknownValue, data?: PluginDataCall) =>
          call({
            frame: (callId) => ({
              kind: "request",
              instanceId,
              callId,
              request,
              data: data !== undefined,
            }),
            ...(data === undefined ? {} : { data }),
          })
        const close = (reason: string) =>
          Effect.gen(function* () {
            if (!instances.has(instanceId)) return
            if (yield* isRunning) {
              yield* write({ kind: "close", instanceId, reason }).pipe(
                Effect.ignore,
              )
              yield* Deferred.await(instance.closed).pipe(
                Effect.raceFirst(Deferred.await(ended)),
              )
            }
            instances.delete(instanceId)
            yield* endIfReplaced
          })
        return { request, close } satisfies PluginHostInstance
      })

    const openAdapter: HostProcess["openAdapter"] = (adapter) =>
      Effect.gen(function* () {
        yield* whileRunning
        const adapterId = nextId("a")
        const opening = yield* Deferred.make<void, PluginHostCallFailed>()
        adapters.set(adapterId, opening)
        if (adapter.kind === "place-driver") placeDrivers.add(adapterId)
        const cleanupAdapter = Effect.sync(() => {
          adapters.delete(adapterId)
          placeDrivers.delete(adapterId)
        }).pipe(Effect.andThen(endIfReplaced))
        yield* write({ kind: "adapter_open", adapterId, adapter }).pipe(
          Effect.andThen(Deferred.await(opening)),
          Effect.onError(() => cleanupAdapter),
          Effect.onInterrupt(() => cleanupAdapter),
        )
        const handle: PluginHostAdapterHandle = {
          call: (request) =>
            call({
              frame: (callId) => ({
                kind: "adapter_call",
                adapterId,
                callId,
                method: request.method,
                args: request.args,
              }),
              callbacks: request.callbacks,
              signal: request.signal,
            }),
          byteStream: (streamId) =>
            Effect.gen(function* () {
              const received = yield* Queue.unbounded<
                Uint8Array,
                PluginHostCallFailed | Cause.Done
              >()
              byteStreams.set(streamId, received)
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => byteStreams.delete(streamId)),
              )
              return {
                write: (chunk: Uint8Array) =>
                  write({
                    kind: "byte_data",
                    streamId,
                    data: Buffer.from(chunk).toString("base64"),
                  }).pipe(Effect.ignore),
                end: write({ kind: "byte_end", streamId }).pipe(Effect.ignore),
                received: Stream.fromQueue(received),
              } satisfies PluginHostByteStream
            }),
          close: Effect.gen(function* () {
            adapters.delete(adapterId)
            const heldPlaces = placeDrivers.delete(adapterId)
            if (yield* isRunning) {
              const closing = yield* Deferred.make<void>()
              if (heldPlaces) adaptersClosing.set(adapterId, closing)
              yield* write({ kind: "adapter_close", adapterId }).pipe(
                Effect.ignore,
              )
              if (heldPlaces) {
                const startedAt = yield* Clock.currentTimeMillis
                const answered = yield* Deferred.await(closing).pipe(
                  Effect.as(true),
                  Effect.raceFirst(
                    Deferred.await(ended).pipe(Effect.as(false)),
                  ),
                  Effect.timeoutOption(PLACE_DRIVER_CLOSE_BOUND),
                )
                adaptersClosing.delete(adapterId)
                const closedInMs = (yield* Clock.currentTimeMillis) - startedAt
                yield* Option.isSome(answered) && answered.value
                  ? logger.info({
                      phase: "adapter.closed",
                      pluginId: input.label,
                      pid: processId,
                      durationMs: closedInMs,
                    })
                  : logger.warn({
                      phase: "adapter.closed",
                      pluginId: input.label,
                      pid: processId,
                      durationMs: closedInMs,
                      message: Option.isSome(answered)
                        ? `Plugin "${input.label}"'s process ended before its place driver said it had closed, so what that driver held is left to the process's end.`
                        : `Plugin "${input.label}"'s place driver did not say it had closed within ${PLACE_DRIVER_CLOSE_BOUND}, so Outer goes on without it.`,
                    })
              }
            }
            if (heldPlaces) yield* endIfReplaced
          }),
        }
        return handle
      })

    return {
      processKey: input.processKey,
      label: input.label,
      placement: input.placement,
      processId,
      processTitle,
      ended,
      loadModule,
      open,
      openAdapter,
      sample,
      end,
      instanceCount: () => instances.size + placeDrivers.size,
    } satisfies HostProcess
  })
}

function endReplacedProcesses(started: HostProcess) {
  if (started.placement !== "own") return Effect.void
  newestOwnProcesses.set(started.label, started.processKey)
  return Effect.forEach(
    [...runningProcesses.values()],
    (other) =>
      other.placement === "own" &&
      other.processKey !== started.processKey &&
      other.label === started.label &&
      other.instanceCount() === 0
        ? other.end(
            new PluginHostEnded({
              pluginId: other.label,
              processId: other.processId,
              requested: true,
              message: `Plugin "${other.label}"'s process ${other.processId} ended because a newer build of the plugin replaced it.`,
            }),
          )
        : Effect.void,
    { discard: true },
  )
}

function launch(
  input: Parameters<typeof startProcess>[0],
  starting: Deferred.Deferred<HostProcess, PluginHostLoadFailed>,
) {
  return Effect.gen(function* () {
    const started = yield* Effect.exit(
      startProcess(input).pipe(Effect.provide(PluginRuntimeLoggerLive)),
    )
    if (Exit.isFailure(started)) {
      if (processes.get(input.processKey) === starting)
        processes.delete(input.processKey)
      yield* Deferred.done(starting, started)
      return
    }
    const running = started.value
    runningProcesses.set(input.processKey, running)
    yield* Deferred.succeed(starting, running)
    yield* endReplacedProcesses(running)
    yield* Deferred.await(running.ended)
    if (processes.get(input.processKey) === starting)
      processes.delete(input.processKey)
    if (runningProcesses.get(input.processKey) === running)
      runningProcesses.delete(input.processKey)
  })
}

function acquireProcess(
  input: Parameters<typeof startProcess>[0],
): Effect.Effect<HostProcess, PluginHostLoadFailed> {
  return Effect.gen(function* () {
    for (;;) {
      const held = processes.get(input.processKey)
      const starting =
        held ?? (yield* Deferred.make<HostProcess, PluginHostLoadFailed>())
      if (held === undefined) {
        processes.set(input.processKey, starting)
        yield* Effect.forkDetach(launch(input, starting))
      }
      const running = yield* Deferred.await(starting)
      if (!(yield* Deferred.isDone(running.ended))) return running
      if (processes.get(input.processKey) === starting)
        processes.delete(input.processKey)
    }
  })
}

function processFor(input: {
  readonly key: string
  readonly pluginId: string
  readonly placement: PluginHostPlacement
}) {
  return acquireProcess(
    input.placement === "shared"
      ? {
          processKey: SHARED_PROCESS_KEY,
          label: SHARED_PROCESS_LABEL,
          placement: "shared",
        }
      : { processKey: input.key, label: input.pluginId, placement: "own" },
  )
}

export function pluginHostKey(input: {
  readonly target: PluginHostTarget
  readonly artifactFingerprint: string
}) {
  return JSON.stringify([
    input.target.kind,
    input.target.kind === "source"
      ? input.target.root
      : input.target.modulePath,
    input.artifactFingerprint.replace(/^sha256:/u, ""),
  ])
}

export function acquirePluginHost(input: {
  readonly key: string
  readonly pluginId: string
  readonly target: PluginHostTarget
  readonly placement: PluginHostPlacement
}): Effect.Effect<PluginHost, PluginHostLoadFailed> {
  return Effect.gen(function* () {
    for (let attempt = 1; ; attempt += 1) {
      const running = yield* processFor(input)
      const loaded = yield* Effect.exit(
        running.loadModule({
          moduleId: input.key,
          pluginId: input.pluginId,
          target: input.target,
        }),
      )
      if (
        Exit.isFailure(loaded) &&
        attempt === 1 &&
        input.placement === "shared" &&
        (yield* Deferred.isDone(running.ended))
      )
        continue
      yield* recheckPluginSetup(input.pluginId)
      const source = yield* loaded
      return {
        processId: running.processId,
        processTitle: running.processTitle,
        source,
        open: (handlers) => running.open(input.key, handlers),
        sample: running.sample,
        end: running.end,
      } satisfies PluginHost
    }
  })
}

export function openPluginHostAdapter(input: {
  readonly key: string
  readonly pluginId: string
  readonly placement: PluginHostPlacement
  readonly adapter: PluginHostAdapter
}): Effect.Effect<PluginHostAdapterHandle, PluginHostLoadFailed> {
  return processFor(input).pipe(
    Effect.flatMap((running) => running.openAdapter(input.adapter)),
    Effect.mapError((failure) =>
      failure instanceof PluginHostLoadFailed
        ? failure
        : new PluginHostLoadFailed({
            pluginId: input.pluginId,
            message: failure.message,
          }),
    ),
  )
}

export function pluginHostPlacement(input: {
  readonly distribution: Option.Option<Pick<ProductDistribution, "plugins">>
  readonly pluginId: string
  readonly artifactFingerprint: string | undefined
  readonly target: PluginHostTarget
}): PluginHostPlacement {
  const fingerprint = (input.artifactFingerprint ?? "").replace(/^sha256:/u, "")
  return input.target.kind !== "source" &&
    fingerprint.length > 0 &&
    Option.isSome(input.distribution) &&
    input.distribution.value.plugins.some(
      (plugin) =>
        plugin.pluginJson.id === input.pluginId &&
        (plugin.isDefault || plugin.isCore === true) &&
        plugin.integrity.artifactFingerprint.replace(/^sha256:/u, "") ===
          fingerprint,
    )
    ? "shared"
    : "own"
}

export function pluginModuleOnHostRuntime(input: {
  readonly distribution: Option.Option<Pick<ProductDistribution, "plugins">>
  readonly pluginId: string
  readonly artifactFingerprint: string | undefined
}): Option.Option<string> {
  const fingerprint = (input.artifactFingerprint ?? "").replace(/^sha256:/u, "")
  if (fingerprint.length === 0 || Option.isNone(input.distribution))
    return Option.none()
  const prepared = input.distribution.value.plugins.find(
    (plugin) =>
      plugin.pluginJson.id === input.pluginId &&
      plugin.downloadUrl === undefined &&
      plugin.integrity.artifactFingerprint.replace(/^sha256:/u, "") ===
        fingerprint,
  )
  return prepared !== undefined &&
    Object.hasOwn(prepared.integrity.files, PRESENTATION_HOST_BUNDLE_ENTRY)
    ? Option.some(PRESENTATION_HOST_BUNDLE_ENTRY)
    : Option.none()
}
