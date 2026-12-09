import { Effect } from "effect"

export type ManagedAppAccount = {
  readonly accountId: string
  readonly identity: string
}

type Watched = {
  readonly personId: string
  readonly pluginId: string
  readonly accounts: ReadonlyArray<ManagedAppAccount>
  readonly missing: ReadonlyArray<ManagedAppAccount>
}

const watched = new Map<string, Watched>()

const watchKey = (input: {
  readonly personId: string
  readonly pluginId: string
}) => `${input.personId}\u0000${input.pluginId}`

export const watchManagedAppAccounts = (input: {
  readonly personId: string
  readonly pluginId: string
  readonly accounts: ReadonlyArray<ManagedAppAccount>
}) =>
  Effect.sync(() => {
    const key = watchKey(input)
    watched.set(key, {
      personId: input.personId,
      pluginId: input.pluginId,
      accounts: input.accounts,
      missing: watched.get(key)?.missing ?? [],
    })
  })

export const awaitManagedAppAccounts = (input: {
  readonly personId: string
  readonly pluginId: string
  readonly accounts: ReadonlyArray<ManagedAppAccount>
  readonly missing: ReadonlyArray<ManagedAppAccount>
}) =>
  Effect.sync(() => {
    watched.set(watchKey(input), input)
  })

export const stopWatchingManagedAppAccounts = (input: {
  readonly personId: string
  readonly pluginId: string
}) =>
  Effect.sync(() => {
    watched.delete(watchKey(input))
  })

export const managedAppAccountsAwaited = (input: {
  readonly personId: string
  readonly pluginId: string
}) => watched.get(watchKey(input))?.missing ?? []

export const pluginsWatchingAccount = (input: {
  readonly personId: string
  readonly accountId: string
}) =>
  [...watched.values()]
    .filter(
      (entry) =>
        entry.personId === input.personId &&
        entry.accounts.some((account) => account.accountId === input.accountId),
    )
    .map((entry) => entry.pluginId)

export const managedAppsAwaitingAccounts = () =>
  [...watched.values()].filter((entry) => entry.missing.length > 0)

const problems = new Map<string, string>()

export const noteManagedAppProblem = (input: {
  readonly personId: string
  readonly pluginId: string
  readonly message: string
}) =>
  Effect.sync(() => {
    problems.set(watchKey(input), input.message)
  })

export const clearManagedAppProblem = (input: {
  readonly personId: string
  readonly pluginId: string
}) =>
  Effect.sync(() => {
    problems.delete(watchKey(input))
  })

export const managedAppProblem = (input: {
  readonly personId: string
  readonly pluginId: string
}) => problems.get(watchKey(input))
