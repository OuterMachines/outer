import type { GatewayProviderAuthListResult } from "@outer/gate/contracts/users-auth"
import { Effect } from "effect"
import type { ProcessorAccountImportEntry } from "#outer/processor-setup/account-import"
import { providerAuthAccountIdentity } from "#outer/users/provider-auth-account-identity"

export function processorAccountsAlreadyImported(
  entries: ReadonlyArray<ProcessorAccountImportEntry>,
  providers: GatewayProviderAuthListResult["providers"],
) {
  return Effect.gen(function* () {
    if (entries.length === 0) return false
    for (const entry of entries) {
      const accounts =
        providers
          .find((provider) => provider.id === entry.providerId)
          ?.accounts?.filter(
            (account) =>
              account.connected &&
              !account.reconnectRequired &&
              account.providerId === entry.providerId &&
              account.methodId === (entry.methodId ?? entry.credentialType),
          ) ?? []
      const matches = yield* Effect.forEach(accounts, (account) =>
        providerAuthAccountIdentity({
          providerId: entry.providerId,
          accountProviderId:
            entry.accountProviderId ?? account.accountProviderId,
          credential:
            entry.credentialType === "api_key"
              ? { type: "api_key", key: entry.apiKey }
              : { type: "oauth", ...entry.credentials },
        }).pipe(Effect.map((identity) => identity === account.accountId)),
      )
      if (!matches.some(Boolean)) return false
    }
    return true
  })
}
