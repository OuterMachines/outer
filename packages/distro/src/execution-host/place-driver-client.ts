import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  PlaceDriverCodecs,
  type PlaceDriverEvent,
  PlaceDriverFailureSchema,
  type PlaceDriverHostMethod,
  type PlaceDriverHostReply,
  type PlaceDriverHostRequest,
  PlaceDriverHostCodecs,
  type PlaceDriverMethod,
  type PlaceDriverProgress,
  type PlaceDriverReply,
  type PlaceDriverRequest,
  PLACE_DRIVER_EVENTS_METHOD,
  PlaceError,
  placeError,
} from "@outer/services/place"
import { Deferred, Effect, Option, Schema, type Scope } from "effect"
import type {
  PluginHostAdapterHandle,
  PluginHostCallFailed,
  PluginHostCallbacks,
} from "#outer/runtime/services/plugin-runtime/plugin-hosts"

type PlaceDriverClientHost = {
  readonly event: (event: PlaceDriverEvent) => Effect.Effect<void>
  readonly executeRuntimePack: (
    request: PlaceDriverHostRequest<"runtime-pack.execute">,
  ) => Effect.Effect<PlaceDriverHostReply<"runtime-pack.execute">, PlaceError>
  readonly accountSecret: Effect.Effect<string | null, PlaceError>
  readonly accountSettings: Effect.Effect<
    Readonly<Record<string, Schema.Json>> | null,
    PlaceError
  >
  readonly dialIn: (
    request: PlaceDriverHostRequest<"place.dial-in">,
  ) => Effect.Effect<PlaceDriverHostReply<"place.dial-in">, PlaceError>
  readonly dialInConnected: (
    request: PlaceDriverHostRequest<"place.dial-in.connected">,
  ) => Effect.Effect<
    PlaceDriverHostReply<"place.dial-in.connected">,
    PlaceError
  >
  readonly rotateDialIn: (
    request: PlaceDriverHostRequest<"place.dial-in.rotate">,
  ) => Effect.Effect<PlaceDriverHostReply<"place.dial-in.rotate">, PlaceError>
  readonly endDialIn: (
    request: PlaceDriverHostRequest<"place.dial-in.end">,
  ) => Effect.Effect<void, PlaceError>
  readonly dialInLaunched: (
    request: PlaceDriverHostRequest<"place.dial-in.launched">,
  ) => Effect.Effect<void, PlaceError>
  readonly resumeDialIn: (
    request: PlaceDriverHostRequest<"place.dial-in.resume">,
  ) => Effect.Effect<PlaceDriverHostReply<"place.dial-in.resume">, PlaceError>
}

export type PlaceDriverClient = {
  readonly providerId: string
  readonly call: <M extends PlaceDriverMethod>(
    method: M,
    request: PlaceDriverRequest<M>,
    options?: {
      readonly progress?: (progress: PlaceDriverProgress) => Effect.Effect<void>
    },
  ) => Effect.Effect<PlaceDriverReply<M>, PlaceError>
  readonly ended: Effect.Effect<void>
}

const PROCESS_ENDED = "PLUGIN_PROCESS_ENDED"

export const placeDriverProcessEnded = (error: PlaceError) =>
  typeof error.cause === "object" &&
  error.cause !== null &&
  "code" in error.cause &&
  error.cause.code === PROCESS_ENDED

const decodeFailure = Schema.decodeUnknownOption(PlaceDriverFailureSchema)

function placeErrorOf(
  providerId: string,
  method: string,
  failure: PluginHostCallFailed,
) {
  const reported = decodeFailure(failure.data)
  if (Option.isSome(reported))
    return placeError({
      code: reported.value.code,
      message: reported.value.message,
      retryable: reported.value.retryable,
      cause: failure,
    })
  return placeError({
    code: "provider_unavailable",
    message:
      failure.code === PROCESS_ENDED
        ? `The ${providerId} place plugin stopped during ${method}.`
        : `The ${providerId} place plugin failed ${method}: ${failure.message}`,
    retryable: failure.code === PROCESS_ENDED,
    cause: failure,
  })
}

const unreadable = (providerId: string, method: string) => (cause: unknown) =>
  cause instanceof PlaceError
    ? cause
    : placeError({
        code: "validation_failed",
        message: `The ${providerId} place plugin's ${method} did not match the place driver contract.`,
        cause,
      })

function answerHost<M extends PlaceDriverHostMethod>(
  method: M,
  answer: (
    request: PlaceDriverHostRequest<M>,
  ) => Effect.Effect<PlaceDriverHostReply<M>, PlaceError>,
) {
  const schemas = PlaceDriverHostCodecs[method]
  return (args: GatewayUnknownValue) =>
    Schema.decodeUnknownEffect(schemas.request)(args).pipe(
      Effect.flatMap(answer),
      Effect.flatMap((reply) =>
        Schema.encodeUnknownEffect(schemas.reply)(reply),
      ),
      Effect.mapError(unreadable("Outer", method)),
    )
}

export const openPlaceDriverClient = (input: {
  readonly providerId: string
  readonly adapter: PluginHostAdapterHandle
  readonly host: PlaceDriverClientHost
}): Effect.Effect<PlaceDriverClient, never, Scope.Scope> =>
  Effect.gen(function* () {
    const hostCallbacks: PluginHostCallbacks = {
      event: answerHost("event", (event) =>
        input.host.event(event).pipe(Effect.as(null)),
      ),
      progress: answerHost("progress", () => Effect.succeed(null)),
      "runtime-pack.execute": answerHost(
        "runtime-pack.execute",
        input.host.executeRuntimePack,
      ),
      "account.secret": answerHost("account.secret", () =>
        input.host.accountSecret.pipe(Effect.map((secret) => ({ secret }))),
      ),
      "account.settings": answerHost("account.settings", () =>
        input.host.accountSettings.pipe(
          Effect.map((settings) => ({ settings })),
        ),
      ),
      "place.dial-in": answerHost("place.dial-in", input.host.dialIn),
      "place.dial-in.connected": answerHost(
        "place.dial-in.connected",
        input.host.dialInConnected,
      ),
      "place.dial-in.rotate": answerHost(
        "place.dial-in.rotate",
        input.host.rotateDialIn,
      ),
      "place.dial-in.end": answerHost("place.dial-in.end", (request) =>
        input.host.endDialIn(request).pipe(Effect.as(null)),
      ),
      "place.dial-in.launched": answerHost(
        "place.dial-in.launched",
        (request) => input.host.dialInLaunched(request).pipe(Effect.as(null)),
      ),
      "place.dial-in.resume": answerHost(
        "place.dial-in.resume",
        input.host.resumeDialIn,
      ),
    }
    const ended = yield* Deferred.make<void>()
    yield* input.adapter
      .call({
        method: PLACE_DRIVER_EVENTS_METHOD,
        args: {},
        callbacks: hostCallbacks,
      })
      .pipe(
        Effect.ignore,
        Effect.ensuring(Deferred.succeed(ended, undefined)),
        Effect.forkScoped,
      )
    const call: PlaceDriverClient["call"] = (method, request, options) => {
      const schemas = PlaceDriverCodecs[method]
      const progress = options?.progress
      const callbacks: PluginHostCallbacks =
        progress === undefined
          ? {}
          : {
              progress: answerHost("progress", (reported) =>
                progress(reported).pipe(Effect.as(null)),
              ),
            }
      return Schema.encodeUnknownEffect(schemas.request)(request).pipe(
        Effect.mapError(unreadable(input.providerId, method)),
        Effect.flatMap((args) =>
          input.adapter
            .call({ method, args, callbacks })
            .pipe(
              Effect.mapError((failure) =>
                placeErrorOf(input.providerId, method, failure),
              ),
            ),
        ),
        Effect.flatMap((answer) =>
          Schema.decodeUnknownEffect(schemas.reply)(answer).pipe(
            Effect.mapError(unreadable(input.providerId, method)),
          ),
        ),
      )
    }
    return { providerId: input.providerId, call, ended: Deferred.await(ended) }
  })
