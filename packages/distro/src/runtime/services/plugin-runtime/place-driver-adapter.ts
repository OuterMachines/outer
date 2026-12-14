import { pathToFileURL } from "node:url"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  PlaceDriver,
  type PlaceDriverApi,
  type PlaceDriverCall,
  PlaceDriverCodecs,
  type PlaceDriverFailure,
  PlaceDriverHost,
  type PlaceDriverHostMethod,
  type PlaceDriverHostReply,
  type PlaceDriverHostRequest,
  PlaceDriverHostCodecs,
  type PlaceDriverMethod,
  type PlaceDriverReply,
  type PlaceDriverRequest,
  PLACE_DRIVER_EVENTS_METHOD,
  PlaceDriverErrorCodeSchema,
  PlaceError,
  placeError,
} from "@outer/services/place"
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Schema,
  Scope,
} from "effect"
import * as BunCryptoServices from "#outer/crypto/platform/bun-crypto"
import * as BunPlatformServices from "#outer/crypto/platform/bun-services"
import type {
  AdapterCallContext,
  AdapterOutcome,
  OpenedAdapter,
} from "#outer/runtime/services/plugin-runtime/plugin-host-adapters"
import type { PluginHostAdapter } from "#outer/runtime/services/plugin-runtime/plugin-host-protocol"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"

type PlaceDriverAdapter = Extract<
  PluginHostAdapter,
  { readonly kind: "place-driver" }
>

type HostCallback = AdapterCallContext["callback"]

const DriverLayerSchema = Schema.declare<
  Layer.Layer<PlaceDriver, unknown, PlaceDriverHost>
>((value): value is Layer.Layer<PlaceDriver, unknown, PlaceDriverHost> =>
  Layer.isLayer(value),
)

const ExportsSchema = Schema.Record(Schema.String, Schema.Unknown)

const services = Layer.mergeAll(
  BunPlatformServices.layer,
  BunCryptoServices.layer,
)

function failureOf(cause: PlaceError | Schema.SchemaError): PlaceDriverFailure {
  return cause instanceof PlaceError
    ? {
        _tag: "PlaceError",
        code: cause.code,
        message: cause.message,
        retryable: cause.retryable,
      }
    : {
        _tag: "PlaceError",
        code: "validation_failed",
        message: cause.message,
        retryable: false,
      }
}

function failedOutcome(failure: PlaceDriverFailure): AdapterOutcome {
  return {
    ok: false,
    error: { message: failure.message, code: failure.code, data: failure },
  }
}

function settledOutcome(exit: Exit.Exit<AdapterOutcome>): AdapterOutcome {
  return Exit.isSuccess(exit)
    ? exit.value
    : failedOutcome({
        _tag: "PlaceError",
        code: "provider_unavailable",
        message: messageFromUnknown(Cause.squash(exit.cause)),
        retryable: false,
      })
}

const unreachableHost = (message: string, cause?: unknown) =>
  placeError({ code: "provider_unavailable", message, retryable: true, cause })

const decodeHostPlaceFailure = Schema.decodeUnknownOption(
  Schema.Struct({
    cause: Schema.Struct({
      data: Schema.Struct({
        code: PlaceDriverErrorCodeSchema,
        message: Schema.String,
        retryable: Schema.Boolean,
      }),
    }),
  }),
)

const hostFailure = (method: string) => (cause: unknown) =>
  Option.match(decodeHostPlaceFailure(cause), {
    onNone: () =>
      unreachableHost(
        `Outer did not answer the place driver's ${method}.`,
        cause,
      ),
    onSome: ({ cause: { data } }) =>
      placeError({
        code: data.code,
        message: data.message,
        retryable: data.retryable,
        cause,
      }),
  })

function hostCall<M extends PlaceDriverHostMethod>(
  callback: Effect.Effect<HostCallback>,
  method: M,
  request: PlaceDriverHostRequest<M>,
): Effect.Effect<PlaceDriverHostReply<M>, PlaceError> {
  const schemas = PlaceDriverHostCodecs[method]
  return Effect.gen(function* () {
    const send = yield* callback
    const encoded = yield* Schema.encodeUnknownEffect(schemas.request)(request)
    const answer = yield* Effect.tryPromise({
      try: () => send(method, encoded),
      catch: hostFailure(method),
    })
    return yield* Schema.decodeUnknownEffect(schemas.reply)(answer)
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof PlaceError
        ? cause
        : unreachableHost(
            `Outer's answer to the place driver's ${method} was unreadable.`,
            cause,
          ),
    ),
  )
}

function runDriverCall<M extends PlaceDriverMethod>(input: {
  readonly providerId: string
  readonly method: M
  readonly handler: PlaceDriverApi[M]
  readonly args: GatewayUnknownValue
  readonly call: PlaceDriverCall
}): Effect.Effect<AdapterOutcome> {
  const schemas = PlaceDriverCodecs[input.method]
  const handler = input.handler
  if (handler === undefined)
    return Effect.succeed(
      failedOutcome({
        _tag: "PlaceError",
        code: "provider_unavailable",
        message: `The ${input.providerId} place driver does not answer ${input.method}.`,
        retryable: false,
      }),
    )
  return Schema.decodeUnknownEffect(schemas.request)(input.args).pipe(
    Effect.flatMap((request: PlaceDriverRequest<M>) =>
      handler(request, input.call),
    ),
    Effect.flatMap((reply: PlaceDriverReply<M>) =>
      Schema.encodeUnknownEffect(schemas.reply)(reply),
    ),
    Effect.match({
      onSuccess: (result): AdapterOutcome => ({ ok: true, result }),
      onFailure: (cause) => failedOutcome(failureOf(cause)),
    }),
  )
}

const isDriverMethod = (method: string): method is PlaceDriverMethod =>
  Object.hasOwn(PlaceDriverCodecs, method)

export async function openPlaceDriver(
  adapter: PlaceDriverAdapter,
): Promise<OpenedAdapter> {
  const exports = Schema.decodeUnknownSync(ExportsSchema)(
    await import(pathToFileURL(adapter.modulePath).href),
  )
  const layer = Schema.decodeUnknownSync(DriverLayerSchema)(
    exports[adapter.exportName],
  )
  const events = Deferred.makeUnsafe<HostCallback>()
  const closed = Deferred.makeUnsafe<void>()
  const callback = Deferred.await(events)
  const host = PlaceDriverHost.of({
    opening: adapter.opening,
    emit: (event) => hostCall(callback, "event", event).pipe(Effect.ignore),
    executeRuntimePack: (request) =>
      hostCall(callback, "runtime-pack.execute", request),
    accountSecret: hostCall(callback, "account.secret", {}).pipe(
      Effect.map((answer) => Option.fromNullishOr(answer.secret)),
    ),
    accountSettings: hostCall(callback, "account.settings", {}).pipe(
      Effect.map((answer) => Option.fromNullishOr(answer.settings)),
    ),
    dialIn: (request) => hostCall(callback, "place.dial-in", request),
    dialInConnected: (request) =>
      hostCall(callback, "place.dial-in.connected", request),
    rotateDialIn: (request) =>
      hostCall(callback, "place.dial-in.rotate", request),
    endDialIn: (request) =>
      hostCall(callback, "place.dial-in.end", request).pipe(Effect.asVoid),
    dialInLaunched: (request) =>
      hostCall(callback, "place.dial-in.launched", request).pipe(Effect.asVoid),
    resumeDialIn: (request) =>
      hostCall(callback, "place.dial-in.resume", request),
  })
  const scope = Scope.makeUnsafe()
  const driver = await Effect.runPromise(
    Layer.buildWithScope(
      layer.pipe(
        Layer.provide(Layer.succeed(PlaceDriverHost, host)),
        Layer.provide(services),
      ),
      scope,
    ).pipe(Effect.map(Context.get(PlaceDriver))),
  )
  return {
    call: (method, args, context) => {
      if (method === PLACE_DRIVER_EVENTS_METHOD)
        return Effect.runPromise(
          Deferred.succeed(events, context.callback).pipe(
            Effect.andThen(Deferred.await(closed)),
            Effect.as<AdapterOutcome>({ ok: true, result: null }),
          ),
          { signal: context.signal },
        ).catch(() => ({ ok: true, result: null }))
      if (!isDriverMethod(method))
        return Promise.resolve(
          failedOutcome({
            _tag: "PlaceError",
            code: "provider_unavailable",
            message: `A place driver has no call named ${method}.`,
            retryable: false,
          }),
        )
      const call: PlaceDriverCall = {
        progress: (progress) =>
          Effect.tryPromise(() => context.callback("progress", progress)).pipe(
            Effect.ignore,
          ),
      }
      return Effect.runPromiseExit(
        runDriverCall({
          providerId: adapter.opening.providerId,
          method,
          handler: driver[method],
          args,
          call,
        }),
        { signal: context.signal },
      ).then(settledOutcome)
    },
    close: () =>
      Effect.runPromise(
        Deferred.succeed(closed, undefined).pipe(
          Effect.andThen(Scope.close(scope, Exit.void)),
        ),
      ),
  }
}
