import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Stream } from "effect"
import { openAccountsTakenHere } from "#outer/plugins/account-changes"
import { PluginRuntimeLifecycleService } from "#outer/runtime/services/plugin-runtime-service"
import { pluginsWatchingAccount } from "#outer/runtime/services/plugin-runtime/managed-app-account-waits"

export const startManagedAppAccountWakes = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const taken = yield* openAccountsTakenHere(database)
  const lifecycle = yield* PluginRuntimeLifecycleService
  yield* Stream.fromPubSub(taken).pipe(
    Stream.runForEach((account) =>
      Effect.forEach(
        pluginsWatchingAccount(account),
        (pluginId) =>
          Effect.logInfo(
            "An account this computer took over lets its waiting app start.",
            {
              code: "managed_app_account_arrived",
              accountId: account.accountId,
              pluginId,
            },
          ).pipe(
            Effect.andThen(
              lifecycle.restartChangedManagedApps({
                personId: account.personId,
                pluginId,
              }),
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "A waiting app could not be started after its account reached this computer; its receiver's next Attempt starts it.",
                { accountId: account.accountId, pluginId, cause },
              ),
            ),
          ),
        { discard: true },
      ),
    ),
    Effect.forkScoped,
  )
})
