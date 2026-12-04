import type { Duplex } from "node:stream"
import type { PrivateNetworkStatus } from "@outer/gate/contracts/private-network"
import { Data, Effect, Predicate, Schema, Scope, Stream } from "effect"

export class PrivateNetworkError extends Data.TaggedError(
  "PrivateNetworkError",
)<{
  readonly code:
    | "configuration"
    | "credential"
    | "disconnected"
    | "destination"
    | "transport"
  readonly message: string
}> {}

export type PrivateNetworkConnection = {
  readonly status: Effect.Effect<PrivateNetworkStatus, PrivateNetworkError>
  readonly changes: Stream.Stream<PrivateNetworkStatus, PrivateNetworkError>
  readonly dial: (
    hostname: string,
    port: number,
  ) => Effect.Effect<Duplex, PrivateNetworkError>
  readonly close: Effect.Effect<void, PrivateNetworkError>
}

export type PrivateNetworkConnector = {
  readonly open: (input: {
    readonly placeId: string
    readonly options: Schema.JsonObject
    readonly credential: { readonly reveal: () => string }
    readonly spawn: (
      args: ReadonlyArray<string>,
    ) => Effect.Effect<void, PrivateNetworkError, Scope.Scope>
  }) => Effect.Effect<
    PrivateNetworkConnection,
    PrivateNetworkError,
    Scope.Scope
  >
}

export const PrivateNetworkModuleSchema = Schema.Struct({
  privateNetworkConnector: Schema.Struct({
    open: Schema.declare<PrivateNetworkConnector["open"]>(
      (value): value is PrivateNetworkConnector["open"] =>
        Predicate.isFunction(value),
    ),
  }),
})
