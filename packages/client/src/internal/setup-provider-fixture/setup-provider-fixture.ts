import { Effect, Layer } from "effect"
import { OuterClientSetup } from "#internal/setup"
import { ONBOARDING_PROVIDERS } from "#internal/onboarding-accounts-fixture"
import {
  OuterClientProviderConnections,
  providerConnectionsUnavailable,
} from "#provider-connections-data"

export const makeSetupProviderFixtureLayer = Layer.effect(
  OuterClientProviderConnections,
  Effect.gen(function* () {
    const setup = yield* OuterClientSetup
    return {
      command: (command) =>
        Effect.gen(function* () {
          let authorization
          if (
            command.kind === "connect_api_key" ||
            command.kind === "connect_token"
          )
            yield* setup.processors(command)
          else if (
            command.kind === "authorize" ||
            command.kind === "authorization_reply" ||
            command.kind === "cancel_authorization"
          ) {
            const signIn = yield* setup.signIn(
              command.kind === "authorize"
                ? { kind: "start_sign_in", providerId: command.providerId }
                : {
                    kind:
                      command.kind === "authorization_reply"
                        ? "poll_sign_in"
                        : "cancel_sign_in",
                    providerId: command.providerId,
                    loginId: command.loginId,
                  },
            )
            if (signIn.step)
              authorization = {
                providerId: signIn.providerId,
                step: signIn.step,
              }
          } else if (command.kind === "disconnect")
            return yield* Effect.fail(providerConnectionsUnavailable("refused"))
          const snapshot = yield* setup.processors({ kind: "processors" })
          const connected = new Set(
            snapshot.status.processors.flatMap(
              (entry) => entry.signIn.connectedProviderIds,
            ),
          )
          const providers = ONBOARDING_PROVIDERS.map((provider) => {
            const methods = snapshot.status.processors
              .flatMap((entry) => entry.signIn.connections)
              .filter((connection) => connection.providerId === provider.id)
            return {
              ...provider,
              connected: connected.has(provider.id),
              ...(methods.length
                ? {
                    methods: methods.map((connection) => ({
                      type: connection.method,
                      label: connection.label,
                      instructions: connection.instructions,
                    })),
                  }
                : {}),
            }
          })
          return { providers, ...(authorization ? { authorization } : {}) }
        }).pipe(
          Effect.mapError(() => providerConnectionsUnavailable("unavailable")),
        ),
    }
  }),
)
