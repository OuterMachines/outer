import {
  NetworkOptionError,
  type NetworkOptionSession,
  NetworkOptionSettingsOutcomeSchema,
  NetworkOptionStatusSchema,
} from "@outer/services/network-option"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Effect, Schema, Scope } from "effect"
import {
  openPluginHostAdapter,
  type PluginHostCallbacks,
  type PluginHostCallFailed,
  type PluginHostPlacement,
} from "#outer/runtime/services/plugin-runtime/plugin-hosts"

const NetworkOptionErrorCodeSchema = Schema.Literals([
  "configuration",
  "credential",
  "helper",
  "secret",
  "transport",
])
const isNetworkOptionErrorCode = Schema.is(NetworkOptionErrorCodeSchema)
const SessionSchema = Schema.Struct({ sessionId: Schema.String })
const SpawnSchema = Schema.Struct({ args: Schema.Array(Schema.String) })
const SecretWriteSchema = Schema.Struct({ value: Schema.String })
const PortsAnswerSchema = Schema.Struct({
  ports: Schema.Array(
    Schema.Struct({
      port: Schema.Int,
      served: Schema.Boolean,
      reason: Schema.NullOr(Schema.String),
    }),
  ),
})
const ForwardsAnswerSchema = Schema.Struct({
  forwards: Schema.Array(
    Schema.Struct({
      host: Schema.String,
      port: Schema.Int,
      listening: Schema.Boolean,
      reason: Schema.NullOr(Schema.String),
    }),
  ),
})
const SettingsAnswerSchema = Schema.Struct({
  outcome: NetworkOptionSettingsOutcomeSchema,
})

export type HostedNetworkOptionOpen = {
  readonly computer: {
    readonly computerId: string
    readonly displayName: string
  }
  readonly settings: Schema.JsonObject
  readonly gateway: {
    readonly mainHost: string
    readonly mainPort: number
    readonly tlsPort: number | null
  }
  readonly forward: { readonly socket: string; readonly token: string } | null
  readonly credential: string | null
  readonly directory: string
  readonly spawn: (
    args: ReadonlyArray<string>,
  ) => Effect.Effect<void, NetworkOptionError, Scope.Scope>
  readonly secretRead: Effect.Effect<string | null, NetworkOptionError>
  readonly secretWrite: (
    value: string,
  ) => Effect.Effect<void, NetworkOptionError>
  readonly deviceIdentityLocation: string
  readonly deviceIdentityRead: Effect.Effect<string | null, NetworkOptionError>
  readonly deviceIdentityWrite: (
    value: string,
  ) => Effect.Effect<void, NetworkOptionError>
}

export type HostedNetworkOption = {
  readonly open: (
    request: HostedNetworkOptionOpen,
  ) => Effect.Effect<NetworkOptionSession, NetworkOptionError, Scope.Scope>
}

function optionError(failure: PluginHostCallFailed) {
  return new NetworkOptionError({
    code: isNetworkOptionErrorCode(failure.data.code)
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
          new NetworkOptionError({
            code: "transport",
            message:
              "The network option answered with a value Outer cannot read.",
          }),
      ),
    )
}

export function hostedNetworkOption(input: {
  readonly key: string
  readonly pluginId: string
  readonly placement: PluginHostPlacement
  readonly modulePath: string
}): HostedNetworkOption {
  return {
    open: (request) =>
      Effect.gen(function* () {
        const sessionScope = yield* Effect.scope
        const adapter = yield* Effect.acquireRelease(
          openPluginHostAdapter({
            key: input.key,
            pluginId: input.pluginId,
            placement: input.placement,
            adapter: { kind: "network-option", modulePath: input.modulePath },
          }).pipe(
            Effect.mapError(
              (failure) =>
                new NetworkOptionError({
                  code: "configuration",
                  message: failure.message,
                }),
            ),
          ),
          (opened) => opened.close,
        )
        const callbacks: PluginHostCallbacks = {
          spawn: (args: GatewayUnknownValue) =>
            decoded(SpawnSchema)(args).pipe(
              Effect.flatMap((spawn) => request.spawn(spawn.args)),
              Scope.provide(sessionScope),
              Effect.as(null),
            ),
          secretRead: () =>
            request.secretRead.pipe(Effect.map((value) => ({ value }))),
          secretWrite: (args: GatewayUnknownValue) =>
            decoded(SecretWriteSchema)(args).pipe(
              Effect.flatMap((written) => request.secretWrite(written.value)),
              Effect.as(null),
            ),
          deviceIdentityRead: () =>
            request.deviceIdentityRead.pipe(Effect.map((value) => ({ value }))),
          deviceIdentityWrite: (args: GatewayUnknownValue) =>
            decoded(SecretWriteSchema)(args).pipe(
              Effect.flatMap((written) =>
                request.deviceIdentityWrite(written.value),
              ),
              Effect.as(null),
            ),
        }
        const call = (method: string, args: GatewayUnknownValue) =>
          adapter
            .call({ method, args, callbacks })
            .pipe(Effect.mapError(optionError))
        const { sessionId } = yield* call("open", {
          computer: request.computer,
          settings: request.settings,
          gateway: request.gateway,
          forward: request.forward,
          credential: request.credential,
          directory: request.directory,
          deviceIdentityLocation: request.deviceIdentityLocation,
        }).pipe(Effect.flatMap(decoded(SessionSchema)))
        const close = call("close", { sessionId }).pipe(Effect.asVoid)
        yield* Effect.addFinalizer(() => close.pipe(Effect.ignore))
        return {
          status: call("status", { sessionId }).pipe(
            Effect.flatMap(decoded(NetworkOptionStatusSchema)),
          ),
          act: (action) =>
            call("act", { sessionId, action }).pipe(Effect.asVoid),
          servePorts: (ports) =>
            call("ports", {
              sessionId,
              ports: ports.map((port) => ({
                port: port.port,
                tls: port.tls,
                target: port.target,
              })),
            }).pipe(
              Effect.flatMap(decoded(PortsAnswerSchema)),
              Effect.map((answer) => answer.ports),
            ),
          forwardPorts: (forwards) =>
            call("forwards", {
              sessionId,
              forwards: forwards.map((forward) => ({
                host: forward.host,
                port: forward.port,
                target: forward.target,
              })),
            }).pipe(
              Effect.flatMap(decoded(ForwardsAnswerSchema)),
              Effect.map((answer) => answer.forwards),
            ),
          applySettings: (settings) =>
            call("settings", { sessionId, settings }).pipe(
              Effect.flatMap(decoded(SettingsAnswerSchema)),
              Effect.map((answer) => answer.outcome),
            ),
          close,
        } satisfies NetworkOptionSession
      }),
  }
}
