import type {
  PasswordEntry,
  PasswordRefusalCode,
} from "@outer/gate/contracts/passwords"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Context, Data, Effect, Option, type Redacted } from "effect"
import type { makePasswordVault } from "#outer/passwords/vault"
import type { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import type { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import type { PluginRuntimeLogger } from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"
import type { RequestTaskService } from "#outer/task/core/request-task"

export class PasswordRefused extends Data.TaggedError("PasswordRefused")<{
  readonly code: PasswordRefusalCode
  readonly message: string
}> {}

export const ACCOUNT_TOKEN_PREFIX = "account."

export const isAccountToken = (entry: PasswordEntry) =>
  entry.name?.startsWith(ACCOUNT_TOKEN_PREFIX) === true

export const custodyRefused = () =>
  new PasswordRefused({
    code: "custody_unavailable",
    message:
      "Outer's custody cannot hold passwords for this Space yet: the Space's computers have not set up their custody keys.",
  })

export class PasswordVault extends Context.Service<
  PasswordVault,
  Effect.Success<typeof makePasswordVault>
>()("@outer/distro/PasswordVault") {}

const vaultsByDatabase = new WeakMap<object, PasswordVault["Service"]>()

export type PasswordVaultRuntimeServices = {
  readonly loadedPlugins?: LoadedPlugins["Service"]
  readonly artifactHost?: PluginArtifactHost["Service"]
  readonly runtimeLogger?: PluginRuntimeLogger["Service"]
  readonly requestTasks?: RequestTaskService["Service"]
}

const runtimeServicesByDatabase = new WeakMap<
  object,
  PasswordVaultRuntimeServices
>()

export const holdPasswordVaultRuntimeServices = (
  database: SqliteGatewayDatabaseService,
  services: PasswordVaultRuntimeServices,
) =>
  Effect.sync(() => {
    const existing = runtimeServicesByDatabase.get(database.db)
    runtimeServicesByDatabase.set(database.db, { ...existing, ...services })
  })

export const passwordVaultRuntimeServicesOf = (
  database: SqliteGatewayDatabaseService,
): PasswordVaultRuntimeServices =>
  runtimeServicesByDatabase.get(database.db) ?? {}

export const holdPasswordVault = (
  database: SqliteGatewayDatabaseService,
  vault: PasswordVault["Service"],
) =>
  Effect.sync(() => {
    vaultsByDatabase.set(database.db, vault)
  })

export const withPasswordVaultOf =
  (database: SqliteGatewayDatabaseService) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(Effect.serviceOption(PasswordVault), (inContext) => {
      const held = vaultsByDatabase.get(database.db)
      return Option.isSome(inContext) || held === undefined
        ? effect
        : effect.pipe(Effect.provideService(PasswordVault, held))
    })

export const openNamedSecret = <A, E, R>(input: {
  readonly spaceId: string
  readonly name: string
  readonly use: (
    entry: PasswordEntry,
    secret: Redacted.Redacted,
  ) => Effect.Effect<A, E, R>
}) =>
  Effect.serviceOption(PasswordVault).pipe(
    Effect.flatMap((vault) =>
      Option.isSome(vault)
        ? vault.value.openNamed(input)
        : Effect.fail(custodyRefused()),
    ),
  )

export const namedSecretHeldHere = (input: {
  readonly spaceId: string
  readonly name: string
}) =>
  Effect.serviceOption(PasswordVault).pipe(
    Effect.flatMap((vault) =>
      Option.isSome(vault)
        ? vault.value.holdsNamed(input)
        : Effect.succeed(false),
    ),
  )
