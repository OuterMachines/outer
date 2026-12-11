import { Duplex } from "node:stream"
import {
  PrivateNetworkStatusSchema,
  type PrivateNetworkStatus,
} from "@outer/gate/contracts/private-network"
import {
  PrivateNetworkError,
  type PrivateNetworkConnector,
} from "@outer/services/private-network"
import { Effect, Exit, Queue, Schema, Scope, Stream } from "effect"
import {
  openPluginHostAdapter,
  type PluginHostAdapterHandle,
  type PluginHostCallFailed,
  type PluginHostPlacement,
} from "#outer/runtime/services/plugin-runtime/plugin-hosts"

const NetworkErrorCodeSchema = Schema.Literals([
  "configuration",
  "credential",
  "disconnected",
  "destination",
  "transport",
])
const isNetworkErrorCode = Schema.is(NetworkErrorCodeSchema)
const ConnectionSchema = Schema.Struct({ connectionId: Schema.String })
const SpawnSchema = Schema.Struct({ args: Schema.Array(Schema.String) })

function networkError(failure: PluginHostCallFailed) {
  return new PrivateNetworkError({
    code: isNetworkErrorCode(failure.data.code)
      ? failure.data.code
      : "transport",
    message: failure.message,
  })
}

function decoded<A>(schema: Schema.Codec<A, unknown>) {
  return (value: unknown) =>
    Schema.decodeUnknownEffect(schema)(value).pipe(
      Effect.mapError(
        () =>
          new PrivateNetworkError({
            code: "transport",
            message:
              "The private network connector answered with a value Outer cannot read.",
          }),
      ),
    )
}

function hostedDuplex(input: {
  readonly adapter: PluginHostAdapterHandle
  readonly connectionId: string
  readonly hostname: string
  readonly port: number
}) {
  return Effect.gen(function* () {
    const scope = yield* Scope.make()
    const streamId = crypto.randomUUID()
    const bytes = yield* input.adapter
      .byteStream(streamId)
      .pipe(Scope.provide(scope))
    yield* input.adapter
      .call({
        method: "dial",
        args: {
          connectionId: input.connectionId,
          hostname: input.hostname,
          port: input.port,
          streamId,
        },
      })
      .pipe(
        Effect.mapError(networkError),
        Effect.onError(() => Scope.close(scope, Exit.void)),
      )
    let resumeRead: (() => void) | null = null
    const duplex = new Duplex({
      read() {
        const wake = resumeRead
        resumeRead = null
        wake?.()
      },
      write(chunk: Uint8Array, _encoding, done) {
        Effect.runPromise(bytes.write(chunk)).then(() => done(), done)
      },
      final(done) {
        Effect.runPromise(bytes.end).then(() => done(), done)
      },
    })
    duplex.once("close", () => {
      const wake = resumeRead
      resumeRead = null
      wake?.()
      Effect.runFork(Scope.close(scope, Exit.void))
    })
    Effect.runFork(
      bytes.received.pipe(
        Stream.runForEach((chunk) =>
          Effect.callback<void>((resume) => {
            if (duplex.destroyed || duplex.push(chunk)) {
              resume(Effect.void)
              return undefined
            }
            resumeRead = () => resume(Effect.void)
            return Effect.sync(() => {
              resumeRead = null
            })
          }),
        ),
        Effect.match({
          onSuccess: () => duplex.push(null),
          onFailure: (failure) => duplex.destroy(new Error(failure.message)),
        }),
      ),
    )
    return duplex
  })
}

export function hostedPrivateNetworkConnector(input: {
  readonly key: string
  readonly pluginId: string
  readonly placement: PluginHostPlacement
  readonly modulePath: string
}): PrivateNetworkConnector {
  return {
    open: (request) =>
      Effect.gen(function* () {
        const connectionScope = yield* Effect.scope
        const adapter = yield* Effect.acquireRelease(
          openPluginHostAdapter({
            key: input.key,
            pluginId: input.pluginId,
            placement: input.placement,
            adapter: { kind: "private-network", modulePath: input.modulePath },
          }).pipe(
            Effect.mapError(
              (failure) =>
                new PrivateNetworkError({
                  code: "configuration",
                  message: failure.message,
                }),
            ),
          ),
          (opened) => opened.close,
        )
        const { connectionId } = yield* adapter
          .call({
            method: "open",
            args: {
              placeId: request.placeId,
              options: request.options,
              credential: request.credential.reveal(),
            },
            callbacks: {
              spawn: (args) =>
                decoded(SpawnSchema)(args).pipe(
                  Effect.flatMap((spawn) => request.spawn(spawn.args)),
                  Scope.provide(connectionScope),
                ),
            },
          })
          .pipe(
            Effect.mapError(networkError),
            Effect.flatMap(decoded(ConnectionSchema)),
          )
        const close = adapter
          .call({ method: "close", args: { connectionId } })
          .pipe(Effect.mapError(networkError), Effect.asVoid)
        yield* Effect.addFinalizer(() => close.pipe(Effect.ignore))
        return {
          status: adapter
            .call({ method: "status", args: { connectionId } })
            .pipe(
              Effect.mapError(networkError),
              Effect.flatMap(decoded(PrivateNetworkStatusSchema)),
            ),
          changes: Stream.callback<PrivateNetworkStatus, PrivateNetworkError>(
            (queue) =>
              Effect.gen(function* () {
                const watching = yield* Effect.acquireRelease(
                  Effect.sync(() => new AbortController()),
                  (controller) => Effect.sync(() => controller.abort()),
                )
                yield* adapter
                  .call({
                    method: "watch",
                    args: { connectionId },
                    callbacks: {
                      status: (value) =>
                        decoded(PrivateNetworkStatusSchema)(value).pipe(
                          Effect.flatMap((status) =>
                            Queue.offer(queue, status),
                          ),
                          Effect.as(null),
                        ),
                    },
                    signal: watching.signal,
                  })
                  .pipe(
                    Effect.matchEffect({
                      onSuccess: () => Queue.end(queue),
                      onFailure: (failure) =>
                        Queue.fail(queue, networkError(failure)),
                    }),
                    Effect.forkScoped,
                  )
              }),
          ),
          dial: (hostname, port) =>
            hostedDuplex({ adapter, connectionId, hostname, port }),
          close,
        }
      }),
  }
}
