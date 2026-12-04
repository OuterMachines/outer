import {
  type PlaceDriverEndpoint,
  PlaceError,
  placeError,
} from "@outer/services/place"
import * as Net from "node:net"
import { Effect, Ref, Result, Schema, type Types } from "effect"
import * as Base64 from "effect/encoding/Base64"
import {
  dialExecServerSocket,
  exchangeExecServer,
  execServerUnreached,
  type ExecServerAnswerWithin,
  type ExecServerDial,
  type ExecServerFrame,
  type ExecServerSocketTarget,
} from "#exec-server/socket-client"

const REMOTE_OPEN_TIMEOUT_MS = 30_000

const decodeJson = Schema.decodeUnknownEffect(Schema.Json)

export type ExecEndpointAnswer =
  | { readonly kind: "endpoint"; readonly endpoint: PlaceDriverEndpoint }
  | { readonly kind: "gone" }

export type ExecEndpoint = {
  readonly exchange: (
    frame: ExecServerFrame,
  ) => Effect.Effect<Schema.Json, PlaceError>
  readonly dial: ExecServerDial
  readonly current: Effect.Effect<ExecServerSocketTarget>
}

export type ExecEndpointDialer = (
  endpoint: PlaceDriverEndpoint,
) => Effect.Effect<Net.Socket, PlaceError> | undefined

type LocalExecEndpoint = {
  readonly dial: Effect.Effect<Net.Socket, PlaceError>
  readonly quietForMs: Effect.Effect<number>
}

const localExecEndpoints = new Map<string, LocalExecEndpoint>()

export const holdLocalExecEndpoint = (
  path: string,
  endpoint: LocalExecEndpoint,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      localExecEndpoints.set(path, endpoint)
    }),
    () =>
      Effect.sync(() => {
        localExecEndpoints.delete(path)
      }),
  )

export const localExecEndpointQuietForMs = (path: string) =>
  localExecEndpoints.get(path)?.quietForMs

export const execEndpointTarget = (
  endpoint: PlaceDriverEndpoint,
  dialer?: ExecEndpointDialer,
  answerWithin?: ExecServerAnswerWithin,
): Effect.Effect<ExecServerSocketTarget, PlaceError> => {
  const target: Types.Mutable<ExecServerSocketTarget> = { path: endpoint.path }
  if (endpoint.link === "remote") target.openTimeoutMs = REMOTE_OPEN_TIMEOUT_MS
  if (answerWithin !== undefined) target.answerWithin = answerWithin
  const dial = dialer?.(endpoint) ?? localExecEndpoints.get(endpoint.path)?.dial
  if (dial !== undefined) target.dial = dial
  if (endpoint.openingBase64 === undefined) return Effect.succeed(target)
  const opening = Base64.decode(endpoint.openingBase64)
  if (Result.isFailure(opening))
    return Effect.fail(
      placeError({
        code: "validation_failed",
        message: "The place's endpoint carried an opening that is not base64.",
        cause: opening.failure,
      }),
    )
  target.opening = opening.success
  return Effect.succeed(target)
}

export const makeExecEndpoint = (input: {
  readonly endpoint: PlaceDriverEndpoint
  readonly reask: Effect.Effect<ExecEndpointAnswer, PlaceError>
  readonly gone: string
  readonly dialer?: ExecEndpointDialer | undefined
  readonly answerWithin?: ExecServerAnswerWithin | undefined
}) =>
  Effect.gen(function* () {
    const target = yield* Ref.make(
      yield* execEndpointTarget(
        input.endpoint,
        input.dialer,
        input.answerWithin,
      ),
    )
    const reasking = yield* Effect.cachedInvalidateWithTTL(
      input.reask.pipe(
        Effect.flatMap((answer) =>
          answer.kind === "gone"
            ? Effect.fail(placeError({ code: "shutdown", message: input.gone }))
            : execEndpointTarget(
                answer.endpoint,
                input.dialer,
                input.answerWithin,
              ).pipe(Effect.tap((fresh) => Ref.set(target, fresh))),
        ),
      ),
      "1 second",
    )
    const [askAgain] = reasking
    const once = <A>(
      use: (fresh: ExecServerSocketTarget) => Effect.Effect<A, PlaceError>,
    ) =>
      Ref.get(target).pipe(
        Effect.flatMap(use),
        Effect.catch((cause: PlaceError) =>
          execServerUnreached(cause)
            ? askAgain.pipe(Effect.flatMap(use))
            : Effect.fail(cause),
        ),
      )
    const endpoint: ExecEndpoint = {
      exchange: (frame) =>
        once((fresh) =>
          exchangeExecServer(fresh, frame).pipe(
            Effect.flatMap(decodeJson),
            Effect.mapError((cause) =>
              cause instanceof PlaceError
                ? cause
                : placeError({
                    code: "transport_failed",
                    message:
                      "The exec server answered with JSON Outer cannot read.",
                    cause,
                  }),
            ),
          ),
        ),
      dial: (opening) => once((fresh) => dialExecServerSocket(fresh)(opening)),
      current: Ref.get(target),
    }
    return endpoint
  })
