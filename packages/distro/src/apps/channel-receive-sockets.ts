import type {
  AppSocketChannelReceiveEndedPayload,
  AppSocketChannelReceiveStartParams,
} from "@outer/gate/contracts/app-socket-rpc"
import {
  Context,
  Data,
  Deferred,
  Effect,
  Layer,
  Option,
  PubSub,
  Stream,
} from "effect"
import {
  managedAppAccountsAwaited,
  managedAppProblem,
} from "#outer/runtime/services/plugin-runtime/managed-app-account-waits"

const STOP_ANSWER_WAIT = "5 seconds"

export const APP_NOT_CONNECTED = "is not connected to Outer"

const appNotConnectedMessage = (input: {
  readonly personId: string
  readonly channelId: string
}) => {
  const app = { personId: input.personId, pluginId: input.channelId }
  const awaited = managedAppAccountsAwaited(app)
  const problem = managedAppProblem(app)
  return awaited.length > 0
    ? `The ${input.channelId} app ${APP_NOT_CONNECTED} on this computer: it starts once the ${input.channelId} account ${awaited.map((account) => account.identity).join(", ")} reaches this computer.`
    : problem === undefined
      ? `The ${input.channelId} app ${APP_NOT_CONNECTED} on this computer.`
      : `The ${input.channelId} app ${APP_NOT_CONNECTED} on this computer: it could not start: ${problem}`
}
const LATE_ANSWER_ALLOWANCE_MS = 60_000

export class ChannelReceiveUnavailable extends Data.TaggedError(
  "ChannelReceiveUnavailable",
)<{
  readonly message: string
}> {}

type ChannelReceiveConnection = {
  readonly personId: string
  readonly channelId: string
  readonly connectionId: string
  readonly start: (
    params: AppSocketChannelReceiveStartParams,
  ) => Effect.Effect<void>
  readonly stop: (receiveId: string) => Effect.Effect<void>
}

export type ChannelReceiveEnded = Omit<
  AppSocketChannelReceiveEndedPayload,
  "receiveId"
> & { readonly appClosed?: true }

type OpenWindow = {
  readonly connectionId: string
  readonly ended: Deferred.Deferred<ChannelReceiveEnded>
}

export class ChannelReceiveSockets extends Context.Service<
  ChannelReceiveSockets,
  {
    readonly register: (
      connection: ChannelReceiveConnection,
    ) => Effect.Effect<void>
    readonly disconnect: (connectionId: string) => Effect.Effect<void>
    readonly connected: (input: {
      readonly personId: string
      readonly channelId: string
    }) => Effect.Effect<boolean>
    readonly registrations: Stream.Stream<string>
    readonly untilConnected: (input: {
      readonly personId: string
      readonly channelId: string
    }) => Effect.Effect<void>
    readonly ended: (
      connectionId: string,
      payload: AppSocketChannelReceiveEndedPayload,
    ) => Effect.Effect<void>
    readonly receive: (input: {
      readonly personId: string
      readonly channelId: string
      readonly spaceId: string
      readonly windowMs: number
      readonly since?: string | undefined
    }) => Effect.Effect<ChannelReceiveEnded, ChannelReceiveUnavailable>
  }
>()("@outer/distro/ChannelReceiveSockets") {}

function appClosed(): ChannelReceiveEnded {
  return {
    outcome: "failed",
    received: 0,
    message: "The app closed its connection to Outer while it was receiving.",
    appClosed: true,
  }
}

export const channelReceiveSocketsLayer = Layer.effect(
  ChannelReceiveSockets,
  Effect.gen(function* () {
    const registered = yield* PubSub.unbounded<string>()
    const connections = new Map<string, ChannelReceiveConnection>()
    const windows = new Map<string, OpenWindow>()

    const connectionFor = (personId: string, channelId: string) =>
      Option.fromNullishOr(
        [...connections.values()]
          .reverse()
          .find(
            (connection) =>
              connection.personId === personId &&
              connection.channelId === channelId,
          ),
      )

    const closeWindows = (connectionId: string) =>
      Effect.forEach(
        [...windows.entries()].filter(
          ([, window]) => window.connectionId === connectionId,
        ),
        ([receiveId, window]) =>
          Effect.sync(() => windows.delete(receiveId)).pipe(
            Effect.andThen(Deferred.succeed(window.ended, appClosed())),
          ),
        { discard: true },
      )

    return ChannelReceiveSockets.of({
      register: (connection) =>
        Effect.sync(() => {
          connections.delete(connection.connectionId)
          connections.set(connection.connectionId, connection)
        }).pipe(
          Effect.andThen(PubSub.publish(registered, connection.channelId)),
          Effect.asVoid,
        ),
      connected: (input) =>
        Effect.sync(() =>
          Option.isSome(connectionFor(input.personId, input.channelId)),
        ),
      registrations: Stream.fromPubSub(registered),
      untilConnected: (input) =>
        Effect.scoped(
          Effect.gen(function* () {
            const heard = yield* PubSub.subscribe(registered)
            while (
              Option.isNone(connectionFor(input.personId, input.channelId))
            )
              yield* PubSub.take(heard)
          }),
        ),
      disconnect: (connectionId) =>
        Effect.sync(() => connections.delete(connectionId)).pipe(
          Effect.andThen(closeWindows(connectionId)),
        ),
      ended: (connectionId, payload) =>
        Effect.gen(function* () {
          const window = windows.get(payload.receiveId)
          if (window === undefined || window.connectionId !== connectionId)
            return
          windows.delete(payload.receiveId)
          yield* Deferred.succeed(window.ended, {
            outcome: payload.outcome,
            received: payload.received,
            ...(payload.message === undefined
              ? {}
              : { message: payload.message }),
          })
        }),
      receive: (input) =>
        Effect.gen(function* () {
          const found = connectionFor(input.personId, input.channelId)
          if (Option.isNone(found))
            return yield* new ChannelReceiveUnavailable({
              message: appNotConnectedMessage(input),
            })
          const connection = found.value
          const receiveId = yield* Effect.sync(() => crypto.randomUUID())
          const ended = yield* Deferred.make<ChannelReceiveEnded>()
          windows.set(receiveId, {
            connectionId: connection.connectionId,
            ended,
          })
          const stopped = connection.stop(receiveId).pipe(
            Effect.andThen(
              Deferred.await(ended).pipe(
                Effect.timeoutOrElse({
                  duration: STOP_ANSWER_WAIT,
                  orElse: () => Effect.void,
                }),
              ),
            ),
          )
          return yield* Effect.gen(function* () {
            yield* connection.start({
              receiveId,
              channelId: input.channelId,
              spaceId: input.spaceId,
              windowMs: input.windowMs,
              ...(input.since === undefined ? {} : { since: input.since }),
            })
            return yield* Deferred.await(ended).pipe(
              Effect.timeoutOrElse({
                duration: input.windowMs + LATE_ANSWER_ALLOWANCE_MS,
                orElse: () =>
                  stopped.pipe(
                    Effect.as<ChannelReceiveEnded>({
                      outcome: "failed",
                      received: 0,
                      message:
                        "The app did not say when its receive window ended, so Outer stopped it.",
                    }),
                  ),
              }),
              Effect.onInterrupt(() => stopped),
            )
          }).pipe(Effect.ensuring(Effect.sync(() => windows.delete(receiveId))))
        }),
    })
  }),
)
