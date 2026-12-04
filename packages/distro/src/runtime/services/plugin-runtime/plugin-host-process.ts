import type { Duplex } from "node:stream"
import { format } from "node:util"
import { pathToFileURL } from "node:url"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type { PluginDataOperation } from "@outer/gate/contracts/plugin-data"
import * as Cause from "effect/Cause"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { endDescendants } from "@outer/process-environment/process-tree"
import {
  decodeGatewayToPluginHostFrame,
  encodePluginHostToGatewayFrame,
  type GatewayToPluginHostFrame,
  type PluginHostError,
  pluginHostError,
  type PluginHostSourceDefinition,
  type PluginHostTarget,
  type PluginHostToGatewayFrame,
  pluginHostFrameReader,
} from "#outer/runtime/services/plugin-runtime/plugin-host-protocol"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import type {
  AdapterOutcome,
  OpenedAdapter,
} from "#outer/runtime/services/plugin-runtime/plugin-host-adapters"

type HostedCallbacks = {
  readonly emitStreamFrame: (frame: GatewayUnknownValue) => void
  readonly callHostCapability: (
    input: GatewayUnknownValue,
  ) => Promise<GatewayUnknownValue>
}

type HostedRuntime = {
  readonly handleRequest: (
    request: GatewayUnknownValue,
    trustedContext: GatewayUnknownValue,
  ) => GatewayUnknownValue
  readonly shutdown?: (reason: string) => GatewayUnknownValue
}

type HostedFactory = (callbacks: HostedCallbacks) => GatewayUnknownValue

type Settlement = {
  readonly resolve: (value: GatewayUnknownValue) => void
  readonly reject: (error: Error) => void
}

const SHUTDOWN_GRACE_MS = 5_000

const decodeExportsOption = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Unknown),
)
const decodeFactoryOption = Schema.decodeUnknownOption(
  Schema.declare<HostedFactory>((value): value is HostedFactory =>
    Predicate.isFunction(value),
  ),
)
const decodeRuntimeOption = Schema.decodeUnknownOption(
  Schema.declare<HostedRuntime>(
    (value): value is HostedRuntime =>
      Predicate.hasProperty(value, "handleRequest") &&
      Predicate.isFunction(value.handleRequest) &&
      (!Predicate.hasProperty(value, "shutdown") ||
        value.shutdown === undefined ||
        Predicate.isFunction(value.shutdown)),
  ),
)

function holdChannel() {
  const stdout = process.stdout
  const channelWrite = stdout.write.bind(stdout)
  const stderrWrite = process.stderr.write.bind(process.stderr)
  const toStderr = (...values: ReadonlyArray<GatewayUnknownValue>) => {
    stderrWrite(`${format(...values)}\n`)
  }
  console.log = toStderr
  console.info = toStderr
  console.debug = toStderr
  console.dir = toStderr
  console.table = toStderr
  console.trace = toStderr
  Object.defineProperty(stdout, "write", { value: stderrWrite })
  return (frame: PluginHostToGatewayFrame) => {
    channelWrite(encodePluginHostToGatewayFrame(frame))
  }
}

function settle(
  pending: Map<string, Settlement>,
  id: string,
  outcome:
    | { readonly ok: true; readonly result?: GatewayUnknownValue }
    | { readonly ok: false; readonly error: PluginHostError },
) {
  const waiting = pending.get(id)
  if (waiting === undefined) return
  pending.delete(id)
  if (outcome.ok) waiting.resolve(outcome.result)
  else
    waiting.reject(new Error(outcome.error.message, { cause: outcome.error }))
}

class PluginHostLoadError extends Data.TaggedError("PluginHostLoadError")<{
  readonly file: string | undefined
  readonly message: string
}> {}

const loadFailure =
  (file: string | undefined) => (cause: GatewayUnknownValue) =>
    new PluginHostLoadError({
      file:
        Predicate.hasProperty(cause, "file") && Predicate.isString(cause.file)
          ? cause.file
          : file,
      message: messageFromUnknown(cause),
    })

function loadSourceTarget(root: string) {
  return Effect.gen(function* () {
    const [sourcePlugin, pluginRuntime, BunServices] = yield* Effect.tryPromise(
      () =>
        Promise.all([
          import("@outer/authoring/source-plugin"),
          import("@outer/authoring/plugin-runtime"),
          import("@outer/utils/bun-services"),
        ]),
    )
    return yield* Effect.gen(function* () {
      const loaded = yield* sourcePlugin.loadSourcePlugin(root)
      const generated = yield* sourcePlugin.sourcePluginManifest(loaded)
      const source: PluginHostSourceDefinition = {
        manifest: generated.manifest,
        contributions: generated.contributions,
        ...(generated.triggerSurface === undefined
          ? {}
          : { triggerSurface: generated.triggerSurface }),
      }
      const factory: HostedFactory = (callbacks) =>
        pluginRuntime.createOuterPluginRuntime(loaded.definition, callbacks)
      return { factory, source }
    }).pipe(Effect.provide(BunServices.layer))
  }).pipe(Effect.mapError(loadFailure(undefined)))
}

function loadBuiltTarget(modulePath: string) {
  return Effect.gen(function* () {
    const module = yield* Effect.tryPromise({
      try: () => import(pathToFileURL(modulePath).href),
      catch: loadFailure(modulePath),
    })
    const exports = decodeExportsOption(module)
    const factory = decodeFactoryOption(
      Option.isSome(exports)
        ? (exports.value.createOuterPluginRuntime ?? exports.value.default)
        : undefined,
    )
    if (Option.isNone(factory))
      return yield* Effect.fail(
        new PluginHostLoadError({
          file: modulePath,
          message: "its module exports no createOuterPluginRuntime.",
        }),
      )
    return { factory: factory.value, source: undefined }
  })
}

function loadPluginModuleTarget(modulePath: string) {
  return Effect.gen(function* () {
    const [pluginModule, pluginRuntime] = yield* Effect.tryPromise({
      try: () =>
        Promise.all([
          import(pathToFileURL(modulePath).href),
          import("@outer/authoring/plugin-runtime"),
        ]),
      catch: loadFailure(modulePath),
    })
    const plugin = pluginRuntime.extractOuterPluginCandidate(pluginModule)
    const factory: HostedFactory = (callbacks) =>
      pluginRuntime.createOuterPluginRuntime(plugin, callbacks)
    return { factory, source: undefined }
  })
}

type LoadedTarget = {
  readonly factory: HostedFactory
  readonly source: PluginHostSourceDefinition | undefined
}

function loadTarget(
  target: PluginHostTarget,
): Effect.Effect<LoadedTarget, PluginHostLoadError> {
  if (target.kind === "source") return loadSourceTarget(target.root)
  return target.kind === "plugin-module"
    ? loadPluginModuleTarget(target.modulePath)
    : loadBuiltTarget(target.modulePath)
}

export const runPluginHost = Effect.gen(function* () {
  const send = holdChannel()
  const hostCalls = new Map<string, Settlement>()
  const dataCalls = new Map<string, Settlement>()
  const instances = new Map<string, HostedRuntime>()
  const factories = new Map<string, HostedFactory>()
  const adapters = new Map<string, Promise<OpenedAdapter>>()
  const callbacks = new Map<string, Settlement>()
  const cancellations = new Map<string, AbortController>()
  const byteStreams = new Map<string, Duplex>()
  let sequence = 0
  const nextId = (prefix: string) => {
    sequence += 1
    return `${prefix}${sequence}`
  }

  process.on("uncaughtException", (error) =>
    send({
      kind: "stray_error",
      errorCode: "uncaught_exception",
      message: `${error.message}\n${error.stack ?? ""}`,
    }),
  )
  process.on("unhandledRejection", (reason) =>
    send({
      kind: "stray_error",
      errorCode: "unhandled_rejection",
      message:
        reason instanceof Error
          ? `${reason.message}\n${reason.stack ?? ""}`
          : messageFromUnknown(reason),
    }),
  )

  const callbacksFor = (instanceId: string): HostedCallbacks => ({
    emitStreamFrame: (frame) =>
      send({ kind: "stream_frame", instanceId, frame }),
    callHostCapability: (request) =>
      new Promise((resolve, reject) => {
        const hostCallId = nextId("h")
        hostCalls.set(hostCallId, { resolve, reject })
        send({
          kind: "host_call",
          instanceId,
          hostCallId,
          request,
        })
      }),
  })

  const answer = (callId: string, run: () => GatewayUnknownValue) =>
    Effect.tryPromise({
      try: async () => await run(),
      catch: pluginHostError,
    }).pipe(
      Effect.match({
        onSuccess: (result): PluginHostToGatewayFrame => ({
          kind: "response",
          callId,
          ok: true,
          result,
        }),
        onFailure: (error): PluginHostToGatewayFrame => ({
          kind: "response",
          callId,
          ok: false,
          error,
        }),
      }),
      Effect.flatMap((response) =>
        Effect.try(() => send(response)).pipe(
          Effect.catch((cause) =>
            Effect.sync(() =>
              send({
                kind: "response",
                callId,
                ok: false,
                error: pluginHostError(cause),
              }),
            ),
          ),
        ),
      ),
      Effect.forkDetach,
    )

  const bindByteStream = (streamId: string, duplex: Duplex) => {
    byteStreams.set(streamId, duplex)
    duplex.on("data", (chunk: Uint8Array) =>
      send({
        kind: "byte_data",
        streamId,
        data: Buffer.from(chunk).toString("base64"),
      }),
    )
    duplex.once("end", () => {
      byteStreams.delete(streamId)
      send({ kind: "byte_end", streamId })
    })
    duplex.once("error", (error) => {
      byteStreams.delete(streamId)
      send({ kind: "byte_end", streamId, error: error.message })
    })
  }

  const callAdapter = (
    frame: Extract<GatewayToPluginHostFrame, { readonly kind: "adapter_call" }>,
  ) =>
    Effect.gen(function* () {
      const opening = adapters.get(frame.adapterId)
      const controller = new AbortController()
      cancellations.set(frame.callId, controller)
      const outcome: AdapterOutcome =
        opening === undefined
          ? { ok: false, error: { message: "The adapter is closed." } }
          : yield* Effect.tryPromise(() =>
              opening.then((adapter) =>
                adapter.call(frame.method, frame.args, {
                  signal: controller.signal,
                  bindByteStream,
                  callback: (name, args) =>
                    new Promise((resolve, reject) => {
                      const callbackId = nextId("b")
                      callbacks.set(callbackId, { resolve, reject })
                      send({
                        kind: "callback",
                        callId: frame.callId,
                        callbackId,
                        name,
                        args,
                      })
                    }),
                }),
              ),
            ).pipe(
              Effect.catch((cause) =>
                Effect.succeed<AdapterOutcome>({
                  ok: false,
                  error: pluginHostError(cause),
                }),
              ),
            )
      cancellations.delete(frame.callId)
      yield* Effect.try(() =>
        send({ kind: "response", callId: frame.callId, ...outcome }),
      ).pipe(
        Effect.catch((cause) =>
          Effect.sync(() =>
            send({
              kind: "response",
              callId: frame.callId,
              ok: false,
              error: pluginHostError(cause),
            }),
          ),
        ),
      )
    }).pipe(Effect.forkDetach)

  const handle = (frame: GatewayToPluginHostFrame) =>
    Effect.gen(function* () {
      switch (frame.kind) {
        case "load": {
          const moduleId = frame.moduleId
          yield* Effect.exit(loadTarget(frame.target)).pipe(
            Effect.flatMap((loaded) =>
              Effect.sync(() => {
                if (loaded._tag === "Success") {
                  factories.set(moduleId, loaded.value.factory)
                  send({
                    kind: "loaded",
                    moduleId,
                    ...(loaded.value.source === undefined
                      ? {}
                      : { source: loaded.value.source }),
                  })
                  return
                }
                const failure = Cause.squash(loaded.cause)
                send({
                  kind: "load_failed",
                  moduleId,
                  message: messageFromUnknown(failure),
                  ...(failure instanceof PluginHostLoadError &&
                  failure.file !== undefined
                    ? { file: failure.file }
                    : {}),
                })
              }),
            ),
            Effect.forkDetach,
          )
          return
        }
        case "adapter_open": {
          const adapterId = frame.adapterId
          const opening =
            import("#outer/runtime/services/plugin-runtime/plugin-host-adapters").then(
              (module) => module.openHostAdapter(frame.adapter),
            )
          adapters.set(adapterId, opening)
          opening.then(
            () => send({ kind: "adapter_opened", adapterId }),
            (cause) => {
              adapters.delete(adapterId)
              send({
                kind: "adapter_open_failed",
                adapterId,
                message: messageFromUnknown(cause),
              })
            },
          )
          return
        }
        case "adapter_call":
          yield* callAdapter(frame)
          return
        case "callback_result":
          settle(callbacks, frame.callbackId, frame)
          return
        case "adapter_cancel":
          cancellations.get(frame.callId)?.abort()
          return
        case "adapter_close": {
          const opening = adapters.get(frame.adapterId)
          adapters.delete(frame.adapterId)
          void Promise.resolve(opening)
            .then((adapter) => adapter?.close())
            .catch(() => undefined)
            .then(() =>
              send({ kind: "adapter_closed", adapterId: frame.adapterId }),
            )
          return
        }
        case "byte_data":
          byteStreams
            .get(frame.streamId)
            ?.write(Buffer.from(frame.data, "base64"))
          return
        case "byte_end": {
          const duplex = byteStreams.get(frame.streamId)
          byteStreams.delete(frame.streamId)
          if (frame.error === undefined) duplex?.end()
          else duplex?.destroy(new Error(frame.error))
          return
        }
        case "open": {
          const factory = factories.get(frame.moduleId)
          if (factory === undefined) {
            send({
              kind: "open_failed",
              instanceId: frame.instanceId,
              message: "The plugin was opened before it loaded.",
            })
            return
          }
          const create = factory
          const opened = Option.flatMap(
            Option.liftThrowable(() =>
              create(callbacksFor(frame.instanceId)),
            )(),
            decodeRuntimeOption,
          )
          if (Option.isNone(opened)) {
            send({
              kind: "open_failed",
              instanceId: frame.instanceId,
              message:
                "returned no plugin runtime from createOuterPluginRuntime.",
            })
            return
          }
          instances.set(frame.instanceId, opened.value)
          send({ kind: "opened", instanceId: frame.instanceId })
          return
        }
        case "request": {
          const runtime = instances.get(frame.instanceId)
          if (runtime === undefined) {
            send({
              kind: "response",
              callId: frame.callId,
              ok: false,
              error: { message: "The plugin instance is closed." },
            })
            return
          }
          const callId = frame.callId
          const trustedContext = frame.data
            ? {
                data: (operation: PluginDataOperation, input: Schema.Json) =>
                  new Promise<GatewayUnknownValue>((resolve, reject) => {
                    const dataCallId = nextId("d")
                    dataCalls.set(dataCallId, { resolve, reject })
                    send({
                      kind: "data_call",
                      callId,
                      dataCallId,
                      operation,
                      input,
                    })
                  }),
              }
            : { data: undefined }
          yield* answer(callId, () =>
            runtime.handleRequest(frame.request, trustedContext),
          )
          return
        }
        case "host_result":
          settle(hostCalls, frame.hostCallId, frame)
          return
        case "data_result":
          settle(dataCalls, frame.dataCallId, frame)
          return
        case "close": {
          const runtime = instances.get(frame.instanceId)
          instances.delete(frame.instanceId)
          yield* Effect.tryPromise(async () => {
            await runtime?.shutdown?.(frame.reason)
          }).pipe(
            Effect.ignore,
            Effect.andThen(
              Effect.sync(() =>
                send({ kind: "closed", instanceId: frame.instanceId }),
              ),
            ),
            Effect.forkDetach,
          )
          return
        }
      }
    })

  const frames = pluginHostFrameReader()
  yield* Stream.fromReadableStream({
    evaluate: () => Bun.stdin.stream(),
    onError: (cause) => new Error(messageFromUnknown(cause)),
  }).pipe(
    Stream.runForEach((chunk) =>
      Result.match(frames.push(chunk), {
        onFailure: (failure) =>
          Effect.fail(
            new Error(
              `Outer's plugin host stopped reading its channel: ${failure.message}`,
            ),
          ),
        onSuccess: (received) =>
          Effect.forEach(
            received,
            (frame) =>
              Result.match(decodeGatewayToPluginHostFrame(frame.payload), {
                onFailure: (failure) =>
                  Effect.sync(() =>
                    process.stderr.write(
                      `Outer's plugin host received a frame it could not read: ${failure.message}\n`,
                    ),
                  ),
                onSuccess: handle,
              }),
            { discard: true },
          ),
      }),
    ),
    Effect.tapError((failure) =>
      Effect.sync(() => process.stderr.write(`${failure.message}\n`)),
    ),
    Effect.ignore,
  )
  yield* Effect.forEach(
    [...instances.entries()],
    ([instanceId, runtime]) =>
      Effect.tryPromise(async () => {
        await runtime.shutdown?.("Outer stopped the plugin host.")
      }).pipe(
        Effect.ignore,
        Effect.timeout(SHUTDOWN_GRACE_MS),
        Effect.ignore,
        Effect.andThen(Effect.sync(() => instances.delete(instanceId))),
      ),
    { concurrency: "unbounded", discard: true },
  )
  yield* endDescendants
  process.exit(0)
})
