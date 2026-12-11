import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Cause, Effect, Stream } from "effect"
import { outerPluginAccounts } from "#outer/database/identity-auth-schema"
import {
  openAccountChanges,
  openAccountsTakenHere,
} from "#outer/plugins/account-changes"
import { PluginRuntimeLifecycleService } from "#outer/runtime/services/plugin-runtime-service"
import {
  type ManagedAppAccount,
  managedAppsAwaitingAccounts,
  pluginsWatchingAccount,
} from "#outer/runtime/services/plugin-runtime/managed-app-account-waits"
import { managedAppAccountsNotYetHere } from "#outer/runtime/services/plugin-runtime/user-service-runtime"

export const startManagedAppAccountWakes = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const taken = yield* openAccountsTakenHere(database)
  const changes = yield* openAccountChanges(database)
  const lifecycle = yield* PluginRuntimeLifecycleService
  const wake = (input: {
    readonly personId: string
    readonly pluginId: string
    readonly accountIds: ReadonlyArray<string>
  }) =>
    Effect.logInfo(
      "An account reached this computer, so the app that waited for it starts.",
      {
        code: "managed_app_account_arrived",
        accountIds: input.accountIds,
        pluginId: input.pluginId,
      },
    ).pipe(
      Effect.andThen(
        lifecycle.restartChangedManagedApps({
          personId: input.personId,
          pluginId: input.pluginId,
        }),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "A waiting app could not be started after its account reached this computer; its receiver's next Attempt starts it.",
              { accountIds: input.accountIds, pluginId: input.pluginId, cause },
            ),
      ),
    )
  const arrivedHere = (input: {
    readonly personId: string
    readonly pluginId: string
    readonly missing: ReadonlyArray<ManagedAppAccount>
  }) =>
    managedAppAccountsNotYetHere({
      personId: input.personId,
      pluginId: input.pluginId,
      accounts: input.missing,
    }).pipe(
      Effect.map((stillMissing) =>
        input.missing
          .filter(
            (account) =>
              !stillMissing.some(
                (missing) => missing.accountId === account.accountId,
              ),
          )
          .map((account) => account.accountId),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "Whether a waiting app's accounts reached this computer could not be read; the next change to the person's accounts reads it again.",
              { pluginId: input.pluginId, cause },
            ).pipe(Effect.as([])),
      ),
    )
  const pluginsOfTaken = (account: {
    readonly personId: string
    readonly accountId: string
  }) =>
    Effect.gen(function* () {
      const watching = pluginsWatchingAccount(account)
      if (watching.length > 0) return watching
      const row = yield* database.db
        .select({ pluginId: outerPluginAccounts.pluginId })
        .from(outerPluginAccounts)
        .where(eq(outerPluginAccounts.accountId, account.accountId))
        .get()
        .pipe(Effect.orElseSucceed(() => undefined))
      return row === undefined ? [] : [row.pluginId]
    })
  yield* Stream.fromPubSub(taken).pipe(
    Stream.runForEach((account) =>
      pluginsOfTaken(account).pipe(
        Effect.flatMap((plugins) =>
          Effect.forEach(
            plugins,
            (pluginId) =>
              wake({
                personId: account.personId,
                pluginId,
                accountIds: [account.accountId],
              }),
            { discard: true },
          ),
        ),
      ),
    ),
    Effect.forkScoped,
  )
  yield* Stream.fromPubSub(changes).pipe(
    Stream.runForEach(() =>
      Effect.forEach(
        managedAppsAwaitingAccounts(),
        (waiting) =>
          arrivedHere(waiting).pipe(
            Effect.flatMap((accountIds) =>
              accountIds.length === 0
                ? Effect.void
                : wake({
                    personId: waiting.personId,
                    pluginId: waiting.pluginId,
                    accountIds,
                  }),
            ),
          ),
        { discard: true },
      ),
    ),
    Effect.forkScoped,
  )
})
